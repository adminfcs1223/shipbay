/**
 * Pallets & Reconciliation (owner only): one workspace for Active Pallets (Correct Pallet · Delete Pallet · Reconcile
 * Receipt), Corrections (receipt / delivery / PO reconciliation) and History. Every action is reviewed first and applied by an owner-only database function that
 * changes stock by the difference only; the employee receiving flow never shows these controls.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@/shims/react-start";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { confirmPalletDeleteFn, previewPalletDeleteFn, resumePalletDeletesFn } from "@/lib/receiving/pallet-delete.functions";
import { ItemPhoto } from "@/components/item-photo";
import { lookup, ownerCatalog } from "@/lib/domain/item-photo";
import { NeedsResolution, RetainedShipments, recoveryOptions } from "./po-recovery";
import { AttributionDialog, DeleteShipmentDialog, PalletChips, ShipmentList } from "./shipment-delete";
import { useStore } from "@/lib/store";
import {
  caseTotal, correctionKeys, stockLines, correctReceipt, describeCorrection, historyQuery, newKey, palletsQuery, poLinesQuery, previewCorrection,
  previewReassign, reassignReceipt, scopeQuery, shipmentsQuery, transferContents, unreceive,
  type CaseGroup, type DeletePreview, type Impact, type ManagedPallet, type Qty, type ReassignPreview, type ScopeReceipt, type TargetLine,
} from "@/lib/receiving/corrections-api";

type Scope = "pallet" | "delivery" | "po";
type PoOption = { id: string; label: string };

export function ManageCorrections({ demo, pos, targets, initialTab = "pallets", resolutionRef, defaultOpen = false }: { demo: boolean; pos: PoOption[]; targets?: PoOption[]; initialTab?: "pallets" | "shipments" | "history"; resolutionRef?: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <>
      <Button variant="outline" size="sm" className="h-10 gap-2" onClick={() => setOpen(true)} data-testid="manage-correct">
        <Settings2 className="size-4" aria-hidden /> Pallets &amp; Reconciliation
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-2xl">
          <SheetHeader>
            <SheetTitle>Pallets &amp; Reconciliation</SheetTitle>
            <SheetDescription>Correct, delete or reconcile saved pallets and receipts. Every change is reviewed first and kept in History.</SheetDescription>
          </SheetHeader>
          {open ? <Panel demo={demo} pos={pos} targets={targets ?? pos} initialTab={initialTab} resolutionRef={resolutionRef} /> : null}
        </SheetContent>
      </Sheet>
    </>
  );
}

function Panel({ demo, pos, targets, initialTab, resolutionRef }: { demo: boolean; pos: PoOption[]; targets: PoOption[]; initialTab: string; resolutionRef: string | undefined }) {
  const [scope, setScope] = useState<{ scope: Scope; target: string; title: string } | null>(resolutionRef ? { scope: "po", target: resolutionRef, title: pos.find((p) => p.id === resolutionRef)?.label ?? resolutionRef } : null);
  const [tab, setTab] = useState(initialTab);
  const pallets = useQuery(palletsQuery(demo));
  const recovery = useQuery(recoveryOptions(demo));
  const resume = useServerFn(resumePalletDeletesFn);
  const refreshAll = useRefresh();
  // Resume releases of deletions the owner already confirmed (same journaled request; earlier manual voids are never started).
  useEffect(() => { if (!demo) void resume().then((r) => { if (r.resumed) void refreshAll(); }).catch(() => undefined); }, [demo]); // eslint-disable-line react-hooks/exhaustive-deps
  const orphanPos = useMemo(() => {
    const known = new Set(pos.map((p) => p.id));
    const out = new Map<string, string>();
    for (const g of recovery.data ?? []) if (!known.has(g.poId)) out.set(g.poId, g.label);
    for (const p of pallets.data ?? []) for (const r of p.receipts) if (!known.has(r.poId)) out.set(r.poId, `${r.poNumber ?? "Earlier PO"} (PO deleted)`);
    return [...out].map(([id, label]) => ({ id, label }));
  }, [pallets.data, pos, recovery.data]);
  if (scope) return <ScopeReview demo={demo} pos={targets} {...scope} onBack={() => setScope(null)} />;
  const allPos = [...pos, ...orphanPos];
  return (
    <Tabs value={tab} onValueChange={setTab} className="mt-4">
      <TabsList className="grid w-full grid-cols-3">
        <TabsTrigger value="pallets">Active Pallets</TabsTrigger>
        <TabsTrigger value="shipments">Corrections</TabsTrigger>
        <TabsTrigger value="history">History</TabsTrigger>
      </TabsList>
      <TabsContent value="pallets"><PalletList demo={demo} pallets={pallets} pos={allPos} onScope={setScope} /></TabsContent>
      <TabsContent value="shipments"><NeedsResolution demo={demo} onScope={setScope} /><ShipmentList demo={demo} onReview={(s) => setScope({ scope: "delivery", target: s.id, title: `${s.poNumber} — Shipment ${s.deliveredAt.slice(0, 10)}` })} /><Reconcile demo={demo} pos={allPos} pallets={pallets.data ?? []} onScope={setScope} /></TabsContent>
      <TabsContent value="history"><History demo={demo} pallets={pallets.data ?? []} /></TabsContent>
    </Tabs>
  );
}

/**
 * Keeps an admin dialog inside the visible area when the on-screen keyboard opens (visualViewport shrinks): the dialog
 * docks to the top of the visible area, scrolls inside itself, and the focused field is brought into view.
 */
function useKeyboardFit(): CSSProperties | undefined {
  const [vv, setVv] = useState<{ h: number; top: number } | null>(null);
  useEffect(() => {
    const v = window.visualViewport;
    if (!v) return;
    let t = 0;
    const on = () => {
      const open = v.height < window.innerHeight * 0.8;
      setVv(open ? { h: v.height, top: v.offsetTop } : null);
      window.clearTimeout(t);
      if (open) t = window.setTimeout(() => {
        const a = document.activeElement;
        if (a instanceof HTMLElement && a.closest("[role=dialog]")) a.scrollIntoView({ block: "center" });
      }, 60);
    };
    v.addEventListener("resize", on); v.addEventListener("scroll", on); on();
    return () => { window.clearTimeout(t); v.removeEventListener("resize", on); v.removeEventListener("scroll", on); };
  }, []);
  return vv ? { top: vv.top + 8, translate: "-50% 0", maxHeight: vv.h - 16, overflowY: "auto" } : undefined;
}

