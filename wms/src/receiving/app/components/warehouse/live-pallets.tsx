/**
 * Souled's LivePallets, guided placement path (components/warehouse/live-pallets.tsx, export 34fd151) — the focused Place step:
 * the current pallet, the compact HILLSBOROUGH map (Souled's ProductionWarehouseMap, compact), destination selection, the
 * "Spot clear · Pallet placed" confirmation, the same notices, retry and Confirm Placement. Copied from Souled's guided branch;
 * only the general (non-guided) pallet-management branch is left out, because the receiving screens never show it. ShipBay
 * adapter underneath: nexusPlace goes to the WMS bridge (/rcv/place → ShipBay's journaled move → Nexus → ShipBay records it).
 */
import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@/shims/react-start";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ProductionWarehouseMap } from "@/components/nexus/production-warehouse-map";
import { isPlacedSpot } from "@/lib/receiving/guided-rules";
import { nexusPlace, type MovementInput } from "@/lib/nexus/nexus.functions";
import { PRODUCTION_ZONE } from "@/lib/nexus/production-map";
import { cn } from "@/lib/utils";

type LivePallet = { id: string; pallet_code: string; po_number: string | null; created_at: string; items: { item_ref: string; quantity: number }[] };
type Status = { ok: true; state: "status"; current: string | null; currentZoneStatus: string | null; destinations: string[]; legacy: boolean;
  operation: { id: string; state: string; to: string | null; action: string; code?: string } | null };
type Operation = { ok: true; state: "operation"; operation: { state: string; code?: string } | null };
const normalize = (v: string | null | undefined) => (v ?? "").trim().toUpperCase();

