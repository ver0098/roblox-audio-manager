'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, protocol, safeStorage, Menu } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { Store, parseJson, nowIso } = require('./lib/db');
const media = require('./lib/media');
const roblox = require('./lib/roblox');
const { Secrets } = require('./secrets');
const { AuthService } = require('./auth');
const { QueueEngine } = require('./lib/queue');
const { BridgeServer } = require('./bridge');

protocol.registerSchemesAsPrivileged([
  { scheme: 'ram-media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

const SMOKE_ARG = process.argv.find((a) => a.startsWith('--smoke='));
const SMOKE_PATH = SMOKE_ARG ? SMOKE_ARG.slice('--smoke='.length) : null;
const DEBUG = process.argv.includes('--verbose') || Boolean(SMOKE_PATH);

let mainWindow = null;
let store = null;
let secrets = null;
let auth = null;
let engine = null;
let bridge = null;
let DATA_DIR = '';
let CONVERTED_DIR = '';
let PLUGIN_DIR = '';
const assetDetailsCache = new Map();
const quotaLocks = new Set();

function emitChanged(reason = 'changed') {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('ram:changed', { reason });
}

const ok = (data) => ({ ok: true, data });
const fail = (err) => ({ ok: false, error: err && err.message ? err.message : String(err), code: (err && err.code) || null });
function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try { return ok(await fn(...args)); } catch (err) {
      if (DEBUG) console.error(`[ipc ${channel}]`, err);
      return fail(err);
    }
  });
}

// ---------- path safety ----------
function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// ---------- helpers ----------
function tools() {
  return media.resolveTools({
    ffmpegPath: store.getSetting('ffmpeg_path', ''),
    ffprobePath: store.getSetting('ffprobe_path', ''),
  });
}

function publicSettings() {
  const t = tools();
  return {
    oauthClientId: store.getSetting('oauth_client_id', ''),
    oauthRedirectPort: auth.clientConfig().redirectPort,
    oauthScopes: auth.clientConfig().scopes,
    oauthRedirectUri: auth.redirectUri(),
    hasClientSecret: Boolean(secrets.getClientSecret()),
    bridgePort: Number(store.getSetting('bridge_port', 47824)) || 47824,
    bridgeToken: store.getSetting('bridge_token', ''),
    bridgeRunning: Boolean(bridge && bridge.server),
    bridgeError: bridge ? bridge.error : null,
    ffmpegPath: store.getSetting('ffmpeg_path', ''),
    ffprobePath: store.getSetting('ffprobe_path', ''),
    ffmpegAvailable: t.ffmpegAvailable,
    ffprobeAvailable: t.ffprobeAvailable,
    queuePaused: Boolean(store.getSetting('queue_paused', false)),
    activeAccountId: store.getSetting('active_account_id', null),
    dataDir: DATA_DIR,
    conversionDir: CONVERTED_DIR,
    pluginDir: PLUGIN_DIR,
    version: app.getVersion(),
  };
}

function publicAccount(a) {
  if (!a) return null;
  return {
    id: a.id, user_id: a.user_id, username: a.username, display_name: a.display_name,
    avatar_url: a.avatar_url, status: a.status, scopes: a.scopes,
    quota: parseJson(a.quota_json, null), quota_checked_at: a.quota_checked_at,
    created_at: a.created_at, last_used_at: a.last_used_at,
  };
}

function publicTask(t) {
  if (!t) return null;
  const acct = t.account_id ? store.getAccount(t.account_id) : null;
  return {
    id: t.id, type: t.type, account_id: t.account_id, account_username: acct ? acct.username : null,
    status: t.status, stage: t.stage, progress: t.progress, attempts: t.attempts,
    payload: parseJson(t.payload, {}), result: parseJson(t.result, null), error: t.error,
    not_before: t.not_before, created_at: t.created_at, updated_at: t.updated_at,
    started_at: t.started_at, finished_at: t.finished_at,
  };
}

function publicFile(f) {
  if (!f) return null;
  return {
    id: f.id, path: f.path, hash: f.hash, file_name: f.file_name, format: f.format, size: f.size,
    duration: f.duration, sample_rate: f.sample_rate, channels: f.channels, codec: f.codec,
    asset_name: f.asset_name, description: f.description, valid: Boolean(f.valid),
    issues: parseJson(f.issues_json, []), converted_path: f.converted_path, created_at: f.created_at,
    upload_path: f.converted_path || f.path,
  };
}

function publicMigration(m) {
  return { ...m, instance_paths: parseJson(m.instance_paths_json, []) };
}

function buildDashboard() {
  const accounts = store.listAccounts().map(publicAccount);
  const assetCount = store.get('SELECT COUNT(*) AS c FROM assets').c;
  const totals = store.all("SELECT status, type, COUNT(*) AS c FROM tasks GROUP BY status, type");
  let pending = 0, running = 0, failed = 0, completed = 0, migrated = 0;
  for (const row of totals) {
    if (row.status === 'queued') pending += row.c;
    else if (row.status === 'running') running += row.c;
    else if (row.status === 'failed') failed += row.c;
    else if (row.status === 'completed') { completed += row.c; if (row.type === 'migration') migrated += row.c; }
  }
  const scans = store.listScans(10).map((s) => ({ id: s.id, source: s.source, game_name: s.game_name, place_name: s.place_name, instance_count: s.instance_count, created_at: s.created_at }));
  return {
    accounts,
    counts: { assets: assetCount, pending, running, failed, completed, migrated },
    recentAssets: store.listAssets({}).slice(0, 8),
    recentMigrations: store.listMigrations().slice(0, 8).map(publicMigration),
    activity: store.listActivity(25),
    scans,
    experiences: store.listExperiences().length,
    queuePaused: Boolean(store.getSetting('queue_paused', false)),
  };
}

async function refreshAccountQuota(accountId, force = true) {
  if (quotaLocks.has(accountId)) return;
  quotaLocks.add(accountId);
  try {
    const acct = store.getAccount(accountId);
    if (!acct || acct.status === 'disconnected') return;
    const token = await auth.getAccessToken(accountId);
    await engine.ensureQuota(acct, token, force);
  } catch (err) {
    if (err && err.name === 'AuthError') return; // status already updated
    throw err;
  } finally {
    quotaLocks.delete(accountId);
  }
}

