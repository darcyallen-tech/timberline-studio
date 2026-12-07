'use strict';
/**
 * Exact token count with FLUX.2 [klein]'s own text-encoder tokenizer (Qwen3 byte-level BPE), read from the local
 * texgen/models/flux2-klein-4b/tokenizer/tokenizer.json. No Python, no downloads. Counts the prompt text only
 * (no chat-template/special tokens), the same as tokenizer(text).input_ids.
 */
const fs = require('node:fs');
const path = require('node:path');

// Qwen2/3 pre-tokenizer split (the (?i:...) contraction group spelled out: JS has no inline flags).
const SPLIT = /'(?:[sS]|[tT]|[rR][eE]|[vV][eE]|[mM]|[lL][lL]|[dD])|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/gu;
let BYTE = null;
function byteMap() {
  if (BYTE) return BYTE;
  const bs = [];
  for (let i = 33; i <= 126; i++) bs.push(i);
  for (let i = 161; i <= 172; i++) bs.push(i);
  for (let i = 174; i <= 255; i++) bs.push(i);
  const cs = bs.slice(); let n = 0;
  for (let b = 0; b < 256; b++) if (!bs.includes(b)) { bs.push(b); cs.push(256 + n); n++; }
  BYTE = new Array(256);
  bs.forEach((b, i) => { BYTE[b] = String.fromCodePoint(cs[i]); });
  return BYTE;
}

class KleinTokenizer {
  constructor(file) {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (j.model?.type !== 'BPE') throw new Error('not a BPE tokenizer');
    this.vocab = j.model.vocab;
    this.ranks = new Map();
    j.model.merges.forEach((m, i) => { const k = Array.isArray(m) ? `${m[0]} ${m[1]}` : m; this.ranks.set(k, i); });
    this.cache = new Map();
  }
  bpe(word) {
    const hit = this.cache.get(word); if (hit) return hit;
    let parts = Array.from(word);
    while (parts.length > 1) {
      let best = -1, rank = Infinity;
      for (let i = 0; i < parts.length - 1; i++) { const r = this.ranks.get(`${parts[i]} ${parts[i + 1]}`); if (r !== undefined && r < rank) { rank = r; best = i; } }
      if (best < 0) break;
      const a = parts[best], b = parts[best + 1]; const out = [];
      for (let i = 0; i < parts.length; i++) { if (i < parts.length - 1 && parts[i] === a && parts[i + 1] === b) { out.push(a + b); i++; } else out.push(parts[i]); }
      parts = out;
    }
    if (this.cache.size > 20000) this.cache.clear();
    this.cache.set(word, parts);
    return parts;
  }
  count(text) {
    const bm = byteMap(); let n = 0;
    for (const piece of String(text).normalize('NFC').match(SPLIT) ?? []) {
      const mapped = Array.from(Buffer.from(piece, 'utf8'), (b) => bm[b]).join('');
      n += this.bpe(mapped).length;
    }
    return n;
  }
}

let tok = null, tokErr = '';
function kleinTokenizer(texgenDir) {
  if (tok || tokErr) return tok;
  const f = path.join(texgenDir, 'models', 'flux2-klein-4b', 'tokenizer', 'tokenizer.json');
  try { tok = new KleinTokenizer(f); } catch (e) { tokErr = String(e.message || e); }
  return tok;
}
function countKleinTokens(texgenDir, text) {
  const t = kleinTokenizer(texgenDir);
  if (!t) return { ok: false, error: tokErr || 'Klein tokenizer not found' };
  return { ok: true, tokens: t.count(text), exact: true };
}
module.exports = { countKleinTokens, KleinTokenizer };
