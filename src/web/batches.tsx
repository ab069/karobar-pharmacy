import { formatDecimal } from "karobar-core/shared";
import { api, ApiError, Dialog, Field, Form, Loaded, Money, newId, readNumber, useLang, useLoad, useSettled, useWhen } from "karobar-core/ui";
import { useRef, useState } from "react";
import type { Batch, BatchList, Recall } from "../shared.ts";

const views = [["soon", "Next 90 days"], ["later", "Next 180 days"], ["expired", "Expired"], ["undated", "No expiry date"], ["all", "All"]] as const;

/** A plain date has no time zone, so it is shown exactly as it was typed. */
const plain = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "medium" });
export const day = (date: string) => plain.format(new Date(date));

export function BatchesScreen() {
  const { t } = useLang();
  const today = useWhen().today();
  const [view, setView] = useState<(typeof views)[number][0]>("soon");
  const [search, setSearch] = useState("");
  const q = useSettled(search);
  const batches = useLoad<BatchList>(`/batches?show=${view}&q=${encodeURIComponent(q)}`);
  const dateId = useRef(newId());
  const [open, setOpen] = useState<{ kind: "count" | "off" | "date" | "sales"; batch: Batch }>();
  const close = () => { setOpen(undefined); void batches.reload(); };
  const writeOff = open?.kind === "off";
  const left = (expiry: string) => Math.round((Date.parse(expiry) - Date.parse(today)) / 86_400_000);
  return (
    <section>
      <h1>{t("Expiry")}</h1>
      <div className="filters">
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label={t("Find a medicine or batch")} placeholder={t("Find a medicine or batch")} />
        <div className="chips" role="group" aria-label={t("Show")}>{views.map(([id, label]) => (
          <button key={id} type="button" aria-pressed={id === view} onClick={() => setView(id)}>{t(label)}</button>
        ))}</div>
      </div>
      <Loaded from={batches}>{({ batches: rows, count, value }) => rows.length === 0 ? <p className="quiet">{t("Nothing here.")}{" "}
        {q && view !== "all" && <button type="button" className="link" onClick={() => setView("all")}>{t("Search every batch, sold out ones too")}</button>}</p> : <>
        <p>{t("Cost of these goods:")} <strong><Money value={value} /></strong></p>
        {count > rows.length && <p className="quiet">{t("Showing the first {n} of {all}. Search to find the rest.", { n: rows.length, all: count })}</p>}
        <div className="scroll"><table className="ledger rows">
          <thead><tr><th>{t("Medicine")}</th><th>{t("Batch")}</th><th>{t("Expiry date")}</th><th className="end">{t("In stock")}</th><th>{t("What to do")}</th></tr></thead>
          <tbody>{rows.map((b) => (
            <tr key={b.id}>
              <td><bdi>{b.name}</bdi></td>
              <td><bdi dir="ltr" className="num">{b.number}</bdi>{!b.here && <small><bdi>{b.branchName}</bdi></small>}</td>
              <td>{b.expiry ? <><bdi dir="ltr" className="num">{day(b.expiry)}</bdi> {b.expired ? <span className="tag">{t("Expired")}</span> : left(b.expiry) <= 90 && <span className="tag wait">{t("{n} days left", { n: left(b.expiry) })}</span>}</>
                : <span className="quiet">{t("No date")}</span>}</td>
              <td className="end"><bdi dir="ltr" className="num">{formatDecimal(b.qty, 3)} {b.unit}</bdi>{b.qty === 0 && <> <span className="tag">{t("Sold out")}</span></>}</td>
              <td><div className="pair">
                {b.here && (b.expiry ? b.qty > 0 && <button type="button" aria-label={t("Write off {name}", { name: `${b.name} ${b.number}` })} onClick={() => setOpen({ kind: "off", batch: b })}>{t("Write off")}</button>
                  : b.qty > 0 && <button type="button" aria-label={t("Set the date of {name}", { name: b.name })} onClick={() => setOpen({ kind: "date", batch: b })}>{t("Set date")}</button>)}
                {b.here && <button type="button" aria-label={t("Count {name}", { name: `${b.name} ${b.number}` })} onClick={() => setOpen({ kind: "count", batch: b })}>{t("Count")}</button>}
                <button type="button" aria-label={t("Who bought {name}", { name: `${b.name} ${b.number}` })} onClick={() => setOpen({ kind: "sales", batch: b })}>{t("Buyers")}</button>
              </div></td>
            </tr>
          ))}</tbody>
        </table></div>
      </>}</Loaded>

      {open?.kind === "sales" && <Buyers batch={open.batch} onClose={close} />}
      {open?.kind === "date" && (
        <Dialog title={t("Set the date of {name}", { name: open.batch.name })} onClose={close}>
          <Form submit={t("Save")} onSubmit={async (data) => {
            try {
              await api("POST", `/batches/${open.batch.id}/date`, { id: dateId.current, number: data.get("number"), expiry: data.get("expiry"), qty: readNumber(data, "qty") });
            } catch (e) {
              if (e instanceof ApiError && e.code === "already_saved") { dateId.current = newId(); void batches.reload(); }
              throw e;
            }
            dateId.current = newId();
            close();
          }}>
            <Field label={t("Batch number")} name="number" maxLength={40} dir="ltr" autoFocus />
            <Field label={t("Expiry date")} name="expiry" type="date" required />
            <Field label={t("How many have this date")} name="qty" inputMode="decimal" required defaultValue={formatDecimal(open.batch.qty, 3)} dir="ltr" />
          </Form>
        </Dialog>
      )}
      {(open?.kind === "count" || open?.kind === "off") && (
        <Dialog title={t(writeOff ? "Write off {name}" : "Count {name}", { name: `${open.batch.name} ${open.batch.number}` })} onClose={close}>
          <Form submit={t(writeOff ? "Write off" : "Save count")} onSubmit={async (data) => {
            await api("POST", `/batches/${open.batch.id}/count`, { qty: writeOff ? 0 : readNumber(data, "qty"), reason: data.get("reason") });
            close();
          }}>
            {writeOff ? <p>{t("Take the pack off the shelf. This removes {n} from stock.", { n: `${formatDecimal(open.batch.qty, 3)} ${open.batch.unit}` })}</p>
              : <Field label={t("How many of this batch are there now")} name="qty" inputMode="decimal" required autoFocus dir="ltr" />}
            <Field label={t("Reason")} name="reason" required maxLength={200} defaultValue={open.batch.expired ? t("Expired") : ""} />
          </Form>
        </Dialog>
      )}
    </section>
  );
}

