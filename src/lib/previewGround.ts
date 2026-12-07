import * as THREE from 'three';

/**
 * Preview-only ground disc + grid shared by the asset viewports (Rocks, Trees, future Foliage...).
 * Never exported, never part of params.
 *
 * - Radius follows the tracked asset: R = max(minR, factor * max(height, width)), factor 3, minR 3 m.
 * - Crisp from 0 to 0.75R; between 0.75R and R the disc blends to the haze colour and the disc and grid fade to alpha 0, so
 *   the rim dissolves into whatever sky / fog / background the current view look shows.
 * - Ground texture tile and grid cell stay fixed in real metres (world-anchored UVs), so nothing
 *   stretches as the disc scales.
 */
export interface PreviewGroundOptions {
  /** Grid cell size in metres (fixed, never scales with the disc). */
  cell: number;
  /** Minimum disc radius in metres. */
  minR?: number;
  /** Radius = factor * max(height, width) of the asset. */
  factor?: number;
  /** Fade starts at fadeStart * R and reaches 0 at R. */
  fadeStart?: number;
  /** Untextured disc colour / opacity (existing viewport look). */
  color?: number;
  opacity?: number;
  gridOpacity?: number;
  gridY?: number;
  initialR?: number;
}

/** Share of the horizon colour mixed into the ground's average colour for the rim haze. */
const HAZE_HORIZON_MIX = 0.25;

/** Average sRGB colour of a texture image (16x16 downsample); null if unreadable. */
function averageColor(tex: THREE.Texture): THREE.Color | null {
  const img = tex.image as CanvasImageSource & { width?: number; height?: number };
  if (!img || !img.width || !img.height) return null;
  try {
    const c = document.createElement('canvas');
    c.width = c.height = 16;
    const g = c.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(img, 0, 0, 16, 16);
    const d = g.getImageData(0, 0, 16, 16).data;
    let r = 0, gg = 0, b = 0;
    for (let i = 0; i < d.length; i += 4) { r += d[i]; gg += d[i + 1]; b += d[i + 2]; }
    const k = 255 * (d.length / 4);
    return new THREE.Color(r / k, gg / k, b / k); // raw sRGB components
  } catch {
    return null;
  }
}

// Night Steel tokens. Untextured: Signal Navy Hover centre lines, Hairline Hover cells (lifted from the old
// Hairline, which nearly matched the Hover Steel disc). Textured: Signal Mist / Ash so lines read on any albedo.
const GRID_PLAIN = { major: 0x0030b8, minor: 0x3a3a4a };
const GRID_TEXTURED = { major: 0x9bb0ff, minor: 0x8b8b9a };
/** Original look (Signal Navy / Hairline at 0.55), kept for neutral library thumbnails. */
const GRID_LEGACY = { major: 0x2e8c8a, minor: 0x223040 };

