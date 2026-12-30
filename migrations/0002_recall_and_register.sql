-- Which lines were controlled when they were sold. The register reads this, so changing a medicine later can't empty it.
create table controlled_lines (line_id uuid primary key references sale_lines (id));
insert into controlled_lines select l.id from prescriptions p join sale_lines l on l.sale_id = p.sale_id
  join medicines m on m.item_id = l.item_id and m.control = 'controlled';
create trigger append_only before update or delete or truncate on controlled_lines
  for each statement execute function forbid_change();

-- Goods given a date after they were counted. The browser makes the id, so a retry can't date more of them.
create table batch_dates (
  id       uuid primary key,
  batch_id uuid not null references batches (id), -- where they were
  number   text not null,
  expiry   date not null,
  qty      bigint not null check (qty > 0),
  staff_id uuid not null references staff (id),
  at       timestamptz not null default now()
);
create trigger append_only before update or delete or truncate on batch_dates
  for each statement execute function forbid_change();

-- Without a stock count its batches would drop off the expiry list, and expired packs could be sold.
create function keep_counting() returns trigger language plpgsql as $$
begin
  if exists (select from batches where item_id = new.id and qty <> 0) then
    raise exception 'Some of this is still in stock. Count it to zero before you stop counting it.' using errcode = 'KB409';
  end if;
  return new;
end $$;
create trigger keep_counting before update of track_stock on items
  for each row when (old.track_stock and not new.track_stock) execute function keep_counting();

/*
 * As before, except that expired goods are not sent to another branch either, and a count
 * that comes up short takes them last, so they stay on the list until someone writes them off.
 */
create or replace function apply_batches() returns trigger language plpgsql as $$
declare
  rest bigint := new.qty;
  part bigint;
  b    record;
begin
  if new.batch_id is not null then
    select number, expiry into b from batches where id = new.batch_id;
    perform move_batch(new, b.number, b.expiry, new.qty);
    return null;
  end if;

  if new.kind = 'refund' then -- back into the batches it was sold from
    for b in
      with goods as (
        select t.number, t.expiry, m.qty, k.sale_id from batch_movements m join batches t on t.id = m.batch_id
          join stock_movements k on k.id = m.movement_id and k.item_id = new.item_id
          join sales s on s.id = k.sale_id join sales r on r.id = new.sale_id
        where s.id = r.refund_of or s.refund_of = r.refund_of)
      select number, expiry, -sum(qty) as out from goods group by number, expiry having sum(qty) < 0 order by expiry desc nulls first, number
    loop
      part := least(rest, b.out);
      exit when part <= 0;
      perform move_batch(new, b.number, b.expiry, part);
      rest := rest - part;
    end loop;
  elsif new.kind = 'transfer' and rest > 0 then -- the same batches that just left the other branch
    for b in
      select t.number, t.expiry, -m.qty as out from stock_movements k join batch_movements m on m.movement_id = k.id join batches t on t.id = m.batch_id
      where k.item_id = new.item_id and k.kind = 'transfer' and k.at = new.at and k.qty = -new.qty and k.branch_id <> new.branch_id
    loop
      perform move_batch(new, b.number, b.expiry, b.out);
      rest := rest - b.out;
    end loop;
  elsif rest < 0 then -- the first to expire leaves first
    for b in
      select number, expiry, qty from batches where item_id = new.item_id and branch_id = new.branch_id and expiry is not null and qty > 0
        and (new.kind not in ('sale', 'transfer') or expiry > pharmacy_today())
      order by expiry <= pharmacy_today(), expiry, number
    loop
      part := least(-rest, b.qty);
      perform move_batch(new, b.number, b.expiry, -part);
      rest := rest + part;
      exit when rest = 0;
    end loop;
    if new.kind = 'transfer' and rest < 0 and rest + coalesce((select qty from batches
      where item_id = new.item_id and branch_id = new.branch_id and expiry is null), 0) < 0 then
      raise exception 'Some of this stock has expired and can''t be sent. Write it off first, or send less.' using errcode = 'KB409';
    end if;
  end if;

  if rest <> 0 then
    perform move_batch(new, '', null, rest);
  end if;
  return null;
end $$;
