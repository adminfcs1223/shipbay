import { NEXUS_PINNED_MAP, parseRegistryMap, type RegistryMap } from "./registry";

export const PRODUCTION_ZONE = "RCV-OUT";
export const PRODUCTION_MAP_V5 = {
  version: 5,
  checksum: "91d76cdefd051ca8d4f4a45c425b98cd404e05b077816eb9b4e14252f872b191",
} as const;
/** Nexus HILLSBOROUGH map v6 (2026-11-29, owner): the right bank is two rows of 13; these four are retired (not_drawn, unavailable). */
export const PRODUCTION_MAP_V6 = {
  version: 6,
  checksum: "67c3c4b39437dce5c940966da0c83efa28e027fe67632d219f323129a5b48b32",
} as const;
export const RETIRED_POSITIONS_V6 = ["P-14", "P-15", "P-29", "P-30"] as const;
export type ZoneStatus = "inbound" | "outbound";
export const isZoneStatus = (value: unknown): value is ZoneStatus => value === "inbound" || value === "outbound";

export const PRODUCTION_FLOOR = { warehouse: "HILLSBOROUGH", test: false } as const;
export interface RecordedPosition {
  code: string;
  status: string;
  used: number;
  capacity: number | null;
  free: number | null;
  companies: { company: string; pallets: number; inbound?: number; outbound?: number }[];
  updatedAt: string;
  zonePallets?: { pallet: string; status: ZoneStatus }[];
}
export interface ProductionMapData {
  map: RegistryMap;
  positions: RecordedPosition[];
  asOf: string;
  fetchedAt: string;
}
export type ProductionMapResult = { ok: true; data: ProductionMapData } | { ok: false; message: string };
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const time = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v) ? Date.parse(v) : NaN);
const refuse = (reason: string): never => {
  throw new Error(reason);
};
const productionStates = new Set(["verified", "initialized", "ready", "forward_only"]);

