import { code128Bars, code128Width } from "@/lib/barcode/code128";
import { num } from "@/lib/domain/calc";

const QUIET = 12; // modules; Code 128 needs ≥ 10 on each side

/** Code 128 barcode as crisp SVG. Black bars on white, with quiet zones built into the drawing. */
export function Code128Svg({ value, className, height = 64 }: { value: string; className?: string; height?: number }) {
  const width = code128Width(value) + QUIET * 2;
  return (
    <svg role="img" aria-label={`Barcode ${value}`} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none"
      shapeRendering="crispEdges" className={className} data-barcode={value}>
      <rect x="0" y="0" width={width} height={height} className="fill-label-paper" />
      {code128Bars(value, QUIET).map(([x, w]) => <rect key={x} x={x} y="0" width={w} height={height} className="fill-label-ink" />)}
    </svg>
  );
}

function splitCode(code: string): { head: string; tail: string } {
  const m = /^(.*[-\s])([A-Z0-9]+)$/i.exec(code);
  return m ? { head: m[1]!, tail: m[2]! } : { head: "", tail: code };
}

export interface LabelData {
  code: string;
  location: string | null;
  poRefs: string[];
  position?: { index: number; of: number } | null;
  items: { item_ref: string; quantity: number }[];
  createdAt: string;
}

/** One 4 × 6 in label. The barcode encodes only the permanent pallet ID, so it never changes when the pallet moves. */
export function PalletLabel({ d }: { d: LabelData }) {
  const units = d.items.reduce((s, i) => s + i.quantity, 0);
  return (
    <article className="pallet-label mx-auto flex h-[6in] w-[4in] flex-col overflow-hidden bg-label-paper p-[0.2in] text-label-ink [print-color-adjust:exact]"
      aria-label={`Label for pallet ${d.code}`}>
      <header className="flex items-baseline justify-between border-b-2 border-label-ink pb-1 text-[11pt] font-bold uppercase tracking-wider">
        <span>Souled Worldwide</span><span>Pallet</span>
      </header>
      <p className="mt-2 text-center font-mono text-[44pt] font-extrabold leading-none tracking-tight" data-testid="label-code">
        {/* The short end of the ID is what the picking tablet shows big ("0012"); the barcode still encodes the full ID. */}
        {splitCode(d.code).head ? <span className="text-[24pt] font-bold">{splitCode(d.code).head}</span> : null}{splitCode(d.code).tail}
      </p>
      {d.position ? <p className="mt-1 text-center text-[14pt] font-bold">Pallet {d.position.index} of {d.position.of}</p> : null}
      <div className="mt-3">
        <Code128Svg value={d.code} className="block h-[1.5in] w-full" height={80} />
        <p className="mt-1 text-center font-mono text-[14pt] font-semibold tracking-[0.2em]">{d.code}</p>
      </div>
      <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[12pt]">
        <dt className="font-bold">PO</dt><dd className="truncate">{d.poRefs.length ? d.poRefs.join(", ") : "—"}</dd>
        <dt className="font-bold">Units</dt><dd>{num(units)}</dd>
        <dt className="font-bold">Created</dt><dd>{d.createdAt.slice(0, 10)}</dd>
      </dl>
      <ul className="mt-2 flex-1 overflow-hidden border-t border-label-ink pt-1 font-mono text-[11pt] leading-snug">
        {d.items.slice(0, 7).map((i) => <li key={i.item_ref} className="flex justify-between"><span>{i.item_ref}</span><span>{num(i.quantity)}</span></li>)}
        {d.items.length > 7 ? <li>+ {d.items.length - 7} more items</li> : null}
      </ul>
      <p className="text-center text-[9pt]">Spot is tracked in the app — scan to see where this pallet is now.</p>
    </article>
  );
}
