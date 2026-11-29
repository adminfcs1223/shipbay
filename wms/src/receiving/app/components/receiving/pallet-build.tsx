import { cn } from "@/lib/utils";

/** Up to 24 cartons are drawn (4 across × 6 layers); larger counts are drawn to scale with a clear total. */
const COLS = 4;
const LAYERS = 6;
const MAX = COLS * LAYERS;
const TAGS = ["fill-chart-1", "fill-chart-2", "fill-chart-5", "fill-chart-3", "fill-chart-4"];

export interface PalletStack { id: string; cases: number; active: boolean }

/** How many cartons to draw per product and how many cases one drawn carton stands for. Pure, for tests. */
export function cartonPlan(stacks: PalletStack[]) {
  const total = stacks.reduce((n, s) => n + Math.max(0, s.cases), 0);
  const per = total > MAX ? Math.ceil(total / MAX) : 1;
  const drawn = stacks.map((s) => (s.cases > 0 ? Math.max(1, Math.round(s.cases / per)) : 0));
  // Rounding can overshoot the frame: trim from the largest stacks, never below one carton for a product with cases.
  let over = drawn.reduce((a, b) => a + b, 0) - MAX;
  while (over > 0) {
    const i = drawn.indexOf(Math.max(...drawn));
    if ((drawn[i] ?? 0) <= 1) break;
    drawn[i] = (drawn[i] ?? 1) - 1; over--;
  }
  return { total, per, drawn };
}

/**
 * Illustrated pallet being rebuilt: an empty wooden pallet that gains cartons as cases are counted, one colour tag
 * per product. Conceptual only — no real case size, weight or stacking plan is implied.
 */
export function PalletBuild({ code, stacks, className }: { code: string; stacks: PalletStack[]; className?: string }) {
  const { total, per, drawn } = cartonPlan(stacks);
  const cartons = stacks.flatMap((s, si) => Array.from({ length: drawn[si] ?? 0 }, (_, k) => ({ key: `${s.id}-${k}`, tag: TAGS[si % TAGS.length]!, active: s.active })));
  return (
    <figure className={cn("flex items-center gap-3 rounded-3xl bg-accent/40 p-3 portrait:flex-row landscape:flex-col", className)} data-testid="pallet-build" data-cartons={cartons.length} data-cases={total}>
      <svg viewBox="0 0 240 236" role="img" aria-label={`Pallet ${code}: ${total} case${total === 1 ? "" : "s"}`} className="h-40 w-auto shrink-0 portrait:h-56 landscape:h-auto landscape:max-h-[min(46dvh,22rem)] landscape:w-full">
        {total === 0 ? <rect x="16" y="40" width="208" height="150" rx="10" className="fill-none stroke-muted-foreground/30" strokeWidth="2" strokeDasharray="8 8" /> : null}
        {cartons.map((c, i) => {
          const col = i % COLS; const layer = Math.floor(i / COLS);
          const x = 14 + col * 53; const y = 194 - (layer + 1) * 26;
          return (
            <g key={c.key} className="rcv-drop" style={{ animationDelay: `${Math.min(i, 8) * 25}ms` }}>
              <rect x={x} y={y} width="50" height="24" rx="3" className={cn("fill-carton stroke-carton-edge", c.active && "stroke-primary")} strokeWidth={c.active ? 2.5 : 1.5} />
              <rect x={x + 21} y={y} width="8" height="24" className="fill-carton-tape" />
              <rect x={x + 5} y={y + 14} width="9" height="6" rx="1" className={c.tag} />
            </g>
          );
        })}
        <rect x="8" y="196" width="224" height="10" rx="3" className="fill-wood stroke-wood-edge" strokeWidth="1.5" />
        {[14, 112, 210].map((x) => <rect key={x} x={x} y="206" width="16" height="14" className="fill-wood-edge" />)}
        <rect x="8" y="220" width="224" height="9" rx="3" className="fill-wood stroke-wood-edge" strokeWidth="1.5" />
      </svg>
      <figcaption className="flex min-w-0 flex-col items-center gap-1 text-center">
        <span className="text-4xl font-semibold tabular-nums leading-none" data-testid="build-cases">{total}</span>
        <span className="text-muted-foreground">case{total === 1 ? "" : "s"} on this pallet</span>
        {per > 1 ? <span className="text-sm text-muted-foreground" data-testid="build-scale">1 box shown = {per} cases</span> : null}
      </figcaption>
    </figure>
  );
}
