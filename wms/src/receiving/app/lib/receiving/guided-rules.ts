/** Pure guided-receiving rules shared by the server guard, the status view and tests. */
export const RCV_ZONE = "RCV-OUT";
/** A guided pallet is "placed" only at a numbered pallet position or a staging spot. */
export const PLACED_RE = /^(P-(0[1-9]|[1-5][0-9]|6[0-6])|STG-0[12])$/;
export const isPlacedSpot = (code: string | null | undefined) => !!code && PLACED_RE.test(code);

export interface GuidedGateRow { inspectedAt: string | null; countedAt: string | null; labelAckAt: string | null }
export interface GuidedMoveRequest { action: "assign" | "move" | "release"; from: string | null; to: string | null; zoneStatus?: string | undefined }

/**
 * Why a movement of a pallet that belongs to a guided receiving session must be refused (null = allowed).
 * Before counting and labelling, the pallet may only be registered INBOUND in RECEIVING / OUTBOUND; afterwards it may
 * leave RCV-OUT only for a numbered or staging position. Once placed and labelled, ordinary movement rules apply.
 */
export function guidedMoveRefusal(row: GuidedGateRow, req: GuidedMoveRequest, current: string | null, currentZoneStatus: string | null): string | null {
  if (current === null) {
    if (req.action === "assign" && req.to === RCV_ZONE && req.zoneStatus === "inbound") return null;
    return "This pallet is in guided receiving. It can only be registered as INBOUND in RECEIVING / OUTBOUND.";
  }
  if (current === RCV_ZONE) {
    if (!row.inspectedAt || !row.countedAt || !row.labelAckAt)
      return "Finish inspection, counting and the label for this pallet in guided receiving before it leaves RECEIVING / OUTBOUND.";
    if (currentZoneStatus !== "inbound") return "Nexus does not show this pallet as INBOUND in RECEIVING / OUTBOUND.";
    if (req.action !== "move" || req.from !== RCV_ZONE || !isPlacedSpot(req.to))
      return "Move this pallet from RECEIVING / OUTBOUND to an open numbered position or staging spot.";
    return null;
  }
  if (!row.labelAckAt) return "This pallet's guided receiving is not finished. Continue it in guided receiving.";
  return null;
}
