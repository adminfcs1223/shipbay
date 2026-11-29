// Souled lib/domain/prep.ts StaffPoRow, filled from ShipBay bookings (see lib/warehouse/workflow-api.ts). ASIN and sales
// channel are Amazon fields: always empty here.
export interface StaffPoRow {
  poId: string; poNumber: string; status: string; expectedDate: string | null; supplierLabel: string;
  parcels: { id: string; carrier: string; tracking: string; expectedDate: string | null; status: string }[];
  lines: { lineId: string; itemRef: string; asin: string; name: string; imageUrl: string | null; sellChannel: "FBA" | "FBM" | null;
    casePack: number; supplierItemNo: string; qtyOrdered: number; qtyReceived: number; qtyDamaged: number; listed: boolean }[];
  client?: string; orgId?: string;
}
