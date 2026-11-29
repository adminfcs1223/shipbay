/**
 * ShipBay adapter for Souled's lib/domain/item-photo.ts. Souled shows a photo only for an Amazon ASIN with a stored catalog
 * image; ShipBay products are identified by the client's SKU / barcode, so a photo is shown when the client's product record
 * holds an https image. Never a guessed or generated picture (Souled's rule kept).
 */
export interface CatalogItem { asin: string; name: string; imageUrl: string | null; sku?: string }
export type Catalog = Map<string, CatalogItem>;
export function verifiedPhoto(p: { asin?: string | null; imageUrl?: string | null }): string | null {
  const url = (p.imageUrl ?? "").trim();
  return /^https:\/\/[^\s"'<>]+$/i.test(url) ? url : null;
}
const norm = (s: string | null | undefined) => (s ?? "").trim().toUpperCase();
export const lookup = (c: Catalog | undefined, ref: string | null | undefined) => (c && ref ? c.get(norm(ref)) : undefined);
/** Souled ownerCatalog, on ShipBay products: pallet item code (client SKU or barcode) → identity and photo. */
export function ownerCatalog(products: { sku?: string | null; barcode?: string | null; imageUrl?: string | null; image_url?: string | null; name?: string | null; displayName?: string | null; title?: string | null }[] = []): Catalog {
  const m: Catalog = new Map();
  for (const p of products) {
    const item: CatalogItem = { asin: "", name: p.displayName || p.title || p.name || "", imageUrl: verifiedPhoto({ imageUrl: p.imageUrl ?? p.image_url ?? null }), ...(p.sku ? { sku: p.sku } : {}) };
    for (const k of [norm(p.sku), norm(p.barcode)]) { if (k && !m.has(k)) m.set(k, item); }
  }
  return m;
}
