// ShipBay adapter for Souled's nexus.functions.ts: registration into RECEIVING / OUTBOUND and the guided placement calls, run by
// the WMS bridge through ShipBay's existing journaled Nexus path (wms_zone_begin / wms_move_begin → Nexus → wms_nexus_op_commit).
// @ts-expect-error plain JS module
import { bridge } from "../../../../nexusBridge.js";
export async function nexusRegisterInbound({ data }: { data: { sessionPalletId: string } }) {
  const r = await bridge("/rcv/register", { method: "POST", body: { sp: data.sessionPalletId } });
  return r.ok ? { ok: true as const, location: r.location ?? "RCV-OUT", replayed: !!r.replayed } : { ok: false as const, message: String(r.message || "Nexus did not confirm the registration."), pending: !!r.pending };
}
export type MovementInput =
  | { mode: "status"; palletId: string; code?: string }
  | { mode: "submit"; palletId: string; code?: string; requestId: string; action: string; from: string | null; to: string | null; confirmation: string; zoneStatus?: string }
  | { mode: "retry"; palletId: string; code?: string; requestId: string; confirmed: true };
/** Souled nexusPlace: status of one pallet, or a placement / retry. The pallet is named by its ShipBay id (code). */
export async function nexusPlace({ data }: { data: MovementInput }) {
  const r = await bridge("/rcv/place", { method: "POST", body: { mode: data.mode, pallet: data.code ?? data.palletId, ...(data.mode === "submit" ? { to: data.to } : {}), ...(data.mode === "retry" ? { requestId: data.requestId } : {}) } });
  if (!r.ok) return { ok: false as const, message: String(r.message || "Movement could not be confirmed.") };
  return r.result;
}
