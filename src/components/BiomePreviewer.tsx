import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { BiomeSlot } from '../lib/biomes';
import { TILE_SIZE_MAX, TILE_SIZE_MIN, TILE_SIZE_STEP, clampTileSizeMeters, defaultTileSizeMeters, detailSizeForMeters, previewTileMeters, slotTileSizeMeters } from '../lib/biomeTiles';
import type { TextureSetInfo } from '../types/api';
import { loadTextureFile } from '../lib/loadPbrMaps';
import {
  PREVIEW_LAYERS,
  TERRAIN_PRESETS,
  computeLayerWeights,
  mapBiomeSlotsToLayers,
  sampleTerrainHeight,
  type LayerAssignment,
  type PreviewLayerId,
  type TerrainPresetId,
} from '../lib/biomePreview';

type Props = {
  collectionId: string;
  collectionName: string;
  slots: BiomeSlot[];
  setById: Map<string, TextureSetInfo>;
  onSetTileSize?: (slotId: string, meters: number) => void;
  onApplyTileSize?: (meters: number) => void;
};

const WORLD_SIZE = 64;
const GRID_SEG = 120;

const LAYOUT_STORAGE_KEY = 'timberline.biomePreview.layout.v1';
const COMPACT_HEIGHT_PX = 320;
const TALL_HEIGHT_VH = 62;
const MIN_INLINE_HEIGHT_PX = 240;
const MAX_INLINE_HEIGHT_VH = 0.85;
const DEFAULT_EXPOSURE = 1.15;

type SizeMode = 'compact' | 'tall' | 'custom';
type PreviewLayout = { mode: SizeMode; heightPx?: number };

type SceneCtx = {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  terrainMesh: THREE.Mesh;
  skirtMesh: THREE.Mesh;
  waterMesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  fallbacks: Record<PreviewLayerId, THREE.DataTexture>;
  texCache: Map<string, THREE.Texture>;
  raf: number;
  ro: ResizeObserver | null;
};

function readLayout(): PreviewLayout {
  try {
    const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return { mode: 'compact' };
    const parsed = JSON.parse(raw) as PreviewLayout;
    if (parsed.mode === 'tall') return { mode: 'tall' };
    if (parsed.mode === 'custom' && typeof parsed.heightPx === 'number' && Number.isFinite(parsed.heightPx)) {
      return { mode: 'custom', heightPx: parsed.heightPx };
    }
    return { mode: 'compact' };
  } catch {
    return { mode: 'compact' };
  }
}

function persistLayout(layout: PreviewLayout) {
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // private mode / quota — layout still works for this session
  }
}

function clampInlineHeight(px: number): number {
  const max = Math.round(window.innerHeight * MAX_INLINE_HEIGHT_VH);
  return Math.min(max, Math.max(MIN_INLINE_HEIGHT_PX, Math.round(px)));
}

function heightCssForLayout(layout: PreviewLayout): string {
  if (layout.mode === 'tall') return `${TALL_HEIGHT_VH}vh`;
  if (layout.mode === 'custom' && typeof layout.heightPx === 'number') {
    return `${clampInlineHeight(layout.heightPx)}px`;
  }
  if (typeof window !== 'undefined' && window.innerHeight <= 860) return '200px';
  return `${COMPACT_HEIGHT_PX}px`;
}

function syncRendererSize(
  renderer: THREE.WebGLRenderer,
  camera: THREE.PerspectiveCamera,
  el: HTMLElement,
) {
  const w = el.clientWidth;
  const h = el.clientHeight;
  if (w > 10 && h > 10) {
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h, true);
  }
}

function observeHost(ctx: SceneCtx, el: HTMLElement) {
  ctx.ro?.disconnect();
  const ro = new ResizeObserver(() => {
    const host = ctx.renderer.domElement.parentElement;
    if (host) syncRendererSize(ctx.renderer, ctx.camera, host);
  });
  ro.observe(el);
  ctx.ro = ro;
  syncRendererSize(ctx.renderer, ctx.camera, el);
}

const VERT_SHADER = /* glsl */ `
attribute vec4 aW0;
attribute vec2 aW1;
varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec4 vW0;
varying vec2 vW1;

void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vWorldNormal = normalize(mat3(modelMatrix) * normal);
  vW0 = aW0;
  vW1 = aW1;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const FRAG_SHADER = /* glsl */ `
precision highp float;

