-- A medicine is a core item. Its generic name is the item's other name.
create table medicines (
  item_id uuid primary key references items (id),
  -- free: anyone may buy it. prescription: a pharmacist or manager must confirm one. controlled: the register too.
  control text not null default 'free' check (control in ('free', 'prescription', 'controlled'))
);

/*
 * Goods that expire on the same day under the same batch number. The one batch per
 * item and branch without an expiry date holds goods whose date nobody recorded, or
 * that never expire. Only that one may go below zero, when more is sold than was
 * counted. So what the batches hold always adds up to the item's stock.
 */
create table batches (
  id        uuid primary key default uuidv7(),
  item_id   uuid not null references items (id),
  branch_id uuid not null references branches (id),
  number    text not null default '',
  expiry    date,
  qty       bigint not null default 0,
  check (expiry is not null or number = ''),
  check (expiry is null or qty >= 0),
  unique nulls not distinct (item_id, branch_id, number, expiry)
);
create index on batches (branch_id, expiry) where qty > 0;

-- Which batches each stock movement touched, so a recall can find every buyer.
create table batch_movements (
  movement_id uuid not null references stock_movements (id),
  batch_id    uuid not null references batches (id),
  qty         bigint not null check (qty <> 0),
  primary key (movement_id, batch_id)
);
create index on batch_movements (batch_id);
create trigger append_only before delete or truncate on batch_movements
  for each statement execute function forbid_change();

-- Set when a movement is about one known batch: goods arriving, or a batch being thrown away.
alter table stock_movements add column batch_id uuid references batches (id);

create function pharmacy_today() returns date language sql stable as
  'select (now() at time zone timezone)::date from settings';

create function move_batch(movement stock_movements, of_number text, of_expiry date, by bigint) returns void language plpgsql as $$
declare
  changed uuid;
begin
  insert into batches (item_id, branch_id, number, expiry, qty) values (movement.item_id, movement.branch_id, of_number, of_expiry, 0)
    on conflict (item_id, branch_id, number, expiry) do nothing;
  update batches set qty = qty + by where item_id = movement.item_id and branch_id = movement.branch_id
    and number = of_number and expiry is not distinct from of_expiry returning id into changed;
  insert into batch_movements values (movement.id, changed, by)
    on conflict (movement_id, batch_id) do update set qty = batch_movements.qty + excluded.qty;
end $$;

/*
 * Shares every stock movement out over batches, whichever screen made it. The core's
 * own trigger has just locked the item's stock row for this branch, so two of these
 * never run at once for the same goods.
 */
create function apply_batches() returns trigger language plpgsql as $$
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
  elsif rest < 0 then -- the first to expire leaves first, but nothing expired is sold
    for b in
      select number, expiry, qty from batches where item_id = new.item_id and branch_id = new.branch_id and expiry is not null and qty > 0
        and (new.kind <> 'sale' or expiry > pharmacy_today())
      order by expiry, number
    loop
      part := least(-rest, b.qty);
      perform move_batch(new, b.number, b.expiry, -part);
      rest := rest + part;
      exit when rest = 0;
    end loop;
  end if;

  if rest <> 0 then
    perform move_batch(new, '', null, rest);
  end if;
  return null;
end $$;
-- Runs after the core's apply_stock_movement: triggers go in order of their names.
create trigger batch_movement after insert on stock_movements for each row execute function apply_batches();

-- What the law asks a pharmacy to write down when it sells a controlled medicine.
create table prescriptions (
  sale_id    uuid primary key references sales (id),
  patient    text not null check (patient <> ''),
  id_card    text not null default '',
  doctor     text not null check (doctor <> ''),
  doctor_reg text not null default '',
  dated      date not null,
  checked_by uuid not null references staff (id)
);
create trigger append_only before update or delete or truncate on prescriptions
  for each statement execute function forbid_change();
