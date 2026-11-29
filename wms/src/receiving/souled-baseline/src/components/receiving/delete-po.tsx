import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ManageCorrections } from "./manage-corrections";
import { previewPODeletion, type PODeleteResult } from "@/lib/receiving/po-deletion";
import { useStore } from "@/lib/store";

/** Two clicks, using the same checked stored version on preview and confirm. Never removes lots. */
export function DeletePO({ id, label }: { id: string; label: string }) {
  const [open, setOpen] = useState(false);
  const { dataMode } = useStore();
  return <>
    <Button size="icon" variant="ghost" title={`Delete PO ${label}`} aria-label={`Delete PO ${label}`}
      disabled={dataMode === null} onClick={() => setOpen(true)}><Trash2 className="size-4" /></Button>
    {open && dataMode !== null ? <DeleteSummary id={id} label={label} demo={dataMode} onClose={() => setOpen(false)} /> : null}
  </>;
}

function DeleteSummary({ id, label, demo, onClose }: { id: string; label: string; demo: boolean; onClose: () => void }) {
  const { data, deletePO } = useStore();
  const key = useRef(`po-del-${crypto.randomUUID()}`);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PODeleteResult | null>(null);
  const [error, setError] = useState("");
  const p = useQuery({ queryKey: ["receiving-corrections", "delete-po", id, demo], queryFn: () => previewPODeletion(id, demo), staleTime: 0, gcTime: 0, retry: false });
  const blockers = result?.blockers ?? p.data?.blockers ?? [];
  const done = result?.state === "archived" || result?.state === "already_resolved";
  const pos = data.purchaseOrders.map((po) => ({ id: po.id, label: po.poNumber }));
  return <Dialog open onOpenChange={(v) => !v && !busy && onClose()}>
    <DialogContent data-testid="delete-po-dialog">
      <DialogHeader><DialogTitle>Delete PO {label}?</DialogTitle>
        <DialogDescription>Removes this purchase order after eligible dependent receiving records are resolved. Open receiving shipments can be deleted below in one step; stock, history and occupied floor locations are never removed silently.</DialogDescription>
      </DialogHeader>
      {p.isLoading ? <p role="status">Checking this PO…</p> : null}
      {p.isError ? <p role="alert" className="text-sm text-destructive">{p.error.message}</p> : null}
      {!done && blockers.length ? <>
        <p role="alert" className="text-sm text-destructive">{blockers[0]?.message}</p>
        <details className="text-sm"><summary>All dependencies ({blockers.length})</summary><ul>{blockers.map((b, i) => <li key={`${b.kind}-${b.id}-${i}`}>{b.message}</li>)}</ul></details>
        <ManageCorrections demo={demo} pos={pos} initialTab="shipments" resolutionRef={id} />
      </> : null}
      {result ? <p role={done ? "status" : "alert"} className="text-sm">{result.message}</p> : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {p.data?.state === "not_found" && !result ? <p role="alert">This PO no longer exists in this account and mode. No deletion occurred.</p> : null}
      {p.data?.state === "already_resolved" && !result ? <p role="status">This PO was already archived.</p> : null}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={onClose}>{done ? "Done" : "Cancel"}</Button>
        {!done && p.data?.state === "eligible" && !blockers.length ? <Button variant="destructive" disabled={busy} onClick={async () => {
          if (busy || !p.data) return;
          setBusy(true); setError("");
          try {
            const r = await deletePO(id, { version: p.data.version, key: key.current }); setResult(r);
            if (r.state === "changed" || r.state === "blocked") { key.current = `po-del-${crypto.randomUUID()}`; await p.refetch(); }
          } catch (e) { setError(e instanceof Error ? e.message : "Connection interrupted. Retry is safe with this same request."); }
          finally { setBusy(false); }
        }}>{busy ? "Deleting…" : "Confirm Delete"}</Button> : null}
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}