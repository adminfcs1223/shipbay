// Souled components/nexus/production-warehouse-map.tsx (export 34fd151). ShipBay adapter: the own-company zone list is ShipBay's
// (Nexus your_pallets); company colours stay as Nexus names them (Souled blue, ShipBay orange).
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@/shims/react-start";
import { DoorOpen, Maximize2, Minus, Plus, RefreshCw, Truck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { checkProductionNexusMovement, productionWarehouseMap } from "@/lib/nexus/production-map.functions";
import { useStore } from "@/lib/store";
import type { ProductionMapData, RecordedPosition } from "@/lib/nexus/production-map";
import type { RegistryLandmark, RegistryMap } from "@/lib/nexus/registry";
import { cn } from "@/lib/utils";

const positionStates = {
  open: { label: "Open", style: "border-slate-400 bg-white text-slate-950" },
  souled: { label: "Souled", style: "border-blue-700 bg-blue-700 text-white" },
  shipbay: { label: "ShipBay", style: "border-orange-700 bg-orange-600 text-slate-950" },
  unknown: { label: "Unknown or unavailable", style: "border-slate-500 bg-slate-300 text-slate-950" },
};

function positionState(position: RecordedPosition | undefined): keyof typeof positionStates {
  if (!position || position.status !== "open") return "unknown";
  if (position.used === 0) return "open";
  if (position.companies.length === 1 && position.companies[0]?.company === "SOULED") return "souled";
  if (position.companies.length === 1 && position.companies[0]?.company === "SHIPBAY") return "shipbay";
  return "unknown";
}

function landmarkLabel(landmark: RegistryLandmark) {
  return /dock/i.test(landmark.key) ? "Receiving dock" : landmark.label;
}

type MapControls = {
  /** Guided placement: map first, no headings, diagnostics or details panel. */
  compact?: boolean;
  onSelectPosition?: (code: string) => void;
  selectionLocked?: boolean;
  palletPanel?: (location: {
    code?: string;
    zonePallets: NonNullable<RecordedPosition["zonePallets"]>;
    zoneOpen: boolean;
    openForMovement?: boolean;
    occupiedBySouled?: boolean;
  }) => ReactNode;
};

export function ProductionMapView({
  data,
  layout = data?.map,
  onSelectPosition,
  selectionLocked,
  palletPanel,
  compact,
}: MapControls & { data?: ProductionMapData; layout?: RegistryMap }) {
  const [selectedCode, setSelectedCode] = useState<string>();
  const detailsId = useId();
  // Compact (guided) view only: uniform zoom of the whole floor. Tiles keep their grid cells; only cell size changes.
  const [zoom, setZoom] = useState(1);
  const floorBox = useRef<HTMLDivElement>(null);
  // Compact (guided): the floor box ends at the bottom of the visible screen (Safari toolbars, keyboard and safe
  // area included), so the lowest rows and staging scroll into view inside the map instead of being clipped.
  const [boxH, setBoxH] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!compact) return;
    const measure = () => {
      const el = floorBox.current;
      if (!el) return;
      const vv = window.visualViewport;
      const bottom = vv ? vv.height + vv.offsetTop : window.innerHeight;
      const shell = el.closest<HTMLElement>("[data-testid=guided-shell]");
      const safe = shell ? parseFloat(getComputedStyle(shell).paddingBottom) || 0 : 0;
      setBoxH(Math.max(220, Math.floor(bottom - el.getBoundingClientRect().top - 16 - safe)));
    };
    measure();
    const vv = window.visualViewport;
    window.addEventListener("resize", measure);
    window.addEventListener("orientationchange", measure);
    vv?.addEventListener("resize", measure);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (floorBox.current?.parentElement) ro?.observe(floorBox.current.parentElement);
    return () => { window.removeEventListener("resize", measure); window.removeEventListener("orientationchange", measure); vv?.removeEventListener("resize", measure); ro?.disconnect(); };
  }, [compact]);
  const selectPosition = (code: string) => {
    if (selectionLocked) return;
    setSelectedCode(code);
    onSelectPosition?.(code);
  };
  if (!layout) return <>{palletPanel?.({ zonePallets: [], zoneOpen: false })}</>;
  const { landmarks, grid, drawn } = layout;
  const topRows = grid.topRows ?? 0;
  const floorEnd = grid.rows + topRows + 2;
  const clampZoom = (z: number) => Math.min(2, Math.max(0.5, Math.round(z * 100) / 100));
  const fit = () => {
    const el = floorBox.current;
    if (!el) return;
    const remPx = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    const needH = ((grid.rows + topRows) * 2.25 + 6) * remPx;
    setZoom(clampZoom(Math.min(el.clientHeight / needH, el.clientWidth / (17 * remPx * Math.max(1, grid.cols / 10)))));
  };
  const z = compact ? zoom : 1;
  const zone = layout.blocks.find((block) => block.location === "RCV-OUT");
  const byCode = new Map(data?.positions.map((position) => [position.code, position] as const));
  const selected = [...drawn, ...layout.unplaced.filter((position) => position.kind === "zone")].find(
    (position) => position.code === selectedCode,
  );
  const record = selected ? byCode.get(selected.code) : undefined;
  const companies =
    selected?.kind === "zone" && record
      ? [
          ...record.companies,
          ...["SOULED", "SHIPBAY"]
            .filter((company) => !record.companies.some((entry) => entry.company === company))
            .map((company) => ({ company, pallets: 0, inbound: 0, outbound: 0 })),
        ]
      : (record?.companies ?? []);
  const edgeDoors = landmarks.filter((landmark) => landmark.edge && /exit|entrance|dock/i.test(landmark.key));
  const wallColumns = (edge: "top" | "bottom") =>
    Array.from({ length: grid.cols }, (_, i) => i + 1).filter(
      (column) => !edgeDoors.some(({ edge: doorEdge, x }) => doorEdge === edge && column >= x[0] && column <= x[1]),
    );
  const positions = [...drawn].sort((a, b) => a.y - b.y || a.x - b.x);

  return (
    <div className="space-y-3" data-testid="production-map-data">
      <ul aria-label="Position colors" className={cn("flex flex-wrap gap-x-5 gap-y-2 text-xs font-medium", compact && "gap-y-1")}>
        {Object.entries(positionStates).map(([key, state]) => (
          <li key={key} className="flex items-center gap-2">
            <span aria-hidden="true" className={cn("size-3 rounded-sm border", state.style)} />
            {state.label}
          </li>
        ))}
      </ul>
      <div className={cn("grid items-start gap-4", compact ? "grid-cols-1 md:grid-cols-[minmax(0,1fr)_20rem]" : "md:grid-cols-[minmax(17rem,27rem)_minmax(0,1fr)]")}>
        <div className="relative min-w-0">
        {compact ? (
          <div role="group" aria-label="Map zoom" className="mb-2 flex justify-end gap-1">
            <button type="button" aria-label="Zoom out" className="grid size-11 place-items-center rounded-lg bg-muted disabled:opacity-40" disabled={zoom <= 0.5} onClick={() => setZoom((v) => clampZoom(v - 0.25))}><Minus className="size-5" /></button>
            <button type="button" aria-label="Fit map" className="grid size-11 place-items-center rounded-lg bg-muted" onClick={fit}><Maximize2 className="size-5" /></button>
            <button type="button" aria-label="Zoom in" className="grid size-11 place-items-center rounded-lg bg-muted disabled:opacity-40" disabled={zoom >= 2} onClick={() => setZoom((v) => clampZoom(v + 0.25))}><Plus className="size-5" /></button>
          </div>
        ) : null}
        <div ref={floorBox} className={cn("overflow-x-auto", compact && "touch-pan-x touch-pan-y overflow-y-auto overscroll-contain")} style={compact && boxH ? { maxHeight: boxH } : undefined} data-testid="production-floor-grid" data-zoom={z}>
          <div
            aria-label="HILLSBOROUGH warehouse floor"
            className="relative isolate grid min-w-[17rem] grid-flow-row border-x-[3px] border-slate-600 bg-slate-100 text-slate-900"
            style={{
              gridTemplateColumns: `repeat(${grid.cols}, minmax(0, 1fr))`,
              gridTemplateRows: `${3 * z}rem repeat(${grid.rows + topRows}, ${2.25 * z}rem) ${3 * z}rem`,
              ...(compact ? { minWidth: `${17 * z}rem` } : {}),
            }}
          >
            {(["top", "bottom"] as const).flatMap((edge) =>
              wallColumns(edge).map((column) => (
                <div
                  key={`${edge}-${column}`}
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none border-slate-600",
                    edge === "top" ? "border-t-[3px]" : "border-b-[3px]",
                  )}
                  style={{ gridColumn: column, gridRow: edge === "top" ? 1 : floorEnd }}
                />
              )),
            )}
            {landmarks.map((landmark) => {
              const dock = /dock/i.test(landmark.key);
              const door = /exit|entrance/i.test(landmark.key);
              return (
                <div
                  key={landmark.key}
                  className={cn(
                    "flex items-center justify-center gap-1 px-1 text-center text-[10px] font-semibold sm:text-xs",
                    landmark.edge === null &&
                      "mx-2 border-x border-dashed border-slate-400 bg-slate-200/60 [writing-mode:vertical-rl]",
                    door && "mx-0.5 border-x-2 border-slate-500 bg-emerald-100 text-emerald-950",
                    dock && "mx-0.5 border-x-2 border-slate-500 bg-sky-100 text-sky-950",
                    /prep/i.test(landmark.key) &&
                      "z-10 mx-1 mb-1 rounded-sm border border-dashed border-violet-400 bg-violet-100 text-violet-950",
                  )}
                  style={{
                    gridColumn: `${landmark.x[0]} / ${landmark.x[1] + 1}`,
                    gridRow: landmark.edge === "top" ? 1 : landmark.edge === "bottom" ? floorEnd : `2 / ${floorEnd}`,
                  }}
                >
                  {dock ? (
                    <Truck aria-hidden="true" className="size-4 shrink-0" />
                  ) : door ? (
                    <DoorOpen aria-hidden="true" className="size-4 shrink-0" />
                  ) : null}
                  {landmarkLabel(landmark)}
                </div>
              );
            })}
            {zone ? (
              <button
                type="button"
                data-code={zone.location}
                aria-pressed={selectedCode === zone.location}
                aria-controls={detailsId}
                onClick={() => zone.location && selectPosition(zone.location)}
                className="z-10 m-1 rounded border-2 border-sky-700 bg-sky-100 p-2 text-center text-xs font-bold uppercase tracking-wide text-sky-950 hover:bg-sky-200 focus-visible:outline focus-visible:outline-2 aria-pressed:ring-2 aria-pressed:ring-sky-800"
                style={{
                  gridColumn: zone.x[0] + " / " + (zone.x[1] + 1),
                  gridRow: zone.y[0] + topRows + 1 + " / " + (zone.y[1] + topRows + 2),
                }}
              >
                {zone.label}
              </button>
            ) : null}
            {positions.map((position) => {
              const state = positionState(byCode.get(position.code));
              const active = selectedCode === position.code;
              return (
                <button
                  type="button"
                  key={position.code}
                  data-code={position.code}
                  data-x={position.x}
                  data-y={position.y}
                  data-state={state}
                  aria-label={`${position.code}, ${positionStates[state].label}`}
                  aria-pressed={active}
                  aria-controls={detailsId}
                  onClick={() => selectPosition(position.code)}
                  className={cn(
                    "z-10 box-border grid place-items-center self-center justify-self-center whitespace-nowrap rounded-sm border font-mono text-[10px] font-semibold shadow-sm hover:ring-2 hover:ring-slate-600 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-slate-900",
                    positionStates[state].style,
                    active && (compact ? "z-20 scale-110 ring-4 ring-primary ring-offset-1 transition-transform" : "ring-2 ring-slate-900 ring-offset-1"),
                    position.kind === "staging"
                      ? "relative top-2 h-9 w-11 border-dashed"
                      : "h-[calc(100%-2px)] w-[calc(100%-4px)]",
                  )}
                  style={{ gridColumn: position.x, gridRow: position.y + topRows + 1 }}
                >
                  {position.code}
                </button>
              );
            })}
          </div>
        </div>
        </div>
        <div className="space-y-3">
          <aside
            hidden={compact}
            id={detailsId}
            aria-label="Position details"
            aria-live="polite"
            className="rounded-md border border-border bg-card p-4 text-sm text-card-foreground"
          >
            {selected ? (
              <>
                <h3 className="font-mono text-base font-semibold">{selected.code}</h3>
                <p className="mt-1">
                  {selected.kind === "zone"
                    ? "Shared receiving / outbound zone"
                    : selected.kind === "staging"
                      ? "Staging position"
                      : "Pallet position"}
                </p>
                {record ? (
                  <dl className="mt-3 space-y-2">
                    <div>
                      <dt className="font-medium">Nexus status</dt>
                      <dd>
                        {record.status === "open"
                          ? selected.kind === "zone"
                            ? "Open"
                            : record.used
                              ? "Occupied"
                              : "Open"
                          : record.status}
                      </dd>
                    </div>
                    <div>
                      <dt className="font-medium">Registered pallets</dt>
                      <dd>{record.used}</dd>
                    </div>
                    {companies.map(({ company, pallets, inbound, outbound }) => (
                      <div key={company}>
                        <dt className="font-medium">
                          {company === "SOULED" ? "Souled" : company === "SHIPBAY" ? "ShipBay" : company}
                        </dt>
                        <dd>
                          {pallets}
                          {selected.kind === "zone"
                            ? " · " + (inbound ?? 0) + " inbound · " + (outbound ?? 0) + " outbound"
                            : ""}
                        </dd>
                      </div>
                    ))}
                    {record.zonePallets && !palletPanel ? (
                      <div>
                        <dt className="font-medium">ShipBay pallets</dt>
                        <dd>
                          {record.zonePallets.length ? (
                            <ul className="mt-1 space-y-1">
                              {record.zonePallets.map((pallet) => (
                                <li key={pallet.pallet}>
                                  <span className="font-mono">{pallet.pallet}</span> · {pallet.status}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            "No ShipBay pallets in the zone"
                          )}
                        </dd>
                      </div>
                    ) : null}
                    <div>
                      <dt className="font-medium">Last recorded update</dt>
                      <dd>{new Date(record.updatedAt).toLocaleString()}</dd>
                    </div>
                  </dl>
                ) : (
                  <p className="mt-2">Current occupancy is unavailable.</p>
                )}
              </>
            ) : (
              <p className="text-muted-foreground">Select a position to see its details.</p>
            )}
          </aside>
          {palletPanel?.({
            ...(selected ? { code: selected.code } : {}),
            zonePallets: record?.zonePallets ?? [],
            zoneOpen: selected?.kind === "zone" && record?.status === "open",
            openForMovement: selected?.kind !== "zone" && positionState(record) === "open",
            occupiedBySouled: positionState(record) === "souled",
          })}
        </div>
      </div>
    </div>
  );
}

export function ProductionWarehouseMap(controls: MapControls = {}) {
  const read = useServerFn(productionWarehouseMap);
  const checkMovement = useServerFn(checkProductionNexusMovement);
  const { role, dataMode } = useStore();
  const connectionCheck = useMutation({ mutationFn: () => checkMovement() });
  const connection = connectionCheck.data;
  const q = useQuery({
    queryKey: ["nexus", "production-warehouse-map"],
    queryFn: () => read(),
    retry: false,
    staleTime: 0,
    refetchInterval: 60_000,
  });
  const result = q.data;
  const data = !q.isError && result?.ok ? result.data : undefined;
  const [lastLayout, setLastLayout] = useState<RegistryMap>();
  useEffect(() => {
    if (data) setLastLayout(data.map);
  }, [data]);
  if (controls.compact)
    return (
      <section className="space-y-2" aria-label="Production warehouse map">
        {q.isError || (result && !result.ok) ? (
          <p role="alert" className="flex items-center gap-2 rounded-2xl bg-destructive/10 p-3 text-destructive">
            Map unavailable
            <Button variant="ghost" size="sm" onClick={() => void q.refetch()}><RefreshCw className="mr-1 size-4" />Retry</Button>
          </p>
        ) : q.isPending ? <p role="status" className="text-muted-foreground">Loading map…</p> : null}
        <ProductionMapView {...(data ? { data } : {})} {...((data?.map ?? lastLayout) ? { layout: (data?.map ?? lastLayout)! } : {})} {...controls} />
      </section>
    );
  return (
    <section className="space-y-4" aria-label="Production warehouse map">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-serif text-xl font-semibold">HILLSBOROUGH floor</h2>
        <Button variant="outline" size="sm" disabled={q.isFetching} onClick={() => void q.refetch()}>
          <RefreshCw className={cn("mr-1 size-4", q.isFetching && "animate-spin")} />
          Refresh map
        </Button>
      </div>
      {q.isError || (result && !result.ok) ? (
        <p role="alert" className="rounded-md border border-border bg-muted p-3 text-sm">
          {result && !result.ok
            ? result.message
            : "Current Nexus occupancy is unavailable. Refresh the map to try again."}
        </p>
      ) : q.isPending ? (
        <p role="status">Checking production floor…</p>
      ) : null}
      {role === "owner" && dataMode === false ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={connectionCheck.isPending}
            onClick={() => connectionCheck.mutate()}
          >
            {connectionCheck.isPending ? "Checking Nexus…" : "Check Nexus movement connection"}
          </Button>
          {connection ? (
            <p role="status" className="text-sm text-muted-foreground">
              {connection.connection === "authenticated"
                ? "Credential authenticated on HILLSBOROUGH. Movement history: " +
                  connection.history +
                  ("historyHttp" in connection ? " (HTTP " + connection.historyHttp + ")" : "") +
                  ". Nexus floor movement switch: " +
                  (connection.floorMoves === null ? "unreported" : connection.floorMoves ? "on" : "off") +
                  "."
                : "Credential check blocked: " + connection.connection.replaceAll("_", " ") + "."}
            </p>
          ) : connectionCheck.isError ? (
            <p role="alert" className="text-sm text-destructive">
              The production connection check could not complete.
            </p>
          ) : null}
        </div>
      ) : null}
      <ProductionMapView {...(data ? { data } : {})} {...((data?.map ?? lastLayout) ? { layout: (data?.map ?? lastLayout)! } : {})} {...controls} />
    </section>
  );
}

export function LiveMapInDemo() {
  return (
    <section aria-label="Live HILLSBOROUGH" className="mb-8 border-b border-border pb-8">
      <ProductionWarehouseMap />
    </section>
  );
}
