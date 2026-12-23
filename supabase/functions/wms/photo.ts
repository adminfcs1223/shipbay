// Product photo taken at receiving (Derek, 2026-12-22): kept with the dashboard's pictures, linked on the ShipHero product, and
// billed as "Product photography at receiving", $12 per SKU (the value-added catalog in portal/src/quote.js), once per SKU ever.
export type Fee = { rate: number; on: boolean; why?: string };
const FEE = 12;
const FEES: Record<string, Fee> = {
  [btoa('Account:103107')]: { rate: FEE, on: false, why: "Not in Momiji's agreement. Get written approval before billing it." },
  [btoa('Account:103286')]: { rate: FEE, on: false, why: "Not in Steel Horse's quote. Confirm with Dave before billing it." },
};
export const photoFee = (account: string, test = false): Fee => (test ? { rate: FEE, on: false, why: 'Test bench is never billed.' } : FEES[account] || { rate: FEE, on: true });
const OWN = '/shiphero-sync/photo/'; // picture links we made; any other picture on the product is the client's and stays
type Kit = { admin: any; who: any; a: { id: string; org_id: string | null; test: boolean }; b: any; warehouse: string; sh: (q: string, v?: Record<string, unknown>) => Promise<any>; product: (a: string, s: string) => Promise<any>; run: any; stop: (m: string) => Error };
export async function savePhoto({ admin, who, a, b, warehouse, sh, product, run, stop }: Kit) {
  const p = await product(a.id, String(b.sku || '')); if (!p) throw stop('No product with that SKU.');
  let bytes: Uint8Array; try { bytes = Uint8Array.from(atob(String(b.image || '')), (c) => c.charCodeAt(0)); } catch { throw stop('The photo did not come through. Take it again.'); }
  if (bytes.length < 2000 || bytes.length > 4_000_000 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw stop('The photo did not come through. Take it again.');
  const at = Date.now(); let path = `test/${p.sku.replace(/[^\w-]/g, '_')}-${at}.jpg`; let id: string | null = null;
  if (a.org_id) {
    const { data: rows } = await admin.from('skus').select('id, sku').eq('org_id', a.org_id).ilike('sku', p.sku.replace(/[%_\\]/g, '\\$&')); id = rows?.[0]?.id || null;
    if (!id) { const { data, error } = await admin.from('skus').insert({ org_id: a.org_id, sku: p.sku, name: p.name, barcode: p.barcode || null, shiphero_sku: p.sku, shiphero_name: p.name }).select('id').single(); if (error) throw stop(`The dashboard could not add ${p.sku}: ${error.message}`); id = data.id; }
    path = `${a.org_id}/${id}-${at}.jpg`;
  }
  const up = await admin.storage.from('product-photos').upload(path, bytes, { contentType: 'image/jpeg' }); if (up.error) throw stop(`The photo was not saved: ${up.error.message}`);
  let link: string;
  if (id) { const { error } = await admin.from('skus').update({ image_url: path }).eq('id', id); if (error) throw stop(`The dashboard was not updated: ${error.message}`); link = `${Deno.env.get('SUPABASE_URL')}/functions/v1${OWN}${id}.jpg?v=${at}`; }
  else link = `${Deno.env.get('SUPABASE_URL')}/functions/v1${OWN}test.jpg?v=${at}`; // Test bench has no dashboard product to serve a picture from: the link is only there to test with
  const problems: string[] = [];
  try {
    const before = ((await sh(`query($c: String, $s: String) { product(customer_account_id: $c, sku: $s) { data { images { src } } } }`, { c: a.id, s: p.sku })).product.data?.images || []).map((i: any) => i.src as string);
    await sh(`mutation($data: UpdateProductInput!) { product_update(data: $data) { request_id } }`, { data: { customer_account_id: a.id, sku: p.sku, images: [{ src: link, position: 1 }] } });
    for (const src of before) if (src !== link && (src.includes(OWN) || a.test)) await sh(`mutation($data: DeleteProductImageInput!) { product_delete_image(data: $data) { request_id } }`, { data: { customer_account_id: a.id, sku: p.sku, src } }); // the photo this one replaces
    if (a.org_id) await admin.from('shiphero_inventory').update({ image_url: link }).eq('org_id', a.org_id).eq('sku', p.sku);
  } catch (e) { problems.push(`On the dashboard, not in ShipHero: ${(e as Error).message}`); }
  if (b.receival_id) { const { data: r } = await admin.from('wms_receivals').select('id, lines').eq('id', b.receival_id).eq('account', a.id).maybeSingle(); if (r) await admin.from('wms_receivals').update({ lines: r.lines.map((l: any) => (l.sku.toLowerCase() === p.sku.toLowerCase() ? { ...l, image: link } : l)) }).eq('id', r.id); }
  let billed: string | null = null;
  if (b.bill && !a.test) try {
    const r = await run(who, `photo:${a.id}:${p.sku.toLowerCase()}`, { account: a.id, action: 'photo_charge', sku: p.sku, qty: 1 }, async () => { await sh(`mutation($data: AddBillAdHocChargeInput!) { bill_add_ad_hoc_charge(data: $data) { request_id } }`, { data: { customer_account_id: a.id, warehouse_id: warehouse, name: 'Product photography at receiving', description: `${p.sku}: ${p.name}`.slice(0, 250), occurred_at: new Date().toISOString(), labor_unit_id: 'TGFib3JVbml0OjQ=', unit_amount: 1, rate: FEE } }); return { rate: FEE }; });
    billed = r.repeat ? 'already' : 'now';
  } catch (e) { problems.push(`Photo saved, charge not logged: ${(e as Error).message}`); }
  return { ok: true, image: link, billed, problems };
}
