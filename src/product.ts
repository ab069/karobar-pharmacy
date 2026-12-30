import { fileURLToPath } from "node:url";
import type { Product } from "karobar-core/server";
import { medicineRoutes, onSale } from "./medicines.ts";

const path = (to: string) => fileURLToPath(new URL(to, import.meta.url));
const cashier = ["items.read", "sales.create", "sales.read", "shift.use", "customers.read", "customers.write"];
const pharmacist = [...cashier, "medicines.dispense", "register.read"];

export const product: Product = {
  webRoot: path("../dist"),
  migrations: { name: "pharmacy", dir: path("../migrations") },
  roles: { pharmacist, manager: pharmacist },
  routes: medicineRoutes,
  onSale,
};
