/**
 * Guided pallet-by-pallet receiving. Every call is a scoped database function (owner or active employee of that
 * owner, checked server-side); nothing here reads owner tables directly and no costs are ever returned.
 */
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { PHOTO_BUCKET } from "@/lib/warehouse/api";
import { isPlacedSpot, RCV_ZONE } from "./guided-rules";

type RpcError = { message?: string; code?: string } | null;
const rpcClient = supabase as unknown as {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: RpcError }>;
};

export class GuidedError extends Error {
  /** Set only when the database answered (a definite refusal); absent when the reply was lost. */
  code?: string;
}

// ShipBay adapter: Souled's database functions → their ShipBay ports (supabase/candidates/20261213…20261216). Same arguments,
// renamed where ShipBay's records differ (Souled delivery = ShipBay receiving session, PO = booking). No Demo mode in ShipBay.
const SHIPBAY: Record<string, (a: Record<string, unknown>) => [string, Record<string, unknown>]> = {
  guided_receiving_sessions: () => ["rcv_sessions_list", {}],
  guided_po_closed_sessions: (a) => ["rcv_po_closed_sessions", { p_inbound: a["p_po_id"] }],
  guided_receiving_session: (a) => ["rcv_session", { p_session: a["p_delivery"] }],
  guided_start_arrival: (a) => ["rcv_start_arrival", { p_inbound: a["p_po_id"], p_client_key: a["p_client_key"], p_parcel_id: a["p_parcel_id"], p_pallet_count: a["p_pallet_count"], p_note: a["p_note"] }],
  guided_confirm_zone: (a) => ["rcv_confirm_zone", { p_session: a["p_delivery"] }],
  guided_pause: (a) => ["rcv_pause", { p_session: a["p_delivery"], p_note: a["p_note"] }],
  guided_save_delivery_inspection: (a) => ["rcv_save_delivery_inspection", { p_session: a["p_delivery"], p_inspection: a["p_inspection"] }],
  guided_ack_label: (a) => ["rcv_ack_label", { p_sp: a["p_sp"] }],
  guided_attach_evidence: (a) => ["rcv_attach_photo", a],
  guided_attach_photo: (a) => ["rcv_attach_photo", { ...a, p_line: null, p_kind: "inspection" }],
  guided_remove_unsaved_photo: (a) => ["rcv_remove_unsaved_photo", a],
};
const LIVE = new Set(["rcv_session", "rcv_confirm_zone", "rcv_pause", "rcv_save_delivery_inspection", "rcv_ack_label"]);

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  let res: { data: unknown; error: RpcError };
  // Souled's line titles and Seller Central SKUs: ShipBay keeps both on its own booking lines (name, client SKU)
  if (fn === "guided_line_titles") return {} as T;
  if (fn === "guided_line_skus") {
    const s = await call<GuidedSession>("guided_receiving_session", { p_delivery: args["p_delivery"] });
    return Object.fromEntries(s.lines.map((l) => { const sku = (l as GuidedLine & { sku?: string }).sku; return [l.lineId, sku && sku.toUpperCase() !== l.itemRef.toUpperCase() ? [sku] : []]; })) as T;
  }
  const map = SHIPBAY[fn];
  if (!map) throw new GuidedError("This step is not available in ShipBay.");
  const [name, params] = map(args);
  try {
    res = await rpcClient.rpc(name, params);
    if (!res.error && LIVE.has(name) && res.data && typeof res.data === "object") res = { ...res, data: { isDemo: false, ...(res.data as object) } };
  } catch {
    throw new GuidedError("The connection dropped. Trying again is safe — nothing is saved twice.");
  }
  if (res.error) {
    const msg = (res.error.message ?? "Something went wrong").replace(/^.*?ERROR:\s*/, "");
    const e = new GuidedError(res.error.code === "42501" ? "You don't have access to this warehouse." : msg);
    if (res.error.code && !/fetch|network/i.test(res.error.message ?? "")) e.code = res.error.code;
    throw e;
  }
  return res.data as T;
}

