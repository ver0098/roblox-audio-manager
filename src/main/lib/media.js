'use strict';
/**
 * Local audio inspection, validation and FFmpeg conversion.
 * Limits come from Roblox docs (audio/assets): <20 MB, <=7 minutes,
 * sample rate <=48 kHz, mono or stereo/3.0/5.1, formats mp3/ogg/wav/flac.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const SUPPORTED_FORMATS = ['mp3', 'ogg', 'wav', 'flac'];
const CONTENT_TYPES = { mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', flac: 'audio/flac' };
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_DURATION = 420; // seconds
const MAX_SAMPLE_RATE = 48000;
const ALLOWED_CHANNELS = [1, 2, 3, 6];

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return CONTENT_TYPES[ext] || 'application/octet-stream';
}

function toolAvailable(toolPath, versionArg = '-version') {
  try {
    const res = spawnSync(toolPath, [versionArg], { timeout: 8000, windowsHide: true });
    return res.status === 0;
  } catch {
    return false;
  }
}

function resolveTools(settings = {}) {
  const ffmpeg = settings.ffmpegPath && fs.existsSync(settings.ffmpegPath) ? settings.ffmpegPath : 'ffmpeg';
  const ffprobe = settings.ffprobePath && fs.existsSync(settings.ffprobePath) ? settings.ffprobePath : 'ffprobe';
  return {
    ffmpeg,
    ffprobe,
    ffmpegAvailable: toolAvailable(ffmpeg),
    ffprobeAvailable: toolAvailable(ffprobe),
  };
}

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function ffprobe(filePath, ffprobePath = 'ffprobe') {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    let child;
    try {
      child = spawn(ffprobePath, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath], { windowsHide: true });
    } catch (e) {
      resolve({ ok: false, error: e.message });
      return;
    }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* ignore */ } }, 20000);
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: e.message }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) { resolve({ ok: false, error: err.trim() || `ffprobe exited with code ${code}` }); return; }
      try { resolve({ ok: true, data: JSON.parse(out) }); } catch (e) { resolve({ ok: false, error: 'Invalid ffprobe output' }); }
    });
  });
}

function validateAudio({ format, size, duration, sampleRate, channels, probed }) {
  const issues = [];
  if (!SUPPORTED_FORMATS.includes(String(format).toLowerCase())) {
    issues.push({ code: 'FORMAT', message: `Unsupported format ".${format}". Use MP3, WAV, OGG or FLAC.`, fixable: false });
  }
  if (size >= MAX_BYTES) {
    issues.push({ code: 'SIZE', message: `File is ${(size / (1024 * 1024)).toFixed(2)} MB. Roblox requires less than 20 MB.`, fixable: true });
  }
  if (duration === null || duration === undefined) {
    if (!probed) issues.push({ code: 'PROBE_FAILED', message: 'Could not read audio details. Install FFmpeg or check that the file is valid.', fixable: false });
  } else if (duration > MAX_DURATION) {
    issues.push({ code: 'DURATION', message: `Audio is ${Math.floor(duration / 60)}m ${Math.round(duration % 60)}s. Roblox allows at most 7 minutes.`, fixable: true, trim: true });
  }
  if (sampleRate !== null && sampleRate !== undefined && sampleRate > MAX_SAMPLE_RATE) {
    issues.push({ code: 'SAMPLE_RATE', message: `Sample rate is ${sampleRate} Hz. Roblox requires 48 kHz or less.`, fixable: true });
  }
  if (channels !== null && channels !== undefined && !ALLOWED_CHANNELS.includes(channels)) {
    issues.push({ code: 'CHANNELS', message: `${channels} audio channels found. Roblox allows mono, stereo, 3.0 or 5.1.`, fixable: true });
  }
  if (probed && channels === null && format) {
    issues.push({ code: 'NO_AUDIO_STREAM', message: 'No audio stream found in this file.', fixable: false });
  }
  return issues;
}

async function inspectAudioFile(filePath, tools = {}) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error('File not found: ' + filePath);
  const stat = fs.statSync(filePath);
  const format = path.extname(filePath).slice(1).toLowerCase();
  const hash = await hashFile(filePath);
  let duration = null;
  let sampleRate = null;
  let channels = null;
  let codec = null;
  let probed = false;
  let probeError = null;
  const probe = await ffprobe(filePath, tools.ffprobe || 'ffprobe');
  if (probe.ok) {
    probed = true;
    const audio = (probe.data.streams || []).find((s) => s.codec_type === 'audio');
    const fmt = probe.data.format || {};
    if (audio) {
      duration = Number(fmt.duration || audio.duration) || null;
      sampleRate = Number(audio.sample_rate) || null;
      channels = audio.channels !== undefined ? Number(audio.channels) : null;
      codec = audio.codec_name || null;
    }
  } else {
    probeError = probe.error;
  }
  const data = { format, size: stat.size, duration, sampleRate, channels, codec, probed };
  const issues = validateAudio(data);
  if (probeError && !probed) issues.push({ code: 'FFPROBE', message: 'FFprobe failed: ' + probeError, fixable: false });
  return {
    path: filePath,
    hash,
    file_name: path.basename(filePath),
    format,
    size: stat.size,
    duration,
    sample_rate: sampleRate,
    channels,
    codec,
    probed,
    issues,
    valid: issues.length === 0,
  };
}

function convertToMp3(inputPath, outputPath, opts = {}) {
  const ffmpegPath = opts.ffmpeg || 'ffmpeg';
  const bitrate = opts.bitrate || '128k';
  const sampleRate = opts.sampleRate || 44100;
  const channels = opts.channels || 2;
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', inputPath, '-vn', '-map_metadata', '-1',
    '-ar', String(sampleRate), '-ac', String(channels), '-b:a', bitrate];
  if (opts.trimTo) args.push('-t', String(opts.trimTo));
  args.push(outputPath);
  return new Promise((resolve, reject) => {
    let err = '';
    let child;
    try {
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      child = spawn(ffmpegPath, args, { windowsHide: true });
    } catch (e) {
      reject(new Error('FFmpeg could not start: ' + e.message));
      return;
    }
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', (e) => reject(new Error('FFmpeg not found. Set the FFmpeg path in Settings. (' + e.message + ')')));
    child.on('close', (code) => {
      if (code !== 0) reject(new Error('FFmpeg conversion failed: ' + (err.trim() || `exit code ${code}`)));
      else resolve({ outputPath });
    });
  });
}

function scanFolderForAudio(folder, recursive = true, out = []) {
  let entries;
  try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      if (recursive) scanFolderForAudio(full, true, out);
    } else if (entry.isFile() && SUPPORTED_FORMATS.includes(path.extname(entry.name).slice(1).toLowerCase())) {
      out.push(full);
    }
  }
  return out;
}

module.exports = {
  SUPPORTED_FORMATS, CONTENT_TYPES, MAX_BYTES, MAX_DURATION, MAX_SAMPLE_RATE, ALLOWED_CHANNELS,
  contentTypeFor, toolAvailable, resolveTools, hashFile, ffprobe, validateAudio, inspectAudioFile,
  convertToMp3, scanFolderForAudio,
};
