/**
 * Server-only guided receiving helpers: a fresh, authenticated Nexus read decides where guided pallets stand, and
 * counting goes only through the service-only trusted booking wrapper after Nexus verifies INBOUND in RCV-OUT.
 */
import { productionFloor } from "@/lib/nexus/read.server";
import { RCV_ZONE } from "./guided-rules";

type Admin = {
  from(t: string): any; // eslint-disable-line @typescript-eslint/no-explicit-any
  rpc(name: string, params: Record<string, unknown>): Promise<{ data: unknown; error: { message?: string; code?: string } | null }>;
};
const admin = async () => (await import("@/integrations/supabase/client.server")).supabaseAdmin as unknown as Admin;

export interface FloorObservation { code: string; location: string | null; zoneStatus: "inbound" | "outbound" | null }
export type GuidedFloor =
  | { ok: true; asOf: string; pallets: (FloorObservation & { spId: string; deliveryId: string; poId: string; labelled: boolean; counted: boolean; held: boolean })[] }
  | { ok: false; message: string };

/** One fresh occupancy read for the given owned pallet codes. Throws when Nexus can't verify Souled occupancy. */
async function observe(codes: string[]): Promise<{ asOf: string; at: Map<string, FloorObservation> }> {
  const credential = process.env["NEXUS_PRODUCTION_API_KEY"];
  if (!credential) throw new Error("Nexus credential unavailable");
  const { data, evidence } = await productionFloor(credential, false);
  const zone = data.positions.find((p) => p.code === RCV_ZONE);
  const at = new Map<string, FloorObservation>();
  for (const code of codes) {
    const location = evidence.ours.get(code) ?? null;
    const zoneStatus = location === RCV_ZONE ? (zone?.zonePallets?.find((e) => e.pallet === code)?.status ?? null) : null;
    at.set(code, { code, location, zoneStatus });
  }
  return { asOf: new Date().toISOString(), at };
}

/** Every live guided pallet of this owner (optionally for some POs), with a fresh Nexus position. Fails closed. */
export async function guidedFloor(ownerId: string, poIds: string[] | null): Promise<GuidedFloor> {
  const db = await admin();
  let q = db
    .from("warehouse_deliveries")
    .select("id,po_id,receiving_session_pallets!receiving_session_pallets_delivery_id_fkey(id,counted_at,label_ack_at,quarantine,pallets(pallet_code))")
    .eq("owner_id", ownerId)
    .eq("is_demo", false)
    .eq("guided", true)
    .is("session_pallet_id", null);
  if (poIds) q = q.in("po_id", poIds);
  const res = await q;
  if (res.error) return { ok: false, message: "Guided receiving records could not be loaded." };
  type Row = { id: string; po_id: string; receiving_session_pallets: { id: string; counted_at: string | null; label_ack_at: string | null; quarantine: unknown[] | null; pallets: { pallet_code: string } | null }[] };
  const rows = res.data as Row[];
  const flat = rows.flatMap((d) => d.receiving_session_pallets.map((sp) => ({ d, sp, code: sp.pallets?.pallet_code ?? "" })));
  try {
    const { asOf, at } = await observe(flat.map((x) => x.code).filter(Boolean));
    return {
      ok: true,
      asOf,
      pallets: flat.map(({ d, sp, code }) => ({
        ...(at.get(code) ?? { code, location: null, zoneStatus: null }),
        spId: sp.id, deliveryId: d.id, poId: d.po_id, labelled: !!sp.label_ack_at, counted: !!sp.counted_at,
        held: Array.isArray(sp.quarantine) && sp.quarantine.length > 0,
      })),
    };
  } catch {
    return { ok: false, message: "Nexus could not verify where the pallets stand right now. Nothing is counted as put away." };
  }
}

export interface BookInput { sessionPalletId: string; lines: unknown[]; wrong: unknown[]; note: string; date: string }

