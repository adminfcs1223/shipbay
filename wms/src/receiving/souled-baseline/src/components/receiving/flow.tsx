import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Keyboard-aware full-screen box: tracks the visual viewport (iPad Safari shrinks it when the on-screen keyboard
 * opens and may pan the page), so the guided shell always fills exactly the visible area and the focused field
 * is brought into view inside its own scroll area. Falls back to 100dvh where visualViewport is missing (SSR).
 */
export function useVisualViewportBox() {
  const [box, setBox] = useState<{ height: number; top: number } | null>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const reveal = () => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || !el.matches("input, textarea, [contenteditable=true]")) return;
      // Centre the focused field in what is left above the keyboard, clear of the sticky header and footer.
      el.scrollIntoView({ block: "center", inline: "nearest" });
    };
    const update = () => {
      setBox({ height: Math.round(vv.height), top: Math.round(vv.offsetTop) });
      // iPad Safari keeps innerHeight and shrinks only the visual viewport when the keyboard is up.
      const open = vv.height < window.innerHeight * 0.8 && !!document.activeElement?.matches("input, textarea");
      if (open) root.dataset["kb"] = "open";
      else delete root.dataset["kb"];
      if (open) window.setTimeout(reveal, 60);
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    const onFocus = (e: FocusEvent) => {
      const el = e.target as HTMLElement | null;
      if (!el || !el.matches("input, textarea, [contenteditable=true]")) return;
      // After the keyboard animation, keep the field visible within its nearest scrolling area.
      window.setTimeout(() => { update(); reveal(); }, 250);
    };
    const onBlur = () => window.setTimeout(update, 120);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", onBlur);
    return () => {
      vv.removeEventListener("resize", update); vv.removeEventListener("scroll", update);
      document.removeEventListener("focusin", onFocus); document.removeEventListener("focusout", onBlur);
      delete root.dataset["kb"];
    };
  }, []);
  return box;
}

export const STEPS = ["Arrival", "Inspect", "Count", "Label", "Place", "Complete"] as const;
export type StepName = (typeof STEPS)[number];

/** One compact row: step number, short name, progress dots. Completed = blue, future = gray. */
export function ProgressHeader({ step, right }: { step: StepName; right?: ReactNode }) {
  const i = STEPS.indexOf(step);
  return (
    <header className="no-print flex h-14 shrink-0 items-center gap-3 border-b border-border bg-background/95 px-4" data-testid="progress-header">
      <span className="font-mono text-2xl font-semibold tabular-nums text-primary">{String(i + 1).padStart(2, "0")}</span>
      <h1 className="min-w-0 text-xl font-semibold">{step}</h1>
      <ol aria-label={`Step ${i + 1} of ${STEPS.length}`} className="ml-auto flex min-w-0 max-w-[50%] flex-1 items-center">
        {STEPS.map((name, n) => (
          <li key={name} className={cn("flex items-center", n > 0 && "flex-1")} aria-current={n === i ? "step" : undefined}>
            {n > 0 ? <span aria-hidden className={cn("h-1 flex-1 rounded-full transition-colors duration-500", n <= i ? "bg-primary" : "bg-muted")} /> : null}
            <span
              aria-label={`${name}${n < i ? " done" : n === i ? " current" : ""}`}
              className={cn("block size-3 shrink-0 rounded-full transition-all duration-500", n < i ? "bg-primary" : n === i ? "size-4 bg-primary ring-4 ring-primary/20" : "bg-muted-foreground/30")}
            />
          </li>
        ))}
      </ol>
      {right}
    </header>
  );
}

/** Full-screen confirmation. Shown only after the server has confirmed the action. */
export function Success({ title, detail, onDone, ms = 1400 }: { title: string; detail?: ReactNode; onDone: () => void; ms?: number }) {
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const t = setTimeout(() => done.current(), ms);
    return () => clearTimeout(t);
  }, [ms]);
  return (
    <div role="status" aria-live="assertive" className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-5 bg-background/97 backdrop-blur-sm">
      <SuccessMark />
      <p className="rcv-fade text-3xl font-semibold">{title}</p>
      {detail ? <div className="rcv-fade text-xl text-muted-foreground">{detail}</div> : null}
    </div>
  );
}

