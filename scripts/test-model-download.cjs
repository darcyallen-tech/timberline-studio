'use strict';
/* Manifest parse, checksum, resume, and cancel. No network beyond 127.0.0.1.
   node scripts/test-model-download.cjs */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const modelDownload = require('../electron/modelDownload.cjs');

let n = 0;
const ok = (v, m) => { assert.equal(Boolean(v), true, m); n++; };
const body = Buffer.from('timberline-weight-fixture-v1');
const good = crypto.createHash('sha256').update(body).digest('hex');

const manifest = modelDownload.loadManifest(fs.readFileSync(path.join(__dirname, '..', 'shared', 'model-manifest.json'), 'utf8'));
ok(manifest.models.length >= 6, 'the public manifest lists the texture weights');
ok(manifest.models.every((item) => item.redistribute === false), 'no weight is marked redistributable');
ok(manifest.models.every((item) => item.url.startsWith('https://')), 'every entry names a source URL');
const encoder = manifest.models.find((item) => item.id === 'moss-text-encoder');
ok(encoder && encoder.kind === 'file' && encoder.bytes === 7343591088 && encoder.sha256 === '4cc6a1543ad2061806da46f35f90cadb4801dcba246c44782cf42ec0feb6407c', 'the Qwen encoder digest is the Hugging Face LFS oid');
ok(manifest.models.filter((item) => item.kind === 'file').every((item) => /^[a-f0-9]{64}$/.test(item.sha256)), 'every single-file weight has a pinned SHA-256');
assert.throws(() => modelDownload.loadManifest({ models: [{ id: 'bad', dest: '../outside', url: 'https://example.com/a' }] }), /escapes|dest/);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-dl-'));
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/slow')) {
    req.on('close', () => { try { res.end(); } catch { /* already closed */ } });
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    res.write(body.subarray(0, 4));
    return;
  }
  const start = req.headers.range ? Number(String(req.headers.range).slice('bytes='.length).split('-')[0]) : 0;
  const slice = body.subarray(Number.isFinite(start) ? start : 0);
  if (req.headers.range) {
    res.writeHead(206, {
      'content-range': `bytes ${start}-${body.length - 1}/${body.length}`,
      'content-length': String(slice.length),
    });
  } else {
    res.writeHead(200, { 'content-length': String(body.length) });
  }
  res.end(slice);
});

function entry(id, url, sha) {
  return { id, name: id, kind: 'file', url, dest: `${id}.bin`, bytes: body.length, sha256: sha, licence: 'test', source: url, notes: '', redistribute: false, repo: '' };
}

