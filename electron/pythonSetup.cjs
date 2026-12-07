'use strict';
/**
 * First-run texture Python environment.
 * Does not bundle torch. Detects Python 3.12, creates a venv under user data,
 * and installs texgen/requirements.txt from the CUDA 12.8 wheel index.
 * A Python path already saved in config is not replaced.
 */
const path = require('node:path');

const TORCH_INDEX = 'https://download.pytorch.org/whl/cu128';
const PROBE = 'import sys; print(sys.executable); print(sys.version)';

function venvPaths(userData, platform = process.platform) {
  const root = path.join(userData, 'texgen-venv');
  const python = platform === 'win32'
    ? path.join(root, 'Scripts', 'python.exe')
    : path.join(root, 'bin', 'python');
  return { root, python };
}

function explainPythonMiss() {
  return 'Python 3.12 was not found. Install Python 3.12, then choose Set up Python environment. Or choose Use existing Python and point at a python.exe that already has the texture packages.';
}

function versionOk(text) {
  return /(?:^|\s)3\.12(?:\.|\s|$)/.test(String(text || ''));
}

function explainInstallError(text) {
  const raw = String(text || '').trim();
  if (/No matching distribution/i.test(raw) && /torch/i.test(raw)) {
    return 'The CUDA torch package could not be installed for Python 3.12. The pin is in texgen/requirements.txt and the wheel index is CUDA 12.8. Use existing Python if you already have a working environment.';
  }
  if (/certificate|SSL|ENOTFOUND|ECONN|timed out|getaddrinfo/i.test(raw)) {
    return 'The package download did not finish. Check the network connection, then try Set up Python environment again.';
  }
  const line = raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(-1)[0];
  return line
    ? `The Python packages did not install. ${line}`
    : 'The Python packages did not install. Try Set up Python environment again, or choose Use existing Python.';
}

async function detectPython312({ run }) {
  const probes = [
    ['py', ['-3.12', '-c', PROBE]],
    ['python3.12', ['-c', PROBE]],
    ['python', ['-c', PROBE]],
  ];
  for (const [cmd, args] of probes) {
    let result;
    try {
      result = await run(cmd, args);
    } catch {
      continue;
    }
    if (!result || result.code !== 0) continue;
    const stdout = String(result.stdout || '');
    if (!versionOk(stdout)) continue;
    const lines = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const executable = lines.find((line) => !/^\d+\.\d+/.test(line)) || cmd;
    const version = (stdout.match(/3\.12\.\d+/) || ['3.12'])[0];
    return { ok: true, executable, version };
  }
  return { ok: false, error: explainPythonMiss() };
}

function pipInstallArgs(venvPython, requirements) {
  return [venvPython, '-m', 'pip', 'install', '-r', requirements, '--extra-index-url', TORCH_INDEX];
}

/**
 * Create the venv and install requirements.
 * `run(cmd, args)` resolves { code, stdout, stderr }.
 * When `configPython` is set, the returned pythonPath is that saved value.
 */
async function setupPython({ userData, requirements, run, onProgress, configPython = '', platform = process.platform } = {}) {
  const progress = (phase, message, pct) => {
    if (onProgress) onProgress({ phase, message, pct });
  };
  if (!userData) return { ok: false, error: 'The app data folder is not available, so the Python environment cannot be created.' };
  if (!requirements) return { ok: false, error: 'texgen/requirements.txt was not found next to the texture scripts.' };
  progress('detect', 'Looking for Python 3.12.', 5);
  const found = await detectPython312({ run });
  if (!found.ok) return found;
  const { root, python } = venvPaths(userData, platform);
  progress('venv', 'Creating a Python environment in the app data folder.', 25);
  const made = await run(found.executable, ['-m', 'venv', root]);
  if (!made || made.code !== 0) {
    return { ok: false, error: `The Python environment could not be created. ${explainInstallError(made && (made.stderr || made.stdout))}` };
  }
  progress('pip', 'Installing pinned packages, including the CUDA torch build. This can take a while.', 55);
  const pip = await run(...pipArgSplit(python, requirements));
  if (!pip || pip.code !== 0) {
    return { ok: false, error: explainInstallError(pip && (pip.stderr || pip.stdout)), python, venv: root };
  }
  progress('done', 'The Python environment is ready.', 100);
  const kept = String(configPython || '').trim();
  return {
    ok: true,
    python,
    venv: root,
    wroteConfig: !kept,
    pythonPath: kept || python,
    message: kept
      ? `The new environment is at ${python}. The Python path already set in Settings was left as it is.`
      : `Python environment ready. Settings now use ${python}.`,
  };
}

function pipArgSplit(python, requirements) {
  return [python, pipInstallArgs(python, requirements).slice(1)];
}

module.exports = {
  TORCH_INDEX,
  venvPaths,
  explainPythonMiss,
  explainInstallError,
  detectPython312,
  pipInstallArgs,
  setupPython,
};
