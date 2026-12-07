'use strict';
/**
 * Download model weights listed in a manifest.
 * Single-file entries are resumable and cancellable. A pinned sha256 is checked
 * before the partial file is renamed into place. Snapshot repos are listed so
 * Settings can show them; the texture service still fetches those.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');

const { explainDownload } = require('../shared/downloadStatus.cjs');

const FILE_ENTRY = 'file';
const SNAPSHOT_ENTRY = 'snapshot';
const hashCache = new Map();
let hashReads = 0;
let cacheFile = '';

function cacheKey(filePath, stat) {
  return `${path.resolve(filePath)}|${stat.size}|${Number(stat.mtimeMs)}`;
}

function rememberHash(key, sha) {
  if (!key || !sha) return;
  hashCache.set(key, sha);
  saveHashCache();
}

function loadHashCache(file) {
  cacheFile = file ? String(file) : '';
  hashCache.clear();
  if (!cacheFile) return hashCache;
  try {
    const data = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    const entries = data && data.entries && typeof data.entries === 'object' ? data.entries : {};
    for (const [key, sha] of Object.entries(entries)) {
      if (typeof sha === 'string' && /^[a-f0-9]{64}$/.test(sha)) hashCache.set(key, sha);
    }
  } catch { /* first run, or a damaged file: status stays unchecked until a real hash */ }
  return hashCache;
}

