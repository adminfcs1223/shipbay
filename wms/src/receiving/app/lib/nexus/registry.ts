/**
 * Nexus floor-map registry (GET /v1/map) — read-only parser for a pinned map version. Pure and browser-safe: no keys,
 * no network. Everything drawn comes from the registry answer itself (grid, blocks, landmarks, each position's x/y);
 * nothing here knows which code sits where. An answer is refused whole unless it is from the test floor, carries the
 * pinned map_version and checksum, AND its positions/landmarks/layout re-hash to that checksum with Nexus's own method:
 *   sha256( jsonb_text(positions) || jsonb_text(landmarks) || jsonb_text(layout) )   (nexus.api_map / nexus._hash)
 */
import { NEXUS_WAREHOUSE } from "./sanitize";

/** The map Souled is pinned to. A different version or checksum means "fetch/approve the new map", never "draw it". */
export const NEXUS_PINNED_MAP = {
  version: 4,
  checksum: "be3cc8f3e9134cb4dfe7d3ac41773bc5d231ed56b4a42c05f5939467d67c8c4f",
} as const;

export type RegistryFailCode = "not_ok" | "wrong_floor" | "wrong_version" | "checksum_mismatch" | "bad_shape";

export class RegistryRefusal extends Error {
  constructor(
    readonly code: RegistryFailCode,
    message: string,
  ) {
    super(message);
    this.name = "RegistryRefusal";
  }
}

export type Range = readonly [number, number];
/** `code` is the canonical identifier of a position (the map answer carries no UUIDs or barcodes). */
export interface RegistryPosition {
  code: string;
  kind: string;
  zone: string | null;
  block: string;
  col: number | null;
  row: number | null;
  x: number | null;
  y: number | null;
  capacity: number | null;
  status: string;
}
export type DrawnPosition = RegistryPosition & { x: number; y: number };
export interface RegistryBlock {
  key: string;
  label: string;
  side: string | null;
  x: Range;
  y: Range;
  location?: string;
}
export interface RegistryLandmark {
  key: string;
  label: string;
  at: string;
  edge: "top" | "bottom" | null;
  x: Range;
}
export interface RegistryNotDrawn {
  code: string;
  status: string;
  reason: string;
}
export interface RegistryMap {
  warehouse: string;
  test: boolean;
  mapVersion: number;
  checksum: string;
  occupancyState: string;
  /** Always false: Souled never moves pallets through Nexus, whatever the source says. */
  movesEnabled: false;
  /** What the answer itself said about moves (the synthetic test floor says true) — shown, never acted on. */
  sourceMovesEnabled: boolean | null;
  grid: { cols: number; rows: number; topRows?: number };
  blocks: RegistryBlock[];
  landmarks: RegistryLandmark[];
  /** Positions with a square on the grid, in registry order. */
  drawn: DrawnPosition[];
  /** Positions the registry lists without a square (e.g. the dock itself) — never drawn as a pallet spot. */
  unplaced: RegistryPosition[];
  notDrawn: RegistryNotDrawn[];
}

// ---------------- Nexus checksum (PostgreSQL jsonb text + SHA-256) ----------------

const enc = new TextEncoder();

function compareKeys(a: string, b: string): number {
  // jsonb keeps object keys sorted by byte length first, then bytewise.
  const ab = enc.encode(a),
    bb = enc.encode(b);
  if (ab.length !== bb.length) return ab.length - bb.length;
  for (let i = 0; i < ab.length; i++) if (ab[i] !== bb[i]) return ab[i]! - bb[i]!;
  return 0;
}

function pgString(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === '"') out += '\\"';
    else if (ch === "\\") out += "\\\\";
    else if (ch === "\b") out += "\\b";
    else if (ch === "\f") out += "\\f";
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (c < 0x20) out += `\\u${c.toString(16).padStart(4, "0")}`;
    else out += ch;
  }
  return `${out}"`;
}

/**
 * The text PostgreSQL prints for a jsonb value (what `v::text` gives inside nexus.api_map). Only integers are accepted:
 * a fractional/huge number can't be reproduced exactly after JSON parsing, so it is refused rather than guessed.
 */
export function pgJsonbText(v: unknown): string {
  if (v === null) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v))
      throw new RegistryRefusal("bad_shape", "The Nexus map has a number Souled can't check exactly.");
    return String(v);
  }
  if (typeof v === "string") return pgString(v);
  if (Array.isArray(v)) return `[${v.map(pgJsonbText).join(", ")}]`;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o).sort(compareKeys);
    return `{${keys.map((k) => `${pgString(k)}: ${pgJsonbText(o[k])}`).join(", ")}}`;
  }
  throw new RegistryRefusal("bad_shape", "The Nexus map has a value Souled can't check.");
}

