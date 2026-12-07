'use strict';
/** worker_threads entry: runs scanPack off the Electron main thread (it only reads files). */
const { parentPort, workerData } = require('node:worker_threads');
const { scanPack } = require('./scanPack.cjs');
try {
  parentPort.postMessage(scanPack(workerData.folder, { history: workerData.history || {}, packs: workerData.packs }));
} catch (err) {
  parentPort.postMessage({ ok: false, error: String((err && err.message) || err) });
}
