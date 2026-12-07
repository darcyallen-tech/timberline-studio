import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { RockParams } from '../types/api';

function hash3(x: number, y: number, z: number, seed: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + seed * 0.013) * 43758.5453;
  return n - Math.floor(n);
}

/** Cheap value-noise style sample. */
function noise3(x: number, y: number, z: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fy = y - iy;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const uz = fz * fz * (3 - 2 * fz);
  const n000 = hash3(ix, iy, iz, seed);
  const n100 = hash3(ix + 1, iy, iz, seed);
  const n010 = hash3(ix, iy + 1, iz, seed);
  const n110 = hash3(ix + 1, iy + 1, iz, seed);
  const n001 = hash3(ix, iy, iz + 1, seed);
  const n101 = hash3(ix + 1, iy, iz + 1, seed);
  const n011 = hash3(ix, iy + 1, iz + 1, seed);
  const n111 = hash3(ix + 1, iy + 1, iz + 1, seed);
  const x00 = n000 * (1 - ux) + n100 * ux;
  const x10 = n010 * (1 - ux) + n110 * ux;
  const x01 = n001 * (1 - ux) + n101 * ux;
  const x11 = n011 * (1 - ux) + n111 * ux;
  const y0 = x00 * (1 - uy) + x10 * uy;
  const y1 = x01 * (1 - uy) + x11 * uy;
  return y0 * (1 - uz) + y1 * uz;
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function fbm(x: number, y: number, z: number, seed: number, octaves: number): number {
  let amp = 0.5;
  let freq = 1;
  let sum = 0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise3(x * freq, y * freq, z * freq, seed + i * 17);
    norm += amp;
    amp *= 0.5;
    freq *= 2.05;
  }
  return sum / norm;
}

/** split_angle in degrees (0–30, default 12). */
export function splitAngle(p: RockParams): number {
  const a = Number(p.split_angle);
  return Number.isFinite(a) ? Math.max(0, Math.min(30, a)) : 12;
}
/** split_gap: explicit value wins; else 0 when angled, 0.16 when angle is 0 (matches Rock_GN_Proof). */
export function effectiveSplitGap(p: RockParams): number {
  const g = Number(p.split_gap);
  if (p.split_gap != null && Number.isFinite(g)) return Math.max(0, Math.min(0.3, g));
  return splitAngle(p) > 0 ? 0 : 0.16;
}

type Piece = {
  kind: 'ico' | 'box' | 'hex';
  c: [number, number, number];
  h: [number, number, number];
  detail?: number;
  clipX?: -1 | 1;
  taper?: number;
  /** rotation about Z (rad) around hinge [x, y] (split_boulder wedge) */
  rotZ?: number;
  hinge?: [number, number];
  /** jagged v2: tilt angles (rad) about X/Z and base grounding */
  tiltX?: number;
  tiltZ?: number;
  groundFlat?: boolean;
};

/** Per-shape piece_count [min, max, auto] (from Rock_GN_Proof param_schema). */
export const SHAPE_PIECES: Partial<Record<NonNullable<RockParams['shape']>, [number, number, number]>> = {
  slab: [3, 4, 3],
  columnar_basalt: [3, 19, 7],
  talus: [1, 6, 1],
  tor: [2, 4, 3],
  stepped_block: [2, 4, 3],
  stacked_ledge: [2, 3, 2],
  pebble_pile: [2, 4, 3],
  boulder_cluster: [3, 5, 4],
  rubble_scatter: [3, 16, 8],
};

function pieceCount(params: RockParams): number {
  const r = SHAPE_PIECES[params.shape ?? 'boulder'];
  if (!r) return 1;
  const n = params.piece_count ?? 0;
  return n > 0 ? Math.min(r[1], Math.max(r[0], Math.round(n))) : r[2];
}

