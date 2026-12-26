'use strict';
/**
 * Unified upload / migration / permission queue.
 * One task runs at a time, per the account chosen by the user. The queue never
 * moves a task to a different account on its own and never bypasses quotas.
 */
const fs = require('fs');
const roblox = require('./roblox');
const { AuthError } = require('../auth');
const { parseJson, nowIso } = require('./db');

const PERMISSION_CHUNK = 50; // Roblox limit per request
const OPERATION_TIMEOUT_MS = 4 * 60 * 1000;
const QUOTA_FRESH_MS = 30 * 1000;

function permanent(message, body) {
  return new roblox.RobloxError(message, { retryable: false, body: body ? JSON.stringify(body).slice(0, 800) : null });
}

class QueueEngine {
  constructor({ store, auth, api = roblox, emit = () => {}, sleep = null }) {
    this.store = store;
    this.auth = auth;
    this.api = api;
    this.emit = emit;
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.timer = null;
    this.busy = false;
    this.stopped = false;
    this.tickInterval = 1000;
    this.pollIntervalMs = 2000;
    this.maxAttempts = 5;
    this._quotaRefreshAt = new Map();
  }

  start() {
    if (this.timer) return;
    this.recover();
    this.timer = setInterval(() => { this.tick().catch((err) => console.error('[queue] tick error:', err)); }, this.tickInterval);
    this.wake();
  }

  stop() {
    this.stopped = true;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }

  wake() {
    if (this.stopped) return;
    setImmediate(() => { this.tick().catch((err) => console.error('[queue] tick error:', err)); });
  }

  /** Tasks left in "running" by a crash or restart go back to the queue. */
  recover() {
    const rows = this.store.all("SELECT * FROM tasks WHERE status = 'running'");
    for (const t of rows) {
      if (t.attempts >= this.maxAttempts) {
        this.store.updateTask(t.id, { status: 'failed', stage: null, error: 'Interrupted by an app restart; retry limit reached.', finished_at: nowIso() });
      } else {
        this.store.updateTask(t.id, { status: 'queued', stage: null, progress: 0, error: 'Interrupted by an app restart. The task will run again.', not_before: null });
      }
    }
    if (rows.length) this.emit('changed', { reason: 'recover' });
  }

  async tick() {
    if (this.busy || this.stopped) return;
    this.busy = true;
    try {
      if (this.store.getSetting('queue_paused', false)) return;
      await this.refreshDueQuotas();
      const task = this.pickNextTask();
      if (task) await this.runTask(task);
    } finally {
      this.busy = false;
    }
  }

  pickNextTask() {
    const now = nowIso();
    const rows = this.store.all(
      "SELECT * FROM tasks WHERE status = 'queued' AND (not_before IS NULL OR not_before <= ?) ORDER BY id ASC LIMIT 100", [now]);
    for (const t of rows) {
      const acct = t.account_id ? this.store.getAccount(t.account_id) : null;
      if (!acct) continue;
      if (acct.status !== 'connected') continue; // quota_exhausted, needs_reauth, disconnected: never switch accounts automatically
      return t;
    }
    return null;
  }

  async refreshDueQuotas() {
    const accounts = this.store.all("SELECT * FROM accounts WHERE status = 'quota_exhausted'");
    for (const acct of accounts) {
      const q = parseJson(acct.quota_json, null);
      const resetAt = q && q.resetsAt ? Date.parse(q.resetsAt) : NaN;
      const lastTry = this._quotaRefreshAt.get(acct.id) || 0;
      const due = Number.isNaN(resetAt) ? Date.now() - lastTry > 10 * 60 * 1000 : Date.now() >= resetAt;
      if (!due || Date.now() - lastTry < 60 * 1000) continue;
      this._quotaRefreshAt.set(acct.id, Date.now());
      try {
        const token = await this.auth.getAccessToken(acct.id);
        await this.ensureQuota(acct, token, true);
      } catch (err) {
        if (err && err.name === 'AuthError') this.auth.markNeedsReauth(acct.id, err.message);
      }
    }
  }

