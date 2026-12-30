import { missingUrdu } from "karobar-core/testing";
import { expect, it } from "vitest";
import { labels, urdu } from "../src/web/urdu.ts";

it("has Urdu for every phrase on screen", () => {
  expect(missingUrdu([...["main", "sell", "medicines", "batches", "register"].map((f) => `src/web/${f}.tsx`), "src/medicines.ts"], urdu)).toEqual([]);
  expect(Object.keys(labels).filter((key) => !urdu[key])).toEqual([]);
});
