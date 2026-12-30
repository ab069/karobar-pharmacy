import { randomUUID } from "node:crypto";
import { checkAccess, openShop, PIN, sale, today, type Call, type Shop } from "karobar-core/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { product } from "../src/product.ts";
import type { Batch, Control } from "../src/shared.ts";

let shop: Shop;
let owner: Call, manager: Call, pharmacist: Call, cashier: Call;
beforeAll(async () => {
  shop = await openShop(product);
  [owner, manager, pharmacist, cashier] = await Promise.all(["owner", "manager", "pharmacist", "cashier"].map((r) => shop.as(r))) as [Call, Call, Call, Call];
  for (const who of [manager, pharmacist, cashier]) await who("POST", "/api/shift/open", { openingFloat: 0 });
});
// Whatever a test did, what the batches hold must still add up to the stock.
afterAll(async () => {
  expect(await shop.sql`select k.item_id from stock k left join batches b on b.item_id = k.item_id and b.branch_id = k.branch_id
    group by k.item_id, k.branch_id, k.qty having coalesce(sum(b.qty), 0) <> k.qty`).toEqual([]);
  expect(await shop.sql`select b.id from batches b left join batch_movements m on m.batch_id = b.id
    group by b.id having coalesce(sum(m.qty), 0) - coalesce((select sum(d.qty) from batch_dates d where d.batch_id = b.id), 0)
      + coalesce((select sum(d.qty) from batch_dates d join batches f on f.id = d.batch_id
        where f.item_id = b.item_id and f.branch_id = b.branch_id and d.number = b.number and d.expiry = b.expiry), 0) <> b.qty`).toEqual([]);
  await shop.close();
});

const inDaysFromNow = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const medicine = async (control: Control = "free", over: object = {}) => {
  const res = await manager("POST", "/api/medicines", { name: `Panadol ${randomUUID().slice(0, 6)}`, alias: "Paracetamol", barcode: null, unit: "tablet",
    price: 200, cost: 100, taxRate: 0, reorderLevel: 0, stock: 0, control, ...over });
  if (res.status !== 201) throw new Error(JSON.stringify(res.body));
  return res.body as { id: string; name: string; stock: number };
};
const arrive = (id: string, qty: number, number: string, days: number | null, over: object = {}) =>
  manager("POST", `/api/medicines/${id}/receive`, { id: randomUUID(), qty, number, expiry: days === null ? null : inDaysFromNow(days), reason: "", ...over });
/** Goods that have already gone off can't be received, so age them in the database. */
const expire = (id: string, number: string) => shop.sql`update batches set expiry = current_date - 5 where item_id = ${id} and number = ${number}`;
const batchesOf = async (id: string) => Object.fromEntries((await shop.sql<{ number: string; qty: number }[]>`
  select number, qty from batches where item_id = ${id} and branch_id = main_branch() order by expiry`).map((b) => [b.number, b.qty]));
const listed = async (name: string, show = "all"): Promise<Batch[]> => (await manager("GET", `/api/batches?show=${show}&q=${encodeURIComponent(name)}`)).body.batches;

const buyers = (id: string) => manager("GET", `/api/batches/${id}/sales`);
const card = (amount: number) => ({ payments: [{ method: "card", tendered: amount }] });

