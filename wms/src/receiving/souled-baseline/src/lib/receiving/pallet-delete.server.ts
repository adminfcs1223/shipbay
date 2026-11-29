/**
 * Two-click pallet deletion, server half: after the owner-only database operation (rcv_delete_pallet) has reversed the
 * stock and put the pallet on hold, finish the location release automatically through the SAME journaled Nexus path
 * every movement uses (placeOnNexus: journal before send, unknown outcomes stay pending, retries reuse the original
 * request id). Only an applied release lets rcv_confirm_release mark the pallet removed. Nothing here guesses.
 */
type Rpc = { rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string } | null }> };

export type FinishResult =
  | { state: "deleted"; message: string }
  | { state: "release_pending"; message: string; location: string | null; retryable?: boolean; pending?: { palletId: string; message: string }[] }
  | { state: "error"; message: string };

const clean = (m?: string) => (m ?? "").replace(/^.*?ERROR:\s*/, "") || "The request could not be completed.";

type PlaceFn = typeof import("@/lib/nexus/read.server").placeOnNexus;
type AccessFn = typeof import("@/lib/nexus/access.server").nexusAccess;
/** Injected only by tests (controlled stand-ins); production loads the real journaled path. */
export interface FinishDeps { placeOnNexus: PlaceFn; nexusAccess: AccessFn; requireProductionWarehouse: (a: Awaited<ReturnType<AccessFn>>) => void }

export async function finishPalletRelease(sb: unknown, userId: string, palletId: string, deps?: FinishDeps): Promise<FinishResult> {
  const db = sb as Rpc;
  const status = await db.rpc("rcv_delete_pallet_status", { p_pallet: palletId });
  if (status.error) return { state: "error", message: clean(status.error.message) };
  const s = status.data as { state: string; code?: string; nexusLocation?: string | null; isDemo?: boolean };
  if (s.state === "gone" || s.state === "deleted") return { state: "deleted", message: "Pallet deleted." };
  if (s.state !== "release_pending") return { state: "error", message: "This pallet has not been deleted." };
  const confirm = async (): Promise<FinishResult> => {
    const r = await db.rpc("rcv_confirm_release", { p_pallet: palletId, p_key: `del-release:${palletId}` });
    if (r.error) return { state: "release_pending", location: s.nexusLocation ?? null, message: clean(r.error.message) };
    return { state: "deleted", message: `${s.code ?? "Pallet"} deleted. Location released${s.nexusLocation ? `: ${s.nexusLocation}` : ""}.` };
  };
  if (s.isDemo) return confirm();

  const { nexusAccess, requireProductionWarehouse, placeOnNexus } = deps ?? {
    nexusAccess: (await import("@/lib/nexus/access.server")).nexusAccess,
    requireProductionWarehouse: (await import("@/lib/nexus/production-map.server")).requireProductionWarehouse,
    placeOnNexus: (await import("@/lib/nexus/read.server")).placeOnNexus,
  };
  const access = await nexusAccess(sb as Parameters<typeof nexusAccess>[0], userId);
  try {
    requireProductionWarehouse(access);
  } catch {
    return { state: "release_pending", location: s.nexusLocation ?? null, message: "The warehouse floor can't be reached from this account." };
  }
  if (!access.ok || access.role !== "owner") return { state: "error", message: "Only the owner can delete pallets." };
  const actor = { id: userId, ownerId: access.tenantId };
  const pending = (message: string): Extract<FinishResult, { state: "release_pending" }> => ({ state: "release_pending", location: s.nexusLocation ?? null, message });

  const look = await placeOnNexus(actor, { mode: "status", palletId });
  if (!look.ok) return { ...pending(look.message), retryable: true };
  if (look.state !== "status") return pending("The floor status could not be read.");
  const op = look.operation;
  if (op && op.action === "release" && op.state === "applied" && look.current === null) return confirm();
  let result;
  if (op && ["prepared", "sending", "uncertain"].includes(op.state)) {
    if (op.action !== "release") return pending("Another floor movement for this pallet must be settled on the warehouse map first.");
    result = await placeOnNexus(actor, { mode: "retry", palletId, requestId: op.id, confirmed: true });
  } else if (op && op.state === "review") {
    return pending("The floor release needs a warehouse review before it can finish.");
  } else if (look.current === null) {
    return pending("Nexus no longer shows this pallet on the floor, but no release was recorded. Ask the warehouse lead to review it.");
  } else {
    result = await placeOnNexus(actor, {
      mode: "submit",
      palletId,
      requestId: crypto.randomUUID(),
      action: "release",
      from: look.current,
      to: null,
      confirmation: "removed",
    });
  }
  if (!result.ok) return { ...pending(result.message), retryable: true };
  if (result.state === "operation" && result.operation?.state === "applied") return confirm();
  const st = result.state === "operation" ? result.operation?.state : null;
  if (st === "refused" || st === "not_applied") return pending("Nexus refused the release. The pallet stays listed until its location is cleared.");
  return { ...pending("Nexus hasn't confirmed the release yet. It will be retried with the same request."), retryable: true };
}

