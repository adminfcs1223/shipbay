import test from "node:test";
import assert from "node:assert/strict";
import { shipmentGroup, type ShipmentGroupRow } from "./shipment-groups";
const row = (o: Partial<ShipmentGroupRow> = {}): ShipmentGroupRow => ({ id: "po", status: "Ordered", expectedDates: [], active: false, arrived: false, ...o });
test("receiving shows today and next two calendar days, not day four", () => {
  for (const d of ["2026-11-28", "2026-11-29", "2026-11-30"]) assert.equal(shipmentGroup(row({ expectedDates: [d] }), "2026-11-28"), "relevant");
  assert.equal(shipmentGroup(row({ expectedDates: ["2026-12-01"] }), "2026-11-28"), "other");
});
test("late unresolved shipments are separate; active/partial/arrived take precedence without duplication", () => {
  const late = { expectedDates: ["2026-11-27"] };
  assert.equal(shipmentGroup(row(late), "2026-11-28"), "late");
  for (const o of [{ active: true }, { arrived: true }, { status: "Partially Received" }]) assert.equal(shipmentGroup(row({ ...late, ...o }), "2026-11-28"), "relevant");
  assert.equal(shipmentGroup(row({ ...late, status: "Received" }), "2026-11-28"), "other");
});