export function SuccessMark({ size = 128 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden className="rcv-pop">
      <circle cx="32" cy="32" r="30" className="fill-ok" />
      <path d="M19 33 l9 9 l17 -19" fill="none" className="rcv-draw stroke-white" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** Large stepper: minus / number / plus, with direct numeric entry. */
export function Stepper({ value, onChange, label, min = 0, max = 100000, size = "lg" }: { value: number; onChange: (n: number) => void; label: string; min?: number; max?: number; size?: "lg" | "md" }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const set = (n: number) => onChange(Math.min(max, Math.max(min, n)));
  const btn = size === "lg" ? "size-16" : "size-12";
  return (
    <div className="flex items-center justify-center gap-3">
      <button type="button" aria-label={`Less ${label}`} disabled={value <= min} onClick={() => set(value - 1)}
        className={cn(btn, "grid shrink-0 place-items-center rounded-full bg-muted text-foreground transition active:scale-90 disabled:opacity-30")}>
        <Minus className="size-7" />
      </button>
      <input aria-label={label} inputMode="numeric" pattern="[0-9]*" value={text}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => { const t = e.target.value.replace(/\D/g, "").slice(0, 6); setText(t); if (t !== "") set(Number(t)); }}
        onBlur={() => setText(String(value))}
        className={cn("w-28 rounded-2xl border-2 border-input bg-background text-center font-semibold tabular-nums outline-hidden focus:border-primary", size === "lg" ? "h-20 text-5xl" : "h-14 w-24 text-3xl")} />
      <button type="button" aria-label={`More ${label}`} disabled={value >= max} onClick={() => set(value + 1)}
        className={cn(btn, "grid shrink-0 place-items-center rounded-full bg-primary text-primary-foreground transition active:scale-90 disabled:opacity-30")}>
        <Plus className="size-7" />
      </button>
    </div>
  );
}

export function PrimaryButton({ className, tone = "primary", ...p }: React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: "primary" | "ok" | "danger" }) {
  return (
    <button type="button" {...p}
      className={cn("inline-flex h-16 w-full items-center justify-center gap-2 rounded-2xl px-6 text-xl font-semibold shadow-sm transition-transform active:scale-[0.98] disabled:bg-muted disabled:text-muted-foreground disabled:shadow-none",
        tone === "ok" ? "bg-ok text-white" : tone === "danger" ? "bg-destructive text-destructive-foreground" : "bg-primary text-primary-foreground", className)} />
  );
}

export function Done({ children }: { children: ReactNode }) {
  return <span className="inline-flex items-center gap-1 text-ok"><Check className="size-5" />{children}</span>;
}

/** Simple vector pallet (boxes on a pallet base); `damaged` tints it red. */
export function PalletArt({ className, tone = "neutral" }: { className?: string; tone?: "neutral" | "primary" | "danger" }) {
  const box = tone === "danger" ? "fill-destructive/20 stroke-destructive" : tone === "primary" ? "fill-primary/15 stroke-primary" : "fill-accent stroke-primary/60";
  return (
    <svg viewBox="0 0 120 100" aria-hidden className={className}>
      {[[14, 18], [46, 18], [78, 18], [14, 48], [46, 48], [78, 48]].map(([x, y], i) => (
        <rect key={i} x={x} y={y} width="28" height="28" rx="3" className={box} strokeWidth="2" />
      ))}
      <rect x="8" y="78" width="104" height="7" rx="2" className="fill-warn/70" />
      {[12, 54, 96].map((x) => <rect key={x} x={x} y="85" width="12" height="8" className="fill-warn/70" />)}
      <rect x="8" y="93" width="104" height="5" rx="2" className="fill-warn/70" />
    </svg>
  );
}
