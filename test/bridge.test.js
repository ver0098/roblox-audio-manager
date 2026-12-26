'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { Store } = require('../src/main/lib/db');
const { BridgeServer } = require('../src/main/bridge');

const wasmDir = path.dirname(require.resolve('sql.js/dist/sql-wasm.wasm'));
const TOKEN = 'test-token-abcdef';

async function startBridge() {
  const store = await Store.open(wasmDir, null);
  const bridge = new BridgeServer({ store, port: 0, token: TOKEN });
  const res = await bridge.start();
  assert.equal(res.ok, true);
  const port = bridge.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const call = async (method, route, body, token = TOKEN) => {
    const headers = {};
    if (token !== null) headers['x-ram-token'] = token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res2 = await fetch(base + route, { method, headers, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    return { status: res2.status, json: await res2.json() };
  };
  const cleanup = () => { bridge.stop(); store.close(); };
  return { store, bridge, port, call, cleanup };
}

test('bridge rejects requests without the pairing token', async () => {
  const ctx = await startBridge();
  try {
    const a = await ctx.call('GET', '/api/health', undefined, null);
    assert.equal(a.status, 401);
    assert.equal(a.json.ok, false);
    const b = await ctx.call('GET', '/api/health', undefined, 'wrong-token');
    assert.equal(b.status, 401);
    const c = await ctx.call('GET', '/api/health');
    assert.equal(c.status, 200);
    assert.equal(c.json.ok, true);
  } finally { ctx.cleanup(); }
});

test('manifest endpoint stores the scan with cleaned instances', async () => {
  const ctx = await startBridge();
  try {
    const manifest = {
      source: 'entire', universeId: '999', placeName: 'My Place', gameName: 'My Game',
      instances: [
        { name: 'Engine', path: 'Workspace.Plane.Sound', soundId: 'rbxassetid://123', assetId: '123', container: 'Workspace' },
        { name: 'Radio', path: 'Workspace.Car.Radio', soundId: 'rbxassetid://123', assetId: '123', container: 'Workspace' },
        { name: 'Typo', path: 'Workspace.X.Sound', soundId: 'rbxasset://sounds/x.mp3', assetId: null, container: 'Workspace' },
        null,
      ],
    };
    const res = await ctx.call('POST', '/api/manifest', manifest);
    assert.equal(res.status, 200);
    assert.equal(res.json.instanceCount, 3);
    assert.equal(res.json.uniqueAudioIds, 1);
    const scan = ctx.store.latestScan();
    assert.equal(scan.id, res.json.scanId);
    assert.equal(scan.universe_id, '999');
    assert.equal(scan.instance_count, 3);
    const stored = JSON.parse(scan.manifest_json);
    assert.equal(stored.instances.length, 3);
    assert.equal(stored.instances[2].assetId, null);
    assert.equal(stored.instances[0].path, 'Workspace.Plane.Sound');
  } finally { ctx.cleanup(); }
});

test('mappings endpoint lists completed migrations and reports applied/undone status', async () => {
  const ctx = await startBridge();
  try {
    const acct = ctx.store.upsertAccount({ user_id: '5', username: 'dev', display_name: '', avatar_url: '', scopes: '' });
    const m = ctx.store.createMigration({ old_asset_id: '100', old_name: 'Old', account_id: acct.id, instance_paths: ['Workspace.A.Sound'] });
    // Not uploaded yet: must not appear.
    let list = await ctx.call('GET', '/api/mappings');
    assert.equal(list.json.mappings.length, 0);
    ctx.store.updateMigration(m.id, { new_asset_id: '200', upload_status: 'uploaded', uploaded_at: new Date().toISOString() });
    list = await ctx.call('GET', '/api/mappings');
    assert.equal(list.json.mappings.length, 1);
    assert.deepEqual(
      { oldAssetId: list.json.mappings[0].oldAssetId, newAssetId: list.json.mappings[0].newAssetId, replacementStatus: list.json.mappings[0].replacementStatus },
      { oldAssetId: '100', newAssetId: '200', replacementStatus: 'not_applied' });

    const applied = await ctx.call('POST', '/api/replaced', { applied: [{ oldAssetId: '100', newAssetId: '200', count: 3 }], undone: [] });
    assert.equal(applied.status, 200);
    assert.equal(applied.json.updated, 1);
    assert.equal(ctx.store.getMigration(m.id).replacement_status, 'applied');

    const undone = await ctx.call('POST', '/api/replaced', { applied: [], undone: [{ oldAssetId: '100', newAssetId: '200', count: 3 }] });
    assert.equal(undone.json.updated, 1);
    assert.equal(ctx.store.getMigration(m.id).replacement_status, 'undone');
  } finally { ctx.cleanup(); }
});

test('bridge validates JSON bodies and unknown routes', async () => {
  const ctx = await startBridge();
  try {
    const bad = await ctx.call('POST', '/api/manifest', '{not json');
    assert.equal(bad.status, 400);
    const unknown = await ctx.call('GET', '/api/nope');
    assert.equal(unknown.status, 404);
    const unknownPost = await ctx.call('POST', '/api/nope', {});
    assert.equal(unknownPost.status, 404);
    const empty = await ctx.call('POST', '/api/manifest', {});
    assert.equal(empty.status, 200);
    assert.equal(empty.json.instanceCount, 0);
  } finally { ctx.cleanup(); }
});
