// "View as client" guard: every request an admin's browser makes while viewing a brand must be limited to that brand.
// Run: node --test portal/test/view-guard.test.mjs   (no network)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewGuard, setViewAsOrg } from '../src/viewGuard.js';

const B = 'https://stub.supabase.co';
const MAILERS = '5a000000-0000-4000-8000-0000000000a2', RECORDS = '5a000000-0000-4000-8000-0000000000a1';
const calls = [];
const fake = (rows = []) => async (input, init) => { calls.push({ url: String(input), method: init?.method || 'GET' }); return new Response(JSON.stringify(rows), { status: 200, headers: { 'Content-Type': 'application/json' } }); };
const go = (path, init = {}, rows) => { calls.length = 0; return viewGuard(B + path, init, fake(rows)); };
const sent = () => calls.length ? new URL(calls[0].url) : null;

test('off: requests pass untouched', async () => {
  setViewAsOrg(null);
  const r = await go('/rest/v1/v_orders_queue?select=*');
  assert.equal(r.status, 200); assert.equal(sent().searchParams.get('org_id'), null);
});

test('org-scoped views and tables are narrowed to the brand (rows and counts)', async () => {
  setViewAsOrg(MAILERS);
  for (const t of ['v_orders_queue', 'orders', 'shipments', 'skus', 'inventory_levels', 'inventory_moves', 'wms_pallets', 'v_open_queue', 'v_daily_ops', 'v_org_month']) {
    const r = await go(`/rest/v1/${t}?select=*`);
    assert.equal(r.status, 200, t); assert.deepEqual(sent().searchParams.getAll('org_id'), [`eq.${MAILERS}`], t);
  }
  const h = await go('/rest/v1/skus?select=id&active=eq.true', { method: 'HEAD' });
  assert.equal(h.status, 200); assert.deepEqual(sent().searchParams.getAll('org_id'), [`eq.${MAILERS}`]);
});

test('a read naming another brand is refused, not widened', async () => {
  setViewAsOrg(MAILERS);
  const r = await go(`/rest/v1/orders?select=*&org_id=eq.${RECORDS}`);
  assert.equal(r.status, 403); assert.equal(calls.length, 0);
  const r2 = await go(`/rest/v1/orders?select=*&org_id=in.(${MAILERS},${RECORDS})`);
  assert.equal(r2.status, 403); assert.equal(calls.length, 0);
  const ok = await go(`/rest/v1/orders?select=*&org_id=eq.${MAILERS}`);
  assert.equal(ok.status, 200); assert.deepEqual(sent().searchParams.getAll('org_id'), [`eq.${MAILERS}`]);
});

test('orgs: only the brand itself', async () => {
  setViewAsOrg(MAILERS);
  assert.equal((await go('/rest/v1/orgs?select=*')).status, 200); assert.deepEqual(sent().searchParams.getAll('id'), [`eq.${MAILERS}`]);
  assert.equal((await go(`/rest/v1/orgs?select=*&id=eq.${RECORDS}`)).status, 403);
});

test('order lines: only for an order this view was shown', async () => {
  setViewAsOrg(MAILERS);
  const mine = '11111111-1111-4111-8111-111111111111', theirs = '22222222-2222-4222-8222-222222222222';
  assert.equal((await go(`/rest/v1/order_lines?select=*&order_id=eq.${mine}`)).status, 403, 'not shown yet');
  await go('/rest/v1/v_orders_queue?select=*', {}, [{ id: mine, org_id: MAILERS }]);
  assert.equal((await go(`/rest/v1/order_lines?select=*&order_id=eq.${mine}`)).status, 200);
  assert.equal((await go(`/rest/v1/order_lines?select=*&order_id=eq.${theirs}`)).status, 403);
  assert.equal((await go('/rest/v1/order_lines?select=*')).status, 403, 'no order named');
  assert.equal((await go(`/rest/v1/order_lines?select=*&order_id=in.(${mine},${theirs})`)).status, 403);
  setViewAsOrg(RECORDS);
  assert.equal((await go(`/rest/v1/order_lines?select=*&order_id=eq.${mine}`)).status, 403, 'forgotten on brand switch');
});

