// ShipBay adapter for the parts of @tanstack/react-router the receiving screens use. The WMS keeps its screen in the address
// hash: "/receive" (this flow) is #guided?session=…&po=…; Souled's exits ("/receiving" for the owner, "/floor" for workers)
// leave receiving for the WMS Dashboard (the Receiving tab itself is this flow); Souled's history page ("/receiving#history") is the Reconciliation screen (#reconcile).
import { forwardRef, useEffect, useSyncExternalStore, type AnchorHTMLAttributes, type ReactNode } from "react";

type Search = Record<string, string | undefined>;
const parse = () => { const [path, q = ""] = window.location.hash.replace(/^#/, "").split("?"); return { path: path ?? "", search: Object.fromEntries(new URLSearchParams(q)) as Search }; };
let snap = JSON.stringify(parse()); const subs = new Set<() => void>();
const emit = () => { snap = JSON.stringify(parse()); subs.forEach((f) => f()); };
if (typeof window !== "undefined") window.addEventListener("hashchange", emit);
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useLocationState = () => JSON.parse(useSyncExternalStore(subscribe, () => snap)) as { path: string; search: Search };

export function hrefOf(to: string, search: Search = {}, hash?: string) {
  if (to === "/receive") { const q = new URLSearchParams(Object.entries(search).filter(([, v]) => v != null) as [string, string][]).toString(); return `#guided${q ? `?${q}` : ""}`; }
  if (to === "/receiving" && hash) return /history/.test(hash) ? "#reconcile?tab=history" : "#reconcile";
  return "#";
}
const go = (href: string, replace?: boolean) => {
  if (replace) history.replaceState(null, "", href); else history.pushState(null, "", href);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
};
export const useNavigate = () => (o: { to: string; search?: Search; hash?: string; replace?: boolean }) => { go(hrefOf(o.to, o.search, o.hash), o.replace); return Promise.resolve(); };
export function Navigate(o: { to: string; search?: Search; hash?: string; replace?: boolean }) {
  const nav = useNavigate(); useEffect(() => { void nav(o); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { to: string; search?: Search; hash?: string; replace?: boolean; children?: ReactNode };
export const Link = forwardRef<HTMLAnchorElement, LinkProps>(function Link({ to, search, hash, replace, onClick, ...rest }, ref) {
  const href = hrefOf(to, search, hash);
  return <a ref={ref} href={href} {...rest} onClick={(e) => { onClick?.(e); if (e.defaultPrevented || e.metaKey || e.ctrlKey) return; e.preventDefault(); go(href, replace); }} />;
});
export function createFileRoute(_path: string) {
  return <O extends { validateSearch?: (s: Record<string, unknown>) => unknown; component?: unknown }>(opts: O) => ({
    options: opts,
    useSearch: () => { const { search } = useLocationState(); return (opts.validateSearch ? opts.validateSearch(search) : search) as ReturnType<NonNullable<O["validateSearch"]>>; },
  });
}
