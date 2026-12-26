'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../src/main/lib/db');
const roblox = require('../src/main/lib/roblox');
const { AuthError } = require('../src/main/auth');
const { QueueEngine } = require('../src/main/lib/queue');

const wasmDir = path.dirname(require.resolve('sql.js/dist/sql-wasm.wasm'));

function makeApi(overrides = {}) {
  const calls = { create: 0, grant: 0, quota: 0, op: 0 };
  const api = {
    calls,
    async getAssetQuotas() { calls.quota += 1; return { assetQuotas: [{ quotaType: 'RATE_LIMIT_UPLOAD', assetType: 'AUDIO', usage: '1', capacity: '100', period: 'MONTH', usageResetTime: '2099-01-01T00:00:00Z' }] }; },
    normalizeAudioQuota: roblox.normalizeAudioQuota,
    operationIdFrom: roblox.operationIdFrom,
    async createAudioAsset() { calls.create += 1; return { operationId: 'op-1' }; },
    async getOperation() { calls.op += 1; return { done: true, response: { assetId: '777', moderationResult: { moderationState: 'Approved' } } }; },
    async grantAssetPermissions() { calls.grant += 1; return { successAssetIds: [], errors: [] }; },
    ...overrides,
  };
  return api;
}

async function setup(apiOverrides = {}, authOverrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ram-queue-'));
  const store = await Store.open(wasmDir, null);
  const audioPath = path.join(dir, 'sound.mp3');
  fs.writeFileSync(audioPath, 'not-a-real-mp3-but-exists');
  const acct = store.upsertAccount({ user_id: '555', username: 'uploader', display_name: 'Uploader', avatar_url: '', scopes: '' });
  const file = store.addAudioFile({ path: audioPath, hash: 'hash-1', file_name: 'sound.mp3', format: 'mp3', size: 100, duration: 5, sample_rate: 44100, channels: 2, codec: 'mp3', asset_name: 'Sound One', description: 'desc', valid: true, issues: [] });
  const markNeedsReauth = [];
  const auth = {
    async getAccessToken() { return 'token-1'; },
    markNeedsReauth(accountId, reason) { markNeedsReauth.push({ accountId, reason }); store.updateAccount(accountId, { status: 'needs_reauth' }); },
    ...authOverrides,
  };
  const api = makeApi(apiOverrides);
  const events = [];
  const engine = new QueueEngine({ store, auth, api, emit: (_ev, data) => events.push(data), sleep: async () => {} });
  engine.pollIntervalMs = 1;
  const cleanup = () => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { store, acct, file, api, auth, engine, events, markNeedsReauth, dir, cleanup };
}

test('upload waits for Roblox confirmation, then records the asset', async () => {
  const ctx = await setup({
    async getOperation() { ctx.api.calls.op += 1; return { done: true, response: { assetId: '777', moderationResult: { moderationState: 'Approved' } } }; },
  });
  try {
    const t = ctx.store.createTask({ type: 'upload', account_id: ctx.acct.id, payload: { fileId: ctx.file.id, name: 'Sound One', description: 'desc' } });
    await ctx.engine.tick();
    const done = ctx.store.getTask(t.id);
    assert.equal(done.status, 'completed');
    assert.equal(done.attempts, 1);
    assert.equal(JSON.parse(done.result).assetId, '777');
    assert.equal(JSON.parse(done.result).moderationState, 'Approved');
    assert.equal(ctx.api.calls.create, 1);
    assert.equal(ctx.api.calls.op, 1);
    const assets = ctx.store.listAssets({});
    assert.equal(assets.length, 1);
    assert.equal(assets[0].asset_id, '777');
    assert.equal(assets[0].creator_user_id, '555');
    assert.equal(assets[0].file_hash, 'hash-1');
    const acct = ctx.store.getAccount(ctx.acct.id);
    assert.equal(acct.status, 'connected');
    assert.ok(JSON.parse(acct.quota_json).capacity === 100);
  } finally { ctx.cleanup(); }
});