function saveHashCache() {
  if (!cacheFile) return;
  const entries = {};
  for (const [key, sha] of hashCache) entries[key] = sha;
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    const tmp = `${cacheFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, entries }));
    fs.renameSync(tmp, cacheFile);
  } catch { /* a missed write only means the next cold start hashes again */ }
}

function hashReadCount() {
  return hashReads;
}

function sha256File(filePath) {
  hashReads += 1;
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

function loadManifest(raw) {
  const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!data || !Array.isArray(data.models)) throw new Error('manifest needs a models array');
  const models = data.models.map((entry, index) => normalizeEntry(entry, index));
  return { version: data.version || 1, models };
}

function normalizeEntry(entry, index) {
  if (!entry || typeof entry !== 'object') throw new Error(`manifest entry ${index} is not an object`);
  const id = String(entry.id || '').trim();
  if (!/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(id)) throw new Error(`manifest entry ${index} has a bad id`);
  const kind = entry.kind === SNAPSHOT_ENTRY ? SNAPSHOT_ENTRY : FILE_ENTRY;
  const dest = String(entry.dest || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!dest || dest.split('/').some((part) => part === '..' || part === '.')) {
    throw new Error(`${id}: dest must be a relative path inside the models folder`);
  }
  const sha = String(entry.sha256 || '').trim().toLowerCase();
  if (sha && !/^[a-f0-9]{64}$/.test(sha)) throw new Error(`${id}: sha256 must be 64 hex characters or empty`);
  const bytes = Number(entry.bytes || 0);
  return {
    id,
    name: String(entry.name || id),
    kind,
    url: String(entry.url || '').trim(),
    repo: String(entry.repo || '').trim(),
    dest,
    bytes: Number.isFinite(bytes) && bytes > 0 ? Math.floor(bytes) : 0,
    sha256: sha,
    licence: String(entry.licence || ''),
    source: String(entry.source || ''),
    notes: String(entry.notes || ''),
    redistribute: entry.redistribute === true,
  };
}

function destPath(modelsDir, entry) {
  const root = path.resolve(modelsDir);
  const full = path.resolve(root, entry.dest);
  const rel = path.relative(root, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`${entry.id}: dest escapes the models folder`);
  return full;
}

async function fileState(modelsDir, entry) {
  if (!modelsDir) {
    return { id: entry.id, state: 'needs-folder', bytes: 0, total: entry.bytes, verified: false };
  }
  const full = destPath(modelsDir, entry);
  const partial = `${full}.partial`;
  let size = 0;
  let partialSize = 0;
  try {
    size = (await fsp.stat(full)).size;
  } catch { /* not installed */ }
  try {
    partialSize = (await fsp.stat(partial)).size;
  } catch { /* no partial */ }
  if (size > 0 && entry.kind === FILE_ENTRY) {
    if (entry.sha256) {
      let cached = null;
      try { cached = hashCache.get(cacheKey(full, await fsp.stat(full))) || null; } catch { cached = null; }
      if (cached && cached === entry.sha256) return { id: entry.id, state: 'installed', bytes: size, total: entry.bytes || size, verified: true, path: full };
      if (cached) return { id: entry.id, state: 'checksum-mismatch', bytes: size, total: entry.bytes || size, verified: false, path: full, error: 'SHA-256 does not match the manifest' };
      return { id: entry.id, state: 'unchecked', bytes: size, total: entry.bytes || size, verified: false, path: full };
    }
    if (entry.bytes && size !== entry.bytes) {
      return { id: entry.id, state: 'size-mismatch', bytes: size, total: entry.bytes, verified: false, path: full, error: `Expected ${entry.bytes} bytes, found ${size}` };
    }
    return { id: entry.id, state: 'unverified', bytes: size, total: entry.bytes || size, verified: false, path: full, error: 'Downloaded, but the manifest has no SHA-256 yet' };
  }
  if (entry.kind === SNAPSHOT_ENTRY) {
    return { id: entry.id, state: size > 0 || partialSize > 0 ? 'present' : 'not-installed', bytes: size, total: entry.bytes, verified: false, path: full, handler: 'texgen-snapshot' };
  }
  if (partialSize > 0) return { id: entry.id, state: 'partial', bytes: partialSize, total: entry.bytes, verified: false, path: full };
  return { id: entry.id, state: 'not-installed', bytes: 0, total: entry.bytes, verified: false, path: full };
}

async function status(manifest, modelsDir) {
  const models = [];
  for (const entry of manifest.models) models.push({ ...entry, ...(await fileState(modelsDir, entry)) });
  return { ok: true, modelsDir: modelsDir || '', models };
}

function requestOnce(url, { headers, signal }) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https:') ? https : http;
    const req = lib.get(url, { headers }, (res) => resolve(res));
    req.on('error', reject);
    const abort = () => {
      req.destroy(Object.assign(new Error('cancelled'), { code: 'ABORT' }));
    };
    if (signal) {
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    }
  });
}

async function follow(url, options, redirects = 0) {
  if (redirects > 5) throw new Error('too many redirects');
  const res = await requestOnce(url, options);
  const code = res.statusCode || 0;
  if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
    res.resume();
    const next = new URL(res.headers.location, url).toString();
    return follow(next, options, redirects + 1);
  }
  return res;
}

/**
 * Download one file entry. `request` is injectable for tests.
 * Progress: { id, state, bytes, total, pct }.
 */
async function downloadFile(entry, modelsDir, { onProgress, signal, request = follow, retried = false } = {}) {
  if (entry.kind !== FILE_ENTRY) {
    return { ok: false, error: `${entry.id} is a multi-file snapshot. Use Texture Models to download it.` };
  }
  if (!entry.url) return { ok: false, error: `${entry.id} has no download URL` };
  if (!modelsDir) return { ok: false, error: 'Choose a models folder in Settings first' };
  const full = destPath(modelsDir, entry);
  const partial = `${full}.partial`;
  await fsp.mkdir(path.dirname(full), { recursive: true });
  let existing = 0;
  try {
    existing = (await fsp.stat(partial)).size;
  } catch { existing = 0; }
  if (existing === 0) {
    try {
      const done = await fsp.stat(full);
      const key = cacheKey(full, done);
      let got = hashCache.get(key) || '';
      if (!got && entry.sha256) {
        got = await sha256File(full);
        rememberHash(key, got);
      }
      if (entry.sha256 && got === entry.sha256) {
        return { ok: true, state: 'installed', bytes: done.size, path: full, verified: true, sha256: got };
      }
    } catch { /* download */ }
  }
  const headers = { 'user-agent': 'TimberlineStudio/model-download' };
  if (existing > 0) headers.Range = `bytes=${existing}-`;
  const report = (state, bytes, total, error) => {
    if (!onProgress) return;
    const denom = total || entry.bytes || 0;
    onProgress({
      id: entry.id,
      state,
      bytes,
      total: denom,
      pct: denom ? Math.round((1000 * Math.min(bytes, denom)) / denom) / 10 : 0,
      error: error || null,
    });
  };
  report('downloading', existing, entry.bytes, null);
  let res;
  try {
    res = await request(entry.url, { headers, signal });
  } catch (err) {
    if (signal?.aborted || err.code === 'ABORT') {
      report('cancelled', existing, entry.bytes, 'cancelled');
      return { ok: false, cancelled: true, bytes: existing, error: 'cancelled' };
    }
    report('error', existing, entry.bytes, err.message);
    return { ok: false, error: err.message, bytes: existing };
  }
  const code = res.statusCode || 0;
  if (code === 416 && !retried) {
    res.resume();
    await fsp.rm(partial, { force: true });
    return downloadFile(entry, modelsDir, { onProgress, signal, request, retried: true });
  }
  if (!(code === 200 || code === 206)) {
    res.resume();
    const error = `download failed (${code})`;
    report('error', existing, entry.bytes, error);
    return { ok: false, error, bytes: existing };
  }
  const append = code === 206 && existing > 0;
  if (!append && existing > 0) {
    await fsp.rm(partial, { force: true });
    existing = 0;
  }
  const totalHeader = append ? res.headers['content-range'] : res.headers['content-length'];
  let total = entry.bytes;
  if (append && typeof totalHeader === 'string') {
    const match = /\/(\d+)\s*$/.exec(totalHeader);
    if (match) total = Number(match[1]);
  } else if (!append && totalHeader) {
    const n = Number(totalHeader);
    if (Number.isFinite(n) && n > 0) total = existing + n;
  }
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(partial, { flags: append ? 'a' : 'w' });
    let received = existing;
    const fail = (err) => {
      res.destroy();
      out.destroy();
      reject(err);
    };
    res.on('data', (chunk) => {
      received += chunk.length;
      report('downloading', received, total, null);
    });
    res.on('error', fail);
    res.on('aborted', () => fail(Object.assign(new Error('cancelled'), { code: 'ABORT' })));
    if (signal) {
      const abort = () => fail(Object.assign(new Error('cancelled'), { code: 'ABORT' }));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    }
    out.on('error', fail);
    out.on('finish', resolve);
    res.pipe(out);
  }).catch(async (err) => {
    let bytes = existing;
    try { bytes = (await fsp.stat(partial)).size; } catch { /* keep */ }
    if (signal?.aborted || err.code === 'ABORT') {
      report('cancelled', bytes, total, 'cancelled');
      return { ok: false, cancelled: true, bytes, error: 'cancelled' };
    }
    report('error', bytes, total, err.message);
    return { ok: false, error: err.message, bytes };
  }).then(async (early) => {
    if (early) return early;
    const got = await sha256File(partial);
    const size = (await fsp.stat(partial)).size;
    if (entry.sha256 && got !== entry.sha256) {
      const error = 'SHA-256 does not match the manifest';
      report('checksum-mismatch', size, total || size, error);
      return { ok: false, error, bytes: size, sha256: got };
    }
    if (!entry.sha256) {
      await fsp.rename(partial, full);
      report('unverified', size, total || size, 'manifest has no SHA-256');
      return { ok: true, state: 'unverified', verified: false, bytes: size, path: full, sha256: got };
    }
    await fsp.rename(partial, full);
    try { rememberHash(cacheKey(full, await fsp.stat(full)), got); } catch { /* the bytes are already in place */ }
    report('installed', size, total || size, null);
    return { ok: true, state: 'installed', verified: true, bytes: size, path: full, sha256: got };
  });
}

module.exports = {
  FILE_ENTRY,
  SNAPSHOT_ENTRY,
  sha256File,
  hashReadCount,
  loadHashCache,
  saveHashCache,
  explainDownload,
  loadManifest,
  normalizeEntry,
  destPath,
  fileState,
  status,
  downloadFile,
};
