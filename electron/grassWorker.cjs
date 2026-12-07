'use strict';
/** worker_threads entry: runs grassBuild.build off the Electron main thread. */
const { parentPort } = require('node:worker_threads');
const G = require('./grassBuild.cjs');
parentPort.on('message', ({ id, params }) => {
  try {
    const b = G.build(params);
    parentPort.postMessage({ id, ok: true, albedo: b.maps.albedo_opacity, translucency: b.maps.translucency, size: b.size, checks: b.checks });
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: String((err && err.message) || err) });
  }
});