  /** Returns the stored/fresh audio quota for the account, updating account status. */
  async ensureQuota(acct, token, force = false) {
    if (!force && acct.quota_checked_at && Date.now() - Date.parse(acct.quota_checked_at) < QUOTA_FRESH_MS) {
      return parseJson(acct.quota_json, null);
    }
    try {
      const res = await this.api.getAssetQuotas(token, acct.user_id);
      const q = this.api.normalizeAudioQuota(res);
      const now = nowIso();
      const fields = { quota_checked_at: now };
      if (q) {
        const stored = { usage: q.usage, capacity: q.capacity, remaining: q.remaining, period: q.period, resetsAt: q.resetsAt, fetchedAt: now };
        fields.quota_json = JSON.stringify(stored);
        const fresh = this.store.getAccount(acct.id);
        if (fresh && (fresh.status === 'connected' || fresh.status === 'quota_exhausted')) {
          if (q.capacity > 0 && q.remaining <= 0) fields.status = 'quota_exhausted';
          else if (fresh.status === 'quota_exhausted') fields.status = 'connected';
        }
      }
      this.store.updateAccount(acct.id, fields);
      this.emit('changed', { reason: 'quota', accountId: acct.id });
      return q ? { usage: q.usage, capacity: q.capacity, remaining: q.remaining, period: q.period, resetsAt: q.resetsAt } : null;
    } catch (err) {
      if (err && err.name === 'AuthError') throw err;
      if (err && err.status === 401) {
        this.auth.markNeedsReauth(acct.id, 'Roblox rejected the access token');
        throw new AuthError('The Roblox sign-in for @' + acct.username + ' was rejected. Reconnect the account.');
      }
      // Quota endpoint is beta: if it is unavailable, continue and let the upload response decide.
      return parseJson(acct.quota_json, null);
    }
  }

  async runTask(task) {
    const acct = this.store.getAccount(task.account_id);
    const payload = parseJson(task.payload, {});
    if (!acct) {
      this.store.updateTask(task.id, { status: 'failed', error: 'The selected account was removed.', finished_at: nowIso() });
      return;
    }
    const attempts = task.attempts + 1;
    this.store.updateTask(task.id, {
      status: 'running', attempts, stage: 'starting', progress: 0.02, error: null, not_before: null,
      started_at: task.started_at || nowIso(),
    });
    this.emit('changed', { reason: 'task', taskId: task.id });
    try {
      const token = await this.auth.getAccessToken(acct.id);
      if (task.type === 'permission') await this.runPermissionTask(task, payload, acct, token);
      else await this.runUploadTask(task, payload, acct, token);
    } catch (err) {
      this.handleError(task, acct, err, attempts);
    } finally {
      this.store.updateAccount(acct.id, { last_used_at: nowIso() });
      this.emit('changed', { reason: 'task', taskId: task.id });
    }
  }

  handleError(task, acct, err, attempts) {
    const message = (err && err.message) || String(err);
    if (err && err.name === 'AuthError') {
      this.auth.markNeedsReauth(acct.id, message);
      this.store.updateTask(task.id, { status: 'failed', stage: null, error: `@${acct.username} must be reconnected: ${message}`, finished_at: nowIso() });
      this._markMigrationFailed(task, message);
      return;
    }
    if (err && err.retryable && attempts < this.maxAttempts) {
      let delay = err.retryAfterMs != null ? Math.min(err.retryAfterMs, 15 * 60 * 1000) : Math.min(120000, 5000 * Math.pow(2, attempts - 1));
      delay += Math.floor(Math.random() * 750);
      const at = new Date(Date.now() + delay).toISOString();
      this.store.updateTask(task.id, {
        status: 'queued', stage: 'waiting to retry', progress: 0, not_before: at,
        error: `${message} (retry ${attempts}/${this.maxAttempts}, next try at ${new Date(at).toLocaleTimeString()})`,
      });
      this.store.addActivity('retry', `Task #${task.id} failed: ${message}. Retry ${attempts}/${this.maxAttempts} scheduled.`, 'warn');
      return;
    }
    const suffix = err && err.retryable ? ` (gave up after ${attempts} attempts)` : '';
    this.store.updateTask(task.id, { status: 'failed', stage: null, error: message + suffix, finished_at: nowIso() });
    this.store.addActivity('error', `Task #${task.id} failed: ${message}`, 'error');
    this._markMigrationFailed(task, message);
  }

  _markMigrationFailed(task, message) {
    if (task.type !== 'migration') return;
    const m = this.store.findMigrationByTask(task.id);
    if (m) this.store.updateMigration(m.id, { upload_status: 'failed' });
  }

