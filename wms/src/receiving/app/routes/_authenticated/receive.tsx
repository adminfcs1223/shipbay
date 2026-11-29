import { createFileRoute, Link, Navigate, useNavigate } from "@/shims/router";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@/shims/react-start";
import { AlertTriangle, Camera, ChevronLeft, ChevronRight, Ellipsis, Hand, Pause, Printer, RefreshCw, Search, Upload, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ItemPhoto } from "@/components/item-photo";
import { PalletLabel, type LabelData } from "@/components/warehouse/pallet-label";
import { PalletPrintPreview } from "@/components/warehouse/pallet-print-preview";
import { LivePallets } from "@/components/warehouse/live-pallets";
import { PalletArt, PrimaryButton, ProgressHeader, Stepper, Success, SuccessMark, useVisualViewportBox, type StepName } from "@/components/receiving/flow";
import { INSPECT_ART } from "@/components/receiving/inspect-art";
import { PalletBuild } from "@/components/receiving/pallet-build";
import { SignaturePad, SignHint } from "@/components/receiving/signature-pad";
import { nexusRegisterInbound } from "@/lib/nexus/nexus.functions";
import { guidedBookFn, guidedFinalizeFn, guidedFloorFn, guidedSignFn } from "@/lib/receiving/guided.functions";
import { isPlacedSpot } from "@/lib/receiving/guided-rules";
import { fetchGuidedLabelFile, labelFilename } from "@/lib/receiving/guided-label";
import type { Catalog } from "@/lib/domain/item-photo";
import { useStore } from "@/lib/store";
import { arrivalKey, clearArrival, clearCount, countKey, loadArrival, loadCount, saveArrival, saveCount, type ArrivalAttempt } from "@/lib/receiving/guided-drafts";
import { staffPosQuery } from "@/lib/warehouse/workflow-api";
import type { StaffPoRow } from "@/lib/domain/prep";
import { cn } from "@/lib/utils";
import {
  ackLabel, confirmZone, guidedKeys, guidedSessionQuery, guidedSessionsQuery, guidedSkusQuery, guidedTitlesQuery,
  linePreview, lineTotals, palletStage, resumeStepText, pauseSession, poStatus, saveDeliveryInspection, startArrival, guidedClosedQuery, uploadEvidencePhoto, removeUnsavedPhoto,
  type CaseGroup, type EvidenceKind, type FloorObs, type GuidedFloorResult, type GuidedLine, type GuidedPallet, type GuidedSession, type Inspection,
} from "@/lib/receiving/guided-api";

type Search = { session?: string; po?: string; parcel?: string };

export const Route = createFileRoute("/_authenticated/receive")({
  validateSearch: (s: Record<string, unknown>): Search => ({
    ...(typeof s["session"] === "string" ? { session: s["session"] } : {}),
    ...(typeof s["po"] === "string" && s["po"].length <= 200 ? { po: s["po"] } : {}),
    ...(typeof s["parcel"] === "string" && s["parcel"].length <= 200 ? { parcel: s["parcel"] } : {}),
  }),
  head: () => ({
    meta: [
      { title: "Receive — ShipBay WMS" },
      { name: "description", content: "Receive a delivery pallet by pallet." },
      { property: "og:title", content: "Receive — ShipBay WMS" },
      { property: "og:description", content: "Pallet-by-pallet receiving for the ShipBay warehouse." },
    ],
  }),
  component: ReceivePage,
});

const today = () => new Date().toISOString().slice(0, 10);
const errText = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong");
const shipName = (s: { poNumber: string | null; deliveredAt: string }) => s.poNumber || `Shipment ${s.deliveredAt.slice(0, 10)}`;

function ReceivePage() {
  const { role, roleError, dataMode } = useStore();
  const vv = useVisualViewportBox();
  const search = Route.useSearch();
  if (roleError) return <p role="alert" className="p-6">Warehouse access could not be verified.</p>;
  if (role === "pending") return <Navigate to="/join" replace />;
  if (role !== "owner" && role !== "worker") return <p role="status" className="p-6">Checking access…</p>;
  const demo = role === "owner" ? dataMode === true : false;
  const exit = role === "worker" ? ("/floor" as const) : ("/receiving" as const);
  return (
    <main className="fixed inset-x-0 top-0 flex h-dvh flex-col overflow-hidden bg-background pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] pt-[env(safe-area-inset-top)]"
      style={vv ? { height: vv.height, transform: `translateY(${vv.top}px)` } : undefined} data-testid="guided-shell">
      {search.session ? (
        <SessionView id={search.session} demo={demo} exit={exit} />
      ) : (
        <Start demo={demo} exit={exit} initialPo={search.po ?? ""} initialParcel={search.parcel ?? ""} />
      )}
    </main>
  );
}

/** Neutral loading frame inside the receiving shell: no step, no list, no form. */
function ShellSkeleton({ exit }: { exit: "/floor" | "/receiving" }) {
  return (
    <div role="status" aria-label="Opening shipment" className="flex min-h-0 flex-1 flex-col" data-testid="receive-skeleton">
      <div className="flex h-16 items-center justify-end border-b border-border px-4"><ExitLink to={exit} /></div>
      <div className="flex flex-1 flex-col gap-4 p-6">
        <div className="h-10 w-1/3 animate-pulse rounded-xl bg-muted" />
        <div className="h-40 w-full animate-pulse rounded-3xl bg-muted/70" />
      </div>
    </div>
  );
}

function ExitLink({ to }: { to: "/floor" | "/receiving" }) {
  return (
    <Link to={to} search={{}} aria-label="Close receiving" className="grid size-11 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted">
      <X className="size-6" />
    </Link>
  );
}

function useGuidedFloor(demo: boolean, poIds: string[] | null) {
  const read = useServerFn(guidedFloorFn);
  return useQuery({
    queryKey: ["guided", "floor", demo, poIds],
    queryFn: () => read({ data: { poIds } }) as Promise<GuidedFloorResult>,
    enabled: !demo,
    staleTime: 0,
    refetchInterval: 30_000,
    retry: false,
  });
}