const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
  0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
  0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
  0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
  0xc67178f2,
]);

/** SHA-256 of the UTF-8 bytes of `text`, lowercase hex (same as PostgreSQL encode(sha256(convert_to(text,'utf8')),'hex')). */
export function sha256Hex(text: string): string {
  const msg = enc.encode(text);
  const len = msg.length;
  const total = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(total);
  buf.set(msg);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(total - 8, Math.floor(len / 0x20000000), false);
  view.setUint32(total - 4, (len << 3) >>> 0, false);
  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!,
        b = w[i - 2]!;
      const s0 = rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3);
      const s1 = rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!];
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0;
    h[1] = (h[1]! + b) >>> 0;
    h[2] = (h[2]! + c) >>> 0;
    h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0;
    h[5] = (h[5]! + f) >>> 0;
    h[6] = (h[6]! + g) >>> 0;
    h[7] = (h[7]! + hh) >>> 0;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, "0")).join("");
}

/** Nexus's map checksum, recomputed from an answer's own positions, landmarks and layout. */
export function nexusMapChecksum(answer: { positions: unknown; landmarks: unknown; layout: unknown }): string {
  return sha256Hex(pgJsonbText(answer.positions) + pgJsonbText(answer.landmarks) + pgJsonbText(answer.layout));
}

