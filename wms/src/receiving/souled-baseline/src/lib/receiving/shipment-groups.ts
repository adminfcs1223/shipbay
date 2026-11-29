export interface ShipmentGroupRow {
  id: string; status: string; expectedDates: (string | null | undefined)[]; active: boolean; arrived: boolean;
}
/** Three calendar days INCLUDING today; active/partial arrivals take precedence over the late list. */
export function shipmentGroup(row: ShipmentGroupRow, today: string): "relevant" | "late" | "other" {
  if (["Closed", "Cancelled", "Received"].includes(row.status) && !row.active) return "other";
  const end = new Date(`${today}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 2);
  const through = end.toISOString().slice(0, 10);
  const dates = row.expectedDates.filter((d): d is string => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d));
  if (row.active || row.arrived || row.status === "Partially Received" || dates.some((d) => d >= today && d <= through)) return "relevant";
  return dates.some((d) => d < today) ? "late" : "other";
}