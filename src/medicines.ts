import type { FastifyInstance } from "fastify";
import { can, MAX_QTY, type Item, type Me } from "karobar-core/shared";
import {
  alreadySaved, AppError, audit, createItem, dayRange, type Db, getSettings, idParam, inDays, itemColumns, money, notFound, type OnSale, type Tx, updateItem,
} from "karobar-core/server";
import { z } from "zod";
import { type Batch, type BatchSale, controls, type Medicine, type RegisterRow } from "./shared.ts";

const text = (max: number) => z.string().trim().max(max);
const batchFields = { number: text(40).default(""), expiry: z.iso.date().nullable().default(null) };
const needsDate = (b: { number: string; expiry: string | null }) => b.number === "" || b.expiry !== null;
const dateMissing = "A batch number needs its expiry date";
const prescription = z.object({ patient: text(120).min(1), idCard: text(30), doctor: text(120).min(1), doctorReg: text(40), dated: z.iso.date() });

/** Puts goods into a batch, and into stock. The database refuses to let the two disagree. */
async function receive(tx: Tx, me: Me, itemId: string, goods: { id?: string; qty: number; number: string; expiry: string | null; reason: string }) {
  let batchId: string | null = null;
  if (goods.expiry) {
    const [{ late } = { late: true }] = await tx<{ late: boolean }[]>`select ${goods.expiry}::date <= pharmacy_today() as late`;
    if (late) throw new AppError(422, "expired", "This has already expired. Check the date.");
    const key = { itemId, branchId: me.branchId, number: goods.number, expiry: goods.expiry };
    await tx`insert into batches ${tx(key)} on conflict (item_id, branch_id, number, expiry) do nothing`;
    const [batch] = await tx<{ id: string }[]>`select id from batches where item_id = ${itemId} and branch_id = ${me.branchId}
      and number = ${goods.number} and expiry = ${goods.expiry}`;
    batchId = batch!.id;
  }
  await tx`insert into stock_movements ${tx({
    ...(goods.id ? { id: goods.id } : {}), itemId, branchId: me.branchId, kind: "receive", qty: goods.qty, reason: goods.reason, staffId: me.id, batchId,
  })}`;
}

/** Stops a sale that breaks the rules, and fills in the register. Runs inside the sale's own transaction, so nothing is half done. */
export const onSale: OnSale = async (tx, sale, { me, extra }) => {
  if (sale.refundOf) return;
  const [stale] = await tx<{ name: string }[]>`
    select i.name from stock_movements k join batch_movements m on m.movement_id = k.id join batches b on b.id = m.batch_id join items i on i.id = k.item_id
    where k.sale_id = ${sale.id} and b.expiry is null and b.qty < 0
      and exists (select from batches x where x.item_id = b.item_id and x.branch_id = b.branch_id and x.qty > 0 and x.expiry <= pharmacy_today()) limit 1`;
  if (stale) throw new AppError(409, "expired", `${stale.name}: there is not enough left that has not expired`);

  const watched = await tx<{ name: string; control: Medicine["control"] }[]>`select distinct l.name, m.control
    from sale_lines l join medicines m on m.item_id = l.item_id where l.sale_id = ${sale.id} and m.control <> 'free'`;
  if (watched.length === 0) return;
  if (!can(me, "medicines.dispense")) throw new AppError(403, "needs_pharmacist", "A pharmacist has to sell this. It needs a prescription.");
  const given = z.object({ seen: z.literal(true), prescription: z.unknown().optional() }).safeParse(extra);
  if (!given.success) throw new AppError(422, "no_prescription", "Confirm the prescription before you take payment");
  if (!watched.some((w) => w.control === "controlled")) return;
  const paper = prescription.safeParse(given.data.prescription);
  if (!paper.success) throw new AppError(422, "no_prescription", "A controlled medicine needs the patient and doctor written down");
  const [{ future } = { future: true }] = await tx<{ future: boolean }[]>`select ${paper.data.dated}::date > pharmacy_today() as future`;
  if (future) throw new AppError(422, "bad_date", "The prescription is dated in the future");
  await tx`insert into prescriptions ${tx({ ...paper.data, saleId: sale.id, checkedBy: me.id })}`;
};

