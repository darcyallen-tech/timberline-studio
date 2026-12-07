'use strict';
/* Python 3.12 setup plan. No real pip. node scripts/test-python-setup.cjs */
const assert = require('node:assert/strict');
const path = require('node:path');
const py = require('../electron/pythonSetup.cjs');
let n = 0;
const ok = (v, m) => { assert.equal(Boolean(v), true, m); n++; };

const calls = [];
async function run(cmd, args) {
  calls.push([cmd, args]);
  if (cmd === 'py') return { code: 1, stdout: '', stderr: 'not found' };
  if (cmd === 'python3.12') return { code: 0, stdout: 'C:\\Python312\\python.exe\n3.12.8\n', stderr: '' };
  if (String(args).includes('venv')) return { code: 0, stdout: '', stderr: '' };
  if (String(args).includes('pip')) return { code: 0, stdout: 'ok', stderr: '' };
  return { code: 1, stdout: '', stderr: 'unexpected' };
}

(async () => {
  const miss = await py.detectPython312({ run: async () => ({ code: 1, stdout: '3.11.0', stderr: '' }) });
  ok(!miss.ok && /Python 3\.12 was not found/.test(miss.error), 'a missing 3.12 is one sentence');
  const found = await py.detectPython312({ run });
  ok(found.ok && found.executable.includes('python.exe') && found.version === '3.12.8', 'python3.12 is accepted');
  const progress = [];
  const result = await py.setupPython({
    userData: path.join('C:\\Users\\Public', 'Rock Studio'),
    requirements: path.join('texgen', 'requirements.txt'),
    run,
    configPython: 'D:\\existing\\python.exe',
    platform: 'win32',
    onProgress: (p) => progress.push(p.phase),
  });
  ok(result.ok && result.wroteConfig === false && result.pythonPath === 'D:\\existing\\python.exe', 'a saved Python path is not replaced');
  ok(result.python.endsWith(`${path.sep}texgen-venv${path.sep}Scripts${path.sep}python.exe`), 'the venv is under app data');
  ok(calls.some((c) => Array.isArray(c[1]) && c[1].includes('--extra-index-url') && c[1].includes(py.TORCH_INDEX) && c[1].some((arg) => String(arg).includes('requirements.txt'))), 'pip uses the pinned file and the CUDA index');
  ok(progress.includes('detect') && progress.includes('venv') && progress.includes('pip') && progress.includes('done'), 'setup reports progress');
  const fresh = await py.setupPython({
    userData: path.join('C:\\Users\\Public', 'Rock Studio'),
    requirements: 'requirements.txt',
    run,
    configPython: '',
    platform: 'win32',
  });
  ok(fresh.ok && fresh.wroteConfig === true && fresh.pythonPath === fresh.python, 'an empty Python path is filled with the new venv');
  const failed = await py.setupPython({
    userData: path.join('C:\\Users\\Public', 'Rock Studio'),
    requirements: 'requirements.txt',
    platform: 'win32',
    configPython: '',
    run: async (cmd, args) => {
      if (String(args).includes('pip')) return { code: 1, stdout: '', stderr: 'No matching distribution found for torch' };
      return run(cmd, args);
    },
  });
  ok(!failed.ok && /CUDA torch/.test(failed.error), 'a torch install failure is a sentence');
  console.log('PASS', n, 'python setup checks');
})().catch((err) => { console.error(err); process.exit(1); });
