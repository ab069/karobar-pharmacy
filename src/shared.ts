export const controls = ["free", "prescription", "controlled"] as const;
export type Control = (typeof controls)[number];

export interface Medicine { itemId: string; control: Control }
export interface Batch {
  id: string; itemId: string; name: string; unit: string; number: string; expiry: string | null; qty: number;
  /** What the goods cost, in paisa. */
  value: number;
  expired: boolean;
}
export interface BatchSale { saleId: string; number: number; at: string; qty: number; customerName: string | null; phone: string | null }
export interface RegisterRow {
  saleId: string; number: number; at: string; name: string; unit: string; qty: number; returned: number; batches: string;
  patient: string; idCard: string; doctor: string; doctorReg: string; dated: string; checkedBy: string;
}
/** What the till sends along with a sale that needs a prescription. */
export interface Prescription { patient: string; idCard: string; doctor: string; doctorReg: string; dated: string }
export type SaleExtra = { seen: true; prescription?: Prescription };