async function cachedAssetDetails(assetId) {
  const key = String(assetId);
  const hit = assetDetailsCache.get(key);
  if (hit && Date.now() - hit.t < 6 * 3600 * 1000) return hit.data;
  const data = await roblox.getAssetPublicDetails(key);
  assetDetailsCache.set(key, { t: Date.now(), data });
  return data;
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function addFiles(paths) {
  const t = tools();
  const added = [];
  const skipped = [];
  const duplicates = [];
  const errors = [];
  const existing = store.listAudioFiles();
  const existingPaths = new Set(existing.map((f) => path.resolve(f.path).toLowerCase()));
  const hashOwners = new Map();
  for (const f of existing) if (f.hash) hashOwners.set(f.hash, f);
  const allPaths = [];
  for (const p of paths || []) {
    try {
      const st = fs.statSync(p);
      if (st.isDirectory()) allPaths.push(...media.scanFolderForAudio(p, true));
      else if (st.isFile()) allPaths.push(p);
    } catch (err) {
      errors.push({ path: String(p), error: err.message });
    }
  }
  for (const p of allPaths) {
    const resolved = path.resolve(p);
    const ext = path.extname(resolved).slice(1).toLowerCase();
    if (!media.SUPPORTED_FORMATS.includes(ext)) { skipped.push({ path: resolved, reason: 'Unsupported format (use mp3, wav, ogg or flac)' }); continue; }
    if (existingPaths.has(resolved.toLowerCase())) { skipped.push({ path: resolved, reason: 'Already in the file list' }); continue; }
    try {
      const info = await media.inspectAudioFile(resolved, t);
      const dup = hashOwners.get(info.hash);
      if (dup) { duplicates.push({ path: resolved, duplicateOf: dup.id, duplicateName: dup.file_name }); continue; }
      const rec = store.addAudioFile({ ...info, asset_name: path.basename(resolved, path.extname(resolved)), description: '' });
      existingPaths.add(resolved.toLowerCase());
      hashOwners.set(info.hash, rec);
      added.push(publicFile(rec));
    } catch (err) {
      errors.push({ path: resolved, error: err.message });
    }
  }
  if (added.length) store.addActivity('file', `Imported ${added.length} audio file(s) for upload.`, 'info');
  if (added.length) emitChanged('files');
  return { added, skipped, duplicates, errors };
}

function serveAudioFile(request, filePath) {
  const stat = fs.statSync(filePath);
  const type = media.contentTypeFor(filePath);
  const range = request.headers.get('range');
  const baseHeaders = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m) {
      let start = m[1] === '' ? Math.max(0, stat.size - Number(m[2])) : Number(m[1]);
      let end = m[1] !== '' && m[2] !== '' ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= stat.size) {
        return new Response('Range not satisfiable', { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
      }
      const stream = fs.createReadStream(filePath, { start, end });
      return new Response(Readable.toWeb(stream), {
        status: 206,
        headers: { ...baseHeaders, 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': String(end - start + 1) },
      });
    }
  }
  const stream = fs.createReadStream(filePath);
  return new Response(Readable.toWeb(stream), { status: 200, headers: { ...baseHeaders, 'Content-Length': String(stat.size) } });
}

// ---------- IPC registration ----------
function registerIpc() {
  // ----- settings -----
  handle('settings:get', async () => publicSettings());
  handle('settings:save', async (patch = {}) => {
    if (patch.oauthClientId !== undefined) store.setSetting('oauth_client_id', String(patch.oauthClientId).trim());
    if (patch.oauthClientSecret !== undefined) secrets.setClientSecret(String(patch.oauthClientSecret).trim());
    if (patch.oauthRedirectPort !== undefined) {
      const port = Number(patch.oauthRedirectPort);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('OAuth redirect port must be a whole number between 1024 and 65535.');
      store.setSetting('oauth_redirect_port', port);
    }
    if (patch.oauthScopes !== undefined) {
      const scopes = String(patch.oauthScopes).trim();
      if (!/^[A-Za-z0-9_.:\- ]+$/.test(scopes)) throw new Error('Scopes may only contain letters, digits, spaces, dots, colons, underscores and hyphens.');
      store.setSetting('oauth_scopes', scopes || 'openid profile asset:read asset:write asset-permissions:write');
    }
    if (patch.ffmpegPath !== undefined) store.setSetting('ffmpeg_path', String(patch.ffmpegPath).trim());
    if (patch.ffprobePath !== undefined) store.setSetting('ffprobe_path', String(patch.ffprobePath).trim());
    if (patch.bridgePort !== undefined) {
      const port = Number(patch.bridgePort);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Studio bridge port must be a whole number between 1024 and 65535.');
      store.setSetting('bridge_port', port);
      if (bridge) {
        bridge.stop();
        bridge = new BridgeServer({ store, port, token: store.getSetting('bridge_token', ''), emit: (ev, data) => emitChanged((data && data.reason) || 'bridge') });
        const res = await bridge.start();
        if (!res.ok) store.addActivity('bridge', `Studio bridge could not start on port ${port}: ${res.error}`, 'warn');
      }
    }
    store.addActivity('settings', 'Settings updated.', 'info');
    emitChanged('settings');
    return publicSettings();
  });

  // ----- accounts -----
  handle('account:connect', async () => {
    const account = await auth.connectAccount();
    store.setSetting('active_account_id', account.id);
    try { await refreshAccountQuota(account.id, true); } catch { /* quota is optional */ }
    emitChanged('accounts');
    return publicAccount(store.getAccount(account.id));
  });
  handle('account:disconnect', async ({ id }) => {
    await auth.disconnectAccount(id);
    emitChanged('accounts');
    return true;
  });
  handle('account:remove', async ({ id }) => {
    const acct = store.getAccount(id);
    if (!acct) throw new Error('Account not found.');
    const active = store.all("SELECT id FROM tasks WHERE account_id = ? AND status IN ('queued','running')", [id]);
    if (active.length) throw new Error(`This account has ${active.length} unfinished task(s). Cancel or reassign them before removing it.`);
    await auth.disconnectAccount(id, { revoke: true });
    store.deleteAccount(id);
    if (Number(store.getSetting('active_account_id', 0)) === Number(id)) store.setSetting('active_account_id', null);
    store.addActivity('account', `Removed account @${acct.username}.`, 'info');
    emitChanged('accounts');
    return true;
  });
  handle('account:setActive', async ({ id }) => {
    const acct = store.getAccount(id);
    if (!acct) throw new Error('Account not found.');
    store.setSetting('active_account_id', acct.id);
    emitChanged('accounts');
    return true;
  });
  handle('account:refreshQuota', async ({ id }) => {
    const acct = store.getAccount(id);
    if (!acct) throw new Error('Account not found.');
    if (acct.status === 'disconnected' || acct.status === 'needs_reauth') throw new Error(`@${acct.username} is not connected. Connect it again first.`);
    await refreshAccountQuota(acct.id, true);
    emitChanged('accounts');
    const fresh = store.getAccount(id);
    return { account: publicAccount(fresh), warning: acct.quota_checked_at === fresh.quota_checked_at ? 'Roblox did not return quota information (the quota endpoint is beta and may be unavailable).' : null };
  });

  // ----- files -----
  handle('files:pick', async ({ mode = 'files' } = {}) => {
    const props = mode === 'folder' ? ['openDirectory'] : ['openFile', 'multiSelections'];
    const res = await dialog.showOpenDialog(mainWindow, {
      title: mode === 'folder' ? 'Import a folder of audio' : 'Import audio files',
      properties: props,
      filters: mode === 'folder' ? undefined : [{ name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'flac'] }],
    });
    if (res.canceled) return [];
    return res.filePaths;
  });
  handle('files:add', async ({ paths }) => addFiles(paths || []));
  handle('files:list', async () => store.listAudioFiles().map(publicFile));
  handle('files:update', async ({ id, fields = {} }) => {
    const allowed = {};
    if (fields.asset_name !== undefined) allowed.asset_name = String(fields.asset_name).slice(0, 200);
    if (fields.description !== undefined) allowed.description = String(fields.description).slice(0, 1000);
    store.updateAudioFile(id, allowed);
    emitChanged('files');
    return publicFile(store.getAudioFile(id));
  });
  handle('files:remove', async ({ id }) => {
    const busy = store.get("SELECT id FROM tasks WHERE status IN ('queued','running') AND payload LIKE ? LIMIT 1", [`%"fileId":${Number(id)}%`]);
    if (busy) throw new Error('This file is used by an unfinished task. Cancel or finish that task first.');
    store.removeAudioFile(id);
    emitChanged('files');
    return true;
  });
  handle('files:convert', async ({ id, trim = false, bitrate = '128k' }) => {
    const file = store.getAudioFile(id);
    if (!file) throw new Error('File not found.');
    const t = tools();
    if (!t.ffmpegAvailable) throw new Error('FFmpeg is not available. Install FFmpeg or set the FFmpeg path in Settings.');
    if (!['128k', '96k', '64k'].includes(bitrate)) throw new Error('Unsupported bitrate option.');
    const issues = parseJson(file.issues_json, []);
    const hasDuration = issues.some((i) => i.code === 'DURATION');
    const safeName = path.basename(file.file_name, path.extname(file.file_name)).replace(/[^\w\-]+/g, '_').slice(0, 60) || 'audio';
    const out = path.join(CONVERTED_DIR, `${safeName}_${file.id}_${Date.now()}.mp3`);
    store.addActivity('file', `Converting "${file.file_name}" to MP3 locally with FFmpeg${hasDuration && trim ? ' (trimmed to 7:00)' : ''}.`, 'info');
    // Trim to 419 s, not 420 s: MP3 encoder padding can push the result just over 7:00.
    await media.convertToMp3(file.path, out, { ffmpeg: t.ffmpeg, bitrate, sampleRate: 44100, channels: 2, trimTo: hasDuration && trim ? media.MAX_DURATION - 1 : null });
    const info = await media.inspectAudioFile(out, t);
    store.updateAudioFile(id, {
      converted_path: out, format: info.format, size: info.size, duration: info.duration, sample_rate: info.sample_rate,
      channels: info.channels, codec: info.codec, issues_json: JSON.stringify(info.issues), valid: info.valid ? 1 : 0,
    });
    store.addActivity('file', info.valid ? `Converted "${file.file_name}" to a Roblox-compatible MP3.` : `Converted "${file.file_name}", but issues remain.`, info.valid ? 'success' : 'warn');
    emitChanged('files');
    return { file: publicFile(store.getAudioFile(id)), valid: info.valid, issues: info.issues };
  });

  // ----- upload / queue -----
  handle('upload:enqueue', async ({ fileIds = [], accountId }) => {
    const acct = store.getAccount(accountId);
    if (!acct) throw new Error('Choose a connected account for this batch.');
    if (acct.status !== 'connected') throw new Error(`@${acct.username} is not ready (status: ${acct.status.replace('_', ' ')}). Choose another account or reconnect it.`);
    if (!fileIds.length) throw new Error('Select at least one audio file.');
    const files = fileIds.map((id) => store.getAudioFile(id)).filter(Boolean);
    const invalid = files.filter((f) => !f.valid);
    if (invalid.length) throw new Error(`Fix or convert these files before uploading: ${invalid.map((f) => f.file_name).join(', ')}`);
    const tasks = [];
    for (const f of files) {
      const task = store.createTask({ type: 'upload', account_id: acct.id, payload: { fileId: f.id, name: f.asset_name || f.file_name, description: f.description || '' } });
      tasks.push(task.id);
    }
    store.addActivity('upload', `Queued ${files.length} upload(s) for @${acct.username}.`, 'info');
    emitChanged('queue');
    engine.wake();
    return { taskIds: tasks };
  });
  handle('queue:state', async () => {
    const tasks = store.listTasks(300).map(publicTask);
    const counts = { queued: 0, running: 0, completed: 0, failed: 0, canceled: 0 };
    for (const t of tasks) if (t.status in counts) counts[t.status] += 1;
    return { paused: Boolean(store.getSetting('queue_paused', false)), tasks, counts, accounts: store.listAccounts().map(publicAccount) };
  });
  handle('queue:pause', async () => {
    store.setSetting('queue_paused', true);
    store.addActivity('queue', 'Queue paused by the user.', 'info');
    emitChanged('queue');
    return true;
  });
  handle('queue:resume', async () => {
    store.setSetting('queue_paused', false);
    store.addActivity('queue', 'Queue resumed by the user.', 'info');
    emitChanged('queue');
    engine.wake();
    return true;
  });
  handle('queue:retry', async ({ id }) => {
    const task = store.getTask(id);
    if (!task) throw new Error('Task not found.');
    if (!['failed', 'canceled'].includes(task.status)) throw new Error('Only failed or canceled tasks can be retried.');
    const acct = store.getAccount(task.account_id);
    if (!acct || acct.status === 'disconnected') throw new Error('The task account is no longer connected. Reassign the task to a connected account instead.');
    if (acct.status === 'needs_reauth') throw new Error(`Reconnect @${acct.username} before retrying.`);
    store.updateTask(id, { status: 'queued', attempts: 0, error: null, progress: 0, stage: null, not_before: null, finished_at: null });
    if (task.type === 'migration') {
      const m = store.findMigrationByTask(id);
      if (m) store.updateMigration(m.id, { upload_status: 'pending' });
    }
    emitChanged('queue');
    engine.wake();
    return publicTask(store.getTask(id));
  });
  handle('queue:cancel', async ({ id }) => {
    const task = store.getTask(id);
    if (!task) throw new Error('Task not found.');
    if (task.status !== 'queued') throw new Error('Only queued tasks can be canceled. A task that is already running finishes first.');
    store.updateTask(id, { status: 'canceled', stage: null, progress: 0, finished_at: nowIso() });
    if (task.type === 'migration') {
      const m = store.findMigrationByTask(id);
      if (m && m.upload_status === 'pending') store.updateMigration(m.id, { upload_status: 'canceled' });
    }
    emitChanged('queue');
    return publicTask(store.getTask(id));
  });
  handle('queue:remove', async ({ id }) => {
    const task = store.getTask(id);
    if (!task) return true;
    if (task.status === 'running') throw new Error('A running task cannot be removed. Wait for it to finish.');
    if (task.type === 'migration') {
      const m = store.findMigrationByTask(id);
      if (m && !m.new_asset_id) store.deleteMigration(m.id);
    }
    store.deleteTask(id);
    emitChanged('queue');
    return true;
  });
  handle('queue:clearFinished', async () => {
    store.run("DELETE FROM tasks WHERE status IN ('completed','failed','canceled')");
    emitChanged('queue');
    return true;
  });
  handle('queue:move', async ({ id, accountId }) => {
    const task = store.getTask(id);
    if (!task) throw new Error('Task not found.');
    if (task.status !== 'queued') throw new Error('Only queued tasks can be moved to another account. This is a manual choice by you; the app never moves tasks on its own.');
    const acct = store.getAccount(accountId);
    if (!acct) throw new Error('Account not found.');
    if (acct.status !== 'connected') throw new Error(`@${acct.username} is not connected (status: ${acct.status.replace('_', ' ')}).`);
    if (Number(task.account_id) === Number(acct.id)) return publicTask(task);
    store.updateTask(id, { account_id: acct.id });
    if (task.type === 'migration') {
      const m = store.findMigrationByTask(id);
      if (m) store.updateMigration(m.id, { account_id: acct.id });
    }
    store.addActivity('queue', `You moved task #${id} to @${acct.username}.`, 'info');
    emitChanged('queue');
    engine.wake();
    return publicTask(store.getTask(id));
  });

  // ----- dashboard -----
  handle('app:dashboard', async () => buildDashboard());
  handle('app:state', async () => ({ settings: publicSettings(), dashboard: buildDashboard(), activeAccountId: store.getSetting('active_account_id', null) }));

  // ----- library -----
  function libraryFilters(filters = {}) {
    return {
      search: String(filters.search || '').trim(),
      accountId: filters.accountId ? Number(filters.accountId) : null,
      folderId: filters.folderId === 'none' ? 'none' : (filters.folderId ? Number(filters.folderId) : null),
      category: filters.category || null,
      dateFrom: filters.dateFrom || null,
      dateTo: filters.dateTo || null,
    };
  }
  handle('library:data', async ({ filters } = {}) => {
    const list = store.listAssets(libraryFilters(filters));
    return {
      assets: list,
      folders: store.listFolders(),
      accounts: store.listAccounts().map(publicAccount),
      categories: store.all('SELECT DISTINCT category FROM assets ORDER BY category').map((r) => r.category),
      migrations: store.listMigrations().map(publicMigration),
      migrationCount: store.get('SELECT COUNT(*) AS c FROM migrations').c,
    };
  });
  handle('library:update', async ({ id, fields = {} }) => {
    const allowed = {};
    if (fields.display_name !== undefined) allowed.display_name = String(fields.display_name).slice(0, 200);
    if (fields.description !== undefined) allowed.description = String(fields.description).slice(0, 1000);
    if (fields.category !== undefined) allowed.category = String(fields.category).trim().slice(0, 60) || 'Uncategorized';
    if (fields.folder_id !== undefined) allowed.folder_id = fields.folder_id ? Number(fields.folder_id) : null;
    store.updateAsset(id, allowed);
    emitChanged('library');
    return store.get('SELECT * FROM assets WHERE id = ?', [id]);
  });
  handle('library:folders:add', async ({ name }) => {
    const clean = String(name || '').trim().slice(0, 60);
    if (!clean) throw new Error('Enter a folder name.');
    return store.addFolder(clean);
  });
  handle('library:folders:delete', async ({ id }) => {
    store.deleteFolder(Number(id));
    emitChanged('library');
    return true;
  });
  handle('library:export', async ({ format = 'json', filters = {} } = {}) => {
    const rows = store.listAssets(libraryFilters(filters));
    const migrations = store.listMigrations();
    const ext = format === 'csv' ? 'csv' : 'json';
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Export audio library',
      defaultPath: `roblox-audio-library-${new Date().toISOString().slice(0, 10)}.${ext}`,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    let out;
    if (ext === 'json') {
      out = JSON.stringify({ exportedAt: nowIso(), assets: rows, migrations }, null, 2);
    } else {
      const esc = (v) => `"${String(v === null || v === undefined ? '' : v).replace(/"/g, '""')}"`;
      const header = ['assetId', 'displayName', 'account', 'moderation', 'uploadedAt', 'oldAssetId', 'category', 'folder', 'description'];
      const lines = [header.join(',')];
      for (const a of rows) lines.push([a.asset_id, a.display_name, a.account_username, a.moderation_state, a.uploaded_at, a.old_asset_id, a.category, a.folder_name, a.description].map(esc).join(','));
      out = lines.join('\r\n');
    }
    fs.writeFileSync(res.filePath, out, 'utf8');
    store.addActivity('library', `Exported ${rows.length} library item(s) to ${path.basename(res.filePath)}.`, 'info');
    return { canceled: false, path: res.filePath, count: rows.length };
  });

  // ----- scanner / reuploader -----
  handle('scanner:data', async () => {
    const scans = store.listScans(15).map((s) => ({ id: s.id, source: s.source, game_name: s.game_name, place_name: s.place_name, universe_id: s.universe_id, instance_count: s.instance_count, created_at: s.created_at }));
    return { scans, accounts: store.listAccounts().map(publicAccount) };
  });
  handle('scanner:analyze', async ({ scanId, accountId }) => {
    const scan = store.getScan(Number(scanId));
    if (!scan) throw new Error('Scan not found. Send a manifest from the Studio plugin first.');
    const manifest = parseJson(scan.manifest_json, { instances: [] });
    const acct = accountId ? store.getAccount(accountId) : null;
    const groups = new Map();
    for (const inst of manifest.instances || []) {
      const key = inst.assetId ? String(inst.assetId) : `raw:${inst.soundId || 'empty'}`;
      if (!groups.has(key)) groups.set(key, { assetId: inst.assetId ? String(inst.assetId) : null, raw: !inst.assetId, instances: [], soundIds: new Set(), containers: new Set() });
      const g = groups.get(key);
      g.instances.push({ name: inst.name, path: inst.path, container: inst.container });
      g.soundIds.add(inst.soundId || '');
      const top = String(inst.path || '').split('.')[0] || inst.container || 'Unknown';
      g.containers.add(top);
    }
    const keys = [...groups.keys()];
    const detailsList = await mapLimit(keys, 5, async (key) => (groups.get(key).assetId ? cachedAssetDetails(groups.get(key).assetId) : null));
    const rows = keys.map((key, i) => {
      const g = groups.get(key);
      const details = detailsList[i];
      let ownership = 'unknown';
      if (details && details.creatorId) {
        if (acct && details.creatorType === 'User' && String(details.creatorId) === String(acct.user_id)) ownership = 'owned_by_account';
        else ownership = 'other';
      }
      const mig = g.assetId ? store.latestCompletedMigration(g.assetId) : null;
      return {
        key, assetId: g.assetId, raw: g.raw, soundIds: [...g.soundIds], count: g.instances.length, instances: g.instances,
        containers: [...g.containers], name: details ? details.name : '', details, ownership,
        migration: mig && mig.new_asset_id ? { id: mig.id, newAssetId: mig.new_asset_id, replacementStatus: mig.replacement_status, uploadStatus: mig.upload_status, permissionStatus: mig.permission_status } : null,
      };
    }).sort((a, b) => b.count - a.count);
    return {
      scanId: scan.id, createdAt: scan.created_at,
      gameName: manifest.gameName || scan.game_name, placeName: manifest.placeName || scan.place_name,
      universeId: manifest.universeId || scan.universe_id, account: acct ? publicAccount(acct) : null,
      totalInstances: (manifest.instances || []).length, uniqueIds: rows.length, withoutId: rows.filter((r) => r.raw).reduce((s, r) => s + r.count, 0), rows,
    };
  });
  handle('migration:prepare', async ({ scanId, accountId, items = [], confirmOwnership }) => {
    if (confirmOwnership !== true) throw new Error('Confirm that you own the audio or have permission to reuse it before migration starts.');
    const acct = store.getAccount(accountId);
    if (!acct) throw new Error('Choose the destination account for these migrations.');
    if (acct.status !== 'connected') throw new Error(`@${acct.username} is not ready (${acct.status.replace('_', ' ')}). Choose another account or reconnect it.`);
    if (!items.length) throw new Error('Select at least one audio ID to migrate.');
    const created = [];
    const reused = [];
    for (const item of items) {
      const oldId = String(item.oldAssetId || '').replace(/\D/g, '');
      if (!oldId) throw new Error('Invalid original audio asset ID.');
      const existing = store.latestCompletedMigration(oldId);
      if (existing && existing.new_asset_id && existing.new_asset_id !== oldId) {
        reused.push({ oldAssetId: oldId, newAssetId: existing.new_asset_id });
        continue;
      }
      const file = store.getAudioFile(Number(item.fileId));
      if (!file) throw new Error(`Choose the original audio file for asset ${oldId} first. The app does not download audio from Roblox.`);
      if (!file.valid) throw new Error(`The file "${file.file_name}" did not pass validation. Convert or fix it before migrating.`);
      const name = String(item.oldName || file.asset_name || file.file_name).slice(0, 120);
      const task = store.createTask({ type: 'migration', account_id: acct.id, payload: { fileId: file.id, name, description: file.description || '', oldAssetId: oldId, scanId: scanId || null } });
      const mig = store.createMigration({ scan_id: scanId || null, old_asset_id: oldId, old_name: name, account_id: acct.id, task_id: task.id, file_hash: file.hash, instance_paths: item.instancePaths || [], upload_status: 'pending' });
      created.push({ taskId: task.id, migrationId: mig.id, oldAssetId: oldId });
    }
    if (created.length) {
      store.addActivity('migration', `Queued ${created.length} migration(s) for @${acct.username}. Imported files only; nothing was downloaded.`, 'info');
      emitChanged('migration');
      engine.wake();
    }
    return { created, reused };
  });
  handle('scanner:importManifest', async ({ json, source = 'manual' } = {}) => {
    let parsed;
    try { parsed = typeof json === 'string' ? JSON.parse(json) : json; } catch { throw new Error('That is not valid JSON. Paste the manifest exactly as the plugin exported it.'); }
    if (!parsed || !Array.isArray(parsed.instances)) throw new Error('The manifest has no "instances" list.');
    const clean = [];
    for (const inst of parsed.instances) {
      if (!inst || typeof inst !== 'object') continue;
      clean.push({
        name: String(inst.name || '').slice(0, 200),
        path: String(inst.path || '').slice(0, 1000),
        assetId: inst.assetId ? String(inst.assetId).replace(/\D/g, '') || null : null,
        soundId: String(inst.soundId || '').slice(0, 500),
        container: String(inst.container || '').slice(0, 200),
      });
    }
    const scan = store.addScan({
      source: String(parsed.source || source).slice(0, 40), universe_id: parsed.universeId ? String(parsed.universeId).slice(0, 40) : null,
      place_name: String(parsed.placeName || '').slice(0, 200), game_name: String(parsed.gameName || '').slice(0, 200),
      manifest: { instances: clean }, instance_count: clean.length,
    });
    store.addActivity('scan', `Imported a manifest with ${clean.length} Sound instance(s).`, 'info');
    emitChanged('scan');
    return { scanId: scan.id, instanceCount: clean.length };
  });
  handle('migration:list', async () => store.listMigrations().map(publicMigration));
  handle('migration:export', async ({ format = 'json' } = {}) => {
    const rows = store.listMigrations().map(publicMigration);
    const ext = format === 'csv' ? 'csv' : 'json';
    const res = await dialog.showSaveDialog(mainWindow, {
      title: 'Export migration report',
      defaultPath: `roblox-audio-migration-report-${new Date().toISOString().slice(0, 10)}.${ext}`,
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    let out;
    if (ext === 'json') out = JSON.stringify({ exportedAt: nowIso(), migrations: rows }, null, 2);
    else {
      const esc = (v) => `"${String(v === null || v === undefined ? '' : v).replace(/"/g, '""')}"`;
      const lines = ['oldAssetId,newAssetId,oldName,account,uploadDate,uploadStatus,permissionStatus,replacementStatus,instancePaths'];
      for (const m of rows) lines.push([m.old_asset_id, m.new_asset_id, m.old_name, m.account_username, m.uploaded_at, m.upload_status, m.permission_status, m.replacement_status, m.instance_paths.join(' | ')].map(esc).join(','));
      out = lines.join('\r\n');
    }
    fs.writeFileSync(res.filePath, out, 'utf8');
    return { canceled: false, path: res.filePath, count: rows.length };
  });

  // ----- experiences / permissions -----
  handle('experiences:data', async () => ({
    experiences: store.listExperiences(),
    associations: store.listExperienceAssets(),
    accounts: store.listAccounts().map(publicAccount),
    assets: store.listAssets({}).map((a) => ({ id: a.id, asset_id: a.asset_id, display_name: a.display_name, account_id: a.account_id, old_asset_id: a.old_asset_id, moderation_state: a.moderation_state })),
  }));
  handle('experiences:add', async ({ universeId, name }) => {
    const id = String(universeId || '').replace(/\D/g, '');
    if (!id || id.length > 20) throw new Error('Enter a valid Roblox experience (universe) ID: numbers only.');
    let detail = null;
    try { detail = (await roblox.getGameDetails([id]))[id] || null; } catch { /* lookup is best effort */ }
    const exp = store.addExperience({
      universe_id: id,
      name: name || (detail && detail.name) || `Experience ${id}`,
      creator_name: detail ? detail.creatorName : null,
      notes: null,
    });
    store.addActivity('experience', `Added experience "${exp.name}" (${id}).`, 'info');
    emitChanged('experiences');
    return { experience: exp, resolved: Boolean(detail) };
  });
  handle('experiences:update', async ({ id, fields = {} }) => {
    const allowed = {};
    for (const k of ['name', 'group_name', 'notes']) if (fields[k] !== undefined) allowed[k] = String(fields[k]).slice(0, 200);
    store.updateExperience(Number(id), allowed);
    emitChanged('experiences');
    return store.getExperience(Number(id));
  });
  handle('experiences:remove', async ({ id }) => {
    store.deleteExperience(Number(id));
    emitChanged('experiences');
    return true;
  });
  handle('permissions:associate', async ({ experienceIds = [], assetIds = [] }) => {
    let count = 0;
    for (const e of experienceIds) {
      if (!store.getExperience(Number(e))) continue;
      for (const a of assetIds) { store.associateExperienceAsset(Number(e), String(a)); count += 1; }
    }
    emitChanged('permissions');
    return { count };
  });
  handle('permissions:unassociate', async ({ experienceId, assetId }) => {
    store.removeExperienceAsset(Number(experienceId), String(assetId));
    emitChanged('permissions');
    return true;
  });
  handle('permissions:grant', async ({ experienceId, assetIds = null, accountId }) => {
    const exp = store.getExperience(Number(experienceId));
    if (!exp) throw new Error('Experience not found.');
    const acct = store.getAccount(accountId);
    if (!acct) throw new Error('Choose the account that owns the audio.');
    if (acct.status !== 'connected') throw new Error(`@${acct.username} is not ready (${acct.status.replace('_', ' ')}).`);
    const assoc = store.all('SELECT * FROM experience_assets WHERE experience_id = ?', [exp.id]);
    let ids = assetIds ? assetIds.map(String) : assoc.filter((r) => r.status !== 'granted').map((r) => String(r.asset_id));
    if (assetIds) ids = ids.filter((id) => !assoc.some((r) => r.asset_id === id && r.status === 'granted'));
    if (!ids.length) throw new Error(assoc.length ? 'All associated audio assets for this experience are already confirmed granted.' : 'Associate at least one audio asset with this experience first.');
    for (const id of ids) store.associateExperienceAsset(exp.id, id);
    const task = store.createTask({ type: 'permission', account_id: acct.id, payload: { experienceId: exp.id, universeId: exp.universe_id, assetIds: ids } });
    store.addActivity('permission', `Queued permission grant for "${exp.name || exp.universe_id}" as @${acct.username} (${ids.length} asset(s)).`, 'info');
    emitChanged('permissions');
    engine.wake();
    return publicTask(task);
  });
  handle('permissions:openCreatorHub', async () => { await shell.openExternal('https://create.roblox.com/dashboard/creations?activeTab=Audio'); return true; });

  // ----- studio bridge -----
  handle('bridge:info', async () => {
    const pluginFile = path.join(__dirname, '..', 'plugin', 'RobloxAudioManager.lua');
    const installed = path.join(PLUGIN_DIR, 'RobloxAudioManager.lua');
    return {
      port: Number(store.getSetting('bridge_port', 47824)) || 47824,
      token: store.getSetting('bridge_token', ''),
      running: Boolean(bridge && bridge.server), error: bridge ? bridge.error : null,
      pluginDir: PLUGIN_DIR, pluginInstalled: fs.existsSync(installed), installedPath: installed, sourcePath: pluginFile,
    };
  });
  handle('bridge:install', async () => {
    const src = path.join(__dirname, '..', 'plugin', 'RobloxAudioManager.lua');
    if (!fs.existsSync(src)) throw new Error('Plugin source file is missing: ' + src);
    fs.mkdirSync(PLUGIN_DIR, { recursive: true });
    const dest = path.join(PLUGIN_DIR, 'RobloxAudioManager.lua');
    fs.copyFileSync(src, dest);
    store.addActivity('bridge', `Installed Studio plugin to ${dest}. Restart Studio to load it.`, 'success');
    emitChanged('bridge');
    return { path: dest, restartNeeded: true };
  });
  handle('bridge:openFolder', async () => {
    fs.mkdirSync(PLUGIN_DIR, { recursive: true });
    await shell.openPath(PLUGIN_DIR);
    return true;
  });
  handle('bridge:restart', async () => {
    if (!bridge) return false;
    bridge.stop();
    const port = Number(store.getSetting('bridge_port', 47824)) || 47824;
    bridge = new BridgeServer({ store, port, token: store.getSetting('bridge_token', ''), emit: (ev, data) => emitChanged((data && data.reason) || 'bridge') });
    const res = await bridge.start();
    return res;
  });

  // ----- misc -----
  handle('clipboard:copy', async ({ text }) => { clipboard.writeText(String(text === undefined || text === null ? '' : text)); return true; });
  handle('open:external', async ({ url }) => {
    let parsed;
    try { parsed = new URL(url); } catch { throw new Error('Invalid URL.'); }
    const allowed = ['create.roblox.com', 'www.roblox.com', 'roblox.com', 'en.help.roblox.com', 'about.roblox.com', 'devforum.roblox.com'];
    if (parsed.protocol !== 'https:' || !allowed.includes(parsed.hostname)) throw new Error('This link is not allowed.');
    await shell.openExternal(parsed.toString());
    return true;
  });
  handle('app:openDataFolder', async () => { await shell.openPath(DATA_DIR); return true; });
}

// ---------- window ----------
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1380, height: 880, minWidth: 1060, minHeight: 680,
    backgroundColor: '#0d0f14',
    show: false,
    title: 'Roblox Audio Manager',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#0d0f14', symbolColor: '#8f98a8', height: 44 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  Menu.setApplicationMenu(null);
  mainWindow.once('ready-to-show', () => { if (!SMOKE_PATH) mainWindow.show(); });
  if (DEBUG) {
    mainWindow.webContents.on('console-message', (...args) => {
      const a = args[0];
      const msg = args[2] !== undefined ? args[2] : (a && (a.message || a));
      console.log('[renderer]', typeof msg === 'string' ? msg : JSON.stringify(msg));
    });
  }
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const u = new URL(url);
      if (u.protocol === 'https:' && /(^|\.)roblox\.com$/.test(u.hostname)) shell.openExternal(url);
    } catch { /* ignore */ }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (e) => { e.preventDefault(); });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });

  if (SMOKE_PATH) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          const views = ['dashboard', 'uploader', 'reuploader', 'scanner', 'library', 'queue', 'accounts', 'permissions', 'settings'];
          const base = SMOKE_PATH.replace(/\.png$/i, '');
          for (const v of views) {
            await mainWindow.webContents.executeJavaScript(`window.__ramGo(${JSON.stringify(v)})`);
            await new Promise((resolve) => setTimeout(resolve, 1800));
            const img = await mainWindow.webContents.capturePage();
            fs.writeFileSync(`${base}-${v}.png`, img.toPNG());
            const info = await mainWindow.webContents.executeJavaScript(`(() => { const err = document.querySelector('#view .note.err'); return { title: (document.querySelector('.page-title') || {}).textContent || '', error: err ? err.textContent.slice(0, 300) : null, emptyImage: (document.querySelectorAll('#view img').length) }; })()`);
            console.log('[smoke]', v, JSON.stringify(info));
          }
          // Interaction checks: real FFmpeg conversion, modals, reuploader selection and migration queueing.
          const interactions = await mainWindow.webContents.executeJavaScript(`(async () => {
            const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
            const results = {};
            await window.__ramGo('uploader'); await sleep(500);
            const convBtn = document.querySelector('[data-action="file-convert"]');
            results.convertButtonFound = Boolean(convBtn);
            if (convBtn) { convBtn.click(); await sleep(3500); }
            results.uploaderAfterConvert = { ready: document.querySelectorAll('#view .chip.ok').length, needsAttention: document.querySelectorAll('#view .chip.err').length };
            await window.__ramGo('library'); await sleep(500);
            const editBtn = document.querySelector('[data-action="library-edit"]');
            if (editBtn) editBtn.click(); await sleep(400);
            results.libraryModal = Boolean(document.querySelector('.modal-backdrop'));
            const close1 = document.querySelector('.modal-backdrop [data-close]'); if (close1) close1.click();
            await window.__ramGo('permissions'); await sleep(500);
            const assocBtn = document.querySelector('[data-action="perm-associate"]');
            if (assocBtn) assocBtn.click(); await sleep(500);
            results.permissionModal = Boolean(document.querySelector('.modal-backdrop'));
            results.permissionModalChoices = document.querySelectorAll('.modal-backdrop .asset-pick').length;
            const close2 = document.querySelector('.modal-backdrop [data-close]'); if (close2) close2.click();
            await window.__ramGo('scanner'); await sleep(500);
            const analyzeBtn = document.querySelector('[data-action="scanner-analyze"]');
            if (analyzeBtn) { analyzeBtn.click(); await sleep(3500); }
            results.scannerRows = document.querySelectorAll('#view .tbl tbody tr').length;
            await window.__ramGo('reuploader'); await sleep(3000);
            results.reuploadRows = document.querySelectorAll('#view .tbl tbody tr').length;
            const cb = document.querySelector('[data-change="reupload-toggle"]');
            if (cb) { cb.click(); await sleep(600); }
            results.migrationPanel = Boolean(document.querySelector('[data-action="reupload-start"]'));
            const fileSel = document.querySelector('[data-change="reupload-file"]');
            if (fileSel) { const opt = Array.from(fileSel.options).find((o) => o.value); if (opt) { fileSel.value = opt.value; fileSel.dispatchEvent(new Event('change', { bubbles: true })); await sleep(600); } }
            const confirm = document.querySelector('[data-change="reupload-confirm"]');
            if (confirm) { confirm.click(); await sleep(600); }
            const startBtn = document.querySelector('[data-action="reupload-start"]');
            results.startEnabled = Boolean(startBtn && !startBtn.disabled);
            if (startBtn && !startBtn.disabled) { startBtn.click(); await sleep(1200); }
            results.preparedNote = Boolean(document.querySelector('#view .note.ok'));
            results.viewError = (document.querySelector('#view .note.err') || {}).textContent || null;
            return results;
          })()`);
          console.log('[smoke] interactions', JSON.stringify(interactions));
          const after = await mainWindow.webContents.capturePage();
          fs.writeFileSync(`${base}-after-interactions.png`, after.toPNG());
          await mainWindow.webContents.executeJavaScript(`window.__ramGo('dashboard')`);
          await new Promise((resolve) => setTimeout(resolve, 900));
          const img = await mainWindow.webContents.capturePage();
          fs.writeFileSync(SMOKE_PATH, img.toPNG());
          console.log('[smoke] screenshots saved under', base);
        } catch (err) {
          console.error('[smoke] failed', err);
        } finally {
          app.quit();
        }
      }, 3500);
    });
  }
}

