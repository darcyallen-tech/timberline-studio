import * as THREE from 'three';

/**
 * 0.1.27: instant Three.js proxy for Foliage > Bush / plant ("you don't see the rock" lesson, like the Rocks and Trees tabs).
 * Built in a few ms from the current params (rig, height, spread, density, droop, seed and the preset's own rig keys),
 * shown as soon as a species or slider changes and until a Blender Preview / Export of the SAME params exists.
 * Rough card layout only: not the exported mesh, never written anywhere.
 */
export type BushProxyInput = {
  kind: 'bush';
  rig: string;
  preset: string;
  height_m: number;
  spread_m: number;
  density: number;
  leaf_droop: number;
  seed: number;
  /** Exporter keys passed through when present (crown, stems, branch_angle_deg, splay_deg, base_r, card_w, leaf_rgb, bark_rgb, accent_rgb...). */
  extra: Record<string, unknown>;
};

function rng(seed: number) {
  let a = (seed >>> 0) + 0x9e3779b9;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const rgb = (v: unknown, d: [number, number, number]) => {
  const a = Array.isArray(v) && v.length >= 3 ? (v as number[]) : d;
  return new THREE.Color(a[0], a[1], a[2]);
};

/** Crown radius fraction at height fraction t (0 = base, 1 = top). */
function crownR(shape: string, t: number) {
  switch (shape) {
    case 'vase': return 0.35 + 0.65 * Math.sin(Math.min(1, t * 1.05) * Math.PI * 0.62);
    case 'spreading': return Math.sqrt(Math.max(0, 1 - Math.pow(2 * t - 1.1, 2))) * 1.0 + 0.1;
    case 'columnar': return 0.55 + 0.25 * Math.sin(t * Math.PI);
    case 'round': return Math.sqrt(Math.max(0, 1 - Math.pow(2 * t - 1, 2))) + 0.08;
    default: return Math.sqrt(Math.max(0, 1 - Math.pow(2 * t - 0.95, 2))) * 0.95 + 0.08;   // ovoid
  }
}

export function buildBushProxy(p: BushProxyInput): THREE.Group {
  const g = new THREE.Group();
  g.name = 'bush-proxy';
  const x = p.extra;
  const rand = rng(p.seed || 1);
  const H = Math.max(0.05, p.height_m);
  const S = Math.max(0.05, p.spread_m);
  const dens = Math.max(0.2, Math.min(2, p.density || 1));
  const leafC = rgb(x.leaf_rgb, [0.24, 0.38, 0.18]);
  const leaf = new THREE.MeshStandardMaterial({ color: leafC, roughness: 0.9, side: THREE.DoubleSide, flatShading: true });
  const leaf2 = new THREE.MeshStandardMaterial({ color: leafC.clone().multiplyScalar(0.78), roughness: 0.9, side: THREE.DoubleSide, flatShading: true });
  const bark = new THREE.MeshStandardMaterial({ color: rgb(x.bark_rgb, [0.4, 0.31, 0.22]), roughness: 0.95 });
  const accentFrac = num(x.accent_frac, 0);
  const accent = x.accent_rgb ? new THREE.MeshStandardMaterial({ color: rgb(x.accent_rgb, [0.9, 0.9, 0.9]), roughness: 0.8, side: THREE.DoubleSide }) : null;
  const card = (w: number, h: number) => new THREE.PlaneGeometry(w, h);
  /** Add a card centred at pos, facing a random yaw with tilt. */
  const addCard = (w: number, h: number, pos: THREE.Vector3, yaw: number, tilt: number, mat: THREE.Material) => {
    const m = new THREE.Mesh(card(w, h), mat);
    m.position.copy(pos);
    m.rotation.set(tilt, yaw, 0, 'YXZ');
    g.add(m);
  };
  const stem = (from: THREE.Vector3, to: THREE.Vector3, r: number) => {
    const d = new THREE.Vector3().subVectors(to, from);
    const len = d.length();
    if (len < 1e-4) return;
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.6, r, len, 5, 1, true), bark);
    m.position.copy(from).addScaledVector(d, 0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
    g.add(m);
  };

  if (p.rig === 'tussock') {
    // Fan of narrow blades from a small base; width comes from base_r + splay (the exporter ignores Spread here).
    const baseR = num(x.base_r, 0.05);
    const splay = (num(x.splay_deg, 35) * Math.PI) / 180;
    const cw = num(x.card_w, 0.06);
    const n = Math.round(22 * dens);
    for (let i = 0; i < n; i++) {
      const a = rand() * Math.PI * 2;
      const lean = splay * (0.25 + 0.75 * rand());
      const h = H * (0.65 + 0.35 * rand());
      const r0 = baseR * Math.sqrt(rand());
      const base = new THREE.Vector3(Math.cos(a) * r0, 0, Math.sin(a) * r0);
      const dir = new THREE.Vector3(Math.cos(a) * Math.sin(lean), Math.cos(lean), Math.sin(a) * Math.sin(lean));
      const m = new THREE.Mesh(card(cw, h), i % 3 ? leaf : leaf2);
      m.position.copy(base).addScaledVector(dir, h / 2);
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      m.rotateY(rand() * Math.PI);
      g.add(m);
    }
  } else if (p.rig === 'mat') {
    // Low carpet of near-horizontal cards over the spread disc.
    const R = S / 2;
    const n = Math.round(60 * dens);
    for (let i = 0; i < n; i++) {
      const a = rand() * Math.PI * 2;
      const r = R * Math.sqrt(rand());
      const y = H * (0.25 + 0.6 * rand()) * (1 - (r / R) * 0.6);
      const sz = Math.max(0.06, R * 0.32);
      addCard(sz, sz * 0.8, new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r), rand() * Math.PI, -Math.PI / 2 + (rand() - 0.5) * 0.6, i % 4 ? leaf : leaf2);
      if (accent && rand() < accentFrac * 0.15) addCard(sz * 0.25, sz * 0.25, new THREE.Vector3(Math.cos(a) * r, y + 0.01, Math.sin(a) * r), 0, -Math.PI / 2, accent);
    }
  } else if (p.rig === 'fern_fountain' || p.rig === 'broadleaf_rosette') {
    // Fronds / leaves: arched two-segment cards radiating from the crown.
    const fern = p.rig === 'fern_fountain';
    const n = Math.round((fern ? 18 : 10) * dens);
    const L = Math.max(H * 1.05, S * 0.6);
    const w = fern ? L * 0.2 : L * 0.38;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rand() * 0.4;
      const rise = (fern ? 0.95 : 0.7) * (0.55 + 0.45 * rand()) * (1 - p.leaf_droop * 0.4);
      const l1 = L * 0.5, l2 = L * 0.5;
      const d1 = new THREE.Vector3(Math.cos(a) * Math.cos(rise), Math.sin(rise), Math.sin(a) * Math.cos(rise));
      const r2 = rise - (fern ? 0.75 : 0.45) * (0.6 + 0.4 * rand());
      const d2 = new THREE.Vector3(Math.cos(a) * Math.cos(r2), Math.sin(r2), Math.sin(a) * Math.cos(r2));
      const p0 = new THREE.Vector3(0, 0.02, 0);
      const p1 = p0.clone().addScaledVector(d1, l1);
      for (const [from, d, l, ww] of [[p0, d1, l1, w * 0.85], [p1, d2, l2, w * 0.7]] as const) {
        const m = new THREE.Mesh(card(ww, l), i % 2 ? leaf : leaf2);
        m.position.copy(from).addScaledVector(d, l / 2);
        m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
        // Lay the blade roughly flat to the radial direction (fronds are seen from above).
        m.rotateY(Math.PI / 2);
        g.add(m);
      }
    }
  } else {
    // Upright woody shrub, cane mound, spire clump: stems from a base disc + cards on the crown envelope.
    const shape = String(x.crown ?? (p.rig === 'spire_clump' ? 'columnar' : p.rig === 'cane_mound' ? 'vase' : 'ovoid'));
    const stems = Math.max(3, Math.round(num(x.stems, p.rig === 'spire_clump' ? 9 : 7)));
    const ang = (num(x.branch_angle_deg, 35) * Math.PI) / 180;
    const baseR = num(x.base_r, S * 0.12);
    const bare = num(x.bare_base_frac, 0.1);
    const R = S / 2;
    for (let i = 0; i < stems; i++) {
      const a = (i / stems) * Math.PI * 2 + rand() * 0.5;
      const lean = ang * (0.4 + 0.6 * rand());
      const from = new THREE.Vector3(Math.cos(a) * baseR * rand(), 0, Math.sin(a) * baseR * rand());
      const top = H * (0.75 + 0.2 * rand());
      const to = new THREE.Vector3(from.x + Math.cos(a) * Math.min(R * 0.8, top * Math.tan(lean)), top, from.z + Math.sin(a) * Math.min(R * 0.8, top * Math.tan(lean)));
      stem(from, to, Math.max(0.006, num(x.stem_r, 0.01)) * 1.4);
    }
    const cm = num(x.card_m, Math.min(0.3, Math.max(0.1, Math.min(H * 0.18, S * 0.45))));
    const n = Math.round(70 * dens * Math.min(2, Math.max(0.5, (S * H) / 1.2)));
    for (let i = 0; i < n; i++) {
      const t = bare + (1 - bare) * Math.pow(rand(), 0.8);
      const rr = R * crownR(shape, t) * (0.55 + 0.45 * Math.sqrt(rand()));
      const a = rand() * Math.PI * 2;
      const pos = new THREE.Vector3(Math.cos(a) * rr, H * t, Math.sin(a) * rr);
      addCard(cm, cm * 0.9, pos, rand() * Math.PI * 2, (rand() - 0.5) * 1.2 - p.leaf_droop * 0.4, i % 3 ? leaf : leaf2);
      if (accent && rand() < accentFrac * 0.25) addCard(cm * 0.22, cm * 0.22, pos.clone().add(new THREE.Vector3(0, -cm * 0.2, 0)), rand() * 3, 0, accent);
    }
  }
  return g;
}
