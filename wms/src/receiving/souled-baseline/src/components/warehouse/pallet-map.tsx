import { useRef, type KeyboardEvent } from "react";

import { cn } from "@/lib/utils";
import { WAREHOUSE_ROWS, spotId } from "@/lib/domain/warehouse";
import { floorMove } from "@/lib/domain/floor-nav";
import { STAGING_LANDMARKS } from "@/lib/domain/zones";

export interface MapSpot {
  palletCode: string;
  units: number;
  /** Short label for what's on it, e.g. "Acme PO 1". */
  ref?: string;
}

/** "ready" = occupancy loaded; anything else shows every spot as unknown (never as empty). */
export type MapStatus = "ready" | "loading" | "error" | "pending";

/**
 * Confirmed floor: FRONT at the top (exit/outbound top-left, inbound dock top-right), BACK at the bottom
 * (prep/entrance with two staging spots — landmarks, not storage). A and B run front→back left of the
 * walkway, C on the right; 01 is at the dock end. Each row spans the full depth, so shorter C spots are taller.
 */
export function PalletMap({
  occupied,
  selected,
  onSelect,
  highlightEmpty,
  status = "ready",
  pickEmptyOnly,
  compact,
  label = "Warehouse floor map",
}: {
  occupied: Map<string, MapSpot>;
  selected: string | null;
  onSelect: (spot: string) => void;
  highlightEmpty?: boolean;
  status?: MapStatus;
  /** Picking a destination: occupied spots can't be chosen. */
  pickEmptyOnly?: boolean;
  compact?: boolean;
  label?: string;
}) {
  const known = status === "ready";
  const ref = useRef<HTMLDivElement>(null);

  const focusSpot = (id: string) => ref.current?.querySelector<HTMLButtonElement>(`[data-spot="${id}"]`)?.focus();

  const onKey = (e: KeyboardEvent<HTMLButtonElement>, id: string) => {
    const next = floorMove(id, e.key);
    if (!next) return;
    e.preventDefault();
    focusSpot(next);
  };

  const spotButton = (id: string) => {
    const spot = known ? occupied.get(id) : undefined;
    const isSel = selected === id;
    const blocked = !known || (pickEmptyOnly && !!spot);
    return (
      <button
        key={id}
        type="button"
        data-spot={id}
        tabIndex={isSel || (!selected && id === "A01") ? 0 : -1}
        aria-pressed={isSel}
        aria-disabled={blocked || undefined}
        aria-label={!known ? `${id}, occupancy unknown` : spot ? `${id}, occupied by ${spot.palletCode}, ${spot.units} units${spot.ref ? `, ${spot.ref}` : ""}${pickEmptyOnly ? ", not available" : ""}` : `${id}, empty`}
        onClick={() => { if (!blocked) onSelect(id); }}
        onKeyDown={(e) => onKey(e, id)}
        className={cn(
          compact ? "min-h-8" : "min-h-10",
          "flex flex-1 items-center justify-between gap-1 rounded-md border px-1.5 text-[11px] leading-tight transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
          !known
            ? "cursor-not-allowed border-dashed border-border bg-muted/40 text-muted-foreground"
            : spot
            ? pickEmptyOnly ? "cursor-not-allowed border-border bg-muted text-muted-foreground" : "border-primary/50 bg-primary/15 text-foreground hover:bg-primary/25"
            : cn("border-dashed border-border bg-background text-muted-foreground hover:bg-muted", highlightEmpty && "border-ok/60 bg-ok/5"),
          isSel && "ring-2 ring-primary ring-offset-1 ring-offset-background",
        )}
      >
        <span className="font-semibold tabular-nums">{id}</span>
        {!known ? (
          <span className="text-[10px]" aria-hidden>?</span>
        ) : spot ? (
          <span className="flex flex-col items-end"><span className="font-mono text-[10px]">{spot.palletCode.replace("PAL-", "#")}</span><span className="text-[10px] tabular-nums text-muted-foreground">{spot.units}u</span></span>
        ) : (
          <span className="text-[10px]">empty</span>
        )}
      </button>
    );
  };

  const column = (row: string, count: number) => (
    <div key={row} className="flex min-w-0 flex-col gap-1" role="group" aria-label={`Row ${row}, ${row}01 at the dock end to ${spotId(row, count)} at prep`} data-row={row}>
      <div className="text-center text-xs font-semibold text-muted-foreground" aria-hidden>{row}</div>
      <div className="flex flex-1 flex-col gap-1">{Array.from({ length: count }, (_, i) => spotButton(spotId(row, i + 1)))}</div>
    </div>
  );

  return (
    <div className="pb-2" ref={ref}>
      <div role="group" aria-label={`${label}: front (exit and inbound dock) at the top, prep at the bottom. Rows A and B, walkway, row C. Arrow keys move between spots.`} aria-busy={status === "loading"}
        className={cn("mx-auto", compact ? "max-w-md" : "max-w-2xl")}>
        <div className="mb-1 grid grid-cols-2 gap-2 text-[11px] font-semibold uppercase tracking-wider" data-testid="floor-front">
          <span className="rounded-md border border-border bg-muted/50 px-2 py-1 text-left">↖ Exit / outbound</span>
          <span className="rounded-md border border-border bg-muted/50 px-2 py-1 text-right">Inbound dock ↗</span>
        </div>
        <p className="mb-1 text-center text-[10px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">Front</p>
        <div className="grid gap-1.5" style={{ gridTemplateColumns: "minmax(0,1fr) minmax(0,1fr) 2rem minmax(0,1fr)" }}>
          {WAREHOUSE_ROWS.filter((r) => r.row !== "C").map((r) => column(r.row, r.count))}
          <div className="mt-5 flex items-center justify-center rounded-md border border-warn/40 bg-warn/10" role="separator" aria-label="Walkway">
            <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-warn [writing-mode:vertical-rl]">Walkway</span>
          </div>
          {WAREHOUSE_ROWS.filter((r) => r.row === "C").map((r) => column(r.row, r.count))}
        </div>
        <p className="mt-1 text-center text-[10px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">Back</p>
        <div className="mt-1 rounded-md border border-border bg-muted/40 p-2" data-testid="floor-back">
          <p className="text-center text-[11px] font-semibold uppercase tracking-wider">Prep / entrance</p>
          <div className="mt-1 grid grid-cols-2 gap-2">
            {STAGING_LANDMARKS.map((l) => (
              <div key={l.id} data-landmark={l.id} role="note" aria-label={`${l.label}: staging area by prep, not a storage spot`}
                className="rounded-md border-2 border-dashed border-warn/50 px-2 py-1 text-center text-[11px] font-medium text-warn">{l.label} · staging</div>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-4 text-xs text-muted-foreground">
        {!known ? (
          <span role="status" className="font-medium text-warn">
            {status === "loading" ? "Loading occupancy… spots are shown but their contents are unknown." : status === "pending" ? "Occupancy unknown: pallet tracking isn't activated yet." : "Occupancy unknown: couldn't load pallets."}
          </span>
        ) : null}
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border border-primary/50 bg-primary/15" /> Occupied</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded border border-dashed border-border" /> Empty</span>
        <span>↑↓ front/back · ←→ next row · Enter selects</span>
      </div>
    </div>
  );
}
