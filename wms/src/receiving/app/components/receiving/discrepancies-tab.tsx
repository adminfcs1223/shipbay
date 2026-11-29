/**
 * Souled's DiscrepanciesTab (routes/_authenticated/discrepancies.tsx, export 34fd151): status and type filters, Export, a sortable
 * table and the record dialog. ShipBay adaptation (approved differences 2 and 3):
 *  - the records are the receiving discrepancies ShipBay keeps beside the stock ledger (rcv_discrepancies: damaged, missing, extra,
 *    held, wrong product), written by counting and corrections — never a second stock ledger;
 *  - Amazon reimbursement types, claim statuses and the dollar "Value at risk" are left out (ShipBay holds client-owned stock and
 *    files no Amazon claims); "Edit" becomes "Resolve", which records how it was resolved; records are evidence and are not deleted;
 *  - booking replaces PO; photo evidence and the pallet are shown with each record.
 */
import { useMemo, useState } from "react";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { SortHeader, useTableSort } from "@/components/sortable-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";

export interface Discrepancy {
  id: string; kind: "damaged" | "missing" | "extra" | "held" | "wrong_product"; qty: number; status: "open" | "resolved";
  description: string | null; note: string | null; resolution: string | null; resolvedAt: string | null; createdAt: string;
  booking: string; bookingId: string; client: string; pallet: string | null; palletId: string | null; sku: string | null; photos: number;
}
const TYPES: { value: Discrepancy["kind"]; label: string }[] = [
  { value: "damaged", label: "Damaged" }, { value: "missing", label: "Missing" }, { value: "extra", label: "Unexpected / excess" },
  { value: "held", label: "Held" }, { value: "wrong_product", label: "Wrong product" },
];
const typeLabel = (k: string) => TYPES.find((t) => t.value === k)?.label ?? k;
const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—");
const num = (n: number) => n.toLocaleString();

