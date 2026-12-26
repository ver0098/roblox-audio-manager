'use strict';
/**
 * Local Studio bridge. Listens on 127.0.0.1 only and requires the pairing
 * token (header x-ram-token) that the app shows in Settings.
 */
const http = require('http');
const crypto = require('crypto');
const { parseJson, nowIso } = require('./lib/db');

const MAX_BODY = 25 * 1024 * 1024;

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

class BridgeServer {
  constructor({ store, port, token, emit = () => {} }) {
    this.store = store;
    this.port = port;
    this.token = token;
    this.emit = emit;
    this.server = null;
    this.error = null;
  }

  start() {
    if (this.server) return Promise.resolve({ ok: true, port: this.port });
    return new Promise((resolve) => {
      this.server = http.createServer((req, res) => this._handle(req, res));
      this.server.on('error', (err) => {
        this.error = err.message;
        this.server = null;
        resolve({ ok: false, error: err.message });
      });
      this.server.listen(this.port, '127.0.0.1', () => {
        this.error = null;
        resolve({ ok: true, port: this.port });
      });
    });
  }

  stop() {
    if (!this.server) return;
    try { this.server.close(); } catch { /* ignore */ }
    this.server = null;
  }

  _json(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' });
    res.end(body);
  }

  _handle(req, res) {
    const token = req.headers['x-ram-token'];
    if (!safeEqual(token, this.token)) {
      this._json(res, 401, { ok: false, error: 'Invalid or missing pairing token.' });
      return;
    }
    let url;
    try { url = new URL(req.url, 'http://127.0.0.1'); } catch { this._json(res, 400, { ok: false, error: 'Bad request.' }); return; }
    const route = `${req.method} ${url.pathname}`;
    if (route === 'GET /api/health') {
      this._json(res, 200, { ok: true, name: 'Roblox Audio Manager', time: nowIso() });
      return;
    }
    if (route === 'GET /api/mappings') {
      const rows = this.store.listMigrations().filter((m) => m.new_asset_id && m.upload_status === 'uploaded');
      const mappings = rows.map((m) => ({
        oldAssetId: String(m.old_asset_id),
        newAssetId: String(m.new_asset_id),
        oldName: m.old_name || '',
        replacementStatus: m.replacement_status,
        updatedAt: m.updated_at,
      }));
      this._json(res, 200, { ok: true, mappings, scannedAt: nowIso() });
      return;
    }
    if (req.method === 'POST') {
      let size = 0;
      const chunks = [];
      let aborted = false;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) { aborted = true; req.destroy(); return; }
        chunks.push(c);
      });
      req.on('error', () => { /* client went away */ });
      req.on('end', () => {
        if (aborted) { this._json(res, 413, { ok: false, error: 'Request too large.' }); return; }
        let body;
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { this._json(res, 400, { ok: false, error: 'Body must be JSON.' }); return; }
        try {
          if (url.pathname === '/api/manifest') this._manifest(body, res);
          else if (url.pathname === '/api/replaced') this._replaced(body, res);
          else this._json(res, 404, { ok: false, error: 'Unknown endpoint.' });
        } catch (err) {
          this._json(res, 500, { ok: false, error: err.message });
        }
      });
      return;
    }
    this._json(res, 404, { ok: false, error: 'Unknown endpoint.' });
  }

  _manifest(body, res) {
    const instances = Array.isArray(body.instances) ? body.instances : [];
    const clean = [];
    for (const inst of instances) {
      if (!inst || typeof inst !== 'object') continue;
      clean.push({
        name: String(inst.name || '').slice(0, 200),
        path: String(inst.path || '').slice(0, 1000),
        assetId: inst.assetId ? String(inst.assetId) : null,
        soundId: String(inst.soundId || '').slice(0, 500),
        container: String(inst.container || '').slice(0, 200),
      });
    }
    const gameName = String(body.gameName || '').slice(0, 200);
    const placeName = String(body.placeName || '').slice(0, 200);
    const source = String(body.source || 'studio').slice(0, 40);
    const universeId = body.universeId ? String(body.universeId).slice(0, 40) : null;
    const scan = this.store.addScan({
      source, universe_id: universeId, place_name: placeName, game_name: gameName,
      manifest: { instances: clean, universeId, placeName, gameName, source, receivedAt: nowIso() },
      instance_count: clean.length,
    });
    const uniqueIds = new Set(clean.filter((i) => i.assetId).map((i) => i.assetId));
    this.store.addActivity('scan', `Studio plugin sent a manifest: ${clean.length} Sound instances, ${uniqueIds.size} unique audio IDs.`, 'info');
    this.emit('changed', { reason: 'scan', scanId: scan.id });
    this._json(res, 200, { ok: true, scanId: scan.id, instanceCount: clean.length, uniqueAudioIds: uniqueIds.size });
  }

  _replaced(body, res) {
    const applied = Array.isArray(body.applied) ? body.applied : [];
    const undone = Array.isArray(body.undone) ? body.undone : [];
    let changed = 0;
    for (const a of applied) {
      const oldId = String(a.oldAssetId || '');
      const newId = String(a.newAssetId || '');
      const rows = this.store.all('SELECT * FROM migrations WHERE old_asset_id = ? AND new_asset_id = ?', [oldId, newId]);
      for (const m of rows) {
        this.store.updateMigration(m.id, { replacement_status: 'applied' });
        changed += 1;
      }
    }
    for (const u of undone) {
      const oldId = String(u.oldAssetId || '');
      const newId = String(u.newAssetId || '');
      const rows = this.store.all('SELECT * FROM migrations WHERE old_asset_id = ? AND new_asset_id = ?', [oldId, newId]);
      for (const m of rows) {
        this.store.updateMigration(m.id, { replacement_status: 'undone' });
        changed += 1;
      }
    }
    if (changed) {
      const n = applied.reduce((sum, a) => sum + (Number(a.count) || 0), 0);
      const un = undone.reduce((sum, u) => sum + (Number(u.count) || 0), 0);
      if (n) this.store.addActivity('migration', `Studio plugin replaced ${n} Sound instance(s) with migrated audio IDs.`, 'success');
      if (un) this.store.addActivity('migration', `Studio plugin restored ${un} Sound instance(s) from backup (undo).`, 'info');
      this.emit('changed', { reason: 'replaced' });
    }
    this._json(res, 200, { ok: true, updated: changed });
  }
}

module.exports = { BridgeServer };
