import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { finishPalletRelease, type FinishDeps } from "./pallet-delete.server";

// Controlled stand-ins for the journaled Nexus path: no network, no credential, no database.
type Call = { mode: string; requestId?: string; action?: string; from?: string | null; to?: string | null; confirmation?: string };
const calls: Call[] = [];
let floor: { current: string | null; operation: null | { id: string; action: string; state: string } } = { current: "P-21", operation: null };
let answer: (c: Call) => unknown = () => ({ ok: true, state: "operation", operation: { id: "x", state: "applied" } });
let role = "owner";
const deps = {
  placeOnNexus: async (_a: unknown, input: Call) => {
    calls.push(input);
    if (input.mode === "status") return { ok: true, state: "status", current: floor.current, operation: floor.operation };
    return answer(input);
  },
  nexusAccess: async () => ({ ok: true, role, tenantId: "owner" }),
  requireProductionWarehouse: () => undefined,
} as unknown as FinishDeps;
const finish = (d: unknown, u: string, id: string) => finishPalletRelease(d, u, id, deps);

function db(state: string, confirmError: string | null = null) {
  const rpcs: string[] = [];
  return {
    rpcs,
    rpc: async (fn: string) => {
      rpcs.push(fn);
      if (fn === "rcv_delete_pallet_status") return { data: { state, code: "PAL-0015", nexusLocation: "P-21", isDemo: false }, error: null };
      if (fn === "rcv_confirm_release") return confirmError ? { data: null, error: { message: confirmError } } : { data: { duplicate: false }, error: null };
      return { data: null, error: { message: "unexpected" } };
    },
  };
}
const ID = "11111111-1111-4111-8111-111111111111";
beforeEach(() => { calls.length = 0; floor = { current: "P-21", operation: null }; role = "owner"; answer = () => ({ ok: true, state: "operation", operation: { id: "x", state: "applied" } }); });

test("applied release → removal confirmed → deleted (location named)", async () => {
  const d = db("release_pending");
  const r = await finish(d, "u", ID);
  assert.equal(r.state, "deleted");
  assert.match(r.message, /P-21/);
  const submit = calls.find((c) => c.mode === "submit")!;
  assert.deepEqual([submit.action, submit.from, submit.to, submit.confirmation], ["release", "P-21", null, "removed"]);
  assert.ok(d.rpcs.includes("rcv_confirm_release"));
});

test("unknown Nexus outcome stays pending and never confirms", async () => {
  answer = () => ({ ok: true, state: "operation", operation: { id: "x", state: "uncertain" } });
  const d = db("release_pending");
  const r = await finish(d, "u", ID);
  assert.equal(r.state, "release_pending");
  assert.ok(!d.rpcs.includes("rcv_confirm_release"));
});

test("retry of a pending release reuses the original request id (no new key)", async () => {
  floor.operation = { id: "22222222-2222-4222-8222-222222222222", action: "release", state: "uncertain" };
  const d = db("release_pending");
  const r = await finish(d, "u", ID);
  assert.equal(r.state, "deleted");
  const retry = calls.find((c) => c.mode !== "status")!;
  assert.equal(retry.mode, "retry");
  assert.equal(retry.requestId, "22222222-2222-4222-8222-222222222222");
  assert.ok(!calls.some((c) => c.mode === "submit"));
});

test("release already applied (lost reply) → confirm only, nothing re-sent", async () => {
  floor = { current: null, operation: { id: "o", action: "release", state: "applied" } };
  const d = db("release_pending");
  const r = await finish(d, "u", ID);
  assert.equal(r.state, "deleted");
  assert.equal(calls.filter((c) => c.mode !== "status").length, 0);
});

test("refused release or a pending different movement keeps the pallet pending", async () => {
  answer = () => ({ ok: true, state: "operation", operation: { id: "x", state: "refused" } });
  assert.equal((await finish(db("release_pending"), "u", ID)).state, "release_pending");
  floor.operation = { id: "o", action: "move", state: "uncertain" };
  calls.length = 0;
  assert.equal((await finish(db("release_pending"), "u", ID)).state, "release_pending");
  assert.ok(!calls.some((c) => c.mode !== "status"));
});

test("not deleted yet / employee → no Nexus call", async () => {
  assert.equal((await finish(db("active"), "u", ID)).state, "error");
  role = "worker";
  assert.equal((await finish(db("release_pending"), "u", ID)).state, "error");
  assert.ok(!calls.some((c) => c.mode !== "status"));
});

test("confirm refused by the database → still pending (no false success)", async () => {
  const r = await finish(db("release_pending", "Nexus has not confirmed the release yet."), "u", ID);
  assert.equal(r.state, "release_pending");
});

/* ---------- 0036 orchestration: authoritative location, one server call, bounded retry, resume ---------- */
import { confirmPalletDelete, previewPalletDelete, resumePendingDeletes, type OrchestrateDeps } from "./pallet-delete.server";