/** Blue = done milestone, gray = not yet. */
function Milestones({ items }: { items: { n: number | string; label: string; done: boolean }[] }) {
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-base tabular-nums">
      {items.map((m, i) => (
        <span key={m.label} className="inline-flex items-center gap-1.5">
          {i > 0 ? <ChevronRight className="size-4 text-muted-foreground/60" aria-hidden /> : null}
          <span className={cn("rounded-full px-2.5 py-0.5 font-semibold", m.done ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground")}>{m.n}</span>
          <span className={m.done ? "text-foreground" : "text-muted-foreground"}>{m.label}</span>
        </span>
      ))}
    </p>
  );
}

/* ---------- 01 Arrival: choose the shipment, count the pallets ---------- */

function Start({ demo, exit, initialPo, initialParcel }: { demo: boolean; exit: "/floor" | "/receiving"; initialPo: string; initialParcel: string }) {
  const sessions = useQuery(guidedSessionsQuery(demo));
  const pos = useQuery(staffPosQuery(demo));
  const floor = useGuidedFloor(demo, null);
  const [poId, setPoId] = useState(initialPo);
  const [q, setQ] = useState("");
  const placedBy = new Map<string, number>();
  if (floor.data?.ok) for (const p of floor.data.pallets) if (p.counted && p.labelled && isPlacedSpot(p.location)) placedBy.set(p.deliveryId, (placedBy.get(p.deliveryId) ?? 0) + 1);
  const open = (pos.data ?? []).filter((p) => p.status !== "Received" && p.status !== "Closed");
  const po = open.find((p) => p.poId === poId);
  // Every unsigned guided shipment stays listed (even all-placed or on a Received PO) until its completion is signed.
  const active = (sessions.data ?? []).filter((s) => !s.signed);
  const allPlaced = (s: (typeof active)[number]) => demo ? s.placed >= s.palletCount : !!floor.data?.ok && (placedBy.get(s.id) ?? 0) >= s.palletCount;
  const needle = q.trim().toLowerCase();
  const match = (t: string) => !needle || t.toLowerCase().includes(needle);
  const resumeList = active.filter((x) => match(`${shipName(x)} ${x.supplier ?? ""}`));
  const startList = open.filter((p) => !active.some((x) => x.poId === p.poId)).filter((p) => match(`${p.poNumber} ${p.supplierLabel}`));
  // Each card's step comes from the full session (same authorised read as SessionView) and the fresh Live floor read.
  const details = useQueries({ queries: active.map((x) => ({ ...guidedSessionQuery(x.id), staleTime: 15_000 })) });
  const detailOf = new Map(active.map((x, i) => [x.id, details[i]?.data]));
  const freshFloor = floor.data?.ok && !floor.isError && Date.parse(floor.data.asOf) > Date.now() - 60_000 ? floor.data : null;
  const floorObs: Map<string, FloorObs> | null = freshFloor ? new Map(freshFloor.pallets.map((p) => [p.code, p])) : null;
  const draftOf = (sid: string) => (pid: string): "review" | "draft" | null => {
    const d = loadCount<{ reviewing?: boolean; drafts?: Record<string, { loose?: number; missing?: number; groups?: { cases?: number }[] }> }>(countKey(sid, pid));
    if (!d) return null;
    if (d.reviewing) return "review";
    return Object.values(d.drafts ?? {}).some((v) => (v?.loose ?? 0) > 0 || (v?.missing ?? 0) > 0 || (v?.groups ?? []).some((g) => (g?.cases ?? 0) > 0)) ? "draft" : null;
  };
  const where = (x: (typeof active)[number]) => {
    if (x.poExists === false) return "PO removed · records kept";
    if (x.paused) return "Paused";
    const s = detailOf.get(x.id);
    return (s && resumeStepText(s, s.isDemo ? new Map() : floorObs, draftOf(x.id))) ?? "Tap to see where you left off";
  };
  // Deep link to one PO (calendar / Inbound): never show the shipment list on the way. Wait in a neutral frame,
  // then resume that PO's unfinished session at its exact step, or open its arrival.
  if (poId && poId === initialPo) {
    const mine = (sessions.data ?? []).filter((x) => x.poId === poId && !x.signed);
    const resumeId = initialParcel ? mine.find((x) => x.parcelId === initialParcel)?.id : mine[0]?.id;
    if (sessions.isPending || pos.isPending) return <ShellSkeleton exit={exit} />;
    if (resumeId) return <><ShellSkeleton exit={exit} /><Navigate to="/receive" search={{ session: resumeId }} replace /></>;
    if (!po && !sessions.isError && !pos.isError) return (
      <><ProgressHeader step="Arrival" right={<ExitLink to={exit} />} />
        <section className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
          <p className="text-2xl font-semibold">This shipment isn't open for receiving</p>
          <Button variant="outline" size="lg" onClick={() => setPoId("")}>See all shipments</Button>
        </section></>
    );
  }
  if (po) return <Arrival demo={demo} exit={exit} po={po} initialParcel={initialParcel} onBack={() => setPoId("")} resumable={(sessions.data ?? []).filter((x) => x.poId === po.poId && !x.signed)} />;
  return (
    <>
      <ProgressHeader step="Arrival" right={<ExitLink to={exit} />} />
      <section aria-label="Shipments" className="flex min-h-0 flex-1 flex-col gap-4 p-4 md:p-6">
        <label className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input aria-label="Find shipment" placeholder="Find shipment" value={q} onChange={(e) => setQ(e.target.value)}
            className="h-14 w-full rounded-2xl border border-input bg-muted/40 pl-12 pr-4 text-lg outline-hidden focus:border-primary" />
        </label>
        {pos.isPending || sessions.isPending ? <p role="status" className="text-muted-foreground">Loading…</p> : null}
        {pos.isError ? <p role="alert" className="text-destructive">Shipments could not be loaded.</p> : null}
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto pb-2">
          {resumeList.length ? (
            <section aria-labelledby="continue-h" className="space-y-3">
              <h2 id="continue-h" className="text-xl font-semibold">Continue Receiving</h2>
              <ul className="space-y-3">
                {resumeList.map((x) => {
                  const placed = demo ? x.placed : placedBy.get(x.id) ?? 0;
                  const pct = x.palletCount ? Math.round(((x.counted + placed) / (2 * x.palletCount)) * 100) : 0;
                  return (
                    <li key={x.id}>
                      <Link to="/receive" search={{ session: x.id }} data-testid="continue-card"
                        className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 rounded-2xl border-2 border-primary/40 bg-card p-4 shadow-sm transition active:scale-[0.99]">
                        <div className="min-w-0 space-y-1.5">
                          <p className="truncate text-2xl font-semibold">{shipName(x)}</p>
                          <p className="truncate text-muted-foreground">{x.supplier ? `${x.supplier} · ` : ""}{x.palletCount} pallet{x.palletCount === 1 ? "" : "s"}</p>
                          <p className="font-medium" data-testid="continue-step">{where(x)}</p>
                          <div className="h-2 w-full max-w-md overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Progress" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                            <div className="h-full rounded-full bg-primary/70" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                        <span className="inline-flex h-14 items-center gap-1 rounded-2xl bg-primary px-6 text-lg font-semibold text-primary-foreground">
                          {x.poExists === false ? "Review" : allPlaced(x) ? "Sign to finish" : "Resume"}<ChevronRight className="size-5" />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
          <section aria-labelledby="start-h" className="space-y-3">
            <h2 id="start-h" className="text-xl font-semibold">Start New Shipment</h2>
            <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
              {startList.map((p) => (
                <li key={p.poId}>
                  <button type="button" onClick={() => setPoId(p.poId)} data-testid="start-row"
                    className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-4 p-4 text-left hover:bg-muted/50">
                    <span className="min-w-0">
                      <span className="block truncate text-xl font-semibold">{p.poNumber}</span>
                      <span className="block truncate text-muted-foreground">{p.supplierLabel} · {p.lines.length} product{p.lines.length === 1 ? "" : "s"}</span>
                    </span>
                    <span className="inline-flex h-12 items-center rounded-xl border-2 border-primary px-5 font-semibold text-primary">Start</span>
                  </button>
                </li>
              ))}
              {!pos.isPending && startList.length === 0 ? <li className="p-4 text-muted-foreground">No new shipments to start</li> : null}
            </ul>
          </section>
        </div>
      </section>
    </>
  );
}

function Arrival({ demo, exit, po, initialParcel, onBack, resumable }: {
  demo: boolean; exit: "/floor" | "/receiving"; po: StaffPoRow; initialParcel: string; onBack: () => void;
  resumable: { id: string; deliveredAt: string; palletCount: number; parcelId?: string | null }[];
}) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { user } = useStore();
  const [parcelId, setParcelId] = useState(po.parcels.some((p) => p.id === initialParcel) ? initialParcel : "");
  const [n, setN] = useState(1);
  const storeKey = user ? arrivalKey(user.id, demo, po.poId) : null;
  const [pending, setPending] = useState<ArrivalAttempt | null>(null);
  useEffect(() => { setPending(storeKey ? loadArrival(storeKey) : null); }, [storeKey]);
  const start = useMutation({
    mutationFn: (a: ArrivalAttempt) => startArrival(demo, a.key, { poId: a.poId, parcelId: a.parcelId, palletCount: a.palletCount, note: a.note }),
    onSuccess: (r) => {
      if (storeKey) clearArrival(storeKey);
      setPending(null);
      void qc.invalidateQueries({ queryKey: guidedKeys.sessions(demo) });
      void navigate({ to: "/receive", search: { session: r.deliveryId } });
    },
    onError: (e) => {
      // A definite refusal frees the form; a lost reply keeps the exact attempt for an identical replay.
      const code = (e as { code?: string }).code;
      if (code && storeKey) { clearArrival(storeKey); setPending(null); }
    },
  });
  const submit = () => {
    if (!storeKey) return;
    const a: ArrivalAttempt = pending ?? { key: `arrival-${crypto.randomUUID()}`, poId: po.poId, parcelId: parcelId || null, palletCount: n, note: "" };
    saveArrival(storeKey, a);
    setPending(a);
    start.mutate(a);
  };
  // An unfinished shipment for this PO resumes at its saved step instead of asking for arrival again.
  // A parcel deep link resumes the session for that parcel; without a parcel, the PO's unfinished session.
  const resumeId = initialParcel ? resumable.find((x) => x.parcelId === initialParcel)?.id : resumable[0]?.id;
  useEffect(() => { if (resumeId && !pending) void navigate({ to: "/receive", search: { session: resumeId }, replace: true }); }, [resumeId, pending, navigate]);
  // A saved, unconfirmed attempt is replayed only when the user taps Retry — opening this screen never creates pallets.
  const closed = useQuery(guidedClosedQuery(demo, po.poId));
  return (
    <>
      <ProgressHeader step="Arrival" right={<ExitLink to={exit} />} />
      <section className="flex min-h-0 flex-1 flex-col items-center gap-5 overflow-hidden p-4 md:p-6">
        <div className="flex w-full items-center gap-2">
          <Button variant="ghost" size="icon" className="size-11" aria-label="Back to shipments" onClick={onBack}><ChevronLeft className="size-6" /></Button>
          <p className="min-w-0 truncate text-xl font-semibold">{po.poNumber}</p>
          {resumable.length ? (
            <Link to="/receive" search={{ session: (resumable.find((x) => x.parcelId === initialParcel) ?? resumable[0])!.id }} className="ml-auto rounded-full bg-accent px-4 py-2 font-semibold text-accent-foreground">Continue</Link>
          ) : null}
        </div>
        {po.parcels.length ? (
          <div className="flex max-w-full gap-2 overflow-x-auto" role="radiogroup" aria-label="Parcel">
            {[{ id: "", label: "Freight" }, ...po.parcels.map((p) => ({ id: p.id, label: `${p.carrier} ${p.tracking.slice(-6)}` }))].map((o) => (
              <button key={o.id || "freight"} type="button" role="radio" aria-checked={parcelId === o.id} onClick={() => setParcelId(o.id)}
                className={cn("shrink-0 rounded-full border-2 px-4 py-2 font-medium", parcelId === o.id ? "border-primary bg-primary text-primary-foreground" : "border-border")}>{o.label}</button>
            ))}
          </div>
        ) : null}
        <div className="flex min-h-0 w-full flex-1 flex-col items-center justify-center gap-6">
          <h2 className="text-3xl font-semibold">How many pallets arrived?</h2>
          <div className="flex max-h-48 min-h-0 flex-wrap items-end justify-center gap-2" aria-hidden>
            {Array.from({ length: Math.min(n, 12) }, (_, i) => <PalletArt key={i} tone="primary" className={cn("rcv-fade", n > 6 ? "w-16" : "w-24")} />)}
            {n > 12 ? <span className="self-center text-2xl font-semibold text-muted-foreground">+{n - 12}</span> : null}
          </div>
          <Stepper value={n} onChange={setN} min={1} max={50} label="Pallets" />
          <p className="text-2xl font-semibold">Pallets</p>
        </div>
        {start.isError && !pending ? <p role="alert" className="text-lg text-destructive">{errText(start.error)}</p> : null}
        {pending ? (
          <div role="status" className="w-full max-w-xl space-y-2 rounded-2xl border-2 border-warn bg-warn/10 p-4 text-center">
            <p className="text-lg font-semibold">Not confirmed yet</p>
            <PrimaryButton disabled={start.isPending} onClick={() => start.mutate(pending)}>{start.isPending ? "Checking…" : "Retry"}</PrimaryButton>
          </div>
        ) : (
          <>
            {closed.data && closed.data.closed > 0 ? (
              <p role="note" data-testid="closed-notice" className="w-full max-w-xl rounded-2xl border border-border bg-muted/40 p-3 text-center">
                An earlier receiving for this PO was cancelled. Record a new arrival only if pallets physically arrived.
              </p>
            ) : null}
            <PrimaryButton className="max-w-xl" disabled={start.isPending || !storeKey || resumable.some((x) => (x.parcelId ?? "") === parcelId)} onClick={submit}>{start.isPending ? "Saving…" : `Record Arrival · ${n} new pallet${n === 1 ? "" : "s"}`}</PrimaryButton>
          </>
        )}
      </section>
    </>
  );
}

/** Owner-only link from a closed shipment to Pallets & Reconciliation → History. Never offers a new arrival. */
function CancelledHistoryLink() {
  const { role } = useStore();
  return role === "owner" ? <Button variant="link" asChild><Link to="/receiving" search={{}} hash="corrections-history" data-testid="view-history">View History</Link></Button> : null;
}

/* ---------- Session ---------- */

function SessionView({ id, demo, exit }: { id: string; demo: boolean; exit: "/floor" | "/receiving" }) {
  const qc = useQueryClient();
  const q = useQuery(guidedSessionQuery(id));
  const pos = useQuery(staffPosQuery(demo));
  const sessions = useQuery(guidedSessionsQuery(demo));
  const floor = useGuidedFloor(demo, q.data ? [q.data.poId] : null);
  const set = (s: GuidedSession) => { qc.setQueryData(guidedKeys.session(id), s); void q.refetch(); };
  const refresh = () => Promise.all([q.refetch(), floor.refetch()]);
  const [transition, setTransition] = useState<string | null>(null);
  const lastPallet = useRef<string | null>(null);
  const s = q.data;
  const verified = s && !s.isDemo && !floor.isError && floor.data?.ok && Date.parse(floor.data.asOf) > Date.now() - 60_000 ? floor.data : null;
  const obs: Map<string, FloorObs> | null = !s ? null : s.isDemo ? new Map() : verified ? new Map(verified.pallets.map((p) => [p.code, p])) : null;
  const stageOf = (p: GuidedPallet) => palletStage(p, !!s?.isDemo, obs?.get(p.code));
  const current = s?.pallets.find((p) => stageOf(p) !== "done");
  // A save refused because an administrator closed the shipment re-reads it, so this tab switches to "Receiving Cancelled".
  useEffect(() => qc.getMutationCache().subscribe((e) => {
    const err = e.mutation?.state.error;
    if (err instanceof Error && err.message.includes("Receiving Cancelled")) void qc.invalidateQueries({ queryKey: guidedKeys.session(id) });
  }), [qc, id]);
  useEffect(() => {
    if (!current) return;
    if (lastPallet.current && lastPallet.current !== current.id && current.position > 1) setTransition(current.code);
    lastPallet.current = current.id;
  }, [current]);
  if (q.isPending) return <ShellSkeleton exit={exit} />;
  if (q.isError || !s) return <><ProgressHeader step="Arrival" right={<ExitLink to={exit} />} /><p role="alert" className="p-6">{errText(q.error)} <Button variant="link" onClick={() => void q.refetch()}>Retry</Button></p></>;
  if (s.isDemo !== demo) return <p role="alert" className="p-6">This shipment belongs to the other mode (Demo/Live).</p>;
  if (s.cancelled) return <><ProgressHeader step="Arrival" right={<ExitLink to={exit} />} />
    <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center" data-testid="receiving-cancelled">
      <h2 className="text-2xl font-semibold">Receiving Cancelled</h2>
      <p className="text-lg text-muted-foreground">This shipment was closed by an administrator.</p>
      <Button asChild size="lg"><Link to={exit}>Back to Receiving</Link></Button>
      <CancelledHistoryLink />
    </div></>;
  // Until the fresh floor read answers, the step is unknown: wait in the neutral frame rather than flash Register/Arrival.
  if (!s.isDemo && floor.isPending && s.zoneConfirmedAt && !s.pausedAt && s.poExists !== false) return <ShellSkeleton exit={exit} />;
  const poRow = pos.data?.find((p) => p.poId === s.poId);
  const processedParcelIds = new Set((sessions.data ?? []).filter((d) => d.poId === s.poId && (s.isDemo ? d.placed === d.palletCount : verified && verified.pallets.filter((p) => p.deliveryId === d.id && p.counted && p.labelled && isPlacedSpot(p.location)).length === d.palletCount)).map((d) => d.parcelId));
  const expectedParcels = s.finalReceiving ? 0 : (poRow?.parcels ?? []).filter((p) => p.id !== s.parcelId && p.status !== "arrived" && !processedParcelIds.has(p.id)).length;
  const wholePo = poStatus(s, s.isDemo ? [] : verified ? verified.pallets.filter((p) => p.poId === s.poId) : null, expectedParcels);
  const needsRegister = !s.isDemo && s.pallets.some((p) => !p.nexusLocation && !obs?.get(p.code)?.location);
  const stage = current ? stageOf(current) : "done";
  const step: StepName = !s.zoneConfirmedAt || needsRegister ? "Arrival" : !current ? "Complete"
    : stage === "inspect" ? "Inspect" : stage === "count" ? "Count" : stage === "label" ? "Label" : stage === "locate" ? "Place" : "Arrival";
  const header = (
    <ProgressHeader step={step} right={<div className="flex items-center gap-1">{s.poExists !== false && !s.pausedAt ? <PauseButton s={s} onSaved={set} /> : null}<ExitLink to={exit} /></div>} />
  );
  let body: React.ReactNode;
  if (s.poExists === false) body = <ArchivedShipment s={s} />;
  else if (s.pausedAt) body = <Paused s={s} onSaved={set} />;
  else if (!s.zoneConfirmedAt) body = <ZoneStep s={s} onSaved={set} />;
  else if (needsRegister) body = <RegisterStep s={s} onDone={() => void refresh()} />;
  else if (!s.isDemo && floor.isPending) body = <div role="status" aria-label="Checking pallet positions" className="flex flex-1 flex-col gap-4 p-6"><div className="h-40 w-full animate-pulse rounded-3xl bg-muted/70" /></div>;
  else if (current) body = <PalletStep key={current.id + stage} s={s} p={current} stage={stage} onSaved={set} onRefresh={() => void refresh()} />;
  else body = <CompletionStep s={s} wholePo={wholePo} exit={exit} onSaved={set} />;
  return (
    <>
      {header}
      {!s.isDemo && floor.data && !floor.data.ok ? (
        <p role="alert" className="no-print flex items-center gap-2 bg-destructive/10 px-4 py-2 text-destructive">
          <AlertTriangle className="size-5 shrink-0" /> Locations unavailable
          <Button variant="ghost" size="sm" onClick={() => void floor.refetch()}><RefreshCw className="mr-1 size-4" />Retry</Button>
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col">{body}</div>
      {transition ? <Success title={`Next Pallet: ${transition}`} ms={1300} onDone={() => setTransition(null)} /> : null}
    </>
  );
}

function PauseButton({ s, onSaved }: { s: GuidedSession; onSaved: (s: GuidedSession) => void }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const m = useMutation({ mutationFn: (n: string) => pauseSession(s.id, n), onSuccess: (r) => { onSaved(r); setOpen(false); setNote(""); } });
  return (
    <>
      <Button variant="ghost" size="icon" className="size-11 rounded-full" aria-label="Pause or report issue" onClick={() => setOpen(true)}><Pause className="size-6" /></Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Pause · Report Issue</DialogTitle><DialogDescription className="sr-only">Describe the problem to pause receiving.</DialogDescription></DialogHeader>
          <Textarea aria-label="What is the problem?" placeholder="What happened?" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} className="min-h-28 text-lg" />
          {m.isError ? <p role="alert" className="text-destructive">{errText(m.error)}</p> : null}
          <PrimaryButton tone="danger" disabled={!note.trim() || m.isPending} onClick={() => m.mutate(note)}>Pause</PrimaryButton>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Paused({ s, onSaved }: { s: GuidedSession; onSaved: (s: GuidedSession) => void }) {
  const m = useMutation({ mutationFn: () => pauseSession(s.id, ""), onSuccess: onSaved });
  return (
    <section role="status" className="flex flex-1 flex-col items-center justify-center gap-5 p-6 text-center">
      <span className="grid size-24 place-items-center rounded-full bg-warn/15 text-warn"><Pause className="size-12" /></span>
      <p className="text-3xl font-semibold">Paused</p>
      <p className="max-w-lg text-lg text-muted-foreground">{s.pausedNote}</p>
      {m.isError ? <p role="alert" className="text-destructive">{errText(m.error)}</p> : null}
      <PrimaryButton className="max-w-md" disabled={m.isPending} onClick={() => m.mutate()}>Resume</PrimaryButton>
    </section>
  );
}

/** Receiving / Outbound floor zone with the arrived pallets drawn inside the yellow lines. */
function ZoneStep({ s, onSaved }: { s: GuidedSession; onSaved: (s: GuidedSession) => void }) {
  const m = useMutation({ mutationFn: () => confirmZone(s.id), onSuccess: onSaved });
  return (
    <section className="flex flex-1 flex-col items-center justify-center gap-6 p-4 md:p-6">
      <div className="text-center">
        <h2 className="text-3xl font-semibold">Move Pallets to Receiving</h2>
        <p className="mt-1 text-lg text-muted-foreground">Move every pallet inside the yellow lines, then tap below.</p>
      </div>
      <div className="relative w-full max-w-2xl rounded-3xl border-[6px] border-dashed border-warn bg-warn/5 p-6 pt-10">
        <span className="absolute left-1/2 top-2 -translate-x-1/2 rounded-full bg-warn px-3 py-0.5 text-sm font-bold tracking-wider text-foreground">RECEIVING / OUTBOUND</span>
        <div className="flex flex-wrap items-end justify-center gap-3">
          {s.pallets.map((p) => (
            <figure key={p.id} className="flex flex-col items-center">
              <PalletArt tone="primary" className={s.pallets.length > 6 ? "w-16" : "w-24"} />
              <figcaption className="font-mono text-sm text-muted-foreground">{p.code}</figcaption>
            </figure>
          ))}
        </div>
      </div>
      {m.isError ? <p role="alert" className="text-lg text-destructive">{errText(m.error)}</p> : null}
      <PrimaryButton className="max-w-xl" disabled={m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Pallets Moved to Receiving"}</PrimaryButton>
    </section>
  );
}

/** Registers each pallet once (journaled per pallet). Success shows only when every registration is confirmed. */
function RegisterStep({ s, onDone }: { s: GuidedSession; onDone: () => void }) {
  const register = useServerFn(nexusRegisterInbound);
  const [problems, setProblems] = useState<string[]>([]);
  const [running, setRunning] = useState(false);
  const [ok, setOk] = useState(false);
  const started = useRef(false);
  const run = async () => {
    setRunning(true);
    const bad: string[] = [];
    for (const p of s.pallets.filter((x) => !x.nexusLocation)) {
      try {
        const r = await register({ data: { sessionPalletId: p.id } });
        if (!r.ok || ("state" in r && r.state === "operation" && r.operation?.state !== "applied")) bad.push(p.code);
      } catch { bad.push(p.code); }
    }
    setProblems(bad);
    setRunning(false);
    if (bad.length === 0) setOk(true); else onDone();
  };
  useEffect(() => {
    if (!started.current) { started.current = true; void run(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (ok) return <Success title="Pallets Registered" onDone={onDone} />;
  return (
    <section className="flex flex-1 flex-col items-center justify-center gap-6 p-6 text-center">
      {problems.length ? (
        <>
          <span className="grid size-24 place-items-center rounded-full bg-destructive/10 text-destructive"><AlertTriangle className="size-12" /></span>
          <p role="alert" className="text-2xl font-semibold">Not registered: <span className="font-mono">{problems.join(", ")}</span></p>
          <PrimaryButton className="max-w-md" disabled={running} onClick={() => void run()}>{running ? "Checking…" : "Retry"}</PrimaryButton>
        </>
      ) : (
        <><RefreshCw className="size-14 animate-spin text-primary motion-reduce:animate-none" aria-hidden /><p role="status" className="text-2xl font-semibold">Registering…</p></>
      )}
    </section>
  );
}

/* ---------- One pallet ---------- */

function PalletStep({ s, p, stage, onSaved, onRefresh }: {
  s: GuidedSession; p: GuidedPallet; stage: ReturnType<typeof palletStage>; onSaved: (s: GuidedSession) => void; onRefresh: () => void;
}) {
  if (stage === "inspect") return <InspectStep s={s} p={p} onSaved={onSaved} />;
  if (stage === "count") return <CountStep s={s} p={p} onSaved={onSaved} />;
  if (stage === "label") return <LabelStep s={s} p={p} onSaved={onSaved} />;
  if (stage === "locate") return <LocateStep s={s} p={p} onApplied={onRefresh} />;
  return null;
}

function PalletChip({ p, of }: { p: GuidedPallet; of: number }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-full bg-muted px-3 py-1 text-base">
      <span className="font-mono font-semibold">{p.code}</span>
      <span className="tabular-nums text-muted-foreground">{p.position}/{of}</span>
    </span>
  );
}

/** Which physical pallet is in hand: ID + sequence, with a quieter "Now working on" note beside it. */
function PalletTag({ p, of, className }: { p: GuidedPallet; of: number; className?: string }) {
  return (
    <div className={cn("flex shrink-0 flex-col items-end gap-1 text-right", className)} data-testid="pallet-tag">
      <span className="inline-flex items-center gap-2 rounded-xl border-2 border-primary/40 bg-accent px-3 py-1">
        <span className="font-mono text-lg font-semibold">{p.code}</span>
        <span className="tabular-nums text-muted-foreground">· {p.position}/{of}</span>
      </span>
      <span className="text-sm text-muted-foreground">Now working on pallet {p.position}/{of}</span>
    </div>
  );
}

/** Camera first; upload when the camera is unavailable. Reports each saved photo. */
function PhotoCapture({ s, p, lineId, kind, count, onSaved, onRemoved, big = false }: { s: GuidedSession; p: GuidedPallet; lineId: string | null; kind: EvidenceKind; count: number; onSaved: () => void; onRemoved?: () => void; big?: boolean }) {
  const [busy, setBusy] = useState(0);
  const [err, setErr] = useState("");
  const [removing, setRemoving] = useState(false);
  const removeLast = async () => {
    setErr(""); setRemoving(true);
    try { await removeUnsavedPhoto(p.id, lineId, kind); onRemoved?.(); } catch (e) { setErr(errText(e)); } finally { setRemoving(false); }
  };
  const onFiles = async (files: FileList | null) => {
    setErr("");
    for (const f of Array.from(files ?? [])) {
      setBusy((n) => n + 1);
      try { await uploadEvidencePhoto(s, p.id, f, lineId, kind); onSaved(); } catch (e) { setErr(errText(e)); } finally { setBusy((n) => n - 1); }
    }
  };
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex items-center gap-3">
        <label className={cn("relative inline-flex cursor-pointer items-center justify-center gap-3 rounded-2xl font-semibold transition-transform active:scale-95",
          count > 0 ? "bg-ok/15 text-ok" : "bg-primary text-primary-foreground", big ? "h-24 px-10 text-2xl" : "h-16 px-6 text-xl")}>
          <Camera className={big ? "size-10" : "size-7"} /> {busy ? "Saving…" : count > 0 ? `${count} Photo${count > 1 ? "s" : ""}` : "Photo"}
          <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="sr-only" aria-label="Take photo" onChange={(e) => { void onFiles(e.target.files); e.target.value = ""; }} />
        </label>
        <label className="inline-flex size-16 cursor-pointer items-center justify-center rounded-2xl border-2 border-border text-muted-foreground" title="Upload photo">
          <Upload className="size-7" /><span className="sr-only">Upload photo</span>
          <input type="file" accept="image/jpeg,image/png,image/webp" multiple className="sr-only" onChange={(e) => { void onFiles(e.target.files); e.target.value = ""; }} />
        </label>
      </div>
      {onRemoved && count > 0 && !p.countedAt ? (
        <button type="button" className="text-muted-foreground underline disabled:opacity-50" disabled={removing || busy > 0} onClick={() => void removeLast()}>
          {removing ? "Removing…" : "Remove last photo"}
        </button>
      ) : null}
      {err ? <p role="alert" className="text-destructive">{err}</p> : null}
    </div>
  );
}

const CHECKS: [keyof typeof INSPECT_ART, string][] = [
  ["brokenPallet", "Broken pallet"], ["crushed", "Crushed load"], ["damagedCases", "Damaged cases"],
  ["brokenWrap", "Broken wrap"], ["water", "Water damage"], ["exposed", "Exposed products"],
];
const evidenceCount = (s: GuidedSession, sp: string, lineId: string | null, kind: EvidenceKind) =>
  (s.evidence ?? []).filter((e) => e.spId === sp && (e.lineId ?? null) === lineId && e.kind === kind).reduce((n, e) => n + e.count, 0);

/** Arrival-condition check, once for every pallet that arrived together (0025). Product damage is counted later. */
function InspectStep({ s, p, onSaved }: { s: GuidedSession; p: GuidedPallet; onSaved: (s: GuidedSession) => void }) {
  const left = s.pallets.filter((x) => !x.inspectedAt && !x.countedAt);
  const [v, setV] = useState<Record<string, boolean>>({});
  const [photos, setPhotos] = useState(() => s.pallets.reduce((n, x) => n + evidenceCount(s, x.id, null, "inspection"), 0));
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [which, setWhich] = useState<string[]>([]);
  const [done, setDone] = useState<GuidedSession | null>(null);
  const issue = CHECKS.some(([k]) => v[k]);
  const m = useMutation({
    mutationFn: () => saveDeliveryInspection(s.id, { ...(Object.fromEntries(CHECKS.map(([k]) => [k, !!v[k]])) as unknown as Pick<Inspection, "brokenPallet" | "crushed" | "damagedCases" | "brokenWrap" | "water" | "exposed">), note, ...(issue && which.length ? { pallets: which } : {}) }),
    onSuccess: (r) => (issue ? setDone(r) : onSaved(r)),
  });
  if (done) return <Success title="Damage Saved" onDone={() => onSaved(done)} />;
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-4 p-4 md:p-6">
      <div className="text-center">
        <h2 className="text-3xl font-semibold" data-testid="inspect-title">Inspect All {left.length} Pallet{left.length === 1 ? "" : "s"}</h2>
        <p className="text-lg text-muted-foreground">Check the whole delivery as it arrived. Tap anything you see.</p>
      </div>
      <div className={cn("grid min-h-0 flex-1 auto-rows-fr gap-3", issue ? "grid-cols-3 sm:grid-cols-6" : "grid-cols-2 sm:grid-cols-3")}>
        {CHECKS.map(([k, label]) => (
          <button key={k} type="button" aria-pressed={!!v[k]} onClick={() => setV({ ...v, [k]: !v[k] })}
            className={cn("flex min-h-0 flex-col items-center justify-center gap-2 rounded-3xl border-2 p-3 text-lg font-semibold transition active:scale-95",
              v[k] ? "border-destructive bg-destructive/10 text-destructive" : "border-border bg-card text-foreground")}>
            <span className={cn("text-primary [&_svg]:size-24", issue && "[&_svg]:size-10", v[k] && "text-destructive")}>{INSPECT_ART[k]}</span>
            <span className={cn("text-center leading-tight", issue && "text-sm")}>{label}</span>
          </button>
        ))}
      </div>
      {issue ? (
        <div className="flex flex-col items-center gap-3 rcv-fade">
          <PhotoCapture s={s} p={p} lineId={null} kind="inspection" count={photos} onSaved={() => setPhotos((n) => n + 1)} onRemoved={() => setPhotos((n) => Math.max(0, n - 1))} big />
          {left.length > 1 ? (
            <div className="flex flex-wrap items-center justify-center gap-2" role="group" aria-label="Which pallet? (optional)">
              <span className="text-muted-foreground">Which pallet? (optional)</span>
              {left.map((x) => (
                <button key={x.id} type="button" aria-pressed={which.includes(x.code)} onClick={() => setWhich((w) => (w.includes(x.code) ? w.filter((c) => c !== x.code) : [...w, x.code]))}
                  className={cn("rounded-full border-2 px-3 py-1 font-mono", which.includes(x.code) ? "border-destructive bg-destructive/10 text-destructive" : "border-border")}>{x.code}</button>
              ))}
            </div>
          ) : null}
          {noteOpen ? <Textarea aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} className="max-w-xl text-lg" />
            : <button type="button" className="text-muted-foreground underline" onClick={() => setNoteOpen(true)}>Note</button>}
        </div>
      ) : null}
      {m.isError ? <p role="alert" className="text-center text-lg text-destructive">{errText(m.error)}</p> : null}
      {issue ? (
        <PrimaryButton tone="danger" disabled={m.isPending || photos === 0} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Save Damage"}</PrimaryButton>
      ) : (
        <PrimaryButton tone="ok" disabled={m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "No Damage"}</PrimaryButton>
      )}
    </section>
  );
}

/* ---------- 03 Count: product-led visual counter with Yes/No exception questions ---------- */

type Phase = "count" | "damaged";
// ShipBay: perCaseOk is false only while a product has no case size on file and the employee has not yet confirmed it.
type Draft = { groups: CaseGroup[]; loose: number; damaged: number; missing: number; held: number; advanced: boolean; answered: boolean; damagedAsked?: boolean; perCaseOk?: boolean };
type WrongDraft = { description: string; qty: number };
type CountDraft = { drafts: Record<string, Draft>; wrong: WrongDraft[]; active: string; phase: Phase; reviewing: boolean; after?: "next" | "review" | "count"; note?: string };
const outstanding = (l: GuidedLine) => Math.max(0, l.qtyOrdered - l.qtyReceived - l.qtyDamaged);
/** Saved receiving records only: an expected later delivery is never treated as missing here. */
const savedDone = (l: GuidedLine) => outstanding(l) === 0;

function useLineName(s: GuidedSession) {
  const t = useQuery(guidedTitlesQuery(s.id));
  return (l: GuidedLine) => l.name || t.data?.[l.lineId] || l.itemRef;
}

function CountStep({ s, p, onSaved }: { s: GuidedSession; p: GuidedPallet; onSaved: (s: GuidedSession) => void }) {
  const nameOf = useLineName(s);
  const skus = useQuery(guidedSkusQuery(s.id));
  const skuOf = (l: GuidedLine) => skus.data?.[l.lineId]?.join(" / ") || "";
  const dk = countKey(s.id, p.id);
  const blankLine = (l: GuidedLine): Draft => ({ groups: [{ cases: 0, perCase: Math.max(1, l.casePack || 1) }], loose: 0, damaged: 0, missing: 0, held: 0, advanced: false, answered: false, perCaseOk: (l.casePack || 0) > 0 });
  const [cd, setCd] = useState<CountDraft>(() => {
    const first = s.lines.find((l) => !savedDone(l)) ?? s.lines[0];
    const b: CountDraft = { drafts: Object.fromEntries(s.lines.map((l) => [l.lineId, blankLine(l)])), wrong: [], active: first?.lineId ?? "", phase: "count", reviewing: false };
    const saved = loadCount<Partial<CountDraft> & { phase?: string }>(dk);
    if (!saved || typeof saved.drafts !== "object") return b;
    const drafts = { ...b.drafts };
    for (const [k, v] of Object.entries(saved.drafts ?? {})) if (k in drafts && typeof v?.loose === "number") drafts[k] = { ...drafts[k]!, ...v };
    return { ...b, drafts, wrong: Array.isArray(saved.wrong) ? saved.wrong.filter((w) => typeof w?.qty === "number") : [], active: saved.active && saved.active in drafts ? saved.active : b.active, note: typeof saved.note === "string" ? saved.note.slice(0, 500) : "",
      phase: saved.phase === "damaged" ? "damaged" : "count", reviewing: !!saved.reviewing, ...(saved.after === "next" || saved.after === "review" || saved.after === "count" ? { after: saved.after } : {}) };
  });
  useEffect(() => { saveCount(dk, cd); }, [dk, cd]);
  const [evidence, setEvidence] = useState<Record<string, number>>(() =>
    Object.fromEntries(s.lines.flatMap((l) => (["damaged", "missing", "extra"] as const).map((k) => [`${l.lineId}:${k}`, evidenceCount(s, p.id, l.lineId, k)]))));
  const addPhoto = (key: string, by = 1) => setEvidence((e) => ({ ...e, [key]: Math.max(0, (e[key] ?? 0) + by) }));
  const [saved, setSaved] = useState<GuidedSession | null>(null);
  const [wrongOpen, setWrongOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const palletNote = (cd.note ?? "").trim();
  const noteDialog = (
    <Dialog open={noteOpen} onOpenChange={setNoteOpen}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Pallet note</DialogTitle><DialogDescription>Optional. Saved with this pallet when you press Save Pallet.</DialogDescription></DialogHeader>
        <Textarea aria-label="Pallet note" placeholder="Anything the office should know" value={cd.note ?? ""} maxLength={500}
          onChange={(e) => { const v = e.target.value; setCd((x) => ({ ...x, note: v })); }} className="min-h-28 text-lg" />
        <PrimaryButton onClick={() => setNoteOpen(false)}>Done</PrimaryButton>
      </DialogContent>
    </Dialog>
  );
  const upd = (id: string, d: Partial<Draft>) => setCd((x) => (x.drafts[id] ? { ...x, drafts: { ...x.drafts, [id]: { ...x.drafts[id]!, ...d } } } : x));
  // Any change to what was counted re-opens that product: it must go through the damaged question again before review/save.
  const updCount = (id: string, d: Partial<Draft>) => upd(id, { ...d, answered: false });
  const line = s.lines.find((l) => l.lineId === cd.active) ?? s.lines[0];
  const d = line ? cd.drafts[line.lineId] : undefined;
  const totals = (x: Draft) => lineTotals(x.groups, x.loose, x.missing, x.damaged);
  const evidenceOk = (l: GuidedLine) => {
    const x = cd.drafts[l.lineId]!;
    // Missing units need no photo (nothing to photograph); damaged units and held extras do.
    return (x.damaged < 1 || (evidence[`${l.lineId}:damaged`] ?? 0) > 0) && (x.held < 1 || (evidence[`${l.lineId}:extra`] ?? 0) > 0);
  };
  const entered = s.lines.filter((l) => { const x = cd.drafts[l.lineId]; return x && x.answered && totals(x).nominal > 0; });
  const pending = s.lines.filter((l) => { const x = cd.drafts[l.lineId]; return x && !x.answered && (totals(x).nominal > 0 || x.held > 0); });
  const preview = (l: GuidedLine) => { const x = cd.drafts[l.lineId]!; return linePreview(totals(x), x.held, outstanding(l)); };
  const book = useServerFn(guidedBookFn);
  const m = useMutation({
    mutationFn: async () => {
      const r = await book({ data: {
        sessionPalletId: p.id,
        lines: entered.map((l) => { const x = cd.drafts[l.lineId]!; return { lineId: l.lineId, itemRef: l.itemRef, groups: x.groups.filter((g) => g.cases > 0), loose: x.loose, damaged: x.damaged, missing: x.missing, heldExtra: x.held, note: "" }; }),
        wrong: cd.wrong.filter((w) => w.description.trim() && w.qty > 0).map((w) => ({ description: w.description, qty: w.qty, note: "" })),
        note: palletNote, date: today(),
      } });
      if (!r.ok) throw new Error(r.message);
      return JSON.parse(r.session) as GuidedSession;
    },
    onSuccess: (x) => { clearCount(dk); setSaved(x); },
  });
  if (saved) return <Success title="Pallet Saved" detail={<span className="font-mono">{p.code}</span>} onDone={() => onSaved(saved)} />;
  if (!line || !d) return <p className="p-6">This PO has no products.</p>;
  const t = totals(d);
  const holdPhotos = evidence[`${line.lineId}:extra`] ?? 0;
  const wrongClean = cd.wrong.filter((w) => w.description.trim() && w.qty > 0);
  const wrongPhotos = evidenceCount(s, p.id, null, "wrong") + (evidence["wrong"] ?? 0);
  const others = (l: GuidedLine) => l.lineId !== line.lineId;
  /** Next product to count: outstanding ones first, never the one just finished. */
  const nextTarget = () => s.lines.find((l) => others(l) && !cd.drafts[l.lineId]?.answered && !savedDone(l));
  const goReview = (skip?: string) => {
    const rest = pending.filter((l) => l.lineId !== skip);
    setCd((x) => (rest[0] ? { ...x, active: rest[0].lineId, phase: "damaged", after: "review", reviewing: false } : { ...x, phase: "count", reviewing: true }));
  };
  const goNext = () => { const n = nextTarget(); setCd((x) => (n ? { ...x, active: n.lineId, phase: "count" } : { ...x, phase: "count" })); };
  const needsQuestion = (t.nominal > 0 || d.held > 0) && !d.answered;
  const canLeave = t.valid && (d.held < 1 || holdPhotos > 0) && (d.held <= Math.max(0, t.good)) && (d.perCaseOk !== false || d.groups.every((g) => g.cases < 1));
  const advance = (after: "next" | "review") => {
    if (needsQuestion) { setCd((x) => ({ ...x, phase: "damaged", after })); return; }
    if (after === "next") goNext(); else goReview();
  };
  const finishLine = (patch: Partial<Draft>) => {
    upd(line.lineId, { ...patch, answered: true });
    if (cd.after === "count") setCd((x) => ({ ...x, phase: "count" }));
    else if (cd.after === "next" && nextTarget()) goNext(); else goReview(line.lineId);
  };
  const anything = entered.length > 0 || pending.length > 0 || wrongClean.length > 0;

  if (cd.reviewing && pending.length === 0) {
    const ready = (entered.length > 0 || wrongClean.length > 0) && entered.every((l) => preview(l).valid && evidenceOk(l));
    return (
      <section className="flex min-h-0 flex-1 flex-col gap-4 p-4 md:p-6">
        <div className="flex items-center gap-3"><PalletChip p={p} of={s.pallets.length} />{ready ? <span className="ml-auto inline-flex items-center gap-1 font-semibold text-ok"><SuccessMark size={28} /> Ready</span> : null}</div>
        <ul className="min-h-0 flex-1 space-y-3 overflow-y-auto">
          {entered.map((l) => {
            const x = cd.drafts[l.lineId]!; const pv = preview(l); const over = pv.overPoGood + pv.overPoDamaged;
            return (
              <li key={l.lineId} className="flex items-center gap-4 rounded-3xl border border-border bg-card p-4">
                <ItemPhoto asin={l.asin} imageUrl={l.imageUrl} name={nameOf(l)} size="lg" className="size-20 shrink-0" />
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-lg font-semibold">{nameOf(l)}</p>
                  <div className="mt-1 flex flex-wrap gap-2 text-sm font-semibold">
                    {x.damaged ? <span className="rounded-full bg-destructive/10 px-2.5 py-0.5 text-destructive">{x.damaged} damaged</span> : null}
                    {x.missing ? <span className="rounded-full bg-destructive/10 px-2.5 py-0.5 text-destructive">{x.missing} missing</span> : null}
                    {x.held ? <span className="rounded-full bg-warn/15 px-2.5 py-0.5 text-foreground" data-testid="held-badge">{x.held} held</span> : null}
                    {over ? <span className="rounded-full bg-warn/15 px-2.5 py-0.5 text-foreground" data-testid="over-po-badge">{over} over PO · held</span> : null}
                  </div>
                  <details className="mt-1 text-sm">
                    <summary className="cursor-pointer text-muted-foreground">Unit Count Detail</summary>
                    <dl className="mt-1 grid grid-cols-[auto_auto] justify-start gap-x-4 tabular-nums" data-testid="po-detail">
                      <dt>Ordered</dt><dd>{l.qtyOrdered}</dd>
                      <dt>Received before</dt><dd>{l.qtyReceived + l.qtyDamaged}</dd>
                      <dt>Open before</dt><dd>{outstanding(l)}</dd>
                      <dt>Posted now</dt><dd>{pv.sellable} sellable · {pv.damagedPosted} damaged · {pv.missingRecorded} missing</dd>
                      <dt>Open after</dt><dd>{pv.outstandingAfter}</dd>
                    </dl>
                  </details>
                </div>
                <p className="shrink-0 text-right"><span className="block text-4xl font-semibold tabular-nums" data-testid="sellable-units">{pv.sellable}</span><span className="text-muted-foreground">sellable</span></p>
              </li>
            );
          })}
          {wrongClean.map((w, i) => <li key={i} className="rounded-3xl border border-destructive/40 bg-destructive/5 p-4 font-semibold text-destructive">Wrong item · {w.description} × {w.qty}</li>)}
          {palletNote ? (
            <li className="flex items-start gap-3 rounded-3xl border border-border bg-card p-4" data-testid="pallet-note-review">
              <p className="min-w-0 flex-1 whitespace-pre-wrap break-words"><span className="font-semibold">Note · </span>{palletNote}</p>
              <button type="button" className="shrink-0 text-sm font-semibold text-primary underline" onClick={() => setNoteOpen(true)}>Edit</button>
            </li>
          ) : null}
        </ul>
        {noteDialog}
        {m.isError ? <p role="alert" className="text-center text-lg text-destructive">{errText(m.error)}</p> : null}
        <div className="grid grid-cols-[1fr_2fr] gap-3">
          <PrimaryButton className="bg-muted text-foreground" disabled={m.isPending} onClick={() => setCd((x) => ({ ...x, reviewing: false, phase: "count" }))}>Correct</PrimaryButton>
          <PrimaryButton disabled={!ready || m.isPending} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Save Pallet"}</PrimaryButton>
        </div>
      </section>
    );
  }

  const productButton = (l: GuidedLine) => {
    const x = cd.drafts[l.lineId]!; const on = l.lineId === line.lineId;
    return (
      <li key={l.lineId} className="shrink-0">
        <button type="button" aria-current={on || undefined} onClick={() => setCd((c) => ({ ...c, active: l.lineId, phase: "count" }))}
          className={cn("flex w-44 items-center gap-2 rounded-2xl border-2 p-2 text-left transition md:w-full", on ? "border-primary bg-accent" : "border-transparent bg-muted/50")}>
          <ItemPhoto asin={l.asin} imageUrl={l.imageUrl} name={nameOf(l)} size="sm" className="shrink-0" />
          <span className="min-w-0 flex-1"><span className="line-clamp-2 text-sm font-medium">{nameOf(l)}</span><span className="block text-xs tabular-nums text-muted-foreground">{outstanding(l)} left</span></span>
          {x.answered ? <span className="shrink-0 rounded-full bg-primary px-2 text-sm font-semibold tabular-nums text-primary-foreground">{preview(l).sellable}</span> : pending.includes(l) ? <span className="shrink-0 rounded-full bg-warn/20 px-2 text-sm font-semibold" data-testid="unconfirmed">Check</span> : null}
        </button>
      </li>
    );
  };
  const open = s.lines.filter((l) => !savedDone(l));
  const completed = s.lines.filter(savedDone);
  const productList = s.lines.length > 1 ? (
    <nav aria-label="Products" className="flex shrink-0 gap-2 overflow-x-auto pb-1 md:w-56 md:flex-col md:overflow-y-auto md:overflow-x-hidden md:pb-0">
      <ul className="flex gap-2 md:flex-col">{open.map(productButton)}</ul>
      {completed.length ? (
        <details className="shrink-0" open={completed.some((l) => l.lineId === line.lineId)} data-testid="completed-products">
          <summary className="cursor-pointer rounded-xl px-2 py-2 text-sm font-semibold text-muted-foreground">Completed Products ({completed.length})</summary>
          <ul className="flex gap-2 md:flex-col">{completed.map(productButton)}</ul>
        </details>
      ) : null}
    </nav>
  ) : null;

  const damagedQuestion = () => {
    const photos = evidence[`${line.lineId}:damaged`] ?? 0;
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-6 rcv-fade">
        <p className="text-4xl font-semibold">Any Damaged Units?</p>
        {!d.damagedAsked ? (
          <div className="grid w-full max-w-xl grid-cols-2 gap-4">
            <button type="button" onClick={() => upd(line.lineId, { damagedAsked: true })}
              className="h-28 rounded-3xl border-2 border-destructive bg-destructive/10 text-3xl font-semibold text-destructive active:scale-95">Yes</button>
            <button type="button" onClick={() => finishLine({ damaged: 0 })}
              className="h-28 rounded-3xl border-2 border-ok bg-ok/10 text-3xl font-semibold text-ok active:scale-95">No</button>
          </div>
        ) : (
          <>
            <p className="text-lg text-muted-foreground">How many units are damaged? Take a photo.</p>
            <Stepper value={d.damaged} max={Math.max(0, t.physical)} label="Damaged units" onChange={(n) => upd(line.lineId, { damaged: n })} />
            <PhotoCapture s={s} p={p} lineId={line.lineId} kind="damaged" count={photos} onSaved={() => addPhoto(`${line.lineId}:damaged`)} onRemoved={() => addPhoto(`${line.lineId}:damaged`, -1)} big />
            <div className="grid w-full max-w-xl grid-cols-[1fr_2fr] gap-3">
              <PrimaryButton className="bg-muted text-foreground" onClick={() => upd(line.lineId, { damagedAsked: false, damaged: 0 })}>Cancel</PrimaryButton>
              <PrimaryButton disabled={d.damaged < 1 || photos < 1} onClick={() => finishLine({})}>Continue</PrimaryButton>
            </div>
          </>
        )}
        <button type="button" className="text-muted-foreground underline" onClick={() => setCd((x) => ({ ...x, phase: "count" }))}>Back to count</button>
      </div>
    );
  };
  const setGroup = (i: number, g: Partial<CaseGroup>) => updCount(line.lineId, { groups: d.groups.map((x, j) => (j === i ? { ...x, ...g } : x)) });
  const sku = skuOf(line);
  const casesOf = (x: Draft | undefined) => (x?.groups ?? []).reduce((n, g) => n + g.cases, 0);
  const stacks = s.lines.map((l) => ({ id: l.lineId, cases: casesOf(cd.drafts[l.lineId]), active: l.lineId === line.lineId }));
  const recordDamage = () => setCd((x) => ({ ...x, phase: "damaged", after: "count", drafts: { ...x.drafts, [line.lineId]: { ...x.drafts[line.lineId]!, damagedAsked: true } } }));
  const checksLeft = pending.length;

  return (
    <section className="flex min-h-0 flex-1 flex-col gap-3 p-4 md:flex-row md:p-6">
      {productList}
      <div className="flex min-h-0 flex-1 flex-col gap-3">
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-4">
          <ItemPhoto asin={line.asin} imageUrl={line.imageUrl} name={nameOf(line)} size="lg" className="size-20 shrink-0 rounded-2xl md:size-24" />
          <div className="min-w-0">
            <p className="line-clamp-2 text-2xl font-semibold leading-tight" data-testid="product-name">{nameOf(line)}</p>
            <p className="mt-0.5 truncate font-mono text-sm text-muted-foreground">{line.asin || line.itemRef}{sku ? <> · <span data-testid="line-sku">{sku}</span></> : null}{line.supplierItemNo ? <> · Supplier #{line.supplierItemNo}</> : null}</p>
            <p className="mt-1 text-lg tabular-nums" data-testid="expected-line">
              Ordered <b>{line.qtyOrdered}</b> · Counted <b>{line.qtyReceived + line.qtyDamaged}</b> · Remaining <b>{outstanding(line)}</b>
            </p>
          </div>
          <PalletTag p={p} of={s.pallets.length} />
        </div>
        {cd.phase === "count" ? (
          <div className="grid min-h-0 flex-1 content-start gap-3 portrait:grid-rows-[auto_minmax(0,1fr)] landscape:grid-cols-[minmax(0,1fr)_minmax(13rem,18rem)]">
            <div className="order-2 flex min-h-0 flex-col gap-3 overflow-y-auto landscape:order-1">
              {/* One connected card: cases and units per case are two halves of the same calculation. */}
              <div className="rounded-3xl border border-primary/20 bg-primary/5 p-4" data-testid="case-card">
                {d.groups.map((g, i) => (
                  <div key={i} className={cn("flex flex-wrap items-end justify-center gap-x-6 gap-y-3", i > 0 && "mt-3 border-t border-primary/15 pt-3")} data-testid={`case-group-${i}`}>
                    <div className="flex flex-col items-center gap-1">
                      <p className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{i === 0 ? "Cases" : `Cases · size ${i + 1}`}</p>
                      <Stepper value={g.cases} label={i === 0 ? "Number of cases" : `Number of cases, size ${i + 1}`} onChange={(n) => setGroup(i, { cases: n })} />
                    </div>
                    <div className="flex flex-col items-center gap-1">
                      <p className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Units / case</p>
                      <div className="flex items-center gap-1">
                        <Stepper value={g.perCase} min={1} size="md" label={i === 0 ? "Units per case" : `Units per case, size ${i + 1}`} onChange={(n) => { setGroup(i, { perCase: n }); if (i === 0) upd(line.lineId, { perCaseOk: true }); }} />
                        {i > 0 ? <Button variant="ghost" size="icon" aria-label={`Remove case size ${i + 1}`} onClick={() => updCount(line.lineId, { groups: d.groups.filter((_, j) => j !== i) })}><X className="size-5" /></Button> : null}
                      </div>
                      {i === 0 ? ((line.casePack || 0) > 0 || d.perCaseOk ? <p className="text-xs text-muted-foreground">PO: {(line.casePack || 0) > 0 ? line.casePack : "—"}</p>
                        : <button type="button" data-testid="confirm-per-case" className="rounded-full border-2 border-warn bg-background px-3 py-1 text-xs font-semibold" onClick={() => upd(line.lineId, { perCaseOk: true })}>No case size on file · Confirm {g.perCase}</button>) : null}
                    </div>
                  </div>
                ))}
                {d.loose > 0 || d.advanced ? (
                  <div className="mt-3 flex items-center justify-between gap-3 border-t border-primary/15 pt-3">
                    <p className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Loose units</p>
                    <Stepper value={d.loose} size="md" label="Loose units" onChange={(n) => updCount(line.lineId, { loose: n })} />
                  </div>
                ) : null}
                <div className="mt-3 flex flex-wrap items-baseline justify-center gap-x-3 border-t border-primary/15 pt-3" data-testid="unit-total">
                  <span className="text-lg font-medium text-muted-foreground">Total Units</span>
                  <span className="text-5xl font-semibold tabular-nums text-primary" data-testid="received-units">{t.physical}</span>
                  {t.missing ? <span className="text-muted-foreground">({t.nominal} in cases − {t.missing} missing)</span> : null}
                </div>
                <div className="mt-2 flex justify-center">
                  <button type="button" onClick={() => upd(line.lineId, { advanced: !d.advanced })} aria-pressed={d.advanced}
                    className="rounded-full px-3 py-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline">Different Case Size</button>
                </div>
                {d.advanced ? (
                  <div className="flex flex-wrap items-center justify-center gap-3">
                    <button type="button" className="rounded-full border-2 border-dashed border-primary px-4 py-2 font-medium text-primary" onClick={() => updCount(line.lineId, { groups: [...d.groups, { cases: 0, perCase: 1 }] })}>+ Add another case size</button>
                    <div className="flex items-center gap-2"><span className="font-medium" aria-hidden>Hold aside</span><Stepper value={d.held} size="md" label="Units to hold aside" max={Math.max(0, t.good)} onChange={(n) => updCount(line.lineId, { held: n })} /></div>
                  </div>
                ) : null}
              </div>
              {d.held > 0 ? (
                <div className="flex items-center justify-center gap-3" data-testid="hold-evidence">
                  <span className="font-medium">Photo of held units</span>
                  <PhotoCapture s={s} p={p} lineId={line.lineId} kind="extra" count={holdPhotos} onSaved={() => addPhoto(`${line.lineId}:extra`)} onRemoved={() => addPhoto(`${line.lineId}:extra`, -1)} />
                </div>
              ) : null}
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-2xl border border-border bg-card px-4 py-2" data-testid="missing-field">
                <span><span className="block font-semibold">Missing units</span><span className="text-sm text-muted-foreground">Short in the cases · no photo needed</span></span>
                <Stepper value={d.missing} size="md" label="Missing units" max={Math.max(0, t.nominal)} onChange={(n) => updCount(line.lineId, { missing: n })} />
              </div>
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-2xl bg-warn/15 px-4 py-2" data-testid="damage-note">
                <p className="font-medium">Damaged items? Set them aside. Record before finishing.{d.damaged && d.answered ? <span className="ml-2 font-semibold text-destructive">{d.damaged} recorded</span> : null}</p>
                <button type="button" onClick={recordDamage} disabled={t.physical < 1} className="h-11 rounded-xl border-2 border-warn bg-background px-4 font-semibold disabled:opacity-40">Record Damage</button>
              </div>
              {!t.valid ? <p role="alert" className="text-center text-destructive">Missing units can't be more than the units counted.</p> : null}
            </div>
            <PalletBuild code={p.code} stacks={stacks} className="order-1 justify-center landscape:order-2 landscape:self-start kb:hidden" />
          </div>
        ) : damagedQuestion()}
        {cd.phase === "count" ? (
          <div className="flex items-center gap-3">
            <DropdownMenu>
              <DropdownMenuTrigger asChild><button type="button" aria-label="More" className="grid size-16 shrink-0 place-items-center rounded-2xl bg-muted"><Ellipsis className="size-7" /></button></DropdownMenuTrigger>
              <DropdownMenuContent>
                <DropdownMenuItem onSelect={() => setWrongOpen(true)}>Wrong item</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => { upd(line.lineId, { ...blankLine(line), answered: true }); goNext(); }}>Not on this pallet</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setNoteOpen(true)}>{palletNote ? "Edit pallet note" : "Add pallet note"}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {checksLeft ? <span className="shrink-0 rounded-full bg-warn/20 px-3 py-1 text-sm font-semibold" data-testid="damage-checks-left">{checksLeft} damage check{checksLeft === 1 ? "" : "s"} left</span> : null}
            {nextTarget() ? (
              <PrimaryButton className="bg-muted text-foreground" disabled={!canLeave} onClick={() => advance("next")}>Next Product</PrimaryButton>
            ) : null}
            <PrimaryButton disabled={!canLeave || (!anything && t.nominal < 1)} onClick={() => advance("review")}>Complete Pallet</PrimaryButton>
          </div>
        ) : null}
      </div>
      {noteDialog}
      <Dialog open={wrongOpen} onOpenChange={setWrongOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Wrong item</DialogTitle><DialogDescription className="sr-only">Describe the wrong product, count it and take a photo. It is held aside, not stocked.</DialogDescription></DialogHeader>
          <WrongItem s={s} p={p} photos={wrongPhotos} onPhoto={() => addPhoto("wrong")}
            onAdd={(w) => { setCd((x) => ({ ...x, wrong: [...x.wrong, w] })); setWrongOpen(false); }} />
        </DialogContent>
      </Dialog>
    </section>
  );
}

function WrongItem({ s, p, photos, onPhoto, onAdd }: { s: GuidedSession; p: GuidedPallet; photos: number; onPhoto: () => void; onAdd: (w: WrongDraft) => void }) {
  const [desc, setDesc] = useState("");
  const [qty, setQty] = useState(1);
  return (
    <div className="space-y-4">
      <Input aria-label="What is it?" placeholder="What is it?" value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={200} className="h-14 text-lg" />
      <Stepper value={qty} min={1} size="md" label="Wrong units" onChange={setQty} />
      <PhotoCapture s={s} p={p} lineId={null} kind="wrong" count={photos} onSaved={onPhoto} />
      <PrimaryButton disabled={!desc.trim() || photos < 1} onClick={() => onAdd({ description: desc.trim(), qty })}>Add</PrimaryButton>
    </div>
  );
}

/* ---------- 04 Label ---------- */

function labelData(s: GuidedSession, p: GuidedPallet): LabelData {
  return { code: p.code, location: null, poRefs: [s.poNumber ?? s.poId], position: { index: p.position, of: s.pallets.length }, items: p.items, createdAt: p.createdAt };
}

function LabelStep({ s, p, onSaved }: { s: GuidedSession; p: GuidedPallet; onSaved: (s: GuidedSession) => void }) {
  const [printable, setPrintable] = useState<LabelData[] | null>(null);
  // "Printed" = the label PDF was generated and the employee actually opened/saved it; kept per pallet across reloads.
  const printKey = `rcv-printed:${p.id}`;
  const [printed, setPrinted] = useState(false);
  useEffect(() => { try { setPrinted(window.localStorage.getItem(printKey) === "1"); } catch { /* storage off: print again */ } }, [printKey]);
  const markPrinted = () => { setPrinted(true); try { window.localStorage.setItem(printKey, "1"); } catch { /* ignore */ } };
  // Server-built file for exactly the pallets in the open preview (saved ones only); never unlocks Label Attached.
  const saveFile = useCallback(() => {
    const ps = s.pallets.filter((x) => x.countedAt && (printable ?? []).some((l) => l.code === x.code));
    return fetchGuidedLabelFile(s.id, ps.map((x) => x.id), labelFilename(ps.map((x) => x.code)));
  }, [s.id, s.pallets, printable]);
  const [review, setReview] = useState(false);
  const [done, setDone] = useState<GuidedSession | null>(null);
  const nameOf = useLineName(s);
  const m = useMutation({ mutationFn: () => ackLabel(p.id), onSuccess: setDone });
  if (done) return <Success title="Label Attached" detail={<span className="font-mono">{p.code}</span>} onDone={() => onSaved(done)} />;
  return (
    <section className="flex min-h-0 flex-1 flex-col items-center gap-4 p-4 md:p-6">
      <div className="flex w-full items-start justify-between gap-3 no-print">
        <p className="text-lg text-muted-foreground" data-testid="label-hint">{printed ? "Attach the label to the pallet, then confirm." : "Tap Print Label and open the printable label first."}</p>
        <PalletTag p={p} of={s.pallets.length} />
      </div>
      <div className="flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden">
        <div className="origin-center scale-[0.62] rounded-lg shadow-xl ring-1 ring-border sm:scale-[0.72] [@media(min-height:900px)]:scale-90">
          <PalletLabel d={labelData(s, p)} />
        </div>
      </div>
      <div className="grid w-full max-w-2xl grid-cols-[auto_1fr_auto] items-center gap-3 no-print">
        <button type="button" onClick={() => { setPrintable([labelData(s, p)]); }} className="inline-flex h-16 items-center gap-2 rounded-2xl bg-muted px-5 text-lg font-semibold">
          <Printer className="size-6" /> {printed ? "Reprint" : "Print Label"}
        </button>
        <PrimaryButton tone="ok" disabled={!printed || m.isPending} aria-disabled={!printed} title={printed ? undefined : "Print the label first"} onClick={() => m.mutate()}>{m.isPending ? "Saving…" : "Label Attached"}</PrimaryButton>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><button type="button" aria-label="More" className="grid size-16 place-items-center rounded-2xl bg-muted"><Ellipsis className="size-7" /></button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => { setPrintable(s.pallets.filter((x) => x.countedAt).map((x) => labelData(s, x))); }}>Print All Labels</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setReview(true)}>Saved count</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {m.isError ? <p role="alert" className="text-lg text-destructive">{errText(m.error)}</p> : null}
      {printable ? <PalletPrintPreview labels={printable} onClose={() => setPrintable(null)} saveFile={saveFile} onOpened={() => { if (printable.some((x) => x.code === p.code)) markPrinted(); }} /> : null}
      <Dialog open={review} onOpenChange={setReview}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader><DialogTitle className="font-mono">{p.code}</DialogTitle><DialogDescription>Saved · use Pause to report a correction.</DialogDescription></DialogHeader>
          <ul className="divide-y">
            {(p.counts ?? []).map((f) => {
              const l = s.lines.find((x) => x.lineId === f.lineId);
              return (
                <li key={f.lineId} className="py-2">
                  <p className="font-medium">{l ? nameOf(l) : f.lineId}</p>
                  <p className="tabular-nums text-muted-foreground">{f.good} good{f.damaged ? ` · ${f.damaged} damaged` : ""}{f.missing ? ` · ${f.missing} missing` : ""}{f.extra ? ` · ${f.extra} held` : ""}</p>
                </li>
              );
            })}
          </ul>
        </DialogContent>
      </Dialog>
    </section>
  );
}

/* ---------- 05 Place ---------- */

function LocateStep({ s, p, onApplied }: { s: GuidedSession; p: GuidedPallet; onApplied: () => void }) {
  const [placed, setPlaced] = useState<string | null>(null);
  const pallets = useMemo(() => [{ id: p.palletId, pallet_code: p.code, po_number: s.poNumber, created_at: p.createdAt, items: p.items }], [p, s.poNumber]);
  const catalog: Catalog = useMemo(
    () => new Map(s.lines.map((l) => [l.itemRef.toUpperCase(), { asin: l.asin ?? "", name: l.name ?? l.itemRef, imageUrl: l.imageUrl }])),
    [s.lines],
  );
  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-3 md:p-4" data-testid="locate-scroll">
      <div className="flex shrink-0 justify-end pb-2"><PalletTag p={p} of={s.pallets.length} /></div>
      <LivePallets staff initialPallet={p.code} pallets={pallets} staffProducts={catalog} loading={false} error={false} onRetry={onApplied}
        guided={{ onApplied: (to) => setPlaced(to ?? "") }} />
      {placed !== null ? (
        <Success title="Pallet Placed" detail={<span className="font-mono">{p.code} → {placed}</span>} ms={1600} onDone={() => { setPlaced(null); onApplied(); }} />
      ) : null}
    </section>
  );
}

/* ---------- Deleted-PO history ---------- */

function ArchivedShipment({ s }: { s: GuidedSession }) {
  const { role } = useStore();
  const [labels, setLabels] = useState<LabelData[] | null>(null);
  return (
    <section role="alert" className="flex flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
      <p className="text-3xl font-semibold">{shipName(s)}</p>
      <p className="text-lg text-muted-foreground">PO removed · records kept</p>
      <Button variant="outline" className="h-14 text-lg" disabled={!s.pallets.some((p) => p.countedAt)} onClick={() => setLabels(s.pallets.filter((p) => p.countedAt).map((p) => labelData(s, p)))}>Reprint labels</Button>
      {role === "owner" ? <Button variant="link" asChild><Link to="/receiving" search={{}} hash="history">Receipt history</Link></Button> : null}
      {labels ? <PalletPrintPreview labels={labels} onClose={() => setLabels(null)} /> : null}
    </section>
  );
}

/* ---------- 06 Complete: signed acknowledgement ---------- */

function CompletionStep({ s, wholePo, exit, onSaved }: { s: GuidedSession; wholePo: string; exit: "/floor" | "/receiving"; onSaved: (s: GuidedSession) => void }) {
  const { role } = useStore();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const sign = useServerFn(guidedSignFn);
  const [path, setPath] = useState("");
  const [assist, setAssist] = useState(false);
  const [assistNote, setAssistNote] = useState("");
  const [finished, setFinished] = useState(false);
  const key = useMemo(() => `sign-${s.id}-${crypto.randomUUID()}`, [s.id]);
  const discrepancy = s.pallets.some((p) => (p.quarantine ?? []).length || (p.counts ?? []).some((f) => f.damaged > 0 || f.missing > 0));
  const m = useMutation({
    mutationFn: async (method: "drawn" | "staff_assisted") => {
      const r = await sign({ data: { deliveryId: s.id, key, method, signature: method === "drawn" ? path : "", note: method === "staff_assisted" ? assistNote : "" } });
      if (!r.ok) throw new Error(r.message);
    },
    onSuccess: () => { setAssist(false); setFinished(true); void qc.invalidateQueries({ queryKey: guidedKeys.sessions(s.isDemo) }); },
  });
  const leave = () => void navigate({ to: exit, search: {} });
  if (finished) return <Success title="Shipment Complete" detail={shipName(s)} ms={2000} onDone={leave} />;
  return (
    <section className="flex min-h-0 flex-1 flex-col items-center gap-4 p-4 md:p-6">
      <div className="flex items-center gap-4">
        <SuccessMark size={64} />
        <div>
          <p className="text-3xl font-semibold">{shipName(s)}</p>
          <Milestones items={[{ n: s.pallets.length, label: "Counted", done: true }, { n: s.pallets.length, label: s.isDemo ? "Labelled" : "Placed", done: true }]} />
        </div>
      </div>
      {discrepancy ? <p className="flex items-center gap-2 text-muted-foreground"><span className="size-2.5 rounded-full bg-warn" aria-hidden />Discrepancies saved</p> : null}
      {s.signature ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-4">
          <p className="text-2xl font-semibold text-ok">Signed</p>
          <PrimaryButton className="max-w-md" onClick={leave}>Done</PrimaryButton>
        </div>
      ) : (
        <>
          <div className="flex w-full max-w-3xl min-h-0 flex-1 flex-col justify-center gap-2">
            <div className="flex items-center justify-between"><SignHint /><button type="button" onClick={() => setAssist(true)} className="inline-flex items-center gap-1 text-muted-foreground underline"><Hand className="size-4" />Assisted</button></div>
            <SignaturePad onChange={setPath} className="aspect-[3/1] max-h-72 w-full" />
          </div>
          {m.isError ? <p role="alert" className="text-lg text-destructive">{errText(m.error)}</p> : null}
          <PrimaryButton className="max-w-3xl" tone="ok" disabled={!path || m.isPending} onClick={() => m.mutate("drawn")}>{m.isPending ? "Saving…" : "Shipment Completed"}</PrimaryButton>
        </>
      )}
      {role === "owner" && wholePo !== "Fully received" && !s.finalReceiving ? <FinalShortages s={s} onSaved={onSaved} /> : null}
      <Dialog open={assist} onOpenChange={setAssist}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Staff-assisted</DialogTitle><DialogDescription>Who confirmed on your behalf?</DialogDescription></DialogHeader>
          <Input aria-label="Assisted by" value={assistNote} onChange={(e) => setAssistNote(e.target.value)} maxLength={500} className="h-14 text-lg" />
          {m.isError ? <p role="alert" className="text-destructive">{errText(m.error)}</p> : null}
          <PrimaryButton tone="ok" disabled={!assistNote.trim() || m.isPending} onClick={() => m.mutate("staff_assisted")}>Shipment Completed</PrimaryButton>
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** Owner-only administrative action, kept out of the employee's path. */
function FinalShortages({ s, onSaved }: { s: GuidedSession; onSaved: (s: GuidedSession) => void }) {
  const finalize = useServerFn(guidedFinalizeFn);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [note, setNote] = useState("");
  const m = useMutation({ mutationFn: async () => {
    const r = await finalize({ data: { deliveryId: s.id, expected: s.lines.map((l) => ({ lineId: l.lineId, qtyOrdered: l.qtyOrdered, qtyReceived: l.qtyReceived, qtyDamaged: l.qtyDamaged })), note } });
    if (!r.ok) throw new Error(r.message);
    return (JSON.parse(r.result) as { session: GuidedSession }).session;
  }, onSuccess: (x) => { setOpen(false); onSaved(x); } });
  return (
    <>
      <button type="button" className="text-sm text-muted-foreground underline" onClick={() => setOpen(true)}>Record final PO shortages</button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>Final PO shortages</DialogTitle><DialogDescription>Only when no more goods are expected. Never adds stock.</DialogDescription></DialogHeader>
          <label className="flex items-start gap-2"><input type="checkbox" className="size-5" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />No further deliveries are expected for this PO.</label>
          <Textarea aria-label="Final shortage explanation" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
          {m.isError ? <p role="alert" className="text-destructive">{errText(m.error)}</p> : null}
          <Button disabled={!confirm || !note.trim() || m.isPending} onClick={() => m.mutate()}>Record Final Shortages</Button>
        </DialogContent>
      </Dialog>
    </>
  );
}
