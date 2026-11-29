import { test } from "node:test";
import assert from "node:assert/strict";
import { cartonPlan } from "../../components/receiving/pallet-build";
import { lineTotals, linePreview } from "./guided-api";
import { guidedLabelData, labelFilename } from "./guided-label";
import type { GuidedSession } from "./guided-api";

test("owner example: 10 nominal, 2 missing, 1 damaged → 7 sellable, 1 damaged, 2 missing", () => {
  const t = lineTotals([{ cases: 1, perCase: 10 }], 0, 2, 1);
  const pv = linePreview(t, 0, 10);
  assert.equal(pv.sellable, 7); assert.equal(pv.damagedPosted, 1); assert.equal(pv.missingRecorded, 2);
});
test("pallet picture: 0 cases empty, 2 cases two cartons, 5 cases five", () => {
  assert.deepEqual(cartonPlan([{ id: "a", cases: 0, active: true }]).drawn, [0]);
  assert.deepEqual(cartonPlan([{ id: "a", cases: 2, active: true }]).drawn, [2]);
  assert.deepEqual(cartonPlan([{ id: "a", cases: 5, active: true }]).drawn, [5]);
});
test("pallet picture: products share one pallet; huge counts are scaled, never above 24 cartons", () => {
  const multi = cartonPlan([{ id: "a", cases: 5, active: false }, { id: "b", cases: 3, active: true }]);
  assert.deepEqual(multi.drawn, [5, 3]); assert.equal(multi.total, 8);
  const big = cartonPlan([{ id: "a", cases: 480, active: true }, { id: "b", cases: 1, active: false }]);
  assert.equal(big.total, 481); assert.ok(big.per > 1);
  assert.ok(big.drawn.reduce((a, b) => a + b, 0) <= 24); assert.equal(big.drawn[1], 1);
});
const session = { id: "d", poId: "po", poNumber: "PO 1", pallets: [
  { id: "sp1", code: "PAL-0015", position: 1, createdAt: "2026-11-28", countedAt: "2026-11-28T10:00:00Z", items: [{ item_ref: "B01", quantity: 7 }] },
  { id: "sp2", code: "PAL-0016", position: 2, createdAt: "2026-11-28", countedAt: null, items: [] },
] } as unknown as GuidedSession;
test("label file: exact saved pallet only, named from its permanent code", () => {
  const r = guidedLabelData(session, ["sp1"]);
  assert.equal(r?.filename, "PAL-0015.pdf"); assert.equal(r?.labels[0]?.code, "PAL-0015");
  assert.equal(guidedLabelData(session, ["sp2"]), null, "uncounted pallet refused");
  assert.equal(guidedLabelData(session, ["other"]), null, "foreign pallet refused");
  assert.equal(labelFilename(['PAL-1"; x=.pdf']), "PAL-1xpdf.pdf", "header-breaking characters stripped");
});