/** Rough unit-space layout per base shape (loose approximation of rock_shapes.py). */
function layoutPieces(params: RockParams, seed: number, detail: number): Piece[] {
  const shape = params.shape ?? 'boulder';
  const n = pieceCount(params);
  const R = (i: number, k: number) => hash3(i * 1.7 + 0.3, k * 2.3 + 1.1, 5.7, seed);
  const out: Piece[] = [];
  switch (shape) {
    case 'slab':
      for (let i = 0; i < n; i++) {
        const t = 1 / n;
        out.push({
          kind: 'box',
          c: [(R(i, 1) - 0.5) * 0.12, -0.5 + t * (i + 0.5), (R(i, 2) - 0.5) * 0.12],
          h: [0.5 - i * 0.04, t * 0.48, 0.5 - i * 0.05],
        });
      }
      break;
    case 'columnar_basalt': {
      const ring = Math.ceil(Math.sqrt(n));
      const r = 0.5 / ring;
      for (let i = 0; i < n; i++) {
        const gx = i % ring;
        const gz = Math.floor(i / ring);
        const hgt = 0.6 + 0.4 * R(i, 3);
        out.push({
          kind: 'hex',
          c: [-0.5 + r + gx * 2 * r + (gz % 2) * r * 0.5, -0.5 + hgt / 2, -0.5 + r + gz * 2 * r * 0.87],
          h: [r * 0.98, hgt / 2, r * 0.98],
        });
      }
      break;
    }
    case 'talus':
      for (let i = 0; i < n; i++) {
        const s = n === 1 ? 0.5 : 0.22 + 0.12 * R(i, 1);
        out.push({
          kind: 'ico',
          detail: 0,
          c: n === 1 ? [0, 0, 0] : [(R(i, 2) - 0.5) * 0.7, -0.5 + s * 0.6, (R(i, 3) - 0.5) * 0.7],
          h: [s, s * 0.6, s * (0.7 + 0.3 * R(i, 4))],
        });
      }
      break;
    case 'tor': {
      let y = -0.5;
      for (let i = 0; i < n; i++) {
        const hh = (1 / n) * 0.5;
        const w = 0.5 - i * (0.3 / n);
        out.push({ kind: 'box', c: [(R(i, 1) - 0.5) * 0.15, y + hh, (R(i, 2) - 0.5) * 0.15], h: [w, hh, w * 0.9] });
        y += hh * 2;
      }
      break;
    }
    case 'split_boulder': {
      const gap = effectiveSplitGap(params);
      const half = (splitAngle(params) * Math.PI) / 360; // ±angle/2, hinge at ground
      const w = (1 - gap) / 2;
      out.push({ kind: 'ico', c: [-gap / 2 - w / 2, 0, 0], h: [w, 0.5, 0.5], clipX: 1, rotZ: half, hinge: [-gap / 2, -0.5] });
      out.push({ kind: 'ico', c: [gap / 2 + w / 2, 0, 0], h: [w, 0.5, 0.5], clipX: -1, rotZ: -half, hinge: [gap / 2, -0.5] });
      break;
    }
    case 'cliff_chunk':
      out.push({ kind: 'box', c: [0, 0, 0], h: [0.5, 0.5, 0.5] });
      break;
    case 'spire':
      out.push({ kind: 'ico', c: [0, 0, 0], h: [0.5, 0.5, 0.5], taper: 0.75 });
      break;
    case 'stepped_block':
      for (let i = 0; i < n; i++) {
        const hh = 0.5 / n;
        const d = 1 - i / n;
        out.push({ kind: 'box', c: [0, -0.5 + hh * (2 * i + 1), 0.5 - d / 2], h: [0.5, hh, d / 2] });
      }
      break;
    case 'stacked_ledge':
      for (let i = 0; i < n; i++) {
        const hh = 0.5 / n;
        out.push({
          kind: 'box',
          c: [(R(i, 1) - 0.5) * 0.2, -0.5 + hh * (2 * i + 1), (i % 2 ? -1 : 1) * 0.1],
          h: [0.45, hh * 0.95, 0.4],
        });
      }
      break;
    case 'pebble_pile':
    case 'boulder_cluster':
    case 'rubble_scatter': {
      const small = shape === 'rubble_scatter';
      for (let i = 0; i < n; i++) {
        const s = small ? 0.08 + 0.1 * R(i, 1) : 0.22 + 0.16 * R(i, 1);
        const a = (i / n) * Math.PI * 2 + R(i, 2);
        // boulder_cluster: cluster_spread 0 fused, 0.5 touching (original layout), 1 small gaps
        const spread = shape === 'boulder_cluster' ? 0.35 + 1.3 * Math.min(1, Math.max(0, params.cluster_spread ?? 0.5)) : 1;
        const rad = i === 0 && !small ? 0 : (small ? 0.45 : 0.3) * (0.4 + 0.6 * R(i, 3)) * spread;
        const stack = shape === 'pebble_pile' && i === n - 1 && n > 2;
        out.push({
          kind: 'ico',
          detail: small || params.preset === 'faceted_chunk' ? 0 : Math.max(1, detail - 1),
          c: [Math.cos(a) * rad, stack ? -0.5 + s * 1.6 : -0.5 + s * 0.8, Math.sin(a) * rad],
          h: [s, s * 0.8, s * (0.8 + 0.3 * R(i, 4))],
        });
      }
      break;
    }
    default:
      out.push({ kind: 'ico', c: [0, 0, 0], h: [0.5, 0.5, 0.5] });
  }
  return out;
}

