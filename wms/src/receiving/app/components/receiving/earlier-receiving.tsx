/**
 * Owner decision D1 (ShipBay only — Souled has no receiving from before its guided flow): every booking with pallets or still
 * expected, classified from the evidence on record (pallets linked to the booking and their units on the books) as received,
 * not received, partially received or uncertain. Read-only: nothing here receives, links or marks anything. Uncertain bookings
 * cannot be started in guided receiving until an admin settles them; the guided count already subtracts earlier receiving.
 */
import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { supabase } from "@/integrations/supabase/client";

type Row = {
  bookingId: string; reference: string; client: string; status: string; classification: "received" | "not_received" | "partially_received" | "uncertain";
  unknownPallets: string[]; pallets: { code: string; status: string; guided: boolean; location: string | null; onBooks: number }[];
  lines: { lineId: string; sku: string; expected: number | null; earlierReceiving: number; guidedReceived: number; damaged: number }[];
};
const LABEL: Record<Row["classification"], string> = { received: "Received", not_received: "Not received", partially_received: "Partially received", uncertain: "Uncertain" };

export function EarlierReceiving() {
  const q = useQuery({ queryKey: ["rcv", "legacy-review"], queryFn: async () => { const r = await supabase.rpc("rcv_legacy_review"); if (r.error) throw new Error(r.error.message); return (r.data ?? []) as Row[]; } });
  const rows = q.data ?? [];
  return (
    <section aria-label="Earlier receiving" className="mt-6" data-testid="earlier-receiving">
      <h2 className="mb-3 text-lg font-semibold">Earlier receiving</h2>
      <div className="overflow-x-auto surface">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Booking</TableHead><TableHead>Status</TableHead><TableHead>Products</TableHead><TableHead>Pallets</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((b) => (
              <TableRow key={b.bookingId}>
                <TableCell className="font-medium">{b.reference}<span className="block text-xs text-muted-foreground">{b.client}</span></TableCell>
                <TableCell>
                  <Badge variant={b.classification === "uncertain" ? "destructive" : b.classification === "received" ? "default" : "outline"} className="text-[10px]">{LABEL[b.classification]}</Badge>
                  {b.unknownPallets.length ? <span className="mt-1 block text-xs text-destructive">Units unknown on {b.unknownPallets.join(", ")}</span> : null}
                </TableCell>
                <TableCell className="text-xs tabular-nums">
                  {b.lines.map((l) => (
                    <span key={l.lineId} className="block"><span className="font-mono">{l.sku}</span> · expected {l.expected ?? "—"} · earlier {l.earlierReceiving} · guided {l.guidedReceived}{l.damaged ? ` · damaged ${l.damaged}` : ""}</span>
                  ))}
                </TableCell>
                <TableCell className="text-xs">
                  {b.pallets.length ? b.pallets.map((p) => (
                    <span key={p.code} className="block"><span className="font-mono">{p.code}</span> · {p.status}{p.location ? ` · ${p.location}` : ""} · {p.onBooks} on the books{p.guided ? " · guided" : ""}</span>
                  )) : <span className="text-muted-foreground">No pallets</span>}
                </TableCell>
              </TableRow>
            ))}
            {rows.length === 0 ? (
              <TableRow><TableCell colSpan={4} className="py-10 text-center text-sm text-muted-foreground">{q.isPending ? "Loading…" : q.isError ? "Earlier receiving could not be loaded." : "No bookings to review."}</TableCell></TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>
    </section>
  );
}
