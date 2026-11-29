import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

async function liveOwnerFor(context: { supabase: unknown; userId: string }) {
  const { nexusAccess } = await import("@/lib/nexus/access.server");
  const { SOULED_PRODUCTION_OWNER } = await import("@/lib/nexus/production-map.server");
  const access = await nexusAccess(context.supabase as Parameters<typeof nexusAccess>[0], context.userId);
  return access.ok && access.tenantId === SOULED_PRODUCTION_OWNER ? access.tenantId : null;
}

/** Fresh Nexus positions of the caller warehouse's live guided pallets (optionally for some POs). */
export const guidedFloorFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    const o = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
    const ids = o["poIds"];
    if (ids === null || ids === undefined) return { poIds: null };
    if (!Array.isArray(ids) || ids.length > 200 || !ids.every((x) => typeof x === "string" && x.length <= 200)) throw new Error("Invalid PO list");
    return { poIds: ids as string[] };
  })
  .handler(async ({ data, context }) => {
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Cache-Control", "no-store");
    const owner = await liveOwnerFor(context);
    if (!owner) return { ok: false as const, message: "Warehouse access denied." };
    const { guidedFloor } = await import("./guided.server");
    return guidedFloor(owner, data.poIds);
  });

/** Save one pallet's count through the trusted, Nexus-verified booking path. */
export const guidedBookFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    const o = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
    if (typeof o["sessionPalletId"] !== "string" || !uuid.test(o["sessionPalletId"])) throw new Error("Choose a pallet");
    if (!Array.isArray(o["lines"]) || !Array.isArray(o["wrong"]) || o["lines"].length > 200 || o["wrong"].length > 50) throw new Error("Malformed count");
    if (typeof o["note"] !== "string" || o["note"].length > 2000) throw new Error("Note is too long");
    if (typeof o["date"] !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(o["date"])) throw new Error("Enter a valid date");
    return { sessionPalletId: o["sessionPalletId"], lines: o["lines"] as unknown[], wrong: o["wrong"] as unknown[], note: o["note"], date: o["date"] };
  })
  .handler(async ({ data, context }) => {
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Cache-Control", "no-store");
    const owner = await liveOwnerFor(context);
    const { guidedBook } = await import("./guided.server");
    return guidedBook(context.userId, owner, data);
  });

export const guidedFinalizeFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: { deliveryId: string; expected: unknown[]; note: string }) => {
    if (!uuid.test(v.deliveryId) || !Array.isArray(v.expected) || v.expected.length > 200 || typeof v.note !== "string" || !v.note.trim() || v.note.length > 2000) throw new Error("Check the PO and explain the final shortages.");
    return v;
  })
  .handler(async ({ data, context }) => {
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Cache-Control", "no-store");
    const owner = await liveOwnerFor(context);
    const { guidedFinalize } = await import("./guided.server");
    return guidedFinalize(context.userId, owner, data);
  });

export const guidedSignFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((v: unknown) => {
    const o = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
    const { deliveryId, key, method, signature, note } = o;
    if (typeof deliveryId !== "string" || !uuid.test(deliveryId) || typeof key !== "string" || key.length < 8 || key.length > 120) throw new Error("Malformed request");
    if (method !== "drawn" && method !== "staff_assisted") throw new Error("Malformed request");
    if (typeof signature !== "string" || signature.length > 200000 || typeof note !== "string" || note.length > 500) throw new Error("Malformed request");
    return { deliveryId, key, method, signature, note } as { deliveryId: string; key: string; method: "drawn" | "staff_assisted"; signature: string; note: string };
  })
  .handler(async ({ data, context }) => {
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Cache-Control", "no-store");
    const owner = await liveOwnerFor(context);
    const { guidedSign } = await import("./guided.server");
    return guidedSign(context.userId, owner, data);
  });