describe("batches", () => {
  it("sells what expires first, across batches, and never what has expired", async () => {
    const m = await medicine();
    await arrive(m.id, 10_000, "LATE", 300);
    await arrive(m.id, 5_000, "SOON", 20);
    await arrive(m.id, 4_000, "OLD", 5);
    await expire(m.id, "OLD");
    expect((await cashier("POST", "/api/sales", sale(m, 7_000, 1_400))).status).toBe(201);
    expect(await batchesOf(m.id)).toEqual({ OLD: 4_000, SOON: 0, LATE: 8_000 });
    const tooMuch = await cashier("POST", "/api/sales", sale(m, 9_000, 1_800));
    expect([tooMuch.status, tooMuch.body.code]).toEqual([409, "expired"]);
    expect(await batchesOf(m.id)).toEqual({ OLD: 4_000, SOON: 0, LATE: 8_000 });
  });

  it("still sells when the count was wrong and nothing expired is involved", async () => {
    const m = await medicine("free", { stock: 1_000 });
    expect((await cashier("POST", "/api/sales", sale(m, 3_000, 600))).status).toBe(201);
    expect(await batchesOf(m.id)).toEqual({ "": -2_000 });
  });

  it("puts a refund back in the batches it came from, piece by piece", async () => {
    const m = await medicine();
    await arrive(m.id, 2_000, "A", 30);
    await arrive(m.id, 5_000, "B", 60);
    const { body: sold } = await manager("POST", "/api/sales", sale(m, 4_000, 800));
    expect(await batchesOf(m.id)).toEqual({ A: 0, B: 3_000 });
    const back = (qty: number) => manager("POST", `/api/sales/${sold.id}/refund`, { id: randomUUID(), lines: [{ lineId: sold.lines[0].id, qty }], method: "cash", reason: "Wrong one" });
    await back(3_000);
    expect(await batchesOf(m.id)).toEqual({ A: 1_000, B: 5_000 });
    await back(1_000);
    expect(await batchesOf(m.id)).toEqual({ A: 2_000, B: 5_000 });
  });

  it("holds together when many tills sell and stock arrives at once", async () => {
    const m = await medicine();
    await arrive(m.id, 5_000, "A", 30);
    await arrive(m.id, 50_000, "B", 60);
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => i % 4 === 3 ? arrive(m.id, 1_000, "C", 90)
      : [cashier, pharmacist, manager][i % 3]!("POST", "/api/sales", sale(m, 2_000, 400))));
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(await batchesOf(m.id)).toEqual({ A: 0, B: 37_000, C: 3_000 });
  });

  it("receives once when the answer got lost, and refuses goods that are already out of date", async () => {
    const m = await medicine();
    const id = randomUUID();
    for (let i = 0; i < 2; i++) expect((await arrive(m.id, 6_000, "A1", 100, { id })).body.stock).toBe(6_000);
    expect((await arrive(m.id, 6_000, "A2", 100, { id })).body.code).toBe("already_saved");
    expect((await arrive(m.id, 6_000, "A3", -1)).body.code).toBe("expired");
    expect((await arrive(m.id, 6_000, "A3", null)).body.message).toContain("expiry date");
  });

  it("keeps the batch when goods go to another branch", async () => {
    const m = await medicine();
    await arrive(m.id, 2_000, "A", 30);
    await arrive(m.id, 5_000, "B", 60);
    const { body: city } = await owner("POST", "/api/branches", { name: `City ${randomUUID()}` });
    await manager("POST", `/api/items/${m.id}/stock`, { kind: "transfer", id: randomUUID(), qty: 3_000, toBranch: city.id, reason: "" });
    expect(await batchesOf(m.id)).toEqual({ A: 0, B: 4_000 });
    const there = await shop.sql<{ number: string; qty: number }[]>`select number, qty from batches where item_id = ${m.id} and branch_id = ${city.id} order by number`;
    expect(there.map((b) => [b.number, b.qty])).toEqual([["A", 2_000], ["B", 1_000]]);
  });

  it("lists what is going off, writes it off, and dates goods that had no date", async () => {
    const m = await medicine("free", { stock: 8_000 });
    await arrive(m.id, 3_000, "OLD", 5);
    await arrive(m.id, 3_000, "FAR", 400);
    await expire(m.id, "OLD");
    expect((await listed(m.name, "soon")).map((b) => [b.number, b.expired, b.value])).toEqual([["OLD", true, 300]]);
    const [old] = await listed(m.name, "expired");
    expect((await manager("POST", `/api/batches/${old!.id}/count`, { qty: 0, reason: "Expired" })).status).toBe(200);
    const [undated] = await listed(m.name, "undated");
    const date = { id: randomUUID(), number: "N7", expiry: inDaysFromNow(50), qty: 9_000 };
    expect((await manager("POST", `/api/batches/${undated!.id}/date`, date)).body.code).toBe("not_enough");
    for (let i = 0; i < 2; i++) expect((await manager("POST", `/api/batches/${undated!.id}/date`, { ...date, qty: 6_000 })).body.qty).toBe(2_000);
    expect((await manager("POST", `/api/batches/${undated!.id}/date`, { ...date, qty: 1_000 })).body.code).toBe("already_saved");
    expect(await batchesOf(m.id)).toEqual({ "": 2_000, "OLD": 0, "FAR": 3_000, "N7": 6_000 });
  });

  it("finds everyone who bought from a recalled batch", async () => {
    const m = await medicine();
    await arrive(m.id, 9_000, "BAD", 30);
    const { body: hina } = await cashier("POST", "/api/customers", { id: randomUUID(), name: "Hina", phone: "0300 5550101" });
    await cashier("POST", "/api/sales", sale(m, 2_000, 400, { customerId: hina.id }));
    const { body: returned } = await manager("POST", "/api/sales", sale(m, 1_000, 200));
    await manager("POST", `/api/sales/${returned.id}/refund`, { id: randomUUID(), lines: [{ lineId: returned.lines[0].id, qty: 1_000 }], method: "cash", reason: "x" });
    const [bad] = await listed(m.name);
    expect((await buyers(bad!.id)).body.sales).toMatchObject([{ customerName: "Hina", phone: "0300 5550101", qty: 2_000 }]);
  });

  it("still finds the buyers of a batch that sold out", async () => {
    const m = await medicine();
    await arrive(m.id, 2_000, "GONE", 30);
    await cashier("POST", "/api/sales", sale(m, 2_000, 400));
    expect(await listed("")).not.toContainEqual(expect.objectContaining({ itemId: m.id }));
    const [gone] = await listed(m.name);
    expect(gone).toMatchObject({ number: "GONE", qty: 0 });
    expect((await buyers(gone!.id)).body.sales).toMatchObject([{ qty: 2_000 }]);
  });

  it("keeps a buyer in a recall when nobody knows which batch came back", async () => {
    const m = await medicine();
    await arrive(m.id, 2_000, "A", 30);
    await arrive(m.id, 2_000, "B", 60);
    const { body: sold } = await manager("POST", "/api/sales", sale(m, 4_000, 800));
    const back = (qty: number) => manager("POST", `/api/sales/${sold.id}/refund`, { id: randomUUID(), lines: [{ lineId: sold.lines[0].id, qty }], method: "cash", reason: "x" });
    const held = async () => Promise.all((await listed(m.name)).map(async (b) => (await buyers(b.id)).body.sales.map((s: { qty: number }) => s.qty)));
    await back(2_000);
    expect(await held()).toEqual([[2_000], [2_000]]);
    await back(2_000);
    expect(await held()).toEqual([[], []]);
  });

  it("follows a recalled batch into other branches for the owner, and tells a manager what is missing", async () => {
    const m = await medicine();
    await arrive(m.id, 5_000, "RC", 30);
    const { body: city } = await owner("POST", "/api/branches", { name: `City ${randomUUID()}` });
    await manager("POST", `/api/items/${m.id}/stock`, { kind: "transfer", id: randomUUID(), qty: 3_000, toBranch: city.id, reason: "" });
    await owner("POST", "/api/staff", { code: "citytill", name: "City", role: "cashier", secret: PIN, branchId: city.id });
    const there = await shop.as("citytill");
    expect((await there("POST", "/api/sales", sale(m, 1_000, 200, card(200)))).status).toBe(201);
    const [here] = await listed(m.name);
    expect((await owner("GET", `/api/batches/${here!.id}/sales`)).body).toMatchObject({ everyBranch: true, sales: [{ branchName: city.name, qty: 1_000 }] });
    expect((await manager("GET", `/api/batches/${here!.id}/sales`)).body).toEqual({ everyBranch: false, sales: [] });
    const all = (await owner("GET", `/api/batches?show=all&q=${encodeURIComponent(m.name)}`)).body.batches;
    expect(all.map((b: Batch) => [b.here, b.qty]).toSorted()).toEqual([[false, 2_000], [true, 2_000]]);
    expect(await listed(m.name)).toHaveLength(1);
    const elsewhere = all.find((b: Batch) => !b.here);
    expect((await manager("GET", `/api/batches/${elsewhere.id}/sales`)).status).toBe(404);
    expect((await manager("POST", `/api/batches/${elsewhere.id}/count`, { qty: 0, reason: "x" })).status).toBe(404);
  });

  it("sends no expired goods to a branch, and a short count leaves them on the list", async () => {
    const m = await medicine();
    await arrive(m.id, 4_000, "OLD", 5);
    await arrive(m.id, 10_000, "GOOD", 60);
    await expire(m.id, "OLD");
    const { body: city } = await owner("POST", "/api/branches", { name: `City ${randomUUID()}` });
    const send = (qty: number) => manager("POST", `/api/items/${m.id}/stock`, { kind: "transfer", id: randomUUID(), qty, toBranch: city.id, reason: "" });
    expect((await send(4_000)).status).toBe(201);
    expect(await batchesOf(m.id)).toEqual({ OLD: 4_000, GOOD: 6_000 });
    const refused = await send(7_000);
    expect([refused.status, refused.body.message]).toEqual([409, expect.stringContaining("has expired")]);
    await manager("POST", `/api/items/${m.id}/stock`, { kind: "count", stock: 8_000, reason: "Broken" });
    expect(await batchesOf(m.id)).toEqual({ OLD: 4_000, GOOD: 4_000 });
  });

  it("won't stop counting a medicine that still has stock", async () => {
    const m = await medicine();
    await arrive(m.id, 1_000, "OLD", 5);
    await expire(m.id, "OLD");
    for (const url of ["/api/medicines", "/api/items"]) expect((await manager("PATCH", `${url}/${m.id}`, { trackStock: false })).status).toBe(409);
  });
});

