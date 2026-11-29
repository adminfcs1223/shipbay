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

/** Browser: the label PDF for exact saved pallets as a named File (no navigation). ShipBay adapter: Souled builds this file on its
 *  server (/api/guided-label); the WMS has no page server, so the same generator runs here on a fresh read of the session from
 *  ShipBay's database, with the same rule — every requested pallet must exist and already be counted. */
export async function fetchGuidedLabelFile(delivery: string, spIds: string[], filename: string): Promise<File> {
  const { supabase } = await import("@/integrations/supabase/client");
  const { palletLabelsPdf } = await import("@/lib/warehouse/pallet-label-pdf");
  const { data, error } = await supabase.rpc("rcv_session", { p_session: delivery });
  if (error) throw new Error("The label file couldn't be prepared. Try again.");
  const picked = guidedLabelData(data as GuidedSession, spIds);
  if (!picked) throw new Error("Only saved pallets of this shipment can be labelled.");
  const bytes = await palletLabelsPdf(picked.labels);
  return new File([bytes as BlobPart], filename, { type: "application/pdf" });
}