// ---------------- Parse (fail closed) ----------------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const CODE = /^[A-Z0-9][A-Z0-9-]{0,23}$/;
const WORD = /^[a-z][a-z0-9_-]{0,23}$/;
const LABEL = /^[\p{L}\p{N} &'/().-]{1,40}$/u;
const bad = (why: string) =>
  new RegistryRefusal("bad_shape", `The Nexus map has an unexpected shape (${why}), so it isn't drawn.`);
const intIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const word = (v: unknown, re: RegExp): string | null => (typeof v === "string" && re.test(v) ? v : null);

function range(v: unknown, max: number, what: string): Range {
  if (!Array.isArray(v) || v.length !== 2 || !intIn(v[0], 1, max) || !intIn(v[1], 1, max) || v[0] > v[1])
    throw bad(what);
  return [v[0], v[1]];
}

export function parseRegistryMap(
  answer: unknown,
  pin: { version: number; checksum: string } = NEXUS_PINNED_MAP,
  floor: { warehouse: string; test: boolean } = { warehouse: NEXUS_WAREHOUSE, test: true },
): RegistryMap {
  if (!isObj(answer) || answer["ok"] !== true)
    throw new RegistryRefusal("not_ok", "Nexus didn't confirm the map answer.");
  if (answer["warehouse"] !== floor.warehouse || answer["test"] !== floor.test)
    throw new RegistryRefusal("wrong_floor", "This map isn't from the Nexus test floor, so it isn't drawn.");
  if (answer["map_version"] !== pin.version)
    throw new RegistryRefusal(
      "wrong_version",
      `Nexus map version ${String(answer["map_version"])} isn't the approved version ${pin.version}, so it isn't drawn.`,
    );
  const claimed = answer["checksum"];
  if (typeof claimed !== "string" || claimed !== pin.checksum)
    throw new RegistryRefusal(
      "checksum_mismatch",
      "The Nexus map checksum isn't the approved one, so the map isn't drawn.",
    );
  if (!("positions" in answer) || !("landmarks" in answer) || !("layout" in answer)) throw bad("missing parts");
  if (
    nexusMapChecksum({ positions: answer["positions"], landmarks: answer["landmarks"], layout: answer["layout"] }) !==
    pin.checksum
  )
    throw new RegistryRefusal(
      "checksum_mismatch",
      "The Nexus map contents don't match its checksum, so the map isn't drawn.",
    );

  const layout = answer["layout"];
  if (!isObj(layout) || !isObj(layout["grid"])) throw bad("layout");
  const g = layout["grid"];
  if (!intIn(g["cols"], 1, 50) || !intIn(g["rows"], 1, 100)) throw bad("grid size");
  const topRows = g["top_rows"] ?? 0;
  if (!intIn(topRows, 0, 10)) throw bad("top rows");
  const grid = { cols: g["cols"], rows: g["rows"], ...(topRows > 0 ? { topRows } : {}) };
  if (g["origin"] !== undefined && g["origin"] !== "top-left") throw bad("grid origin");

  const blocks: RegistryBlock[] = (Array.isArray(layout["blocks"]) ? layout["blocks"] : []).map((b) => {
    if (!isObj(b)) throw bad("block");
    const key = word(b["key"], WORD),
      label = word(b["label"], LABEL);
    if (!key || !label) throw bad("block name");
    const x = range(b["x"], grid.cols, "block columns");
    const side = word(b["side"], WORD);
    if (b["location"] !== undefined) {
      const location = word(b["location"], CODE);
      const y = b["y"];
      if (
        !location ||
        b["shared"] !== true ||
        topRows < 1 ||
        !Array.isArray(y) ||
        y.length !== 2 ||
        !intIn(y[0], 1 - topRows, 0) ||
        !intIn(y[1], y[0], 0)
      )
        throw bad("zone footprint");
      return { key, label, side, x, y: [y[0], y[1]], location };
    }
    return { key, label, side, x, y: range(b["y"], grid.rows, "block rows") };
  });

  if (!Array.isArray(answer["landmarks"])) throw bad("landmarks");
  const landmarks: RegistryLandmark[] = answer["landmarks"].map((l) => {
    if (!isObj(l)) throw bad("landmark");
    const key = word(l["key"], WORD),
      label = word(l["label"], LABEL),
      at = word(l["at"], /^[a-z][a-z-]{0,23}$/);
    const edge = l["edge"] === undefined ? null : l["edge"] === "top" || l["edge"] === "bottom" ? l["edge"] : undefined;
    if (!key || !label || !at || edge === undefined) throw bad("landmark fields");
    return { key, label, at, edge, x: range(l["x"], grid.cols, "landmark columns") };
  });

  if (!Array.isArray(answer["positions"])) throw bad("positions");
  const seenCode = new Set<string>(),
    seenSquare = new Set<string>();
  const drawn: DrawnPosition[] = [],
    unplaced: RegistryPosition[] = [];
  for (const p of answer["positions"]) {
    if (!isObj(p)) throw bad("position");
    const code = word(p["code"], CODE),
      kind = word(p["kind"], WORD),
      block = word(p["block"], WORD),
      status = word(p["status"], WORD);
    if (!code || !kind || !block || !status) throw bad("position fields");
    if (seenCode.has(code)) throw bad(`${code} listed twice`);
    seenCode.add(code);
    const zone = p["zone"] === null || p["zone"] === undefined ? null : word(p["zone"], WORD);
    if (zone === null && p["zone"] != null) throw bad(`${code} zone`);
    const optInt = (v: unknown, max: number, what: string) => {
      if (v === null || v === undefined) return null;
      if (!intIn(v, 1, max)) throw bad(`${code} ${what}`);
      return v;
    };
    const pos: RegistryPosition = {
      code,
      kind,
      zone,
      block,
      status,
      col: optInt(p["col"], 999, "column"),
      row: optInt(p["row"], 999, "row"),
      x: optInt(p["x"], grid.cols, "x"),
      y: optInt(p["y"], grid.rows, "y"),
      capacity: optInt(p["capacity"], 100_000, "capacity"),
    };
    if ((pos.x === null) !== (pos.y === null)) throw bad(`${code} has half a square`);
    if (pos.x !== null && pos.y !== null) {
      const sq = `${pos.x},${pos.y}`;
      if (seenSquare.has(sq)) throw bad(`two positions on square ${sq}`);
      seenSquare.add(sq);
      drawn.push({ ...pos, x: pos.x, y: pos.y });
    } else unplaced.push(pos);
  }

  const notDrawn: RegistryNotDrawn[] = (Array.isArray(answer["not_drawn"]) ? answer["not_drawn"] : []).map((r) => {
    if (!isObj(r)) throw bad("not-drawn entry");
    const code = word(r["code"], CODE);
    if (!code) throw bad("not-drawn code");
    const reason =
      typeof r["reason"] === "string" ? r["reason"].replace(/[^\p{L}\p{N} .,;:'()/-]/gu, "").slice(0, 160) : "";
    return { code, status: word(r["status"], WORD) ?? "unavailable", reason };
  });

  return {
    warehouse: floor.warehouse,
    test: floor.test,
    mapVersion: pin.version,
    checksum: pin.checksum,
    occupancyState: word(answer["occupancy_state"], WORD) ?? "unknown",
    movesEnabled: false,
    sourceMovesEnabled: typeof answer["moves_enabled"] === "boolean" ? answer["moves_enabled"] : null,
    grid,
    blocks,
    landmarks,
    drawn,
    unplaced,
    notDrawn,
  };
}
