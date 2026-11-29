import { useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** Finger / Pencil / mouse signature. Emits compact SVG path data ("M x y L x y …"), never auto-generated. */
export function SignaturePad({ onChange, className }: { onChange: (path: string) => void; className?: string }) {
  const [strokes, setStrokes] = useState<string[]>([]);
  const current = useRef<string | null>(null);
  const box = useRef<SVGSVGElement>(null);
  const point = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return `${Math.round(((e.clientX - r.left) / r.width) * 600)} ${Math.round(((e.clientY - r.top) / r.height) * 200)}`;
  };
  const emit = (all: string[]) => {
    const path = all.filter((s) => s.includes("L")).join(" ");
    onChange(path.length >= 20 ? path : "");
  };
  return (
    <div className={cn("relative", className)}>
      <svg ref={box} viewBox="0 0 600 200" role="img" aria-label="Signature area"
        className="h-full w-full touch-none rounded-2xl border-2 border-dashed border-input bg-background"
        onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); current.current = `M ${point(e)}`; setStrokes((s) => [...s, current.current!]); }}
        onPointerMove={(e) => {
          if (!current.current) return;
          current.current += ` L ${point(e)}`;
          const c = current.current;
          setStrokes((s) => [...s.slice(0, -1), c]);
        }}
        onPointerUp={() => { if (current.current) emit([...strokes.slice(0, -1), current.current]); current.current = null; }}
        onPointerCancel={() => { current.current = null; }}>
        <line x1="30" y1="160" x2="570" y2="160" className="stroke-border" strokeWidth="2" />
        {strokes.map((d, i) => <path key={i} d={d} fill="none" className="stroke-foreground" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />)}
      </svg>
      {strokes.length ? (
        <button type="button" onClick={() => { setStrokes([]); onChange(""); }} className="absolute right-3 top-3 rounded-full bg-muted px-4 py-2 text-base font-medium">Clear</button>
      ) : null}
    </div>
  );
}

/** Small looping hint of a finger drawing a signature. */
export function SignHint() {
  return (
    <svg viewBox="0 0 160 48" aria-hidden className="h-12 w-40 overflow-visible text-primary">
      <path d="M8 34c10-20 18-20 20-4s10 8 16-6 10-10 12 2 8 10 18-4 14-8 18 4 10 6 18-2" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" className="rcv-sign" />
    </svg>
  );
}
