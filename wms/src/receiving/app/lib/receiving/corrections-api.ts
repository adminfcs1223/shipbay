/**
 * Manager corrections for saved receiving (0028). Every call is an owner-only database function that checks the
 * caller server-side, changes stock by the difference only, and records one audit entry per request key.
 */
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { RetainedDelivery } from "./po-deletion";
type PurchaseOrder = Record<string, unknown>;   // Souled PO record type; ShipBay sends none

type RpcError = { message?: string; code?: string } | null;
const rpcClient = supabase as unknown as {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: RpcError }>;
};

export class CorrectionError extends Error {
  code?: string;
}

// ShipBay adapter: the same owner-only functions, ported (supabase/candidates/20261217…20261221). ShipBay has no Demo mode, so
// Souled's p_is_demo / p_limit arguments are not sent.
const DROP = new Set(["p_is_demo", "p_limit"]);
async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  let res: { data: unknown; error: RpcError };
  args = Object.fromEntries(Object.entries(args).filter(([k]) => !DROP.has(k)));
  try {
    res = await rpcClient.rpc(fn, args);
  } catch {
    throw new CorrectionError("The connection dropped. Trying again is safe — a correction is never applied twice.");
  }
  if (res.error) {
    const e = new CorrectionError(
      res.error.code === "42501" ? "Only a ShipBay admin can make receiving corrections." : (res.error.message ?? "Something went wrong"),
    );
    if (res.error.code) e.code = res.error.code;
    throw e;
  }
  return withProductIds(res.data) as T;
}
// ShipBay's product is the SKU: records carry skuId; Souled's screens match lines by productId. Same value, Souled's name.
function withProductIds(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withProductIds);
  if (v && typeof v === "object") {
    const o = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, withProductIds(x)]));
    if (typeof o["skuId"] === "string" && o["productId"] === undefined) o["productId"] = o["skuId"];
    // History: Souled names the person by e-mail; ShipBay records the admin's name.
    if (typeof o["actor_name"] === "string" && o["actor_email"] === undefined) o["actor_email"] = o["actor_name"];
    return o;
  }
  return v;
}

export interface Qty { good: number; damaged: number; missing: number }
export interface CaseGroup { cases: number; perCase: number }
export interface ReceiptLine extends Qty {
  lineId: string; productId: string; itemRef: string; title?: string | null; misc?: number; groups?: CaseGroup[]; loose?: number;
}
/** A corrected line; groups/loose are optional case detail that must add up to good + damaged + missing. */
export type TargetLine = Qty & { lineId: string; groups?: CaseGroup[]; loose?: number };
export interface PoLine {
  lineId: string; productId: string; itemRef: string; title: string | null; ordered: number; received: number; damaged: number; casePack: number; unitCost: number | null;
}
export interface ReassignPreview {
  receiptId: string; fromPo: string; toPo: string; toPoNumber?: string; blockers: string[]; seq?: number;
  lines: { fromLineId: string; toLineId: string | null; itemRef: string; good: number; damaged: number; missing: number }[];
  costChanges: { itemRef: string; from: number; to: number; units: number; valueChange: number }[];
}
export interface ScopePallet { id: string; code: string; nexusLocation: string | null; location: string | null; voided: boolean }
export interface ImpactLine { lineId: string; itemRef: string; before: Qty; after: Qty; stockDelta: number }
export interface Impact { receiptId: string; lines: ImpactLine[]; blockers: string[]; seq: number; changed: boolean; stockDelta: number }
export interface ScopeReceipt {
  receiptId: string; poId: string; poNumber: string | null; receiptDate: string; recordedBy: string | null; createdAt: string;
  seq: number; reversedAt: string | null; corrected: boolean; poExists: boolean; deliveryId: string | null; deliveryReversed: boolean;
  signed: boolean; lines: ReceiptLine[]; pallets: ScopePallet[]; reversal: Impact;
}
export interface ManagedPallet {
  id: string; code: string; nexusLocation: string | null; location: string | null; voidedAt: string | null; voidReason: string | null;
  physical: "hold" | "removed" | null; createdAt: string; deliveryId: string | null;
  items: { itemRef: string; quantity: number; reserved: number }[];
  receipts: { id: string; poId: string; poNumber: string | null; reversed: boolean }[];
}
export interface Correction {
  id: string; kind: "quantity" | "transfer" | "unreceive" | "void_pallet" | "delete_pallet" | "release_confirmed" | "reassign" | "cancel_session_pallet" | "archive_po" | "close_delivery" | "delete_shipment" | "cancel_session";
  reason: string; po_id: string | null; po_number: string | null; receipt_ids: string[]; pallet_ids: string[];
  before: Record<string, unknown>; after: Record<string, unknown>;
  /** Normally an array; legacy rows may hold an object — read through stockLines(). */
  stock_delta: StockLine[] | Record<string, unknown>;
  location_note: string | null; outcome: "applied" | "pending_physical" | "resolved"; actor_email: string | null; created_at: string;
}
export interface CorrectionResult { correction: Correction; duplicate: boolean }