// ---------- startup ----------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  });

  app.whenReady().then(async () => {
    app.setAppUserModelId('com.robloxaudiomanager.app');
    DATA_DIR = app.getPath('userData');
    CONVERTED_DIR = path.join(DATA_DIR, 'converted');
    PLUGIN_DIR = path.join(process.env.LOCALAPPDATA || path.join(app.getPath('home'), 'AppData', 'Local'), 'Roblox', 'Plugins');
    fs.mkdirSync(CONVERTED_DIR, { recursive: true });

    const wasmDir = path.dirname(require.resolve('sql.js/dist/sql-wasm.wasm'));
    store = await Store.open(wasmDir, path.join(DATA_DIR, 'ram.db'));
    secrets = new Secrets({ safeStorage, filePath: path.join(DATA_DIR, 'secrets.dat') });
    if (!secrets.safeStorage) console.error('[main] secure storage object missing');
    auth = new AuthService({ store, secrets, openExternal: (url) => shell.openExternal(url) });
    engine = new QueueEngine({ store, auth, api: roblox, emit: (_ev, data) => emitChanged((data && data.reason) || 'changed') });

    let token = store.getSetting('bridge_token', '');
    if (!token) { token = crypto.randomBytes(24).toString('hex'); store.setSetting('bridge_token', token); }
    const bridgePort = Number(store.getSetting('bridge_port', 47824)) || 47824;
    bridge = new BridgeServer({ store, port: bridgePort, token, emit: (_ev, data) => emitChanged((data && data.reason) || 'bridge') });
    const bridgeRes = await bridge.start();
    if (!bridgeRes.ok) store.addActivity('bridge', `Studio bridge could not start on 127.0.0.1:${bridgePort}: ${bridgeRes.error}`, 'warn');

    protocol.handle('ram-media', async (request) => {
      try {
        const url = new URL(request.url);
        const kind = url.hostname;
        if (kind !== 'audio' && kind !== 'asset') return new Response('Not found', { status: 404 });
        const id = Number(url.pathname.replace(/^\//, ''));
        let p = null;
        if (kind === 'audio') {
          const file = store.getAudioFile(id);
          p = file && (file.converted_path || file.path);
        } else {
          const asset = store.get('SELECT * FROM assets WHERE id = ?', [id]);
          if (asset && asset.file_path) {
            const file = store.get('SELECT * FROM audio_files WHERE converted_path = ? OR path = ? LIMIT 1', [asset.file_path, asset.file_path]);
            p = file ? (file.converted_path || file.path) : asset.file_path;
          }
        }
        if (!p || !fs.existsSync(p) || !media.SUPPORTED_FORMATS.includes(path.extname(p).slice(1).toLowerCase())) {
          return new Response('Not found', { status: 404 });
        }
        return serveAudioFile(request, p);
      } catch (err) {
        return new Response('Error: ' + err.message, { status: 500 });
      }
    });

    registerIpc();
    engine.start();
    createWindow();

    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  }).catch((err) => {
    console.error('[main] startup failed:', err);
    dialog.showErrorBox('Roblox Audio Manager could not start', String((err && err.stack) || err));
    app.quit();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    try { if (engine) engine.stop(); } catch { /* ignore */ }
    try { if (bridge) bridge.stop(); } catch { /* ignore */ }
    try { if (store) store.close(); } catch { /* ignore */ }
  });
}

module.exports = { isInside };
