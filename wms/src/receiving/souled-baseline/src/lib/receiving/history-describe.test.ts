import { test } from "node:test";
import assert from "node:assert/strict";
import { describeCorrection } from "./corrections-api";

const code = (id: string) => (id === "p1" ? "PAL-0015" : "deleted pallet");
const base = { before: {}, after: {}, stock_delta: [], outcome: "applied" as const, location_note: null };

test("quantity correction reads 50 → 45", () => {
  const s = describeCorrection({ ...base, kind: "quantity", before: { lines: [{ good: 50 }] }, after: { lines: [{ after: { good: 45 } }] },
    stock_delta: [{ itemRef: "B0X", good: -5, damaged: 0, missing: 0 }] }, code);
  assert.equal(s, "Quantity Corrected: 50 → 45");
});

test("receipt reversal reads −42 units", () => {
  assert.equal(describeCorrection({ ...base, kind: "unreceive", stock_delta: [{ itemRef: "B0X", good: -42, damaged: 0, missing: 0 }] }, code),
    "Receipt Reversed: −42 Units");
});

test("pallet deletion names the pallet and flags a pending release", () => {
  assert.equal(describeCorrection({ ...base, kind: "delete_pallet", before: { pallet: "PAL-0015", nexusLocation: "P-21" }, outcome: "pending_physical" }, code, ["p1"]),
    "Pallet Deleted: PAL-0015 — location release pending");
});

test("location release names the position", () => {
  assert.equal(describeCorrection({ ...base, kind: "release_confirmed", before: { nexusLocation: "P-21" } }, code), "Location Released: P-21");
});

test("a resolved deletion names the released location", () => {
  assert.equal(describeCorrection({ ...base, kind: "delete_pallet", before: { pallet: "PAL-0015", nexusLocation: "P-21" }, outcome: "resolved",
    stock_delta: [{ itemRef: "B0X", good: -42, damaged: 0, missing: 0 }] }, code, ["p1"]), "Pallet Deleted: PAL-0015 (−42 units) — Location Released: P-21");
});

test("shipment deletion names the PO, pallet count and units", () => {
  assert.equal(describeCorrection({ ...base, kind: "delete_shipment", before: { poNumber: "PO-7", pallets: [{}, {}] }, outcome: "applied",
    stock_delta: [{ itemRef: "B0X", good: -4, damaged: 0, missing: 0 }] }, code), "Shipment Deleted: PO-7 · 2 pallets (−4 units)");
});

test("session cancellation names the deleted pallet", () => {
  assert.equal(describeCorrection({ ...base, kind: "cancel_session", before: { pallet: "PAL-0015" } }, code), "Receiving Cancelled — PAL-0015 deleted");
});
