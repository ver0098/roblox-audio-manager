'use strict';
/**
 * Roblox official API client.
 * Verified against create.roblox.com docs (December 2026):
 *  - OAuth 2.0:  https://apis.roblox.com/oauth/v1/{authorize,token,userinfo,token/revoke}
 *  - Assets:     POST https://apis.roblox.com/assets/v1/assets (multipart)
 *                GET  https://apis.roblox.com/assets/v1/operations/{operationId}
 *  - Quotas:     GET  https://apis.roblox.com/cloud/v2/users/{userId}/asset-quotas
 *  - Perms:      PATCH https://apis.roblox.com/asset-permissions-api/v1/assets/permissions
 *  - Public info: games.roblox.com/v1/games, economy.roblox.com/v2/assets/{id}/details
 * No cookie auth is implemented by design.
 */
const fs = require('fs');
const path = require('path');

const APIS = 'https://apis.roblox.com';
const OAUTH = APIS + '/oauth/v1';

class RobloxError extends Error {
  constructor(message, opts = {}) {
    super(message);
    this.name = 'RobloxError';
    this.status = opts.status || 0;
    this.code = opts.code || null;
    this.retryable = Boolean(opts.retryable);
    this.retryAfterMs = opts.retryAfterMs || null;
    this.body = opts.body || null;
  }
}

function parseRetryAfter(value) {
  if (!value) return null;
  const seconds = Number(value);
  if (!Number.isNaN(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return null;
}

async function request(url, { method = 'GET', headers = {}, body, timeoutMs = 60000, fetchImpl = fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(url, { method, headers, body, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const aborted = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new RobloxError(aborted ? 'Request timed out.' : 'Network error: ' + (err && err.message ? err.message : String(err)),
      { code: aborted ? 'TIMEOUT' : 'NETWORK', retryable: true });
  }
  let text = '';
  try { text = await res.text(); } catch { /* ignore */ }
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    if (json) {
      if (json.message) message = json.message;
      else if (Array.isArray(json.errors) && json.errors.length) message = json.errors.map((e) => e.message || JSON.stringify(e)).join('; ');
    }
    const retryAfterMs = parseRetryAfter(res.headers.get('retry-after'));
    throw new RobloxError(message, {
      status: res.status,
      code: (json && (json.code || (json.errors && json.errors[0] && json.errors[0].code))) || `HTTP_${res.status}`,
      retryable: res.status === 429 || res.status >= 500 || res.status === 408,
      retryAfterMs,
      body: text.slice(0, 2000),
    });
  }
  return json;
}

// ---------- OAuth ----------
function buildAuthorizeUrl({ clientId, redirectUri, scopes, state, nonce, codeChallenge }) {
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: scopes,
    response_type: 'code',
    state,
    nonce,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  });
  return `${OAUTH}/authorize?${params.toString()}`;
}

async function tokenRequest(fields, fetchImpl = fetch) {
  const body = new URLSearchParams(fields);
  return request(`${OAUTH}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    fetchImpl,
  });
}

async function revokeToken({ token, clientId, clientSecret }, fetchImpl = fetch) {
  const body = new URLSearchParams({ token, client_id: clientId });
  if (clientSecret) body.set('client_secret', clientSecret);
  return request(`${OAUTH}/token/revoke`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
    fetchImpl,
  });
}

async function userinfo(accessToken, fetchImpl = fetch) {
  return request(`${OAUTH}/userinfo`, { headers: { Authorization: `Bearer ${accessToken}` }, fetchImpl });
}

// ---------- Assets API ----------
async function createAudioAsset(accessToken, { userId, filePath, displayName, description = '' }, fetchImpl = fetch) {
  const buf = await fs.promises.readFile(filePath);
  const ext = path.extname(filePath).slice(1).toLowerCase();
  const types = { mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac' };
  const contentType = types[ext] || 'application/octet-stream';
  const form = new FormData();
  form.append('request', JSON.stringify({
    assetType: 'Audio',
    displayName: displayName || path.basename(filePath),
    description: description || '',
    creationContext: { creator: { userId: String(userId) } },
  }));
  form.append('fileContent', new Blob([buf], { type: contentType }), path.basename(filePath));
  return request(`${APIS}/assets/v1/assets`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}` },
    body: form,
    timeoutMs: 180000,
    fetchImpl,
  });
}