test('a task is not successful while the Roblox operation is still pending', async () => {
  let polls = 0;
  const ctx = await setup({
    async getOperation() {
      polls += 1;
      if (polls < 3) return { done: false };
      return { done: true, response: { assetId: '888', moderationResult: { moderationState: 'PendingReview' } } };
    },
  });
  try {
    const t = ctx.store.createTask({ type: 'upload', account_id: ctx.acct.id, payload: { fileId: ctx.file.id } });
    await ctx.engine.tick();
    const done = ctx.store.getTask(t.id);
    assert.equal(done.status, 'completed');
    assert.equal(polls, 3);
    assert.equal(JSON.parse(done.result).moderationState, 'PendingReview');
  } finally { ctx.cleanup(); }
});

test('rate limits are retried with backoff and success on a later attempt', async () => {
  let n = 0;
  const ctx = await setup({
    async createAudioAsset() {
      ctx.api.calls.create += 1;
      n += 1;
      if (n === 1) throw new roblox.RobloxError('Too many requests', { status: 429, retryable: true, retryAfterMs: 5000 });
      return { operationId: 'op-2' };
    },
  });
  try {
    const t = ctx.store.createTask({ type: 'upload', account_id: ctx.acct.id, payload: { fileId: ctx.file.id } });
    await ctx.engine.tick();
    let row = ctx.store.getTask(t.id);
    assert.equal(row.status, 'queued');
    assert.equal(row.attempts, 1);
    assert.match(row.error, /retry 1\/5/);
    assert.ok(Date.parse(row.not_before) > Date.now());
    // Not picked again before not_before.
    await ctx.engine.tick();
    assert.equal(ctx.api.calls.create, 1);
    // After the retry time it runs again and completes.
    ctx.store.updateTask(t.id, { not_before: '2000-01-01T00:00:00.000Z' });
    await ctx.engine.tick();
    row = ctx.store.getTask(t.id);
    assert.equal(row.status, 'completed');
    assert.equal(row.attempts, 2);
    assert.equal(ctx.api.calls.create, 2);
    assert.equal(ctx.store.listAssets({}).length, 1);
  } finally { ctx.cleanup(); }
});

test('permanent errors fail immediately and are never retried automatically', async () => {
  const ctx = await setup({
    async createAudioAsset() {
      ctx.api.calls.create += 1;
      throw new roblox.RobloxError('Invalid audio file', { status: 400, retryable: false });
    },
  });
  try {
    const t = ctx.store.createTask({ type: 'upload', account_id: ctx.acct.id, payload: { fileId: ctx.file.id } });
    await ctx.engine.tick();
    const row = ctx.store.getTask(t.id);
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 1);
    assert.match(row.error, /Invalid audio file/);
    await ctx.engine.tick();
    assert.equal(ctx.api.calls.create, 1);
    assert.equal(ctx.store.listAssets({}).length, 0);
  } finally { ctx.cleanup(); }
});

test('retries stop at the maximum attempt count', async () => {
  const ctx = await setup({
    async createAudioAsset() {
      ctx.api.calls.create += 1;
      throw new roblox.RobloxError('Service unavailable', { status: 503, retryable: true });
    },
  });
  try {
    const t = ctx.store.createTask({ type: 'upload', account_id: ctx.acct.id, payload: { fileId: ctx.file.id } });
    ctx.store.updateTask(t.id, { attempts: 4 });
    await ctx.engine.tick();
    const row = ctx.store.getTask(t.id);
    assert.equal(row.status, 'failed');
    assert.equal(row.attempts, 5);
    assert.match(row.error, /gave up after 5 attempts/);
  } finally { ctx.cleanup(); }
});

