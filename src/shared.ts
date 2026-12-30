export const controls = ["free", "prescription", "controlled"] as const;
export type Control = (typeof controls)[number];

/** `unsorted`: nobody has said yet who may buy it, as after an import. Until then only a pharmacist can sell it. */
export interface Medicine { itemId: string; control: Control | "unsorted" }
export interface Batch {
  id: string; itemId: string; name: string; unit: string; number: string; expiry: string | null; qty: number;
  /** What the goods cost, in paisa. */
  value: number;
  expired: boolean;
  branchName: string;
  /** In the branch of the person looking, so they can count it. */
  here: boolean;
}
/** The first batches of a list, with how many there are and what all of them cost. */
export interface BatchList { batches: Batch[]; count: number; value: number }
export interface BatchSale {
  saleId: string; number: number; at: string; branchName: string; customerName: string | null; phone: string | null;
  /** The most of this batch the buyer may still have. After a part return of a sale from two batches, nobody knows which came back. */
  qty: number;
}
export interface Recall { sales: BatchSale[]; everyBranch: boolean }
export interface RegisterRow {
  saleId: string; number: number; at: string; name: string; unit: string; qty: number; returned: number; batches: string;
  patient: string; idCard: string; doctor: string; doctorReg: string; dated: string; checkedBy: string;
}
/** What the till sends along with a sale that needs a prescription. */
export interface Prescription { patient: string; idCard: string; doctor: string; doctorReg: string; dated: string }
export interface SaleExtra {
  /** The medicines whose prescription was seen, so a tick can't carry over to one added later. */
  seen: string[];
  prescription?: Prescription;
}
