import type { Me } from "karobar-core/shared";
import { api, Field, ItemsScreen, Select, useLang, useLoad, useWhen } from "karobar-core/ui";
import { controls, type Medicine } from "../shared.ts";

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
  return <ItemsScreen me={me} title={t("Medicines")} extras={{
    fields: (item) => <>
      <Select key={medicines.data ? "loaded" : "waiting"} label={t("Who may buy it")} name="control" options={controls.map((c) => [c, t(c)])}
        defaultValue={medicines.data?.find((m) => m.itemId === item?.id)?.control ?? "free"} disabled={!medicines.data} />
      {!item && <BatchFields first />}
    </>,
    save: async (data, body, item) => {
      // A disabled choice isn't sent, and guessing "free" would let a controlled medicine through.
      if (!data.has("control")) throw new Error("Still loading. Try again in a moment.");
      const medicine = { ...body, control: data.get("control") };
      await (item ? api("PATCH", `/medicines/${item.id}`, medicine) : api("POST", "/medicines", { ...medicine, ...batch(data) }));
      await medicines.reload();
    },
    receive: { fields: <BatchFields />, save: (data, body, item) => api("POST", `/medicines/${item.id}/receive`, { ...body, ...batch(data) }) },
  }} />;
}
