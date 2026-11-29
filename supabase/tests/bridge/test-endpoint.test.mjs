// Development bridge → Nexus TEST environment only (Derek, 2026-11-29 "P0: CONNECT DEVELOPMENT BRIDGE TO VERIFIED NEXUS TEST
// ENVIRONMENT"). Every outbound call goes to avpoccnvjcavdzrebtpe; nothing reaches the live Nexus; reads must carry the test marker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeBridge, nexusClient, readConfig, TEST_NEXUS_URL, LIVE_NEXUS_HOST } from '../../functions/nexus-bridge/core.js';
import { palletRoutes } from '../../functions/nexus-bridge/pallets.js';
import { receivingRoutes } from '../../functions/nexus-bridge/receiving.js';

const DEV = 'https://gdoaonsasbsperqjuurm.supabase.co';
const ENV = { NEXUS_BRIDGE_MODE: 'staging', SUPABASE_URL: DEV, NEXUS_STAGING_URL: TEST_NEXUS_URL, NEXUS_STAGING_API_KEY: 'test-key' };
const hosts = [];
const fake = (marker = 'test') => async (url, init) => {
  hosts.push(new URL(url).host); const path = new URL(url).pathname.replace(/^.*\/nexus/, '');
  const h = marker ? { 'x-nexus-environment': marker } : {};
  if (path === '/v1/map') return new Response(JSON.stringify({ ok: true, warehouse: 'HILLSBOROUGH-TEST', map_version: 5 }), { status: 200, headers: h });
  if (path === '/v1/occupancy') return new Response(JSON.stringify({ ok: true, locations: [] }), { status: 200, headers: h });
  return new Response(JSON.stringify({ ok: true }), { status: 200, headers: h });
};
const db = { user: () => ({ rpc: async (fn) => (fn === 'is_wms_staff' ? true : fn === 'rcv_floor_pallets' ? [] : fn === 'wms_nexus_ops_open' ? [] : null) }), service: { rpc: async () => null } };
const run = (env, fetchImpl, path, method = 'GET', body) => makeBridge({ env, fetchImpl, db, routes: [...palletRoutes, ...receivingRoutes] })(
  new Request(`https://x/functions/v1/nexus-bridge${path}`, { method, headers: { authorization: 'Bearer t', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }));

test('staging reads go to the Nexus test environment only, with the test key, never to the live host', async () => {
  hosts.length = 0;
  const r = await run(ENV, fake(), '/rcv/map'); assert.equal(r.status, 200);
  const s = await run(ENV, fake(), '/rcv/place', 'POST', { mode: 'status', pallet: 'SB-PAL-000001' }); assert.equal(s.status, 200);
  assert.ok(hosts.length >= 4); assert.ok(hosts.every((h) => h === 'avpoccnvjcavdzrebtpe.supabase.co'), hosts.join(','));
  assert.ok(!hosts.includes(LIVE_NEXUS_HOST));
});
test('an answer without the test-environment marker is not used (fails closed)', async () => {
  const r = await run(ENV, fake(null), '/rcv/map'); assert.notEqual(r.status, 200);
  const w = await run(ENV, fake('live'), '/rcv/map'); assert.notEqual(w.status, 200);
});
test('missing or wrong staging configuration: every route answers 503 and nothing is called', async () => {
  for (const env of [{ ...ENV, NEXUS_STAGING_URL: undefined }, { ...ENV, NEXUS_STAGING_URL: `https://${LIVE_NEXUS_HOST}/functions/v1/nexus` }, { ...ENV, NEXUS_STAGING_API_KEY: '' },
    { ...ENV, NEXUS_PRODUCTION_API_KEY: 'p' }, { ...ENV, SUPABASE_URL: 'https://poxlczzkpztmoiixyrth.supabase.co' }]) {
    let called = 0; const r = await run(env, async () => { called++; return new Response('{}'); }, '/rcv/map');
    assert.equal(r.status, 503); assert.equal(called, 0);
  }
});
test('the client refuses to send to an address that is not its mode\'s, even if the configuration object were altered', async () => {
  const cfg = { ...readConfig(ENV), base: `https://${LIVE_NEXUS_HOST}/functions/v1/nexus` }; let called = 0;
  const nx = nexusClient(cfg, async () => { called++; return new Response('{}'); });
  await assert.rejects(nx.call('GET', '/v1/map')); assert.equal(called, 0);
});