export interface CaseGroup { cases: number; perCase: number }
export interface LineFact {
  lineId: string; groups: CaseGroup[]; loose: number; counted: number; good: number; damaged: number; missing: number;
  extra: number; outstandingBefore: number; note: string; heldExtra?: number;
}
export interface Quarantine { kind: "extra" | "wrong_product"; lineId?: string; good?: number; damaged?: number; qty?: number; description?: string; note?: string }
export interface Inspection { brokenPallet: boolean; crushed: boolean; damagedCases: boolean; brokenWrap: boolean; water: boolean; exposed: boolean; note?: string; issue?: boolean; scope?: "delivery"; pallets?: string[] }
export interface GuidedPallet {
  id: string; palletId: string; code: string; position: number; createdAt: string; registerRequestId: string;
  nexusLocation: string | null; nexusUpdatedAt: string | null;
  movement: { id: string; state: string; to: string | null; action: string } | null;
  inspection: Inspection | null; inspectedAt: string | null; counts: LineFact[] | null; quarantine: Quarantine[] | null;
  countNote: string | null; countedAt: string | null; receiptId: string | null; labelAckAt: string | null; photoCount: number;
  items: { item_ref: string; quantity: number }[];
}
export interface GuidedLine {
  lineId: string; asin: string | null; name: string | null; itemRef: string; imageUrl: string | null; casePack: number;
  qtyOrdered: number; qtyReceived: number; qtyDamaged: number; supplierItemNo: string | null;
  qtyFinalMissing?: number;
}
export interface GuidedSession {
  id: string; isDemo: boolean; poId: string; poNumber: string | null; supplier: string | null; poStatus: string | null;
  parcelId: string | null; deliveredAt: string; palletCount: number; note: string; zoneConfirmedAt: string | null;
  pausedAt: string | null; pausedNote: string | null; lines: GuidedLine[]; pallets: GuidedPallet[]; uploadFolder: string;
  poExists?: boolean; finalReceiving?: { at: string; note: string } | null;
  /** Set once an administrator closed the shipment; the old workflow can never continue. */
  cancelled?: { at: string; reason: string | null } | null;
  evidence?: { spId: string; lineId: string | null; kind: EvidenceKind; count: number }[];
  signature?: { signedAt: string; method: string } | null;
}
export type EvidenceKind = "inspection" | "damaged" | "missing" | "extra" | "wrong";
export interface GuidedSummary {
  id: string; poId: string; poNumber: string | null; supplier: string | null; deliveredAt: string; palletCount: number;
  paused: boolean; counted: number; placed: number;
  poExists?: boolean; parcelId?: string | null; signed?: boolean;
}

export const guidedKeys = {
  sessions: (demo: boolean) => ["guided", "sessions", demo] as const,
  session: (id: string) => ["guided", "session", id] as const,
};
export const guidedSessionsQuery = (demo: boolean) =>
  queryOptions({ queryKey: guidedKeys.sessions(demo), queryFn: () => call<GuidedSummary[]>("guided_receiving_sessions", { p_is_demo: demo }) });
export const guidedClosedQuery = (demo: boolean, poId: string) =>
  queryOptions({ queryKey: ["guided", "closed", demo, poId] as const, queryFn: () => call<{ closed: number; lastClosedAt: string | null }>("guided_po_closed_sessions", { p_is_demo: demo, p_po_id: poId }) });
export const guidedSessionQuery = (id: string) =>
  queryOptions({ queryKey: guidedKeys.session(id), queryFn: () => call<GuidedSession>("guided_receiving_session", { p_delivery: id }) });

export const startArrival = (demo: boolean, key: string, a: { poId: string; parcelId: string | null; palletCount: number; note: string }) =>
  call<{ deliveryId: string; duplicate: boolean }>("guided_start_arrival", {
    p_is_demo: demo, p_client_key: key, p_po_id: a.poId, p_parcel_id: a.parcelId, p_pallet_count: a.palletCount, p_note: a.note,
  });
