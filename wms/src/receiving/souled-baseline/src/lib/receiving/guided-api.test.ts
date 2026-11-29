import { test } from "node:test";
import assert from "node:assert/strict";
import { deliveryStatus, lineUnits, palletStage, poStatus, resumeStepText, type FloorObs, type GuidedPallet, type GuidedSession, type PoFloorPallet } from "./guided-api";
import { guidedMoveRefusal, isPlacedSpot } from "./guided-rules";

const pallet = (o: Partial<GuidedPallet>): GuidedPallet => ({
  id: "sp", palletId: "p", code: "PAL-1", position: 1, createdAt: "", registerRequestId: "r", nexusLocation: null, nexusUpdatedAt: null,
  movement: null, inspection: null, inspectedAt: null, counts: null, quarantine: null, countNote: null, countedAt: null, receiptId: null,
  labelAckAt: null, photoCount: 0, items: [], ...o,
});
const labelled = { nexusLocation: "P-12", inspectedAt: "t", countedAt: "t", labelAckAt: "t" };
const session = (pallets: GuidedPallet[], outstanding = 0): GuidedSession => ({
  id: "s", isDemo: false, poId: "po", poNumber: "PO", supplier: "S", poStatus: null, parcelId: null, deliveredAt: "", palletCount: pallets.length,
  note: "", zoneConfirmedAt: "t", pausedAt: null, pausedNote: null, uploadFolder: "",
  lines: [{ lineId: "l", asin: null, name: null, itemRef: "X", imageUrl: null, casePack: 1, qtyOrdered: 10, qtyReceived: 10 - outstanding, qtyDamaged: 0, supplierItemNo: null }],
  pallets,
});
const at = (code: string, location: string | null, zoneStatus: FloorObs["zoneStatus"] = null) => new Map([[code, { code, location, zoneStatus }]]);
const poP = (o: Partial<PoFloorPallet>): PoFloorPallet => ({ code: "PAL-1", location: "P-12", zoneStatus: null, spId: "sp", deliveryId: "s", poId: "po", labelled: true, counted: true, held: false, ...o });

test("case groups times units per case plus loose units", () => {
  assert.equal(lineUnits([{ cases: 10, perCase: 24 }, { cases: 1, perCase: 12 }], 3), 255);
});
test("placed only at P-01..P-66 or STG-01..STG-02", () => {
  for (const c of ["P-01", "P-66", "STG-01", "STG-02"]) assert.ok(isPlacedSpot(c), c);
  for (const c of ["P-00", "P-67", "STG-03", "RCV-OUT", "RCV-DOCK", "", null]) assert.ok(!isPlacedSpot(c), String(c));
});
test("a saved location never makes a pallet done; only a fresh observation does", () => {
  assert.equal(palletStage(pallet(labelled), false, null), "locate");
  assert.equal(palletStage(pallet(labelled), false, { code: "PAL-1", location: "RCV-OUT", zoneStatus: "inbound" }), "locate");
  assert.equal(palletStage(pallet(labelled), false, { code: "PAL-1", location: "P-12", zoneStatus: null }), "done");
});
test("a label alone is not partial; Nexus unavailable is unverified", () => {
  const s = session([pallet({ ...labelled, nexusLocation: "RCV-OUT" }), pallet({ code: "PAL-2", nexusLocation: "RCV-OUT", inspectedAt: "t" })]);
  assert.equal(deliveryStatus(s, at("PAL-1", "RCV-OUT", "inbound")), "In progress");
  assert.equal(deliveryStatus(s, null), "Placement unverified");
});
test("delivery full when every pallet placed even with recorded quarantine", () => {
  assert.equal(deliveryStatus(session([pallet(labelled)]), at("PAL-1", "P-12")), "Fully received");
  assert.equal(deliveryStatus(session([pallet({ ...labelled, quarantine: [{ kind: "extra", qty: 1 }] })]), at("PAL-1", "P-12")), "Fully received");
});
test("PO full needs every delivery placed, all quantities explicitly accounted for, no later parcels", () => {
  const s = session([pallet(labelled)]);
  assert.equal(poStatus(s, [poP({})], 0), "Fully received");
  assert.equal(poStatus(s, [poP({}), poP({ code: "PAL-9", deliveryId: "other", location: "RCV-OUT" })], 0), "Partially received");
  assert.equal(poStatus(s, [poP({})], 1), "Partially received");
  assert.equal(poStatus(session([pallet(labelled)], 4), [poP({})], 0), "Partially received");
  assert.equal(poStatus(s, [poP({ held: true })], 0), "Fully received");
  assert.equal(poStatus(s, null, 0), "Placement unverified");
});
test("final shortages account for PO completion without becoming physically received or stock", () => {
  const s = session([pallet(labelled)], 4);
  const line = s.lines[0];
  assert.ok(line);
  s.lines = [{ ...line, qtyFinalMissing: 4 }];
  assert.equal(poStatus(s, [poP({})], 0), "Fully received");
  assert.equal(s.lines[0]?.qtyReceived, 6);
  assert.equal(poStatus(s, [poP({})], 1), "Partially received");
});
test("guided pallets may only register inbound, then leave RCV-OUT for a valid spot after label", () => {
  const fresh = { inspectedAt: null, countedAt: null, labelAckAt: null };
  const done = { inspectedAt: "t", countedAt: "t", labelAckAt: "t" };
  assert.equal(guidedMoveRefusal(fresh, { action: "assign", from: null, to: "RCV-OUT", zoneStatus: "inbound" }, null, null), null);
  assert.ok(guidedMoveRefusal(fresh, { action: "assign", from: null, to: "P-12" }, null, null));
  assert.ok(guidedMoveRefusal({ ...done, labelAckAt: null }, { action: "move", from: "RCV-OUT", to: "P-12" }, "RCV-OUT", "inbound"));
  assert.ok(guidedMoveRefusal(done, { action: "release", from: "RCV-OUT", to: null }, "RCV-OUT", "inbound"));
  assert.ok(guidedMoveRefusal(done, { action: "move", from: "RCV-OUT", to: "RCV-OUT", zoneStatus: "outbound" }, "RCV-OUT", "inbound"));
  assert.ok(guidedMoveRefusal(done, { action: "move", from: "RCV-OUT", to: "P-12" }, "RCV-OUT", "outbound"));
  assert.equal(guidedMoveRefusal(done, { action: "move", from: "RCV-OUT", to: "STG-02" }, "RCV-OUT", "inbound"), null);
  assert.equal(guidedMoveRefusal(done, { action: "move", from: "P-12", to: "P-13" }, "P-12", null), null);
});

