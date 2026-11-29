/**
 * Delete Shipment (two clicks), Stock Attribution Review and compact pallet-ID chips for Corrections.
 * Every destructive step runs on the server in one coordinated operation; this screen only previews and confirms.
 */
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@/shims/react-start";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { attributionQuery, chipList, reconcileAttribution, shipmentsQuery, type AttributionProposal, type ShipmentRow } from "@/lib/receiving/corrections-api";
import { confirmShipmentDeleteFn, previewShipmentDeleteFn } from "@/lib/receiving/pallet-delete.functions";
import { useStore } from "@/lib/store";
import { cn } from "@/lib/utils";

type Chip = { id: string; code: string; voided?: boolean };

/** PAL-0015 · PAL-0016 · +3 more — small neutral chips; voided pallets are struck through. Selecting one opens its details. */
export function PalletChips({ pallets, onOpen, max = 3 }: { pallets: Chip[]; onOpen?: (p: Chip) => void; max?: number }) {
  const [all, setAll] = useState(false);
  const { shown, more } = chipList(pallets, all ? pallets.length : max);
  if (!pallets.length) return null;
  return (
    <span className="flex flex-wrap items-center gap-1" aria-label="Pallet IDs">
      {shown.map((p) => (
        <button key={p.id} type="button" onClick={() => onOpen?.(p)} title={p.voided ? `${p.code} (deleted)` : p.code}
          className={cn("rounded border bg-muted/50 px-1.5 py-0.5 font-mono text-xs hover:bg-muted", p.voided && "text-muted-foreground line-through")}>
          {p.code}
        </button>
      ))}
      {more ? <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setAll(true)}>+{more} more</button> : null}
    </span>
  );
}

const STATUS: Record<ShipmentRow["status"], string> = { open: "Receiving", paused: "Paused", signed: "Signed", cancelled: "Cancelled" };