test('quota exhaustion pauses the account instead of switching accounts', async () => {
  const ctx = await setup({
    async getAssetQuotas() {
      ctx.api.calls.quota += 1;
      return { assetQuotas: [{ quotaType: 'RATE_LIMIT_UPLOAD', assetType: 'AUDIO', usage: '10', capacity: '10', period: 'MONTH', usageResetTime: '2099-02-01T00:00:00Z' }] };
    },
  });
  try {
    const other = ctx.store.upsertAccount({ user_id: '556', username: 'other', display_name: '', avatar_url: '', scopes: '' });
    const t = ctx.store.createTask({ type: 'upload', account_id: ctx.acct.id, payload: { fileId: ctx.file.id } });
    await ctx.engine.tick();
    const row = ctx.store.getTask(t.id);
    assert.equal(row.status, 'queued');
    assert.equal(row.attempts, 0);
    assert.equal(row.error, null);
    assert.equal(ctx.api.calls.create, 0);
    assert.equal(ctx.store.getAccount(ctx.acct.id).status, 'quota_exhausted');
    const q = JSON.parse(ctx.store.getAccount(ctx.acct.id).quota_json);
    assert.equal(q.remaining, 0);
    assert.equal(q.resetsAt, '2099-02-01T00:00:00Z');
    assert.equal(ctx.store.getAccount(other.id).status, 'connected');
    // The other account is connected, but the task stays with its chosen account.
    await ctx.engine.tick();
    assert.equal(ctx.store.getTask(t.id).account_id, ctx.acct.id);
    assert.equal(ctx.api.calls.create, 0);
  } finally { ctx.cleanup(); }
});

test('an existing successful upload with the same file hash is reused, not uploaded twice', async () => {
  const ctx = await setup();
  try {
    ctx.store.addAsset({ asset_id: '111', account_id: ctx.acct.id, creator_user_id: '555', display_name: 'Existing', file_hash: 'hash-1', file_path: ctx.file.path });
    const t = ctx.store.createTask({ type: 'upload', account_id: ctx.acct.id, payload: { fileId: ctx.file.id } });
    await ctx.engine.tick();
    const row = ctx.store.getTask(t.id);
    assert.equal(row.status, 'completed');
    assert.equal(JSON.parse(row.result).assetId, '111');
    assert.equal(JSON.parse(row.result).reused, true);
    assert.equal(ctx.api.calls.create, 0);
    assert.equal(ctx.store.listAssets({}).length, 1);
  } finally { ctx.cleanup(); }
});

test('migration links old ID to the confirmed new ID and reuses it for the same old ID', async () => {
  const ctx = await setup();
  try {
    const t1 = ctx.store.createTask({ type: 'migration', account_id: ctx.acct.id, payload: { fileId: ctx.file.id, oldAssetId: '123', name: 'Old sound' } });
    const m1 = ctx.store.createMigration({ old_asset_id: '123', old_name: 'Old sound', account_id: ctx.acct.id, task_id: t1.id, instance_paths: ['Workspace.Plane.Sound'], upload_status: 'pending' });
    await ctx.engine.tick();
    const done = ctx.store.getTask(t1.id);
    assert.equal(done.status, 'completed');
    const m1b = ctx.store.getMigration(m1.id);
    assert.equal(m1b.new_asset_id, '777');
    assert.equal(m1b.upload_status, 'uploaded');
    assert.equal(m1b.replacement_status, 'not_applied');
    assert.ok(m1b.uploaded_at);
    const asset = ctx.store.listAssets({})[0];
    assert.equal(asset.old_asset_id, '123');
    assert.equal(ctx.api.calls.create, 1);

    const t2 = ctx.store.createTask({ type: 'migration', account_id: ctx.acct.id, payload: { fileId: ctx.file.id, oldAssetId: '123', name: 'Old sound' } });
    const m2 = ctx.store.createMigration({ old_asset_id: '123', old_name: 'Old sound', account_id: ctx.acct.id, task_id: t2.id, instance_paths: [], upload_status: 'pending' });
    await ctx.engine.tick();
    const row2 = ctx.store.getTask(t2.id);
    assert.equal(row2.status, 'completed');
    assert.equal(JSON.parse(row2.result).reused, true);
    assert.equal(ctx.store.getMigration(m2.id).new_asset_id, '777');
    assert.equal(ctx.store.getMigration(m2.id).upload_status, 'uploaded');
    assert.equal(ctx.api.calls.create, 1);
  } finally { ctx.cleanup(); }
});

