import { test } from "node:test";
import assert from "node:assert/strict";
import { confirmShipmentDelete, previewShipmentDelete, type OrchestrateDeps } from "./pallet-delete.server";

// Controlled stand-ins: no network, no Nexus, no database. Two live pallets; Nexus read per pallet.
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", D = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
function setup(o: { floorDown?: boolean; trusted?: { data: unknown; error: { message: string } | null }; releaseOk?: boolean; failFor?: string; throwFor?: string } = {}) {
  const sent: { fn: string; args: Record<string, unknown> }[] = [];
  const at: Record<string, string | null> = { [A]: "P-05", [B]: "RCV-OUT" };
  const admin = {
    rpc: async (fn: string, args: Record<string, unknown>) => {
      sent.push({ fn, args });
      if (fn === "rcv_delete_shipment_preview_trusted") return { data: { blocker: null, version: "v1" }, error: null };
      if (fn === "rcv_delete_shipment_trusted") return o.trusted ?? { data: { state: "release_pending", palletIds: [A, B], unitsReversed: 4 }, error: null };
      return { data: null, error: { message: "unexpected" } };
    },
    from: (t: string) => ({ select: () => ({ eq: (_k: string, v: string) => {
      if (t === "receiving_session_pallets") return Promise.resolve({ data: [{ pallet_id: A, pallets: { is_demo: false, voided_at: null } }, { pallet_id: B, pallets: { is_demo: false, voided_at: null } }], error: null });
      return { maybeSingle: async () => ({ data: { is_demo: false, id: v } }) };
    } }) }),
  };
  const releases: string[] = [];
  const deps = {
    admin,
    sleep: async () => undefined,
    nexusAccess: async () => ({ ok: true, role: "owner", tenantId: "owner" }),
    requireProductionWarehouse: () => { if (o.floorDown) throw new Error("down"); },
    placeOnNexus: async (_a: unknown, input: { mode: string; palletId: string }) => {
      if (input.mode === "status") return { ok: true, state: "status", current: at[input.palletId] ?? null, operation: null };
      releases.push(input.palletId);
      if (o.throwFor === input.palletId) throw new Error("boom");
      if (o.failFor === input.palletId) return { ok: true, state: "operation", operation: { id: "x", state: "refused" } };
      return o.releaseOk === false ? { ok: true, state: "operation", operation: { id: "x", state: "uncertain" } } : { ok: true, state: "operation", operation: { id: "x", state: "applied" } };
    },
  } as unknown as OrchestrateDeps;
  const user = { rpc: async (fn: string) => (fn === "rcv_delete_pallet_status" ? { data: { state: "release_pending", code: "PAL-1", nexusLocation: "P-05", isDemo: false }, error: null } : { data: { duplicate: false }, error: null }) };
  return { sent, deps, user, releases };
}

test("preview and confirm send the CURRENT Nexus location of every pallet", async () => {
  const s = setup();
  await previewShipmentDelete(s.user, "u", D, s.deps);
  assert.deepEqual(s.sent[0]!.args["p_nexus"], { [A]: "P-05", [B]: "RCV-OUT" });
});

test("floor unreachable → null map (the database then refuses: fail closed)", async () => {
  const s = setup({ floorDown: true });
  await previewShipmentDelete(s.user, "u", D, s.deps);
  assert.equal(s.sent[0]!.args["p_nexus"], null);
});

test("confirm: one database call, then each held pallet released through the journal; complete only when all released", async () => {
  const s = setup();
  const r = await confirmShipmentDelete(s.user, "u", { deliveryId: D, version: "v1", key: "del-x" }, s.deps);
  assert.equal(r.state, "deleted");
  assert.equal(s.sent.filter((x) => x.fn === "rcv_delete_shipment_trusted").length, 1);
  assert.deepEqual(s.releases.sort(), [A, B].sort());
});

test("an unconfirmed release never reports the shipment as completely deleted", async () => {
  const s = setup({ releaseOk: false });
  const r = await confirmShipmentDelete(s.user, "u", { deliveryId: D, version: "v1", key: "del-x" }, s.deps);
  assert.equal(r.state, "release_pending");
});

test("a database refusal is shown as the blocker; a changed shipment asks to review again", async () => {
  const b = setup({ trusted: { data: null, error: { message: "Cannot Delete Shipment — PAL-1 has 2 units reserved for an active order." } } });
  assert.equal((await confirmShipmentDelete(b.user, "u", { deliveryId: D, version: "v1", key: "del-x" }, b.deps)).state, "blocked");
  assert.equal(b.releases.length, 0);
  const c = setup({ trusted: { data: null, error: { message: "This shipment or a pallet location changed since you opened Delete. Review it again." } } });
  assert.equal((await confirmShipmentDelete(c.user, "u", { deliveryId: D, version: "v1", key: "del-x" }, c.deps)).state, "changed");
});

test("one pallet's release refused: the other is still released and only the failed one stays pending", async () => {
  const s = setup({ failFor: A });
  const r = await confirmShipmentDelete(s.user, "u", { deliveryId: D, version: "v1", key: "del-x" }, s.deps);
  assert.equal(r.state, "release_pending");
  assert.ok(s.releases.includes(B));
  assert.deepEqual(r.state === "release_pending" ? r.pending?.map((x) => x.palletId) : [], [A]);
});

test("an unexpected error on one pallet never aborts the remaining releases or the committed deletion", async () => {
  const s = setup({ throwFor: A });
  const r = await confirmShipmentDelete(s.user, "u", { deliveryId: D, version: "v1", key: "del-x" }, s.deps);
  assert.equal(r.state, "release_pending");
  assert.ok(s.releases.includes(B));
  assert.equal(s.sent.filter((x) => x.fn === "rcv_delete_shipment_trusted").length, 1);
});
