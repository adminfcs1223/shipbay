import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import { useMemo, useState } from "react";

import { TableHead } from "@/components/ui/table";
import { cn } from "@/lib/utils";

export type SortDir = "asc" | "desc";

export interface SortState<K extends string> {
  key: K | null;
  dir: SortDir;
}

/**
 * Shared click-to-sort behaviour for every data table.
 * First click sorts ascending for text and descending for numbers (the useful
 * default), second click flips, third clears back to the natural order.
 */
export function useTableSort<T, K extends string>(
  rows: T[],
  accessors: Record<K, (row: T) => string | number | null | undefined>,
  initial?: SortState<NoInfer<K>>,
) {
  const [sort, setSort] = useState<SortState<K>>(initial ?? { key: null, dir: "asc" });

  const sorted = useMemo(() => {
    if (!sort.key) return rows;
    const get = accessors[sort.key];
    if (!get) return rows;
    const factor = sort.dir === "asc" ? 1 : -1;
    return [...rows].sort((a, b) => {
      const av = get(a);
      const bv = get(b);
      const aMissing = av == null || av === "" || (typeof av === "number" && !Number.isFinite(av));
      const bMissing = bv == null || bv === "" || (typeof bv === "number" && !Number.isFinite(bv));
      // Missing / infinite values always sink to the bottom, whichever way we sort.
      if (aMissing && bMissing) return 0;
      if (aMissing) return 1;
      if (bMissing) return -1;
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * factor;
      return String(av).localeCompare(String(bv), "en", { numeric: true }) * factor;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, sort]);

  const toggle = (key: K, numeric: boolean) =>
    setSort((s) => {
      if (s.key !== key) return { key, dir: numeric ? "desc" : "asc" };
      if (s.dir === (numeric ? "desc" : "asc")) return { key, dir: numeric ? "asc" : "desc" };
      return { key: null, dir: "asc" };
    });

  return { sorted, sort, toggle };
}

export function SortHeader<K extends string>({
  label,
  sortKey,
  sort,
  onToggle,
  numeric,
  className,
}: {
  label: string;
  sortKey: K;
  sort: SortState<K>;
  onToggle: (key: K, numeric: boolean) => void;
  numeric?: boolean;
  className?: string;
}) {
  const active = sort.key === sortKey;
  const Icon = !active ? ChevronsUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;

  return (
    <TableHead className={cn(numeric ? "text-right" : undefined, className)}>
      <button
        type="button"
        onClick={() => onToggle(sortKey, !!numeric)}
        aria-label={`Sort by ${label}`}
        className={cn(
          "inline-flex items-center gap-1 rounded px-1 -mx-1 py-0.5 transition-colors hover:text-foreground",
          numeric ? "flex-row-reverse" : "",
          active ? "text-foreground" : "text-muted-foreground",
        )}
      >
        <Icon className={cn("h-3.5 w-3.5", active ? "opacity-100" : "opacity-50")} />
        {label}
      </button>
    </TableHead>
  );
}