export function medicineRoutes(app: FastifyInstance, sql: Db): void {
  /** Only the ones that need something at the till. */
  app.get("/api/medicines", { config: { permission: "items.read" } }, async () =>
    sql<Medicine[]>`select item_id, control from medicines where control <> 'free'`);

  const control = z.object({ control: z.enum(controls) });
  app.post("/api/medicines", { config: { permission: "items.write" } }, async (req, reply) => {
    const body = control.extend({ ...batchFields, stock: z.int().min(0).max(MAX_QTY).default(0) }).refine(needsDate, dateMissing).parse(req.body);
    const item = await sql.begin(async (tx) => {
      const created = await createItem(tx, req.me, { ...(req.body as object), stock: 0 });
      await tx`insert into medicines ${tx({ itemId: created.id, control: body.control })}`;
      if (body.stock > 0 && created.trackStock) await receive(tx, req.me, created.id, { ...body, qty: body.stock, reason: "Opening stock" });
      return (await tx<Item[]>`select ${itemColumns(tx, req.me.branchId)} from items where id = ${created.id}`)[0];
    });
    return reply.code(201).send(item);
  });
  app.patch("/api/medicines/:id", { config: { permission: "items.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = control.parse(req.body);
    return sql.begin(async (tx) => {
      const item = await updateItem(tx, req.me, id, req.body);
      const [was] = await tx<Medicine[]>`select control from medicines where item_id = ${id}`;
      await tx`insert into medicines ${tx({ ...body, itemId: id })} on conflict (item_id) do update set control = ${body.control}`;
      if ((was?.control ?? "free") !== body.control) {
        await audit(tx, req.me.id, "medicine.control", id, { name: item.name, from: { control: was?.control ?? "free" }, to: body });
      }
      return item;
    });
  });

  app.post("/api/medicines/:id/receive", { config: { permission: "stock.write" } }, async (req, reply) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ id: z.uuid(), qty: z.int().min(1).max(MAX_QTY), cost: money.optional(), reason: text(200).default(""), ...batchFields })
      .refine(needsDate, dateMissing).parse(req.body);
    const item = await sql.begin(async (tx) => {
      const [row] = await tx<{ name: string; trackStock: boolean }[]>`select name, track_stock from items where id = ${id} for update`;
      if (!row) throw notFound("Item");
      if (!row.trackStock) throw new AppError(409, "no_stock", "This is a service, so it has no stock");
      const [saved] = await tx<{ same: boolean }[]>`select k.item_id = ${id} and k.qty = ${body.qty} and k.reason = ${body.reason}
          and coalesce(b.number, '') = ${body.number} and b.expiry is not distinct from ${body.expiry}::date as same
        from stock_movements k left join batches b on b.id = k.batch_id where k.id = ${body.id}`;
      if (saved && !saved.same) throw alreadySaved();
      if (!saved) {
        if (body.cost !== undefined) await tx`update items set cost = ${body.cost} where id = ${id}`;
        await receive(tx, req.me, id, body);
        const { id: _, ...detail } = body;
        await audit(tx, req.me.id, "stock.receive", id, { name: row.name, ...detail });
      }
      return (await tx<Item[]>`select ${itemColumns(tx, req.me.branchId)} from items where id = ${id}`)[0];
    });
    return reply.code(201).send(item);
  });

  // ---- Batches and expiry

  const show = { "expired": sql`and b.expiry <= pharmacy_today()`, "soon": sql`and b.expiry <= pharmacy_today() + 90`,
    "later": sql`and b.expiry <= pharmacy_today() + 180`, "undated": sql`and b.expiry is null`, "all": sql`` };
  app.get("/api/batches", { config: { permission: "stock.write" } }, async (req) => {
    const query = z.object({ show: z.enum(["expired", "soon", "later", "undated", "all"]), q: text(80).default("") }).parse(req.query);
    const like = `%${query.q.replace(/[\\%_]/g, "\\$&")}%`;
    return sql<Batch[]>`select b.id, b.item_id, i.name, i.unit, b.number, to_char(b.expiry, 'YYYY-MM-DD') as expiry, b.qty,
        round(b.qty * i.cost / 1000.0)::bigint as value, coalesce(b.expiry <= pharmacy_today(), false) as expired
      from batches b join items i on i.id = b.item_id
      where b.branch_id = ${req.me.branchId} and b.qty <> 0 and i.track_stock and (i.name ilike ${like} or i.alias ilike ${like} or b.number ilike ${like}) ${show[query.show]}
      order by b.expiry nulls last, i.name limit 500`;
  });

  /** Holds a batch and its stock still. The stock row goes first, as it does in a sale. */
  async function lockBatch(tx: Tx, me: Me, id: string) {
    const [found] = await tx<{ itemId: string }[]>`select item_id from batches where id = ${id} and branch_id = ${me.branchId}`;
    if (!found) throw notFound("Batch");
    await tx`select 1 from items where id = ${found.itemId} for update`;
    await tx`select 1 from stock where item_id = ${found.itemId} and branch_id = ${me.branchId} for update`;
    const [batch] = await tx<{ itemId: string; name: string; number: string; expiry: string | null; qty: number }[]>`
      select b.item_id, i.name, b.number, to_char(b.expiry, 'YYYY-MM-DD') as expiry, b.qty from batches b join items i on i.id = b.item_id where b.id = ${id}`;
    return batch!;
  }

  /** Says how many of a batch are really there. Zero writes it off. */
  app.post("/api/batches/:id/count", { config: { permission: "stock.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ qty: z.int().min(0).max(MAX_QTY), reason: text(200).min(1, "Give a reason") }).parse(req.body);
    return sql.begin(async (tx) => {
      const batch = await lockBatch(tx, req.me, id);
      const by = body.qty - batch.qty;
      if (by === 0) throw new AppError(409, "no_change", "The count matches the stock already recorded");
      await tx`insert into stock_movements ${tx({ itemId: batch.itemId, branchId: req.me.branchId, kind: "adjust", qty: by, reason: body.reason, staffId: req.me.id, batchId: id })}`;
      await audit(tx, req.me.id, "stock.count", batch.itemId, { name: batch.name, number: batch.number, expiry: batch.expiry, stock: body.qty, qty: by, reason: body.reason });
      return { qty: body.qty };
    });
  });

  /** Gives a batch number and expiry date to goods that were counted without one. */
  app.post("/api/batches/:id/date", { config: { permission: "stock.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const body = z.object({ number: batchFields.number, expiry: z.iso.date(), qty: z.int().min(1).max(MAX_QTY) }).parse(req.body);
    return sql.begin(async (tx) => {
      const batch = await lockBatch(tx, req.me, id);
      if (batch.expiry !== null) throw new AppError(409, "has_date", "This batch already has an expiry date");
      if (body.qty > batch.qty) throw new AppError(409, "not_enough", "There are not that many without a date");
      await tx`update batches set qty = qty - ${body.qty} where id = ${id}`;
      await tx`insert into batches ${tx({ ...body, itemId: batch.itemId, branchId: req.me.branchId })}
        on conflict (item_id, branch_id, number, expiry) do update set qty = batches.qty + excluded.qty`;
      await audit(tx, req.me.id, "batch.date", batch.itemId, { name: batch.name, ...body });
      return { qty: batch.qty - body.qty };
    });
  });

  /** Everyone who bought from a batch, for a recall. */
  app.get("/api/batches/:id/sales", { config: { permission: "stock.write" } }, async (req) => {
    const { id } = idParam.parse(req.params);
    const [batch] = await sql<{ itemId: string; number: string; expiry: string | null }[]>`
      select item_id, number, to_char(expiry, 'YYYY-MM-DD') as expiry from batches where id = ${id} and branch_id = ${req.me.branchId}`;
    if (!batch) throw notFound("Batch");
    return sql<BatchSale[]>`select s.id as sale_id, s.number, s.at, sum(-m.qty)::bigint as qty, c.name as customer_name, coalesce(nullif(c.phone, ''), null) as phone
      from batch_movements m join stock_movements k on k.id = m.movement_id
        join sales moved on moved.id = k.sale_id join sales s on s.id = coalesce(moved.refund_of, moved.id) left join customers c on c.id = s.customer_id
      where m.batch_id = ${id} group by s.id, c.id having sum(m.qty) < 0 order by s.number desc limit 1000`;
  });

  // ---- The register of controlled medicines

  app.get("/api/register", { config: { permission: "register.read" } }, async (req) => {
    const range = dayRange.parse(req.query);
    const { timezone } = await getSettings(sql);
    return sql<RegisterRow[]>`select s.id as sale_id, s.number, s.at, l.name, l.unit, l.qty,
        coalesce((select -sum(r.qty) from sale_lines r where r.refund_of_line = l.id), 0)::bigint as returned,
        coalesce((select string_agg(distinct nullif(b.number, ''), ', ') from stock_movements k join batch_movements m on m.movement_id = k.id
          join batches b on b.id = m.batch_id where k.sale_id = s.id and k.item_id = l.item_id), '') as batches,
        p.patient, p.id_card, p.doctor, p.doctor_reg, to_char(p.dated, 'YYYY-MM-DD') as dated, f.name as checked_by
      from prescriptions p join sales s on s.id = p.sale_id join sale_lines l on l.sale_id = s.id
        join medicines d on d.item_id = l.item_id and d.control = 'controlled' join staff f on f.id = p.checked_by
      where s.branch_id = ${req.me.branchId} and ${inDays(sql, range, timezone, "s.at")} order by s.number, l.position`;
  });
}
