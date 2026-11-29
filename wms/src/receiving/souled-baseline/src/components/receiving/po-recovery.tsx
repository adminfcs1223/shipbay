import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { closeRetainedDelivery, resolutionGroups, type RetainedDelivery } from "@/lib/receiving/po-deletion";
import { pauseSession } from "@/lib/receiving/guided-api";
import { useStore } from "@/lib/store";
import { DeleteShipmentDialog } from "./shipment-delete";

type SelectScope = (s: { scope: "po" | "delivery"; target: string; title: string }) => void;
export const recoveryOptions = (demo: boolean) => ({ queryKey: ["receiving-corrections", "needs-resolution", demo], queryFn: () => resolutionGroups(demo), staleTime: 0 });

export function NeedsResolution({ demo, onScope }: { demo: boolean; onScope: SelectScope }) {
  const q = useQuery(recoveryOptions(demo));
  return <section className="mb-4 space-y-2" aria-label="Needs Resolution">
    <h3 className="font-semibold">Needs Resolution</h3>
    {q.isLoading ? <p role="status">Checking retained shipments…</p> : null}
    {q.isError ? <p role="alert">{q.error.message}</p> : null}
    {q.data?.map((g) => <div key={g.poId} className="border-b py-3">
      <div className="flex flex-wrap items-center gap-2"><strong>{g.label}</strong><Badge variant="outline">{g.archived ? "Archived PO" : "PO missing"}</Badge><Badge variant="secondary">{g.resolved ? "Already resolved" : "Needs resolution"}</Badge></div>
      <p className="text-xs text-muted-foreground">Historical reference: {g.poId}</p>
      {g.blockers[0] ? <p className="my-1 text-sm">{g.blockers[0].message}</p> : null}
      <Button size="sm" variant="outline" onClick={() => onScope({ scope: "po", target: g.poId, title: g.label })}>Review retained receipts</Button>
      <RetainedShipments demo={demo} deliveries={g.deliveries} onScope={onScope} />
    </div>)}
    {q.data?.length === 0 ? <p className="text-sm text-muted-foreground">No missing or archived PO dependencies.</p> : null}
  </section>;
}

export function RetainedShipments({ demo, deliveries, onScope }: { demo: boolean; deliveries: RetainedDelivery[]; onScope: SelectScope }) {
  const [closing, setClosing] = useState<RetainedDelivery | null>(null);
  const [deleting, setDeleting] = useState<RetainedDelivery | null>(null);
  const key = useRef("");
  const { reload } = useStore();
  const qc = useQueryClient();
  const m = useMutation({ mutationFn: (d: RetainedDelivery) => closeRetainedDelivery(d, demo, key.current), onSettled: () => { void reload(); void qc.invalidateQueries(); } });
  const pause = useMutation({ mutationFn: (d: RetainedDelivery) => pauseSession(d.id, "Paused for owner recovery"), onSettled: () => void qc.invalidateQueries() });
  return <>
    {deliveries.map((d) => <div key={d.id} className="mt-2 flex flex-wrap items-center gap-2 text-sm">
      <span>Shipment {d.id.slice(0, 8)}{d.booking_id ? ` · ${d.booking_id}` : ""}</span>
      {d.signed ? <Badge variant="outline">Signed · original kept</Badge> : null}
      {d.signature ? <details className="w-full"><summary className="cursor-pointer">Original signed record</summary><p>{d.signature.signed_at} · {d.signature.signer_email ?? "Recorded signer"} · {d.signature.method}</p>
        {d.signature.signature_path && /^[ML0-9 .,-]+$/.test(d.signature.signature_path) ? <svg viewBox="0 0 600 200" role="img" aria-label="Original receiving signature" className="h-32 w-full border bg-background"><path d={d.signature.signature_path} fill="none" className="stroke-foreground" strokeWidth="4" /></svg> : null}
        {d.signature.assisted_note ? <p>{d.signature.assisted_note}</p> : null}
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(d.signature.final_state, null, 2)}</pre></details> : null}
      <Button size="sm" variant="ghost" onClick={() => onScope({ scope: "delivery", target: d.id, title: `Shipment ${d.id.slice(0, 8)}` })}>Review shipment</Button>
      {d.reversed_at ? <Badge variant="outline">Resolved · history retained</Badge> : <>
        <Button size="sm" variant="outline" onClick={() => { key.current = `close-${crypto.randomUUID()}`; m.reset(); setClosing(d); }}>Resolve empty shipment</Button>
        {d.guided && !d.signed && !d.paused_at && d.session_pallet_id === null ? <Button size="sm" variant="ghost" disabled={pause.isPending} onClick={() => pause.mutate(d)}>Pause shipment</Button> : null}
        {d.guided && d.session_pallet_id === null ? <Button size="sm" variant="outline" className="text-destructive" onClick={() => setDeleting(d)}>Delete Shipment</Button> : null}
      </>}
    </div>)}
    {pause.error ? <p role="alert" className="text-sm text-destructive">{pause.error.message}</p> : null}
    {deleting ? <DeleteShipmentDialog demo={demo} deliveryId={deleting.id} title={`Shipment ${deleting.id.slice(0, 8)}`} onClose={() => setDeleting(null)} /> : null}
    {closing ? <Dialog open onOpenChange={(o) => !o && !m.isPending && setClosing(null)}><DialogContent>
      <DialogHeader><DialogTitle>Resolve shipment {closing.id.slice(0, 8)}?</DialogTitle><DialogDescription>Only after its receipts and pallets are resolved. No stock, evidence or floor location is removed.</DialogDescription></DialogHeader>
      {m.error ? <p role="alert" className="text-sm text-destructive">{m.error.message}</p> : null}
      {m.data ? <p role={m.data.state === "changed" ? "alert" : "status"}>{m.data.message}</p> : null}
      <DialogFooter><Button variant="outline" disabled={m.isPending} onClick={() => setClosing(null)}>{m.data ? "Done" : "Cancel"}</Button>{!m.data ? <Button disabled={m.isPending} onClick={() => m.mutate(closing)}>Confirm resolution</Button> : null}</DialogFooter>
    </DialogContent></Dialog> : null}
  </>;
}