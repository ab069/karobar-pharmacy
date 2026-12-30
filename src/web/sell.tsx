import { can, type Me } from "karobar-core/shared";
import { Field, SellScreen, useLang, useLoad, useWhen, type SaleExtra as Panel } from "karobar-core/ui";
import type { ComponentProps } from "react";
import type { Medicine, Prescription, SaleExtra } from "../shared.ts";

export function SellPage({ me }: { me: Me }) {
  return <SellScreen me={me} extra={can(me, "medicines.dispense") ? CheckPrescription : AskPharmacist} />;
}

/** The medicines on this bill that need a prescription. */
function useWatched(lines: ComponentProps<Panel>["lines"]) {
  const medicines = useLoad<Medicine[]>("/medicines");
  const watched = medicines.data?.filter((m) => lines.some((l) => l.item.id === m.itemId)) ?? [];
  return { names: watched.map((m) => lines.find((l) => l.item.id === m.itemId)!.item.name), controlled: watched.some((m) => m.control === "controlled") };
}

const AskPharmacist: Panel = ({ lines }) => {
  const { t } = useLang();
  const { names } = useWatched(lines);
  return names.length > 0 && <p className="rx short" role="alert">{t("A pharmacist has to sell this:")} <bdi>{names.join(", ")}</bdi></p>;
};

const CheckPrescription: Panel = ({ lines, value, onChange }) => {
  const { t } = useLang();
  const today = useWhen().today();
  const { names, controlled } = useWatched(lines);
  if (names.length === 0) return null;
  const extra = value as SaleExtra | null;
  const paper: Prescription = extra?.prescription ?? { patient: "", idCard: "", doctor: "", doctorReg: "", dated: today };
  const text = (key: keyof Prescription, label: string, over: object = {}) => (
    <Field label={t(label)} value={paper[key]} maxLength={120} {...over}
      onChange={(e) => onChange({ ...extra, prescription: { ...paper, [key]: e.target.value } })} />
  );
  return (
    <fieldset className="rx">
      <legend>{t("Prescription")}</legend>
      <label className="check"><input type="checkbox" checked={!!extra?.seen} onChange={(e) => onChange({ ...extra, seen: e.target.checked, prescription: paper })} />
        <span>{t("I have seen the prescription for")} <bdi>{names.join(", ")}</bdi></span></label>
      {controlled && <>
        <p className="hint">{t("Controlled medicine: this goes in the register.")}</p>
        <div className="pair">{text("patient", "Patient")}{text("idCard", "ID card number", { maxLength: 30, dir: "ltr" })}</div>
        <div className="pair">{text("doctor", "Doctor")}{text("doctorReg", "Doctor's registration number", { maxLength: 40, dir: "ltr" })}</div>
        {text("dated", "Date on the prescription", { type: "date", max: today })}
      </>}
    </fieldset>
  );
};
