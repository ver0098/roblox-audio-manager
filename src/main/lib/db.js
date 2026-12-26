'use strict';
/**
 * Local SQLite database (sql.js / WASM SQLite). The whole database is kept in
 * memory and written atomically to a single file after every change, so data
 * survives restarts. No native module is required.
 */
const fs = require('fs');
const path = require('path');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL UNIQUE,
  username TEXT,
  display_name TEXT,
  avatar_url TEXT,
  scopes TEXT,
  status TEXT NOT NULL DEFAULT 'connected',
  quota_json TEXT,
  quota_checked_at TEXT,
  points INTEGER,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  token_expires_at TEXT
);
CREATE TABLE IF NOT EXISTS audio_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  path TEXT NOT NULL,
  hash TEXT NOT NULL,
  file_name TEXT,
  format TEXT,
  size INTEGER,
  duration REAL,
  sample_rate INTEGER,
  channels INTEGER,
  codec TEXT,
  asset_name TEXT,
  description TEXT,
  valid INTEGER NOT NULL DEFAULT 0,
  issues_json TEXT,
  converted_path TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  account_id INTEGER,
  status TEXT NOT NULL DEFAULT 'queued',
  stage TEXT,
  progress REAL NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL,
  result TEXT,
  error TEXT,
  not_before TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  asset_id TEXT NOT NULL,
  account_id INTEGER,
  creator_user_id TEXT,
  display_name TEXT,
  description TEXT,
  file_hash TEXT,
  file_path TEXT,
  old_asset_id TEXT,
  moderation_state TEXT,
  category TEXT NOT NULL DEFAULT 'Uncategorized',
  folder_id INTEGER,
  permission_status TEXT NOT NULL DEFAULT 'unknown',
  uploaded_at TEXT NOT NULL,
  raw_json TEXT,
  UNIQUE(asset_id, account_id)
);
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS experiences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  universe_id TEXT NOT NULL UNIQUE,
  name TEXT,
  creator_name TEXT,
  group_name TEXT,
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS experience_assets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  experience_id INTEGER NOT NULL,
  asset_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  error TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(experience_id, asset_id)
);
CREATE TABLE IF NOT EXISTS scans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT,
  universe_id TEXT,
  place_name TEXT,
  game_name TEXT,
  instance_count INTEGER NOT NULL DEFAULT 0,
  manifest_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS migrations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scan_id INTEGER,
  old_asset_id TEXT NOT NULL,
  new_asset_id TEXT,
  old_name TEXT,
  account_id INTEGER,
  task_id INTEGER,
  file_hash TEXT,
  upload_status TEXT NOT NULL DEFAULT 'pending',
  permission_status TEXT NOT NULL DEFAULT 'unknown',
  replacement_status TEXT NOT NULL DEFAULT 'not_applied',
  instance_paths_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  uploaded_at TEXT
);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  level TEXT NOT NULL DEFAULT 'info',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status, id);
CREATE INDEX IF NOT EXISTS idx_assets_hash ON assets(file_hash);
CREATE INDEX IF NOT EXISTS idx_migrations_old ON migrations(old_asset_id);
`;

const nowIso = () => new Date().toISOString();

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}

const TASK_FIELDS = ['account_id', 'status', 'stage', 'progress', 'attempts', 'payload', 'result', 'error', 'not_before', 'started_at', 'finished_at'];
const ACCOUNT_FIELDS = ['username', 'display_name', 'avatar_url', 'scopes', 'status', 'quota_json', 'quota_checked_at', 'points', 'last_used_at', 'token_expires_at'];
const FILE_FIELDS = ['asset_name', 'description', 'valid', 'issues_json', 'converted_path', 'duration', 'sample_rate', 'channels', 'format', 'size', 'hash', 'codec'];
const ASSET_FIELDS = ['display_name', 'description', 'category', 'folder_id', 'permission_status', 'moderation_state'];
const MIGRATION_FIELDS = ['new_asset_id', 'upload_status', 'permission_status', 'replacement_status', 'file_hash', 'task_id', 'updated_at', 'uploaded_at'];

class Store {
  constructor(SQL, filePath) {
    this.filePath = filePath || null;
    let data;
    if (filePath && fs.existsSync(filePath)) {
      try { data = fs.readFileSync(filePath); } catch { data = undefined; }
    }
    this.db = new SQL.Database(data);
    this.db.run('PRAGMA foreign_keys = ON');
    this.db.exec(SCHEMA);
    this._timer = null;
    this._dirty = false;
  }

  static async open(wasmDir, filePath) {
    const initSqlJs = require('sql.js');
    const SQL = await initSqlJs({ locateFile: (file) => path.join(wasmDir, file) });
    return new Store(SQL, filePath);
  }

  schedulePersist() {
    this._dirty = true;
    if (!this.filePath || this._timer) return;
    this._timer = setTimeout(() => { this._timer = null; this.flush(); }, 150);
  }

  flush() {
    if (!this.filePath || !this._dirty) return;
    this._dirty = false;
    try {
      const data = Buffer.from(this.db.export());
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = this.filePath + '.tmp';
      fs.writeFileSync(tmp, data);
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      console.error('[db] save failed:', err.message);
    }
  }

  close() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    this.flush();
    try { this.db.close(); } catch { /* ignore */ }
  }

  all(sql, params = []) {
    const stmt = this.db.prepare(sql);
    try {
      if (params.length) stmt.bind(params);
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally {
      stmt.free();
    }
  }

  get(sql, params = []) { return this.all(sql, params)[0] || null; }

  run(sql, params = []) {
    this.db.run(sql, params);
    this.schedulePersist();
    return this.get('SELECT last_insert_rowid() AS id').id;
  }

  tx(fn) {
    this.db.run('BEGIN');
    try {
      const out = fn();
      this.db.run('COMMIT');
      this.schedulePersist();
      return out;
    } catch (err) {
      try { this.db.run('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  }

  // ---------- settings ----------
  getSetting(key, fallback = null) {
    const row = this.get('SELECT value FROM settings WHERE key = ?', [key]);
    if (!row) return fallback;
    return parseJson(row.value, fallback);
  }

  setSetting(key, value) {
    this.db.run('INSERT INTO settings(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [key, JSON.stringify(value)]);
    this.schedulePersist();
  }

  // ---------- accounts ----------
  listAccounts() { return this.all('SELECT * FROM accounts ORDER BY id'); }
  getAccount(id) { return this.get('SELECT * FROM accounts WHERE id = ?', [id]); }
  getAccountByUserId(userId) { return this.get('SELECT * FROM accounts WHERE user_id = ?', [String(userId)]); }

  upsertAccount({ user_id, username, display_name, avatar_url, scopes }) {
    const existing = this.getAccountByUserId(user_id);
    if (existing) {
      this.run('UPDATE accounts SET username = ?, display_name = ?, avatar_url = ?, scopes = ?, status = ? WHERE id = ?',
        [username, display_name, avatar_url, scopes, 'connected', existing.id]);
      return this.getAccount(existing.id);
    }
    const id = this.run(
      'INSERT INTO accounts(user_id, username, display_name, avatar_url, scopes, status, created_at) VALUES(?,?,?,?,?,?,?)',
      [String(user_id), username, display_name, avatar_url, scopes, 'connected', nowIso()]);
    return this.getAccount(id);
  }

  updateAccount(id, fields) {
    const keys = Object.keys(fields).filter((k) => ACCOUNT_FIELDS.includes(k));
    if (!keys.length) return;
    const sets = keys.map((k) => `${k} = ?`).join(', ');
    this.run(`UPDATE accounts SET ${sets} WHERE id = ?`, [...keys.map((k) => fields[k]), id]);
  }

  deleteAccount(id) {
    this.run('DELETE FROM accounts WHERE id = ?', [id]);
  }

  // ---------- audio files ----------
  addAudioFile(rec) {
    const id = this.run(
      `INSERT INTO audio_files(path, hash, file_name, format, size, duration, sample_rate, channels, codec, asset_name, description, valid, issues_json, converted_path, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [rec.path, rec.hash, rec.file_name, rec.format, rec.size, rec.duration, rec.sample_rate, rec.channels, rec.codec,
        rec.asset_name, rec.description || '', rec.valid ? 1 : 0, JSON.stringify(rec.issues || []), rec.converted_path || null, nowIso()]);
    return this.getAudioFile(id);
  }

  getAudioFile(id) { return this.get('SELECT * FROM audio_files WHERE id = ?', [id]); }
  listAudioFiles() { return this.all('SELECT * FROM audio_files ORDER BY id DESC'); }

  updateAudioFile(id, fields) {
    const keys = Object.keys(fields).filter((k) => FILE_FIELDS.includes(k));
    if (!keys.length) return;
    const sets = keys.map((k) => `${k} = ?`).join(', ');
    this.run(`UPDATE audio_files SET ${sets} WHERE id = ?`, [...keys.map((k) => fields[k]), id]);
  }

  removeAudioFile(id) { this.run('DELETE FROM audio_files WHERE id = ?', [id]); }

  // ---------- tasks ----------
  createTask({ type, account_id, payload, status = 'queued' }) {
    const now = nowIso();
    const id = this.run(
      'INSERT INTO tasks(type, account_id, status, payload, created_at, updated_at) VALUES(?,?,?,?,?,?)',
      [type, account_id, status, JSON.stringify(payload), now, now]);
    return this.getTask(id);
  }

  getTask(id) { return this.get('SELECT * FROM tasks WHERE id = ?', [id]); }
  listTasks(limit = 300) { return this.all('SELECT * FROM tasks ORDER BY id DESC LIMIT ?', [limit]); }

  updateTask(id, fields) {
    const keys = Object.keys(fields).filter((k) => TASK_FIELDS.includes(k));
    if (!keys.length) return;
    fields.updated_at = nowIso();
    keys.push('updated_at');
    const sets = keys.map((k) => `${k} = ?`).join(', ');
    this.run(`UPDATE tasks SET ${sets} WHERE id = ?`, [...keys.map((k) => fields[k]), id]);
  }

  deleteTask(id) { this.run('DELETE FROM tasks WHERE id = ?', [id]); }

  cancelQueuedTasks(type = null) {
    if (type) this.run("UPDATE tasks SET status = 'canceled', updated_at = ? WHERE status = 'queued' AND type = ?", [nowIso(), type]);
    else this.run("UPDATE tasks SET status = 'canceled', updated_at = ? WHERE status = 'queued'", [nowIso()]);
  }

  // ---------- assets / library ----------
  addAsset(rec) {
    const id = this.run(
      `INSERT INTO assets(asset_id, account_id, creator_user_id, display_name, description, file_hash, file_path, old_asset_id, moderation_state, category, folder_id, permission_status, uploaded_at, raw_json)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [String(rec.asset_id), rec.account_id || null, rec.creator_user_id ? String(rec.creator_user_id) : null, rec.display_name || '',
        rec.description || '', rec.file_hash || null, rec.file_path || null, rec.old_asset_id ? String(rec.old_asset_id) : null,
        rec.moderation_state || 'Unknown', rec.category || 'Uncategorized', rec.folder_id || null, rec.permission_status || 'unknown', rec.uploaded_at || nowIso(),
        rec.raw ? JSON.stringify(rec.raw) : null]);
    return this.get('SELECT * FROM assets WHERE id = ?', [id]);
  }

  updateAsset(id, fields) {
    const keys = Object.keys(fields).filter((k) => ASSET_FIELDS.includes(k));
    if (!keys.length) return;
    const sets = keys.map((k) => `${k} = ?`).join(', ');
    this.run(`UPDATE assets SET ${sets} WHERE id = ?`, [...keys.map((k) => fields[k]), id]);
  }

  deleteAsset(id) { this.run('DELETE FROM assets WHERE id = ?', [id]); }

  findReusableAsset(fileHash, creatorUserId) {
    if (!fileHash || !creatorUserId) return null;
    return this.get('SELECT * FROM assets WHERE file_hash = ? AND creator_user_id = ? ORDER BY id DESC LIMIT 1', [fileHash, String(creatorUserId)]);
  }

  listAssets({ search = '', accountId = null, folderId = null, category = null, dateFrom = null, dateTo = null } = {}) {
    const where = [];
    const params = [];
    if (search) {
      where.push('(a.display_name LIKE ? OR a.asset_id LIKE ? OR a.old_asset_id LIKE ?)');
      const like = `%${search}%`;
      params.push(like, like, like);
    }
    if (accountId) { where.push('a.account_id = ?'); params.push(accountId); }
    if (folderId === 'none') where.push('a.folder_id IS NULL');
    else if (folderId) { where.push('a.folder_id = ?'); params.push(folderId); }
    if (category) { where.push('a.category = ?'); params.push(category); }
    if (dateFrom) { where.push('a.uploaded_at >= ?'); params.push(dateFrom); }
    if (dateTo) { where.push('a.uploaded_at <= ?'); params.push(dateTo); }
    const sql = `SELECT a.*, acc.username AS account_username, f.name AS folder_name
                 FROM assets a LEFT JOIN accounts acc ON acc.id = a.account_id
                 LEFT JOIN folders f ON f.id = a.folder_id
                 ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                 ORDER BY a.id DESC LIMIT 2000`;
    return this.all(sql, params);
  }

  // ---------- folders ----------
  listFolders() { return this.all('SELECT * FROM folders ORDER BY name COLLATE NOCASE'); }
  addFolder(name) {
    const existing = this.get('SELECT * FROM folders WHERE name = ? COLLATE NOCASE', [name]);
    if (existing) return existing;
    const id = this.run('INSERT INTO folders(name, created_at) VALUES(?, ?)', [name, nowIso()]);
    return this.get('SELECT * FROM folders WHERE id = ?', [id]);
  }
  deleteFolder(id) {
    this.run('UPDATE assets SET folder_id = NULL WHERE folder_id = ?', [id]);
    this.run('DELETE FROM folders WHERE id = ?', [id]);
  }

  // ---------- experiences ----------
  listExperiences() {
    return this.all(`SELECT e.*,
      (SELECT COUNT(*) FROM experience_assets ea WHERE ea.experience_id = e.id) AS asset_count,
      (SELECT COUNT(*) FROM experience_assets ea WHERE ea.experience_id = e.id AND ea.status = 'granted') AS granted_count
      FROM experiences e ORDER BY e.id DESC`);
  }
  getExperience(id) { return this.get('SELECT * FROM experiences WHERE id = ?', [id]); }
  addExperience({ universe_id, name, creator_name, group_name, notes }) {
    const existing = this.get('SELECT * FROM experiences WHERE universe_id = ?', [String(universe_id)]);
    if (existing) {
      this.run('UPDATE experiences SET name = COALESCE(?, name), creator_name = COALESCE(?, creator_name), group_name = COALESCE(?, group_name), notes = COALESCE(?, notes) WHERE id = ?',
        [name || null, creator_name || null, group_name || null, notes || null, existing.id]);
      return this.getExperience(existing.id);
    }
    const id = this.run('INSERT INTO experiences(universe_id, name, creator_name, group_name, notes, created_at) VALUES(?,?,?,?,?,?)',
      [String(universe_id), name || null, creator_name || null, group_name || null, notes || null, nowIso()]);
    return this.getExperience(id);
  }
  updateExperience(id, fields) {
    const allowed = ['name', 'creator_name', 'group_name', 'notes'];
    const keys = Object.keys(fields).filter((k) => allowed.includes(k));
    if (!keys.length) return;
    this.run(`UPDATE experiences SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => fields[k]), id]);
  }
  deleteExperience(id) {
    this.run('DELETE FROM experience_assets WHERE experience_id = ?', [id]);
    this.run('DELETE FROM experiences WHERE id = ?', [id]);
  }
  listExperienceAssets(experienceId = null) {
    const sql = `SELECT ea.*, e.universe_id, e.name AS experience_name, a.display_name AS asset_name, a.account_id AS account_id
      FROM experience_assets ea JOIN experiences e ON e.id = ea.experience_id
      LEFT JOIN assets a ON a.asset_id = ea.asset_id
      ${experienceId ? 'WHERE ea.experience_id = ?' : ''} ORDER BY ea.id DESC`;
    return this.all(sql, experienceId ? [experienceId] : []);
  }
  associateExperienceAsset(experienceId, assetId) {
    this.run('INSERT INTO experience_assets(experience_id, asset_id, status, updated_at) VALUES(?,?,?,?) ON CONFLICT(experience_id, asset_id) DO UPDATE SET updated_at = excluded.updated_at',
      [experienceId, String(assetId), 'pending', nowIso()]);
  }
  removeExperienceAsset(experienceId, assetId) {
    this.run('DELETE FROM experience_assets WHERE experience_id = ? AND asset_id = ?', [experienceId, String(assetId)]);
  }
  setExperienceAssetStatus(experienceId, assetId, status, error = null) {
    this.run('INSERT INTO experience_assets(experience_id, asset_id, status, error, updated_at) VALUES(?,?,?,?,?) ON CONFLICT(experience_id, asset_id) DO UPDATE SET status = excluded.status, error = excluded.error, updated_at = excluded.updated_at',
      [experienceId, String(assetId), status, error, nowIso()]);
  }

  // ---------- scans ----------
  addScan({ source, universe_id, place_name, game_name, manifest, instance_count }) {
    const id = this.run('INSERT INTO scans(source, universe_id, place_name, game_name, instance_count, manifest_json, created_at) VALUES(?,?,?,?,?,?,?)',
      [source || 'unknown', universe_id ? String(universe_id) : null, place_name || '', game_name || '', instance_count || 0, JSON.stringify(manifest), nowIso()]);
    return this.getScan(id);
  }
  getScan(id) { return this.get('SELECT * FROM scans WHERE id = ?', [id]); }
  listScans(limit = 20) { return this.all('SELECT * FROM scans ORDER BY id DESC LIMIT ?', [limit]); }
  latestScan() { return this.get('SELECT * FROM scans ORDER BY id DESC LIMIT 1'); }

  // ---------- migrations ----------
  createMigration(rec) {
    const now = nowIso();
    const id = this.run(
      `INSERT INTO migrations(scan_id, old_asset_id, old_name, account_id, task_id, file_hash, upload_status, permission_status, replacement_status, instance_paths_json, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      [rec.scan_id || null, String(rec.old_asset_id), rec.old_name || '', rec.account_id || null, rec.task_id || null, rec.file_hash || null,
        rec.upload_status || 'pending', rec.permission_status || 'unknown', rec.replacement_status || 'not_applied',
        JSON.stringify(rec.instance_paths || []), now, now]);
    return this.getMigration(id);
  }
  getMigration(id) { return this.get('SELECT * FROM migrations WHERE id = ?', [id]); }
  findMigrationByTask(taskId) { return this.get('SELECT * FROM migrations WHERE task_id = ?', [taskId]); }
  latestCompletedMigration(oldAssetId) {
    return this.get("SELECT * FROM migrations WHERE old_asset_id = ? AND new_asset_id IS NOT NULL ORDER BY id DESC LIMIT 1", [String(oldAssetId)]);
  }
  listMigrations() {
    return this.all(`SELECT m.*, acc.username AS account_username FROM migrations m LEFT JOIN accounts acc ON acc.id = m.account_id ORDER BY m.id DESC`);
  }
  updateMigration(id, fields) {
    const keys = Object.keys(fields).filter((k) => MIGRATION_FIELDS.includes(k));
    if (!keys.includes('updated_at')) keys.push('updated_at');
    const sets = keys.map((k) => `${k} = ?`).join(', ');
    const values = keys.map((k) => (k === 'updated_at' ? nowIso() : fields[k]));
    this.run(`UPDATE migrations SET ${sets} WHERE id = ?`, [...values, id]);
  }
  deleteMigration(id) { this.run('DELETE FROM migrations WHERE id = ?', [id]); }

  // ---------- activity ----------
  addActivity(kind, message, level = 'info') {
    this.run('INSERT INTO activity(kind, message, level, created_at) VALUES(?,?,?,?)', [kind, message, level, nowIso()]);
    // keep the log bounded
    this.db.run('DELETE FROM activity WHERE id NOT IN (SELECT id FROM activity ORDER BY id DESC LIMIT 500)');
    this.schedulePersist();
  }
  listActivity(limit = 40) { return this.all('SELECT * FROM activity ORDER BY id DESC LIMIT ?', [limit]); }
}

module.exports = { Store, SCHEMA, parseJson, nowIso };
