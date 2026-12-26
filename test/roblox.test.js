'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const roblox = require('../src/main/lib/roblox');

function fakeResponse(status, body, headers = {}) {
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (h.has(name.toLowerCase()) ? h.get(name.toLowerCase()) : null) },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

test('buildAuthorizeUrl uses the official endpoint with PKCE and state', () => {
  const url = new URL(roblox.buildAuthorizeUrl({ clientId: 'cid', redirectUri: 'http://localhost:47823/oauth/callback', scopes: 'openid profile asset:read asset:write', state: 'st', nonce: 'nn', codeChallenge: 'cc' }));
  assert.equal(url.origin + url.pathname, 'https://apis.roblox.com/oauth/v1/authorize');
  assert.equal(url.searchParams.get('client_id'), 'cid');
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:47823/oauth/callback');
  assert.equal(url.searchParams.get('scope'), 'openid profile asset:read asset:write');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('code_challenge'), 'cc');
  assert.equal(url.searchParams.get('state'), 'st');
  assert.equal(url.searchParams.get('nonce'), 'nn');
});

test('request classifies rate limits and permanent errors without retrying them silently', async () => {
  let calls = 0;
  const limited = async () => { calls += 1; return fakeResponse(429, { message: 'Too many requests' }, { 'Retry-After': '7' }); };
  await assert.rejects(() => roblox.request('https://example.test/x', { fetchImpl: limited }), (err) => {
    assert.equal(err.name, 'RobloxError');
    assert.equal(err.status, 429);
    assert.equal(err.retryable, true);
    assert.equal(err.retryAfterMs, 7000);
    return true;
  });
  assert.equal(calls, 1);

  const bad = async () => fakeResponse(403, { message: 'Insufficient scope' });
  await assert.rejects(() => roblox.request('https://example.test/x', { fetchImpl: bad }), (err) => {
    assert.equal(err.status, 403);
    assert.equal(err.retryable, false);
    assert.match(err.message, /Insufficient scope/);
    return true;
  });

  const net = async () => { throw new TypeError('fetch failed'); };
  await assert.rejects(() => roblox.request('https://example.test/x', { fetchImpl: net }), (err) => {
    assert.equal(err.code, 'NETWORK');
    assert.equal(err.retryable, true);
    return true;
  });
});

test('createAudioAsset sends the documented multipart fields', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ram-roblox-'));
  const file = path.join(dir, 'sound.mp3');
  fs.writeFileSync(file, Buffer.from([1, 2, 3, 4]));
  try {
    let captured = null;
    const fetchImpl = async (url, opts) => {
      captured = { url, opts };
      return fakeResponse(200, { operationId: 'op-1', path: 'operations/op-1' });
    };
    const res = await roblox.createAudioAsset('token-123', { userId: '555', filePath: file, displayName: 'Engine', description: 'Loop' }, fetchImpl);
    assert.equal(roblox.operationIdFrom(res), 'op-1');
    assert.equal(captured.url, 'https://apis.roblox.com/assets/v1/assets');
    assert.equal(captured.opts.method, 'POST');
    assert.equal(captured.opts.headers.Authorization, 'Bearer token-123');
    assert.ok(captured.opts.body instanceof FormData);
    const request = JSON.parse(captured.opts.body.get('request'));
    assert.equal(request.assetType, 'Audio');
    assert.equal(request.displayName, 'Engine');
    assert.equal(request.description, 'Loop');
    assert.equal(request.creationContext.creator.userId, '555');
    const blob = captured.opts.body.get('fileContent');
    assert.equal(blob.type, 'audio/mpeg');
    assert.equal(blob.size, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getOperation, quotas and permissions use documented URLs and scopes', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    if (url.includes('/operations/')) return fakeResponse(200, { done: true, response: { assetId: '777', moderationResult: { moderationState: 'Approved' } } });
    if (url.includes('/asset-quotas')) {
      return fakeResponse(200, { assetQuotas: [{ quotaType: 'RATE_LIMIT_UPLOAD', assetType: 'AUDIO', usage: '15', capacity: '100', period: 'MONTH', usageResetTime: '2027-01-15T00:00:00Z' }] });
    }
    if (url.includes('/asset-permissions-api/')) return fakeResponse(200, { successAssetIds: [777], errors: [{ assetId: 778, code: 'NoPermission' }] });
    return fakeResponse(404, {});
  };
  const op = await roblox.getOperation('tok', 'op-1', fetchImpl);
  assert.equal(op.response.assetId, '777');
  const quotas = await roblox.getAssetQuotas('tok', '555', fetchImpl);
  const q = roblox.normalizeAudioQuota(quotas);
  assert.equal(q.usage, 15);
  assert.equal(q.capacity, 100);
  assert.equal(q.remaining, 85);
  assert.equal(q.resetsAt, '2027-01-15T00:00:00Z');

  const grant = await roblox.grantAssetPermissions('tok', { subjectType: 'Universe', subjectId: '1234', assetIds: ['777', '778'], action: 'Use' }, fetchImpl);
  assert.deepEqual(grant.successAssetIds, [777]);
  const permCall = calls.find((c) => c.url.includes('asset-permissions-api'));
  assert.equal(permCall.opts.method, 'PATCH');
  assert.equal(permCall.url, 'https://apis.roblox.com/asset-permissions-api/v1/assets/permissions');
  assert.equal(permCall.opts.headers.Authorization, 'Bearer tok');
  const body = JSON.parse(permCall.opts.body);
  assert.equal(body.subjectType, 'Universe');
  assert.equal(body.subjectId, '1234');
  assert.equal(body.action, 'Use');
  assert.equal(body.requests.length, 2);
  assert.equal(body.requests[0].assetId, 777);
  assert.equal(body.requests[0].grantToDependencies, false);

  const quotaCall = calls.find((c) => c.url.includes('/asset-quotas'));
  assert.equal(quotaCall.url, 'https://apis.roblox.com/cloud/v2/users/555/asset-quotas?filter=quotaType%20%3D%3D%20RateLimitUpload%20%26%26%20assetType%20%3D%3D%20Audio');
});

test('normalizeAudioQuota handles empty and unknown responses', () => {
  assert.equal(roblox.normalizeAudioQuota(null), null);
  assert.equal(roblox.normalizeAudioQuota({ assetQuotas: [] }), null);
  const q = roblox.normalizeAudioQuota({ assetQuotas: [{ quotaType: 'RATE_LIMIT_UPLOAD', assetType: 'AUDIO', usage: 10, capacity: 10 }] });
  assert.equal(q.remaining, 0);
  assert.equal(q.resetsAt, null);
});

test('getGameDetails resolves experience names from the public endpoint', async () => {
  let url = null;
  const fetchImpl = async (u) => { url = u; return fakeResponse(200, { data: [{ id: 42, name: 'My Game', creator: { id: 9, name: 'Dev', type: 'User' } }] }); };
  const map = await roblox.getGameDetails(['42'], fetchImpl);
  assert.equal(url, 'https://games.roblox.com/v1/games?universeIds=42');
  assert.deepEqual(map['42'], { name: 'My Game', creatorName: 'Dev', creatorId: 9, creatorType: 'User' });
});