export const guidedTitlesQuery = (id: string) =>
  queryOptions({ queryKey: ["guided", "titles", id] as const, queryFn: () => call<Record<string, string>>("guided_line_titles", { p_delivery: id }), staleTime: 300_000 });
/** Real Seller Central SKUs per PO line (from listings linked to the line's ASIN product); absent = none on file. */
export const guidedSkusQuery = (id: string) =>
  queryOptions({ queryKey: ["guided", "skus", id] as const, queryFn: () => call<Record<string, string[]>>("guided_line_skus", { p_delivery: id }), staleTime: 300_000 });
export const confirmZone = (id: string) => call<GuidedSession>("guided_confirm_zone", { p_delivery: id });
export const pauseSession = (id: string, note: string) => call<GuidedSession>("guided_pause", { p_delivery: id, p_note: note });
export const saveInspection = (sp: string, i: Inspection) => call<GuidedSession>("guided_save_inspection", { p_sp: sp, p_inspection: i });
/** One arrival-condition inspection for every not-yet-inspected pallet of the delivery (write-once, 0025). */
export const saveDeliveryInspection = (delivery: string, i: Inspection & { pallets?: string[] }) =>
  call<GuidedSession>("guided_save_delivery_inspection", { p_delivery: delivery, p_inspection: i });
export const ackLabel = (sp: string) => call<GuidedSession>("guided_ack_label", { p_sp: sp });
export interface CountInput { lineId: string; itemRef: string; groups: CaseGroup[]; loose: number; damaged: number; missing: number; note: string }

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const fileIds = new WeakMap<File, string>();
const idFor = (f: File) => { let id = fileIds.get(f); if (!id) fileIds.set(f, (id = crypto.randomUUID())); return id; };

/** Private exception photo for one pallet, stored under its delivery and linked to the pallet. Retry-safe per file. */
export async function uploadPalletPhoto(s: Pick<GuidedSession, "uploadFolder">, sp: string, file: File) {
  const ext = EXT[file.type];
  if (!ext) throw new GuidedError("Use a JPEG, PNG or WebP photo");
  if (file.size > 10 * 1024 * 1024) throw new GuidedError("Photo is over 10 MB");
  const id = idFor(file);
  const up = await supabase.storage.from(PHOTO_BUCKET).upload(`${s.uploadFolder}/${id}.${ext}`, file, { contentType: file.type, upsert: false });
  if (up.error && !/already exists|duplicate|409/i.test(`${up.error.message} ${(up.error as { statusCode?: unknown }).statusCode ?? ""}`))
    throw new GuidedError(up.error.message);
  await call("guided_attach_photo", { p_sp: sp, p_photo: id, p_content_type: file.type, p_byte_size: file.size });
}

/** Evidence photo linked to the exact pallet, product line and kind (damaged / missing / inspection …). */
export async function uploadEvidencePhoto(s: Pick<GuidedSession, "uploadFolder">, sp: string, file: File, lineId: string | null, kind: EvidenceKind) {
  const ext = EXT[file.type];
  if (!ext) throw new GuidedError("Use a JPEG, PNG or WebP photo");
  if (file.size > 10 * 1024 * 1024) throw new GuidedError("Photo is over 10 MB");
  const id = idFor(file);
  const up = await supabase.storage.from(PHOTO_BUCKET).upload(`${s.uploadFolder}/${id}.${ext}`, file, { contentType: file.type, upsert: false });
  if (up.error && !/already exists|duplicate|409/i.test(`${up.error.message} ${(up.error as { statusCode?: unknown }).statusCode ?? ""}`))
    throw new GuidedError(up.error.message);
  await call("guided_attach_evidence", { p_sp: sp, p_photo: id, p_content_type: file.type, p_byte_size: file.size, p_line: lineId, p_kind: kind });
}

/**
 * One product's count. Cases × pack + loose is what the cases should hold; missing units come out of that
 * (physically received), damaged units come out of what arrived (good = sellable). Mirrors the database.
 */
