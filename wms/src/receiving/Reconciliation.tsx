// The WMS screen for Souled's Pallets & Reconciliation (owner only → ShipBay admin). Souled opens it from its Receiving page with
// the "Pallets & Reconciliation" button; the same button and sheet are shown here, already open. Below it: Souled's Discrepancies
// tab (from its Reconciliation page) on ShipBay's receiving discrepancies, and the earlier-receiving review (owner decision D1).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import "./receiving.css";
import { StoreContext, type Role, type StoreValue } from "./app/lib/store";
import { ManageCorrections } from "./app/components/receiving/manage-corrections";
import { DiscrepanciesTab } from "./app/components/receiving/discrepancies-tab";
import { EarlierReceiving } from "./app/components/receiving/earlier-receiving";
import { supabase } from "./app/integrations/supabase/client";

const client = new QueryClient();
const roleOf = (r: string | null | undefined): Role => (r === "shipbay_admin" ? "owner" : r === "shipbay_staff" || r === "wms_employee" ? "worker" : null);

export default function Reconciliation({ me, initialTab = "pallets" }: { me: { id: string; role: string | null }; initialTab?: "pallets" | "shipments" | "history" }) {
  const [products, setProducts] = useState<StoreValue["data"]["products"]>([]);
  const [pos, setPos] = useState<{ id: string; label: string }[]>([]);
  const reload = useCallback(async () => {
    const [s, b] = await Promise.all([supabase.from("skus").select("sku, barcode, name, image_url").limit(5000),
      supabase.from("inbound_shipments").select("id, reference, orgs(name)").order("created_at", { ascending: false }).limit(500)]);
    setProducts((s.data as StoreValue["data"]["products"]) || []);
    setPos(((b.data as { id: string; reference: string; orgs: { name: string } | null }[]) || []).map((x) => ({ id: x.id, label: `${x.reference}${x.orgs ? ` · ${x.orgs.name}` : ""}` })));
  }, []);
  useEffect(() => { void reload(); }, [reload]);
  const store = useMemo<StoreValue>(() => ({ role: roleOf(me.role), roleError: null, dataMode: false, user: { id: me.id }, data: { products, purchaseOrders: [] }, reload }), [me.id, me.role, products, reload]);
  if (store.role !== "owner") return <div className="sb-rcv p-6" role="alert">Only a ShipBay admin can open Pallets &amp; Reconciliation.</div>;
  return (
    <QueryClientProvider client={client}>
      <StoreContext.Provider value={store}>
        <div className="sb-rcv rounded-2xl bg-background p-4 text-foreground" data-testid="reconciliation">
          <ManageCorrections demo={false} pos={pos} initialTab={initialTab} defaultOpen />
          <DiscrepanciesTab canResolve />
          <EarlierReceiving />
        </div>
      </StoreContext.Provider>
    </QueryClientProvider>
  );
}