/**
 * Lightweight rock-like proxy mesh for instant viewport feedback.
 * Loose approximation — the exported LOD0 is the truth.
 * Three.js Y-up: ground at Y=0; bury_depth offsets the mesh on Y (origin stays 0).
 * Matches export: size XYZ = bbox before the outcrop deform; origin XY = that
 * bbox centre, so bounds are asymmetric when overhang > 0.
 */

function layoutJaggedPieces(params: RockParams, seed: number, detail: number): Piece[] {
  const shape = params.shape ?? 'boulder';
  const slabs = params.jagged_slabs ?? 'auto';
  const useSlabs = slabs === 'on' || (slabs === 'auto' && (shape === 'spire' || shape === 'cliff_chunk'));
  const R = (i: number, k: number) => hash3(i * 2.13 + 0.7, k * 3.17 + 1.3, 9.1, seed);

  if (shape === 'spire' && useSlabs) {
    const out: Piece[] = [
      { kind: 'ico', detail: Math.max(2, detail), c: [0, 0, 0], h: [0.34, 0.5, 0.34], taper: 0.84, groundFlat: true },
    ];
    const nButt = 3 + Math.floor(R(1, 0) * 2);
    for (let i = 0; i < nButt; i++) {
      const ang = (i / nButt) * Math.PI * 2 + (R(i, 1) - 0.5) * 0.5;
      const hFrac = 0.45 + 0.32 * R(i, 2);
      const rad = 0.14 + 0.08 * R(i, 3);
      out.push({
        kind: 'ico',
        detail: Math.max(1, detail - 1),
        c: [Math.cos(ang) * rad, -0.5 + hFrac * 0.5, Math.sin(ang) * rad],
        h: [0.18 + 0.06 * R(i, 4), hFrac * 0.5, 0.17 + 0.06 * R(i, 5)],
        taper: 0.8,
        tiltX: (R(i, 6) - 0.5) * 0.18,
        tiltZ: (R(i, 7) - 0.5) * 0.18,
        groundFlat: true,
      });
    }
    for (let i = 0; i < 3; i++) {
      const ang = (i / 3) * Math.PI * 2 + 0.6 + (R(i, 8) - 0.5) * 0.5;
      const rad = 0.24 + 0.08 * R(i, 9);
      const hFrac = 0.18 + 0.12 * R(i, 10);
      out.push({
        kind: 'ico',
        detail: 1,
        c: [Math.cos(ang) * rad, -0.5 + hFrac * 0.5, Math.sin(ang) * rad],
        h: [0.16 + 0.05 * R(i, 11), hFrac * 0.5, 0.15 + 0.05 * R(i, 12)],
        taper: 0.4,
        groundFlat: true,
      });
    }
    return out;
  }

  if (shape === 'cliff_chunk' && useSlabs) {
    const out: Piece[] = [];
    const nPlates = 5;
    const tiltDir = (R(0, 1) > 0.5 ? 1 : -1) * (0.28 + 0.16 * R(0, 2));
    for (let i = 0; i < nPlates; i++) {
      const t = nPlates > 1 ? i / (nPlates - 1) : 0.5;
      const hFrac = 0.58 + 0.42 * (1 - Math.abs(t - 0.45) * 1.3);
      out.push({
        kind: 'box',
        c: [(t - 0.5) * 0.42 + (R(i, 2) - 0.5) * 0.08, -0.5 + hFrac * 0.5, (R(i, 3) - 0.5) * 0.24],
        h: [0.22 + 0.08 * R(i, 4), hFrac * 0.5, 0.32 + 0.1 * R(i, 5)],
        taper: 0.35 + 0.2 * R(i, 6),
        tiltZ: tiltDir + (R(i, 7) - 0.5) * 0.16,
        tiltX: (R(i, 8) - 0.5) * 0.14,
        groundFlat: true,
      });
    }
    return out;
  }

  const base = layoutPieces(params, seed, Math.max(2, detail));
  if (shape === 'boulder' && (params.cracks ?? 0.25) > 0.12) {
    base.push({
      kind: 'ico',
      detail: Math.max(1, detail - 1),
      c: [0.18 * (R(2, 1) > 0.5 ? 1 : -1), -0.14, 0.14 * (R(2, 2) > 0.5 ? 1 : -1)],
      h: [0.32, 0.32, 0.3],
      taper: 0.22,
      groundFlat: true,
    });
  }
  return base;
}