function admin(applyState = "release_pending", applyError: string | null = null) {
  const log: { fn: string; args: Record<string, unknown> }[] = [];
  return {
    log,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      log.push({ fn, args });
      if (fn === "rcv_delete_pallet_preview_trusted") return { data: { location: (args["p_nexus"] as { current: string } | null)?.current ?? null }, error: null };
      if (fn === "rcv_delete_pallet_trusted") return applyError ? { data: null, error: { message: applyError } } : { data: { state: applyState }, error: null };
      if (fn === "rcv_pending_deletes_trusted") return { data: [ID], error: null };
      return { data: null, error: { message: "unexpected" } };
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { is_demo: false } }) }) }) }),
  };
}
const orch = (a: ReturnType<typeof admin>, sleeps: number[] = []) => ({ ...deps, admin: a, sleep: async (ms: number) => void sleeps.push(ms) }) as unknown as OrchestrateDeps;
const KEY = "del-33333333-3333-4333-8333-333333333333";

test("preview sends the Nexus location read on the server, not the local cache", async () => {
  floor.current = "P-09";
  const a = admin();
  await previewPalletDelete(db("release_pending"), "u", ID, orch(a));
  assert.deepEqual(a.log[0]!.args["p_nexus"], { current: "P-09" });
});

test("Nexus unavailable → the database gets null (it refuses: fail closed)", async () => {
  const a = admin();
  const d = { ...orch(a), placeOnNexus: async () => ({ ok: false, message: "down" }) } as unknown as OrchestrateDeps;
  await previewPalletDelete(db("release_pending"), "u", ID, d);
  assert.equal(a.log[0]!.args["p_nexus"], null);
});

test("Confirm Delete is one call: authoritative re-read → reversal → release → deleted", async () => {
  const a = admin();
  const r = await confirmPalletDelete(db("release_pending"), "u", { palletId: ID, version: "v:P-21", key: KEY, alreadyPending: false }, orch(a));
  assert.equal(r.state, "deleted");
  assert.deepEqual(a.log.find((l) => l.fn === "rcv_delete_pallet_trusted")!.args["p_nexus"], { current: "P-21" });
});

test("location changed since preview → 'changed' (re-preview), no release attempted", async () => {
  const a = admin("x", "ERROR: The pallet's floor location changed since you opened Delete. Review it again.");
  const r = await confirmPalletDelete(db("release_pending"), "u", { palletId: ID, version: "v:P-21", key: KEY, alreadyPending: false }, orch(a));
  assert.equal(r.state, "changed");
  assert.ok(!calls.some((c) => c.mode === "submit"));
});

test("transport failure / ambiguous answer: bounded automatic retries reuse the journaled request, then stay pending", async () => {
  let n = 0;
  answer = () => (n++, { ok: false, message: "network" });
  const sleeps: number[] = [];
  const r = await confirmPalletDelete(db("release_pending"), "u", { palletId: ID, version: "v", key: KEY, alreadyPending: false }, orch(admin(), sleeps));
  assert.equal(r.state, "release_pending");
  assert.equal(sleeps.length, 2);
  assert.equal(n, 3);
});

test("interruption then success on retry → deleted", async () => {
  let n = 0;
  answer = () => (n++ === 0 ? { ok: false, message: "timeout" } : { ok: true, state: "operation", operation: { id: "x", state: "applied" } });
  const r = await confirmPalletDelete(db("release_pending"), "u", { palletId: ID, version: "v", key: KEY, alreadyPending: false }, orch(admin()));
  assert.equal(r.state, "deleted");
});

test("Nexus refusal is not retried automatically (Finish removal stays for the owner)", async () => {
  answer = () => ({ ok: true, state: "operation", operation: { id: "x", state: "refused" } });
  const sleeps: number[] = [];
  const r = await confirmPalletDelete(db("release_pending"), "u", { palletId: ID, version: "v", key: KEY, alreadyPending: false }, orch(admin(), sleeps));
  assert.equal(r.state, "release_pending");
  assert.equal(sleeps.length, 0);
});

test("already pending (Finish) never calls the reversal again", async () => {
  const a = admin();
  await confirmPalletDelete(db("release_pending"), "u", { palletId: ID, version: "v", key: KEY, alreadyPending: true }, orch(a));
  assert.ok(!a.log.some((l) => l.fn === "rcv_delete_pallet_trusted"));
});

test("resume on workspace open finishes durably confirmed deletions only (list comes from the database)", async () => {
  const a = admin();
  const r = await resumePendingDeletes(db("release_pending"), "u", orch(a));
  assert.deepEqual(r, { resumed: 1, deleted: 1 });
  assert.ok(!a.log.some((l) => l.fn === "rcv_delete_pallet_trusted"));
});

import { requireOwnerRole } from "./pallet-delete.server";
const roleDb = (data: unknown, error: unknown = null) => ({ rpc: async () => ({ data, error }) });
test("owner gate reads the real warehouse_my_role object shape", async () => {
  await requireOwnerRole(roleDb({ role: "owner", ownerId: "o" }));
  await assert.rejects(requireOwnerRole(roleDb({ role: "worker", ownerId: "o" })), /Only the owner/);
  await assert.rejects(requireOwnerRole(roleDb({ role: "pending" })), /Only the owner/);
  await assert.rejects(requireOwnerRole(roleDb("owner")), /Only the owner/); // bare string is not the RPC shape
  await assert.rejects(requireOwnerRole(roleDb(null, { message: "x" })), /Couldn't check/);
});
