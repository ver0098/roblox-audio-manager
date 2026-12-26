'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/lib/db');

const wasmDir = path.dirname(require.resolve('sql.js/dist/sql-wasm.wasm'));

test('settings, accounts and quotas round-trip', async () => {
  const store = await Store.open(wasmDir, null);
  store.setSetting('oauth_client_id', 'abc');
  assert.equal(store.getSetting('oauth_client_id'), 'abc');
  assert.equal(store.getSetting('missing', 'fallback'), 'fallback');

  const a = store.upsertAccount({ user_id: '123', username: 'alice', display_name: 'Alice', avatar_url: '', scopes: 'openid' });
  assert.equal(a.status, 'connected');
  store.updateAccount(a.id, { status: 'quota_exhausted', quota_json: JSON.stringify({ usage: 100, capacity: 100 }) });
  assert.equal(store.getAccount(a.id).status, 'quota_exhausted');

  // Disallowed fields (like id / user_id) are ignored by the whitelist.
  store.updateAccount(a.id, { user_id: '999', username: 'alice2' });
  const fresh = store.getAccount(a.id);
  assert.equal(fresh.user_id, '123');
  assert.equal(fresh.username, 'alice2');

  // Re-connecting the same Roblox user updates the existing row.
  const again = store.upsertAccount({ user_id: '123', username: 'alice3', display_name: 'Alice', avatar_url: 'x', scopes: 'openid profile' });
  assert.equal(again.id, a.id);
  assert.equal(again.status, 'connected');
  assert.equal(store.listAccounts().length, 1);
  store.close();
});

test('audio files, tasks and queue recovery fields', async () => {
  const store = await Store.open(wasmDir, null);
  const f = store.addAudioFile({ path: 'C:/x/a.wav', hash: 'h1', file_name: 'a.wav', format: 'wav', size: 1000, duration: 3, sample_rate: 44100, channels: 2, codec: 'pcm', asset_name: 'A', description: '', valid: true, issues: [] });
  assert.equal(store.getAudioFile(f.id).valid, 1);
  store.updateAudioFile(f.id, { valid: 0, issues_json: '[]', asset_name: 'B' });
  assert.equal(store.getAudioFile(f.id).valid, 0);
  assert.equal(store.getAudioFile(f.id).asset_name, 'B');

  const acct = store.upsertAccount({ user_id: '1', username: 'u', display_name: '', avatar_url: '', scopes: '' });
  const t = store.createTask({ type: 'upload', account_id: acct.id, payload: { fileId: f.id } });
  assert.equal(t.status, 'queued');
  store.updateTask(t.id, { status: 'running', attempts: 1, progress: 0.4, error: 'x', ignored_field: 'nope' });
  const t2 = store.getTask(t.id);
  assert.equal(t2.status, 'running');
  assert.equal(t2.attempts, 1);
  assert.equal(t2.ignored_field, undefined);
  store.removeAudioFile(f.id);
  assert.equal(store.getAudioFile(f.id), null);
  store.close();
});

test('asset library dedupe, folders and filters', async () => {
  const store = await Store.open(wasmDir, null);
  const acct = store.upsertAccount({ user_id: '42', username: 'creator', display_name: '', avatar_url: '', scopes: '' });
  const a = store.addAsset({ asset_id: '900', account_id: acct.id, creator_user_id: '42', display_name: 'Engine loop', file_hash: 'hh', file_path: 'C:/x/a.mp3' });
  assert.ok(a.id);
  const reusable = store.findReusableAsset('hh', '42');
  assert.equal(reusable.asset_id, '900');
  assert.equal(store.findReusableAsset('hh', '43'), null);

  // Duplicate (asset_id, account_id) is rejected by the UNIQUE constraint.
  assert.throws(() => store.addAsset({ asset_id: '900', account_id: acct.id, creator_user_id: '42', display_name: 'dup' }));

  const folder = store.addFolder('Aircraft');
  store.updateAsset(a.id, { folder_id: folder.id, category: 'SFX' });
  assert.equal(store.listAssets({ search: 'Engine' }).length, 1);
  assert.equal(store.listAssets({ search: 'nomatch' }).length, 0);
  assert.equal(store.listAssets({ folderId: folder.id }).length, 1);
  assert.equal(store.listAssets({ accountId: acct.id, category: 'SFX' }).length, 1);
  assert.equal(store.listAssets({ dateFrom: '2000-01-01' }).length, 1);
  assert.equal(store.listAssets({ dateTo: '2000-01-01' }).length, 0);

  store.deleteFolder(folder.id);
  assert.equal(store.get('SELECT folder_id FROM assets WHERE id = ?', [a.id]).folder_id, null);
  store.close();
});

test('experiences, associations and permission status', async () => {
  const store = await Store.open(wasmDir, null);
  const e = store.addExperience({ universe_id: '555', name: 'Test Place', creator_name: 'me' });
  assert.equal(e.universe_id, '555');
  store.associateExperienceAsset(e.id, '900');
  store.associateExperienceAsset(e.id, '901');
  store.setExperienceAssetStatus(e.id, '900', 'granted', null);
  store.setExperienceAssetStatus(e.id, '901', 'failed', 'NoPermission');
  const rows = store.listExperienceAssets(e.id);
  const byId = Object.fromEntries(rows.map((r) => [r.asset_id, r]));
  assert.equal(byId['900'].status, 'granted');
  assert.equal(byId['901'].status, 'failed');
  assert.equal(byId['901'].error, 'NoPermission');
  store.removeExperienceAsset(e.id, '901');
  assert.equal(store.listExperienceAssets(e.id).length, 1);
  const list = store.listExperiences();
  assert.equal(list[0].asset_count, 1);
  assert.equal(list[0].granted_count, 1);
  store.close();
});

test('migrations history and database persistence to disk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ram-test-'));
  const dbPath = path.join(dir, 'ram.db');
  try {
    const store = await Store.open(wasmDir, dbPath);
    const acct = store.upsertAccount({ user_id: '7', username: 'migrator', display_name: '', avatar_url: '', scopes: '' });
    const m = store.createMigration({ old_asset_id: '111', old_name: 'Old sound', account_id: acct.id, instance_paths: ['Workspace.Plane.Sound'] });
    assert.equal(m.upload_status, 'pending');
    store.updateMigration(m.id, { new_asset_id: '222', upload_status: 'uploaded', replacement_status: 'applied', uploaded_at: new Date().toISOString() });
    assert.equal(store.latestCompletedMigration('111').new_asset_id, '222');
    assert.equal(store.latestCompletedMigration('999'), null);
    store.flush();
    store.close();

    // Re-open: data must still be there.
    const store2 = await Store.open(wasmDir, dbPath);
    const list = store2.listMigrations();
    assert.equal(list.length, 1);
    assert.equal(list[0].old_asset_id, '111');
    assert.equal(list[0].new_asset_id, '222');
    assert.equal(store2.listAccounts().length, 1);
    assert.deepEqual(JSON.parse(list[0].instance_paths_json), ['Workspace.Plane.Sound']);
    store2.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
