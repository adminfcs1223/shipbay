/**
 * Nexus (shared floor service) — read-only response checks. Pure and browser-safe: no keys, no network.
 * Every answer must come from the TEST floor (HILLSBOROUGH-TEST, test:true where the answer carries it) or it is refused
 * whole. Only the fields Souled draws are kept; notes, references, other companies' pallet ids, occupancy counts and
 * timestamps we don't show never leave the server.
 */
export const NEXUS_WAREHOUSE = "HILLSBOROUGH-TEST";
export const NEXUS_TIME_ZONE = "America/New_York";

export type NexusFailCode =
  | "not_configured" | "redirect_refused" | "timeout" | "network" | "unauthorized" | "forbidden" | "http_error"
  | "not_json" | "too_large" | "not_ok" | "wrong_floor" | "bad_shape" | "paused";

export class NexusRefusal extends Error {
  constructor(readonly code: NexusFailCode, message: string) { super(message); this.name = "NexusRefusal"; }
}

export interface NexusSpot { code: string; kind: string; zone: string; block: string; col: number; row: number; status: string }
export type LandmarkAt = "top-left" | "top-right" | "centre" | "bottom-left" | "bottom-right";
export interface NexusLandmark { at: LandmarkAt; key: string; label: string }
export interface NexusRetired { code: string; reason: string; status: string }
export interface NexusMap {
  warehouse: string; test: true; mapVersion: number | null; occupancyState: string;
  spots: NexusSpot[]; landmarks: NexusLandmark[]; retired: NexusRetired[];
}
export interface NexusOccupancy { warehouse: string; test: true; occupancyState: string; asOf: string | null }
export interface NexusEvent {
  /** Souled's own booking id — only for Souled's own events. */
  id: string | null; mine: boolean; company: string; direction: "inbound" | "outbound" | "other";
  startsAt: string; endsAt: string | null; pallets: number | null; status: string;
}
export interface NexusCalendar { warehouse: string; from: string; to: string; events: NexusEvent[]; dropped: number }

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, re: RegExp, max: number): string | null =>
  typeof v === "string" && v.length <= max && re.test(v) ? v : null;
const int = (v: unknown, min: number, max: number): number | null =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;
const iso = (v: unknown): string | null =>
  typeof v === "string" && v.length <= 40 && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v)) ? v : null;

const CODE = /^[A-Z0-9][A-Z0-9-]{0,23}$/;
const WORD = /^[a-z][a-z0-9_-]{0,23}$/;
const LANDMARK_AT: readonly string[] = ["top-left", "top-right", "centre", "bottom-left", "bottom-right"];

/** Fail closed unless the answer is ok and from the test floor. `requireTest`: the answer must say test:true. */
export function checkFloor(j: unknown, requireTest: boolean): Obj {
  if (!isObj(j) || j["ok"] !== true) throw new NexusRefusal("not_ok", "Nexus didn't confirm the answer.");
  if (j["warehouse"] !== NEXUS_WAREHOUSE) throw new NexusRefusal("wrong_floor", "Nexus answered for a different warehouse, so nothing is shown.");
  if (requireTest ? j["test"] !== true : "test" in j && j["test"] !== true)
    throw new NexusRefusal("wrong_floor", "Nexus didn't confirm this is the test floor, so nothing is shown.");
  return j;
}

