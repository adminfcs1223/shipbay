import type { LabelData } from "@/components/warehouse/pallet-label";
import type { GuidedPallet, GuidedSession } from "./guided-api";

/** Label content for one guided pallet — the same fields the on-screen label shows. */
export function guidedPalletLabel(s: GuidedSession, p: GuidedPallet): LabelData {
  return { code: p.code, location: null, poRefs: [s.poNumber ?? s.poId], position: { index: p.position, of: s.pallets.length }, items: p.items, createdAt: p.createdAt };
}

/** Safe download name from the permanent pallet code only (e.g. PAL-0015.pdf). */
export const labelFilename = (codes: string[]) => {
  const clean = codes.map((c) => c.replace(/[^A-Za-z0-9-]/g, "")).filter(Boolean);
  return (clean.length === 1 ? clean[0] : clean.length ? `${clean[0]}-and-${clean.length - 1}-more` : "pallet-labels") + ".pdf";
};

/** Exact requested pallets of this session, only when every one exists and is already counted (saved). */
export function guidedLabelData(s: GuidedSession, spIds: string[]): { labels: LabelData[]; filename: string } | null {
  if (!s || !Array.isArray(s.pallets)) return null;
  const picked = spIds.map((id) => s.pallets.find((p) => p.id === id));
  if (!picked.length || picked.some((p) => !p || !p.countedAt)) return null;
  const ps = picked as GuidedPallet[];
  return { labels: ps.map((p) => guidedPalletLabel(s, p)), filename: labelFilename(ps.map((p) => p.code)) };
}

/** Browser: fetch the server-built label PDF for exact saved pallets as a named File (no navigation). */
export async function fetchGuidedLabelFile(delivery: string, spIds: string[], filename: string): Promise<File> {
  const { supabase } = await import("@/integrations/supabase/client");
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Sign in again to save the label.");
  const res = await fetch(`/api/guided-label?d=${encodeURIComponent(delivery)}&sp=${spIds.map(encodeURIComponent).join(",")}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (res.status === 409) throw new Error(await res.text());
  if (!res.ok || !(res.headers.get("content-type") ?? "").startsWith("application/pdf")) throw new Error("The label file couldn't be prepared. Try again.");
  return new File([await res.blob()], filename, { type: "application/pdf" });
}