function useRefresh() {
  const { reload } = useStore();
  const qc = useQueryClient();
  return () => Promise.all([
    reload(),
    qc.invalidateQueries({ queryKey: correctionKeys.all }),
    qc.invalidateQueries(),
  ]);
}

const Terms = () => (
  <details className="rounded-md bg-muted/40 p-2 text-xs text-muted-foreground">
    <summary className="cursor-pointer font-medium">What do these actions mean?</summary>
    <ul className="mt-1 space-y-1">
      <li><strong>Correct Pallet</strong> — the pallet is still here but its recorded quantity or contents are wrong. Only the difference changes stock.</li>
      <li><strong>Delete Pallet</strong> — the physical pallet has left the warehouse. Its remaining received stock is reversed, its floor location is released, and it leaves active lists. History is kept.</li>
      <li><strong>Delete Shipment</strong> — a whole receiving shipment was wrong and every one of its pallets has left the warehouse. Its receiving is cancelled, its remaining stock reversed once, all its pallets removed and their locations released; the PO goes back to its correct status. History is kept.</li>
      <li><strong>Reverse Receipt</strong> — the receiving record itself was wrong: take a receipt, a whole delivery or a PO's receipts back out of stock. Damaged and missing units were never in stock and are not taken off again.</li>
    </ul>
  </details>
);

function Reconcile({ demo, pos, pallets, onScope }: { demo: boolean; pos: PoOption[]; pallets: ManagedPallet[]; onScope: (s: { scope: Scope; target: string; title: string }) => void }) {
  const [q, setQ] = useState("");
  const [inspect, setInspect] = useState<string | null>(null);
  const shipments = useQuery(shipmentsQuery(demo));
  // Pallet IDs per PO: from saved receipts and from guided shipments (deleted pallets stay listed, struck through).
  const chips = useMemo(() => {
    const m = new Map<string, Map<string, { id: string; code: string; voided: boolean }>>();
    const add = (po: string, c: { id: string; code: string; voided: boolean }) => { if (!m.has(po)) m.set(po, new Map()); m.get(po)!.set(c.id, c); };
    for (const p of pallets) for (const r of p.receipts) add(r.poId, { id: p.id, code: p.code, voided: !!p.voidedAt });
    for (const s of shipments.data ?? []) for (const p of s.pallets) add(s.poId, p);
    return new Map([...m].map(([k, v]) => [k, [...v.values()].sort((a, b) => Number(a.voided) - Number(b.voided) || a.code.localeCompare(b.code))]));
  }, [pallets, shipments.data]);
  const needle = q.trim().toLowerCase();
  const list = pos.filter((p) => !needle || p.label.toLowerCase().includes(needle) || (chips.get(p.id) ?? []).some((c) => c.code.toLowerCase().includes(needle)));
  return (
    <div className="space-y-3">
      <Terms />
      <Input placeholder="Find PO or pallet ID" value={q} onChange={(e) => setQ(e.target.value)} className="h-10" aria-label="Find PO or pallet ID" />
      <ul className="space-y-2">
        {list.map((po) => (
          <li key={po.id} className="flex items-center justify-between gap-2 rounded-md border p-3">
            <span className="min-w-0 space-y-1"><span className="block truncate font-medium">{po.label}</span><PalletChips pallets={chips.get(po.id) ?? []} onOpen={(c) => setInspect(c.id)} /></span>
            <Button size="sm" variant="outline" onClick={() => onScope({ scope: "po", target: po.id, title: po.label })}>Reconcile Receipt</Button>
          </li>
        ))}
        {!list.length ? <p className="text-sm text-muted-foreground">No received shipments.</p> : null}
      </ul>
      {inspect ? <AttributionDialog palletId={inspect} onClose={() => setInspect(null)} /> : null}
    </div>
  );
}