function patchFade(mat: THREE.Material, plane: 'xy' | 'xz', u: { uR: { value: number }; uFadeStart: { value: number }; uFadeOn: { value: number }; uHaze: { value: THREE.Vector3 } }, haze: boolean) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGroundR = u.uR;
    shader.uniforms.uGroundFadeStart = u.uFadeStart;
    shader.uniforms.uGroundFadeOn = u.uFadeOn;
    shader.uniforms.uGroundHaze = u.uHaze;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vGroundR;')
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvGroundR = length(position.${plane});`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vGroundR;\nuniform float uGroundR;\nuniform float uGroundFadeStart;\nuniform float uGroundFadeOn;\nuniform vec3 uGroundHaze;')
      .replace(
        '#include <dithering_fragment>',
        '#include <dithering_fragment>\nif (uGroundFadeOn > 0.5) { ' +
          (haze ? 'gl_FragColor.rgb = mix(gl_FragColor.rgb, uGroundHaze, smoothstep(uGroundFadeStart * uGroundR, uGroundR, vGroundR)); ' : '') +
          'gl_FragColor.a *= 1.0 - smoothstep(uGroundFadeStart * uGroundR, uGroundR, vGroundR); }\nelse if (vGroundR > uGroundR) { discard; }',
      );
  };
  mat.customProgramCacheKey = () => `previewGroundFade-${plane}-${haze ? 1 : 0}`;
  mat.needsUpdate = true;
}

export class PreviewGround {
  readonly group = new THREE.Group();
  readonly mat: THREE.MeshStandardMaterial;
  readonly mesh: THREE.Mesh;
  readonly grid: THREE.LineSegments;
  radius = 0;
  private gridHalf = 0;
  private gridTextured = false;
  private legacy = false;
  private tileM = 2;
  private readonly o: Required<PreviewGroundOptions>;
  private readonly u = { uR: { value: 1 }, uFadeStart: { value: 0.75 }, uFadeOn: { value: 1 }, uHaze: { value: new THREE.Vector3() } };
  private horizon = new THREE.Color();
  private groundAvg = new THREE.Color();
  private avgOf: string | null | undefined = undefined;
  private readonly gridMat: THREE.LineBasicMaterial;
  private readonly tmpBox = new THREE.Box3();
  private readonly tmpSize = new THREE.Vector3();
  private frame = 0;

  constructor(opts: PreviewGroundOptions) {
    this.o = {
      minR: 3,
      factor: 3,
      fadeStart: 0.75,
      color: 0x1a1a22,
      opacity: 0.85,
      gridOpacity: 0.7,
      gridY: 0.001,
      initialR: 8,
      ...opts,
    };
    this.u.uFadeStart.value = this.o.fadeStart;
    this.mat = new THREE.MeshStandardMaterial({ color: this.o.color, transparent: true, opacity: this.o.opacity, side: THREE.DoubleSide, roughness: 0.95, metalness: 0 });
    patchFade(this.mat, 'xy', this.u, true);
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mat);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.receiveShadow = true;
    // Grid fix: both are transparent and almost co-planar, so three's back-to-front sort could draw the
    // depth-writing disc after the grid and hide it. Disc first + pushed back in depth; grid after, no depth write.
    this.mesh.renderOrder = 0;
    this.mat.polygonOffset = true;
    this.mat.polygonOffsetFactor = 1;
    this.mat.polygonOffsetUnits = 1;
    this.group.add(this.mesh);
    this.gridMat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: this.o.gridOpacity, toneMapped: false, depthWrite: false, depthTest: true });
    patchFade(this.gridMat, 'xz', this.u, false);
    this.horizon.setHex(this.o.color, THREE.LinearSRGBColorSpace);
    this.grid = new THREE.LineSegments(new THREE.BufferGeometry(), this.gridMat);
    this.grid.position.y = this.o.gridY;
    this.grid.renderOrder = 1;
    this.group.add(this.grid);
    this.setRadius(this.o.initialR);
  }

  /** Disc radius (m). gridHalf defaults to the radius (grid clipped/faded to the disc). */
  setRadius(r: number, gridHalf = r) {
    if (Math.abs(r - this.radius) < 1e-4 && Math.abs(gridHalf - this.gridHalf) < 1e-4) return;
    this.radius = r;
    this.gridHalf = gridHalf;
    this.u.uR.value = r;
    this.mesh.geometry.dispose();
    this.mesh.geometry = new THREE.CircleGeometry(r, 128);
    this.grid.geometry.dispose();
    this.grid.geometry = this.buildGrid(gridHalf);
    this.applyTile();
  }

  private buildGrid(half: number) {
    const cell = this.o.cell;
    const n = Math.max(1, Math.ceil(half / cell - 1e-6));
    const ext = n * cell;
    const pos: number[] = [];
    const col: number[] = [];
    const pal = this.legacy ? GRID_LEGACY : this.gridTextured ? GRID_TEXTURED : GRID_PLAIN;
    const major = new THREE.Color(pal.major);
    const minor = new THREE.Color(pal.minor);
    for (let i = -n; i <= n; i++) {
      const v = i * cell;
      const c = i === 0 ? major : minor;
      pos.push(-ext, 0, v, ext, 0, v, v, 0, -ext, v, 0, ext);
      for (let k = 0; k < 4; k++) col.push(c.r, c.g, c.b);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    return g;
  }

  /** Ground texture tile size in metres; UVs stay world-anchored whatever the radius. */
  setTile(tileM: number) {
    this.tileM = Math.max(0.1, tileM);
    this.applyTile();
  }

  /** Horizon colour (sRGB hex) of the current view look; the rim haze blends a little toward it. */
  setHorizon(hex: number) {
    this.horizon.setHex(hex, THREE.LinearSRGBColorSpace); // keep raw sRGB components
    this.updateHaze();
  }

  /** Haze = ground average colour (texture average, or the plain disc colour) mixed toward the horizon. */
  private updateHaze() {
    const map = this.mat.map;
    const id = map ? map.uuid : null;
    if (id !== this.avgOf) {
      const avg = map ? averageColor(map) : null;
      if (avg || !map) {
        this.avgOf = id;
        if (avg) this.groundAvg.copy(avg);
        else this.groundAvg.setHex(this.o.color, THREE.LinearSRGBColorSpace);
      }
    }
    const h = this.groundAvg.clone().lerp(this.horizon, HAZE_HORIZON_MIX);
    this.u.uHaze.value.set(h.r, h.g, h.b);
  }

  applyTile() {
    this.updateHaze();
    const map = this.mat.map;
    if (Boolean(map) !== this.gridTextured) {
      this.gridTextured = Boolean(map);
      this.grid.geometry.dispose();
      this.grid.geometry = this.buildGrid(this.gridHalf);
    }
    if (!map) return;
    const rep = (2 * this.radius) / this.tileM;
    map.repeat.set(rep, rep);
    const off = -this.radius / this.tileM;
    map.offset.set(off - Math.floor(off), off - Math.floor(off));
  }

  /** Radius for an asset of the given size (m). */
  radiusFor(height: number, width: number) {
    const m = Math.max(height, width);
    return Math.max(this.o.minR, this.o.factor * (Number.isFinite(m) ? m : 0));
  }

  /** Fit the disc to an object's bounding box (no-op when empty). Rounded to 0.1 m to avoid churn. */
  fitTo(obj: THREE.Object3D | null) {
    if (!obj) return;
    this.tmpBox.setFromObject(obj);
    if (this.tmpBox.isEmpty()) return;
    const s = this.tmpBox.getSize(this.tmpSize);
    const r = Math.round(this.radiusFor(s.y, Math.max(s.x, s.z)) * 10) / 10;
    if (this.u.uFadeOn.value > 0.5) this.setRadius(r);
  }

  /** Call every animation frame; re-fits every few frames so live proxies / LOD swaps follow. */
  track(obj: THREE.Object3D | null, every = 10) {
    if (this.frame++ % every === 0) this.fitTo(obj);
  }

  /** Render once with a fixed legacy layout (no fade), e.g. neutral thumbnails; restores afterwards. */
  withLegacy(discR: number, gridHalf: number, fn: () => void) {
    const r = this.radius;
    const gh = this.gridHalf;
    this.u.uFadeOn.value = 0;
    this.legacy = true;
    this.gridMat.opacity = 0.55;
    this.setRadius(discR, gridHalf);
    try {
      fn();
    } finally {
      this.u.uFadeOn.value = 1;
      this.legacy = false;
      this.gridMat.opacity = this.o.gridOpacity;
      this.setRadius(r, gh);
    }
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.grid.geometry.dispose();
    this.mat.map?.dispose();
    this.mat.dispose();
    this.gridMat.dispose();
  }
}
