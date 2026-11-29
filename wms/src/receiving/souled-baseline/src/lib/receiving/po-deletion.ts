import { supabase } from "@/integrations/supabase/client";

export type POBlocker = { kind: string; id: string; message: string };
export type PODeletePreview = {
  poId: string; poNumber: string; version: string;
  state: "eligible" | "blocked" | "already_resolved" | "not_found";
  blockers: POBlocker[];
};
export type PODeleteResult = {
  state: "archived" | "already_resolved" | "blocked" | "changed" | "not_found";
  message: string; blockers?: POBlocker[];
};

const client = supabase as unknown as {
  rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string; code?: string } | null }>;
};
export async function poAction<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const r = await client.rpc(fn, args);
  if (r.error) throw new Error(r.error.code === "42501" ? "Only the account owner can manage PO deletion and recovery." : r.error.message);
  return r.data as T;
}
export const previewPODeletion = (id: string, demo: boolean) =>
  poAction<PODeletePreview>("rcv_po_delete_preview", { p_po: id, p_is_demo: demo });
export const applyPODeletion = (id: string, demo: boolean, version: string, key: string) =>
  poAction<PODeleteResult>("rcv_delete_po", { p_po: id, p_is_demo: demo, p_version: version, p_key: key });

/** A zero-row/nonexistent or rejected operation is never reported as a new deletion. */
export function deletionSucceeded(r: PODeleteResult): boolean {
  return r.state === "archived" || r.state === "already_resolved";
}

export type RetainedDelivery = {
  id: string; po_id: string; reversed_at: string | null; booking_id?: string | null;
  session_pallet_id: string | null; created_at: string; recoveryVersion: string;
  signed?: boolean; paused_at?: string | null;
  guided?: boolean;
  signature?: { signed_at: string; signer_email: string | null; method: string; signature_path: string | null; assisted_note: string | null; final_state: unknown } | null;
};
export type ResolutionGroup = {
  poId: string; label: string; archived: boolean; resolved: boolean;
  blockers: POBlocker[]; deliveries: RetainedDelivery[];
};
export const resolutionGroups = async (demo: boolean): Promise<ResolutionGroup[]> => {
  const rows: ResolutionGroup[] = [];
  for (let offset = 0; ; offset += 50) {
    const page = await poAction<ResolutionGroup[]>("rcv_needs_resolution_page", { p_is_demo: demo, p_offset: offset, p_limit: 50 });
    rows.push(...page);
    if (page.length < 50) return rows;
  }
};
export const closeRetainedDelivery = (d: RetainedDelivery, demo: boolean, key: string) =>
  poAction<{ state: "resolved" | "already_resolved" | "changed"; message: string }>("rcv_close_delivery", {
    p_delivery: d.id, p_is_demo: demo, p_version: d.recoveryVersion, p_key: key,
  });