/** Count one pallet: live pallets must be verified INBOUND in RCV-OUT by a fresh Nexus read in this request. */
export async function guidedBook(actorId: string, liveOwner: string | null, input: BookInput) {
  const db = await admin();
  const spRes = await db
    .from("receiving_session_pallets")
    .select("id,owner_id,is_demo,counted_at,pallets(pallet_code)")
    .eq("id", input.sessionPalletId)
    .maybeSingle();
  const sp = spRes.data as { owner_id: string; is_demo: boolean; counted_at: string | null; pallets: { pallet_code: string } | null } | null;
  if (spRes.error || !sp) return { ok: false as const, message: "Pallet not found in this receiving session." };
  let verified: string | null = null;
  if (!sp.is_demo && !sp.counted_at) {
    if (!liveOwner || liveOwner !== sp.owner_id) return { ok: false as const, message: "Warehouse access denied." };
    const code = sp.pallets?.pallet_code ?? "";
    try {
      const o = (await observe([code])).at.get(code);
      if (o?.location !== RCV_ZONE || o.zoneStatus !== "inbound")
        return { ok: false as const, message: `Nexus shows ${code} ${o?.location ? `at ${o.location}${o.zoneStatus ? ` (${o.zoneStatus})` : ""}` : "unregistered"}, not INBOUND in RECEIVING / OUTBOUND. Nothing was saved.` };
      verified = "RCV-OUT:inbound";
    } catch {
      return { ok: false as const, message: "Nexus could not verify this pallet in RECEIVING / OUTBOUND. Nothing was saved — try again." };
    }
  }
  const r = await db.rpc("guided_book_pallet_trusted", {
    p_actor: actorId, p_verified_zone: verified, p_sp: input.sessionPalletId,
    p_lines: input.lines, p_wrong: input.wrong, p_note: input.note, p_receipt_date: input.date,
  });
  if (r.error) return { ok: false as const, message: (r.error.message ?? "The pallet could not be saved.").replace(/^.*?ERROR:\s*/, "") };
  return { ok: true as const, session: JSON.stringify(r.data) };
}

/** Owner-only final discrepancy declaration. The server reads placement; the browser cannot assert a spot. */
export async function guidedFinalize(actorId: string, liveOwner: string | null, input: { deliveryId: string; expected: unknown[]; note: string }) {
  const db = await admin();
  const r = await db.from("warehouse_deliveries").select("owner_id,is_demo,po_id").eq("id", input.deliveryId).eq("owner_id", actorId).eq("guided", true).is("session_pallet_id", null).maybeSingle();
  const d = r.data as { owner_id: string; is_demo: boolean; po_id: string } | null;
  if (r.error || !d || (!d.is_demo && liveOwner !== actorId)) return { ok: false as const, message: "Only the warehouse owner can finalize this PO." };
  let placements: { spId: string; location: string | null }[];
  if (d.is_demo) {
    const ps = await db.from("receiving_session_pallets").select("id,warehouse_deliveries!inner(po_id),pallets(nexus_location)").eq("owner_id", actorId).eq("is_demo", true).eq("warehouse_deliveries.po_id", d.po_id);
    if (ps.error) return { ok: false as const, message: "Pallet progress could not be verified." };
    // Demo's established label-completed flow remains separate from physical Live authority.
    placements = (ps.data as { id: string }[]).map((p) => ({ spId: p.id, location: null }));
  } else {
    const floor = await guidedFloor(actorId, [d.po_id]);
    if (!floor.ok) return floor;
    placements = floor.pallets.map((p) => ({ spId: p.spId, location: p.location }));
  }
  const saved = await db.rpc("guided_finalize_po_trusted", { p_actor: actorId, p_delivery: input.deliveryId, p_expected: input.expected, p_placements: placements, p_verified_at: new Date().toISOString(), p_note: input.note });
  if (saved.error) return { ok: false as const, message: saved.error.message ?? "Final discrepancies could not be recorded." };
  return { ok: true as const, result: JSON.stringify(saved.data) };
}

/** Signed completion: the server confirms every pallet is placed (Live: fresh read) before the acknowledgement is stored. */
export async function guidedSign(actorId: string, liveOwner: string | null, input: { deliveryId: string; key: string; method: "drawn" | "staff_assisted"; signature: string; note: string }) {
  const db = await admin();
  const r = await db.from("warehouse_deliveries").select("owner_id,is_demo,po_id").eq("id", input.deliveryId).eq("guided", true).is("session_pallet_id", null).maybeSingle();
  const d = r.data as { owner_id: string; is_demo: boolean; po_id: string } | null;
  if (r.error || !d) return { ok: false as const, message: "Shipment not found." };
  let placements: { spId: string; location: string | null }[] = [];
  if (!d.is_demo) {
    if (!liveOwner || liveOwner !== d.owner_id) return { ok: false as const, message: "Warehouse access denied." };
    const floor = await guidedFloor(d.owner_id, [d.po_id]);
    if (!floor.ok) return { ok: false as const, message: "Pallet locations can't be checked right now. Try again." };
    placements = floor.pallets.filter((p) => p.deliveryId === input.deliveryId).map((p) => ({ spId: p.spId, location: p.location }));
  }
  const saved = await db.rpc("guided_sign_completion_trusted", {
    p_actor: actorId, p_delivery: input.deliveryId, p_key: input.key, p_method: input.method,
    p_signature: input.method === "drawn" ? input.signature : null, p_note: input.method === "staff_assisted" ? input.note : null,
    p_placements: placements, p_verified_at: new Date().toISOString(),
  });
  if (saved.error) return { ok: false as const, message: (saved.error.message ?? "Not saved. Try again.").replace(/^.*?ERROR:\s*/, "") };
  return { ok: true as const };
}