test('unknown tables, writes, functions and other RPCs are refused', async () => {
  setViewAsOrg(MAILERS);
  for (const t of ['locations', 'wms_wave_tasks', 'nexus_clients', 'some_new_view']) assert.equal((await go(`/rest/v1/${t}?select=*`)).status, 403, t);
  assert.equal((await go('/rest/v1/orders', { method: 'POST', body: '{}' })).status, 403);
  assert.equal((await go('/rest/v1/orders?id=eq.x', { method: 'PATCH', body: '{}' })).status, 403);
  assert.equal((await go('/rest/v1/rpc/ship_order', { method: 'POST', body: '{}' })).status, 403);
  assert.equal((await go('/rest/v1/rpc/wms_stock_summary', { method: 'POST', body: JSON.stringify({ p_org: MAILERS }) })).status, 403);
  assert.equal((await go('/functions/v1/labels', { method: 'POST', body: '{}' })).status, 403);
  assert.equal(calls.length, 0);
});

test('the assembled mark: one product of the viewed brand, that flag only', async () => {
  setViewAsOrg(MAILERS);
  const id = '33333333-3333-4333-8333-333333333333'; const tick = JSON.stringify({ assembled: true });
  const patch = (path, body = tick) => go(path, { method: 'PATCH', body });
  assert.equal((await patch(`/rest/v1/skus?id=eq.${id}&org_id=eq.${MAILERS}&select=id`)).status, 200);
  assert.equal(calls[0].method, 'PATCH');
  assert.equal((await patch(`/rest/v1/skus?id=eq.${id}&org_id=eq.${MAILERS}`, JSON.stringify({ assembled: false }))).status, 200);
  assert.equal((await patch(`/rest/v1/skus?id=eq.${id}&org_id=eq.${RECORDS}`)).status, 403, 'another brand');
  assert.equal((await patch(`/rest/v1/skus?id=eq.${id}`)).status, 403, 'no brand named');
  assert.equal((await patch(`/rest/v1/skus?org_id=eq.${MAILERS}`)).status, 403, 'every product at once');
  assert.equal((await patch(`/rest/v1/skus?id=in.(${id})&org_id=eq.${MAILERS}`)).status, 403, 'a list of products');
  assert.equal((await patch(`/rest/v1/skus?id=eq.${id}&org_id=eq.${MAILERS}&active=eq.true`)).status, 403, 'extra filter');
  assert.equal((await patch(`/rest/v1/skus?id=eq.${id}&org_id=eq.${MAILERS}&select=*`)).status, 403, 'reads back more than the id');
  assert.equal((await patch(`/rest/v1/skus?id=eq.${id}&org_id=eq.${MAILERS}`, JSON.stringify({ assembled: true, name: 'x' }))).status, 403, 'another column');
  assert.equal((await patch(`/rest/v1/skus?id=eq.${id}&org_id=eq.${MAILERS}`, JSON.stringify({ kind: 'packaging' }))).status, 403);
  assert.equal((await patch(`/rest/v1/skus?id=eq.${id}&org_id=eq.${MAILERS}`, JSON.stringify({ assembled: 'yes' }))).status, 403);
  assert.equal((await patch(`/rest/v1/skus?id=eq.${id}&org_id=eq.${MAILERS}`, JSON.stringify([{ assembled: true }]))).status, 403);
  assert.equal((await patch(`/rest/v1/orders?id=eq.${id}&org_id=eq.${MAILERS}`)).status, 403, 'another table');
  assert.equal((await go(`/rest/v1/skus?id=eq.${id}&org_id=eq.${MAILERS}`, { method: 'DELETE' })).status, 403);
  assert.equal((await go('/rest/v1/skus', { method: 'POST', body: tick })).status, 403);
});