function PalletList({ demo, pallets, pos, onScope }: { demo: boolean; pallets: ReturnType<typeof useQuery<ManagedPallet[]>>; pos: PoOption[]; onScope: (s: { scope: Scope; target: string; title: string }) => void }) {
  const [q, setQ] = useState("");
  const [deleting, setDeleting] = useState<ManagedPallet | null>(null);
  const [moving, setMoving] = useState<ManagedPallet | null>(null);
  const [correcting, setCorrecting] = useState<ManagedPallet | null>(null);
  if (pallets.isLoading) return <p role="status" className="py-4 text-sm">Loading pallets…</p>;
  if (pallets.isError) return <p role="alert" className="py-4 text-sm text-destructive">{(pallets.error as Error).message}</p>;
  const needle = q.trim().toLowerCase();
  const poLabel = (id: string) => pos.find((p) => p.id === id)?.label ?? "";
  // Active = not deleted, plus deleted pallets whose floor location is still waiting for its release.
  const list = (pallets.data ?? []).filter((p) => !p.voidedAt || p.physical === "hold").filter((p) => !needle || [
    p.code, p.nexusLocation ?? "", p.deliveryId ?? "", ...p.items.map((i) => i.itemRef),
    ...p.receipts.flatMap((r) => [r.poNumber ?? "", r.poId, poLabel(r.poId)]),
  ].some((v) => v.toLowerCase().includes(needle)));
  return (
    <div className="space-y-3">
      <Input placeholder="Find pallet, PO, delivery or product" value={q} onChange={(e) => setQ(e.target.value)} className="h-10" aria-label="Search pallets" />
      <ul className="space-y-2">
        {list.slice(0, 60).map((p) => {
          const units = p.items.reduce((s, i) => s + i.quantity, 0);
          const live = p.receipts.filter((r) => !r.reversed);
          const pending = !!p.voidedAt && p.physical === "hold";
          return (
            <li key={p.id} className="rounded-md border p-3" data-testid={`manage-pallet-${p.code}`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold">{p.code}</span>
                <Badge variant="outline">{p.nexusLocation ?? p.location ?? "No position"}</Badge>
                {pending ? <Badge variant="secondary">Deleted · location release pending</Badge> : null}
                <span className="ml-auto text-sm text-muted-foreground">{units} units</span>
              </div>
              {p.items.length ? (
                <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
                  {p.items.map((i) => <li key={i.itemRef} className="flex min-w-0 items-center gap-2"><Thumb itemRef={i.itemRef} /><span className="min-w-0 break-all">{`${i.itemRef} × ${i.quantity}${i.reserved ? ` (${i.reserved} reserved)` : ""}`}</span></li>)}
                </ul>
              ) : null}
              {p.receipts.length ? <p className="text-xs text-muted-foreground">PO {[...new Set(p.receipts.map((r) => r.poNumber ?? r.poId))].join(", ")}</p> : null}
              <div className="mt-2 flex flex-wrap gap-2">
                {pending ? (
                  <Button size="sm" onClick={() => setDeleting(p)}>Finish removal</Button>
                ) : (
                  <>
                    {live.length || p.items.length ? <Button size="sm" variant="outline" onClick={() => setCorrecting(p)}>Correct Pallet</Button> : null}
                    <Button size="sm" variant="outline" className="text-destructive" onClick={() => setDeleting(p)}>Delete Pallet</Button>
                    {live.length ? <Button size="sm" variant="outline" onClick={() => onScope({ scope: "po", target: live[0]!.poId, title: live[0]!.poNumber ?? poLabel(live[0]!.poId) ?? live[0]!.poId })}>Reconcile Receipt</Button> : null}
                  </>
                )}
              </div>
            </li>
          );
        })}
        {!list.length ? <p className="text-sm text-muted-foreground">No matching active pallets.</p> : null}
      </ul>
      {deleting ? <DeleteDialog demo={demo} pallet={deleting} onClose={() => setDeleting(null)} /> : null}
      {moving ? <MoveDialog pallet={moving} pallets={pallets.data ?? []} onClose={() => setMoving(null)} /> : null}
      {correcting ? <CorrectPallet demo={demo} pallet={correcting} onContents={() => { setMoving(correcting); setCorrecting(null); }}
        onScope={() => { onScope({ scope: "pallet", target: correcting.id, title: correcting.code }); setCorrecting(null); }} onClose={() => setCorrecting(null)} /> : null}
    </div>
  );
}

/** Correct Pallet: one receipt → straight to the quantity editor; otherwise the pallet's receipts. Contents move is one tap away. */
function CorrectPallet({ demo, pallet, onContents, onScope, onClose }: { demo: boolean; pallet: ManagedPallet; onContents: () => void; onScope: () => void; onClose: () => void }) {
  const live = pallet.receipts.filter((r) => !r.reversed);
  const data = useQuery({ ...scopeQuery("pallet", pallet.id, demo), enabled: live.length === 1 });
  const receipt = data.data?.receipts.find((r) => !r.reversedAt) ?? null;
  const [mode, setMode] = useState<"quantity" | null>(live.length === 1 ? "quantity" : null);
  useEffect(() => { if (live.length > 1) onScope(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (mode === "quantity" && receipt) return <CorrectDialog demo={demo} receipt={receipt} onClose={onClose} onContents={pallet.items.length ? onContents : undefined} />;
  if (mode === "quantity" && data.isLoading) return null;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Correct {pallet.code}</DialogTitle>
          <DialogDescription>{data.isError ? (data.error as Error).message : "This pallet has no saved receipt to correct. You can still move units that are really on another pallet."}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          {pallet.items.length ? <Button onClick={onContents}>Correct Contents</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Delete Pallet — two clicks when safe: Delete Pallet opens this summary (computed by the real operation, rolled back);
 * Confirm Delete runs one coordinated reversal and then the journaled location release. One clear blocker otherwise.
 * Success is shown only once the server says the pallet is deleted; a release still waiting stays visible as pending.
 */
function DeleteDialog({ demo, pallet, onClose }: { demo: boolean; pallet: ManagedPallet; onClose: () => void }) {
  const key = useRef(`del-${crypto.randomUUID()}`);
  const refresh = useRefresh();
  const preview = useServerFn(previewPalletDeleteFn);
  const confirm = useServerFn(confirmPalletDeleteFn);
  const pv = useQuery({ queryKey: ["receiving-corrections", "delete-preview", pallet.id, pallet.voidedAt], queryFn: () => preview({ data: { palletId: pallet.id } }), staleTime: 0, gcTime: 0, retry: false });
  const [done, setDone] = useState<{ ok: boolean; text: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [attrib, setAttrib] = useState(false);
  const busy = useRef(false); // a double tap sends one request; the server key also makes a repeat return the same answer
  const m = useMutation({
    mutationFn: async (p: DeletePreview): Promise<{ ok: boolean; text: string; changed?: true }> => {
      const f = await confirm({ data: { palletId: pallet.id, version: p.version, key: key.current, alreadyPending: p.alreadyPending } });
      const rev = p.unitsReversed && !p.alreadyPending ? ` ${p.unitsReversed} units reversed.` : "";
      if (f.state === "deleted") return { ok: true, text: `${f.message}${rev}` };
      if (f.state === "changed") { void pv.refetch(); return { ok: false, changed: true, text: `${f.message} The summary was refreshed.` }; }
      if (f.state === "blocked" || f.state === "error") return { ok: false, text: f.message };
      return { ok: false, text: `Stock reversed, but the pallet is not fully deleted yet: ${f.message} It stays listed as “location release pending” and is retried automatically; open it again to Finish.` };
    },
    onSuccess: (r) => { if ("changed" in r) setNote(r.text); else { setNote(null); setDone(r); } },
    onSettled: () => { busy.current = false; void refresh(); },
  });
  const p = pv.data;
  const blocked = !done && !!p?.blocker && !p.alreadyPending;
  return (
    <Dialog open onOpenChange={(o) => !o && !m.isPending && onClose()}>
      <DialogContent data-testid="delete-dialog">
        <DialogHeader>
          <DialogTitle>{pallet.voidedAt ? `Finish removing ${pallet.code}` : `Delete ${pallet.code}?`}</DialogTitle>
          <DialogDescription>{p?.closesSession
            ? `Deletes ${pallet.code} and closes its unfinished receiving session. ${p.otherPallets?.length ? `Other physical pallets remain recorded (${p.otherPallets.join(", ")}).` : ""}`
            : "Only after the physical pallet has completely left the warehouse."}</DialogDescription>
        </DialogHeader>
        {pv.isLoading ? <p role="status" className="text-sm">Checking the pallet…</p> : null}
        {pv.isError ? <Outcome ok={false} text={(pv.error as Error).message} /> : null}
        {p && !done ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Pallet</dt><dd className="font-mono">{p.code}</dd>
            <dt className="text-muted-foreground">Location</dt><dd>{p.location ?? "No position"}</dd>
            <dt className="text-muted-foreground">Stock reversed</dt><dd>{p.alreadyPending ? "Already reversed" : `${p.unitsReversed} units`}</dd>
            <dt className="text-muted-foreground">PO</dt><dd>{p.pos.join(", ") || "None"}</dd>
          </dl>
        ) : null}
        {p && !done && !blocked && (p.releaseNeeded || p.alreadyPending) && !demo ? <p className="text-sm text-muted-foreground">Its floor location is released automatically.</p> : null}
        {blocked ? <Outcome ok={false} text={p!.blocker!} /> : null}
        {blocked && /Stock Attribution|not linked|stock batch|identifiable/i.test(p!.blocker!) ? <Button size="sm" variant="outline" onClick={() => setAttrib(true)}>Review Stock Attribution</Button> : null}
        {attrib ? <AttributionDialog palletId={pallet.id} onClose={() => { setAttrib(false); void pv.refetch(); }} /> : null}
        {note && !done ? <Outcome ok={false} text={note} /> : null}
        {done ? <Outcome ok={done.ok} text={done.text} /> : null}
        {m.error ? <Outcome ok={false} text={(m.error as Error).message} /> : null}
        <DialogFooter>
          <Button variant="outline" disabled={m.isPending} onClick={onClose}>{done ? "Done" : "Cancel"}</Button>
          {!done && p && !blocked ? (
            <Button variant="destructive" disabled={m.isPending} onClick={() => { if (busy.current) return; busy.current = true; m.mutate(p); }}>
              {m.isPending ? "Deleting…" : p.alreadyPending ? "Pallet is gone — Finish" : "Confirm Delete"}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Reason({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="block text-sm font-medium">
      Reason
      <Textarea className="mt-1" rows={2} value={value} onChange={(e) => onChange(e.target.value)} placeholder="What happened?" />
    </label>
  );
}

function Outcome({ ok, text }: { ok: boolean; text: string }) {
  return <p role={ok ? "status" : "alert"} className={ok ? "rounded-md bg-primary/10 p-2 text-sm text-primary" : "rounded-md bg-destructive/10 p-2 text-sm text-destructive"}>{text}</p>;
}

function MoveDialog({ pallet, pallets, onClose }: { pallet: ManagedPallet; pallets: ManagedPallet[]; onClose: () => void }) {
  const key = useRef(newKey());
  const [itemRef, setItemRef] = useState(pallet.items[0]?.itemRef ?? "");
  const [to, setTo] = useState("");
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("");
  const refresh = useRefresh();
  const item = pallet.items.find((i) => i.itemRef === itemRef);
  const max = item ? item.quantity - item.reserved : 0;
  const n = Number(qty);
  const m = useMutation({ mutationFn: () => transferContents({ from: pallet.id, to, itemRef, qty: n, reason, key: key.current }), onSuccess: () => void refresh() });
  const fit = useKeyboardFit();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent style={fit} data-testid="move-dialog">
        <DialogHeader>
          <DialogTitle>Correct contents of {pallet.code}</DialogTitle>
          <DialogDescription>Moves units to the pallet they are really on. Company stock stays the same and no pallet moves in Nexus.</DialogDescription>
        </DialogHeader>
        <label className="block text-sm font-medium">Product
          <select className="mt-1 h-10 w-full rounded-md border bg-background px-2" value={itemRef} onChange={(e) => setItemRef(e.target.value)}>
            {pallet.items.map((i) => <option key={i.itemRef} value={i.itemRef}>{i.itemRef} — {i.quantity} on pallet</option>)}
          </select>
        </label>
        <label className="block text-sm font-medium">Units really on another pallet (up to {max})
          <Input aria-label="Units to move" className="mt-1 h-11 text-lg" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ""))} />
        </label>
        <label className="block text-sm font-medium">Correct pallet
          <select className="mt-1 h-10 w-full rounded-md border bg-background px-2" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Choose…</option>
            {pallets.filter((p) => p.id !== pallet.id && !p.voidedAt).map((p) => <option key={p.id} value={p.id}>{p.code}{p.nexusLocation ? ` · ${p.nexusLocation}` : ""}</option>)}
          </select>
        </label>
        {m.data ? <Outcome ok text={`Moved ${n} × ${itemRef}. Total stock unchanged.`} /> : null}
        {m.error ? <Outcome ok={false} text={(m.error as Error).message} /> : null}
        {!m.data ? <Reason value={reason} onChange={setReason} /> : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{m.data ? "Done" : "Cancel"}</Button>
          {!m.data ? <Button disabled={!to || !(n >= 1 && n <= max) || reason.trim().length < 3 || m.isPending} onClick={() => m.mutate()}>Confirm</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const fmt = (q: Qty) => `${q.good} sellable${q.damaged ? ` · ${q.damaged} damaged` : ""}${q.missing ? ` · ${q.missing} missing` : ""}`;

function ScopeReview({ demo, pos, scope, target: scopeRef, title, onBack }: { demo: boolean; pos: PoOption[]; scope: Scope; target: string; title: string; onBack: () => void }) {
  const [shipment, setShipment] = useState<{ scope: "po" | "delivery"; target: string; title: string } | null>(null);
  const data = useQuery(scopeQuery(scope, scopeRef, demo));
  const pallets = useQuery(palletsQuery(demo));
  const [deleting, setDeleting] = useState<ManagedPallet | null>(null);
  const [editing, setEditing] = useState<ScopeReceipt | null>(null);
  const [moving, setMoving] = useState<ScopeReceipt | null>(null);
  const [unrc, setUnrc] = useState<{ scope: Scope; target: string; receipts: ScopeReceipt[]; title: string } | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [delShip, setDelShip] = useState(false);
  const ships = useQuery({ ...shipmentsQuery(demo), enabled: scope === "delivery" });
  const shipRow = scope === "delivery" ? ships.data?.find((s) => s.id === scopeRef) ?? null : null;
  const receipts = data.data?.receipts ?? [];
  const ds = data.data?.deliveries ?? [];
  const related = (pallets.data ?? []).filter((p) => p.receipts.some((r) => receipts.some((x) => x.receiptId === r.id)) || ds.some((d) => d.id === p.deliveryId));
  const groups = useMemo(() => {
    const m = new Map<string, ScopeReceipt[]>();
    for (const r of receipts) m.set(r.deliveryId ?? r.receiptId, [...(m.get(r.deliveryId ?? r.receiptId) ?? []), r]);
    return [...m];
  }, [receipts]);
  if (shipment) return <ScopeReview demo={demo} pos={pos} {...shipment} onBack={() => setShipment(null)} />;
  return (
    <div className="mt-4 space-y-3">
      <Button variant="ghost" size="sm" onClick={onBack}>← Back</Button>
      <div className="flex flex-wrap items-center gap-2"><h3 className="text-lg font-semibold">{title}</h3>
        {shipRow && shipRow.pallets.some((p) => !p.voided) ? <Button size="sm" variant="outline" className="ml-auto text-destructive" onClick={() => setDelShip(true)}>Delete Shipment</Button> : null}</div>
      {shipRow ? <PalletChips pallets={shipRow.pallets} max={8} /> : null}
      {delShip && shipRow ? <DeleteShipmentDialog demo={demo} deliveryId={shipRow.id} title={title} onClose={() => setDelShip(false)} /> : null}
      {data.isLoading ? <p role="status" className="text-sm">Loading receipts…</p> : null}
      {data.isError ? <Outcome ok={false} text={(data.error as Error).message} /> : null}
      {!data.isLoading && !receipts.length ? <p className="text-sm text-muted-foreground">No saved receipts here.</p> : null}
      {data.data?.originalPO ? <details className="text-sm"><summary>Original PO document</summary><pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs">{JSON.stringify(data.data.originalPO, null, 2)}</pre></details> : null}
      <RetainedShipments demo={demo} deliveries={ds} onScope={setShipment} />
      {related.filter((p) => !p.voidedAt || p.physical === "hold").map((p) => <div key={p.id} className="flex flex-wrap items-center gap-2 border-b py-2"><span className="font-mono">{p.code}</span><span className="text-sm">{p.items.reduce((n,i) => n+i.quantity,0)} recorded units</span><Button variant="outline" size="sm" onClick={() => setDeleting(p)}>{p.physical === "hold" ? "Finish removal" : "Delete Pallet"}</Button></div>)}
      {groups.map(([gid, rs], gi) => {
        const live = rs.filter((r) => !r.reversedAt);
        return (
          <section key={gid} className="rounded-md border p-3" aria-label={`Delivery ${gi + 1}`}>
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <h4 className="font-medium">Delivery {gi + 1} · {rs[0]!.receiptDate}</h4>
              {rs[0]!.signed ? <Badge variant="outline">Signed — signature kept</Badge> : null}
              {rs[0]!.deliveryReversed ? <Badge variant="secondary">Reversed</Badge> : null}
              {!rs[0]!.poExists ? <Badge variant="secondary">PO deleted</Badge> : null}
              {scope !== "pallet" && live.length && rs[0]!.deliveryId ? (
                <Button size="sm" variant="outline" className="ml-auto text-destructive"
                  onClick={() => setUnrc({ scope: "delivery", target: rs[0]!.deliveryId!, receipts: rs.filter((r) => !r.reversedAt), title: `Delivery ${gi + 1}` })}>Reverse delivery</Button>
              ) : null}
            </div>
            <ul className="space-y-2">
              {rs.map((r) => (
                <li key={r.receiptId} className="rounded bg-muted/40 p-2 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    {scope === "po" && !r.reversedAt ? (
                      <Checkbox aria-label="Include in PO reversal" checked={picked.has(r.receiptId)}
                        onCheckedChange={(v) => setPicked((s) => { const n = new Set(s); if (v === true) n.add(r.receiptId); else n.delete(r.receiptId); return n; })} />
                    ) : null}
                    <span className="font-mono">{r.pallets.map((p) => `${p.code}${p.nexusLocation ? ` @ ${p.nexusLocation}` : ""}`).join(", ") || "No pallet"}</span>
                    {r.reversedAt ? <Badge variant="secondary">Reversed</Badge> : r.corrected ? <Badge variant="outline">Corrected</Badge> : null}
                    {!r.reversedAt ? <Button size="sm" variant="outline" className="ml-auto" onClick={() => setEditing(r)}>Correct Quantity</Button> : null}
                    {!r.reversedAt ? <Button size="sm" variant="outline" onClick={() => setMoving(r)}>Move to another PO</Button> : null}
                  </div>
                  <ul className="mt-1">
                    {r.lines.map((l) => <li key={l.lineId} className="flex items-center gap-2 py-0.5"><Thumb itemRef={l.itemRef} title={l.title} /><span className="min-w-0">{l.title ?? l.itemRef}</span> <span className="text-muted-foreground">({l.itemRef})</span>: {fmt(l)}</li>)}
                  </ul>
                  {!r.reversedAt && r.reversal.blockers.length ? (
                    <p className="mt-1 text-xs text-destructive">Can't reverse now: {r.reversal.blockers.join(" ")}</p>
                  ) : null}
                </li>
              ))}
            </ul>
            {scope === "pallet" && live.length ? (
              <Button size="sm" variant="outline" className="mt-2 text-destructive" onClick={() => setUnrc({ scope: "pallet", target: scopeRef, receipts: live, title })}>Reverse Receipt</Button>
            ) : null}
          </section>
        );
      })}
      {scope === "po" && receipts.some((r) => !r.reversedAt) ? (
        <Button variant="outline" className="text-destructive" disabled={!picked.size}
          onClick={() => setUnrc({ scope: "po", target: scopeRef, receipts: receipts.filter((r) => picked.has(r.receiptId)), title })}>
          Reverse PO — {picked.size} selected receipt{picked.size === 1 ? "" : "s"}
        </Button>
      ) : null}
      {deleting ? <DeleteDialog demo={demo} pallet={deleting} onClose={() => setDeleting(null)} /> : null}
      {editing ? <CorrectDialog demo={demo} receipt={editing} onClose={() => setEditing(null)} /> : null}
      {moving ? <ReassignDialog demo={demo} receipt={moving} pos={pos} onClose={() => setMoving(null)} /> : null}
      {unrc ? <UnreceiveDialog {...unrc} onClose={() => { setUnrc(null); setPicked(new Set()); }} /> : null}
    </div>
  );
}

function UnreceiveDialog({ scope, target: scopeRef, receipts, title, onClose }: { scope: Scope; target: string; receipts: ScopeReceipt[]; title: string; onClose: () => void }) {
  const key = useRef(newKey());
  const [reason, setReason] = useState("");
  const refresh = useRefresh();
  const m = useMutation({ mutationFn: () => unreceive({ scope, ref: scopeRef, receipts: receipts.map((r) => ({ id: r.receiptId, seq: r.seq })), reason, key: key.current }), onSettled: () => void refresh() });
  const blockers = receipts.flatMap((r) => r.reversal.blockers);
  const stock = receipts.reduce((s, r) => s + r.lines.reduce((a, l) => a + l.good, 0), 0);
  const dmg = receipts.reduce((s, r) => s + r.lines.reduce((a, l) => a + l.damaged, 0), 0);
  const ms = receipts.reduce((s, r) => s + r.lines.reduce((a, l) => a + l.missing, 0), 0);
  const placed = [...new Set(receipts.flatMap((r) => r.pallets.filter((p) => p.nexusLocation).map((p) => `${p.code} at ${p.nexusLocation}`)))];
  const res = m.data?.correction;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reverse Receipt — {title}</DialogTitle>
          <DialogDescription>{receipts[0]?.poNumber ?? receipts[0]?.poId} · {receipts.length} receipt{receipts.length === 1 ? "" : "s"}</DialogDescription>
        </DialogHeader>
        <ul className="space-y-1 text-sm">
          <li><strong>−{stock}</strong> sellable units leave stock.</li>
          <li>{dmg} damaged and {ms} missing were never in stock — they are not taken off again; their records are marked reversed.</li>
          <li>Pallets: {[...new Set(receipts.flatMap((r) => r.pallets.map((p) => p.code)))].join(", ") || "none"}.</li>
          <li>{placed.length ? `Still on the floor: ${placed.join(", ")}. Positions stay occupied until a confirmed removal.` : "No saved position is recorded; physical removal is not verified."}</li>
          <li>PO and delivery status are recalculated. Signatures and photos are kept.</li>
        </ul>
        {blockers.length ? <Outcome ok={false} text={`Blocked: ${blockers.join(" ")}`} /> : null}
        {res ? <Outcome ok text={res.outcome === "pending_physical" ? `Receipt reversed. ${res.location_note ?? ""}` : "Receipt reversed."} /> : null}
        {m.error ? <Outcome ok={false} text={(m.error as Error).message} /> : null}
        {!res ? <Reason value={reason} onChange={setReason} /> : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{res ? "Done" : "Cancel"}</Button>
          {!res ? <Button variant="destructive" disabled={!!blockers.length || reason.trim().length < 3 || m.isPending} onClick={() => m.mutate()}>Confirm reversal</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <label className="block text-xs font-medium text-muted-foreground">{label}
      <Input className="mt-1 h-11 text-lg tabular-nums" inputMode="numeric" value={String(value)}
        onChange={(e) => onChange(Number(e.target.value.replace(/\D/g, "") || 0))} />
    </label>
  );
}

type EditLine = TargetLine & { title: string; itemRef: string; saved: Qty | null; detailOn: boolean; groups: CaseGroup[]; loose: number };

function CorrectDialog({ demo, receipt, onClose, onContents }: { demo: boolean; receipt: ScopeReceipt; onClose: () => void; onContents?: (() => void) | undefined }) {
  const key = useRef(newKey());
  const poLines = useQuery(poLinesQuery(receipt.poId, demo));
  const [lines, setLines] = useState<EditLine[]>(() => receipt.lines.map((l) => ({
    lineId: l.lineId, good: l.good, damaged: l.damaged, missing: l.missing, title: l.title ?? l.itemRef, itemRef: l.itemRef,
    saved: { good: l.good, damaged: l.damaged, missing: l.missing }, detailOn: false,
    groups: l.groups?.length ? l.groups : [{ cases: 0, perCase: 1 }], loose: l.loose ?? 0,
  })));
  const [adding, setAdding] = useState("");
  const [physical, setPhysical] = useState(false);
  const [reason, setReason] = useState("");
  const [impact, setImpact] = useState<Impact | null>(null);
  const [previewErr, setPreviewErr] = useState("");
  const refresh = useRefresh();
  const payload = useMemo<TargetLine[]>(() => lines.map((l) => ({
    lineId: l.lineId, good: l.good, damaged: l.damaged, missing: l.missing,
    ...(l.detailOn ? { groups: l.groups.filter((g) => g.cases > 0), loose: l.loose } : {}),
  })), [lines]);
  useEffect(() => {
    let live = true;
    const t = window.setTimeout(() => {
      previewCorrection(receipt.receiptId, payload, physical).then((r) => live && (setImpact(r), setPreviewErr("")), (e: Error) => live && (setImpact(null), setPreviewErr(e.message)));
    }, 250);
    return () => { live = false; window.clearTimeout(t); };
  }, [payload, physical, receipt.receiptId]);
  const m = useMutation({ mutationFn: () => correctReceipt({ receipt: receipt.receiptId, seq: receipt.seq, lines: payload, physical, reason, key: key.current }), onSettled: () => void refresh() });
  const up = impact?.lines.some((l) => l.stockDelta > 0);
  const res = m.data?.correction;
  const set = (i: number, patch: Partial<EditLine>) => setLines((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const addable = (poLines.data ?? []).filter((pl) => !lines.some((l) => l.lineId === pl.lineId));
  const fit = useKeyboardFit();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto" style={fit} data-testid="correct-dialog">
        <DialogHeader>
          <DialogTitle>Correct Quantity</DialogTitle>
          <DialogDescription>Enter what was really received. Only the difference changes stock; the original receipt stays in History. Product defaults are not changed.</DialogDescription>
        </DialogHeader>
        {lines.map((l, i) => {
          const sum = l.good + l.damaged + l.missing;
          const cases = caseTotal(l.groups, l.loose);
          return (
            <fieldset key={l.lineId} className="rounded-md border p-2" data-testid={`correct-line-${l.lineId}`}>
              <legend className="flex items-center gap-2 px-1 text-sm font-medium"><Thumb itemRef={l.itemRef} title={l.title} />{l.title} <span className="text-muted-foreground">({l.itemRef})</span></legend>
              <p className="mb-1 text-xs text-muted-foreground">{l.saved ? `Saved: ${fmt(l.saved)}` : "Not on this receipt yet — use for units that were counted as another product."}</p>
              <div className="grid grid-cols-3 gap-2">
                <NumberField label="Sellable" value={l.good} onChange={(n) => set(i, { good: n })} />
                <NumberField label="Damaged" value={l.damaged} onChange={(n) => set(i, { damaged: n })} />
                <NumberField label="Missing" value={l.missing} onChange={(n) => set(i, { missing: n })} />
              </div>
              <label className="mt-2 flex items-center gap-2 text-sm"><Checkbox checked={l.detailOn} onCheckedChange={(v) => set(i, { detailOn: v === true })} /> Correct cases and loose units</label>
              {l.detailOn ? (
                <div className="mt-2 space-y-2 rounded bg-muted/40 p-2">
                  {l.groups.map((g, gi) => (
                    <div key={gi} className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                      <NumberField label="Cases" value={g.cases} onChange={(n) => set(i, { groups: l.groups.map((x, k) => (k === gi ? { ...x, cases: n } : x)) })} />
                      <NumberField label="Units per case" value={g.perCase} onChange={(n) => set(i, { groups: l.groups.map((x, k) => (k === gi ? { ...x, perCase: n } : x)) })} />
                      {l.groups.length > 1 ? <Button size="sm" variant="ghost" onClick={() => set(i, { groups: l.groups.filter((_, k) => k !== gi) })}>Remove</Button> : <span />}
                    </div>
                  ))}
                  <Button size="sm" variant="outline" onClick={() => set(i, { groups: [...l.groups, { cases: 0, perCase: 1 }] })}>Add another case size</Button>
                  <NumberField label="Loose units" value={l.loose} onChange={(n) => set(i, { loose: n })} />
                  <p className={cases === sum ? "text-sm text-primary" : "text-sm text-destructive"} data-testid="case-check">
                    Cases and loose = {cases} · Sellable + damaged + missing = {sum}{cases === sum ? " ✓" : ""}
                  </p>
                </div>
              ) : null}
              {impact?.lines[i] ? <p className="mt-1 text-sm">Automatic adjustment: <strong>{impact.lines[i]!.stockDelta > 0 ? "+" : ""}{impact.lines[i]!.stockDelta} units</strong></p> : null}
            </fieldset>
          );
        })}
        {addable.length ? (
          <div className="flex flex-wrap items-end gap-2">
            <label className="block flex-1 text-sm font-medium">Wrong product? Add the right product from this PO
              <select aria-label="Product from this PO" className="mt-1 h-10 w-full rounded-md border bg-background px-2 text-sm" value={adding} onChange={(e) => setAdding(e.target.value)}>
                <option value="">Choose a product…</option>
                {addable.map((pl) => <option key={pl.lineId} value={pl.lineId}>{pl.title ?? pl.itemRef} ({pl.itemRef}) · {pl.ordered - pl.received - pl.damaged} open</option>)}
              </select>
            </label>
            <Button variant="outline" disabled={!adding} onClick={() => {
              const pl = addable.find((x) => x.lineId === adding); if (!pl) return;
              setLines((s) => [...s, { lineId: pl.lineId, good: 0, damaged: 0, missing: 0, title: pl.title ?? pl.itemRef, itemRef: pl.itemRef, saved: null, detailOn: false, groups: [{ cases: 0, perCase: pl.casePack || 1 }], loose: 0 }]);
              setAdding("");
            }}>Add product</Button>
          </div>
        ) : null}
        {up ? <label className="flex items-center gap-2 text-sm"><Checkbox checked={physical} onCheckedChange={(v) => setPhysical(v === true)} /> I counted the extra units — they are physically here.</label> : null}
        {impact?.blockers.length ? <Outcome ok={false} text={impact.blockers.join(" ")} /> : null}
        {previewErr ? <Outcome ok={false} text={previewErr} /> : null}
        {res ? <Outcome ok text="Correction saved. Pallet location unchanged." /> : null}
        {m.error ? <Outcome ok={false} text={(m.error as Error).message} /> : null}
        {!res ? <Reason value={reason} onChange={setReason} /> : null}
        {/* three buttons, one with a long label: wrap instead of running off the dialog (found at ~1040px on the hosted test site) */}
        <DialogFooter className="flex-wrap gap-2 sm:space-x-0">
          <Button variant="outline" onClick={onClose}>{res ? "Done" : "Cancel"}</Button>
          {!res && onContents ? <Button variant="ghost" className="h-auto whitespace-normal text-left" onClick={onContents}>Units are on another pallet? Correct Contents</Button> : null}
          {!res ? <Button disabled={!impact?.changed || !!impact?.blockers.length || !!previewErr || reason.trim().length < 3 || m.isPending} onClick={() => m.mutate()}>Confirm correction</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReassignDialog({ demo, receipt, pos, onClose }: { demo: boolean; receipt: ScopeReceipt; pos: PoOption[]; onClose: () => void }) {
  const key = useRef(newKey());
  const [target, setTarget] = useState("");
  const [map, setMap] = useState<Record<string, string>>({});
  const [physical, setPhysical] = useState(false);
  const [costAck, setCostAck] = useState(false);
  const [reason, setReason] = useState("");
  const [pv, setPv] = useState<ReassignPreview | null>(null);
  const [pvErr, setPvErr] = useState("");
  const refresh = useRefresh();
  const options = pos.filter((p) => p.id !== receipt.poId);
  const mapArg = Object.keys(map).length ? map : null;
  useEffect(() => {
    if (!target) { setPv(null); return; }
    let live = true;
    const t = window.setTimeout(() => {
      previewReassign({ receipt: receipt.receiptId, target, map: mapArg, physical, costAck })
        .then((r) => live && (setPv(r), setPvErr("")), (e: Error) => live && (setPv(null), setPvErr(e.message)));
    }, 250);
    return () => { live = false; window.clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, JSON.stringify(map), physical, costAck, receipt.receiptId]);
  const m = useMutation({
    mutationFn: () => reassignReceipt({ receipt: receipt.receiptId, seq: receipt.seq, target, map: mapArg, physical, costAck, reason, key: key.current }),
    onSettled: () => void refresh(),
  });
  const res = m.data?.correction;
  const needsLine = pv?.blockers.some((b) => b.includes("Choose the line"));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Move receipt to another PO</DialogTitle>
          <DialogDescription>Booked against {receipt.poNumber ?? receipt.poId}. The receipt, its stock and its damage/shortage records move to the right PO; nothing is received twice and the original record stays in History.</DialogDescription>
        </DialogHeader>
        <label className="block text-sm font-medium">Correct PO
          <select aria-label="Correct PO" className="mt-1 h-10 w-full rounded-md border bg-background px-2 text-sm" value={target} onChange={(e) => { setTarget(e.target.value); setMap({}); setCostAck(false); }}>
            <option value="">Choose a PO…</option>
            {options.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </label>
        {pv?.lines.length ? (
          <ul className="space-y-1 text-sm">
            {pv.lines.map((l) => <li key={l.fromLineId}>{l.itemRef}: {fmt(l)} {l.toLineId ? "→ same product on the new PO" : ""}</li>)}
          </ul>
        ) : null}
        {needsLine ? <LineChooser demo={demo} receipt={receipt} target={target} map={map} onChange={setMap} /> : null}
        {pv?.costChanges.length ? (
          <div className="rounded-md border p-2 text-sm">
            <p className="font-medium">Cost changes</p>
            {pv.costChanges.map((c) => <p key={c.itemRef}>{c.itemRef}: {c.from} → {c.to} per unit · stock value {c.valueChange >= 0 ? "+" : ""}{c.valueChange}</p>)}
            <label className="mt-1 flex items-center gap-2"><Checkbox checked={costAck} onCheckedChange={(v) => setCostAck(v === true)} /> Use the new PO's unit cost for these units</label>
          </div>
        ) : null}
        {target ? <label className="flex items-center gap-2 text-sm"><Checkbox checked={physical} onCheckedChange={(v) => setPhysical(v === true)} /> I checked the labels or paperwork — these units belong to the new PO.</label> : null}
        {pv?.blockers.length ? <Outcome ok={false} text={pv.blockers.join(" ")} /> : null}
        {pvErr ? <Outcome ok={false} text={pvErr} /> : null}
        {res ? <Outcome ok text={`Moved to ${pv?.toPoNumber ?? target}. Stock and pallet locations unchanged.`} /> : null}
        {m.error ? <Outcome ok={false} text={(m.error as Error).message} /> : null}
        {!res ? <Reason value={reason} onChange={setReason} /> : null}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{res ? "Done" : "Cancel"}</Button>
          {!res ? <Button disabled={!pv || !!pv.blockers.length || reason.trim().length < 3 || m.isPending} onClick={() => m.mutate()}>Confirm move</Button> : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function LineChooser({ demo, receipt, target, map, onChange }: { demo: boolean; receipt: ScopeReceipt; target: string; map: Record<string, string>; onChange: (m: Record<string, string>) => void }) {
  const lines = useQuery(poLinesQuery(target, demo));
  const all = lines.data ?? [];
  return (
    <div className="space-y-2">
      {receipt.lines.filter((l) => l.good + l.damaged + l.missing > 0).map((l) => {
        const options = all.filter((x) => x.productId === l.productId);
        if (options.length < 2) return null;
        return (
          <label key={l.lineId} className="block text-sm font-medium">Line on the new PO for {l.itemRef}
            <select aria-label={`Line for ${l.itemRef}`} className="mt-1 h-10 w-full rounded-md border bg-background px-2 text-sm" value={map[l.lineId] ?? ""}
              onChange={(e) => onChange({ ...map, [l.lineId]: e.target.value })}>
              <option value="">Choose…</option>
              {options.map((x) => <option key={x.lineId} value={x.lineId}>{x.title ?? x.itemRef} · {x.ordered - x.received - x.damaged} open</option>)}
            </select>
          </label>
        );
      })}
    </div>
  );
}

const KIND: Record<string, string> = {
  quantity: "quantity", transfer: "transfer", unreceive: "unreceive", void_pallet: "void_pallet", delete_pallet: "delete_pallet",
  release_confirmed: "release_confirmed", reassign: "reassign", cancel_session_pallet: "cancel_session_pallet",
};

function History({ demo, pallets }: { demo: boolean; pallets: ManagedPallet[] }) {
  const h = useQuery(historyQuery(demo));
  if (h.isLoading) return <p role="status" className="py-4 text-sm">Loading history…</p>;
  if (h.isError) return <Outcome ok={false} text={(h.error as Error).message} />;
  if (!h.data?.length) return <p className="py-4 text-sm text-muted-foreground">No corrections yet.</p>;
  return (
    <ol className="space-y-2" aria-label="Receiving History">
      {h.data.map((c) => {
        // Deleted pallets keep their real number: the server returns every named pallet's code.
        const code = (id: string) => c.pallet_codes?.[id] ?? pallets.find((p) => p.id === id)?.code ?? "deleted pallet";
        const sd = stockLines(c.stock_delta);
        const stock = sd.lines.reduce((s, d) => s + d.good, 0);
        return (
          <li key={c.id} className="rounded-md border p-3 text-sm" data-testid="history-entry">
            <div className="flex flex-wrap items-center gap-2">
              <strong>{describeCorrection(c, code, c.pallet_ids)}</strong>
              {c.outcome === "pending_physical" ? <Badge variant="secondary">Location release pending</Badge> : null}
              <span className="ml-auto text-xs text-muted-foreground">{new Date(c.created_at).toLocaleString()}</span>
            </div>
            <p className="text-muted-foreground">
              {c.actor_email ?? "Owner"}
              {c.po_number || c.po_id ? ` · PO ${c.po_number ?? c.po_id}` : ""}
              {c.pallet_ids.length ? ` · ${c.pallet_ids.map(code).join(", ")}` : ""}
              {sd.lines.length ? ` · Inventory ${stock > 0 ? "+" : ""}${stock}` : ""}
            </p>
            <details className="mt-1 text-xs text-muted-foreground">
              <summary className="cursor-pointer">Details</summary>
              <p>Action type: {KIND[c.kind] ?? c.kind} · Reason: {c.reason}</p>
              {sd.legacy ? <p>Recorded stock data (older format): {sd.legacy}</p> : null}
              {sd.lines.length ? <p>Stock lines: {sd.lines.map((d) => `${d.itemRef} ${d.good >= 0 ? "+" : ""}${d.good}`).join(", ")}</p> : null}
              {c.location_note ? <p>{c.location_note}</p> : null}
              {c.receipt_ids.length ? <p>Receipts: {c.receipt_ids.map((r) => r.slice(0, 8)).join(", ")}</p> : null}
            </details>
          </li>
        );
      })}
    </ol>
  );
}

/** Catalog photo for a pallet/receipt item (owner's loaded products only); "No photo" tile keeps the item readable. */
function Thumb({ itemRef, title }: { itemRef: string; title?: string | null | undefined }) {
  const { data } = useStore();
  const cat = useMemo(() => ownerCatalog(data.products), [data.products]);
  const c = lookup(cat, itemRef);
  return <ItemPhoto size="sm" asin={c?.asin ?? null} imageUrl={c?.imageUrl ?? null} name={title ?? c?.name ?? itemRef} sku={c?.sku ?? null} />;
}