/** Seeded planar cleavage planes + V-fissure creases for instant jagged v2 grey proxy. */
function applyJaggedCleavage(
  p: THREE.BufferAttribute,
  ps: number,
  jagged: number,
  cracks: number,
  groundFlat: boolean
): void {
  const nPlanes = 8 + Math.round(jagged * 6);
  const planes: Array<[number, number, number, number]> = [];
  for (let k = 0; k < nPlanes; k++) {
    let nx = hash3(k * 1.9, 1.1, 3.3, ps) * 2 - 1;
    let ny = hash3(k * 1.9, 4.7, 2.1, ps) * 1.7 - 0.55;
    let nz = hash3(k * 1.9, 8.3, 5.9, ps) * 2 - 1;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len; ny /= len; nz /= len;
    const d = 0.34 + 0.16 * hash3(k * 2.7, 6.1, 1.7, ps + 19) - 0.08 * jagged;
    planes.push([nx, ny, nz, Math.max(0.24, d)]);
  }
  const nFiss = cracks > 0.05 ? 2 + Math.round(cracks * 3) : 0;
  const fiss: Array<[number, number, number, number]> = [];
  for (let k = 0; k < nFiss; k++) {
    let nx = hash3(k * 3.1, 2.3, 7.1, ps + 77) * 2 - 1;
    let ny = (hash3(k * 3.1, 5.9, 1.3, ps + 77) * 2 - 1) * 0.65;
    let nz = hash3(k * 3.1, 9.7, 4.3, ps + 77) * 2 - 1;
    const len = Math.hypot(nx, ny, nz) || 1;
    fiss.push([nx / len, ny / len, nz / len, (hash3(k * 4.3, 1.7, 8.9, ps + 77) - 0.5) * 0.35]);
  }

  const v = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i);
    for (let k = 0; k < planes.length; k++) {
      const [nx, ny, nz, d] = planes[k];
      const proj = v.x * nx + v.y * ny + v.z * nz;
      if (proj > d) {
        const excess = proj - d;
        v.x -= nx * excess;
        v.y -= ny * excess;
        v.z -= nz * excess;
      }
    }
    const groundFade = Math.min(1, Math.max(0, (v.y + 0.48) / 0.16));
    if (fiss.length > 0 && groundFade > 0) {
      let groove = 0;
      for (let k = 0; k < fiss.length; k++) {
        const [nx, ny, nz, off] = fiss[k];
        const dist = Math.abs(v.x * nx + v.y * ny + v.z * nz - off);
        const w = 0.055;
        if (dist < w) {
          groove = Math.max(groove, (1 - dist / w) * (0.04 + 0.06 * cracks));
        }
      }
      if (groove > 0) {
        const len = v.length() || 1;
        v.multiplyScalar(Math.max(0.45, (len - groove * groundFade) / len));
      }
    }
    const grain = (fbm(v.x * 5.2, v.y * 5.2, v.z * 5.2, ps + 31, 2) - 0.5) * (0.025 + 0.02 * jagged) * groundFade;
    v.multiplyScalar(1 + grain);
    if (groundFlat && v.y < -0.5) v.y = -0.5;
    p.setXYZ(i, v.x, v.y, v.z);
  }
}

