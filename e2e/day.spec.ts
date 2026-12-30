import { expect, test, type Page } from "@playwright/test";
import { accessible, fitsPhone, send, shot, signIn, signOut } from "./helpers.ts";

test.describe.configure({ mode: "serial" });

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
test.beforeAll(async ({ browser }) => {
  const page = await browser.newPage();
  await signIn(page, "owner");
  for (const [code, name, role] of [["sana", "Sana", "cashier"], ["farhan", "Farhan", "pharmacist"]]) await send(page, "/staff", { code, name, role, secret: "246810" });
  for (const [name, alias, category, price, cost, stock, control, number, days] of [
    ["Panadol 500mg", "Paracetamol", "Pain", 300, 210, 400, "free", "PK2291", 420], ["Brufen 400mg", "Ibuprofen", "Pain", 900, 640, 200, "free", "BR118", 60],
    ["Augmentin 625mg", "Co-amoxiclav", "Antibiotics", 5_400, 4_100, 60, "prescription", "AG7702", 210], ["Azomax 250mg", "Azithromycin", "Antibiotics", 7_800, 6_000, 36, "prescription", "AZ330", 25],
    ["Tramal 50mg", "Tramadol", "Controlled", 4_200, 3_300, 50, "controlled", "TR0915", 300], ["Risek 20mg", "Omeprazole", "Stomach", 2_600, 1_900, 140, "free", "RK551", 540],
    ["Ventolin inhaler", "Salbutamol", "Breathing", 45_000, 36_000, 12, "free", "VN8810", 80], ["ORS lemon", "Oral rehydration salts", "Stomach", 3_500, 2_400, 90, "free", "", 0],
  ] as const) {
    await send(page, "/medicines", { name, alias, category, price, cost, stock: stock * 1000, control, number, expiry: number ? inDays(days) : null, barcode: null, unit: "pc", taxRate: 0, reorderLevel: 0 });
  }
  await page.close();
});

const link = (page: Page, name: string) => page.getByRole("navigation").getByRole("link", { name }).click();
const openDrawer = async (page: Page) => {
  await page.getByLabel("Starting cash").fill("5000");
  await page.getByRole("button", { name: "Open drawer" }).click();
};
const pay = async (page: Page) => {
  await page.getByRole("button", { name: /Take payment/ }).click();
  await page.getByRole("button", { name: "Finish sale" }).click();
};

test("a cashier can't sell a prescription medicine, but a pharmacist can, and the register keeps it", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  await page.setViewportSize({ width: 1024, height: 768 });
  await signIn(page, "sana");
  await openDrawer(page);
  await page.getByRole("searchbox").fill("paracet");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Quantity of Panadol 500mg")).toHaveValue("1");
  await page.getByRole("button", { name: /^Augmentin/ }).click();
  await expect(page.getByText("A pharmacist has to sell this:")).toBeVisible();
  await accessible(page);
  await pay(page);
  await expect(page.getByRole("dialog").getByText("A pharmacist has to sell this. It needs a prescription.")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Remove Augmentin 625mg" }).click();
  await pay(page);
  await expect(page.getByRole("dialog")).toContainText("Payment taken");
  await page.keyboard.press("Escape");
  await signOut(page);

  await signIn(page, "farhan");
  await openDrawer(page);
  await page.getByRole("button", { name: /^Tramal/ }).click();
  await expect(page.getByLabel("Patient")).toBeVisible();
  await pay(page);
  await expect(page.getByRole("dialog").getByText("Confirm the prescription before you take payment")).toBeVisible();
  await page.keyboard.press("Escape");
  const seen = page.getByLabel(/I have seen the prescription/);
  await seen.check();
  // The tick was for one medicine, so adding another asks again.
  await page.getByRole("button", { name: /^Augmentin/ }).click();
  await expect(seen).not.toBeChecked();
  await page.getByRole("button", { name: "Remove Augmentin 625mg" }).click();
  await seen.check();
  await page.getByLabel("Patient").fill("Hina Aslam");
  await page.getByLabel("ID card number").fill("61101-0000000-0");
  await page.getByLabel("Doctor", { exact: true }).fill("Dr Farooq Ahmed");
  await page.getByLabel("Doctor's registration number").fill("12345-P");
  await page.getByLabel("Quantity of Tramal 50mg").fill("10");
  await accessible(page);
  await shot(page, "1-sell");
  await pay(page);
  await expect(page.getByRole("dialog")).toContainText("Payment taken");
  await page.keyboard.press("Escape");
  await expect(page.getByLabel("Patient")).toHaveCount(0);
  await link(page, "Register");
  await expect(page.getByRole("row", { name: /Tramal/ })).toContainText("TR0915");
  await expect(page.getByRole("row", { name: /Tramal/ })).toContainText("Hina Aslam");
  await accessible(page);
  await shot(page, "2-register");
  await page.emulateMedia({ media: "print" });
  await expect(page.locator(".on-paper")).toBeVisible();
  await expect(page.getByRole("navigation")).toBeHidden();
  await shot(page, "3-register-print");
  expect(problems).toEqual([]);
});