/* ---------- Authoritative orchestration (0036): the browser never calls the delete RPCs directly. ---------- */

type Admin = { rpc: Rpc["rpc"]; from: (t: string) => { select: (c: string) => { eq: (k: string, v: string) => { maybeSingle: () => PromiseLike<{ data: { is_demo: boolean } | null }> } } } };
export interface OrchestrateDeps extends FinishDeps { admin: Admin; sleep: (ms: number) => Promise<void> }
export type ConfirmResult = FinishResult | { state: "changed"; message: string } | { state: "blocked"; message: string };

async function load(deps?: OrchestrateDeps): Promise<OrchestrateDeps> {
  if (deps) return deps;
  return {
    admin: (await import("@/integrations/supabase/client.server")).supabaseAdmin as unknown as Admin,
    nexusAccess: (await import("@/lib/nexus/access.server")).nexusAccess,
    requireProductionWarehouse: (await import("@/lib/nexus/production-map.server")).requireProductionWarehouse,
    placeOnNexus: (await import("@/lib/nexus/read.server")).placeOnNexus,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}

/** Current Nexus location read server-side; null object = unavailable (the database then refuses: fail closed). */
async function authoritative(sb: unknown, userId: string, palletId: string, d: OrchestrateDeps): Promise<{ current: string | null } | null> {
  const { data } = await d.admin.from("pallets").select("is_demo").eq("id", palletId).maybeSingle();
  if (!data || data.is_demo) return { current: null }; // ignored database-side for Demo
  try {
    const access = await d.nexusAccess(sb as Parameters<AccessFn>[0], userId);
    d.requireProductionWarehouse(access);
    if (!access.ok || access.role !== "owner") return null;
    const look = await d.placeOnNexus({ id: userId, ownerId: access.tenantId }, { mode: "status", palletId });
    if (!look.ok || look.state !== "status") return null;
    return { current: look.current ?? null };
  } catch {
    return null;
  }
}

export async function previewPalletDelete(sb: unknown, userId: string, palletId: string, deps?: OrchestrateDeps) {
  const d = await load(deps);
  const nexus = await authoritative(sb, userId, palletId, d);
  const r = await d.admin.rpc("rcv_delete_pallet_preview_trusted", { p_actor: userId, p_pallet: palletId, p_nexus: nexus });
  if (r.error) throw new Error(clean(r.error.message));
  return r.data as import("./corrections-api").DeletePreview;
}

const RETRY_DELAYS = [1500, 4000];

/** Confirm Delete as ONE server call: authoritative re-read → reversal (same key = same answer, never twice) → release with bounded retries. */
export async function confirmPalletDelete(sb: unknown, userId: string, a: { palletId: string; version: string; key: string; alreadyPending: boolean }, deps?: OrchestrateDeps): Promise<ConfirmResult> {
  const d = await load(deps);
  if (!a.alreadyPending) {
    const nexus = await authoritative(sb, userId, a.palletId, d);
    const r = await d.admin.rpc("rcv_delete_pallet_trusted", { p_actor: userId, p_pallet: a.palletId, p_version: a.version, p_key: a.key, p_nexus: nexus });
    if (r.error) {
      const m = clean(r.error.message);
      return /changed since|Review it again/i.test(m) ? { state: "changed", message: m } : { state: "blocked", message: m };
    }
    if ((r.data as { state?: string }).state === "deleted") return { state: "deleted", message: "Pallet deleted." };
  }
  return releaseWithRetry(sb, userId, a.palletId, d);
}

async function releaseWithRetry(sb: unknown, userId: string, palletId: string, d: OrchestrateDeps): Promise<FinishResult> {
  let f = await finishPalletRelease(sb, userId, palletId, d);
  for (const ms of RETRY_DELAYS) {
    if (f.state !== "release_pending" || !f.retryable) break;
    await d.sleep(ms);
    f = await finishPalletRelease(sb, userId, palletId, d);
  }
  return f;
}

/** On workspace open: resume only deletions durably confirmed through Delete Pallet (never earlier manual voids). */
export async function resumePendingDeletes(sb: unknown, userId: string, deps?: OrchestrateDeps) {
  const d = await load(deps);
  const r = await d.admin.rpc("rcv_pending_deletes_trusted", { p_actor: userId });
  if (r.error) return { resumed: 0, deleted: 0 };
  const ids = ((r.data as string[] | null) ?? []).slice(0, 10);
  let deleted = 0;
  for (const id of ids) {
    try { if ((await finishPalletRelease(sb, userId, id, d)).state === "deleted") deleted++; } catch { /* stays pending; the next open retries it */ }
  }
  return { resumed: ids.length, deleted };
}

/** Owner gate for the delete server fns. warehouse_my_role returns an object ({ role, ... }), as nexusAccess reads it; errors fail closed. */
export async function requireOwnerRole(sb: unknown): Promise<void> {
  const r = await (sb as { rpc: (f: string) => PromiseLike<{ data: unknown; error: unknown }> }).rpc("warehouse_my_role");
  if (r.error) throw new Error("Couldn't check your warehouse access. Try again.");
  if ((r.data as { role?: unknown } | null)?.role !== "owner") throw new Error("Only the owner can delete pallets.");
}

/* ---------- Delete Shipment (0041): one confirmation for every pallet of a receiving shipment. ---------- */

type Loose = { from: (t: string) => { select: (c: string) => { eq: (k: string, v: string) => PromiseLike<{ data: unknown[] | null; error: unknown }> } } };

/** Current Nexus location of every live, not-yet-deleted pallet of the shipment; null = any read unavailable (fail closed). */
async function shipmentNexus(sb: unknown, userId: string, deliveryId: string, d: OrchestrateDeps): Promise<Record<string, string | null> | null> {
  const { data, error } = await (d.admin as unknown as Loose).from("receiving_session_pallets").select("pallet_id,pallets(is_demo,voided_at)").eq("delivery_id", deliveryId);
  if (error || !data) return null;
  const out: Record<string, string | null> = {};
  for (const row of data as { pallet_id: string; pallets: { is_demo: boolean; voided_at: string | null } | null }[]) {
    if (!row.pallets || row.pallets.is_demo || row.pallets.voided_at) continue;
    const n = await authoritative(sb, userId, row.pallet_id, d);
    if (!n) return null;
    out[row.pallet_id] = n.current;
  }
  return out;
}

export interface ShipmentPreview {
  deliveryId: string; isDemo: boolean; poId: string; poNumber: string; poExists: boolean; poArchived: boolean; parcelId: string | null; deliveredAt: string;
  signed: boolean; cancelled: boolean; closesActive: boolean; acceptedUnits: number; unitsReversed: number; releaseNeeded: boolean;
  pallets: { palletId: string; code: string; location: string | null; units: number; counted: boolean; voided: boolean; physical: string | null }[];
  blocker: string | null; version: string;
}

export async function previewShipmentDelete(sb: unknown, userId: string, deliveryId: string, deps?: OrchestrateDeps): Promise<ShipmentPreview> {
  const d = await load(deps);
  const nexus = await shipmentNexus(sb, userId, deliveryId, d);
  const r = await d.admin.rpc("rcv_delete_shipment_preview_trusted", { p_actor: userId, p_delivery: deliveryId, p_nexus: nexus });
  if (r.error) throw new Error(clean(r.error.message));
  return r.data as ShipmentPreview;
}

/** Confirm Delete Shipment as ONE server call: fresh floor read → one database transaction → journaled release of each held pallet. */
export async function confirmShipmentDelete(sb: unknown, userId: string, a: { deliveryId: string; version: string; key: string }, deps?: OrchestrateDeps): Promise<ConfirmResult> {
  const d = await load(deps);
  const nexus = await shipmentNexus(sb, userId, a.deliveryId, d);
  const r = await d.admin.rpc("rcv_delete_shipment_trusted", { p_actor: userId, p_delivery: a.deliveryId, p_version: a.version, p_key: a.key, p_nexus: nexus });
  if (r.error) {
    const m = clean(r.error.message);
    return /changed since|Review it again/i.test(m) ? { state: "changed", message: m } : { state: "blocked", message: m };
  }
  const res = r.data as { state: string; palletIds?: string[]; unitsReversed?: number };
  const rev = res.unitsReversed ? ` ${res.unitsReversed} units reversed.` : "";
  if (res.state === "deleted") return { state: "deleted", message: `Shipment deleted.${rev}` };
  // Each pallet is released on its own: one failure (or an unexpected error) never stops the others or hides the committed deletion.
  const pending: { palletId: string; message: string }[] = [];
  for (const id of res.palletIds ?? []) {
    let f: FinishResult;
    try { f = await releaseWithRetry(sb, userId, id, d); } catch { f = { state: "release_pending", location: null, message: "The floor release could not be completed right now." }; }
    if (f.state !== "deleted") pending.push({ palletId: id, message: f.message });
  }
  if (!pending.length) return { state: "deleted", message: `Shipment deleted. Every floor location was released.${rev}` };
  return { state: "release_pending", location: null, pending, message: `Shipment cancelled and stock reversed.${rev} ${pending.length} pallet location${pending.length === 1 ? " is" : "s are"} still waiting for Nexus; ${pending.length === 1 ? "it stays" : "they stay"} listed as “location release pending”, ${pending.length === 1 ? "is" : "are"} retried automatically, and can be finished one by one with Finish removal.` };
}
