// ShipBay adapter for Souled's guided.functions.ts: the same four server steps, run by the WMS bridge (see
// supabase/functions/nexus-bridge/receiving.js, a port of Souled's guided.server.ts). The browser never asserts a position.
// @ts-expect-error plain JS module
import { bridge } from "../../../../nexusBridge.js";
const loc = () => new URLSearchParams(window.location.hash.split("?")[1] ?? "");
export async function guidedFloorFn({ data }: { data: { poIds: string[] | null } }) {
  const r = await bridge("/rcv/floor", { method: "POST", body: { poIds: data.poIds } });
  return r.ok ? { ok: true as const, asOf: r.asOf, pallets: r.pallets } : { ok: false as const, message: String(r.message || "Nexus could not verify where the pallets stand right now. Nothing is counted as put away.") };
}
export async function guidedBookFn({ data }: { data: { sessionPalletId: string; lines: unknown[]; wrong: unknown[]; note: string; date: string } }) {
  const r = await bridge("/rcv/book", { method: "POST", body: { session: loc().get("session"), sp: data.sessionPalletId, lines: data.lines, wrong: data.wrong, note: data.note, date: data.date } });
  return r.ok ? { ok: true as const, session: JSON.stringify(r.session) } : { ok: false as const, message: String(r.message || "The pallet could not be saved.") };
}
export async function guidedFinalizeFn({ data }: { data: { deliveryId: string; expected: unknown[]; note: string } }) {
  const r = await bridge("/rcv/finalize", { method: "POST", body: { session: data.deliveryId, expected: data.expected, note: data.note } });
  return r.ok ? { ok: true as const, result: JSON.stringify(r.result) } : { ok: false as const, message: String(r.message || "Final discrepancies could not be recorded.") };
}
export async function guidedSignFn({ data }: { data: { deliveryId: string; key: string; method: "drawn" | "staff_assisted"; signature: string; note: string } }) {
  const r = await bridge("/rcv/sign", { method: "POST", body: { session: data.deliveryId, key: data.key, method: data.method, signature: data.signature, note: data.note } });
  return r.ok ? { ok: true as const } : { ok: false as const, message: String(r.message || "Not saved. Try again.") };
}