export const correctionKeys = {
  all: ["receiving-corrections"] as const,
  pallets: (demo: boolean) => ["receiving-corrections", "pallets", demo] as const,
  scope: (scope: string, ref: string, demo: boolean) => ["receiving-corrections", "scope", scope, ref, demo] as const,
  history: (demo: boolean) => ["receiving-corrections", "history", demo] as const,
};

export const palletsQuery = (demo: boolean) =>
  queryOptions({ queryKey: correctionKeys.pallets(demo), queryFn: () => call<ManagedPallet[]>("rcv_pallets", { p_is_demo: demo }), staleTime: 0 });
export type HistoryEntry = Correction & { pallet_codes?: Record<string, string> };
export const historyQuery = (demo: boolean) =>
  queryOptions({ queryKey: correctionKeys.history(demo), queryFn: () => call<HistoryEntry[]>("rcv_history", { p_is_demo: demo, p_limit: 200 }), staleTime: 0 });
export const scopeQuery = (scope: "pallet" | "delivery" | "po", ref: string, demo: boolean) =>
  queryOptions({
    queryKey: correctionKeys.scope(scope, ref, demo),
    queryFn: () => call<{ receipts: ScopeReceipt[]; deliveries?: RetainedDelivery[]; originalPO?: PurchaseOrder | null }>("rcv_scope_overview", { p_scope: scope, p_ref: ref, p_is_demo: demo }),
    staleTime: 0,
  });

export const previewCorrection = (receipt: string, lines: TargetLine[], physical: boolean) =>
  call<Impact>("rcv_preview_correction", { p_receipt: receipt, p_lines: lines, p_physical: physical });
export const correctReceipt = (a: { receipt: string; seq: number; lines: TargetLine[]; physical: boolean; reason: string; key: string }) =>
  call<CorrectionResult>("rcv_correct_receipt", { p_receipt: a.receipt, p_seq: a.seq, p_lines: a.lines, p_physical: a.physical, p_reason: a.reason, p_key: a.key });
export const unreceive = (a: { scope: "pallet" | "delivery" | "po"; ref: string; receipts: { id: string; seq: number }[]; reason: string; key: string }) =>
  call<CorrectionResult>("rcv_unreceive", {
    p_scope: a.scope, p_ref: a.ref, p_receipts: a.receipts.map((r) => r.id), p_seqs: a.receipts.map((r) => r.seq), p_reason: a.reason, p_key: a.key,
  });
export const transferContents = (a: { from: string; to: string; itemRef: string; qty: number; reason: string; key: string }) =>
  call<CorrectionResult>("rcv_transfer_contents", { p_from: a.from, p_to: a.to, p_item_ref: a.itemRef, p_qty: a.qty, p_reason: a.reason, p_key: a.key });
export const voidPallet = (a: { pallet: string; reason: string; key: string }) =>
  call<CorrectionResult>("rcv_void_pallet", { p_pallet: a.pallet, p_reason: a.reason, p_key: a.key });
export const confirmRelease = (a: { pallet: string; key: string }) =>
  call<CorrectionResult>("rcv_confirm_release", { p_pallet: a.pallet, p_key: a.key });

export const poLinesQuery = (po: string, demo: boolean) =>
  queryOptions({ queryKey: ["receiving-corrections", "po-lines", po, demo] as const, queryFn: () => call<PoLine[]>("rcv_po_lines", { p_po: po, p_is_demo: demo }), staleTime: 0 });
export const previewReassign = (a: { receipt: string; target: string; map: Record<string, string> | null; physical: boolean; costAck: boolean }) =>
  call<ReassignPreview>("rcv_preview_reassign", { p_receipt: a.receipt, p_target: a.target, p_map: a.map ?? {}, p_physical: a.physical, p_cost_ack: a.costAck });
