// ShipBay adapter for Souled's pallet-delete.functions.ts: the same orchestration (fresh Nexus read → one database transaction →
// journaled release with retries) runs in the WMS bridge (supabase/functions/nexus-bridge/receiving.js).
// @ts-expect-error plain JS module
import { bridge } from "../../../../nexusBridge.js";
const post = async (path: string, body: Record<string, unknown>) => {
  const r = await bridge(path, { method: "POST", body });
  if (!r.ok) throw new Error(String(r.message || "The request could not be completed."));
  return r;
};
export const previewPalletDeleteFn = async ({ data }: { data: { palletId: string } }) => (await post("/rcv/pallet-delete/preview", { pallet: data.palletId })).preview;
export const confirmPalletDeleteFn = async ({ data }: { data: { palletId: string; version: string; key: string; alreadyPending: boolean } }) =>
  (await post("/rcv/pallet-delete/confirm", { pallet: data.palletId, version: data.version, key: data.key, alreadyPending: data.alreadyPending })).result;
export const finishPalletDelete = async ({ data }: { data: { palletId: string } }) => (await post("/rcv/pallet-delete/finish", { pallet: data.palletId })).result;
export const resumePalletDeletesFn = async () => { const r = await post("/rcv/pallet-delete/resume", {}); return { resumed: r.resumed ?? 0, deleted: r.deleted ?? 0 }; };
export const previewShipmentDeleteFn = async ({ data }: { data: { deliveryId: string } }) => (await post("/rcv/shipment-delete/preview", { session: data.deliveryId })).preview;
export const confirmShipmentDeleteFn = async ({ data }: { data: { deliveryId: string; version: string; key: string } }) =>
  (await post("/rcv/shipment-delete/confirm", { session: data.deliveryId, version: data.version, key: data.key })).result;
