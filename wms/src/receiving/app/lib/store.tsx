// ShipBay adapter for Souled's useStore: only what the receiving screens read. A ShipBay admin plays Souled's warehouse owner
// (final shortages, history links); staff and floor employees play Souled's warehouse workers. ShipBay has no Demo mode.
import { createContext, useContext } from "react";
export type Role = "owner" | "worker" | "pending" | null;
export interface StoreValue {
  role: Role; roleError: string | null; dataMode: boolean; user: { id: string } | null;
  // Pallets & Reconciliation: the client products (for photos and names) and a refresh of them
  data: { products: { sku: string; barcode: string | null; name: string; image_url: string | null }[]; purchaseOrders: unknown[] };
  reload: () => Promise<void>;
}
export const StoreContext = createContext<StoreValue>({ role: null, roleError: null, dataMode: false, user: null, data: { products: [], purchaseOrders: [] }, reload: async () => {} });
export const useStore = () => useContext(StoreContext);