test('product details: the columns a brand may correct, one product of the viewed brand', async () => {
  setViewAsOrg(MAILERS);
  const id = '33333333-3333-4333-8333-333333333333'; const own = `/rest/v1/skus?id=eq.${id}&org_id=eq.${MAILERS}&select=id`;
  const patch = (body, path = own) => go(path, { method: 'PATCH', body: JSON.stringify(body) });
  assert.equal((await patch({ name: 'Volume 135 mailer' })).status, 200);
  assert.equal((await patch({ name: 'A', sku: 'VM-135', variant: null, barcode: '0123456789012', weight_oz: 12.5, dims_in: '13 x 13 x 1', declared_value: 30 })).status, 200);
  assert.equal((await patch({ weight_oz: null, declared_value: null, barcode: null, dims_in: null })).status, 200, 'optional fields can be cleared');
  assert.equal((await patch({ name: 'A' }, `/rest/v1/skus?id=eq.${id}&org_id=eq.${RECORDS}&select=id`)).status, 403, 'another brand');
  assert.equal((await patch({ name: 'A' }, `/rest/v1/skus?org_id=eq.${MAILERS}`)).status, 403, 'every product at once');
  assert.equal((await patch({})).status, 403, 'nothing to save');
  assert.equal((await patch({ name: null })).status, 403, 'name cannot be blank');
  assert.equal((await patch({ sku: '  ' })).status, 403, 'item number cannot be blank');
  assert.equal((await patch({ name: 'x'.repeat(201) })).status, 403, 'too long');
  assert.equal((await patch({ weight_oz: '12' })).status, 403, 'number sent as text');
  assert.equal((await patch({ weight_oz: -1 })).status, 403);
  assert.equal((await patch({ name: 'A', low_stock_threshold: 12 })).status, 200, 'low stock number beside a detail');
  assert.equal((await patch({ name: 'A', low_stock_threshold: -1 })).status, 403);
  assert.equal((await patch({ name: 'A', low_stock_threshold: '12' })).status, 403);
  for (const k of ['assembled', 'units_per_case', 'kind', 'active', 'org_id', 'image_url', 'location_id', 'packaging', 'id'])
    assert.equal((await patch({ name: 'A', [k]: k === 'assembled' ? true : 1 })).status, 403, `${k} beside a detail`);
  for (const k of ['units_per_case', 'kind', 'active', 'org_id', 'image_url', 'location_id', 'packaging'])
    assert.equal((await patch({ [k]: 1 })).status, 403, k);
});

test('read-only RPC only for the viewed brand', async () => {
  setViewAsOrg(MAILERS);
  assert.equal((await go('/rest/v1/rpc/wms_org_connector', { method: 'POST', body: JSON.stringify({ p_org: MAILERS }) })).status, 200);
  assert.equal((await go('/rest/v1/rpc/wms_org_connector', { method: 'POST', body: JSON.stringify({ p_org: RECORDS }) })).status, 403);
});

test('stored files only under the brand folder', async () => {
  setViewAsOrg(MAILERS);
  assert.equal((await go(`/storage/v1/object/sign/client-docs/${MAILERS}/w9/a.pdf`, { method: 'POST', body: '{}' })).status, 200);
  assert.equal((await go(`/storage/v1/object/sign/client-docs/${RECORDS}/w9/a.pdf`, { method: 'POST', body: '{}' })).status, 403);
  assert.equal((await go(`/storage/v1/object/sign/client-docs/${MAILERS}/../${RECORDS}/a.pdf`, { method: 'POST', body: '{}' })).status, 403);
  assert.equal((await go(`/storage/v1/object/client-docs/${MAILERS}/x.pdf`, { method: 'POST', body: 'x' })).status, 403, 'upload');
});
