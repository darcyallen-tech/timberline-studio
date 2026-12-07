'use strict';
/**
 * The portable exe copies texgen, tree_exporter, and rock_exporter with the
 * extraResources filters in package.json. electron-builder reads the working
 * tree, so gitignore does not keep a local .venv, weight file, or export dump
 * out of the exe. This fails if those filters would ship one.
 *
 * A checkout may still contain texgen/.venv or texgen/models. That is allowed
 * on disk. It is not allowed in the set the filter selects.
 *
 * Matching follows electron-builder 25 (minimatch 10, {dot: true}): the last
 * matching pattern wins, and a leading ! is an exclusion.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const FORBIDDEN_SEGMENTS = new Set([
  '.venv',
  'venv',
  'env',
  '__pycache__',
  'work',
  'output',
  'outputs',
  'models',
  '.hf-home',
  '.cache',
  'huggingface',
  'logs',
  'backups',
  '_crown_test',
  'examples_out',
  '_v288',
  'texgen_bush_refs',
]);
const FORBIDDEN_EXT = new Set([
  '.safetensors',
  '.ckpt',
  '.pt',
  '.pth',
  '.bin',
  '.onnx',
  '.gguf',
  '.pyc',
  '.pyo',
  '.log',
  '.exe',
  '.dll',
  '.pyd',
  '.so',
  '.zip',
  '.7z',
  '.fbx',
  '.tga',
  '.dds',
  '.blend',
]);

function expandBraces(pattern) {
  const m = /\{([^{}]*)\}/.exec(pattern);
  if (!m) return [pattern];
  const out = [];
  for (const part of m[1].split(',')) {
    out.push(...expandBraces(pattern.slice(0, m.index) + part + pattern.slice(m.index + m[0].length)));
  }
  return out;
}

function globToRegExp(glob) {
  let re = '^';
  let i = 0;
  while (i < glob.length) {
    if (glob.startsWith('**/', i)) {
      re += '(?:.*/)?';
      i += 3;
      continue;
    }
    if (glob.startsWith('**', i)) {
      re += '.*';
      i += 2;
      continue;
    }
    const ch = glob[i];
    if (ch === '*') {
      re += '[^/]*';
      i += 1;
      continue;
    }
    if ('\\^$+?.()|[]{}'.includes(ch)) re += '\\' + ch;
    else re += ch;
    i += 1;
  }
  return new RegExp(re + '$');
}

function normalizePattern(pattern) {
  let next = String(pattern);
  if (next.startsWith('./')) next = next.slice(2);
  return path.posix.normalize(next.replace(/\\/g, '/'));
}

/** True when electron-builder would copy this path relative to the resource root. */
function filterSelects(rel, patterns) {
  const list = (Array.isArray(patterns) ? patterns : [patterns]).map(normalizePattern);
  let match = false;
  for (const pattern of list) {
    const neg = pattern.startsWith('!');
    if (match !== neg) continue;
    const body = neg ? pattern.slice(1) : pattern;
    if (expandBraces(body).some((alt) => globToRegExp(alt).test(rel))) match = !neg;
  }
  return match;
}

function forbiddenReason(rel) {
  const parts = rel.split('/');
  for (const part of parts.slice(0, -1)) {
    if (FORBIDDEN_SEGMENTS.has(part)) return 'directory ' + part;
  }
  const base = parts[parts.length - 1];
  if (/^test_.*\.py$/i.test(base) || /^bench_.*\.py$/i.test(base)) return 'test or bench script';
  const ext = path.posix.extname(base).toLowerCase();
  if (FORBIDDEN_EXT.has(ext)) return ext + ' file';
  return '';
}

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    for (const name of fs.readdirSync(current)) {
      const full = path.join(current, name);
      const st = fs.statSync(full);
      if (st.isDirectory()) stack.push(full);
      else {
        out.push({
          rel: path.relative(dir, full).split(path.sep).join('/'),
          size: st.size,
        });
      }
    }
  }
  return out;
}

