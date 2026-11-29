import { test } from "node:test";
import assert from "node:assert/strict";
import { lineTotals } from "./guided-api";

test("1 case of 10 with 2 missing: 8 received, 8 sellable", () => {
  const t = lineTotals([{ cases: 1, perCase: 10 }], 0, 2, 0);
  assert.equal(t.physical, 8); assert.equal(t.good, 8); assert.ok(t.valid);
});
test("2 damaged and 1 missing: 7 good, 2 damaged, 1 missing", () => {
  const t = lineTotals([{ cases: 1, perCase: 10 }], 0, 1, 2);
  assert.equal(t.good, 7); assert.equal(t.damaged, 2); assert.equal(t.missing, 1);
});
test("mixed packs and loose units summed before deductions, no double subtraction", () => {
  const t = lineTotals([{ cases: 2, perCase: 12 }, { cases: 1, perCase: 6 }], 3, 4, 5);
  assert.equal(t.nominal, 33); assert.equal(t.physical, 29); assert.equal(t.good, 24);
});
test("missing beyond the cases or damage beyond what arrived is invalid", () => {
  assert.equal(lineTotals([{ cases: 1, perCase: 2 }], 0, 3, 0).valid, false);
  assert.equal(lineTotals([{ cases: 1, perCase: 4 }], 0, 2, 3).valid, false);
});
