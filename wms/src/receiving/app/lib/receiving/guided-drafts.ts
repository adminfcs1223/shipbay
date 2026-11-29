/** Browser-kept retry state for guided receiving. Nothing here is authoritative; the server decides. */
export type ArrivalAttempt = { key: string; poId: string; parcelId: string | null; palletCount: number; note: string };

const store = (): Storage | null => {
  try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; }
};
const read = <T,>(k: string): T | null => {
  try { const v = store()?.getItem(k); return v ? (JSON.parse(v) as T) : null; } catch { return null; }
};
const write = (k: string, v: unknown) => { try { store()?.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } };
const drop = (k: string) => { try { store()?.removeItem(k); } catch { /* ignore */ } };

export const arrivalKey = (userId: string, demo: boolean, poId: string) => `shipbay:guided-arrival:${userId}:${demo ? "demo" : "live"}:${poId}`;
export const loadArrival = (k: string) => read<ArrivalAttempt>(k);
export const saveArrival = (k: string, a: ArrivalAttempt) => write(k, a);
export const clearArrival = (k: string) => drop(k);

export const countKey = (sessionId: string, palletSessionId: string) => `shipbay:guided-count:${sessionId}:${palletSessionId}`;
export const loadCount = <T,>(k: string) => read<T>(k);
export const saveCount = (k: string, v: unknown) => write(k, v);
export const clearCount = (k: string) => drop(k);
