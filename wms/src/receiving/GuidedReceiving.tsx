// The WMS screen for the transferred Souled guided receiving. Souled's receive route runs unchanged inside: the providers it
// expects (react-query, the store) are given here, its styles are scoped to .sb-rcv, and its router calls use the WMS hash.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useMemo } from "react";
import "./receiving.css";
import { StoreContext, type Role } from "./app/lib/store";
import { Route } from "./app/routes/_authenticated/receive";

const client = new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: true } } });
const roleOf = (r: string | null | undefined): Role => (r === "shipbay_admin" ? "owner" : r === "shipbay_staff" || r === "wms_employee" ? "worker" : null);

export default function GuidedReceiving({ me }: { me: { id: string; role: string | null } }) {
  const store = useMemo(() => ({ role: roleOf(me.role), roleError: null, dataMode: false, user: { id: me.id }, data: { products: [], purchaseOrders: [] }, reload: async () => {} }), [me.id, me.role]);
  const Page = (Route as unknown as { options: { component: () => JSX.Element } }).options.component;
  return (
    <QueryClientProvider client={client}>
      <StoreContext.Provider value={store}>
        <div className="sb-rcv flex min-h-[calc(100dvh-2rem)] flex-col rounded-2xl bg-background text-foreground" data-testid="guided-receiving"><Page /></div>
      </StoreContext.Provider>
    </QueryClientProvider>
  );
}