uniform sampler2D uTex0;
uniform sampler2D uTex1;
uniform sampler2D uTex2;
uniform sampler2D uTex3;
uniform sampler2D uTex4;
uniform sampler2D uTex5;
uniform vec4 uTileA;
uniform vec2 uTileB;
uniform float uTileMul;
uniform vec3 uSunDir;
uniform float uExposure;

varying vec3 vWorldPos;
varying vec3 vWorldNormal;
varying vec4 vW0;
varying vec2 vW1;

vec3 sampleTriplanar(sampler2D tex, vec3 pos, vec3 nrm, float scale) {
  vec3 w = pow(abs(nrm), vec3(4.0));
  w /= max(w.x + w.y + w.z, 0.0001);
  vec3 tx = texture2D(tex, pos.zy / scale).rgb;
  vec3 ty = texture2D(tex, pos.xz / scale).rgb;
  vec3 tz = texture2D(tex, pos.xy / scale).rgb;
  return tx * w.x + ty * w.y + tz * w.z;
}

float tileOf(float meters) {
  return max(meters * max(uTileMul, 0.05), 1.0);
}

void main() {
  vec3 n = normalize(vWorldNormal);

  vec3 c0 = texture2D(uTex0, vWorldPos.xz / tileOf(uTileA.x)).rgb;
  vec3 c1 = texture2D(uTex1, vWorldPos.xz / tileOf(uTileA.y)).rgb;
  vec3 c2 = texture2D(uTex2, vWorldPos.xz / tileOf(uTileA.z)).rgb;
  vec3 c3 = sampleTriplanar(uTex3, vWorldPos, n, tileOf(uTileA.w));
  vec3 c4 = sampleTriplanar(uTex4, vWorldPos, n, tileOf(uTileB.x));
  vec3 c5 = texture2D(uTex5, vWorldPos.xz / tileOf(uTileB.y)).rgb;

  vec3 albedo =
    c0 * vW0.x +
    c1 * vW0.y +
    c2 * vW0.z +
    c3 * vW0.w +
    c4 * vW1.x +
    c5 * vW1.y;

  vec3 sunDir = normalize(uSunDir);
  float ndl = max(dot(n, sunDir), 0.0);
  float hemi = n.y * 0.5 + 0.5;
  vec3 skyCol = vec3(0.56, 0.64, 0.74);
  vec3 gndCol = vec3(0.24, 0.22, 0.20);
  vec3 ambient = mix(gndCol, skyCol, hemi) * 0.55;
  vec3 sunCol = vec3(1.02, 0.98, 0.90) * ndl * 0.82;
  // Subtle valley darkening for relief readability
  float elevAO = clamp(0.76 + (vWorldPos.y + 3.0) * 0.015, 0.72, 1.04);
  vec3 lit = albedo * (ambient + sunCol) * elevAO * uExposure;
  gl_FragColor = vec4(lit, 1.0);
}
`;

function makeSolidTexture(rgb: [number, number, number]): THREE.DataTexture {
  const data = new Uint8Array([rgb[0], rgb[1], rgb[2], 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

function buildTerrainGeometry(
  preset: TerrainPresetId,
  snowlineM: number,
  softness: number,
  hasWater: boolean,
  hasAlpine: boolean,
): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(WORLD_SIZE, WORLD_SIZE, GRID_SEG, GRID_SEG);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const count = pos.count;

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const nx = x / (WORLD_SIZE * 0.5);
    const nz = z / (WORLD_SIZE * 0.5);
    const h = sampleTerrainHeight(nx, nz, preset, 17);
    pos.setY(i, h);
  }
  geo.computeVertexNormals();

  const nrm = geo.attributes.normal as THREE.BufferAttribute;
  const w0 = new Float32Array(count * 4);
  const w1 = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ny = Math.min(1, Math.max(-1, nrm.getY(i)));
    const slopeDeg = (Math.acos(Math.max(0, ny)) * 180) / Math.PI;
    const weights = computeLayerWeights(
      y,
      slopeDeg,
      x / (WORLD_SIZE * 0.5),
      z / (WORLD_SIZE * 0.5),
      { snowlineM, softness, hasWater, hasAlpine },
      17,
    );
    w0[i * 4] = weights.plains;
    w0[i * 4 + 1] = weights.forest;
    w0[i * 4 + 2] = weights.shore;
    w0[i * 4 + 3] = weights.talus;
    w1[i * 2] = weights.cliff;
    w1[i * 2 + 1] = weights.alpine;
  }

  geo.setAttribute('aW0', new THREE.BufferAttribute(w0, 4));
  geo.setAttribute('aW1', new THREE.BufferAttribute(w1, 2));
  geo.computeBoundingSphere();
  return geo;
}

function buildSkirtGeometry(preset: TerrainPresetId): THREE.BufferGeometry {
  const half = WORLD_SIZE * 0.5;
  const baseY = -5.5;
  const verts: number[] = [];
  const pushEdge = (ax: number, az: number, bx: number, bz: number) => {
    const ha = sampleTerrainHeight(ax / half, az / half, preset, 17);
    const hb = sampleTerrainHeight(bx / half, bz / half, preset, 17);
    verts.push(ax, ha, az, bx, hb, bz, ax, baseY, az);
    verts.push(bx, hb, bz, bx, baseY, bz, ax, baseY, az);
  };
  for (let i = 0; i < GRID_SEG; i++) {
    const t0 = -half + (WORLD_SIZE * i) / GRID_SEG;
    const t1 = -half + (WORLD_SIZE * (i + 1)) / GRID_SEG;
    pushEdge(t0, half, t1, half);
    pushEdge(t1, -half, t0, -half);
    pushEdge(-half, t1, -half, t0);
    pushEdge(half, t0, half, t1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.computeVertexNormals();
  return geo;
}

function LayerTileField({ slot, disabled, onCommit, onLive }: { slot: BiomeSlot; disabled?: boolean; onCommit?: (slotId: string, meters: number) => void; onLive?: (slotId: string, meters: number) => void }) {
  const resolved = slotTileSizeMeters(slot);
  const roleDefault = defaultTileSizeMeters(slot.role);
  const [meters, setMeters] = useState(resolved);
  const metersRef = useRef(resolved);
  const dragRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const commitRef = useRef(onCommit);
  const liveRef = useRef(onLive);
  const resolvedRef = useRef(resolved);
  commitRef.current = onCommit;
  liveRef.current = onLive;
  resolvedRef.current = resolved;

  useEffect(() => {
    if (dragRef.current) return;
    metersRef.current = resolved;
    setMeters(resolved);
  }, [resolved, slot.id]);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const remember = (raw: unknown) => {
    const next = clampTileSizeMeters(raw, slot.role);
    metersRef.current = next;
    setMeters(next);
    liveRef.current?.(slot.id, next);
    return next;
  };

  const flush = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const next = metersRef.current;
    if (next !== resolvedRef.current) commitRef.current?.(slot.id, next);
  };

  const onRange = (raw: unknown) => {
    remember(raw);
    if (timerRef.current) return;
    const handle = setTimeout(() => {
      timerRef.current = null;
      const next = metersRef.current;
      if (next !== resolvedRef.current) commitRef.current?.(slot.id, next);
    }, 90);
    timerRef.current = handle;
    const maybe = handle as { unref?: () => void };
    if (typeof maybe.unref === 'function') maybe.unref();
  };

  const restoreDefault = () => {
    if (disabled) return;
    dragRef.current = false;
    remember(roleDefault);
    flush();
  };

  const detail = `detailSize 1/${meters}`;
  return (
    <div className="biome-preview-tile">
      <div className="biome-preview-tile-top">
        <span className="biome-preview-tile-label">Tile size</span>
        <output
          className="biome-preview-tile-value"
          aria-live="polite"
          title="Double-click to restore the role default"
          onDoubleClick={restoreDefault}
        >
          {meters} m
        </output>
      </div>
      <div className="biome-preview-tile-row">
        <input
          type="range"
          min={TILE_SIZE_MIN}
          max={TILE_SIZE_MAX}
          step={TILE_SIZE_STEP}
          aria-label={`Tile size for ${slot.label}`}
          aria-valuemin={TILE_SIZE_MIN}
          aria-valuemax={TILE_SIZE_MAX}
          aria-valuenow={meters}
          aria-valuetext={`${meters} m, ${detail}`}
          title={`Double-click to restore ${roleDefault} m`}
          value={meters}
          disabled={disabled}
          onChange={(e) => onRange(e.target.value)}
          onPointerDown={() => { dragRef.current = true; }}
          onPointerUp={() => { dragRef.current = false; flush(); }}
          onPointerCancel={() => { dragRef.current = false; flush(); }}
          onKeyUp={flush}
          onBlur={() => { dragRef.current = false; flush(); }}
          onDoubleClick={(e) => { e.preventDefault(); restoreDefault(); }}
        />
        <button
          type="button"
          className="biome-preview-tile-reset"
          aria-label={`Reset tile size for ${slot.label}`}
          title={`Reset to ${roleDefault} m`}
          disabled={disabled || meters === roleDefault}
          onClick={restoreDefault}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3.2 8a4.8 4.8 0 1 0 1.15-3.15" />
            <path d="M3.1 2.8v3.3h3.3" />
          </svg>
        </button>
      </div>
      <span className="biome-preview-tile-detail" title={`Transport Fever 3 detailSize = 1 / ${meters}`}>{detail}</span>
    </div>
  );
}

export { LayerTileField };

export default function BiomePreviewer({ collectionId, collectionName, slots, setById, onSetTileSize, onApplyTileSize }: Props) {
  const inlineMountRef = useRef<HTMLDivElement | null>(null);
  const overlayMountRef = useRef<HTMLDivElement | null>(null);
  const fullBtnRef = useRef<HTMLButtonElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const dragRef = useRef<{ startY: number; startH: number } | null>(null);
  const sceneRef = useRef<SceneCtx | null>(null);
  const liveTileRef = useRef<Record<string, number>>({});
  const tileRafRef = useRef<number | null>(null);
  const applyTilesRef = useRef<() => void>(() => {});

  const [preset, setPreset] = useState<TerrainPresetId>('diorama');
  const [tileMul, setTileMul] = useState(1);
  const [applyMeters, setApplyMeters] = useState(16);
  const [snowlineM, setSnowlineM] = useState(19);
  const [softness, setSoftness] = useState(0.5);
  const [sunAzimuth, setSunAzimuth] = useState(38);
  const [exposure, setExposure] = useState(DEFAULT_EXPOSURE);
  const [showWater, setShowWater] = useState(true);
  const [useSourceFallback, setUseSourceFallback] = useState(true);
  const [overrides, setOverrides] = useState<Partial<Record<PreviewLayerId, string | null>>>({});
  const [webglError, setWebglError] = useState<string | null>(null);
  const [loadingCount, setLoadingCount] = useState(0);
  const [layout, setLayout] = useState<PreviewLayout>(() =>
    typeof window === 'undefined' ? { mode: 'compact' } : readLayout(),
  );
  const [expanded, setExpanded] = useState(false);
  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    setOverrides({});
  }, [collectionId]);

  useEffect(() => {
    persistLayout(layout);
  }, [layout]);

  const layers = useMemo(
    () => mapBiomeSlotsToLayers(slots, setById, { useSourceFallback, overrides }),
    [slots, setById, useSourceFallback, overrides],
  );

  const hasAlpineSlot = Boolean(layers.alpine.slotId);

  // Initialize a single Three.js renderer/scene once. The canvas is moved
  // between the inline stage and the full-view overlay — never recreated.
  useEffect(() => {
    const el = inlineMountRef.current;
    if (!el) return;
    if (typeof window === 'undefined' || typeof WebGLRenderingContext === 'undefined') {
      setWebglError('3D preview requires WebGL.');
      return;
    }

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    } catch {
      setWebglError('WebGL context unavailable on this display.');
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = DEFAULT_EXPOSURE;
    renderer.setSize(el.clientWidth || 640, el.clientHeight || COMPACT_HEIGHT_PX, true);
    el.innerHTML = '';
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x161d26);

    const camera = new THREE.PerspectiveCamera(
      40,
      (el.clientWidth || 640) / Math.max(1, el.clientHeight || COMPACT_HEIGHT_PX),
      0.5,
      400,
    );
    camera.position.set(54, 42, 58);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 6, 0);
    controls.minDistance = 20;
    controls.maxDistance = 140;
    controls.maxPolarAngle = Math.PI * 0.47;
    controls.update();

    const fallbacks = {} as Record<PreviewLayerId, THREE.DataTexture>;
    for (const def of PREVIEW_LAYERS) {
      fallbacks[def.id] = makeSolidTexture(def.fallbackRgb);
    }

    const material = new THREE.ShaderMaterial({
      vertexShader: VERT_SHADER,
      fragmentShader: FRAG_SHADER,
      uniforms: {
        uTex0: { value: fallbacks.plains },
        uTex1: { value: fallbacks.forest },
        uTex2: { value: fallbacks.shore },
        uTex3: { value: fallbacks.talus },
        uTex4: { value: fallbacks.cliff },
        uTex5: { value: fallbacks.alpine },
        uTileA: { value: new THREE.Vector4(16, 16, 12, 12) },
        uTileB: { value: new THREE.Vector2(24, 16) },
        uTileMul: { value: 1 },
        uSunDir: { value: new THREE.Vector3(0.6, 0.72, 0.45).normalize() },
        uExposure: { value: DEFAULT_EXPOSURE },
      },
    });

    const terrainMesh = new THREE.Mesh(
      buildTerrainGeometry(preset, snowlineM, softness, showWater, hasAlpineSlot),
      material,
    );
    scene.add(terrainMesh);

    const skirtMat = new THREE.MeshStandardMaterial({
      color: 0x1d232b,
      roughness: 0.95,
      metalness: 0.0,
    });
    const skirtMesh = new THREE.Mesh(buildSkirtGeometry(preset), skirtMat);
    scene.add(skirtMesh);

    const waterGeo = new THREE.PlaneGeometry(WORLD_SIZE - 0.1, WORLD_SIZE - 0.1);
    waterGeo.rotateX(-Math.PI / 2);
    const waterMat = new THREE.MeshStandardMaterial({
      color: 0x26546a,
      roughness: 0.22,
      metalness: 0.08,
      transparent: true,
      opacity: 0.74,
    });
    const waterMesh = new THREE.Mesh(waterGeo, waterMat);
    waterMesh.position.y = 0.05;
    waterMesh.visible = showWater;
    scene.add(waterMesh);

    const amb = new THREE.HemisphereLight(0xa8c4e0, 0x2a2824, 0.9);
    const sun = new THREE.DirectionalLight(0xfff5e4, 1.2);
    sun.position.set(40, 55, 30);
    scene.add(amb, sun);

    const texCache = new Map<string, THREE.Texture>();
    let raf = 0;
    const animate = () => {
      raf = requestAnimationFrame(animate);
      controls.update();
      renderer.render(scene, camera);
    };
    animate();

    const ctx: SceneCtx = {
      renderer,
      scene,
      camera,
      controls,
      terrainMesh,
      skirtMesh,
      waterMesh,
      material,
      fallbacks,
      texCache,
      raf,
      ro: null,
    };
    observeHost(ctx, el);
    sceneRef.current = ctx;

    return () => {
      cancelAnimationFrame(raf);
      ctx.ro?.disconnect();
      controls.dispose();
      terrainMesh.geometry.dispose();
      skirtMesh.geometry.dispose();
      waterMesh.geometry.dispose();
      material.dispose();
      skirtMat.dispose();
      waterMat.dispose();
      Object.values(fallbacks).forEach((t) => t.dispose());
      texCache.forEach((t) => t.dispose());
      texCache.clear();
      renderer.dispose();
      renderer.domElement.remove();
      sceneRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Move the one canvas between the inline host and the full-view overlay.
  useLayoutEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const target = expanded ? overlayMountRef.current : inlineMountRef.current;
    if (!target) return;
    if (ctx.renderer.domElement.parentElement !== target) {
      target.appendChild(ctx.renderer.domElement);
    }
    observeHost(ctx, target);
  }, [expanded]);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeExpanded();
      }
    };
    window.addEventListener('keydown', onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeBtnRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [expanded]);

  // Rebuild terrain geometry when relief/blend settings change
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const oldTerrain = ctx.terrainMesh.geometry;
    ctx.terrainMesh.geometry = buildTerrainGeometry(preset, snowlineM, softness, showWater, hasAlpineSlot);
    oldTerrain.dispose();

    const oldSkirt = ctx.skirtMesh.geometry;
    ctx.skirtMesh.geometry = buildSkirtGeometry(preset);
    oldSkirt.dispose();

    ctx.waterMesh.visible = showWater;
  }, [preset, snowlineM, softness, showWater, hasAlpineSlot]);

  applyTilesRef.current = () => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const meters = PREVIEW_LAYERS.map((def) => {
      const assign = layers[def.id];
      const slot = assign.slotId ? slots.find((s) => s.id === assign.slotId) : undefined;
      const live = slot ? liveTileRef.current[slot.id] : undefined;
      return previewTileMeters(slot, live, applyMeters);
    });
    const [m0, m1, m2, m3, m4, m5] = meters;
    ctx.material.uniforms.uTileA.value.set(m0, m1, m2, m3);
    ctx.material.uniforms.uTileB.value.set(m4, m5);
    ctx.material.uniforms.uTileMul.value = tileMul;
    const rad = (sunAzimuth * Math.PI) / 180;
    ctx.material.uniforms.uSunDir.value
      .set(Math.cos(rad) * 0.72, 0.72, Math.sin(rad) * 0.72)
      .normalize();
  };

  const onLiveTile = (slotId: string, meters: number) => {
    liveTileRef.current = { ...liveTileRef.current, [slotId]: meters };
    if (tileRafRef.current != null) return;
    const run = () => {
      tileRafRef.current = null;
      applyTilesRef.current();
    };
    if (typeof requestAnimationFrame === 'function') tileRafRef.current = requestAnimationFrame(run);
    else {
      const handle = setTimeout(run, 16);
      tileRafRef.current = handle as unknown as number;
      const maybe = handle as { unref?: () => void };
      if (typeof maybe.unref === 'function') maybe.unref();
    }
  };

  // Shader uniforms follow the sliders. A drag writes on the next frame;
  // once the saved slot matches, the live override drops.
  useEffect(() => {
    const next = { ...liveTileRef.current };
    let changed = false;
    for (const id of Object.keys(next)) {
      const slot = slots.find((s) => s.id === id);
      if (!slot || slotTileSizeMeters(slot) === next[id]) {
        delete next[id];
        changed = true;
      }
    }
    if (changed) liveTileRef.current = next;
    applyTilesRef.current();
  }, [slots, layers, applyMeters, tileMul, sunAzimuth]);

  useEffect(() => () => {
    if (tileRafRef.current != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(tileRafRef.current);
  }, []);

  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    ctx.material.uniforms.uExposure.value = exposure;
    ctx.renderer.toneMappingExposure = exposure;
  }, [exposure]);

  // Load and bind assigned layer textures
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    let cancelled = false;
    const api = window.rockStudio;
    const maxAniso = ctx.renderer.capabilities.getMaxAnisotropy();

    const uniformNames: Record<PreviewLayerId, string> = {
      plains: 'uTex0',
      forest: 'uTex1',
      shore: 'uTex2',
      talus: 'uTex3',
      cliff: 'uTex4',
      alpine: 'uTex5',
    };

    const toLoad: Array<{ id: PreviewLayerId; path: string }> = [];
    for (const def of PREVIEW_LAYERS) {
      const assign = layers[def.id];
      const uName = uniformNames[def.id];
      if (!assign.texturePath) {
        ctx.material.uniforms[uName].value = ctx.fallbacks[def.id];
      } else if (ctx.texCache.has(assign.texturePath)) {
        ctx.material.uniforms[uName].value = ctx.texCache.get(assign.texturePath)!;
      } else {
        ctx.material.uniforms[uName].value = ctx.fallbacks[def.id];
        toLoad.push({ id: def.id, path: assign.texturePath });
      }
    }

    if (!toLoad.length || !api) {
      setLoadingCount(0);
      return;
    }

    setLoadingCount(toLoad.length);
    let remaining = toLoad.length;
    toLoad.forEach(({ id, path }) => {
      void loadTextureFile(api, path, THREE.SRGBColorSpace)
        .then((tex) => {
          if (cancelled || !sceneRef.current) {
            tex?.dispose();
            return;
          }
          if (tex) {
            tex.wrapS = THREE.RepeatWrapping;
            tex.wrapT = THREE.RepeatWrapping;
            tex.anisotropy = Math.min(8, maxAniso);
            tex.needsUpdate = true;
            sceneRef.current.texCache.set(path, tex);
            sceneRef.current.material.uniforms[uniformNames[id]].value = tex;
          }
        })
        .catch(() => {
          // Keep fallback swatch on unreadable file
        })
        .finally(() => {
          remaining -= 1;
          if (!cancelled) setLoadingCount(Math.max(0, remaining));
        });
    });

    return () => {
      cancelled = true;
    };
  }, [layers]);

  const resetCamera = () => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    ctx.camera.position.set(54, 42, 58);
    ctx.controls.target.set(0, 6, 0);
    ctx.controls.update();
  };

  const closeExpanded = () => {
    setExpanded(false);
    requestAnimationFrame(() => fullBtnRef.current?.focus());
  };

  const onResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const stage = e.currentTarget.parentElement;
    if (!stage) return;
    const startH = stage.getBoundingClientRect().height;
    dragRef.current = { startY: e.clientY, startH };
    setResizing(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onResizePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const next = clampInlineHeight(dragRef.current.startH + (e.clientY - dragRef.current.startY));
    setLayout({ mode: 'custom', heightPx: next });
  };

  const onResizePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    setResizing(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // already released
    }
  };

  const renderControls = (opts: { includeSize: boolean; includeClose: boolean }) => (
    <div className="biome-preview-controls">
      {opts.includeSize && (
        <div className="biome-preview-size" role="group" aria-label="Preview size">
          <button
            type="button"
            className={layout.mode === 'compact' ? 'active' : undefined}
            aria-pressed={layout.mode === 'compact'}
            onClick={() => setLayout({ mode: 'compact' })}
          >
            Compact
          </button>
          <button
            type="button"
            className={layout.mode === 'tall' ? 'active' : undefined}
            aria-pressed={layout.mode === 'tall'}
            onClick={() => setLayout({ mode: 'tall' })}
          >
            Tall
          </button>
          <button
            type="button"
            ref={fullBtnRef}
            aria-expanded={expanded}
            aria-haspopup="dialog"
            onClick={() => setExpanded(true)}
          >
            Full view
          </button>
        </div>
      )}
      <button type="button" className="ghost" onClick={resetCamera}>
        Reset view
      </button>
      <details className="biome-preview-look">
        <summary>Look</summary>
        <div className="biome-preview-look-body">
      <label>
        Relief
        <select
          aria-label="Terrain relief preset"
          value={preset}
          onChange={(e) => setPreset(e.target.value as TerrainPresetId)}
        >
          {TERRAIN_PRESETS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <label title="Preview-only multiplier. Each layer still uses its own tile size.">
        Scale ×{tileMul.toFixed(2)}
        <input
          type="range"
          min={0.5}
          max={2}
          step={0.05}
          aria-label="Preview tile scale"
          value={tileMul}
          onChange={(e) => setTileMul(Number(e.target.value))}
        />
      </label>
      <label className="biome-preview-all" title={`Writes this tile size onto every slot in the collection. Placeholder layers use it until a slot is mapped. Transport Fever 3 detailSize ${detailSizeForMeters(applyMeters).formula}.`}>
        All
        <input
          type="range"
          min={TILE_SIZE_MIN}
          max={TILE_SIZE_MAX}
          step={TILE_SIZE_STEP}
          aria-label="Tile size for all slots"
          aria-valuemin={TILE_SIZE_MIN}
          aria-valuemax={TILE_SIZE_MAX}
          aria-valuenow={applyMeters}
          aria-valuetext={`${applyMeters} m, detailSize 1/${applyMeters}`}
          value={applyMeters}
          onChange={(e) => setApplyMeters(clampTileSizeMeters(e.target.value))}
        />
        <span className="biome-preview-all-value">{applyMeters} m</span>
      </label>
      <button
        type="button"
        className="ghost"
        disabled={!onApplyTileSize}
        onClick={() => onApplyTileSize?.(clampTileSizeMeters(applyMeters))}
      >
        Apply to all
      </button>
      <label>
        Snow {snowlineM}m
        <input
          type="range"
          min={12}
          max={28}
          step={1}
          value={snowlineM}
          onChange={(e) => setSnowlineM(Number(e.target.value))}
          disabled={!hasAlpineSlot}
        />
      </label>
      <label>
        Blend
        <input
          type="range"
          min={0.15}
          max={1}
          step={0.05}
          value={softness}
          onChange={(e) => setSoftness(Number(e.target.value))}
        />
      </label>
      <label>
        Sun
        <input
          type="range"
          min={0}
          max={360}
          step={5}
          value={sunAzimuth}
          onChange={(e) => setSunAzimuth(Number(e.target.value))}
        />
      </label>
      <label>
        Exposure {exposure.toFixed(2)}
        <input
          type="range"
          min={0.6}
          max={2}
          step={0.05}
          value={exposure}
          aria-label="Preview exposure"
          onChange={(e) => setExposure(Number(e.target.value))}
        />
      </label>
      <label className="biome-preview-check">
        <input
          type="checkbox"
          checked={showWater}
          onChange={(e) => setShowWater(e.target.checked)}
        />
        Water
      </label>
      <label className="biome-preview-check">
        <input
          type="checkbox"
          checked={useSourceFallback}
          onChange={(e) => setUseSourceFallback(e.target.checked)}
        />
        Source fallback
      </label>
        </div>
      </details>
      {opts.includeClose && (
        <button
          type="button"
          ref={closeBtnRef}
          className="biome-preview-close"
          aria-label="Close full preview"
          onClick={closeExpanded}
        >
          Close
        </button>
      )}
    </div>
  );

  const renderLegend = () => (
    <div className="biome-preview-legend">
      {PREVIEW_LAYERS.map((def) => {
        const item: LayerAssignment = layers[def.id];
        const swatch = `rgb(${def.fallbackRgb[0]}, ${def.fallbackRgb[1]}, ${def.fallbackRgb[2]})`;
        const selectVal =
          overrides[def.id] === null
            ? '__none__'
            : overrides[def.id] ?? item.slotId ?? '__none__';
        return (
          <div key={def.id} className="biome-preview-layer" title={def.hint}>
            <div className="biome-preview-layer-head">
              <span className="biome-preview-swatch" style={{ background: swatch }} />
              <strong>{def.label}</strong>
              <span className={`biome-preview-tag ${item.sourceKind}`}>
                {item.sourceKind === 'candidate'
                  ? 'Candidate'
                  : item.sourceKind === 'source'
                    ? 'Source'
                    : 'Placeholder'}
              </span>
            </div>
            <select
              aria-label={`${def.label} texture slot`}
              value={selectVal}
              onChange={(e) => {
                const val = e.target.value;
                setOverrides((prev) => ({
                  ...prev,
                  [def.id]: val === '__none__' ? null : val,
                }));
              }}
            >
              <option value="__none__">— Placeholder colour —</option>
              {slots.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label} ({s.role})
                </option>
              ))}
            </select>
            {item.slotId && (() => {
              const slot = slots.find((s) => s.id === item.slotId);
              if (!slot) return null;
              return (
                <LayerTileField
                  slot={slot}
                  disabled={!onSetTileSize || slot.scope === 'inventory'}
                  onCommit={onSetTileSize}
                  onLive={onLiveTile}
                />
              );
            })()}
          </div>
        );
      })}
    </div>
  );

  const loadingBadge =
    loadingCount > 0 ? (
      <div className="biome-preview-loading">Loading {loadingCount} texture(s)…</div>
    ) : null;

  const overlay =
    typeof document !== 'undefined'
      ? createPortal(
          <div
            className="biome-preview-overlay"
            hidden={!expanded}
            role="presentation"
            onClick={closeExpanded}
          >
            <div
              className="biome-preview-overlay-dialog"
              role="dialog"
              aria-modal={expanded}
              aria-label={`3D biome preview for ${collectionName}`}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="biome-preview-bar">
                <div className="biome-preview-title">
                  <strong>3D Biome Preview</strong>
                  <span>Blend preview. Not the TF3 climate mask.</span>
                </div>
                {renderControls({ includeSize: false, includeClose: true })}
              </div>
              <div className="biome-preview-stage biome-preview-stage-full">
                {webglError ? (
                  <div className="biome-preview-fallback">{webglError}</div>
                ) : (
                  <div ref={overlayMountRef} className="biome-preview-canvas" />
                )}
                {loadingBadge}
              </div>
              {renderLegend()}
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <section
      className={`biome-previewer${resizing ? ' is-resizing' : ''}`}
      aria-label={`3D biome preview for ${collectionName}`}
    >
      <div className="biome-preview-bar">
        <div className="biome-preview-title">
          <strong>3D Biome Preview</strong>
          <span>Blend preview. Not the TF3 climate mask.</span>
        </div>
        {renderControls({ includeSize: true, includeClose: false })}
      </div>

      <div className="biome-preview-stage" style={{ height: heightCssForLayout(layout) }}>
        {webglError ? (
          <div className="biome-preview-fallback">{webglError}</div>
        ) : (
          <div ref={inlineMountRef} className="biome-preview-canvas" hidden={expanded} />
        )}
        {loadingBadge}
        <div
          className="biome-preview-resize"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize preview height"
          aria-valuemin={MIN_INLINE_HEIGHT_PX}
          aria-valuemax={Math.round((typeof window !== 'undefined' ? window.innerHeight : 1080) * MAX_INLINE_HEIGHT_VH)}
          aria-valuenow={
            layout.mode === 'custom' && typeof layout.heightPx === 'number'
              ? clampInlineHeight(layout.heightPx)
              : undefined
          }
          tabIndex={0}
          onPointerDown={onResizePointerDown}
          onPointerMove={onResizePointerMove}
          onPointerUp={onResizePointerUp}
          onPointerCancel={onResizePointerUp}
        />
      </div>

      {renderLegend()}
      {overlay}
    </section>
  );
}