test('permission task marks only Roblox-confirmed assets as granted', async () => {
  const ctx = await setup({
    async grantAssetPermissions() {
      ctx.api.calls.grant += 1;
      return { successAssetIds: [777], errors: [{ assetId: 778, code: 'NoPermission' }] };
    },
  });
  try {
    const exp = ctx.store.addExperience({ universe_id: '999', name: 'My Game', creator_name: 'me' });
    ctx.store.addAsset({ asset_id: '777', account_id: ctx.acct.id, creator_user_id: '555', display_name: 'A', file_hash: 'h7', file_path: ctx.file.path });
    ctx.store.associateExperienceAsset(exp.id, '777');
    ctx.store.associateExperienceAsset(exp.id, '778');
    const t = ctx.store.createTask({ type: 'permission', account_id: ctx.acct.id, payload: { experienceId: exp.id, universeId: '999', assetIds: ['777', '778'] } });
    await ctx.engine.tick();
    const row = ctx.store.getTask(t.id);
    assert.equal(row.status, 'completed');
    assert.doesNotThrow(() => 'result');
    const res = JSON.parse(row.result);
    assert.equal(res.okCount, 1);
    assert.equal(res.failCount, 1);
    const map = Object.fromEntries(ctx.store.listExperienceAssets(exp.id).map((r) => [r.asset_id, r]));
    assert.equal(map['777'].status, 'granted');
    assert.equal(map['778'].status, 'failed');
    assert.equal(map['778'].error, 'NoPermission');
    assert.equal(ctx.store.get('SELECT permission_status FROM assets WHERE asset_id = ?', ['777']).permission_status, 'granted');
    const expRow = ctx.store.listExperiences()[0];
    assert.equal(expRow.granted_count, 1);
    // Response never lists 778 as successful, so it must not be marked granted.
    assert.notEqual(map['778'].status, 'granted');
  } finally { ctx.cleanup(); }
});

test('an auth error marks the account as needing reconnection and fails the task clearly', async () => {
  const ctx = await setup({}, { async getAccessToken() { throw new AuthError('The Roblox sign-in expired.'); } });
  try {
    const t = ctx.store.createTask({ type: 'upload', account_id: ctx.acct.id, payload: { fileId: ctx.file.id } });
    await ctx.engine.tick();
    const row = ctx.store.getTask(t.id);
    assert.equal(row.status, 'failed');
    assert.match(row.error, /must be reconnected/);
    assert.equal(ctx.store.getAccount(ctx.acct.id).status, 'needs_reauth');
    assert.equal(ctx.markNeedsReauth.length, 1);
    assert.equal(ctx.api.calls.create, 0);
  } finally { ctx.cleanup(); }
});

test('recover() returns interrupted running tasks to the queue', async () => {
  const ctx = await setup();
  try {
    const t1 = ctx.store.createTask({ type: 'upload', account_id: ctx.acct.id, payload: { fileId: ctx.file.id }, status: 'running' });
    ctx.store.updateTask(t1.id, { attempts: 1 });
    const t2 = ctx.store.createTask({ type: 'upload', account_id: ctx.acct.id, payload: { fileId: ctx.file.id }, status: 'running' });
    ctx.store.updateTask(t2.id, { attempts: 5 });
    ctx.engine.recover();
    assert.equal(ctx.store.getTask(t1.id).status, 'queued');
    assert.equal(ctx.store.getTask(t2.id).status, 'failed');
    assert.match(ctx.store.getTask(t2.id).error, /Interrupted/);
  } finally { ctx.cleanup(); }
});

test('user-moved tasks are not switched automatically, but the queue respects an explicit move', async () => {
  const ctx = await setup();
  try {
    const other = ctx.store.upsertAccount({ user_id: '556', username: 'second', display_name: '', avatar_url: '', scopes: '' });
    const t = ctx.store.createTask({ type: 'upload', account_id: ctx.acct.id, payload: { fileId: ctx.file.id } });
    ctx.store.updateAccount(ctx.acct.id, { status: 'needs_reauth' });
    await ctx.engine.tick();
    assert.equal(ctx.store.getTask(t.id).status, 'queued');
    assert.equal(ctx.api.calls.create, 0);
    // Simulate the explicit IPC action "queue:move" by updating account_id to the connected account.
    ctx.store.updateTask(t.id, { account_id: other.id });
    await ctx.engine.tick();
    assert.equal(ctx.store.getTask(t.id).status, 'completed');
    assert.equal(ctx.api.calls.create, 1);
    assert.equal(ctx.store.listAssets({})[0].account_id, other.id);
  } finally { ctx.cleanup(); }
});