  _finish(task, result, message, kind = 'upload') {
    this.store.updateTask(task.id, { status: 'completed', stage: 'done', progress: 1, result: JSON.stringify(result), error: null, finished_at: nowIso() });
    if (message) this.store.addActivity(kind, message, 'success');
    this.emit('changed', { reason: 'task', taskId: task.id });
  }

  async runUploadTask(task, payload, acct, token) {
    const isMigration = task.type === 'migration';
    const file = this.store.getAudioFile(payload.fileId);
    if (!file) throw permanent('The imported audio file is no longer in the file list. Import it again.');
    if (!file.valid) throw permanent('The file did not pass validation. Convert it or fix the reported problem first.');
    const usePath = file.converted_path || file.path;
    if (!usePath || !fs.existsSync(usePath)) throw permanent('The audio file is missing on disk: ' + (usePath || '(unknown)'));

    // 1. Reuse an existing successful upload instead of uploading the same bytes again.
    if (isMigration) {
      const existing = this.store.latestCompletedMigration(payload.oldAssetId);
      if (existing && existing.new_asset_id && existing.new_asset_id !== String(payload.oldAssetId)) {
        const m = this.store.findMigrationByTask(task.id);
        if (m) {
          this.store.updateMigration(m.id, {
            new_asset_id: existing.new_asset_id, upload_status: 'uploaded', uploaded_at: existing.uploaded_at || nowIso(),
            old_name: existing.old_name || m.old_name,
          });
        }
        this._finish(task, { assetId: existing.new_asset_id, reused: true, moderationState: 'Unknown' },
          `Reused existing migration ${payload.oldAssetId} → ${existing.new_asset_id} for @${acct.username}.`, 'migration');
        return;
      }
    }
    const reusable = this.store.findReusableAsset(file.hash, acct.user_id);
    if (reusable) {
      this._finish(task, { assetId: reusable.asset_id, reused: true, moderationState: reusable.moderation_state },
        `Reused existing upload "${reusable.display_name}" (${reusable.asset_id}) for @${acct.username}.`, 'upload');
      return;
    }

    // 2. Respect the account's monthly upload limit.
    const quota = await this.ensureQuota(acct, token, false);
    if (quota && quota.capacity > 0 && quota.remaining <= 0) {
      this.store.updateAccount(acct.id, { status: 'quota_exhausted' });
      this.store.updateTask(task.id, { status: 'queued', stage: null, progress: 0, attempts: task.attempts, error: null });
      this.store.addActivity('quota', `Paused uploads for @${acct.username}: the monthly audio upload limit is reached. Choose another account for the queued items or wait for the reset.`, 'warn');
      this.emit('changed', { reason: 'quota', accountId: acct.id });
      return;
    }

    const displayName = String(payload.name || file.asset_name || file.file_name.replace(/\.[^.]+$/, '')).trim().slice(0, 120) || 'Audio';
    const description = String(payload.description !== undefined ? payload.description : (file.description || '')).slice(0, 1000);
    this.store.updateTask(task.id, { stage: 'uploading', progress: 0.12 });
    this.emit('changed', { reason: 'progress', taskId: task.id });

    const created = await this.api.createAudioAsset(token, { userId: acct.user_id, filePath: usePath, displayName, description });
    const opId = this.api.operationIdFrom(created);
    if (!opId) throw permanent('Roblox did not return an operation ID for the upload.', created);

    // 3. Wait for Roblox to confirm the asset. A task is not successful before that.
    this.store.updateTask(task.id, { stage: 'processing & moderation', progress: 0.35 });
    this.emit('changed', { reason: 'progress', taskId: task.id });
    const deadline = Date.now() + OPERATION_TIMEOUT_MS;
    let op = null;
    let polls = 0;
    while (Date.now() < deadline) {
      op = await this.api.getOperation(token, opId);
      if (op && op.done) break;
      polls += 1;
      this.store.updateTask(task.id, { progress: Math.min(0.92, 0.4 + polls * 0.03) });
      this.emit('changed', { reason: 'progress', taskId: task.id });
      await this.sleep(this.pollIntervalMs);
    }
    if (!op || !op.done) {
      throw permanent('Roblox did not finish processing the upload in time. Check the Creator Dashboard before you retry, so you do not upload it twice.');
    }
    if (op.error) {
      const emsg = op.error.message || op.error.code || JSON.stringify(op.error);
      throw permanent('Roblox could not process the upload: ' + emsg);
    }
    const resp = op.response || {};
    if (!resp.assetId) throw permanent('Roblox finished the operation without an asset ID.', resp);
    const assetId = String(resp.assetId);
    const moderationState = (resp.moderationResult && resp.moderationResult.moderationState) || 'Unknown';

    // 4. Record the asset and the migration link.
    const existingAsset = this.store.get('SELECT * FROM assets WHERE asset_id = ? AND account_id = ?', [assetId, acct.id]);
    let assetRow;
    if (existingAsset) {
      if (isMigration && payload.oldAssetId) this.store.updateAsset(existingAsset.id, {});
      assetRow = existingAsset;
    } else {
      assetRow = this.store.addAsset({
        asset_id: assetId, account_id: acct.id, creator_user_id: acct.user_id, display_name: displayName,
        description, file_hash: file.hash, file_path: usePath,
        old_asset_id: isMigration ? String(payload.oldAssetId) : null,
        moderation_state: moderationState, raw: resp,
      });
    }
    if (isMigration) {
      const m = this.store.findMigrationByTask(task.id);
      if (m) {
        this.store.updateMigration(m.id, {
          new_asset_id: assetId, upload_status: 'uploaded', permission_status: 'unknown',
          replacement_status: 'not_applied', file_hash: file.hash, uploaded_at: nowIso(),
        });
      }
      this._finish(task, { assetId, moderationState, reused: false, oldAssetId: String(payload.oldAssetId) },
        `Migrated audio ${payload.oldAssetId} → ${assetId} as @${acct.username} (moderation: ${moderationState}).`, 'migration');
    } else {
      this._finish(task, { assetId, moderationState, reused: false }, `Uploaded "${displayName}" → ${assetId} as @${acct.username} (moderation: ${moderationState}).`, 'upload');
    }
    void assetRow;
  }

