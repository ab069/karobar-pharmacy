import { can, type Me } from "karobar-core/shared";
import { Field, SellScreen, useLang, useLoad, useWhen, type SaleExtra as Panel } from "karobar-core/ui";
import type { ComponentProps } from "react";
import type { Medicine, Prescription, SaleExtra } from "../shared.ts";

export function SellPage({ me }: { me: Me }) {
  return <SellScreen me={me} extra={can(me, "medicines.dispense") ? CheckPrescription : AskPharmacist} />;
}

/** The medicines on this bill that can't simply be handed over. */
function useWatched(lines: ComponentProps<Panel>["lines"]) {
  const medicines = useLoad<Medicine[]>("/medicines");
  return medicines.data?.flatMap((m) => {
    const line = lines.find((l) => l.item.id === m.itemId);
    return line ? [{ ...m, name: line.item.name }] : [];
  }) ?? [];
}
const names = (watched: { name: string }[]) => watched.map((m) => m.name).join(", ");

const AskPharmacist: Panel = ({ lines }) => {
  const { t } = useLang();
  const watched = useWatched(lines);
  return watched.length > 0 && <p className="rx short" role="alert">{t("A pharmacist has to sell this:")} <bdi>{names(watched)}</bdi></p>;
};

const CheckPrescription: Panel = ({ lines, value, onChange }) => {
  const { t } = useLang();
  const today = useWhen().today();
  const watched = useWatched(lines);
  if (watched.length === 0) return null;
  const extra = (value ?? { seen: [] }) as SaleExtra;
  const paper: Prescription = extra.prescription ?? { patient: "", idCard: "", doctor: "", doctorReg: "", dated: today };
  const text = (key: keyof Prescription, label: string, over: object = {}) => (
    <Field label={t(label)} value={paper[key]} maxLength={120} {...over}
      onChange={(e) => onChange({ ...extra, prescription: { ...paper, [key]: e.target.value } })} />
  );
  // Ticks the medicines it names and no others, so adding another one asks again.
  const tick = (label: string, these: typeof watched) => {
    const ids = these.map((m) => m.itemId);
    return ids.length > 0 && (
      <label className="check"><input type="checkbox" checked={ids.every((id) => extra.seen.includes(id))}
        onChange={(e) => onChange({ seen: [...extra.seen.filter((id) => !ids.includes(id)), ...(e.target.checked ? ids : [])], prescription: paper })} />
        <span>{t(label)} <bdi>{names(these)}</bdi></span></label>
    );
  };
  return (
    <fieldset className="rx">
      <legend>{t("Prescription")}</legend>
      {tick("I have seen the prescription for", watched.filter((m) => m.control !== "unsorted"))}
      {tick("Nobody has said yet who may buy this. I have checked that it may be sold:", watched.filter((m) => m.control === "unsorted"))}
      {watched.some((m) => m.control === "controlled") && <>
        <p className="hint">{t("Controlled medicine: this goes in the register.")}</p>
        <div className="pair">{text("patient", "Patient")}{text("idCard", "ID card number", { maxLength: 30, dir: "ltr", hint: t("For a child, a parent's.") })}</div>
        <div className="pair">{text("doctor", "Doctor")}{text("doctorReg", "Doctor's registration number", { maxLength: 40, dir: "ltr" })}</div>
        {text("dated", "Date on the prescription", { type: "date", max: today })}
      </>}
    </fieldset>
  );
};