export const reassignReceipt = (a: { receipt: string; seq: number; target: string; map: Record<string, string> | null; physical: boolean; costAck: boolean; reason: string; key: string }) =>
  call<CorrectionResult>("rcv_reassign_receipt", {
    p_receipt: a.receipt, p_seq: a.seq, p_target: a.target, p_map: a.map ?? {}, p_physical: a.physical, p_cost_ack: a.costAck, p_reason: a.reason, p_key: a.key,
  });
export const cancelSessionPallet = (a: { pallet: string; reason: string; key: string }) =>
  call<CorrectionResult>("rcv_cancel_session_pallet", { p_pallet: a.pallet, p_reason: a.reason, p_key: a.key });

export interface DeletePreview {
  palletId: string; code: string; location: string | null; units: number; unitsReversed: number; pos: string[];
  releaseNeeded: boolean; nexusLocation?: string | null; alreadyPending: boolean; blocker: string | null; version: string;
  /** True when deleting this pallet closes its unfinished receiving shipment; otherPallets stay recorded. */
  closesSession?: boolean; otherPallets?: string[];
}
export type DeleteResult = CorrectionResult & { state: "deleted" | "release_pending"; unitsReversed?: number };
export const newKey = () => `rc-${crypto.randomUUID()}`;

/** A guided receiving shipment with its pallet IDs (Corrections list). */
export interface ShipmentRow {
  id: string; poId: string; poNumber: string; poExists: boolean; poArchived: boolean; parcelId: string | null; deliveredAt: string;
  status: "open" | "paused" | "signed" | "cancelled"; cancelReason: string | null;
  pallets: { id: string; code: string; voided: boolean; physical: "hold" | "removed" | null }[];
}
export const shipmentsQuery = (demo: boolean) =>
  queryOptions({ queryKey: ["receiving-corrections", "shipments", demo] as const, queryFn: () => call<ShipmentRow[]>("rcv_shipments", { p_is_demo: demo }), staleTime: 0 });

export interface Attribution {
  palletId: string; code: string; location: string | null; voided: boolean; units: number; linkedUnits: number; unlinkedUnits: number;
  session: { deliveryId: string; poId: string; deliveredAt: string; cancelled: boolean; signed: boolean } | null;
  receipts: { receiptId: string; poId: string; poNumber: string | null; receiptDate: string; reversed: boolean; corrected: boolean; poExists: boolean;
    lines: { lineId: string; itemRef: string; originalGood: number; currentGood: number; lots: { lotId: string; remaining: number; received: number; exact: boolean }[] }[] | null }[];
  items: { itemRef: string; quantity: number }[];
  events: { event: string; from: string | null; to: string | null; at: string }[];
  blocker: string | null;
  /** ShipBay: the booking an earlier (pre-guided) pallet was received against — evidence shown, never a receipt link. */
  booking?: { reference: string; receivedAt: string | null; receivedBy: string | null } | null;
}
/** A link the records can (or cannot) prove. reconstructable=false always carries the reason it stays blocked. */
export interface AttributionProposal {
  kind: "pallet_link" | "lot_link"; receiptId: string; poId: string; poNumber?: string | null; receiptDate?: string; itemRef?: string;
  units?: number; good?: number; candidates?: { lotId: string; remaining: number; received: number }[];
  evidence: string | null; reconstructable: boolean; reason: string | null;
}
export interface AttributionReview extends Attribution {
  proposals: AttributionProposal[]; version: string; reconstructable: number;
  history: { at: string; reason: string; actor: string | null; after: { counted: number | null; linkedPallets: number; linkedBatches: number; message: string } }[];
}
export interface ReconcileResult { state: "recorded" | "changed"; message: string; linkedPallets?: number; linkedBatches?: number; ready?: boolean; replay?: boolean }
export const attributionQuery = (pallet: string) =>
  queryOptions({ queryKey: ["receiving-corrections", "attribution", pallet] as const, queryFn: () => call<AttributionReview>("rcv_attribution_review", { p_pallet: pallet }), staleTime: 0 });
/** Owner-only, one audit entry per key; links only what the records prove and never changes quantities. */
export const reconcileAttribution = (a: { pallet: string; version: string; key: string; reason: string; counted: number | null; physical: boolean }) =>
  call<ReconcileResult>("rcv_attribution_reconcile", { p_pallet: a.pallet, p_version: a.version, p_key: a.key, p_reason: a.reason, p_counted: a.counted, p_physical: a.physical });