/** Removes the latest photo of one kind before the pallet is saved; saved evidence is always kept (server-enforced). */
export const removeUnsavedPhoto = (sp: string, lineId: string | null, kind: EvidenceKind) =>
  call<{ removed: string; left: number }>("guided_remove_unsaved_photo", { p_sp: sp, p_line: lineId, p_kind: kind });

export function lineTotals(groups: CaseGroup[], loose: number, missing: number, damaged: number) {
  const nominal = lineUnits(groups, loose);
  const ms = Math.max(0, Math.trunc(missing));
  const dmg = Math.max(0, Math.trunc(damaged));
  const physical = nominal - ms;
  const good = physical - dmg;
  return { nominal, physical, missing: ms, damaged: dmg, good, valid: ms <= nominal && dmg <= physical };
}

/**
 * What saving one counted line will post, mirroring guided_book_pallet's allocation after the trusted wrapper
 * (missing out of the cases) and the core (deliberate holds out of good units): damaged units use open PO
 * quantity first, sellable good units fill what is left, anything beyond the PO is quarantined as over-PO.
 */
export function linePreview(t: ReturnType<typeof lineTotals>, held: number, outstanding: number) {
  const h = Math.max(0, Math.trunc(held));
  const open = Math.max(0, Math.trunc(outstanding));
  const goodAfterHold = Math.max(0, t.good - h);
  const damagedPosted = Math.min(t.damaged, open);
  const sellable = Math.min(goodAfterHold, open - damagedPosted);
  const missingRecorded = Math.min(t.missing, Math.max(0, open - damagedPosted - sellable));
  return {
    sellable, damagedPosted, missingRecorded, held: h,
    overPoGood: goodAfterHold - sellable, overPoDamaged: t.damaged - damagedPosted,
    outstandingAfter: Math.max(0, open - damagedPosted - sellable - missingRecorded),
    valid: t.valid && h <= t.good,
  };
}

export type PalletStage = "register" | "inspect" | "count" | "label" | "locate" | "done";
/** Fresh, server-read Nexus position of one guided pallet (null observation = not verified right now). */
export interface FloorObs { code: string; location: string | null; zoneStatus: "inbound" | "outbound" | null }
export interface PoFloorPallet extends FloorObs { spId: string; deliveryId: string; poId: string; labelled: boolean; counted: boolean; held: boolean }
export type GuidedFloorResult = { ok: true; asOf: string; pallets: PoFloorPallet[] } | { ok: false; message: string };

/**
 * Where one pallet stands. A live pallet is "done" only when a fresh Nexus read places it at a numbered or staging
 * position after it was counted and labelled; the saved location is never trusted for that.
 */
export function palletStage(p: GuidedPallet, demo: boolean, obs?: FloorObs | null): PalletStage {
  if (!demo && !p.nexusLocation && !obs?.location) return "register";
  if (!p.inspectedAt) return "inspect";
  if (!p.countedAt) return "count";
  if (!p.labelAckAt) return "label";
  if (demo) return "done";
  return isPlacedSpot(obs?.location) ? "done" : "locate";
}

/**
 * Continue-card text: the step the session will open at, using the same order as SessionView (zone → registration →
 * per-pallet palletStage → signature). Returns null when the facts needed are missing (session or Live floor read
 * unavailable/stale) so the card shows neutral text instead of a guess. Pure read; never writes.
 */
export function resumeStepText(s: GuidedSession, obs: Map<string, FloorObs> | null, draft?: (palletId: string) => "review" | "draft" | null): string | null {
  if (s.poExists === false) return "PO removed · records kept";
  if (s.pausedAt) return "Paused";
  if (!s.zoneConfirmedAt) return "Move pallets to Receiving";
  if (!s.isDemo && !obs) return null;
  const n = s.pallets.length;
  if (!s.isDemo && s.pallets.some((p) => !p.nexusLocation && !obs?.get(p.code)?.location)) return "Registering pallets";
  const cur = s.pallets.find((p) => palletStage(p, s.isDemo, obs?.get(p.code)) !== "done");
  if (!cur) return "Waiting for signature";
  const at = `Pallet ${cur.position} of ${n}`;
  switch (palletStage(cur, s.isDemo, obs?.get(cur.code))) {
    case "inspect": return `${at} · Inspect`;
    case "count": { const d = draft?.(cur.id); return `${at} · ${d === "review" ? "Review count" : d === "draft" ? "Counting (in progress)" : "Count"}`; }
    case "label": return `${at} · Label`;
    case "locate": return `${at} · Place on map`;
    default: return null;
  }
}

