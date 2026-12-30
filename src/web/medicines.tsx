import type { Item, Me } from "karobar-core/shared";
import { api, Dialog, edited, Field, ItemsScreen, Loaded, Select, useLang, useLoad, useToast, useWhen } from "karobar-core/ui";
import { useState } from "react";
import { type Control, controls, type Medicine } from "../shared.ts";

/** The batch number and expiry date printed on the pack. */
function BatchFields({ first }: { first?: boolean }) {
  const { t } = useLang();
  const today = useWhen().today();
  return (
    <div className="pair">
      <Field label={t("Batch number")} name="number" maxLength={40} dir="ltr" />
      <Field label={t("Expiry date")} name="expiry" type="date" min={today} hint={t(first ? "For the stock you have now." : "If the pack shows only a month, use its last day.")} />
    </div>
  );
}
const batch = (data: FormData) => ({ number: data.get("number"), expiry: data.get("expiry") || null });

export function MedicinesScreen({ me }: { me: Me }) {
  const { t } = useLang();
  const medicines = useLoad<Medicine[]>("/medicines");
  const [sorting, setSorting] = useState(false);
  const unsorted = medicines.data?.filter((m) => m.control === "unsorted") ?? [];
  const controlOf = (item: Item) => medicines.data?.find((m) => m.itemId === item.id)?.control ?? "free";
  return (
    <>
      {unsorted.length > 0 && (
        <div className="notice" role="status">
          <p>{t("Nobody has said yet who may buy these: {n}. Until then only a pharmacist can sell them.", { n: unsorted.length })}</p>
          <button type="button" onClick={() => setSorting(true)}>{t("Sort them now")}</button>
        </div>
      )}
      {sorting && <SortDialog ids={unsorted.map((m) => m.itemId)} onSorted={medicines.reload} onClose={() => { setSorting(false); void medicines.reload(); }} />}
      <ItemsScreen me={me} title={t("Medicines")} extras={{
        imported: () => void medicines.reload(),
        fields: (item) => {
          const now = item && medicines.data ? controlOf(item) : "unsorted";
          return <>
            <Select key={medicines.data ? "loaded" : "waiting"} label={t("Who may buy it")} name="control" required disabled={!medicines.data} defaultValue={now === "unsorted" ? "" : now}
              options={[...(now === "unsorted" ? [["", t("Choose")] as const] : []), ...controls.map((c) => [c, t(c)] as const)]} />
            {!item && <BatchFields first />}
          </>;
        },
        save: async (data, body, item) => {
          // A disabled choice isn't sent, and guessing "free" would let a controlled medicine through.
          if (!data.has("control")) throw new Error("Still loading. Try again in a moment.");
          const control = { control: data.get("control") };
          await (item ? api("PATCH", `/medicines/${item.id}`, { ...body, ...edited({ control: controlOf(item) }, control) }) : api("POST", "/medicines", { ...body, ...control, ...batch(data) }));
          await medicines.reload();
        },
        receive: { fields: <BatchFields />, save: (data, body, item) => api("POST", `/medicines/${item.id}/receive`, { ...body, ...batch(data) }) },
      }} />
    </>
  );
}

/** Goes through imported medicines quickly: tick the controlled ones, then those on prescription, and the rest are for anyone. */
function SortDialog({ ids, onSorted, onClose }: { ids: string[]; onSorted: () => Promise<void>; onClose: () => void }) {
  const { t } = useLang();
  const toast = useToast();
  const items = useLoad<Item[]>("/items?all=1");
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState<Error>();
  const [busy, setBusy] = useState(false);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const left = ids.filter((id) => picked.has(id)).length;
  const sort = async (control: Control) => {
    setBusy(true);
    setError(undefined);
    try {
      const { sorted } = await api<{ sorted: number }>("POST", "/medicines/sort", { itemIds: ids.filter((id) => picked.has(id)), control });
      toast(t("Sorted {n}", { n: sorted }));
      setPicked(new Set());
      setSearch("");
      await onSorted();
    } catch (e) { setError(e as Error); } finally { setBusy(false); }
  };
  return (
    <Dialog title={t("Who may buy these")} onClose={onClose}>
      {ids.length === 0 ? <p>{t("All sorted.")}</p> : <>
        <p>{t("Find the controlled medicines first, then those that need a prescription. Tick the rest together and mark them for anyone.")}</p>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} aria-label={t("Find a medicine")} placeholder={t("Find a medicine")} />
        <Loaded from={items}>{(all) => {
          const shown = all.filter((i) => ids.includes(i.id) && words.every((w) => `${i.name} ${i.alias} ${i.category}`.toLowerCase().includes(w)));
          const allShown = shown.length > 0 && shown.every((i) => picked.has(i.id));
          return <>
            <label className="check"><input type="checkbox" checked={allShown} disabled={shown.length === 0}
              onChange={() => { const next = new Set(picked); for (const i of shown) if (allShown) next.delete(i.id); else next.add(i.id); setPicked(next); }} />{t("All {n} shown", { n: shown.length })}</label>
            <ul className="sorting">{shown.map((i) => (
              <li key={i.id}><label className="check"><input type="checkbox" checked={picked.has(i.id)}
                onChange={() => { const next = new Set(picked); if (!next.delete(i.id)) next.add(i.id); setPicked(next); }} /><span><bdi>{i.name}</bdi> <small className="quiet"><bdi>{i.alias}</bdi></small></span></label></li>
            ))}</ul>
          </>;
        }}</Loaded>
        {error && <p className="short" role="alert">{t(error.message)}</p>}
        <fieldset className="form" disabled={busy || left === 0}><legend>{t("Mark {n} ticked as", { n: left })}</legend>
          <div className="actions">{controls.map((c) => <button key={c} type="button" onClick={() => void sort(c)}>{t(c)}</button>)}</div>
        </fieldset>
      </>}
    </Dialog>
  );
}
