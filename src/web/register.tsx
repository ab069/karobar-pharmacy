import { formatDecimal } from "karobar-core/shared";
import { DayRange, Loaded, useDayRange, useLang, useLoad, useSettings, useWhen } from "karobar-core/ui";
import { createPortal } from "react-dom";
import type { RegisterRow } from "../shared.ts";
import { day } from "./batches.tsx";

export function RegisterScreen() {
  const { t } = useLang();
  const { settings } = useSettings();
  const [range, setRange] = useDayRange();
  const rows = useLoad<RegisterRow[]>(`/register?from=${range.from}&to=${range.to}`);
  return (
    <section className="wide">
      <div className="title"><h1>{t("Controlled medicines")}</h1><div className="range">
        <DayRange range={range} onChange={setRange} />
        <button type="button" disabled={!rows.data?.length} onClick={() => window.print()}>{t("Print")}</button></div></div>
      <Loaded from={rows}>{(all) => all.length === 0 ? <p className="quiet">{t("No controlled medicine was sold on these days.")}</p> : <>
        <div className="scroll" role="region" aria-label={t("Register")} tabIndex={0}><Entries rows={all} /></div>
        {createPortal(<div className="print-only on-paper"><h1><bdi>{settings.shopName}</bdi></h1>
          <p>{t("Controlled medicines")}, <bdi dir="ltr">{day(range.from)} – {day(range.to)}</bdi></p><Entries rows={all} /></div>, document.body)}
      </>}</Loaded>
    </section>
  );
}

function Entries({ rows }: { rows: RegisterRow[] }) {
  const { t } = useLang();
  const when = useWhen();
  return (
    <table className="ledger rows register">
      <thead><tr><th>{t("Receipt")}</th><th>{t("Medicine")}</th><th>{t("Patient")}</th><th>{t("Doctor")}</th><th>{t("Sold by")}</th></tr></thead>
      <tbody>{rows.map((r) => (
        <tr key={`${r.saleId} ${r.name}`}>
          <td><bdi dir="ltr" className="num">#{r.number}</bdi><small>{when.full(r.at)}</small></td>
          <td><bdi>{r.name}</bdi><small><bdi dir="ltr" className="num">{formatDecimal(r.qty, 3)} {r.unit}</bdi> {r.batches && <>{t("Batch")} <bdi dir="ltr">{r.batches}</bdi></>}
            {r.returned > 0 && <> <span className="tag">{t("{n} returned", { n: formatDecimal(r.returned, 3) })}</span></>}</small></td>
          <td><bdi>{r.patient}</bdi><small><bdi dir="ltr" className="num">{r.idCard}</bdi></small></td>
          <td><bdi>{r.doctor}</bdi><small><bdi dir="ltr" className="num">{r.doctorReg}</bdi> <bdi dir="ltr">{day(r.dated)}</bdi></small></td>
          <td><bdi>{r.checkedBy}</bdi></td>
        </tr>
      ))}</tbody>
    </table>
  );
}