export function sanitizeMap(j: unknown): NexusMap {
  const m = checkFloor(j, true);
  const bad = () => new NexusRefusal("bad_shape", "The Nexus map has an unexpected shape, so it isn't drawn.");
  if (!Array.isArray(m["positions"]) || !Array.isArray(m["landmarks"])) throw bad();
  const spots: NexusSpot[] = m["positions"].map((p) => {
    if (!isObj(p)) throw bad();
    const s = {
      code: str(p["code"], CODE, 24), kind: str(p["kind"], WORD, 24), zone: str(p["zone"], WORD, 24),
      block: str(p["block"], WORD, 24), col: int(p["col"], 1, 99), row: int(p["row"], 1, 99), status: str(p["status"], WORD, 24),
    };
    if (Object.values(s).some((v) => v === null)) throw bad();
    return s as NexusSpot;
  });
  if (new Set(spots.map((s) => s.code)).size !== spots.length) throw bad();
  const landmarks: NexusLandmark[] = m["landmarks"].map((l) => {
    if (!isObj(l)) throw bad();
    const at = typeof l["at"] === "string" && LANDMARK_AT.includes(l["at"]) ? (l["at"] as LandmarkAt) : null;
    const key = str(l["key"], WORD, 24), label = str(l["label"], /^[\p{L}\p{N} &'/-]{1,40}$/u, 40);
    if (!at || !key || !label) throw bad();
    return { at, key, label };
  });
  const retired: NexusRetired[] = (Array.isArray(m["not_drawn"]) ? m["not_drawn"] : []).map((r) => {
    if (!isObj(r)) throw bad();
    const code = str(r["code"], CODE, 24), status = str(r["status"], WORD, 24) ?? "unavailable";
    const reason = typeof r["reason"] === "string" ? r["reason"].replace(/[^\p{L}\p{N} .,;:'()/-]/gu, "").slice(0, 160) : "";
    if (!code) throw bad();
    return { code, reason, status };
  });
  return {
    warehouse: NEXUS_WAREHOUSE, test: true,
    mapVersion: int(m["map_version"], 0, 1_000_000),
    occupancyState: str(m["occupancy_state"], WORD, 24) ?? "unknown",
    spots, landmarks, retired,
  };
}

/** Occupancy: only the state and its time. Per-spot counts are deliberately not passed on (never shown as free/empty). */
export function sanitizeOccupancy(j: unknown): NexusOccupancy {
  const o = checkFloor(j, true);
  return { warehouse: NEXUS_WAREHOUSE, test: true, occupancyState: str(o["occupancy_state"], WORD, 24) ?? "unknown", asOf: iso(o["as_of"]) };
}

/** A plain calendar date YYYY-MM-DD (real date). */
export const isPlainDate = (s: unknown): s is string =>
  typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

export const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10);
};

/** Visible range [from, to) — to is exclusive. At most 62 days. */
export function checkRange(from: unknown, to: unknown): { from: string; to: string } {
  if (!isPlainDate(from) || !isPlainDate(to)) throw new Error("Dates must be YYYY-MM-DD.");
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;
  if (days < 1 || days > 62) throw new Error("The date range must be 1 to 62 days.");
  return { from, to };
}

const NY_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: NEXUS_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
/** The New York calendar day of an instant, as YYYY-MM-DD. */
export const nyDate = (instant: string) => NY_DATE.format(new Date(instant));

/**
 * Calendar answer → safe events whose New York date falls in [from, to). Nexus is asked one day wider on each side so a
 * late-evening New York booking (next day in UTC) is never lost; then events are filtered by New York date here.
 */
export function sanitizeCalendar(j: unknown, range: { from: string; to: string }): NexusCalendar {
  const c = checkFloor(j, false);
  if (!Array.isArray(c["events"])) throw new NexusRefusal("bad_shape", "The Nexus calendar has an unexpected shape.");
  let dropped = 0;
  const events: NexusEvent[] = [];
  for (const e of c["events"]) {
    const startsAt = isObj(e) ? iso(e["starts_at"]) : null;
    if (!isObj(e) || !startsAt) { dropped++; continue; }
    const day = nyDate(startsAt);
    if (day < range.from || day >= range.to) continue;
    const mine = e["mine"] === true;
    const dir = e["direction"];
    events.push({
      id: mine ? str(e["id"], /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/, 80) : null,
      mine,
      company: mine ? "Souled" : (str(e["company"], /^[A-Za-z0-9][A-Za-z0-9 &._-]{0,39}$/, 40) ?? "Another company"),
      direction: dir === "inbound" || dir === "outbound" ? dir : "other",
      startsAt, endsAt: iso(e["ends_at"]),
      pallets: int(e["pallets"], 0, 999),
      status: str(e["status"], WORD, 24) ?? "unknown",
    });
  }
  events.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
  return { warehouse: NEXUS_WAREHOUSE, from: range.from, to: range.to, events, dropped };
}

// ---------- Floor layout (registry-driven) ----------

/** Where each Nexus block is drawn. Spots come only from Nexus; this says which side of the walkway a block sits on. */
export const BLOCK_REGISTRY: Record<string, { side: "left" | "right" | "right-lower"; label: string; storage: boolean; expect: number }> = {
  outbound: { side: "left", label: "Outbound", storage: true, expect: 36 },
  inbound: { side: "right", label: "Inbound", storage: true, expect: 30 },
  staging: { side: "right-lower", label: "Staging", storage: false, expect: 2 },
};

export interface LayoutBlock { key: string; label: string; storage: boolean; cols: number[]; rows: number[]; spots: NexusSpot[] }
export interface FloorLayout {
  left: LayoutBlock[]; right: LayoutBlock[]; rightLower: LayoutBlock[];
  /** Active positions not in a drawn block (e.g. the receiving dock RCV-DOCK). */
  other: NexusSpot[];
  storageCount: number; stagingCount: number; warnings: string[];
  landmark: (at: LandmarkAt) => NexusLandmark | null;
}

export function floorLayout(map: NexusMap): FloorLayout {
  const byBlock = new Map<string, NexusSpot[]>();
  const other: NexusSpot[] = [];
  for (const s of map.spots) {
    if (!BLOCK_REGISTRY[s.block]) { other.push(s); continue; }
    byBlock.set(s.block, [...(byBlock.get(s.block) ?? []), s]);
  }
  const warnings: string[] = [];
  const out: FloorLayout = {
    left: [], right: [], rightLower: [], other: other.sort((a, b) => a.code.localeCompare(b.code)),
    storageCount: 0, stagingCount: 0, warnings,
    landmark: (at) => map.landmarks.find((l) => l.at === at) ?? null,
  };
  for (const [key, reg] of Object.entries(BLOCK_REGISTRY)) {
    const spots = byBlock.get(key) ?? [];
    if (spots.length !== reg.expect) warnings.push(`${reg.label}: Nexus lists ${spots.length} spots (expected ${reg.expect}).`);
    if (!spots.length) continue;
    const block: LayoutBlock = {
      key, label: reg.label, storage: reg.storage, spots,
      cols: [...new Set(spots.map((s) => s.col))].sort((a, b) => a - b),
      rows: [...new Set(spots.map((s) => s.row))].sort((a, b) => a - b),
    };
    if (reg.storage) out.storageCount += spots.length; else out.stagingCount += spots.length;
    (reg.side === "left" ? out.left : reg.side === "right" ? out.right : out.rightLower).push(block);
  }
  return out;
}

/** Spot at a block's column/row (Nexus numbering), if any. */
export const spotAt = (b: LayoutBlock, col: number, row: number) => b.spots.find((s) => s.col === col && s.row === row) ?? null;
