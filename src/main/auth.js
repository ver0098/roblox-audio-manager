'use strict';
/**
 * Roblox OAuth 2.0 (authorization code + PKCE) account linking.
 * Uses the official endpoints from create.roblox.com/docs/cloud/auth/oauth2.
 * Access tokens last ~15 minutes; refresh tokens are single-use and last 90 days,
 * so every refresh token returned by Roblox replaces the stored one.
 */
const crypto = require('crypto');
const http = require('http');
const roblox = require('./lib/roblox');
const { nowIso } = require('./lib/db');

class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthError';
  }
}

const base64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

const CALLBACK_PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>Roblox Audio Manager</title>
<style>body{background:#0f1115;color:#e6e9ef;font-family:Segoe UI,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
.card{background:#171a21;border:1px solid #2a2f3a;border-radius:14px;padding:28px 36px;text-align:center;max-width:420px}h1{font-size:18px;margin:0 0 8px}p{color:#9aa3b2;font-size:14px;margin:0}</style></head>
<body><div class="card"><h1 id="t">Roblox Audio Manager</h1><p id="m">You can close this tab and return to the app.</p></div>
<script>var q=new URLSearchParams(location.search);if(q.get('error')){document.getElementById('t').textContent='Sign-in was not completed';document.getElementById('m').textContent='Error: '+q.get('error');}</script></body></html>`;

class AuthService {
  constructor({ store, secrets, openExternal, fetchImpl = fetch }) {
    this.store = store;
    this.secrets = secrets;
    this.openExternal = openExternal;
    this.fetchImpl = fetchImpl;
  }

  clientConfig() {
    return {
      clientId: String(this.store.getSetting('oauth_client_id', '') || '').trim(),
      clientSecret: this.secrets.getClientSecret(),
      redirectPort: Number(this.store.getSetting('oauth_redirect_port', 47823)) || 47823,
      scopes: String(this.store.getSetting('oauth_scopes', 'openid profile asset:read asset:write asset-permissions:write')),
    };
  }

  redirectUri() {
    return `http://localhost:${this.clientConfig().redirectPort}/oauth/callback`;
  }

  markNeedsReauth(accountId, reason) {
    const acct = this.store.getAccount(accountId);
    if (!acct) return;
    if (acct.status !== 'needs_reauth') {
      this.store.updateAccount(accountId, { status: 'needs_reauth' });
      this.store.addActivity('auth', `Account @${acct.username} needs to be reconnected: ${reason}`, 'error');
    }
  }

  async getAccessToken(accountId, { forceRefresh = false } = {}) {
    const acct = this.store.getAccount(accountId);
    if (!acct) throw new AuthError('Account not found.');
    const tokens = this.secrets.getAccountTokens(accountId);
    if (!tokens || !tokens.refresh_token) {
      throw new AuthError(`No saved sign-in for @${acct.username}. Connect the account again.`);
    }
    if (!forceRefresh && tokens.access_token && tokens.expires_at && tokens.expires_at - 60000 > Date.now()) {
      return tokens.access_token;
    }
    const cfg = this.clientConfig();
    if (!cfg.clientId) throw new AuthError('Roblox OAuth Client ID is missing. Add it in Settings.');
    const fields = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: cfg.clientId };
    if (cfg.clientSecret) fields.client_secret = cfg.clientSecret;
    let res;
    try {
      res = await roblox.tokenRequest(fields, this.fetchImpl);
    } catch (err) {
      if (err.status === 400 || err.status === 401) {
        this.markNeedsReauth(accountId, 'the sign-in expired or was revoked');
        throw new AuthError('The Roblox sign-in for @' + acct.username + ' expired or was revoked. Reconnect the account.');
      }
      throw err; // network / server errors keep the account as-is and stay retryable
    }
    if (!res || !res.access_token) {
      this.markNeedsReauth(accountId, 'Roblox did not return an access token');
      throw new AuthError('Roblox did not return an access token. Reconnect the account.');
    }
    const next = {
      access_token: res.access_token,
      refresh_token: res.refresh_token || tokens.refresh_token,
      expires_at: Date.now() + ((Number(res.expires_in) || 900) * 1000),
      scopes: res.scope || tokens.scopes || acct.scopes,
    };
    this.secrets.setAccountTokens(accountId, next);
    this.store.updateAccount(accountId, { status: 'connected', scopes: next.scopes, token_expires_at: new Date(next.expires_at).toISOString() });
    return next.access_token;
  }

  /** Runs the browser sign-in and stores the new account. Resolves with the account row. */
  async connectAccount({ timeoutMs = 5 * 60 * 1000 } = {}) {
    const cfg = this.clientConfig();
    if (!cfg.clientId) throw new AuthError('Add your Roblox OAuth Client ID in Settings first. See the Setup Guide for the exact steps.');
    const redirectUri = this.redirectUri();
    const verifier = base64url(crypto.randomBytes(48));
    const challenge = base64url(crypto.createHash('sha256').update(verifier).digest());
    const state = base64url(crypto.randomBytes(16));
    const nonce = base64url(crypto.randomBytes(16));
    const url = roblox.buildAuthorizeUrl({ clientId: cfg.clientId, redirectUri, scopes: cfg.scopes, state, nonce, codeChallenge: challenge });

    const code = await new Promise((resolve, reject) => {
      let done = false;
      const finish = (fn, arg) => { if (done) return; done = true; clearTimeout(timer); try { server.close(); } catch { /* ignore */ } fn(arg); };
      const server = http.createServer((req, res) => {
        let parsed;
        try { parsed = new URL(req.url, redirectUri); } catch { res.writeHead(400); res.end(); return; }
        if (parsed.pathname !== '/oauth/callback') { res.writeHead(404); res.end('Not found'); return; }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CALLBACK_PAGE);
        const err = parsed.searchParams.get('error');
        if (err) return finish(reject, new AuthError('Roblox sign-in was canceled or denied (' + err + ').'));
        if (parsed.searchParams.get('state') !== state) return finish(reject, new AuthError('Sign-in state did not match. Try again.'));
        const c = parsed.searchParams.get('code');
        if (!c) return finish(reject, new AuthError('Roblox did not return an authorization code.'));
        finish(resolve, c);
      });
      const timer = setTimeout(() => finish(reject, new AuthError('Sign-in timed out after 5 minutes.')), timeoutMs);
      server.on('error', (err) => finish(reject, new AuthError('Could not open local sign-in port ' + cfg.redirectPort + ': ' + err.message)));
      server.listen(cfg.redirectPort, () => {
        try { this.openExternal(url); } catch (err) { finish(reject, new AuthError('Could not open the browser: ' + err.message)); }
      });
    });

    const fields = { grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: cfg.clientId, code_verifier: verifier };
    if (cfg.clientSecret) fields.client_secret = cfg.clientSecret;
    let tok;
    try {
      tok = await roblox.tokenRequest(fields, this.fetchImpl);
    } catch (err) {
      throw new AuthError('Token exchange failed: ' + err.message);
    }
    if (!tok || !tok.access_token) throw new AuthError('Roblox did not return an access token. Check the OAuth app scopes and redirect URL.');
    let info;
    try {
      info = await roblox.userinfo(tok.access_token, this.fetchImpl);
    } catch (err) {
      throw new AuthError('Could not load the Roblox profile (userinfo failed: ' + err.message + '). Check that the openid and profile scopes are allowed for your OAuth app.');
    }
    if (!info || !info.sub) throw new AuthError('Roblox userinfo did not include a user ID. Check that the openid scope is enabled.');
    const account = this.store.upsertAccount({
      user_id: String(info.sub),
      username: info.preferred_username || info.name || ('user' + info.sub),
      display_name: info.nickname || info.name || '',
      avatar_url: info.picture || '',
      scopes: tok.scope || cfg.scopes,
    });
    const expiresAt = Date.now() + ((Number(tok.expires_in) || 900) * 1000);
    this.secrets.setAccountTokens(account.id, {
      access_token: tok.access_token,
      refresh_token: tok.refresh_token || '',
      expires_at: expiresAt,
      scopes: tok.scope || cfg.scopes,
    });
    this.store.updateAccount(account.id, { token_expires_at: new Date(expiresAt).toISOString(), status: 'connected' });
    this.store.addActivity('account', `Connected Roblox account @${account.username}.`, 'info');
    return this.store.getAccount(account.id);
  }

  async disconnectAccount(accountId, { revoke = true } = {}) {
    const acct = this.store.getAccount(accountId);
    if (!acct) return;
    const tokens = this.secrets.getAccountTokens(accountId);
    if (revoke && tokens && tokens.refresh_token) {
      const cfg = this.clientConfig();
      if (cfg.clientId) {
        try { await roblox.revokeToken({ token: tokens.refresh_token, clientId: cfg.clientId, clientSecret: cfg.clientSecret }, this.fetchImpl); } catch { /* best effort */ }
      }
    }
    try { this.secrets.deleteAccountTokens(accountId); } catch { /* ignore */ }
    this.store.updateAccount(accountId, { status: 'disconnected' });
    this.store.addActivity('account', `Disconnected Roblox account @${acct.username}.`, 'info');
  }
}

module.exports = { AuthService, AuthError };
