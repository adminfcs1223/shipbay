// ShipBay adapter for Souled's useStore: only what the receiving screens read. A ShipBay admin plays Souled's warehouse owner
// (final shortages, history links); staff and floor employees play Souled's warehouse workers. ShipBay has no Demo mode.
import { createContext, useContext } from "react";
export type Role = "owner" | "worker" | "pending" | null;
export interface StoreValue { role: Role; roleError: string | null; dataMode: boolean; user: { id: string } | null }
export const StoreContext = createContext<StoreValue>({ role: null, roleError: null, dataMode: false, user: null });
export const useStore = () => useContext(StoreContext);
