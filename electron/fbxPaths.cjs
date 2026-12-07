'use strict';
/**
 * 0.1.69: rewrite absolute texture paths inside binary FBX files (Blender's exporter writes Video/Texture
 * "Filename" as an absolute path next to the stripped "RelativeFilename"). After an overwrite export is moved
 * out of exports/.staging/<name>_<ts>/ the absolute paths must point at the final pack folder again, which is
 * exactly what a normal (non-overwrite) export contains.
 *
 * The file is parsed into its node tree and re-serialised with recomputed record offsets; string properties
 * are the only thing changed. An unchanged tree re-serialises byte-for-byte (checked by the tests), and the
 * rewrite is refused (file left as is) when the file doesn't parse cleanly.
 */
const fsp = require('node:fs/promises');
const path = require('node:path');

const MAGIC = Buffer.from('Kaydara FBX Binary  \x00\x1a\x00', 'latin1');

function parse(buf) {
  if (buf.length < 27 || buf.compare(MAGIC, 0, MAGIC.length, 0, MAGIC.length) !== 0) throw new Error('not a binary FBX');
  const version = buf.readUInt32LE(23);
  const w = version >= 7500 ? 8 : 4;
  const rd = (o) => (w === 8 ? Number(buf.readBigUInt64LE(o)) : buf.readUInt32LE(o));
  const nullLen = 3 * w + 1;
  function readProps(o, n) {
    const props = [];
    for (let i = 0; i < n; i++) {
      const t = String.fromCharCode(buf[o]);
      const s = o;
      o += 1;
      if (t === 'S' || t === 'R') {
        const len = buf.readUInt32LE(o);
        props.push({ t, v: buf.subarray(o + 4, o + 4 + len) });
        o += 4 + len;
        continue;
      }
      if ('YCIFDL'.includes(t)) o += { Y: 2, C: 1, I: 4, F: 4, D: 8, L: 8 }[t];
      else if ('fdlib'.includes(t)) o += 12 + buf.readUInt32LE(o + 8);
      else throw new Error(`unknown property type ${t} at ${s}`);
      props.push({ t, raw: buf.subarray(s, o) });
    }
    return { props, end: o };
  }
  function readNode(o) {
    const end = rd(o), np = rd(o + w), plen = rd(o + 2 * w), nl = buf[o + 3 * w];
    if (end === 0 && np === 0 && plen === 0 && nl === 0) return { node: null, next: o + nullLen };
    const name = buf.subarray(o + 3 * w + 1, o + 3 * w + 1 + nl);
    const ps = o + 3 * w + 1 + nl;
    const { props, end: pe } = readProps(ps, np);
    if (pe !== ps + plen) throw new Error(`property length mismatch in ${name}`);
    const children = [];
    let sentinel = false;
    let c = pe;
    if (c < end) {
      while (c < end) {
        const r = readNode(c);
        c = r.next;
        if (!r.node) {
          sentinel = true;
          break;
        }
        children.push(r.node);
      }
      if (c !== end) throw new Error(`node ${name} end offset mismatch`);
    } else if (c > end) throw new Error(`node ${name} overruns its end offset`);
    return { node: { name, props, children, sentinel }, next: end };
  }
  const top = [];
  let o = 27;
  for (;;) {
    if (o + nullLen > buf.length) throw new Error('truncated FBX');
    const r = readNode(o);
    o = r.next;
    if (!r.node) break;
    top.push(r.node);
  }
  return { version, w, top, footer: buf.subarray(o) };
}