/** Receiving shipments with their pallet IDs; searchable by PO or pallet ID. */
export function ShipmentList({ demo, onReview }: { demo: boolean; onReview: (s: ShipmentRow) => void }) {
  const q = useQuery(shipmentsQuery(demo));
  const [needle, setNeedle] = useState("");
  const [deleting, setDeleting] = useState<ShipmentRow | null>(null);
  const [inspect, setInspect] = useState<Chip | null>(null);
  const n = needle.trim().toLowerCase();
  const list = (q.data ?? []).filter((s) => !n || [s.poNumber, s.poId, s.parcelId ?? "", ...s.pallets.map((p) => p.code)].some((v) => v.toLowerCase().includes(n)));
  return (
    <section className="mb-4 space-y-2" aria-label="Receiving shipments">
      <h3 className="font-semibold">Receiving shipments</h3>
      <Input placeholder="Find PO or pallet ID" value={needle} onChange={(e) => setNeedle(e.target.value)} className="h-10" aria-label="Search shipments" />
      {q.isLoading ? <p role="status" className="text-sm">Loading shipments…</p> : null}
      {q.isError ? <p role="alert" className="text-sm text-destructive">{(q.error as Error).message}</p> : null}
      <ul className="space-y-1">
        {list.slice(0, 40).map((s) => (
          <li key={s.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b py-2" data-testid={`shipment-${s.id}`}>
            <div className="min-w-0 space-y-1">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="truncate font-medium">{s.poNumber} — Shipment {s.deliveredAt.slice(0, 10)}</span>
                <Badge variant={s.status === "cancelled" ? "secondary" : "outline"}>{STATUS[s.status]}</Badge>
                {!s.poExists ? <Badge variant="outline">{s.poArchived ? "PO deleted (archived)" : "PO deleted"}</Badge> : null}
              </div>
              <PalletChips pallets={s.pallets} onOpen={setInspect} />
              {s.status === "cancelled" && s.cancelReason ? <p className="text-xs text-muted-foreground">{s.cancelReason}</p> : null}
            </div>
            <div className="flex shrink-0 flex-wrap justify-end gap-1">
              <Button size="sm" variant="ghost" onClick={() => onReview(s)}>Review</Button>
              {s.pallets.some((p) => !p.voided) ? <Button size="sm" variant="outline" className="text-destructive" onClick={() => setDeleting(s)}>Delete Shipment</Button> : null}
            </div>
          </li>
        ))}
        {q.data && !list.length ? <p className="text-sm text-muted-foreground">No matching shipments.</p> : null}
      </ul>
      {deleting ? <DeleteShipmentDialog demo={demo} deliveryId={deleting.id} title={`${deleting.poNumber} — Shipment ${deleting.deliveredAt.slice(0, 10)}`} onClose={() => setDeleting(null)} /> : null}
      {inspect ? <AttributionDialog palletId={inspect.id} onClose={() => setInspect(null)} /> : null}
    </section>
  );
}

/** Delete Shipment: click 1 opens this summary (computed by the real operation, rolled back); click 2 confirms everything is gone. */
export function DeleteShipmentDialog({ demo, deliveryId, title, onClose }: { demo: boolean; deliveryId: string; title: string; onClose: () => void }) {
  const key = useRef(`del-${crypto.randomUUID()}`);
  const busy = useRef(false);
  const qc = useQueryClient();
  const { reload } = useStore();
  const preview = useServerFn(previewShipmentDeleteFn);
  const confirm = useServerFn(confirmShipmentDeleteFn);
  const [attrib, setAttrib] = useState<string | null>(null);
  const pv = useQuery({ queryKey: ["receiving-corrections", "shipment-preview", deliveryId], queryFn: () => preview({ data: { deliveryId } }), staleTime: 0, gcTime: 0, retry: false });
  const m = useMutation({
    mutationFn: async (version: string) => confirm({ data: { deliveryId, version, key: key.current } }),
    onSuccess: (r) => { if (r.state === "changed") { key.current = `del-${crypto.randomUUID()}`; void pv.refetch(); } },
    onSettled: () => { busy.current = false; void reload(); void qc.invalidateQueries({ queryKey: ["receiving-corrections"] }); void qc.invalidateQueries({ queryKey: ["guided"] }); },
  });
  const p = pv.data;
  const r = m.data;
  const done = r && (r.state === "deleted" || r.state === "release_pending");
  const live = p ? p.pallets.filter((x) => !x.voided) : [];
  const attributionBlock = !!p?.blocker && /Stock Attribution|not linked|stock batch|identifiable/i.test(p.blocker);
  const stuck = p?.pallets.find((x) => p.blocker?.includes(x.code));
  return (
    <Dialog open onOpenChange={(o) => !o && !m.isPending && onClose()}>
      <DialogContent data-testid="delete-shipment-dialog">
        <DialogHeader>
          <DialogTitle>Delete Shipment?</DialogTitle>
          <DialogDescription>Cancels this receiving shipment, reverses its stock, and removes all associated pallets.</DialogDescription>
        </DialogHeader>
        {pv.isLoading ? <p role="status" className="text-sm">Checking the shipment…</p> : null}
        {pv.isError ? <p role="alert" className="text-sm text-destructive">{(pv.error as Error).message}</p> : null}
        {p && !done ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Shipment</dt><dd>{title}{p.poExists ? "" : " (PO deleted — it will not be recreated)"}</dd>
            <dt className="text-muted-foreground">Pallets</dt><dd>{live.length}{p.pallets.length > live.length ? ` (+${p.pallets.length - live.length} already deleted)` : ""}</dd>
            <dt className="text-muted-foreground">Locations</dt><dd className="font-mono text-xs">{live.map((x) => `${x.code} ${x.location ?? "no position"}`).join(" · ") || "—"}</dd>
            <dt className="text-muted-foreground">Stock reversed</dt><dd>{p.blocker ? `${p.acceptedUnits} units accepted` : `${p.unitsReversed} units`}</dd>
            <dt className="text-muted-foreground">Receiving</dt><dd>{p.closesActive ? "Closes the active receiving workflow" : p.signed ? "Signed record is kept unchanged" : "Not active"}</dd>
          </dl>
        ) : null}
        {p && !done && !p.blocker ? (
          <p className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-sm font-medium">
            Confirm only if every pallet listed above has physically left the warehouse. {demo ? "" : "Their floor locations are released automatically."}
            {" "}If any pallet is still here, cancel and use Delete Pallet or Correct Pallet for the ones that are gone instead.
          </p>
        ) : null}
        {p?.blocker && !done ? <p role="alert" className="text-sm text-destructive">{p.blocker}</p> : null}
        {attributionBlock && stuck && !done ? <Button size="sm" variant="outline" onClick={() => setAttrib(stuck.palletId)}>Review Stock Attribution</Button> : null}
        {r ? <p role={done ? "status" : "alert"} className={cn("text-sm", !done && "text-destructive")}>{r.message}</p> : null}
        {r?.state === "release_pending" && r.pending?.length ? (
          <ul className="text-xs text-muted-foreground" data-testid="pending-releases">
            {r.pending.map((x) => <li key={x.palletId}><span className="font-mono">{p?.pallets.find((y) => y.palletId === x.palletId)?.code ?? "Pallet"}</span> — {x.message}</li>)}
          </ul>
        ) : null}
        {m.error ? <p role="alert" className="text-sm text-destructive">{(m.error as Error).message}</p> : null}
        <DialogFooter>
          <Button variant="outline" disabled={m.isPending} onClick={onClose}>{done ? "Done" : "Cancel"}</Button>
          {p && !p.blocker && !done ? (
            <Button variant="destructive" disabled={m.isPending} onClick={() => { if (busy.current) return; busy.current = true; m.mutate(p.version); }}>
              {m.isPending ? "Deleting…" : "All pallets are gone — Confirm Delete"}
            </Button>
          ) : null}
        </DialogFooter>
        {attrib ? <AttributionDialog palletId={attrib} onClose={() => { setAttrib(null); void pv.refetch(); }} /> : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Stock Attribution Review: what the records say about this pallet's stock, which links they prove, and why anything else stays blocked.
 * "Link from records" applies only server-proven links (no typed IDs, no quantity changes); a physical count is saved as audit evidence only.
 */
export function AttributionDialog({ palletId, onClose }: { palletId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const q = useQuery(attributionQuery(palletId));
  const a = q.data;
  const key = useRef(`attr-${crypto.randomUUID()}`);
  const [reason, setReason] = useState("");
  const [count, setCount] = useState("");
  const [counted, setCounted] = useState(false);
  const busy = useRef(false);
  const m = useMutation({
    mutationFn: (version: string) => reconcileAttribution({ pallet: palletId, version, key: key.current, reason: reason.trim(), counted: count.trim() === "" ? null : Number(count), physical: counted }),
    onSuccess: () => { key.current = `attr-${crypto.randomUUID()}`; },
    onSettled: () => { busy.current = false; void qc.invalidateQueries({ queryKey: ["receiving-corrections"] }); },
  });
  const r = m.data;
  const provable = a?.proposals.filter((x) => x.reconstructable) ?? [];
  const blockedLinks = a?.proposals.filter((x) => !x.reconstructable) ?? [];
  const countBad = count.trim() !== "" && (!/^\d+$/.test(count.trim()) || !counted);
  const ready = !!a && !a.blocker;
  return (
    <Dialog open onOpenChange={(o) => !o && !m.isPending && onClose()}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto" data-testid="attribution-dialog">
        <DialogHeader>
          <DialogTitle>Stock Attribution Review{a ? ` — ${a.code}` : ""}</DialogTitle>
          <DialogDescription>Which received stock belongs to this pallet. Only links your records prove can be added; nothing is guessed.</DialogDescription>
        </DialogHeader>
        {q.isLoading ? <p role="status" className="text-sm">Loading…</p> : null}
        {q.isError ? <p role="alert" className="text-sm text-destructive">{(q.error as Error).message}</p> : null}
        {a ? (
          <div className="space-y-3 text-sm">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              <dt className="text-muted-foreground">Pallet</dt><dd className="font-mono">{a.code}{a.voided ? " (deleted)" : ""} · {a.location ?? "No position"}</dd>
              <dt className="text-muted-foreground">Shipment</dt><dd>{a.session ? `${a.session.poId} · ${a.session.deliveredAt.slice(0, 10)}${a.session.cancelled ? " · cancelled" : a.session.signed ? " · signed" : ""}` : "Not from guided receiving"}</dd>
              {a.booking ? <><dt className="text-muted-foreground">Booking</dt><dd>{a.booking.reference}{a.booking.receivedAt ? ` · received ${a.booking.receivedAt.slice(0, 10)}` : ""}{a.booking.receivedBy ? ` by ${a.booking.receivedBy}` : ""}</dd></> : null}
              <dt className="text-muted-foreground">On the pallet</dt><dd>{a.units} units{a.items.length ? ` (${a.items.map((i) => `${i.itemRef} ${i.quantity}`).join(", ")})` : ""}</dd>
              <dt className="text-muted-foreground">Linked to receipts</dt><dd>{a.linkedUnits} units</dd>
              <dt className="text-muted-foreground">Unidentified</dt><dd className={a.unlinkedUnits ? "font-semibold text-destructive" : ""}>{a.unlinkedUnits} units</dd>
            </dl>
            {ready ? <p role="status" className="rounded-md border border-primary/40 bg-primary/5 p-2">All stock on this pallet is attributed to receipts on record. You can go back to the deletion preview.</p>
              : <p role="alert" className="rounded-md border border-destructive/40 p-2 text-destructive">{a.blocker}</p>}

            {provable.length ? (
              <section data-testid="provable-links" className="rounded-md border p-2">
                <h4 className="font-medium">Can be linked from records ({provable.length})</h4>
                <ul className="mt-1 space-y-1">{provable.map((x, i) => <li key={i}><ProposalText x={x} /></li>)}</ul>
              </section>
            ) : null}
            {blockedLinks.length ? (
              <section data-testid="blocked-links" className="rounded-md border border-dashed p-2">
                <h4 className="font-medium">Possible matches that can't be proven</h4>
                <ul className="mt-1 space-y-1">{blockedLinks.map((x, i) => <li key={i}><ProposalText x={x} /><p className="text-xs text-destructive">{x.reason}</p></li>)}</ul>
              </section>
            ) : null}
            {!ready && !a.proposals.length ? <p className="text-muted-foreground">No pallet history or same-transaction batch on record names this stock. Evidence is unavailable, so deletion stays blocked; correct the pallet or reverse the matching receipt instead.</p> : null}

            <div>
              <h4 className="font-medium">Receipts on this pallet</h4>
              {a.receipts.length ? (
                <ul className="space-y-2">
                  {a.receipts.map((rc) => (
                    <li key={rc.receiptId} className="rounded border p-2">
                      <div className="flex flex-wrap gap-2"><span>{rc.poNumber ?? rc.poId}</span><span className="text-muted-foreground">{rc.receiptDate}</span>
                        {rc.reversed ? <Badge variant="secondary">Reversed</Badge> : null}{rc.corrected ? <Badge variant="outline">Corrected</Badge> : null}{!rc.poExists ? <Badge variant="outline">PO deleted</Badge> : null}</div>
                      {(rc.lines ?? []).map((l) => (
                        <p key={l.lineId} className="text-xs">{l.itemRef}: received {l.originalGood}, still active {l.currentGood} · batches {l.lots.length ? l.lots.map((x) => `${x.lotId.slice(0, 10)} (${x.remaining} of ${x.received} left${x.received > x.remaining ? " — some already used" : ""}${x.exact ? "" : ", matched by date"})`).join(", ") : <strong className="text-destructive">none identified</strong>}</p>
                      ))}
                    </li>
                  ))}
                </ul>
              ) : <p className="text-muted-foreground">No receipt is linked to this pallet yet.</p>}
            </div>

            {!ready ? (
              <section className="space-y-2 rounded-md border p-2" data-testid="attribution-record">
                <h4 className="font-medium">{provable.length ? "Link from records" : "Record your check"}</h4>
                <label className="block text-xs">What did you check?
                  <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Pallet history and receipt paperwork" aria-label="What did you check?" />
                </label>
                <label className="block text-xs">Units physically counted (optional)
                  <Input inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} aria-label="Units physically counted" />
                </label>
                {count.trim() !== "" ? (
                  <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={counted} onChange={(e) => setCounted(e.target.checked)} /> I counted this pallet myself</label>
                ) : null}
                <p className="text-xs text-muted-foreground">A count is saved to the audit log only. It never changes stock and can't link anything on its own.</p>
                <Button size="sm" disabled={m.isPending || reason.trim().length < 3 || countBad}
                  onClick={() => { if (busy.current) return; busy.current = true; m.mutate(a.version); }}>
                  {m.isPending ? "Saving…" : provable.length ? `Link ${provable.length} from records` : "Save check to audit log"}
                </Button>
              </section>
            ) : null}
            {r ? <p role={r.state === "recorded" ? "status" : "alert"} className={cn("text-sm", r.state !== "recorded" && "text-destructive")} data-testid="attribution-result">{r.message}</p> : null}
            {m.error ? <p role="alert" className="text-sm text-destructive">{(m.error as Error).message}</p> : null}

            {a.history.length ? (
              <details><summary className="cursor-pointer">Earlier checks ({a.history.length})</summary>
                <ul className="text-xs">{a.history.map((h, i) => <li key={i}>{h.at.slice(0, 16).replace("T", " ")} · {h.actor ?? "Owner"} · {h.reason}{h.after.counted != null ? ` · counted ${h.after.counted}` : ""} · {h.after.message}</li>)}</ul>
              </details>
            ) : null}
            {a.events.length ? (
              <details><summary className="cursor-pointer">Movement history ({a.events.length})</summary>
                <ul className="text-xs">{a.events.map((e, i) => <li key={i}>{e.at.slice(0, 16).replace("T", " ")} · {e.event}{e.from || e.to ? ` · ${e.from ?? "—"} → ${e.to ?? "—"}` : ""}</li>)}</ul>
              </details>
            ) : null}
          </div>
        ) : null}
        <DialogFooter><Button variant={ready ? "default" : "outline"} disabled={m.isPending} onClick={onClose}>{ready ? "Back to deletion preview" : "Close"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ProposalText({ x }: { x: AttributionProposal }) {
  return x.kind === "pallet_link"
    ? <span>Receipt {x.poNumber ?? x.poId}{x.receiptDate ? ` · ${x.receiptDate}` : ""} · {x.units} units — <span className="text-muted-foreground">{x.evidence || "no supporting record"}</span></span>
    : <span>{x.itemRef}: batch {x.candidates?.length ? x.candidates.map((c) => `${c.lotId.slice(0, 10)} (${c.remaining} of ${c.received} left)`).join(", ") : "none"} for receipt {x.poId} — <span className="text-muted-foreground">{x.evidence || "no batch created by this receipt"}</span></span>;
}
