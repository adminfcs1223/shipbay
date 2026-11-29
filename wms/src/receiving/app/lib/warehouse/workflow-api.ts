// ShipBay adapter for Souled's staffPosQuery: the open, approved ShipBay bookings with their lines (rcv_open_bookings).
import { queryOptions } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { StaffPoRow } from "@/lib/domain/prep";

type Row = { poId: string; poNumber: string; client: string; orgId: string; supplier: string; status: string; expectedAt: string | null; carrier: string | null; tracking: string | null;
  lines: { lineId: string; sku: string; name: string; itemRef: string; imageUrl: string | null; qtyOrdered: number; qtyReceived: number; qtyDamaged: number }[] };
const STATUS: Record<string, string> = { expected: "Ordered", in_transit: "Ordered" };
export const staffPosQuery = (demo: boolean) => queryOptions({
  queryKey: ["wf", "pos", demo] as const,
  queryFn: async (): Promise<StaffPoRow[]> => {
    const { data, error } = await supabase.rpc("rcv_open_bookings");
    if (error) throw new Error(String(error.message || "Bookings could not be loaded").replace(/^.*?ERROR:\s*/, ""));
    return ((data as Row[]) || []).map((b) => ({
      poId: b.poId, poNumber: b.poNumber, status: STATUS[b.status] ?? b.status, expectedDate: b.expectedAt, supplierLabel: `${b.client}${b.supplier && b.supplier !== b.client ? ` · ${b.supplier}` : ""}`,
      parcels: [], client: b.client, orgId: b.orgId,
      lines: b.lines.map((l) => ({ lineId: l.lineId, itemRef: l.itemRef, asin: "", name: l.name, imageUrl: l.imageUrl, sellChannel: null, casePack: 0,
        supplierItemNo: l.sku, qtyOrdered: l.qtyOrdered ?? 0, qtyReceived: l.qtyReceived ?? 0, qtyDamaged: l.qtyDamaged ?? 0, listed: true })),
    }));
  },
});
