import { test } from "node:test";
import assert from "node:assert/strict";
import { describeCorrection, stockLines } from "./corrections-api";

const code = (id: string) => (id === "p1" ? "PAL-0015" : "deleted pallet");
const base = { before: {}, after: {}, outcome: "applied" as const, location_note: null };
type K = Parameters<typeof describeCorrection>[0]["kind"];

test("mixed history: legacy object stock_delta does not crash and counts no units", () => {
  const rows = [
    { ...base, kind: "attribution" as K, stock_delta: {} },
    { ...base, kind: "unreceive" as K, stock_delta: [{ itemRef: "B0X", good: -10, damaged: 0, missing: 0 }] },
    { ...base, kind: "cancel_session" as K, before: { pallet: "PAL-0027" }, stock_delta: [] },
  ];
  assert.deepEqual(rows.map((r) => describeCorrection(r, code)), ["Correction", "Receipt Reversed: −10 Units", "Receiving Cancelled — PAL-0027 deleted"]);
});

test("legacy non-empty object is kept verbatim, never turned into quantities", () => {
  assert.deepEqual(stockLines({ note: "x" }), { lines: [], legacy: '{"note":"x"}' });
  assert.deepEqual(stockLines({}), { lines: [], legacy: null });
  assert.deepEqual(stockLines(null), { lines: [], legacy: null });
});

test("deleted parent pallet keeps a readable label", () => {
  assert.equal(describeCorrection({ ...base, kind: "delete_pallet", stock_delta: { legacy: true } }, code, ["gone"]), "Pallet Deleted: deleted pallet");
});

test("quantity/shipment summaries tolerate non-array before/after fields", () => {
  assert.equal(describeCorrection({ ...base, kind: "quantity" as K, before: { lines: {} }, after: { lines: "x" }, stock_delta: [] }, code), "Quantity Corrected: 0 → 0");
  assert.equal(describeCorrection({ ...base, kind: "delete_shipment" as K, before: { pallets: {} }, stock_delta: {} }, code), "Shipment Deleted: shipment · 0 pallets");
});
