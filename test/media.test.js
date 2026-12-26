'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const media = require('../src/main/lib/media');

const hasFfmpeg = media.toolAvailable('ffmpeg') && media.toolAvailable('ffprobe');

function makeAudio(dir, name, args) {
  const out = path.join(dir, name);
  const res = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args, out], { windowsHide: true, timeout: 30000 });
  if (res.status !== 0) throw new Error('ffmpeg failed: ' + res.stderr.toString());
  return out;
}

test('validateAudio reports Roblox requirement violations', () => {
  const okIssues = media.validateAudio({ format: 'mp3', size: 5 * 1024 * 1024, duration: 200, sampleRate: 44100, channels: 2, probed: true });
  assert.deepEqual(okIssues, []);

  const size = media.validateAudio({ format: 'wav', size: 25 * 1024 * 1024, duration: 100, sampleRate: 44100, channels: 2, probed: true });
  assert.equal(size[0].code, 'SIZE');
  assert.equal(size[0].fixable, true);

  const long = media.validateAudio({ format: 'mp3', size: 1000, duration: 421, sampleRate: 44100, channels: 2, probed: true });
  assert.equal(long[0].code, 'DURATION');
  assert.equal(long[0].fixable, true);

  const rate = media.validateAudio({ format: 'wav', size: 1000, duration: 10, sampleRate: 96000, channels: 2, probed: true });
  assert.equal(rate[0].code, 'SAMPLE_RATE');

  const ch = media.validateAudio({ format: 'wav', size: 1000, duration: 10, sampleRate: 44100, channels: 4, probed: true });
  assert.equal(ch[0].code, 'CHANNELS');

  const fmt = media.validateAudio({ format: 'm4a', size: 1000, duration: 10, sampleRate: 44100, channels: 2, probed: true });
  assert.equal(fmt[0].code, 'FORMAT');
  assert.equal(fmt[0].fixable, false);

  // Exactly 7:00 is allowed; 20 MB exactly is not.
  const boundary = media.validateAudio({ format: 'mp3', size: 20 * 1024 * 1024, duration: 420, sampleRate: 48000, channels: 6, probed: true });
  assert.deepEqual(boundary.map((i) => i.code), ['SIZE']);
});

test('inspectAudioFile reads real audio details and hashes', { skip: !hasFfmpeg }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ram-media-'));
  try {
    const wav = makeAudio(dir, 'tone.wav', ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '44100', '-ac', '2']);
    const info = await media.inspectAudioFile(wav, { ffprobe: 'ffprobe' });
    assert.equal(info.format, 'wav');
    assert.equal(info.probed, true);
    assert.equal(info.channels, 2);
    assert.equal(info.sample_rate, 44100);
    assert.ok(Math.abs(info.duration - 1) < 0.2);
    assert.equal(info.valid, true);
    assert.equal(info.hash.length, 64);
    assert.equal(info.issues.length, 0);

    const second = await media.inspectAudioFile(wav, { ffprobe: 'ffprobe' });
    assert.equal(second.hash, info.hash);

    const highRate = makeAudio(dir, 'rate.wav', ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ar', '96000', '-ac', '2']);
    const bad = await media.inspectAudioFile(highRate, { ffprobe: 'ffprobe' });
    assert.equal(bad.valid, false);
    assert.ok(bad.issues.some((i) => i.code === 'SAMPLE_RATE'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('convertToMp3 fixes sample rate, channels and size issues locally', { skip: !hasFfmpeg }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ram-conv-'));
  try {
    const src = makeAudio(dir, 'quad.wav', ['-f', 'lavfi', '-i', 'sine=frequency=330:duration=2', '-ar', '96000', '-ac', '4']);
    const before = await media.inspectAudioFile(src, { ffprobe: 'ffprobe' });
    assert.equal(before.valid, false);
    assert.ok(before.issues.some((i) => i.code === 'SAMPLE_RATE'));
    assert.ok(before.issues.some((i) => i.code === 'CHANNELS'));

    const out = path.join(dir, 'fixed.mp3');
    await media.convertToMp3(src, out, { ffmpeg: 'ffmpeg', bitrate: '128k', sampleRate: 44100, channels: 2 });
    const after = await media.inspectAudioFile(out, { ffprobe: 'ffprobe' });
    assert.equal(after.format, 'mp3');
    assert.equal(after.valid, true, JSON.stringify(after.issues));
    assert.equal(after.sample_rate, 44100);
    assert.equal(after.channels, 2);
    assert.ok(Math.abs(after.duration - 2) < 0.3);
    assert.ok(fs.existsSync(src), 'original file must be preserved');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('convertToMp3 can trim audio longer than 7 minutes', { skip: !hasFfmpeg }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ram-trim-'));
  try {
    // Fast silent WAV, 7 minutes + 5 seconds at a low sample rate for speed.
    const src = makeAudio(dir, 'long.wav', ['-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '425']);
    const before = await media.inspectAudioFile(src, { ffprobe: 'ffprobe' });
    assert.ok(before.issues.some((i) => i.code === 'DURATION'));
    const out = path.join(dir, 'trimmed.mp3');
    await media.convertToMp3(src, out, { ffmpeg: 'ffmpeg', bitrate: '64k', sampleRate: 44100, channels: 2, trimTo: 419 });
    const after = await media.inspectAudioFile(out, { ffprobe: 'ffprobe' });
    assert.equal(after.valid, true, JSON.stringify(after.issues));
    assert.ok(after.duration <= 420.5, 'duration after trim: ' + after.duration);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scanFolderForAudio collects supported formats recursively', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ram-scan-'));
  try {
    fs.mkdirSync(path.join(dir, 'sub'));
    fs.writeFileSync(path.join(dir, 'a.mp3'), 'x');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'x');
    fs.writeFileSync(path.join(dir, 'sub', 'c.FLAC'), 'x');
    fs.writeFileSync(path.join(dir, 'sub', 'd.ogg'), 'x');
    const flat = media.scanFolderForAudio(dir, false);
    assert.equal(flat.length, 1);
    const deep = media.scanFolderForAudio(dir, true).sort();
    assert.equal(deep.length, 3);
    assert.ok(deep.some((p) => p.endsWith('c.FLAC')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
