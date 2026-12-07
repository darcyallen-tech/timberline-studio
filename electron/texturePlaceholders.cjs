'use strict';
/**
 * 0.1.68 "Export anyway (use placeholder)": when the user exports with missing textures, every missing role is replaced
 * BEFORE the shade bake / atlas reads it, so the export always finishes:
 *   bark_texture, branch_texture   -> a generated neutral bark PNG (keeps the branch atlas layout; the shade bake tints it)
 *   *_nrm, *_mga                   -> null (export_tree.py derives normal / MGA from the albedo)
 *   leaf_texture                   -> null and leaf_pivot removed (export_tree.py's procedural spray / needles; a pivot
 *                                     picked for the missing image would not match the procedural card)
 *   bark_moss folder not found     -> texture_dir '' (export_tree.py placeholder moss); missing files inside a found
 *                                     moss folder are already replaced by the exporter's own placeholder moss
 * Returns { params (copy), placeholders: [{ key, role, path, reason, substitute }] }.
 */
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { encodePng } = require('./shadeBake.cjs');

const BARK_RGB = [92, 79, 66]; // neutral grey-brown (~0.36, 0.31, 0.26)
const PLACEHOLDER_BARK = 'placeholder_bark_v1.png';

/** Deterministic 256x256 neutral bark: mild vertical streaks + fine noise, opaque. */
function barkImage(size = 256) {
  const rgba = Buffer.alloc(size * size * 4);
  let seed = 0x1234567;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const col = Array.from({ length: size }, () => (rnd() - 0.5) * 18);
  for (let x = 1; x < size; x++) col[x] = col[x] * 0.5 + col[x - 1] * 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = col[x] + (rnd() - 0.5) * 8;
      const i = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) rgba[i + c] = Math.max(0, Math.min(255, Math.round(BARK_RGB[c] + d)));
      rgba[i + 3] = 255;
    }
  }
  return { w: size, h: size, rgba };
}

async function ensureBarkPlaceholder(dir) {
  const p = path.join(dir, PLACEHOLDER_BARK);
  if (fs.existsSync(p)) return p;
  await fsp.mkdir(dir, { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, encodePng(barkImage()));
  await fsp.rename(tmp, p);
  return p;
}

async function substitutePlaceholders(params, missing, dir) {
  const p = JSON.parse(JSON.stringify(params || {}));
  const placeholders = [];
  for (const m of missing || []) {
    let substitute = null;
    if (m.key === 'bark_texture' || m.key === 'branch_texture') {
      substitute = await ensureBarkPlaceholder(dir);
      p[m.key] = substitute;
    } else if (/_nrm$|_mga$/.test(m.key)) {
      p[m.key] = null;
      substitute = 'derived from the albedo by the exporter';
    } else if (m.key === 'leaf_texture') {
      p.leaf_texture = null;
      if (p.leaf_pivot != null) delete p.leaf_pivot;
      substitute = 'procedural leaves (leaf_pivot dropped)';
    } else if (m.key === 'bark_moss.texture_dir') {
      if (p.bark_moss && typeof p.bark_moss === 'object') p.bark_moss.texture_dir = '';
      substitute = 'exporter placeholder moss';
    } else if (/^bark_moss\./.test(m.key)) {
      substitute = 'exporter placeholder moss';
    } else {
      substitute = 'exporter default';
    }
    placeholders.push({ ...m, substitute });
  }
  return { params: p, placeholders };
}

module.exports = { substitutePlaceholders, ensureBarkPlaceholder, barkImage, PLACEHOLDER_BARK, BARK_RGB };