(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;

  const goodResult = await modelDownload.downloadFile(entry('good', `${base}/good`, good), dir);
  ok(goodResult.ok && goodResult.verified && goodResult.sha256 === good, 'a matching checksum is installed');
  ok(fs.existsSync(path.join(dir, 'good.bin')) && !fs.existsSync(path.join(dir, 'good.bin.partial')), 'the partial file is renamed into place');

  const again = await modelDownload.downloadFile(entry('good', `${base}/good`, good), dir);
  ok(again.ok && again.state === 'installed', 'a verified file is not downloaded again');

  const bad = await modelDownload.downloadFile(entry('bad', `${base}/bad`, 'a'.repeat(64)), dir);
  ok(!bad.ok && /SHA-256/.test(bad.error), 'a checksum mismatch is refused');
  ok(!fs.existsSync(path.join(dir, 'bad.bin')), 'a mismatched download is not renamed into place');

  const partial = path.join(dir, 'resume.bin.partial');
  await fsp.writeFile(partial, body.subarray(0, 8));
  const resumed = await modelDownload.downloadFile(entry('resume', `${base}/resume`, good), dir);
  ok(resumed.ok && resumed.verified && fs.readFileSync(path.join(dir, 'resume.bin')).equals(body), 'a partial file resumes and then matches');

  const controller = new AbortController();
  const cancelled = modelDownload.downloadFile(entry('cancel', `${base}/slow`, good), dir, { signal: controller.signal });
  await new Promise((resolve) => setTimeout(resolve, 50));
  controller.abort();
  const cancelResult = await cancelled;
  ok(cancelResult.cancelled === true, 'an abort cancels the download');

  const unpinned = await modelDownload.downloadFile(entry('open', `${base}/open`, ''), dir);
  ok(unpinned.ok && unpinned.verified === false && unpinned.state === 'unverified', 'a file without a pinned checksum is kept and marked unverified');

  const report = await modelDownload.status({ models: [entry('good', `${base}/good`, good), { ...entry('snap', `${base}/snap`, ''), kind: 'snapshot' }] }, dir);
  ok(report.models.find((item) => item.id === 'good').state === 'installed', 'status reports a verified file');
  ok(report.models.find((item) => item.id === 'snap').handler === 'texgen-snapshot', 'snapshot repos stay with the texture service');

  const planted = path.join(dir, 'planted.bin');
  await fsp.writeFile(planted, body);
  const coldReads = modelDownload.hashReadCount();
  const cold = await modelDownload.status({ models: [entry('planted', `${base}/planted`, good)] }, dir);
  ok(modelDownload.hashReadCount() === coldReads, 'opening status does not hash the file');
  ok(cold.models[0].state === 'unchecked', 'an unseen file is not marked installed');
  const warmed = await modelDownload.downloadFile(entry('planted', `${base}/planted`, good), dir);
  ok(warmed.ok && warmed.verified, 'a download verifies and caches the checksum');
  const cachedReads = modelDownload.hashReadCount();
  const warmStatus = await modelDownload.status({ models: [entry('planted', `${base}/planted`, good)] }, dir);
  ok(warmStatus.models[0].state === 'installed' && warmStatus.models[0].verified === true, 'a cached checksum counts as installed');
  ok(modelDownload.hashReadCount() === cachedReads, 'the next visit uses the size and mtime cache');
  const future = new Date(Date.now() + 10000);
  await fsp.utimes(planted, future, future);
  const moved = await modelDownload.status({ models: [entry('planted', `${base}/planted`, good)] }, dir);
  ok(moved.models[0].state === 'unchecked' && modelDownload.hashReadCount() === cachedReads, 'a new mtime misses the cache and still does not hash');

  const cacheFile = path.join(dir, 'model-checksum-cache.json');
  modelDownload.loadHashCache(cacheFile);
  const persisted = await modelDownload.downloadFile(entry('planted', `${base}/planted`, good), dir);
  ok(persisted.ok && persisted.verified, 'a download with a cache file stores the checksum');
  const plantedStat = await fsp.stat(planted);
  const plantedKey = `${path.resolve(planted)}|${plantedStat.size}|${Number(plantedStat.mtimeMs)}`;
  const saved = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
  ok(saved.entries && saved.entries[plantedKey] === good, 'the checksum cache is stored by path, size, and mtime');
  modelDownload.loadHashCache('');
  const coldAgain = await modelDownload.status({ models: [entry('planted', `${base}/planted`, good)] }, dir);
  ok(coldAgain.models[0].state === 'unchecked', 'an empty memory cache does not trust the file');
  const readsBeforeReload = modelDownload.hashReadCount();
  modelDownload.loadHashCache(cacheFile);
  const restored = await modelDownload.status({ models: [entry('planted', `${base}/planted`, good)] }, dir);
  ok(restored.models[0].state === 'installed' && restored.models[0].verified === true, 'a reloaded cache marks the same file installed');
  ok(modelDownload.hashReadCount() === readsBeforeReload, 'the reloaded cache does not hash the file again');

  const ticks = [];
  await modelDownload.downloadFile(entry('prog', `${base}/prog`, good), dir, { onProgress: (p) => ticks.push(p) });
  ok(ticks.some((p) => p.state === 'downloading' && typeof p.bytes === 'number' && typeof p.pct === 'number'), 'progress includes bytes and percent');

  ok(modelDownload.explainDownload({ state: 'needs-folder', error: 'Choose a models folder in Settings first' }) === 'Choose a weights folder under Paths, then try the download again.', 'a missing folder is a sentence');
  ok(/published checksum/.test(modelDownload.explainDownload({ state: 'checksum-mismatch', error: 'SHA-256 does not match the manifest' })), 'a checksum failure is a sentence');
  ok(/could not reach the server/.test(modelDownload.explainDownload({ state: 'error', error: 'getaddrinfo ENOTFOUND example.com' })), 'a network failure is a sentence');

  server.close();
  console.log('PASS', n, 'model download checks');
})().catch((err) => {
  console.error(err);
  try { server.close(); } catch { /* already closed */ }
  process.exit(1);
});