/** Compact pallet chips: the first `max` codes, then "+N more". */
export function chipList<T>(items: T[], max = 3): { shown: T[]; more: number } {
  return { shown: items.slice(0, max), more: Math.max(0, items.length - max) };
}

/** Stock change of a correction: only the sellable difference; damaged and missing units never enter stock. */
/** Units a case breakdown accounts for: cases × case size + loose. Must equal sellable + damaged + missing. */
export function caseTotal(groups: CaseGroup[], loose: number): number {
  return groups.reduce((n, g) => n + g.cases * g.perCase, 0) + loose;
}

export function sellableDelta(before: Qty, after: Qty): number {
  return after.good - before.good;
}

export type StockLine = { itemRef: string; good: number; damaged: number; missing: number };
/** Audit rows written before stock_delta was always an array (e.g. one legacy attribution row stores {}) are shown
 *  as-is: only well-formed array entries count as stock lines; anything else is kept as legacy text, never guessed. */
export function stockLines(raw: unknown): { lines: StockLine[]; legacy: string | null } {
  if (!Array.isArray(raw)) {
    const empty = raw == null || (typeof raw === "object" && Object.keys(raw as object).length === 0);
    return { lines: [], legacy: empty ? null : JSON.stringify(raw) };
  }
  const lines = raw.filter((d): d is StockLine => !!d && typeof d === "object" && typeof (d as StockLine).good === "number")
    .map((d) => ({ itemRef: String(d.itemRef ?? "item"), good: d.good, damaged: Number(d.damaged) || 0, missing: Number(d.missing) || 0 }));
  return { lines, legacy: lines.length === raw.length ? null : JSON.stringify(raw.filter((d) => !lines.some((l) => l === d))) };
}

const asArray = <T = unknown>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);

/** Plain-language one-line summary of a history entry (technical details stay in the expandable section). */
export function describeCorrection(c: Pick<Correction, "kind" | "before" | "after" | "stock_delta" | "outcome" | "location_note">, palletCode: (id: string) => string, palletIds: string[] = []): string {
  const stock = stockLines(c.stock_delta).lines.reduce((s, d) => s + d.good, 0);
  const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n)}`;
  const firstPallet = palletIds[0] ? palletCode(palletIds[0]) : "pallet";
  switch (c.kind) {
    case "archive_po": return "PO Archived — History Retained";
    case "close_delivery": return "Shipment Resolved — Stock Unchanged";
    case "delete_shipment": {
      const n = asArray(c.before?.["pallets"]).length;
      const loc = c.outcome === "pending_physical" ? " — location release pending" : "";
      return `Shipment Deleted: ${(c.before?.["poNumber"] as string | undefined) ?? "shipment"} · ${n} pallet${n === 1 ? "" : "s"}${stock ? ` (${signed(stock)} units)` : ""}${loc}`;
    }
    case "cancel_session": return `Receiving Cancelled — ${(c.before?.["pallet"] as string | undefined) ?? firstPallet} deleted`;
    case "quantity": {
      const before = asArray<{ good?: number }>(c.before?.["lines"]);
      const after = asArray<{ after?: { good?: number } }>(c.after?.["lines"]);
      const b = before.reduce((s, l) => s + (l.good ?? 0), 0);
      const a = after.length ? after.reduce((s, l) => s + (l.after?.good ?? 0), 0) : b + stock;
      return `Quantity Corrected: ${b} → ${a}`;
    }
    case "unreceive": return `Receipt Reversed: ${signed(stock)} Units`;
    case "transfer": return "Contents Corrected (moved between pallets, stock unchanged)";
    case "reassign": return "Receipt Moved to Another PO";
    case "delete_pallet": case "void_pallet": case "cancel_session_pallet":
    {
      const at = c.before?.["nexusLocation"] as string | null | undefined;
      const loc = !at ? "" : c.outcome === "pending_physical" ? " — location release pending" : c.outcome === "resolved" ? ` — Location Released: ${at}` : "";
      return `Pallet Deleted: ${(c.before?.["pallet"] as string | undefined) ?? firstPallet}${stock ? ` (${signed(stock)} units)` : ""}${loc}`;
    }
    case "release_confirmed": {
      const at = c.before?.["nexusLocation"] as string | null | undefined;
      return `Location Released${at ? `: ${at}` : palletIds[0] ? ` (${firstPallet})` : ""}`;
    }
    default: return "Correction";
  }
}