function operationIdFrom(operation) {
  if (!operation) return null;
  if (operation.operationId) return String(operation.operationId);
  if (operation.path) return String(operation.path).replace(/^operations\//, '');
  return null;
}

async function getOperation(accessToken, operationId, fetchImpl = fetch) {
  return request(`${APIS}/assets/v1/operations/${encodeURIComponent(operationId)}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    fetchImpl,
  });
}

async function getAssetMetadata(accessToken, assetId, fetchImpl = fetch) {
  return request(`${APIS}/assets/v1/assets/${encodeURIComponent(assetId)}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    fetchImpl,
  });
}

// ---------- Asset quotas ----------
async function getAssetQuotas(accessToken, userId, fetchImpl = fetch) {
  const filter = encodeURIComponent('quotaType == RateLimitUpload && assetType == Audio');
  return request(`${APIS}/cloud/v2/users/${encodeURIComponent(userId)}/asset-quotas?filter=${filter}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    fetchImpl,
  });
}

/** Normalizes the quota response into { usage, capacity, remaining, period, resetsAt }. */
function normalizeAudioQuota(response) {
  const quotas = (response && (response.assetQuotas || response.quotas || response.data)) || [];
  const list = Array.isArray(quotas) ? quotas : [];
  const match = list.find((q) => {
    const type = String(q.quotaType || '').toUpperCase();
    const asset = String(q.assetType || '').toUpperCase();
    return asset.includes('AUDIO') && (type.includes('UPLOAD') || type === 'RATE_LIMIT_UPLOAD' || type === '');
  }) || list[0] || null;
  if (!match) return null;
  const usage = Number(match.usage ?? match.used ?? 0);
  const capacity = Number(match.capacity ?? match.limit ?? 0);
  return {
    usage,
    capacity,
    remaining: Math.max(0, capacity - usage),
    period: match.period || null,
    resetsAt: match.usageResetTime || match.resetsAt || match.resetAt || match.expiresAt || match.nextResetTime || match.resetTime || null,
    raw: match,
  };
}

// ---------- Asset permissions ----------
async function grantAssetPermissions(accessToken, { subjectType = 'Universe', subjectId, assetIds, action = 'Use' }, fetchImpl = fetch) {
  const payload = {
    subjectType,
    subjectId: String(subjectId),
    action,
    requests: assetIds.map((id) => ({ assetId: Number(id), grantToDependencies: false })),
    enableDeepAccessCheck: false,
  };
  return request(`${APIS}/asset-permissions-api/v1/assets/permissions`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    fetchImpl,
  });
}

// ---------- Public info (no auth) ----------
async function getGameDetails(universeIds, fetchImpl = fetch) {
  const ids = universeIds.map(String).filter(Boolean);
  if (!ids.length) return {};
  const json = await request(`https://games.roblox.com/v1/games?universeIds=${encodeURIComponent(ids.join(','))}`, { fetchImpl });
  const map = {};
  for (const g of (json && json.data) || []) {
    map[String(g.id)] = { name: g.name, creatorName: g.creator && g.creator.name, creatorId: g.creator && g.creator.id, creatorType: g.creator && g.creator.type };
  }
  return map;
}

async function getAssetPublicDetails(assetId, fetchImpl = fetch) {
  try {
    const json = await request(`https://economy.roblox.com/v2/assets/${encodeURIComponent(assetId)}/details`, { fetchImpl });
    if (!json || !json.AssetId) return null;
    return {
      assetId: String(json.AssetId),
      name: json.Name || '',
      description: json.Description || '',
      assetTypeId: json.AssetTypeId || null,
      creatorId: json.Creator ? String(json.Creator.Id) : null,
      creatorName: json.Creator ? json.Creator.Name : '',
      creatorType: json.Creator ? json.Creator.CreatorType : null,
      created: json.Created || null,
      updated: json.Updated || null,
    };
  } catch {
    return null;
  }
}

module.exports = {
  APIS, OAUTH, RobloxError,
  request, buildAuthorizeUrl, tokenRequest, revokeToken, userinfo,
  createAudioAsset, operationIdFrom, getOperation, getAssetMetadata,
  getAssetQuotas, normalizeAudioQuota,
  grantAssetPermissions, getGameDetails, getAssetPublicDetails,
};
