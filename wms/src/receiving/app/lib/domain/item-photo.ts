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
