import { keepFoliageNormals } from './treeShade';
import { numpyDefaultRngRandom } from './numpyRng';
import * as THREE from 'three';

/** Inputs for the instant proxy (effective / resolved values, metres). */
export type TreeProxyInput = {
  species: string;
  height_m: number;
  crown_width: number;
  /** Fraction of height where the crown starts. */
  crown_base: number;
  flare_radius_m: number;
  fork_chance: number;
  fork_height: number;
  /** Species/growth-form leaders table; (1,1) cancels Auto forks (export parity). */
  leaders?: [number, number];
  snag_top_chance: number;
  sink_m: number;
  /** 0..1 (exporter v2.3 trunk_kink); small seeded bends in the proxy trunk. */
  trunk_kink?: number;
  /** v2.4 rough cues: card count/size and a whole-tree lean toward wind_dir. */
  branch_density?: number;
  leaf_fullness?: number;
  /** 0..1: trunk top shifts 0.40 x height x lean toward wind_dir. */
  trunk_lean?: number;
  /** Degrees CCW from +X (exporter, Z-up); null = seeded. */
  wind_dir_deg?: number | null;
  seed: number;
};

type CrownClass = 'conical' | 'drooping' | 'ovoid' | 'columnar';
const DECIDUOUS = /maple|alder|cottonwood|oak|birch|aspen|madrone|willow/i;
function crownClassFor(species: string): CrownClass {
  const s = species.toLowerCase();
  if (/redcedar|hemlock/.test(s)) return 'drooping';
  if (/subalpine|spruce|silverfir|silver_fir/.test(s)) return 'columnar';
  if (DECIDUOUS.test(s)) return 'ovoid';
  return 'conical';
}
function rng(seed: number) {
  let a = (seed >>> 0) + 0x6d2b79f5;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** First unit float matching export_tree build_skeleton fork roll: default_rng(seed).random(). */
export function numpyUnit(seed: number): number {
  return numpyDefaultRngRandom(seed);
}

/**
 * Same roll Export uses for Auto mid-chance: first `np.random.default_rng(seed).random() < fork_chance`.
 * Split/Always (chance>=1) / Single (chance<=0) short-circuit without drawing.
 */
export function proxyWillFork(fork_chance: number, seed: number): boolean {
  if (fork_chance <= 0) return false;
  if (fork_chance >= 1) return true;
  // Seed 0 is valid (matches np.random.default_rng(0)); do not coerce with || 1.
  return numpyDefaultRngRandom(seed) < fork_chance;
}

/**
 * Final trunk-split decision matching export_tree.build_skeleton gate:
 * PCG64 chance roll, then leaders. Always (chance>=1) forces a real split even when
 * leaders is (1,1) (sheltered shore pine). Auto + leaders max<2 never forks.
 */
export function skeletonWillFork(
  fork_chance: number,
  seed: number,
  leaders: readonly [number, number] | [number, number] = [2, 2],
): boolean {
  const fc = fork_chance;
  const hi = leaders[1] | 0;
  if (fc <= 0) return false;
  if (fc >= 1) return true; // Always: leaders gate does not cancel
  if (!proxyWillFork(fc, seed)) return false;
  return hi >= 2;
}
/** Crown radius profile r(t), t = 0 at crown base, 1 at top. */
function profile(cls: CrownClass, t: number): number {
  switch (cls) {
    case 'ovoid':
      return Math.sqrt(Math.max(0, 1 - Math.pow(2 * t - 0.9, 2))) * 0.98 + 0.02;
    case 'columnar':
      return Math.max(0.03, 0.75 * (1 - t) + 0.25 * (1 - t * t));
    case 'drooping':
      return Math.max(0.03, Math.pow(1 - t, 0.85));
    default:
      return Math.max(0.03, 1 - t);
  }
}

/**
 * Fast approximation of export_tree.py output: tapered trunk with flare, translucent crown envelope
 * plus simple foliage cards, optional fork and snag spike. Not the exported mesh.
 */
export function buildTreeProxy(p: TreeProxyInput): THREE.Group {
  const g = new THREE.Group();
  g.name = 'tree-proxy';
  const H = Math.max(1, p.height_m);
  const R = Math.max(0.3, p.crown_width / 2);
  const cls = crownClassFor(p.species);
  const rand = rng(p.seed || 1);
  const dbhR = Math.max(0.05, 0.022 * H);
  const snag = p.snag_top_chance >= 0.5;
  const bark = new THREE.MeshStandardMaterial({ color: 0x6b4a33, roughness: 0.95 });
  const dead = new THREE.MeshStandardMaterial({ color: 0x9a9184, roughness: 1 });

  // Trunk: lathe with flare at the base, taper to the top.
  const trunkTop = snag ? H * 0.82 : H;
  const pts: THREE.Vector2[] = [];
  const flare = Math.max(dbhR, p.flare_radius_m);
  for (let i = 0; i <= 24; i++) {
    const t = i / 24;
    const y = t * trunkTop;
    const base = dbhR * (1 - 0.85 * t) + 0.02;
    const fl = (flare - dbhR) * Math.exp(-y / Math.max(0.4, 0.06 * H));
    pts.push(new THREE.Vector2(base + fl, y));
  }
  const trunkGeo = new THREE.LatheGeometry(pts, 14);
  // Trunk kink: small deterministic bends (own RNG so the crown cards do not change with kink).
  const kink = Math.min(1, Math.max(0, p.trunk_kink ?? 0.5));
  if (kink > 0) {
    const kr = rng(((p.seed || 1) * 7919 + 13) >>> 0);
    const amp = kink * 0.012 * H;
    const ph1 = kr() * Math.PI * 2, ph2 = kr() * Math.PI * 2, d1 = kr() * Math.PI * 2, d2 = d1 + Math.PI / 2;
    const f1 = 1.5 + kr() * 1.5, f2 = 3 + kr() * 2;
    const pos = trunkGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const t = Math.min(1, Math.max(0, pos.getY(i) / trunkTop));
      const a = amp * t * Math.sin(t * f1 * Math.PI + ph1);
      const b = amp * 0.5 * t * Math.sin(t * f2 * Math.PI + ph2);
      pos.setX(i, pos.getX(i) + Math.cos(d1) * a + Math.cos(d2) * b);
      pos.setZ(i, pos.getZ(i) + Math.sin(d1) * a + Math.sin(d2) * b);
    }
    pos.needsUpdate = true;
    trunkGeo.computeVertexNormals();
  }
  const trunk = new THREE.Mesh(trunkGeo, bark);
  trunk.position.y = -p.sink_m;
  g.add(trunk);

  const doFork = skeletonWillFork(p.fork_chance, p.seed, p.leaders ?? [2, 2]);
  const fy = Math.max(0.1, Math.min(0.95, p.fork_height)) * H;
  if (doFork) {
    const len = Math.max(0.5, H - fy);
    const geo = new THREE.CylinderGeometry(0.02, dbhR * 0.45, len, 8);
    geo.translate(0, len / 2, 0);
    const f = new THREE.Mesh(geo, bark);
    f.position.set(0, fy - p.sink_m, 0);
    f.rotation.z = 0.28;
    g.add(f);
    const f2 = new THREE.Mesh(geo.clone(), bark);
    f2.position.set(0, fy - p.sink_m, 0);
    f2.rotation.z = -0.28;
    g.add(f2);
  }

  // Crown envelope (translucent) + cards. Split → two tops from fork height.
  const cb = Math.min(0.95, Math.max(0, p.crown_base)) * H;
  const top = snag ? H * 0.8 : H;
  const envMat = new THREE.MeshStandardMaterial({ color: 0x3f6b3a, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide, roughness: 1 });
  keepFoliageNormals(envMat);
  const addCrown = (baseY: number, tipY: number, rad: number, ox: number, oz: number) => {
    const ch = Math.max(0.5, tipY - baseY);
    const prof: THREE.Vector2[] = [];
    for (let i = 0; i <= 20; i++) {
      const tt = i / 20;
      prof.push(new THREE.Vector2(rad * profile(cls, tt), baseY + tt * ch));
    }
    prof.unshift(new THREE.Vector2(0.001, baseY));
    prof.push(new THREE.Vector2(0.001, baseY + ch));
    const env = new THREE.Mesh(new THREE.LatheGeometry(prof, 24), envMat);
    env.position.set(ox, -p.sink_m, oz);
    g.add(env);
    return { baseY, ch, rad, ox, oz };
  };
  const crowns = doFork
    ? [
        addCrown(fy, top, R * 0.72, R * 0.22, 0),
        addCrown(fy, top * 0.96, R * 0.68, -R * 0.22, 0),
      ]
    : [addCrown(cb, top, R, 0, 0)];

  const cardMat = new THREE.MeshStandardMaterial({ color: 0x355f2e, side: THREE.DoubleSide, roughness: 1 });
  keepFoliageNormals(cardMat);
  const fullness = Math.min(1, Math.max(0, p.leaf_fullness ?? 0.5));
  const density = Math.min(1, Math.max(0, p.branch_density ?? 0.5));
  const cardsTotal = Math.round((40 + Math.min(160, H * 3)) * (0.4 + 1.2 * fullness));
  const droop = cls === 'drooping' ? 0.5 : cls === 'ovoid' ? 0 : 0.2;
  const perCrown = Math.max(8, Math.round(cardsTotal / crowns.length));
  for (const c of crowns) {
    for (let i = 0; i < perCrown; i++) {
      const tt = Math.pow(rand(), 0.9);
      const rr = c.rad * profile(cls, tt) * (0.55 + 0.45 * rand());
      const a = rand() * Math.PI * 2;
      const w = Math.max(0.4, c.rad * 0.35 * (1 - tt * 0.6)) * (0.7 + 0.6 * density);
      const card = new THREE.Mesh(new THREE.PlaneGeometry(w, w * 0.6), cardMat);
      card.position.set(c.ox + Math.cos(a) * rr, c.baseY + tt * c.ch - p.sink_m, c.oz + Math.sin(a) * rr);
      card.rotation.order = 'YXZ';
      card.rotation.set(-(droop + rand() * 0.3), Math.PI / 2 - a, 0);
      g.add(card);
    }
  }

  // Snag spike (approximate: snag_top_chance ≥ 0.5 → likely dead top).
  if (snag) {
    const len = H - trunkTop + H * 0.05;
    const geo = new THREE.ConeGeometry(dbhR * 0.25, len, 6);
    geo.translate(0, len / 2, 0);
    const s = new THREE.Mesh(geo, dead);
    s.position.y = trunkTop - H * 0.05 - p.sink_m;
    g.add(s);
    for (let i = 0; i < 4; i++) {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.04, R * 0.4, 5), dead);
      const a = rand() * Math.PI * 2;
      b.position.set(Math.cos(a) * R * 0.15, trunkTop - H * 0.04 + rand() * len * 0.5 - p.sink_m, Math.sin(a) * R * 0.15);
      b.rotation.set(0, -a, Math.PI / 2.6);
      g.add(b);
    }
  }
  // Lean: shear so the top of the tree shifts 0.40 x H x lean toward wind_dir (CCW from +X seen from above;
  // Blender +Y = three -Z). Null wind_dir = seeded direction (approximation; the exporter's own seed pick may differ).
  const lean = Math.min(1, Math.max(0, p.trunk_lean ?? 0));
  if (lean > 0) {
    const deg = p.wind_dir_deg ?? rng(((p.seed || 1) * 104729 + 7) >>> 0)() * 360;
    const d = (deg * Math.PI) / 180;
    const k = 0.4 * lean; // shift per metre of height
    const m = new THREE.Matrix4().set(1, k * Math.cos(d), 0, 0, 0, 1, 0, 0, 0, -k * Math.sin(d), 1, 0, 0, 0, 0, 1);
    g.matrixAutoUpdate = false;
    g.matrix.copy(m);
  }
  g.userData.crownClass = cls;
  g.userData.snagApprox = snag;
  g.userData.forkApprox = doFork;
  g.userData.forkHeight = doFork ? Math.max(0.1, Math.min(0.95, p.fork_height)) : null;
  return g;
}

export function disposeProxy(g: THREE.Object3D) {
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      m.geometry.dispose();
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      mats.forEach((x) => x.dispose());
    }
  });
}