function Buyers({ batch, onClose }: { batch: Batch; onClose: () => void }) {
  const { t } = useLang();
  const when = useWhen();
  const recall = useLoad<Recall>(`/batches/${batch.id}/sales`);
  return (
    <Dialog title={t("Who bought {name}", { name: `${batch.name} ${batch.number}` })} onClose={onClose}>
      <Loaded from={recall}>{({ sales, everyBranch }) => <>
        {!everyBranch && <p className="short">{t("This covers your branch only. Ask the owner to look too: they see every branch.")}</p>}
        {sales.length === 0 ? <p className="quiet">{t("Nobody has any of this batch, as far as the sales show.")}</p> : (
          <div className="scroll"><table className="ledger rows">
            <thead><tr><th>{t("Receipt")}</th><th>{t("Time")}</th><th>{t("Customer")}</th><th className="end">{t("At most")}</th></tr></thead>
            <tbody>{sales.map((s) => (
              <tr key={s.saleId}><td><bdi dir="ltr" className="num">#{s.number}</bdi>{s.branchName !== batch.branchName && <small><bdi>{s.branchName}</bdi></small>}</td><td>{when.full(s.at)}</td>
                <td>{s.customerName ? <><bdi>{s.customerName}</bdi> <bdi dir="ltr" className="num quiet">{s.phone}</bdi></> : <span className="quiet">{t("Not recorded")}</span>}</td>
                <td className="end num">{formatDecimal(s.qty, 3)}</td></tr>
            ))}</tbody>
          </table></div>
        )}
        <p className="hint">{t("Packs sold before anyone entered their batch can't be traced.")}</p>
      </>}</Loaded>
    </Dialog>
  );
}