test("status before work: awaiting zone, awaiting registration, unverified, Arrived only when all inbound in RCV-OUT", () => {
  const two = (z: string | null) => ({ ...session([pallet({}), pallet({ id: "sp2", code: "PAL-2" })]), zoneConfirmedAt: z });
  const obs = (a: FloorObs | null, b: FloorObs | null) => new Map([a, b].filter((x): x is FloorObs => !!x).map((o) => [o.code, o]));
  const inb = (code: string): FloorObs => ({ code, location: "RCV-OUT", zoneStatus: "inbound" });
  assert.equal(deliveryStatus(two(null), new Map()), "Awaiting zone confirmation");
  assert.equal(deliveryStatus(two("t"), null), "Placement unverified");
  assert.equal(deliveryStatus(two("t"), obs(inb("PAL-1"), null)), "Awaiting Nexus registration");
  assert.equal(deliveryStatus(two("t"), obs(inb("PAL-1"), { code: "PAL-2", location: "RCV-OUT", zoneStatus: "outbound" })), "Awaiting Nexus registration");
  assert.equal(deliveryStatus(two("t"), obs(inb("PAL-1"), inb("PAL-2"))), "Arrived");
  const po = (code: string, o: Partial<PoFloorPallet> = {}) => poP({ code, location: "RCV-OUT", zoneStatus: "inbound", counted: false, labelled: false, ...o });
  assert.equal(poStatus(two(null), [po("PAL-1"), po("PAL-2")], 0), "Awaiting zone confirmation");
  assert.equal(poStatus(two("t"), [po("PAL-1"), po("PAL-2", { location: null, zoneStatus: null })], 0), "Awaiting Nexus registration");
  assert.equal(poStatus(two("t"), [po("PAL-1"), po("PAL-2")], 0), "Arrived");
  const started = { ...two("t"), pallets: [pallet({ inspectedAt: "t" }), pallet({ id: "sp2", code: "PAL-2" })] };
  assert.equal(deliveryStatus(started, obs(inb("PAL-1"), inb("PAL-2"))), "In progress");
  assert.equal(poStatus(started, [po("PAL-1"), po("PAL-2")], 0), "In progress");
});

test("continue card shows the step the session opens at, neutral when facts are missing", () => {
  const rcv = at("PAL-1", "RCV-OUT", "inbound");
  assert.equal(resumeStepText({ ...session([pallet({})]), zoneConfirmedAt: null }, null), "Move pallets to Receiving");
  assert.equal(resumeStepText(session([pallet({ nexusLocation: "RCV-OUT" })]), null), null);
  assert.equal(resumeStepText(session([pallet({})]), new Map()), "Registering pallets");
  assert.equal(resumeStepText(session([pallet({ nexusLocation: "RCV-OUT" })]), rcv), "Pallet 1 of 1 · Inspect");
  const c = session([pallet({ nexusLocation: "RCV-OUT", inspectedAt: "t" })]);
  assert.equal(resumeStepText(c, rcv), "Pallet 1 of 1 · Count");
  assert.equal(resumeStepText(c, rcv, () => "draft"), "Pallet 1 of 1 · Counting (in progress)");
  assert.equal(resumeStepText(c, rcv, () => "review"), "Pallet 1 of 1 · Review count");
  assert.equal(resumeStepText(session([pallet({ nexusLocation: "RCV-OUT", inspectedAt: "t", countedAt: "t" })]), rcv), "Pallet 1 of 1 · Label");
  assert.equal(resumeStepText(session([pallet(labelled)]), rcv), "Pallet 1 of 1 · Place on map");
  assert.equal(resumeStepText(session([pallet(labelled)]), at("PAL-1", "P-12")), "Waiting for signature");
  assert.equal(resumeStepText({ ...session([pallet({})]), pausedAt: "t" }, null), "Paused");
  assert.equal(resumeStepText({ ...session([pallet({})]), poExists: false }, null), "PO removed · records kept");
});