export function buildProxyRock(params: RockParams): THREE.Mesh {
  const detail =
    params.face_budget >= 15000 ? 3 : params.face_budget >= 8000 ? 2 : 1;
  const seed = params.seed | 0;
  const jagged = Math.min(1, Math.max(0, params.smooth_jagged));
  const overhang = Math.min(1, Math.max(0, params.overhang));
  const cracks = Math.min(1, Math.max(0, params.cracks ?? 0));
  const sx = Math.max(0.05, params.size_x);
  const sy = Math.max(0.05, params.size_y);
  const sz = Math.max(0.05, params.size_z);

  let tipBias = 0;
  let lumps = 0;
  if (params.preset === 'volcanic') tipBias = 0.12;
  if (params.preset === 'cliff_overhang') tipBias = 0.25;
  if (params.preset === 'lumpy_boulder') lumps = 0.22;
  const faceted = params.preset === 'faceted_chunk';

  const isJaggedStyle = (params.rock_style ?? 'classic') === 'jagged';
  const pieces = isJaggedStyle ? layoutJaggedPieces(params, seed, detail) : layoutPieces(params, seed, detail);
  const geos: THREE.BufferGeometry[] = [];
  pieces.forEach((pc, pi) => {
    let g: THREE.BufferGeometry;
    if (pc.kind === 'box') g = new THREE.BoxGeometry(1, 1, 1, isJaggedStyle ? 5 : 4, isJaggedStyle ? 5 : 4, isJaggedStyle ? 5 : 4);
    else if (pc.kind === 'hex') g = new THREE.CylinderGeometry(0.5, 0.5, 1, 6, 3);
    else g = new THREE.IcosahedronGeometry(0.5, pc.detail ?? (faceted ? Math.max(0, detail - 1) : detail));
    if (g.index) g = g.toNonIndexed();
    const p = g.attributes.position as THREE.BufferAttribute;
    const v = new THREE.Vector3();
    const ps = seed + pi * 101;
    if (isJaggedStyle) {
      applyJaggedCleavage(p, ps, jagged, cracks, Boolean(pc.groundFlat));
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        if (pc.clipX && v.x * pc.clipX > 0) v.x *= 0.08;
        if (pc.taper) {
          const k = 1 - pc.taper * Math.min(1, Math.max(0, v.y + 0.5));
          v.x *= k;
          v.z *= k;
        }
        if (pc.tiltX) {
          const cs = Math.cos(pc.tiltX), sn = Math.sin(pc.tiltX);
          const ny = v.y * cs - v.z * sn;
          const nz = v.y * sn + v.z * cs;
          v.y = ny; v.z = nz;
        }
        if (pc.tiltZ) {
          const cs = Math.cos(pc.tiltZ), sn = Math.sin(pc.tiltZ);
          const nx = v.x * cs - v.y * sn;
          const ny = v.x * sn + v.y * cs;
          v.x = nx; v.y = ny;
        }
        let wx = pc.c[0] + v.x * 2 * pc.h[0];
        let wy = pc.c[1] + v.y * 2 * pc.h[1];
        const wz = pc.c[2] + v.z * 2 * pc.h[2];
        if (pc.rotZ && pc.hinge) {
          const dx = wx - pc.hinge[0], dy = wy - pc.hinge[1];
          const cs = Math.cos(pc.rotZ), sn = Math.sin(pc.rotZ);
          wx = pc.hinge[0] + dx * cs - dy * sn;
          wy = pc.hinge[1] + dx * sn + dy * cs;
        }
        if (pc.groundFlat && wy < -0.5) wy = -0.5;
        p.setXYZ(i, wx, wy, wz);
      }
    } else {
      const amt = pc.kind === 'ico' ? 1 : pc.kind === 'hex' ? 0.25 : 0.45;
      for (let i = 0; i < p.count; i++) {
        v.fromBufferAttribute(p, i);
        const n = v.clone().normalize();
        let d =
          0.55 +
          0.45 * (1 - jagged) +
          jagged * (0.35 + 0.65 * fbm(n.x * 2.2, n.y * 2.2, n.z * 2.2, ps, 4));
        d += jagged * 0.18 * (fbm(n.x * 6, n.y * 6, n.z * 6, ps + 3, 2) - 0.5);
        d += cracks * 0.1 * Math.sin(fbm(n.x * 10, n.y * 10, n.z * 10, ps + 9, 2) * 20);
        d += lumps * (fbm(n.x * 1.3, n.y * 1.3, n.z * 1.3, ps + 21, 2) - 0.5) * 2;
        if (pc.kind === 'ico') v.copy(n).multiplyScalar(0.5 * d);
        else v.multiplyScalar(1 + (d - 1) * amt);
        if (pc.clipX && v.x * pc.clipX > 0) v.x *= 0.08;
        if (pc.taper) {
          const k = 1 - pc.taper * Math.min(1, Math.max(0, v.y + 0.5));
          v.x *= k;
          v.z *= k;
        }
        v.y += tipBias * Math.max(0, n.y) * jagged * 0.2;
        let wx = pc.c[0] + v.x * 2 * pc.h[0];
        let wy = pc.c[1] + v.y * 2 * pc.h[1];
        if (pc.rotZ && pc.hinge) {
          const dx = wx - pc.hinge[0], dy = wy - pc.hinge[1];
          const cs = Math.cos(pc.rotZ), sn = Math.sin(pc.rotZ);
          wx = pc.hinge[0] + dx * cs - dy * sn;
          wy = pc.hinge[1] + dx * sn + dy * cs;
        }
        p.setXYZ(i, wx, wy, pc.c[2] + v.z * 2 * pc.h[2]);
      }
    }
    g.deleteAttribute('uv');
    g.deleteAttribute('normal');
    geos.push(g);
  });
  const geo = geos.length === 1 ? geos[0] : mergeGeometries(geos, false)!;
  if (geos.length > 1) geos.forEach((g) => g.dispose());
  const pos = geo.attributes.position as THREE.BufferAttribute;

  // Normalise the pre-outcrop bbox to a unit cube centred at 0 (size = bbox).
  geo.computeBoundingBox();
  const b0 = geo.boundingBox!.clone();
  const ext = new THREE.Vector3().subVectors(b0.max, b0.min);
  const ctr = new THREE.Vector3().addVectors(b0.max, b0.min).multiplyScalar(0.5);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).sub(ctr);
    pos.setXYZ(i, v.x / Math.max(1e-4, ext.x), v.y / Math.max(1e-4, ext.y), v.z / Math.max(1e-4, ext.z));
  }

  // Overhang → hillside outcrop, deformed around the fixed pre-outcrop centre.
  const ovhGain =
    params.preset === 'cliff_overhang' ? 1.35 : params.preset === 'volcanic' ? 0.9 : 0.75;
  const ovh = Math.min(1.5, overhang * ovhGain);
  const ovhDir = outcropDir(seed);
  if (ovh > 0) {
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const n = v.clone().normalize();
      const t = v.y + 0.5;
      const side = n.x * ovhDir.x + n.z * ovhDir.y;
      const front = Math.max(0, side);
      const back = Math.max(0, -side);
      const upper = smoothstep(0.35, 0.85, t);
      const lower = 1 - smoothstep(0.15, 0.6, t);
      let along = ovh * 0.55 * front * upper;
      const shelfY = 0.32;
      const flat = Math.min(1, ovh * 0.7 * front * upper);
      v.y = v.y + (shelfY - v.y) * flat * (v.y > shelfY ? 1 : 0.35);
      along -= ovh * 0.6 * front * lower;
      along -= ovh * 0.9 * back * (0.4 + 0.6 * back);
      v.y *= 1 - ovh * 0.55 * back * back;
      v.x += ovhDir.x * along;
      v.z += ovhDir.y * along;
      pos.setXYZ(i, v.x, v.y, v.z);
    }
  }

  // Metres (Blender size_z → Three Y up, size_y → Three Z), ground + bury.
  geo.computeBoundingBox();
  const minY = geo.boundingBox!.min.y * sz;
  const bury = typeof params.bury_depth === 'number' ? params.bury_depth : 0;
  for (let i = 0; i < pos.count; i++) {
    pos.setXYZ(i, pos.getX(i) * sx, pos.getY(i) * sz - minY + bury, pos.getZ(i) * sy);
  }
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();

  const mat = new THREE.MeshStandardMaterial({
    color: 0x6a6a72,
    roughness: 0.92,
    metalness: 0.02,
    flatShading: isJaggedStyle || jagged > 0.55 || faceted || (params.shape ?? 'boulder') !== 'boulder',
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'proxy_rock';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/** Dispose proxy mesh resources. */
/** Seeded downhill (front) direction of the outcrop in Three XZ (x, z). */
export function outcropDir(seed: number): THREE.Vector2 {
  const ang =
    -Math.PI / 2 + (hash3(1.3, 7.1, 2.9, seed | 0) - 0.5) * ((70 * Math.PI) / 180);
  return new THREE.Vector2(Math.cos(ang), Math.sin(ang));
}

export function disposeProxyRock(mesh: THREE.Mesh | null | undefined): void {
  if (!mesh) return;
  mesh.geometry?.dispose();
  const m = mesh.material;
  if (Array.isArray(m)) m.forEach((x) => x.dispose());
  else m?.dispose();
}

/** Tiny helper used by viewport when hashing params for rebuild. */
export function proxyKey(params: RockParams): string {
  return [
    params.seed,
    params.preset,
    params.size_x.toFixed(3),
    params.size_y.toFixed(3),
    params.size_z.toFixed(3),
    params.smooth_jagged.toFixed(3),
    params.overhang.toFixed(3),
    (params.cracks ?? 0).toFixed(3),
    params.face_budget,
    params.bury_depth.toFixed(3),
    params.shape ?? 'boulder',
    params.piece_count ?? 0,
    effectiveSplitGap(params).toFixed(3),
    splitAngle(params).toFixed(2),
    (params.cluster_spread ?? 0.5).toFixed(3),
    params.rock_style ?? 'classic',
    params.jagged_slabs ?? 'auto',
    (params.sharp_angle ?? 30).toFixed(1),
  ].join('|');
}