/** Strict read-only production DTO. Only ShipBay's own zone pallet identifiers are returned (ShipBay adapter: Souled → ShipBay as the own company). */
export function parseProductionMap(mapAnswer: unknown, occupancy: unknown, now: number, floor: { warehouse: string; test: boolean } = PRODUCTION_FLOOR): ProductionMapData {
  const version = obj(mapAnswer) ? mapAnswer["map_version"] : null;
  const pin = version === 6 ? PRODUCTION_MAP_V6 : version === 5 ? PRODUCTION_MAP_V5 : NEXUS_PINNED_MAP;
  const map = parseRegistryMap(mapAnswer, pin, floor);
  const zoneEnabled = pin.version >= 5;
  // v6: retired positions are never drawn and never a destination; Nexus lists them under not_drawn and in occupancy (empty).
  const retired = new Set<string>(pin.version === 6 ? RETIRED_POSITIONS_V6 : []);
  // ShipBay adapter: the Nexus test floor (HILLSBOROUGH-TEST, used by ShipBay's isolated dev build) reports "synthetic"; it is
  // accepted there only. The real floor keeps Souled's approved states unchanged.
  const approved = floor.test ? new Set([...productionStates, "synthetic"]) : productionStates;
  if (!approved.has(map.occupancyState)) refuse("Production map occupancy state is not approved.");
  const registry = new Map([...map.drawn, ...map.unplaced].map((p) => [p.code, p]));
  const expected = new Set([
    ...Array.from({ length: 66 }, (_, i) => `P-${String(i + 1).padStart(2, "0")}`).filter((code) => !retired.has(code)),
    "STG-01",
    "STG-02",
    "RCV-DOCK",
    ...(zoneEnabled ? [PRODUCTION_ZONE] : []),
  ]);
  const dock = registry.get("RCV-DOCK");
  const zone = registry.get(PRODUCTION_ZONE);
  if (
    registry.size !== expected.size ||
    map.drawn.length !== 68 - retired.size ||
    map.drawn.filter((p) => p.kind === "pallet").length !== 66 - retired.size ||
    [...retired].some((code) => !map.notDrawn.some((n) => n.code === code)) ||
    map.drawn.filter((p) => p.kind === "staging").length !== 2 ||
    dock?.kind !== "dock" ||
    dock.x !== null ||
    [...expected].some((code) => !registry.has(code))
  )
    refuse("Production registry does not contain the approved locations.");
  if (
    zoneEnabled &&
    (zone?.kind !== "zone" ||
      zone.x !== null ||
      zone.capacity !== null ||
      map.grid.topRows !== 3 ||
      !map.blocks.some((block) => block.location === PRODUCTION_ZONE && block.key === zone.block))
  )
    refuse("Production zone footprint is invalid.");
  if (
    !obj(occupancy) ||
    occupancy["ok"] !== true ||
    occupancy["warehouse"] !== floor.warehouse ||
    occupancy["test"] !== floor.test
  )
    refuse(`Occupancy is not from the ${floor.warehouse} floor.`);
  const b = occupancy as Record<string, unknown>;
  const stamp = time(b["as_of"]);
  if (!Number.isFinite(stamp) || stamp > now + 60_000 || now - stamp > 300_000)
    refuse("The production floor observation is stale or has no valid timestamp.");
  if (!approved.has(String(b["occupancy_state"]))) refuse("Production occupancy state is not approved.");
  if (!Array.isArray(b["locations"]) || b["locations"].length !== expected.size + retired.size)
    refuse("Occupancy does not include the complete registered floor.");
  const seen = new Set<string>();
  const positions: RecordedPosition[] = [];
  for (const raw of b["locations"] as unknown[]) {
    if (!obj(raw) || typeof raw["code"] !== "string") refuse("Malformed occupancy location.");
    const r = raw as Record<string, unknown>;
    const code = r["code"] as string;
    if (retired.has(code)) {
      if (seen.has(code) || r["used"] !== 0 || r["status"] === "open") refuse("A retired position is open or holds a pallet.");
      seen.add(code);
      continue;
    }
    const p = registry.get(code);
    if (!p || seen.has(code)) refuse("Unknown or duplicate occupancy code.");
    if (!p) continue;
    seen.add(code);
    if (
      r["kind"] !== p.kind ||
      r["zone"] !== p.zone ||
      typeof r["status"] !== "string" ||
      !["open", "closed", "blocked", "retired"].includes(r["status"]) ||
      (p.status !== "open" && r["status"] === "open")
    )
      refuse("Occupancy contradicts the registered location.");
    const used = r["used"],
      capacity = r["capacity"],
      free = r["free"];
    if (
      !count(used) ||
      !(capacity === null || count(capacity)) ||
      capacity !== p.capacity ||
      !(free === null || count(free))
    )
      refuse("Invalid occupancy counts or capacity.");
    if (
      typeof used !== "number" ||
      !(capacity === null || typeof capacity === "number") ||
      !(free === null || typeof free === "number")
    )
      refuse("Invalid counters.");
    const updated = p.kind === "zone" && r["updated_at"] == null ? stamp : time(r["updated_at"]);
    if (!Number.isFinite(updated) || updated > stamp) refuse("Invalid or out-of-order location timestamp.");
    if (!Array.isArray(r["occupants"])) refuse("Missing company totals.");
    const companies: RecordedPosition["companies"] = [];
    const companySet = new Set<string>();
    for (const entry of r["occupants"] as unknown[]) {
      if (
        !obj(entry) ||
        typeof entry["company"] !== "string" ||
        !/^[A-Z0-9][A-Z0-9_-]{0,31}$/.test(entry["company"]) ||
        !count(entry["pallets"]) ||
        entry["pallets"] === 0 ||
        companySet.has(entry["company"])
      )
        refuse("Invalid company occupancy totals.");
      const e = entry as { company: string; pallets: number };
      companySet.add(e.company);
      const inbound = (entry as Record<string, unknown>)["inbound"];
      const outbound = (entry as Record<string, unknown>)["outbound"];
      if (p.kind === "zone") {
        if (!count(inbound) || !count(outbound) || Number(inbound) + Number(outbound) !== e.pallets)
          refuse("Invalid zone company totals.");
        companies.push({
          company: e.company,
          pallets: e.pallets,
          inbound: Number(inbound),
          outbound: Number(outbound),
        });
      } else companies.push({ company: e.company, pallets: e.pallets });
    }
    const usedCount = used as number,
      capacityCount = capacity as number | null,
      freeCount = free as number | null;
    if (p.kind !== "zone" && p.x === null && usedCount !== 0) refuse("Undrawn registry locations must be empty.");
    if (
      companies.reduce((sum, c) => sum + c.pallets, 0) !== usedCount ||
      (capacityCount === null
        ? freeCount !== null
        : usedCount > capacityCount || freeCount !== capacityCount - usedCount)
    )
      refuse("Contradictory occupancy totals.");
    let zonePallets: RecordedPosition["zonePallets"];
    if (p.kind === "zone") {
      const ids = r["your_pallets"];
      const statuses = r["your_pallets_status"];
      const souledCount = companies.find((company) => company.company === "SHIPBAY")?.pallets ?? 0;
      if (
        r["shared"] !== true ||
        !Array.isArray(ids) ||
        !Array.isArray(statuses) ||
        ids.length !== souledCount ||
        statuses.length !== souledCount
      )
        refuse("Invalid ShipBay zone pallet list.");
      const ownIds = new Set(ids as unknown[]);
      const added = new Set<string>();
      zonePallets = (statuses as unknown[]).map((entry) => {
        if (
          !obj(entry) ||
          typeof entry["pallet"] !== "string" ||
          !/^[A-Za-z0-9._:-]{1,64}$/.test(entry["pallet"]) ||
          !ownIds.has(entry["pallet"]) ||
          added.has(entry["pallet"]) ||
          !isZoneStatus(entry["zone_status"])
        )
          throw new Error("Invalid ShipBay zone pallet status.");
        added.add(entry["pallet"]);
        return { pallet: entry["pallet"], status: entry["zone_status"] };
      });
    }
    positions.push({
      ...(zonePallets ? { zonePallets } : {}),
      code,
      status: String(r["status"]),
      used: usedCount,
      capacity: capacityCount,
      free: freeCount,
      companies,
      updatedAt: new Date(updated).toISOString(),
    });
  }
  // Strip ancillary upstream text; positions, layout and landmarks have already passed the pinned checksum parser.
  return {
    map: { ...map, notDrawn: [], sourceMovesEnabled: null },
    positions,
    asOf: new Date(stamp).toISOString(),
    fetchedAt: new Date(now).toISOString(),
  };
}

/**
 * Codes Souled may send a pallet to. Numbered positions need recorded free room (capacity − used ≥ 1). Staging spots
 * (STG-01/02) have no capacity limit in Nexus (capacity and free are null), so they qualify when open and empty —
 * one pallet per staging spot here, and Nexus's own location_full stays the final guard. The shared zone is listed
 * first when open. The dock is never a destination.
 */
export function movementDestinations(data: ProductionMapData): string[] {
  const kinds = new Map(data.map.drawn.map((p) => [p.code, p.kind]));
  const open = new Set(
    data.positions
      .filter((position) => {
        if (position.status !== "open" || position.used !== 0) return false;
        const kind = kinds.get(position.code);
        if (kind === "staging") return position.capacity === null && position.free === null;
        return kind === "pallet" && position.free !== null && position.free > 0;
      })
      .map((position) => position.code),
  );
  const codes = data.map.drawn.filter((position) => open.has(position.code)).map((position) => position.code);
  if (data.positions.some((position) => position.code === PRODUCTION_ZONE && position.status === "open"))
    codes.unshift(PRODUCTION_ZONE);
  return codes;
}