function downloadCSV(name: string, rows: Record<string, string | number>[]) {
  const cols = rows.length ? Object.keys(rows[0]!) : [];
  const esc = (v: string | number) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s; };
  const blob = new Blob([[cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c]!)).join(","))].join("\n")], { type: "text/csv" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function DiscrepanciesTab({ canResolve }: { canResolve: boolean }) {
  const [status, setStatus] = useState("open");
  const [type, setType] = useState("all");
  const [editing, setEditing] = useState<Discrepancy | null>(null);
  const [resolution, setResolution] = useState("");
  const [notice, setNotice] = useState<string>();
  const qc = useQueryClient();
  const list = useQuery({
    queryKey: ["rcv", "discrepancies", status === "open"],
    queryFn: async () => { const r = await supabase.rpc("rcv_discrepancies_list", { p_open_only: status === "open" }); if (r.error) throw new Error(r.error.message); return (r.data ?? []) as Discrepancy[]; },
  });
  const resolve = useMutation({
    mutationFn: async (d: Discrepancy) => { const r = await supabase.rpc("rcv_resolve_discrepancy", { p_id: d.id, p_resolution: resolution }); if (r.error) throw new Error(r.error.message); },
    onSuccess: () => { setEditing(null); setResolution(""); setNotice("Discrepancy resolved"); void qc.invalidateQueries({ queryKey: ["rcv", "discrepancies"] }); },
  });
  const baseRows = useMemo(
    () => (list.data ?? [])
      .filter((d) => (status === "all" || status === "open" ? true : d.status === status))
      .filter((d) => (type === "all" ? true : d.kind === type))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [list.data, status, type],
  );
  const { sorted: rows, sort, toggle } = useTableSort(baseRows, {
    type: (d) => typeLabel(d.kind), status: (d) => d.status, qty: (d) => d.qty, opened: (d) => d.createdAt,
  });
  return (
    <section aria-label="Discrepancies" className="mt-6" data-testid="discrepancies">
      <h2 className="mb-3 text-lg font-semibold">Discrepancies</h2>
      <div className="flex flex-wrap gap-2">
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger className="w-[180px]" aria-label="Status"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="open">Open</SelectItem>
            <SelectItem value="all">All statuses</SelectItem>
            <SelectItem value="resolved">Resolved</SelectItem>
          </SelectContent>
        </Select>
        <Select value={type} onValueChange={setType}>
          <SelectTrigger className="w-[200px]" aria-label="Type"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All types</SelectItem>
            {TYPES.map((t) => <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>)}
          </SelectContent>
        </Select>
        <Button size="sm" variant="secondary" onClick={() => {
          downloadCSV("discrepancies.csv", rows.map((d) => ({ Type: typeLabel(d.kind), Status: d.status === "open" ? "Open" : "Resolved", Booking: d.booking, Client: d.client,
            Pallet: d.pallet ?? "", SKU: d.sku ?? "", Qty: d.qty, Photos: d.photos, Opened: d.createdAt.slice(0, 10), Resolved: d.resolvedAt?.slice(0, 10) ?? "", Notes: d.description ?? d.note ?? "", Resolution: d.resolution ?? "" })));
          setNotice("Exported discrepancies");
        }}>
          <Download className="mr-1.5 h-3.5 w-3.5" /> Export
        </Button>
        {notice ? <p role="status" className="self-center text-sm text-muted-foreground">{notice}</p> : null}
      </div>
      <div className="mt-4 overflow-x-auto surface">
        <Table>
          <TableHeader>
            <TableRow>
              <SortHeader label="Type" sortKey="type" sort={sort} onToggle={toggle} />
              <SortHeader label="Status" sortKey="status" sort={sort} onToggle={toggle} />
              <TableHead>Booking</TableHead>
              <TableHead>Product</TableHead>
              <TableHead>Pallet</TableHead>
              <SortHeader label="Qty" sortKey="qty" sort={sort} onToggle={toggle} numeric />
              <SortHeader label="Opened" sortKey="opened" sort={sort} onToggle={toggle} />
              <TableHead>Notes</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((d) => (
              <TableRow key={d.id}>
                <TableCell className="font-medium">{typeLabel(d.kind)}</TableCell>
                <TableCell>
                  <Badge variant={d.status === "resolved" ? "default" : "destructive"} className="text-[10px]">{d.status === "resolved" ? "Resolved" : "Open"}</Badge>
                </TableCell>
                <TableCell className="text-muted-foreground">{d.booking}<span className="block text-xs">{d.client}</span></TableCell>
                <TableCell className="font-mono text-xs">{d.sku ?? "—"}</TableCell>
                <TableCell className="font-mono text-xs">{d.pallet ?? "—"}{d.photos ? <span className="block font-sans text-muted-foreground">{d.photos} photo{d.photos === 1 ? "" : "s"}</span> : null}</TableCell>
                <TableCell className="text-right tabular-nums">{num(d.qty)}</TableCell>
                <TableCell className="text-muted-foreground">{fmtDate(d.createdAt)}</TableCell>
                <TableCell className="max-w-[280px] truncate text-xs text-muted-foreground">{d.status === "resolved" ? d.resolution : (d.description ?? d.note)}</TableCell>
                <TableCell className="text-right">
                  {canResolve && d.status === "open" ? <Button size="sm" variant="ghost" onClick={() => { setResolution(""); resolve.reset(); setEditing(d); }}>Resolve</Button> : null}
                </TableCell>
              </TableRow>
            ))}
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={9} className="py-10 text-center text-sm text-muted-foreground">
                  {list.isPending ? "Loading…" : list.isError ? "Discrepancies could not be loaded." : "Nothing here — no discrepancies match these filters."}
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        </Table>
      </div>
      <Dialog open={!!editing} onOpenChange={(v) => !v && !resolve.isPending && setEditing(null)}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Resolve record</DialogTitle></DialogHeader>
          {editing ? (
            <div className="space-y-3">
              <p className="text-sm">{typeLabel(editing.kind)} · {num(editing.qty)} · {editing.sku ?? "—"} · {editing.booking}{editing.pallet ? ` · ${editing.pallet}` : ""}</p>
              {editing.description ?? editing.note ? <p className="text-sm text-muted-foreground">{editing.description ?? editing.note}</p> : null}
              <div>
                <Label className="text-xs" htmlFor="dx-resolution">How it was resolved</Label>
                <Textarea id="dx-resolution" className="mt-1" rows={3} value={resolution} onChange={(e) => setResolution(e.target.value)} />
              </div>
              {resolve.isError ? <p role="alert" className="text-sm text-destructive">{(resolve.error as Error).message}</p> : null}
              <div className="flex justify-end gap-2">
                <Button variant="ghost" disabled={resolve.isPending} onClick={() => setEditing(null)}>Cancel</Button>
                <Button disabled={resolve.isPending || resolution.trim().length < 3} onClick={() => resolve.mutate(editing)}>{resolve.isPending ? "Saving…" : "Save"}</Button>
              </div>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </section>
  );
}
