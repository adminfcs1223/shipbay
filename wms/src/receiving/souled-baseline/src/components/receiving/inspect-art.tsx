import { Droplets, PackageOpen, PackageX } from "lucide-react";
import type { ReactNode } from "react";

const svg = (children: ReactNode) => (
  <svg viewBox="0 0 64 64" aria-hidden className="size-16" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
);
/** Recognisable damage pictures for the inspection tiles. */
export const INSPECT_ART = {
  brokenPallet: svg(<><path d="M6 30h22l4 5 4-5h22" /><path d="M6 38h52M10 30v16M32 38v8M54 30v16" /><path d="M28 24l4 6 4-6" /></>),
  crushed: svg(<><path d="M12 26h40l-4 24H16z" /><path d="M20 12v8M32 8v12M44 12v8" /><path d="M16 20l16 6 16-6" /></>),
  damagedCases: <PackageX className="size-16" strokeWidth={1.6} aria-hidden />,
  brokenWrap: svg(<><rect x="14" y="10" width="36" height="44" rx="4" /><path d="M14 22c12 4 24-4 36 0M14 34c6 2 10 0 14-1M38 33c4-1 8 1 12 2M14 46c12 4 24-4 36 0" /><path d="M30 30l6 6" /></>),
  water: <Droplets className="size-16" strokeWidth={1.6} aria-hidden />,
  exposed: <PackageOpen className="size-16" strokeWidth={1.6} aria-hidden />,
} as const;