function main() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const sets = pkg.build && pkg.build.extraResources;
  assert(Array.isArray(sets) && sets.length === 3, 'texgen, tree_exporter, and rock_exporter are the extra resources');
  const byFrom = new Map(sets.map((set) => [set.from, set]));
  for (const name of ['tree_exporter', 'rock_exporter', 'texgen']) {
    assert(byFrom.has(name), name + ' is an extra resource');
  }

  const rejected = [
    '.venv/Scripts/python.exe',
    '.venv/Lib/site-packages/torch/__init__.py',
    '.venv/Lib/site-packages/torch/lib/torch_cpu.dll',
    'venv/bin/python',
    'env/bin/python',
    'models/unet/diffusion_pytorch_model.safetensors',
    'models/model.ckpt',
    'models/model.pt',
    'models/model.pth',
    'models/model.bin',
    'models/model.onnx',
    'models/model.gguf',
    'weights/model.safetensors',
    'weights/model.ckpt',
    'weights/model.pt',
    'weights/model.pth',
    'work/preview.png',
    'output/render.png',
    'outputs/render.png',
    '.hf-home/hub/blobs/abc',
    '.cache/huggingface/x.bin',
    '__pycache__/mod.cpython-312.pyc',
    'logs/run.log',
    'backups/old.fbx',
    'test_local.py',
    'bench_local.py',
  ];
  const required = {
    tree_exporter: [
      'export_tree.py',
      'export_bush.py',
      'fan_palm.py',
      'tga_io.py',
      'tree_param_schema.json',
      'tree_species_presets.json',
      'age_tables.json',
      'presets/foliage/salmonberry.json',
    ],
    rock_exporter: ['export_rock.py', 'param_schema.json', 'rock_shapes.py', 'tga_io.py', '_bpyx.py'],
    texgen: [
      'texgen_service.py',
      'requirements.txt',
      'models.json',
      'hostmem.py',
      'shapegen.py',
      'model_download.py',
      'resident_policy.py',
      'moss/loader.py',
      'moss/download_encoder.py',
      'moss/download_lora.py',
      'silhouettes/manifest.json',
      'silhouettes/01_short_tuft.png',
      'silhouettes/filled/01_short_tuft.png',
      'klein/refs/shape_flat_spray.png',
      'klein/refs/SOURCES.txt',
    ],
  };
  const treeRejected = [
    'examples_out/tree.fbx',
    'examples_out/bark.tga',
    '_v288/export_tree.py',
    '_crown_test/a.dds',
    'texgen_bush_refs/photo.png',
    'contact_sheet_agecls.png',
    'examples_params_western_redcedar_01.json',
    'CHANGES.md',
    'TREE_CLI.md',
    'age_tables.txt',
  ];

  let selectedBytes = 0;
  let selectedFiles = 0;
  let excludedForbidden = 0;
  for (const set of sets) {
    const patterns = set.filter;
    assert(Array.isArray(patterns) && patterns.length > 0, set.from + ' has a filter');
    assert(!patterns.includes('**/*'), set.from + ' does not copy every file');
    for (const rel of rejected) {
      assert(!filterSelects(rel, patterns), set.from + ' must not ship ' + rel);
    }
    for (const rel of required[set.from]) {
      assert(filterSelects(rel, patterns), set.from + ' must ship ' + rel);
      assert(!forbiddenReason(rel), rel + ' is a runtime file');
    }
    if (set.from === 'tree_exporter') {
      for (const rel of treeRejected) {
        assert(!filterSelects(rel, patterns), 'tree_exporter must not ship ' + rel);
      }
    }
    const files = walkFiles(path.join(ROOT, set.from));
    for (const file of files) {
      const why = forbiddenReason(file.rel);
      const selected = filterSelects(file.rel, patterns);
      if (why && selected) {
        assert.fail(set.from + ' filter would ship ' + file.rel + ' (' + why + ')');
      }
      if (why && !selected) excludedForbidden += 1;
      if (selected) {
        selectedFiles += 1;
        selectedBytes += file.size;
      }
    }
  }

  console.log('selected', selectedFiles, 'files', selectedBytes, 'bytes');
  console.log('excluded forbidden files present on disk', excludedForbidden);
  console.log('PASS extra resource filters');
}

module.exports = { filterSelects, normalizePattern, forbiddenReason };

if (require.main === module) {
  try {
    main();
  } catch (err) {
    console.error(err);
    process.exitCode = 1;
  }
}