  async runPermissionTask(task, payload, acct, token) {
    const exp = this.store.getExperience(payload.experienceId);
    if (!exp) throw permanent('The experience for this task was removed.');
    const ids = (payload.assetIds || []).map(String);
    if (!ids.length) throw permanent('No audio assets were selected for this experience.');
    let okCount = 0;
    let failCount = 0;
    for (let i = 0; i < ids.length; i += PERMISSION_CHUNK) {
      const chunk = ids.slice(i, i + PERMISSION_CHUNK);
      this.store.updateTask(task.id, { stage: `granting ${i + chunk.length}/${ids.length}`, progress: Math.min(0.95, (i + chunk.length) / ids.length) });
      this.emit('changed', { reason: 'progress', taskId: task.id });
      const res = await this.api.grantAssetPermissions(token, { subjectType: 'Universe', subjectId: exp.universe_id, assetIds: chunk, action: 'Use' });
      const ok = new Set(((res && res.successAssetIds) || []).map(String));
      const errs = new Map(((res && res.errors) || []).map((e) => [String(e.assetId), String(e.code || e.message || 'error')]));
      for (const id of chunk) {
        if (ok.has(id)) {
          this.store.setExperienceAssetStatus(exp.id, id, 'granted', null);
          this.store.run('UPDATE assets SET permission_status = ? WHERE asset_id = ?', ['granted', id]);
          this.store.run("UPDATE migrations SET permission_status = 'granted', updated_at = ? WHERE new_asset_id = ?", [nowIso(), id]);
          okCount += 1;
        } else {
          const why = errs.get(id) || 'Roblox did not confirm this asset.';
          this.store.setExperienceAssetStatus(exp.id, id, 'failed', why);
          failCount += 1;
        }
      }
    }
    if (okCount === 0 && failCount > 0) {
      throw permanent(`Roblox did not grant any of the ${failCount} selected audio assets to "${exp.name || exp.universe_id}". Check that @${acct.username} owns the audio and can edit the experience.`);
    }
    const summary = `Permission for "${exp.name || exp.universe_id}" as @${acct.username}: ${okCount} granted${failCount ? `, ${failCount} failed` : ''}.`;
    this.store.updateTask(task.id, { status: 'completed', stage: 'done', progress: 1, result: JSON.stringify({ okCount, failCount }), error: failCount ? `${failCount} asset(s) were not confirmed by Roblox.` : null, finished_at: nowIso() });
    this.store.addActivity('permission', summary, failCount ? 'warn' : 'success');
    this.emit('changed', { reason: 'task', taskId: task.id });
  }
}

module.exports = { QueueEngine, PERMISSION_CHUNK };
