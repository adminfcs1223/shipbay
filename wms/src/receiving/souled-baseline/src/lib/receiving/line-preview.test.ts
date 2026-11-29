import { test } from "node:test";
import assert from "node:assert/strict";
import { linePreview, lineTotals } from "./guided-api";

test("over-PO good units are not shown as sellable: 10 good against 6 open posts 6, 4 over PO", () => {
  const p = linePreview(lineTotals([{ cases: 5, perCase: 2 }], 0, 0, 0), 0, 6);
  assert.equal(p.sellable, 6); assert.equal(p.overPoGood, 4); assert.equal(p.outstandingAfter, 0);
});
test("damaged units use open PO quantity before sellable units", () => {
  const p = linePreview(lineTotals([{ cases: 5, perCase: 2 }], 0, 0, 3), 0, 8);
  assert.equal(p.damagedPosted, 3); assert.equal(p.sellable, 5); assert.equal(p.overPoGood, 2);
});
test("damaged beyond the open quantity is over-PO damaged, nothing sellable", () => {
  const p = linePreview(lineTotals([{ cases: 2, perCase: 2 }], 0, 0, 3), 0, 2);
  assert.equal(p.damagedPosted, 2); assert.equal(p.overPoDamaged, 1); assert.equal(p.sellable, 0);
});
test("deliberate holds come out of good units before allocation and are never sellable", () => {
  const p = linePreview(lineTotals([{ cases: 5, perCase: 2 }], 0, 1, 2), 3, 12);
  assert.equal(p.held, 3); assert.equal(p.sellable, 4); assert.equal(p.overPoGood, 0);
  assert.equal(p.missingRecorded, 1); assert.equal(p.outstandingAfter, 5);
});
test("missing is recorded only against remaining open quantity", () => {
  const p = linePreview(lineTotals([{ cases: 1, perCase: 10 }], 0, 2, 0), 0, 9);
  assert.equal(p.sellable, 8); assert.equal(p.missingRecorded, 1);
});
test("holding more than the good units is invalid", () => {
  assert.equal(linePreview(lineTotals([{ cases: 1, perCase: 4 }], 0, 0, 2), 3, 10).valid, false);
});
