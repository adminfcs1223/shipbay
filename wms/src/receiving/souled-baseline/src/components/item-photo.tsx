import { ImageOff } from "lucide-react";
import { useState } from "react";

import { verifiedPhoto } from "@/lib/domain/item-photo";
import { cn } from "@/lib/utils";

const SIZE = { sm: "h-10 w-10", md: "h-14 w-14", lg: "h-20 w-20" } as const;

/**
 * Product photo for cross-checking an item on the floor. Shown only for an ASIN-identified product with a stored catalog
 * image; otherwise (or if the image fails to load) a "No photo" tile whose label still names the item's identifiers.
 */
export function ItemPhoto({ asin, imageUrl, name, sku, size = "md", className }: {
  asin?: string | null | undefined; imageUrl?: string | null | undefined; name?: string | null | undefined; sku?: string | null | undefined; size?: keyof typeof SIZE; className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const src = verifiedPhoto({ asin: asin ?? null, imageUrl: imageUrl ?? null });
  const ids = [name, asin ? `ASIN ${asin}` : "", sku ? `SKU ${sku}` : ""].filter(Boolean).join(", ") || "this item";
  const box = cn("shrink-0 overflow-hidden rounded-md border border-border bg-muted", SIZE[size], className);
  if (src && !failed) {
    return <img src={src} alt={`Photo of ${ids}`} loading="lazy" decoding="async" className={cn(box, "object-contain bg-background")} onError={() => setFailed(true)}
      onLoad={(e) => { if (e.currentTarget.naturalWidth === 0) setFailed(true); }} data-testid="item-photo" />;
  }
  return (
    <span role="img" aria-label={`No verified photo for ${ids}`} className={cn(box, "flex flex-col items-center justify-center gap-0.5 text-center text-[9px] leading-tight text-muted-foreground")} data-testid="item-photo-missing">
      <ImageOff className="h-4 w-4" aria-hidden />{size === "sm" ? null : <span aria-hidden>No photo</span>}
    </span>
  );
}