export type SessionStatus =
  | "Awaiting zone confirmation" | "Awaiting Nexus registration" | "Arrived" | "In progress"
  | "Partially received" | "Fully received" | "Placement unverified";
const held = (p: GuidedPallet) => (p.quarantine ?? []).length > 0;
const inRcvOut = (o: FloorObs | null | undefined) => o?.location === RCV_ZONE && o.zoneStatus === "inbound";

/**
 * Before any inspection/count work: "Arrived" only once the yellow-zone presence is confirmed and (Live) a fresh
 * Nexus read shows every pallet of this delivery INBOUND in RCV-OUT. Reads only — never writes to Nexus.
 */
function preWorkStatus(s: GuidedSession, obs: Map<string, FloorObs> | null): SessionStatus {
  if (!s.zoneConfirmedAt) return "Awaiting zone confirmation";
  if (s.isDemo) return "Arrived";
  return s.pallets.length > 0 && s.pallets.every((p) => inRcvOut(obs?.get(p.code))) ? "Arrived" : "Awaiting Nexus registration";
}

/** Physical delivery completion is independent of financial reconciliation / quarantined goods. */
export function deliveryStatus(s: GuidedSession, obs: Map<string, FloorObs> | null): SessionStatus {
  if (!s.isDemo && !obs) return "Placement unverified";
  const done = s.pallets.filter((p) => palletStage(p, s.isDemo, obs?.get(p.code)) === "done").length;
  if (s.pallets.length > 0 && done === s.pallets.length) return "Fully received";
  if (done > 0) return "Partially received";
  if (s.pallets.some((p) => p.inspectedAt || p.countedAt)) return "In progress";
  return preWorkStatus(s, obs);
}

/**
 * The whole PO: full only when nothing is outstanding on any line, no other parcel is still expected, and every
 * guided pallet of every delivery for this PO is counted, labelled, verified placed and not holding goods.
 */
export function poStatus(
  s: GuidedSession,
  poPallets: PoFloorPallet[] | null,
  expectedParcels: number,
): SessionStatus {
  if (!s.isDemo && !poPallets) return "Placement unverified";
  const outstanding = s.lines.some((l) => l.qtyOrdered - l.qtyReceived - l.qtyDamaged - (l.qtyFinalMissing ?? 0) > 0);
  const all = s.isDemo
    ? s.pallets.map((p) => ({ placed: !!p.labelAckAt, held: held(p) }))
    : (poPallets ?? []).map((p) => ({ placed: p.counted && p.labelled && isPlacedSpot(p.location), held: p.held }));
  const placed = all.filter((p) => p.placed).length;
  if (all.length > 0 && placed === all.length && !outstanding && expectedParcels === 0) return "Fully received";
  if (placed > 0) return "Partially received";
  if (s.pallets.some((p) => p.inspectedAt || p.countedAt) || (poPallets ?? []).some((p) => p.counted)) return "In progress";
  const pre = preWorkStatus(s, s.isDemo ? new Map() : new Map((poPallets ?? []).map((p) => [p.code, p])));
  if (pre !== "Arrived" || s.isDemo) return pre;
  return (poPallets ?? []).every(inRcvOut) ? "Arrived" : "Awaiting Nexus registration";
}

/** Units on one counted line: case groups × units per case, plus loose/irregular units. */
export const lineUnits = (groups: CaseGroup[], loose: number) =>
  groups.reduce((sum, g) => sum + Math.max(0, Math.trunc(g.cases)) * Math.max(0, Math.trunc(g.perCase)), 0) + Math.max(0, Math.trunc(loose));
