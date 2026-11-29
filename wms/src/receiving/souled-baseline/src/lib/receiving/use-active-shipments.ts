import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { guidedSessionsQuery, type GuidedFloorResult } from "./guided-api";
import { guidedFloorFn } from "./guided.functions";
import { isPlacedSpot } from "./guided-rules";

/** Unsigned guided shipments always stay active. An unavailable floor keeps unfinished work discoverable; it never invents placement. */
export function useActiveShipments(demo: boolean) {
  const sessions = useQuery(guidedSessionsQuery(demo));
  const read = useServerFn(guidedFloorFn);
  const floor = useQuery({ queryKey: ["guided", "floor", demo, null], queryFn: () => read({ data: { poIds: null } }) as Promise<GuidedFloorResult>, enabled: !demo, refetchInterval: 30_000, retry: false });
  const active = new Set<string>();
  for (const s of sessions.data ?? []) {
    // Unsigned = still active, even when every pallet is placed: the signed completion is the end of guided receiving.
    if (!s.signed) { active.add(s.poId); continue; }
    if (demo ? s.counted < s.palletCount || s.placed < s.palletCount : !floor.data?.ok || floor.isError || floor.data.pallets.filter((p) => p.deliveryId === s.id && p.counted && p.labelled && isPlacedSpot(p.location)).length !== s.palletCount) active.add(s.poId);
  }
  return active;
}