function serialize(doc) {
  const { w, version } = doc;
  const parts = [];
  let pos = 0;
  const push = (b) => {
    parts.push(b);
    pos += b.length;
  };
  const num = (v) => {
    const b = Buffer.alloc(w);
    if (w === 8) b.writeBigUInt64LE(BigInt(v));
    else b.writeUInt32LE(v);
    return b;
  };
  const propBytes = (p) => {
    if (p.raw) return p.raw;
    const h = Buffer.alloc(5);
    h.write(p.t, 0, 'latin1');
    h.writeUInt32LE(p.v.length, 1);
    return Buffer.concat([h, p.v]);
  };
  const nullRec = Buffer.alloc(3 * w + 1);
  function size(n) {
    let s = 3 * w + 1 + n.name.length;
    for (const p of n.props) s += propBytes(p).length;
    for (const c of n.children) s += size(c);
    if (n.sentinel) s += nullRec.length;
    return s;
  }
  function writeNode(n) {
    const pb = Buffer.concat(n.props.map(propBytes));
    const end = pos + size(n);
    push(Buffer.concat([num(end), num(n.props.length), num(pb.length), Buffer.from([n.name.length]), n.name, pb]));
    for (const c of n.children) writeNode(c);
    if (n.sentinel) push(nullRec);
  }
  push(MAGIC);
  const v = Buffer.alloc(4);
  v.writeUInt32LE(version);
  push(v);
  for (const n of doc.top) writeNode(n);
  push(nullRec);
  // Footer: 16-byte id + 4 zero bytes, padding to a 16-byte boundary (1..16), version, 120 zeros, 16-byte magic.
  const f = doc.footer;
  if (f.length >= 160 && f.length - 160 >= 1 && f.length - 160 <= 16) {
    push(f.subarray(0, 20));
    let pad = ((pos + 15) & ~15) - pos;
    if (pad === 0) pad = 16;
    push(Buffer.alloc(pad));
    push(f.subarray(f.length - 140));
  } else push(f);
  return Buffer.concat(parts);
}

/** Replace every case-insensitive occurrence of each [from, to] prefix in the FBX's string properties. */
function rewriteStrings(doc, pairs) {
  let changed = 0;
  const visit = (n) => {
    for (const p of n.props) {
      if (p.t !== 'S') continue;
      const s = p.v.toString('utf8');
      let u = s;
      for (const [from, to] of pairs) {
        if (!from) continue;
        const lf = from.toLowerCase();
        let i = u.toLowerCase().indexOf(lf);
        while (i >= 0) {
          u = u.slice(0, i) + to + u.slice(i + from.length);
          i = u.toLowerCase().indexOf(lf, i + to.length);
        }
      }
      if (u !== s) {
        p.v = Buffer.from(u, 'utf8');
        changed++;
      }
    }
    n.children.forEach(visit);
  };
  doc.top.forEach(visit);
  return changed;
}

/** All string properties that look like absolute paths (for reports / tests). */
function absolutePaths(buf) {
  const out = [];
  const visit = (n) => {
    for (const p of n.props) if (p.t === 'S') {
      const s = p.v.toString('utf8');
      if (/^[A-Za-z]:[\\/]|^\//.test(s)) out.push(s);
    }
    n.children.forEach(visit);
  };
  parse(buf).top.forEach(visit);
  return out;
}

/**
 * Point every *.fbx in packDir from oldRoot to newRoot (both absolute folder paths; backslash and forward-slash
 * spellings handled). Returns { files, strings, errors }.
 */
async function repointFbxFolder(packDir, oldRoot, newRoot) {
  const pairs = [
    [oldRoot, newRoot],
    [oldRoot.replace(/\\/g, '/'), newRoot.replace(/\\/g, '/')],
  ];
  const res = { files: 0, strings: 0, errors: [] };
  for (const e of await fsp.readdir(packDir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isFile() || !/\.fbx$/i.test(e.name)) continue;
    const f = path.join(packDir, e.name);
    try {
      const buf = await fsp.readFile(f);
      const doc = parse(buf);
      const n = rewriteStrings(doc, pairs);
      if (!n) continue;
      const out = serialize(doc);
      parse(out); // must re-parse cleanly
      const tmp = `${f}.${process.pid}.tmp`;
      await fsp.writeFile(tmp, out);
      await fsp.rename(tmp, f);
      res.files++;
      res.strings += n;
    } catch (err) {
      res.errors.push(`${e.name}: ${err.message}`);
    }
  }
  return res;
}

module.exports = { parse, serialize, rewriteStrings, absolutePaths, repointFbxFolder };
