// ShipBay adapter for Souled's production-map.functions.ts: the same Nexus map + occupancy, read by the WMS bridge with ShipBay's
// own key (GET /rcv/map), parsed by Souled's parser (production-map.ts; the floor comes from the bridge: HILLSBOROUGH on the real
// floor, HILLSBOROUGH-TEST on staging — Souled pins the same two maps).
// @ts-expect-error plain JS module
import { bridge } from "../../../../nexusBridge.js";
import { parseProductionMap, type ProductionMapResult } from "./production-map";
export async function productionWarehouseMap(): Promise<ProductionMapResult> {
  const r = await bridge("/rcv/map");
  if (!r.ok) return { ok: false, message: String(r.message || "Current Nexus occupancy is unavailable.") };
  try { return { ok: true, data: parseProductionMap(r.map, r.occupancy, Date.now(), r.floor) }; }
  catch (e) { return { ok: false, message: e instanceof Error ? e.message : "The Nexus map could not be checked." }; }
}
export async function checkProductionNexusMovement() { return { connection: "not_available_in_shipbay" } as const; }
