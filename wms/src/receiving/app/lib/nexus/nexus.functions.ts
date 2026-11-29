// ShipBay adapter for Souled's nexusRegisterInbound: register one pallet INBOUND in RECEIVING / OUTBOUND through the WMS bridge
// (POST /rcv/register → ShipBay's existing zone path: wms_zone_begin → Nexus → wms_nexus_op_commit).
// @ts-expect-error plain JS module
import { bridge } from "../../../../nexusBridge.js";
export async function nexusRegisterInbound({ data }: { data: { sessionPalletId: string } }) {
  const r = await bridge("/rcv/register", { method: "POST", body: { sp: data.sessionPalletId } });
  return r.ok ? { ok: true as const, location: r.location ?? "RCV-OUT", replayed: !!r.replayed } : { ok: false as const, message: String(r.message || "Nexus did not confirm the registration."), pending: !!r.pending };
}
