// ShipBay adapter for Souled's LivePallets (the guided Place step): ShipBay's own Warehouse Map, opened on this pallet in
// Move mode. Placement goes through the map's existing path (bridge /move → Nexus → ShipBay records it); the guided flow is
// told only after Nexus confirmed it. Approved integration difference: ShipBay's map replaces Souled's.
// @ts-expect-error plain JS module
import WarehouseMap from "../../../../WarehouseMap.jsx";
export function LivePallets({ initialPallet, guided }: { initialPallet: string; guided?: { onApplied: (to: string | null) => void }; [k: string]: unknown }) {
  return <div className="sb-wms-map"><WarehouseMap initialPallet={initialPallet} initialMode="move" onApplied={(to: string | null) => guided?.onApplied(to)} go={() => {}} /></div>;
}