export function LivePallets({ pallets, initialPallet, onRetry, guided }: {
  pallets: LivePallet[]; initialPallet: string; onRetry: () => void; guided: { onApplied: (to?: string) => void };
  staff?: boolean; staffProducts?: unknown; loading?: boolean; error?: boolean;
}) {
  const selected = pallets.find((p) => normalize(p.pallet_code) === normalize(initialPallet));
  const [target, setTarget] = useState<string>();
  const [confirmedFor, setConfirmedFor] = useState("");
  const confirmationId = useId();
  const confirmationInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const guidedAccepted = useRef(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const outstandingTo = useRef<string | null>(null);
  const client = useQueryClient();
  const call = useServerFn(nexusPlace);
  const lookup = useQuery({
    queryKey: ["nexus", "production-pallet", selected?.id],
    queryFn: () => call({ data: { mode: "status", palletId: selected!.id, code: selected!.pallet_code } }) as Promise<Status | { ok: false; message: string }>,
    enabled: !!selected, retry: false, staleTime: 0,
  });
  const location = !lookup.isError && lookup.data?.ok && lookup.data.state === "status" ? lookup.data : null;
  const operation = location?.operation;
  const outstanding = operation && ["prepared", "sending", "uncertain", "review"].includes(operation.state) ? operation : null;
  useEffect(() => { outstandingTo.current = outstanding?.to ?? null; }, [outstanding?.to]);
  const movement = useMutation({
    mutationFn: (data: MovementInput) => call({ data }) as Promise<Operation | { ok: false; message: string }>,
    onSuccess: (result, request) => {
      if (result.ok && result.state === "operation") {
        const outcome = result.operation;
        if (!outcome) return;
        if (outcome.state === "applied") {
          setTarget(undefined); setConfirmedFor(""); setConfirmOpen(false); setNotice(undefined);
          // The parent advances after its green confirmation; refreshing it now would unmount that confirmation.
          guidedAccepted.current = true;
          guided.onApplied(request.mode === "submit" ? (request.to ?? undefined) : (outstandingTo.current ?? undefined));
          return;
        }
        // Floor language for employees; the journal keeps the exact request, so Confirm Placement re-checks it safely.
        setConfirmOpen(false);
        setNotice({
          error: true,
          text: outcome.state === "refused" || outcome.state === "not_applied"
            ? outcome.code === "location_full" ? "That spot is taken. Choose another spot." : "Not placed. Check the pallet and the spot, then try again."
            : outcome.state === "review" ? "Needs a manager. Leave the pallet where it is." : "Not confirmed yet. Leave the pallet there and tap Confirm Placement.",
        });
        return;
      } else if (!result.ok) {
        setConfirmOpen(false);
        setNotice({ error: true, text: "Couldn't place the pallet. Check the spot and try again." });
      }
    },
    onError: () => { setConfirmOpen(false); setNotice({ error: true, text: "No answer yet. Leave the pallet there and tap Confirm Placement." }); },
    onSettled: async (_result, _error, request) => {
      try {
        await Promise.all([
          client.invalidateQueries({ queryKey: ["nexus", "production-pallet", request.palletId] }),
          client.invalidateQueries({ queryKey: ["nexus", "production-warehouse-map"] }),
          guidedAccepted.current ? undefined : onRetry(),
        ]);
      } finally { guidedAccepted.current = false; submitting.current = false; }
    },
  });
  const changeTarget = (code: string) => {
    if (submitting.current) return;
    if (!isPlacedSpot(code)) { setNotice({ error: true, text: "Choose an open numbered position (P-01 to P-66) or staging spot." }); return; }
    setTarget(code); setConfirmedFor(""); setNotice(undefined);
  };
  return (
    <section className="space-y-3" aria-label="Warehouse pallets and locations">
      <ProductionWarehouseMap
        compact
        onSelectPosition={changeTarget}
        selectionLocked={movement.isPending}
        palletPanel={({ code, openForMovement }) => {
          const destination = target === code ? code : undefined;
          const action = location?.current ? "move" : "assign";
          const valid = !!selected && !!location && !location.legacy
            && (!!outstanding || (location.current === PRODUCTION_ZONE && location.currentZoneStatus === "inbound" && isPlacedSpot(destination)))
            && !lookup.isFetching && !movement.isPending
            && (outstanding ? outstanding.state !== "review" : !!destination && !!location.destinations.includes(destination) && !!openForMovement && location.current !== destination);
          const confirmKey = JSON.stringify([selected?.id, location?.current, destination, outstanding?.id]);
          const confirmed = confirmedFor === confirmKey;
          const submit = () => {
            if (!valid || !selected || !location || submitting.current) return;
            if (!confirmed) { confirmationInput.current?.focus(); setNotice({ error: true, text: "Confirm the physical location using the checkbox below." }); return; }
            submitting.current = true; setConfirmedFor(""); setNotice(undefined);
            if (outstanding) movement.mutate({ mode: "retry", palletId: selected.id, code: selected.pallet_code, requestId: outstanding.id, confirmed: true });
            else movement.mutate({ mode: "submit", palletId: selected.id, code: selected.pallet_code, requestId: crypto.randomUUID(), action, from: location.current, to: destination!, confirmation: "destination_clear" });
          };
          const dest = outstanding?.to ?? destination;
          return (
            <section aria-label="Place pallet" className="flex flex-col gap-3 rounded-3xl border border-border bg-card p-4">
              <div className="flex items-center gap-3">
                <span className="rounded-full bg-muted px-3 py-1 font-mono text-lg font-semibold">{selected?.pallet_code ?? initialPallet}</span>
                <span aria-hidden className="text-2xl text-muted-foreground">→</span>
                <span className={cn("rounded-full px-3 py-1 font-mono text-lg font-semibold transition", dest ? "bg-primary text-primary-foreground rcv-pop" : "bg-muted text-muted-foreground")}>{dest ?? "?"}</span>
              </div>
              {selected?.items.length ? <p className="text-muted-foreground">{selected.items.reduce((n, i) => n + i.quantity, 0)} units</p> : null}
              {notice?.error && !confirmOpen ? <p role="alert" className="text-destructive">{notice.text}</p> : null}
              {outstanding && !notice ? (
                <p role="status">{outstanding.state === "review" ? "Needs a manager. Leave the pallet where it is." : `Placement to ${outstanding.to ?? "the spot"} not confirmed yet. Tap Confirm Placement.`}</p>
              ) : null}
              {lookup.isFetching ? <p role="status" className="text-muted-foreground">Checking…</p> : null}
              {!location && !lookup.isFetching ? <Button variant="outline" onClick={() => void lookup.refetch()}>Retry</Button> : null}
              <Button type="button" className="h-16 rounded-2xl text-xl font-semibold" disabled={!valid} onClick={() => { setConfirmedFor(""); setNotice(undefined); setConfirmOpen(true); }}>
                {outstanding ? "Confirm Placement" : "Place Pallet"}
              </Button>
              <Dialog open={confirmOpen} onOpenChange={(v) => { if (!movement.isPending) setConfirmOpen(v); }}>
                <DialogContent className="sm:max-w-md">
                  <DialogHeader>
                    <DialogTitle className="sr-only">Confirm pallet placement</DialogTitle>
                    <DialogDescription className="sr-only">Confirm the destination is clear and the pallet is placed there.</DialogDescription>
                  </DialogHeader>
                  <div className="flex items-center justify-center gap-4 py-2">
                    <span className="rounded-2xl bg-muted px-4 py-3 font-mono text-2xl font-semibold">{selected?.pallet_code}</span>
                    <span aria-hidden className="text-3xl text-muted-foreground">→</span>
                    <span className="rounded-2xl bg-primary px-4 py-3 font-mono text-2xl font-semibold text-primary-foreground ring-4 ring-primary/25">{dest}</span>
                  </div>
                  <label htmlFor={confirmationId} className={cn("flex min-h-16 cursor-pointer items-center gap-3 rounded-2xl border-2 p-4 text-lg font-medium", confirmed && valid ? "border-ok bg-ok/10" : "border-border")}>
                    <input ref={confirmationInput} id={confirmationId} type="checkbox" className="size-7 shrink-0 accent-[var(--ok)]" disabled={!valid}
                      checked={confirmed && valid} onChange={(event) => { setConfirmedFor(event.target.checked ? confirmKey : ""); setNotice(undefined); }} />
                    <span>Spot clear · Pallet placed</span>
                  </label>
                  {notice ? <p role={notice.error ? "alert" : "status"} className={notice.error ? "text-destructive" : ""}>{notice.text}</p> : null}
                  <Button type="button" className="h-16 rounded-2xl text-xl font-semibold" disabled={!valid || !confirmed} onClick={submit}>{movement.isPending ? "Placing…" : "Confirm"}</Button>
                  <Button type="button" variant="ghost" disabled={movement.isPending} onClick={() => setConfirmOpen(false)}>Cancel</Button>
                </DialogContent>
              </Dialog>
            </section>
          );
        }}
      />
    </section>
  );
}
