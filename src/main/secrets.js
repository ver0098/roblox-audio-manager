'use strict';
/**
 * Small encrypted store for Roblox OAuth tokens.
 * The file is encrypted with Electron safeStorage, which uses Windows DPAPI
 * (per-user secure storage) on Windows. Tokens never enter the database,
 * the renderer, or logs. No Roblox password or .ROBLOSECURITY cookie is stored.
 */
const fs = require('fs');
const path = require('path');

class Secrets {
  constructor({ safeStorage, filePath }) {
    this.safeStorage = safeStorage;
    this.filePath = filePath;
    this.data = {};
    this._load();
  }

  _available() {
    try { return this.safeStorage.isEncryptionAvailable(); } catch { return false; }
  }

  _load() {
    try {
      if (!fs.existsSync(this.filePath)) { this.data = {}; return; }
      const raw = Buffer.from(fs.readFileSync(this.filePath, 'utf8'), 'base64');
      const json = this.safeStorage.decryptString(raw);
      this.data = JSON.parse(json);
    } catch (err) {
      // A corrupt or unreadable store is treated as empty; users reconnect accounts.
      console.error('[secrets] could not read encrypted store:', err.message);
      this.data = {};
    }
  }

  _save() {
    if (!this._available()) throw new Error('Windows secure storage is not available, so secrets cannot be saved.');
    const enc = this.safeStorage.encryptString(JSON.stringify(this.data));
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, enc.toString('base64'), { mode: 0o600 });
  }

  getAccountTokens(accountId) {
    return (this.data.accounts && this.data.accounts[String(accountId)]) || null;
  }

  setAccountTokens(accountId, tokens) {
    if (!this.data.accounts) this.data.accounts = {};
    this.data.accounts[String(accountId)] = tokens;
    this._save();
  }

  deleteAccountTokens(accountId) {
    if (this.data.accounts) delete this.data.accounts[String(accountId)];
    this._save();
  }

  getClientSecret() { return this.data.oauth_client_secret || ''; }

  setClientSecret(secret) {
    if (secret) this.data.oauth_client_secret = secret;
    else delete this.data.oauth_client_secret;
    this._save();
  }
}

module.exports = { Secrets };