describe("prescriptions", () => {
  const paper = { patient: "Hina Aslam", idCard: "61101-1234567-8", doctor: "Dr Farooq", doctorReg: "PMC-1234", dated: inDaysFromNow(-1) };

  it("lets only a pharmacist sell a prescription medicine, once it was seen", async () => {
    const m = await medicine("prescription", { stock: 50_000 });
    const before = (await manager("GET", "/api/items")).body.find((i: { id: string }) => i.id === m.id).stock;
    expect((await cashier("POST", "/api/sales", sale(m, 1_000, 200, { extra: { seen: [m.id] } }))).body.code).toBe("needs_pharmacist");
    expect((await pharmacist("POST", "/api/sales", sale(m, 1_000, 200))).body.code).toBe("no_prescription");
    expect((await manager("GET", "/api/items")).body.find((i: { id: string }) => i.id === m.id).stock).toBe(before);
    expect((await pharmacist("POST", "/api/sales", sale(m, 1_000, 200, { extra: { seen: [m.id] } }))).status).toBe(201);
  });

  it("writes a controlled medicine in the register, once, with its batch", async () => {
    const m = await medicine("controlled");
    await arrive(m.id, 30_000, "CTL9", 200);
    expect((await pharmacist("POST", "/api/sales", sale(m, 1_000, 200, { extra: { seen: [m.id] } }))).body.message).toContain("ID card");
    expect((await pharmacist("POST", "/api/sales", sale(m, 1_000, 200, { extra: { seen: [m.id], prescription: { ...paper, dated: inDaysFromNow(3) } } }))).body.code).toBe("bad_date");
    const body = sale(m, 10_000, 2_000, { extra: { seen: [m.id], prescription: paper } });
    for (let i = 0; i < 2; i++) expect((await pharmacist("POST", "/api/sales", body)).status).toBe(201);
    const rows = (await pharmacist("GET", `/api/register?${today()}`)).body.filter((r: { name: string }) => r.name === m.name);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ...paper, qty: 10_000, returned: 0, batches: "CTL9", checkedBy: "pharmacist" });
    // What was controlled when it was sold stays in the register, whatever the medicine is called later.
    await manager("PATCH", `/api/medicines/${m.id}`, { control: "free" });
    expect((await pharmacist("GET", `/api/register?${today()}`)).body.filter((r: { name: string }) => r.name === m.name)).toHaveLength(1);
    await expect(shop.sql`delete from prescriptions`).rejects.toThrow("append-only");
  });

  it("needs an ID card and a known batch for the register", async () => {
    const m = await medicine("controlled", { stock: 5_000 });
    const sell = (over: object = {}) => pharmacist("POST", "/api/sales", sale(m, 1_000, 200, { extra: { seen: [m.id], prescription: { ...paper, ...over } } }));
    expect((await sell()).body.code).toBe("no_batch");
    await arrive(m.id, 5_000, "K1", 90);
    expect((await sell({ idCard: "" })).body.code).toBe("no_prescription");
    expect((await sell()).status).toBe(201);
  });

  it("doesn't let one tick cover another medicine", async () => {
    const [a, b] = [await medicine("prescription", { stock: 5_000 }), await medicine("prescription", { stock: 5_000 })];
    const both = { ...sale(a, 1_000, 400), lines: [a, b].map((m) => ({ itemId: m.id, qty: 1_000 })) };
    expect((await pharmacist("POST", "/api/sales", { ...both, extra: { seen: [a.id] } })).body.code).toBe("no_prescription");
    expect((await pharmacist("POST", "/api/sales", { ...both, extra: { seen: [a.id, b.id] } })).status).toBe(201);
  });

  it("keeps imported medicines for a pharmacist until a manager sorts them", async () => {
    const id = randomUUID();
    await manager("POST", "/api/items/import", { items: [{ id, name: `Tramal ${id.slice(0, 6)}`, price: 200, stock: 9_000 }] });
    const m = { id, name: "Tramal" };
    expect((await cashier("GET", "/api/medicines")).body).toContainEqual({ itemId: id, control: "unsorted" });
    expect((await cashier("POST", "/api/sales", sale(m, 1_000, 200))).body.code).toBe("needs_pharmacist");
    expect((await pharmacist("POST", "/api/sales", sale(m, 1_000, 200, { extra: { seen: [id] } }))).status).toBe(201);
    expect((await manager("POST", "/api/medicines/sort", { itemIds: [id], control: "free" })).body).toEqual({ sorted: 1 });
    expect((await manager("POST", "/api/medicines/sort", { itemIds: [id], control: "controlled" })).body).toEqual({ sorted: 0 });
    expect((await cashier("POST", "/api/sales", sale(m, 1_000, 200))).status).toBe(201);
  });

  it("changes a price without touching who may buy it", async () => {
    const m = await medicine("controlled");
    await manager("PATCH", `/api/medicines/${m.id}`, { price: 300 });
    expect((await cashier("GET", "/api/medicines")).body).toContainEqual({ itemId: m.id, control: "controlled" });
  });

  it("logs a change to how a medicine is controlled", async () => {
    const m = await medicine("controlled");
    await manager("PATCH", `/api/medicines/${m.id}`, { control: "free", price: 300 });
    const [log] = await shop.sql`select detail from audit_log where action = 'medicine.control' and entity_id = ${m.id}`;
    expect(log!.detail).toMatchObject({ from: { control: "controlled" }, to: { control: "free" } });
  });
});

it("lets each role do its own job and no more", async () => {
  const till = ["cashier", "pharmacist", "manager"];
  expect(await checkAccess(shop, {
    "GET /api/medicines": till, "POST /api/medicines": ["manager"], "POST /api/medicines/sort": ["manager"], "PATCH /api/medicines/:id": ["manager"], "POST /api/medicines/:id/receive": ["manager"],
    "GET /api/batches?show=all": ["manager"], "POST /api/batches/:id/count": ["manager"], "POST /api/batches/:id/date": ["manager"], "GET /api/batches/:id/sales": ["manager"],
    "GET /api/register?from=2026-01-01&to=2026-01-02": ["pharmacist", "manager"],
    "POST /api/sales": till, "GET /api/items": till, "GET /api/customers": till, "GET /api/shift": till, "POST /api/items": ["manager"],
  }, ["/api/medicines", "/api/batches", "/api/register"])).toEqual([]);
});
