'use strict';
/**
 * Development helper: fills a local database with sample rows so every screen
 * can be checked visually without real Roblox accounts.
 * Usage: node tools/seed-smoke.js <data-dir>
 * Never point this at your real app data folder; use a separate --user-data-dir.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const { Store } = require('../src/main/lib/db');

async function main() {
  const dir = process.argv[2];
  if (!dir) { console.error('Usage: node tools/seed-smoke.js <data-dir>'); process.exit(1); }
  fs.mkdirSync(dir, { recursive: true });
  const dbPath = path.join(dir, 'ram.db');
  if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
  const wasmDir = path.dirname(require.resolve('sql.js/dist/sql-wasm.wasm'));
  const store = await Store.open(wasmDir, dbPath);

  const mediaDir = path.join(dir, 'sample-media');
  fs.mkdirSync(mediaDir, { recursive: true });
  const mk = (name, args) => {
    const out = path.join(mediaDir, name);
    const r = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args, out], { windowsHide: true, timeout: 30000 });
    if (r.status !== 0) throw new Error('ffmpeg failed for ' + name + ': ' + r.stderr.toString());
    return out;
  };
  const mp3a = mk('jet_engine_loop.mp3', ['-f', 'lavfi', '-i', 'sine=frequency=220:duration=3', '-ar', '44100', '-ac', '2', '-b:a', '128k']);
  const wavB = mk('cannon_fire.wav', ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '44100', '-ac', '1']);
  const wavBad = mk('radio_chatter_96k.wav', ['-f', 'lavfi', '-i', 'sine=frequency=330:duration=2', '-ar', '96000', '-ac', '4']);

  const alice = store.upsertAccount({ user_id: '1001', username: 'alice_dev', display_name: 'Alice Dev', avatar_url: '', scopes: 'openid profile asset:read asset:write' });
  const bob = store.upsertAccount({ user_id: '1002', username: 'bob_creator', display_name: 'Bob Creator', avatar_url: '', scopes: 'openid profile asset:read asset:write' });
  const carol = store.upsertAccount({ user_id: '1003', username: 'carol_old', display_name: 'Carol Old', avatar_url: '', scopes: 'openid' });
  store.updateAccount(alice.id, { status: 'connected', quota_json: JSON.stringify({ usage: 34, capacity: 100, remaining: 66, period: 'MONTH', resetsAt: '2027-01-12T00:00:00Z', fetchedAt: new Date().toISOString() }), quota_checked_at: new Date().toISOString() });
  store.updateAccount(bob.id, { status: 'connected', quota_json: JSON.stringify({ usage: 10, capacity: 10, remaining: 0, period: 'MONTH', resetsAt: '2027-01-03T00:00:00Z', fetchedAt: new Date().toISOString() }), quota_checked_at: new Date().toISOString() });
  store.updateAccount(carol.id, { status: 'needs_reauth', quota_json: null });
  store.setSetting('active_account_id', alice.id);
  store.setSetting('oauth_client_id', '1234567890-demo-client');

  const f1 = store.addAudioFile({ path: mp3a, hash: 'hash-jet', file_name: 'jet_engine_loop.mp3', format: 'mp3', size: fs.statSync(mp3a).size, duration: 3, sample_rate: 44100, channels: 2, codec: 'mp3', asset_name: 'Jet Engine Loop', description: 'Fighter jet engine loop for the aircraft game.', valid: true, issues: [] });
  const f2 = store.addAudioFile({ path: wavB, hash: 'hash-cannon', file_name: 'cannon_fire.wav', format: 'wav', size: fs.statSync(wavB).size, duration: 1, sample_rate: 44100, channels: 1, codec: 'pcm', asset_name: 'Cannon Fire', description: '', valid: true, issues: [] });
  const f3 = store.addAudioFile({
    path: wavBad, hash: 'hash-radio', file_name: 'radio_chatter_96k.wav', format: 'wav', size: fs.statSync(wavBad).size, duration: 2, sample_rate: 96000, channels: 4, codec: 'pcm', asset_name: 'Radio Chatter', description: '', valid: false,
    issues: [
      { code: 'SAMPLE_RATE', message: 'Sample rate is 96000 Hz. Roblox requires 48 kHz or less.', fixable: true },
      { code: 'CHANNELS', message: '4 audio channels found. Roblox allows mono, stereo, 3.0 or 5.1.', fixable: true },
    ],
  });

  const folderSfx = store.addFolder('Aircraft SFX');
  const folderMusic = store.addFolder('Radio & music');
  const a1 = store.addAsset({ asset_id: '900000001', account_id: alice.id, creator_user_id: alice.user_id, display_name: 'Jet Engine Loop', description: 'Fighter jet engine loop for the aircraft game.', file_hash: 'hash-jet', file_path: mp3a, moderation_state: 'Approved', folder_id: folderSfx.id, category: 'SFX' });
  store.addAsset({ asset_id: '900000002', account_id: alice.id, creator_user_id: alice.user_id, display_name: 'Cannon Fire', description: '', file_hash: 'hash-cannon', file_path: wavB, moderation_state: 'Approved', folder_id: folderSfx.id, category: 'SFX' });
  store.addAsset({ asset_id: '900000003', account_id: bob.id, creator_user_id: bob.user_id, display_name: 'Cockpit Warning Tone', description: '', file_hash: 'hash-warn', file_path: mp3a, moderation_state: 'PendingReview', folder_id: folderSfx.id, category: 'SFX' });
  store.addAsset({ asset_id: '900000004', account_id: alice.id, creator_user_id: alice.user_id, display_name: 'Radio Chatter (migrated)', description: 'Replaces old radio chatter audio.', file_hash: 'hash-radio-new', file_path: mp3a, moderation_state: 'Approved', old_asset_id: '111222333', folder_id: folderMusic.id, category: 'Radio' });

  const exp1 = store.addExperience({ universe_id: '1686885333', name: 'Aircraft Combat Demo', creator_name: 'alice_dev', group_name: 'Aircraft Game', notes: 'Main game universe.' });
  const exp2 = store.addExperience({ universe_id: '920587237', name: 'Aircraft Hangar Test Place', creator_name: 'alice_dev', group_name: 'Aircraft Game' });
  store.associateExperienceAsset(exp1.id, '900000001');
  store.associateExperienceAsset(exp1.id, '900000002');
  store.associateExperienceAsset(exp1.id, '900000003');
  store.setExperienceAssetStatus(exp1.id, '900000001', 'granted', null);
  store.setExperienceAssetStatus(exp1.id, '900000002', 'granted', null);
  store.setExperienceAssetStatus(exp1.id, '900000003', 'failed', 'NoPermission');
  store.associateExperienceAsset(exp2.id, '900000001');

  const manifest = {
    source: 'entire', universeId: '1686885333', placeName: 'Aircraft Combat Demo', gameName: 'Aircraft Combat Demo',
    instances: [
      { name: 'EngineLoop', path: 'Workspace.Aircraft.Fighter.EngineLoop', soundId: 'rbxassetid://111222333', assetId: '111222333', container: 'Workspace' },
      { name: 'EngineLoop', path: 'Workspace.Aircraft.Bomber.EngineLoop', soundId: 'rbxassetid://111222333', assetId: '111222333', container: 'Workspace' },
      { name: 'CannonSound', path: 'Workspace.Aircraft.Fighter.CannonSound', soundId: 'rbxassetid://444555666', assetId: '444555666', container: 'Workspace' },
      { name: 'CockpitTone', path: 'StarterPlayer.StarterPlayerScripts.Plane.CockpitTone', soundId: 'rbxassetid://900000003', assetId: '900000003', container: 'StarterPlayer' },
      { name: 'Wind', path: 'Workspace.Aircraft.Fighter.Wind', soundId: 'rbxassetid://900000001', assetId: '900000001', container: 'Workspace' },
      { name: 'OldRadio', path: 'Workspace.Base.Radio', soundId: 'rbxasset://sounds/radio.mp3', assetId: null, container: 'Workspace' },
    ],
  };
  const scan = store.addScan({ source: 'entire', universe_id: '1686885333', place_name: 'Aircraft Combat Demo', game_name: 'Aircraft Combat Demo', manifest, instance_count: manifest.instances.length });

  const taskMig = store.createTask({ type: 'migration', account_id: alice.id, payload: { fileId: f3.id, oldAssetId: '111222333', name: 'Radio Chatter' }, status: 'completed' });
  store.updateTask(taskMig.id, { progress: 1, stage: 'done', result: JSON.stringify({ assetId: '900000004', moderationState: 'Approved', reused: false, oldAssetId: '111222333' }), finished_at: new Date().toISOString(), started_at: new Date().toISOString(), attempts: 1 });
  const m1 = store.createMigration({ scan_id: scan.id, old_asset_id: '111222333', old_name: 'Radio Chatter', account_id: alice.id, task_id: taskMig.id, file_hash: 'hash-radio', instance_paths: manifest.instances.filter((i) => i.assetId === '111222333').map((i) => i.path) });
  store.updateMigration(m1.id, { new_asset_id: '900000004', upload_status: 'uploaded', replacement_status: 'applied', uploaded_at: new Date().toISOString() });

  const taskFail = store.createTask({ type: 'upload', account_id: bob.id, payload: { fileId: f2.id, name: 'Cannon Fire' }, status: 'completed' });
  store.updateTask(taskFail.id, { progress: 1, stage: 'done', result: JSON.stringify({ assetId: '900000002', moderationState: 'Approved', reused: false }), finished_at: new Date().toISOString(), started_at: new Date().toISOString(), attempts: 1 });
  const taskBad = store.createTask({ type: 'upload', account_id: alice.id, payload: { fileId: f3.id, name: 'Radio Chatter' }, status: 'failed' });
  store.updateTask(taskBad.id, { attempts: 1, error: 'Invalid audio file: sample rate too high (HTTP 400)', finished_at: new Date().toISOString() });
  const taskWait = store.createTask({ type: 'upload', account_id: carol.id, payload: { fileId: f1.id, name: 'Jet Engine Loop' }, status: 'queued' });
  const taskPerm = store.createTask({ type: 'permission', account_id: alice.id, payload: { experienceId: exp1.id, universeId: '1686885333', assetIds: ['900000004'] }, status: 'completed' });
  store.updateTask(taskPerm.id, { progress: 1, stage: 'done', result: JSON.stringify({ okCount: 1, failCount: 0 }), finished_at: new Date().toISOString(), attempts: 1 });
  void taskWait;

  store.addActivity('upload', 'Uploaded "Jet Engine Loop" → 900000001 as @alice_dev (moderation: Approved).', 'success');
  store.addActivity('migration', 'Migrated audio 111222333 → 900000004 as @alice_dev (moderation: Approved).', 'success');
  store.addActivity('permission', 'Permission for "Aircraft Combat Demo" as @alice_dev: 1 granted.', 'success');
  store.addActivity('quota', 'Paused uploads for @bob_creator: the monthly audio upload limit is reached.', 'warn');
  store.addActivity('scan', 'Studio plugin sent a manifest: 6 Sound instances, 4 unique audio IDs.', 'info');

  store.flush();
  store.close();
  console.log('Seeded', dbPath);
  void a1;
}
main().catch((err) => { console.error(err); process.exit(1); });
