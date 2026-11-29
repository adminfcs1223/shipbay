import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/** Finish a two-click deletion: journaled Nexus release (original request id on retry), then confirm removal. Owner only. */
export const finishPalletDelete = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ palletId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Cache-Control", "no-store");
    const { finishPalletRelease } = await import("./pallet-delete.server");
    return finishPalletRelease(context.supabase, context.userId, data.palletId);
  });

const ownerOnly = async (sb: unknown, _userId: string) => {
  const { requireOwnerRole } = await import("./pallet-delete.server");
  await requireOwnerRole(sb);
};

/** Click 1: summary using the CURRENT Nexus location read here on the server (fails closed when unavailable). */
export const previewPalletDeleteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ palletId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Cache-Control", "no-store");
    await ownerOnly(context.supabase, context.userId);
    const { previewPalletDelete } = await import("./pallet-delete.server");
    return previewPalletDelete(context.supabase, context.userId, data.palletId);
  });

/** Click 2: one orchestrated call — reversal then journaled release, bounded automatic retries with the original request. */
export const confirmPalletDeleteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ palletId: z.string().uuid(), version: z.string().max(200), key: z.string().regex(/^del-[0-9a-f-]{36}$/), alreadyPending: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Cache-Control", "no-store");
    await ownerOnly(context.supabase, context.userId);
    const { confirmPalletDelete } = await import("./pallet-delete.server");
    return confirmPalletDelete(context.supabase, context.userId, data);
  });

/** Workspace open: resume releases of deletions the owner already confirmed (same request ids). */
export const resumePalletDeletesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await ownerOnly(context.supabase, context.userId);
    const { resumePendingDeletes } = await import("./pallet-delete.server");
    return resumePendingDeletes(context.supabase, context.userId);
  });

/** Delete Shipment, click 1: summary computed by the real operation (rolled back) with current Nexus locations. Owner only. */
export const previewShipmentDeleteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ deliveryId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Cache-Control", "no-store");
    await ownerOnly(context.supabase, context.userId);
    const { previewShipmentDelete } = await import("./pallet-delete.server");
    return previewShipmentDelete(context.supabase, context.userId, data.deliveryId);
  });

/** Delete Shipment, click 2: one coordinated operation, then the journaled releases (same request ids on retry). */
export const confirmShipmentDeleteFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ deliveryId: z.string().uuid(), version: z.string().max(300), key: z.string().regex(/^del-[0-9a-f-]{36}$/) }).parse(d))
  .handler(async ({ data, context }) => {
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Cache-Control", "no-store");
    await ownerOnly(context.supabase, context.userId);
    const { confirmShipmentDelete } = await import("./pallet-delete.server");
    return confirmShipmentDelete(context.supabase, context.userId, data);
  });