test("a manager receives a batch, sees what is going off, and traces a recall", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "owner");
  await link(page, "Medicines");
  await page.getByRole("button", { name: "Receive Panadol 500mg" }).click();
  await page.getByLabel("Quantity received").fill("100");
  await page.getByLabel("Batch number").fill("PK3000");
  await page.getByLabel("Expiry date").fill(inDays(40));
  await accessible(page);
  await page.getByRole("button", { name: "Add to stock" }).click();
  await expect(page.getByRole("row", { name: /Panadol/ })).toContainText("499 pc");
  await page.getByRole("button", { name: "Tramal 50mg", exact: true }).click();
  await expect(page.getByLabel("Who may buy it")).toHaveValue("controlled");
  await expect(page.getByLabel("Generic name (optional)")).toHaveValue("Tramadol");
  await accessible(page);
  await page.keyboard.press("Escape");

  await link(page, "Expiry");
  await expect(page.getByRole("row")).toHaveCount(5);
  await accessible(page);
  await shot(page, "4-expiry");
  await page.getByRole("button", { name: "Write off Azomax 250mg AZ330" }).click();
  await page.getByLabel("Reason").fill("Damaged box");
  await accessible(page);
  await page.getByRole("dialog").getByRole("button", { name: "Write off" }).click();
  await expect(page.getByRole("row")).toHaveCount(4);
  await page.getByRole("button", { name: "No expiry date" }).click();
  await page.getByRole("button", { name: "Set the date of ORS lemon" }).click();
  await page.getByLabel("Batch number").fill("OR1");
  await page.getByLabel("Expiry date").fill(inDays(300));
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Nothing here.")).toBeVisible();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByRole("searchbox").fill("TR0915");
  await page.getByRole("button", { name: "Who bought Tramal 50mg TR0915" }).click();
  await expect(page.getByRole("dialog").getByRole("row", { name: /#\d/ })).toContainText("10");
  await accessible(page);
  await page.keyboard.press("Escape");

  // A recall often comes after the last pack is sold.
  const id = crypto.randomUUID();
  await send(page, "/medicines", { id, name: "Flagyl 400mg", price: 500, cost: 300, stock: 2_000, control: "free", number: "FL9", expiry: inDays(90), barcode: null, unit: "pc", taxRate: 0, reorderLevel: 0 });
  await send(page, "/sales", { id: crypto.randomUUID(), lines: [{ itemId: id, qty: 2_000 }], payments: [{ method: "card", tendered: 1_000 }], expectedTotal: 1_000 });
  await page.getByRole("searchbox").fill("");
  await page.getByRole("button", { name: "Next 90 days" }).click();
  await page.getByRole("searchbox").fill("FL9");
  await page.getByRole("button", { name: "Search every batch, sold out ones too" }).click();
  await expect(page.getByRole("row", { name: /Flagyl/ })).toContainText("Sold out");
  await expect(page.getByRole("button", { name: /Write off/ })).toHaveCount(0);
  await accessible(page);
  await page.getByRole("button", { name: "Who bought Flagyl 400mg FL9" }).click();
  await expect(page.getByRole("dialog").getByRole("row", { name: /#\d/ })).toContainText("2");
});

test("imported medicines are sorted before a cashier sells them, and an old form undoes nothing", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, "owner");
  const ids = Array.from({ length: 3 }, () => crypto.randomUUID());
  await send(page, "/items/import", { items: ["Lexotanil 3mg", "Disprin", "Strepsils"].map((name, i) => ({ id: ids[i], name, price: 400, stock: 20_000 })) });
  await link(page, "Medicines");
  await expect(page.getByRole("status").filter({ hasText: "Nobody has said yet" })).toContainText("3");
  await page.getByRole("button", { name: "Sort them now" }).click();
  const sort = page.getByRole("dialog");
  await sort.getByRole("searchbox").fill("lexo");
  await sort.getByLabel("Lexotanil 3mg").check();
  await accessible(page);
  await shot(page, "6-sort");
  await sort.getByRole("button", { name: "Controlled: prescription and register" }).click();
  await expect(sort.getByLabel("Lexotanil 3mg")).toHaveCount(0);
  await sort.getByLabel("All 2 shown").check();
  await sort.getByRole("button", { name: "Anyone" }).click();
  await expect(sort).toContainText("All sorted.");
  await page.keyboard.press("Escape");
  await expect(page.getByText("Nobody has said yet")).toHaveCount(0);

  await page.getByRole("button", { name: "Disprin", exact: true }).click();
  const res = await page.request.patch(`/api/medicines/${ids[1]}`, { data: { price: 650, control: "prescription" }, headers: { "x-karobar": "1" } });
  expect(res.ok()).toBe(true);
  await page.getByLabel("Name", { exact: true }).fill("Disprin 300mg");
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("row", { name: /Disprin 300mg/ })).toContainText("6.50");
  expect(await (await page.request.get("/api/medicines")).json()).toContainEqual({ itemId: ids[1], control: "prescription" });
});

test("works in Urdu on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "owner");
  await page.getByRole("button", { name: "اردو" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "میعاد" }).click();
  await expect(page.getByRole("row", { name: /Brufen/ })).toBeVisible();
  await accessible(page);
  await shot(page, "5-urdu");
  await fitsPhone(page);
  await page.getByRole("button", { name: "English" }).click();
  await fitsPhone(page);
});
