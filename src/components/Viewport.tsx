import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { buildProxyRock, outcropDir, proxyKey } from '../lib/proxyRock';
import { prettyRockName } from '../lib/params';
import {
  applyGreyMaterial,
  applyMapsToObject,
  disposeMaps,
  disposeObjectTree,
  loadPbrMaps,
  loadTextureFile,
  type PbrMaps,
} from '../lib/loadPbrMaps';
import type { RockParams, TextureMapping, TextureSlotSource } from '../types/api';
import {
  DEFAULT_MAPPING,
  applyTriplanar,
  ensureTriplanarOnObject,
  updateOverlaysOnObject,
  updateTriplanarOnObject,
} from '../lib/triplanar';
import { defaultStack, type OverlayStack } from '../lib/overlays';
import { decodeImage } from '../lib/textureSetTools';
import ViewMenu from './ViewMenu';
import { PreviewGround } from '../lib/previewGround';
import { LIGHT_PRESETS, SKY_LIGHT, horizonColor, setViewLook, skyGradient, useViewLook, type BgMode, type LightPreset, type ViewLook } from '../lib/viewLook';

type LookCtx = { scene: THREE.Scene; renderer: THREE.WebGLRenderer; hemi: THREE.HemisphereLight; key: THREE.DirectionalLight };
/**
 * Sky + lighting (preview only). null = the original Rocks look (near-black + fog, studio lights); also used for
 * library thumbnails so captures stay neutral whatever the shared viewport setting is.
 */
function applyRockLook(c: LookCtx, look: ViewLook | null) {
  const old = c.scene.background;
  if (old instanceof THREE.Texture) old.dispose();
  if (!look) {
    c.scene.background = new THREE.Color(0x121a24);
    c.scene.fog = new THREE.Fog(0x121a24, 12, 40);
    c.hemi.color.setHex(0xb0c4de);
    c.hemi.groundColor.setHex(0x2a2a32);
    c.hemi.intensity = 0.55;
    c.key.color.setHex(0xffffff);
    c.key.intensity = 1.05;
    c.key.position.set(4, 8, 3);
    c.renderer.toneMappingExposure = 1;
    return;
  }
  const p = LIGHT_PRESETS[look.light];
  const el = (p.sunDeg * Math.PI) / 180;
  const az = Math.atan2(3, 4); // keep the original key direction in plan
  const d = Math.hypot(4, 8, 3);
  c.key.position.set(d * Math.cos(el) * Math.cos(az), d * Math.sin(el), d * Math.cos(el) * Math.sin(az));
  c.key.intensity = p.sun;
  c.key.color.setHex(p.sunColor);
  c.hemi.color.setHex(p.sky);
  c.hemi.groundColor.setHex(p.ground);
  c.hemi.intensity = p.hemi;
  c.renderer.toneMappingExposure = p.exposure;
  if (look.bg === 'gradient') {
    c.scene.background = skyGradient();
    c.scene.fog = null;
  } else {
    const col = look.bg === 'sky' ? SKY_LIGHT : 0x121a24;
    c.scene.background = new THREE.Color(col);
    c.scene.fog = new THREE.Fog(col, 12, 40);
  }
}

export type ViewportProps = {
  /** Floating panel docked top-left (Textures panel). */
  overlay?: ReactNode;
  activeAssetName?: string | null;
  /** Label for the live proxy (current settings); falls back to activeAssetName. */
  displayName?: string | null;
  /** Real name of the texture on the rock (e.g. "Okanagan Gneiss"), for the hint and status sentence. */
  textureName?: string | null;
  params: RockParams;
  /** Absolute path to LOD0 FBX when export exists; null/undefined → proxy. */
  lod0Path?: string | null;
  albPath?: string | null;
  nrmPath?: string | null;
  mgaPath?: string | null;
  albSource?: TextureSlotSource;
  nrmSource?: TextureSlotSource;
  mgaSource?: TextureSlotSource;
  hasExport?: boolean;
  /** Bumps after successful Export so FBX reloads. */
  previewRevision?: number;
  /** Bumps after texture override upload / clear. */
  textureRevision?: number;
  /** Saved params for the active library asset (to detect dirty tweaks). */
  savedParams?: RockParams | null;
  /** Triplanar / UV projection settings (live, no reload). */
  mapping?: TextureMapping;
  /** Per-asset overlay layers + look (live uniforms). */
  overlays?: OverlayStack;
  /** setId → overlay albedo file path. */
  overlayTexPaths?: Record<string, string>;
  onStatus?: (message: string, tone?: 'ok' | 'busy' | 'err' | 'idle') => void;
  /** Badge shown over the view, e.g. "PREVIEW (not exported)". */
  previewBadge?: string | null;
  /** When set (and changed), capture a 256 px PNG after the mesh loads → onThumb. */
  thumbKey?: string | null;
  onThumb?: (png: Uint8Array) => void;
  /** Preview-only ground texture (never exported): albedo path + tile size in metres. */
  groundTexture?: { path: string | null; tileM: number; showGrid?: boolean } | null;
  /** Ground swatch / slider UI shown in the viewport toolbar next to X-ray ground. */
  groundControl?: ReactNode;
};

type LodView = 0 | 1 | 2 | 'compare';
const LOD_IDS = [0, 1, 2] as const;
const lodPathFor = (lod0: string, i: number) => lod0.replace(/_lod0\.fbx$/i, `_lod${i}.fbx`);

function countTris(obj: THREE.Object3D): number {
  let n = 0;
  obj.traverse((o) => {
    const g = (o as THREE.Mesh).geometry as THREE.BufferGeometry | undefined;
    if (!(o as THREE.Mesh).isMesh || !g) return;
    n += g.index ? g.index.count / 3 : (g.attributes.position?.count ?? 0) / 3;
  });
  return Math.round(n);
}

function setWireframe(obj: THREE.Object3D, on: boolean) {
  obj.traverse((o) => {
    const m = (o as THREE.Mesh).material;
    if (!m) return;
    (Array.isArray(m) ? m : [m]).forEach((mm) => {
      if ('wireframe' in mm) {
        (mm as THREE.MeshStandardMaterial).wireframe = on;
        mm.needsUpdate = true;
      }
    });
  });
}

const rockLabelOf = (n: string | null | undefined) => prettyRockName(n) || 'this rock';

function paramsEqual(a: RockParams | null | undefined, b: RockParams): boolean {
  if (!a) return false;
  return proxyKey(a) === proxyKey(b);
}

function asArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  const u8 = data as Uint8Array;
  return u8.buffer.slice(
    u8.byteOffset,
    u8.byteOffset + u8.byteLength,
  ) as ArrayBuffer;
}

export default function Viewport({
  activeAssetName,
  displayName = null,
  textureName = null,
  params,
  lod0Path,
  albPath = null,
  nrmPath = null,
  mgaPath = null,
  albSource = 'none',
  nrmSource = 'none',
  mgaSource = 'none',
  hasExport = false,
  previewRevision = 0,
  textureRevision = 0,
  savedParams = null,
  mapping = DEFAULT_MAPPING,
  overlays,
  overlayTexPaths,
  onStatus,
  previewBadge = null,
  thumbKey = null,
  onThumb,
  overlay,
  groundTexture = null,
  groundControl,
}: ViewportProps) {
  // Read inside the mesh-load effect without re-running it (status text only).
  const textureNameRef = useRef(textureName);
  textureNameRef.current = textureName;
  const previewBadgeRef = useRef(previewBadge);
  previewBadgeRef.current = previewBadge;
  const thumbRef = useRef<{ key: string | null; done: string | null; cb?: (png: Uint8Array) => void }>({ key: null, done: null });
  // Sky / lighting shared with the Trees viewport (preview only; null = original Rocks look).
  const look = useViewLook();
  const lookRef = useRef(look);
  lookRef.current = look;
  useEffect(() => {
    if (sceneRef.current) applyRockLook(sceneRef.current, look);
    sceneRef.current?.ground.setHorizon(horizonColor(look?.bg ?? 'dark', 0x121a24));
  }, [look]);
  const shownLight: LightPreset | '' = look?.light ?? '';
  const shownBg: BgMode | '' = look?.bg ?? '';
  thumbRef.current.key = thumbKey;
  thumbRef.current.cb = onThumb;
  const captureThumb = () => {
    const ctx = sceneRef.current;
    const t = thumbRef.current;
    if (!ctx || !t.key || t.done === t.key || !t.cb) return;
    const key = t.key;
    // two frames so textures/overlays are on the GPU
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const c2 = sceneRef.current;
        if (!c2 || thumbRef.current.key !== key) return;
        // Library thumbnails never show the preview-only ground texture.
        const gMap = c2.groundMat.map;
        const gCol = c2.groundMat.color.getHex();
        if (gMap) {
          c2.groundMat.map = null;
          c2.groundMat.color.setHex(0x1a1a22);
          c2.groundMat.needsUpdate = true;
        }
        // ...and always use the neutral Rocks look, not the shared preview sky/lighting.
        if (lookRef.current) applyRockLook(c2, null);
        // Thumbnails keep the original fixed layout (8 m disc, 8 m grid, no fade).
        c2.ground.withLegacy(8, 4, () => c2.renderer.render(c2.scene, c2.camera));
        if (lookRef.current) applyRockLook(c2, lookRef.current);
        if (gMap) {
          c2.groundMat.map = gMap;
          c2.groundMat.color.setHex(gCol);
          c2.groundMat.needsUpdate = true;
        }
        const src = c2.renderer.domElement;
        const S = 256;
        const cv = document.createElement('canvas');
        cv.width = cv.height = S;
        const g = cv.getContext('2d');
        if (!g) return;
        const side = Math.min(src.width, src.height);
        g.drawImage(src, (src.width - side) / 2, (src.height - side) / 2, side, side, 0, 0, S, S);
        cv.toBlob(async (b) => {
          if (!b) return;
          thumbRef.current.done = key;
          thumbRef.current.cb?.(new Uint8Array(await b.arrayBuffer()));
        }, 'image/png');
      }),
    );
  };
  const captureRef = useRef(captureThumb);
  captureRef.current = captureThumb;
  const overlaysRef = useRef<OverlayStack>(overlays ?? defaultStack());
  overlaysRef.current = overlays ?? defaultStack();
  const ovTexCache = useRef(new Map<string, THREE.Texture>());
  const ovPathsRef = useRef<Record<string, string>>({});
  ovPathsRef.current = overlayTexPaths ?? {};
  const seedRef = useRef(params.seed);
  seedRef.current = params.seed;
  const [ovTexTick, setOvTexTick] = useState(0);
  const pushOverlays = () => {
    const ctx = sceneRef.current;
    if (!ctx || !ctx.rockGroup.children.length) return;
    ensureTriplanarOnObject(ctx.rockGroup, mappingRef.current);
    const box = new THREE.Box3().setFromObject(ctx.rockGroup);
    const d = outcropDir(seedRef.current);
    const textures = new Map<string, THREE.Texture>();
    for (const [id, p] of Object.entries(ovPathsRef.current)) {
      const t = ovTexCache.current.get(p);
      if (t) textures.set(id, t);
    }
    updateOverlaysOnObject(ctx.rockGroup, {
      stack: overlaysRef.current,
      textures,
      minY: box.isEmpty() ? 0 : box.min.y,
      maxY: box.isEmpty() ? 1 : box.max.y,
      uphill: [-d.x, -d.y],
    });
  };
  const pushOverlaysRef = useRef(pushOverlays);
  pushOverlaysRef.current = pushOverlays;
  const mappingRef = useRef<TextureMapping>(mapping);
  mappingRef.current = mapping;
  const mountRef = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<'empty' | 'proxy' | 'fbx'>('empty');
  const [hint, setHint] = useState('Save or select a library asset');
  const mapsRef = useRef<PbrMaps | null>(null);
  const [xray, setXray] = useState(false);
  /** Proxy toggle: show the instant proxy even when an exported LOD0 could be shown. */
  const [forceProxy, setForceProxy] = useState(false);
  const fbxAvailable = Boolean((!activeAssetName && hasExport && lod0Path) || (activeAssetName && hasExport && lod0Path && paramsEqual(savedParams, params)));
  const [lodView, setLodView] = useState<LodView>(0);
  const [wire, setWire] = useState(false);
  const wireRef = useRef(wire);
  wireRef.current = wire;
  const [lodTris, setLodTris] = useState<(number | null)[]>([null, null, null]);
  /** Compare mode: world anchors (under each LOD) projected to label positions each frame. */
  const labelAnchors = useRef<THREE.Vector3[]>([]);
  const labelEls = useRef<(HTMLDivElement | null)[]>([]);

  // Scene graph refs (stable across renders)
  const sceneRef = useRef<{
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    rockGroup: THREE.Group;
    animId: number;
    currentMesh: THREE.Object3D | null;
    groundGroup: THREE.Group;
    groundMat: THREE.MeshStandardMaterial;
    grid: THREE.Object3D;
    ground: PreviewGround;
    hemi: THREE.HemisphereLight;
    key: THREE.DirectionalLight;
  } | null>(null);

  // Init three.js once
  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x121a24);
    scene.fog = new THREE.Fog(0x121a24, 12, 40);

    const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 200);
    camera.position.set(2.4, 1.6, 2.8);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(mount.clientWidth, mount.clientHeight);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    mount.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 0.4, 0);
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.minDistance = 0.4;
    controls.maxDistance = 30;

    // Soft lighting
    const hemi = new THREE.HemisphereLight(0xb0c4de, 0x2a2a32, 0.55);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 1.05);
    key.position.set(4, 8, 3);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0x6a7fff, 0.35);
    fill.position.set(-3, 2, -2);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xffe6c8, 0.25);
    rim.position.set(-1, 3, 5);
    scene.add(rim);

    // Ground plane at Y=0 (Three Y-up; FBX imported Y-up)
    // Ground, grid and ring tilt together for the Slope preview
    const groundGroup = new THREE.Group();
    scene.add(groundGroup);
    // Asset-sized, edge-faded disc + grid (src/lib/previewGround.ts); 0.5 m grid cells as before.
    const ground = new PreviewGround({ cell: 0.5, gridY: 0.001, initialR: 8 });
    groundGroup.add(ground.group);
    const groundMat = ground.mat;
    const grid = ground.grid;

    // Accent ring at origin
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.35, 0.38, 48),
      new THREE.MeshBasicMaterial({
        color: 0x5a6b78,
        transparent: true,
        opacity: 0.7,
        side: THREE.DoubleSide,
      }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.002;
    groundGroup.add(ring);

    const rockGroup = new THREE.Group();
    scene.add(rockGroup);

    const onResize = () => {
      if (!mount) return;
      const w = mount.clientWidth;
      const h = mount.clientHeight;
      if (w < 1 || h < 1) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(mount);

    let animId = 0;
    const tick = () => {
      animId = requestAnimationFrame(tick);
      controls.update();
      ground.track(rockGroup);
      renderer.render(scene, camera);
      const anchors = labelAnchors.current;
      if (anchors.length) {
        const w = mount.clientWidth;
        const h = mount.clientHeight;
        anchors.forEach((a, i) => {
          const el = labelEls.current[i];
          if (!el) return;
          const p = a.clone().project(camera);
          el.style.transform = `translate(-50%, 0) translate(${((p.x + 1) / 2) * w}px, ${((1 - p.y) / 2) * h}px)`;
          el.style.display = p.z < 1 ? 'block' : 'none';
        });
      }
    };
    tick();

    sceneRef.current = {
      renderer,
      scene,
      camera,
      controls,
      rockGroup,
      animId,
      currentMesh: null,
      groundGroup,
      groundMat,
      grid,
      ground,
      hemi,
      key,
    };
    applyRockLook(sceneRef.current, lookRef.current);
    ground.setHorizon(horizonColor(lookRef.current?.bg ?? 'dark', 0x121a24));

    return () => {
      cancelAnimationFrame(animId);
      ro.disconnect();
      controls.dispose();
      disposeMaps(mapsRef.current);
      mapsRef.current = null;
      disposeObjectTree(rockGroup);
      ground.dispose();
      renderer.dispose();renderer.forceContextLoss();
      if (renderer.domElement.parentElement === mount) {
        mount.removeChild(renderer.domElement);
      }
      sceneRef.current = null;
    };
  }, []);

  // Slope preview: tilt ground around the rock origin so the hill rises
  // behind the outcrop (opposite its seeded downhill direction).
  const slope = Math.min(60, Math.max(0, params.slope_deg ?? 0));
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const d = outcropDir(params.seed);
    const axis = new THREE.Vector3(-d.y, 0, d.x).normalize();
    ctx.groundGroup.quaternion.setFromAxisAngle(axis, (-slope * Math.PI) / 180);
    ctx.groundMat.opacity = xray ? 0.28 : 0.85;
    ctx.groundMat.depthWrite = !xray;
    ctx.groundMat.needsUpdate = true;
  }, [slope, params.seed, xray]);

  // Preview ground texture (viewport only; not part of params, export or the bake).
  // Disc radius follows the rock (PreviewGround); repeat/offset keep the tile fixed in metres.
  const groundPath = groundTexture?.path ?? null;
  const showGrid = groundTexture?.showGrid !== false;
  useEffect(() => {
    const ctx = sceneRef.current;
    if (ctx) ctx.grid.visible = showGrid;
  }, [showGrid]);
  const groundTile = Math.max(0.1, groundTexture?.tileM ?? 2);
  const groundTileRef = useRef(groundTile);
  groundTileRef.current = groundTile;
  useEffect(() => {
    const ctx = sceneRef.current;
    const api = window.rockStudio;
    if (!ctx) return;
    let cancelled = false;
    const clear = () => {
      const old = ctx.groundMat.map;
      ctx.groundMat.map = null;
      ctx.groundMat.color.setHex(0x1a1a22);
      ctx.groundMat.needsUpdate = true;
      ctx.ground.applyTile();
      old?.dispose();
    };
    if (!groundPath || !api) {
      clear();
      return;
    }
    void loadTextureFile(api, groundPath, THREE.SRGBColorSpace).then((tex) => {
      if (cancelled || !sceneRef.current) {
        tex?.dispose();
        return;
      }
      if (!tex) {
        clear();
        onStatus?.('Ground texture could not be loaded (preview only)', 'err');
        return;
      }
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = ctx.renderer.capabilities.getMaxAnisotropy();
      ctx.ground.setTile(groundTileRef.current);
      tex.needsUpdate = true;
      const old = ctx.groundMat.map;
      ctx.groundMat.map = tex;
      ctx.groundMat.color.setHex(0xffffff);
      ctx.groundMat.needsUpdate = true;
      ctx.ground.applyTile();
      if (old && old !== tex) old.dispose();
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groundPath]);
  useEffect(() => {
    sceneRef.current?.ground.setTile(groundTile);
  });

  // Load overlay textures that are referenced but not cached yet
  const neededOvPaths = (overlays?.layers ?? [])
    .filter((l) => l.enabled && l.setId && overlayTexPaths?.[l.setId])
    .map((l) => overlayTexPaths![l.setId!]);
  const neededKey = neededOvPaths.join('|');
  useEffect(() => {
    const api = window.rockStudio;
    if (!api) return;
    let cancelled = false;
    (async () => {
      for (const p of neededOvPaths) {
        if (ovTexCache.current.has(p)) continue;
        const img = await decodeImage(api, p).catch(() => null);
        if (cancelled || !img) continue;
        // Bottom-up rows so v=0 is the image bottom (same as TextureLoader flipY).
        const row = img.width * 4;
        const data = new Uint8Array(img.data.length);
        for (let y = 0; y < img.height; y++) {
          data.set(img.data.subarray(y * row, y * row + row), (img.height - 1 - y) * row);
        }
        const tex = new THREE.DataTexture(data, img.width, img.height);
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
        tex.magFilter = THREE.LinearFilter;
        tex.minFilter = THREE.LinearMipmapLinearFilter;
        tex.generateMipmaps = true;
        tex.needsUpdate = true;
        ovTexCache.current.set(p, tex);
        setOvTexTick((n) => n + 1);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [neededKey]);

  // Live overlay / look updates (uniforms only)
  useEffect(() => {
    pushOverlaysRef.current();
  }, [JSON.stringify(overlays ?? null), ovTexTick, params.seed, neededKey]);

  // Live mapping updates (uniforms only)
  useEffect(() => {
    const ctx = sceneRef.current;
    if (ctx) updateTriplanarOnObject(ctx.rockGroup, mapping);
  }, [mapping.mode, mapping.scale, mapping.rotation, mapping.blend]);

  // Wireframe toggle (LOD views)
  useEffect(() => {
    const ctx = sceneRef.current;
    if (ctx) setWireframe(ctx.rockGroup, wire && mode === 'fbx');
  }, [wire, mode]);

  // Tri counts for LOD0–2 of the exported pack
  const lodsAvailable = Boolean(hasExport && lod0Path);
  useEffect(() => {
    setLodTris([null, null, null]);
    if (!lodsAvailable || !lod0Path) return;
    const api = window.rockStudio;
    if (!api?.readBinary) return;
    let cancelled = false;
    (async () => {
      const out: (number | null)[] = [null, null, null];
      for (const i of LOD_IDS) {
        try {
          const p = lodPathFor(lod0Path, i);
          if (!(await api.pathExists(p))) continue;
          const g = new FBXLoader().parse(asArrayBuffer(await api.readBinary(p)), '');
          out[i] = countTris(g);
          disposeObjectTree(g);
        } catch {
          /* missing / unreadable */
        }
        if (cancelled) return;
      }
      setLodTris(out);
    })();
    return () => {
      cancelled = true;
    };
  }, [lodsAvailable, lod0Path, previewRevision]);

  // Load / rebuild mesh when inputs change
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;

    let cancelled = false;

    const clearRock = () => {
      while (ctx.rockGroup.children.length) {
        const child = ctx.rockGroup.children[0];
        ctx.rockGroup.remove(child);
        disposeObjectTree(child);
      }
      disposeMaps(mapsRef.current);
      mapsRef.current = null;
      ctx.currentMesh = null;
      labelAnchors.current = [];
    };

    const frameCamera = (obj: THREE.Object3D) => {
      const box = new THREE.Box3().setFromObject(obj);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 0.5);
      ctx.controls.target.set(center.x, Math.max(0.15, center.y), center.z);
      const dist = maxDim * 2.4;
      ctx.camera.position.set(
        center.x + dist * 0.7,
        center.y + dist * 0.45,
        center.z + dist * 0.85,
      );
      ctx.controls.update();
    };

    const mapLabel = () => {
      const sources = [albSource, nrmSource, mgaSource].filter((s) => s !== 'none');
      if (!sources.length) return 'mesh only (no maps)';
      if (textureNameRef.current) return textureNameRef.current;
      if (sources.includes('custom')) return 'custom maps';
      return 'baked maps';
    };

    const applyTextures = async (
      root: THREE.Object3D,
      api: NonNullable<typeof window.rockStudio>,
      /** When false, caller must assign mapsRef after clearRock (FBX path). */
      commitRef = true,
    ): Promise<PbrMaps | null> => {
      const maps = await loadPbrMaps(api, { albPath, nrmPath, mgaPath });
      if (cancelled) {
        disposeMaps(maps);
        return null;
      }
      if (maps.hasAny) {
        applyMapsToObject(root, maps);
        // Triplanar projection on the shared textured material
        const seen = new Set<THREE.Material>();
        root.traverse((o) => {
          const m = (o as THREE.Mesh).material;
          (Array.isArray(m) ? m : [m]).forEach((mm) => {
            if (mm instanceof THREE.MeshStandardMaterial && !seen.has(mm)) {
              seen.add(mm);
              applyTriplanar(mm, mappingRef.current);
            }
          });
        });
        if (commitRef) mapsRef.current = maps;
        return maps;
      }
      disposeMaps(maps);
      return null;
    };

    const showProxy = async (withMaps: boolean) => {
      clearRock();
      const mesh = buildProxyRock(params);
      ctx.rockGroup.add(mesh);
      ctx.currentMesh = mesh;
      frameCamera(mesh);
      setMode('proxy');

      const api = typeof window !== 'undefined' ? window.rockStudio : undefined;
      let maps: PbrMaps | null = null;
      if (withMaps && api?.readBinary) {
        maps = await applyTextures(mesh, api);
      }
      if (cancelled) return;
      pushOverlaysRef.current();
      captureRef.current();

      if (maps?.hasAny) {
        setHint(
          shownName
            ? `Proxy · ${mapLabel()} · ${rockLabelOf(shownName)}`
            : `Proxy · ${mapLabel()}`,
        );
        // One sentence: texture + rock + whether an FBX exists. Moss (ok) only after a real export.
        const dirtyNow = !paramsEqual(savedParams, params);
        onStatus?.(
          `${maps.hasAlbedo || maps.hasNormal ? mapLabel() : `${mapLabel()} (partial maps)`} on ${rockLabelOf(shownName)}, ${
            hasExport && !previewBadgeRef.current ? (dirtyNow ? 'changed since the last export' : 'exported (showing proxy)') : 'not exported yet'
          }`,
          'idle',
        );
      } else {
        const dirty = !paramsEqual(savedParams, params);
        const exportHint =
          hasExport && dirty
            ? ' · Export again to refresh textured LOD0'
            : '';
        setHint(
          shownName
            ? `Proxy · ${rockLabelOf(shownName)} · bury ${params.bury_depth.toFixed(2)} m${exportHint}`
            : 'Proxy preview',
        );
      }
    };

    const shownName = displayName ?? activeAssetName ?? null;
    const showEmpty = () => {
      clearRock();
      setMode('empty');
      setHint('Save or select a library asset');
    };

    // A current Preview export (hasExport + lod0Path from the temp pack) must load even with no saved asset.
    const previewFbx = Boolean(!activeAssetName && hasExport && lod0Path);
    if (!activeAssetName && !previewFbx) {
      // No library asset: draw the instant proxy straight from the current Controls settings.
      if (!displayName) {
        showEmpty();
        return;
      }
      void showProxy(Boolean(albPath || nrmPath || mgaPath));
      return () => {
        cancelled = true;
      };
    }

    const dirty = !paramsEqual(savedParams, params);
    const wantFbx = !forceProxy && (previewFbx || Boolean(hasExport && lod0Path && !dirty));
    const api = typeof window !== 'undefined' ? window.rockStudio : undefined;
    const hasMapPaths = Boolean(albPath || nrmPath || mgaPath);

    if (!wantFbx) {
      // Proxy geometry; still apply custom/bake maps when available so uploads show without re-export
      void showProxy(hasMapPaths);
      return () => {
        cancelled = true;
      };
    }

    // Load exported LOD0 FBX via IPC binary read + PBR maps
    (async () => {
      setHint('Loading LOD0…');
      setMode('fbx');
      try {
        if (!api?.readBinary || !lod0Path) {
          throw new Error('readBinary unavailable');
        }
        const loadLod = async (i: number) => {
          const p = lodPathFor(lod0Path, i);
          if (!(await api.pathExists(p))) throw new Error(`Missing ${p}`);
          return new FBXLoader().parse(asArrayBuffer(await api.readBinary(p)), '');
        };
        const group = new THREE.Group();
        const anchors: THREE.Vector3[] = [];
        if (lodView === 'compare') {
          const parts = await Promise.all(LOD_IDS.map((i) => loadLod(i).catch(() => null)));
          if (cancelled) {
            parts.forEach((g) => g && disposeObjectTree(g));
            return;
          }
          if (!parts[0]) throw new Error('LOD0 missing');
          const b0 = new THREE.Box3().setFromObject(parts[0]);
          const sz = b0.getSize(new THREE.Vector3());
          const step = Math.max(sz.x, sz.z, 0.3) * 1.35;
          parts.forEach((g, i) => {
            if (!g) return;
            g.position.x = (i - 1) * step;
            group.add(g);
            anchors[i] = new THREE.Vector3((i - 1) * step, b0.min.y - 0.02, b0.max.z);
          });
        } else {
          group.add(await loadLod(lodView));
          if (cancelled) {
            disposeObjectTree(group);
            return;
          }
        }

        // Start grey; replace with maps if load succeeds.
        // Load maps BEFORE clearRock, but do not commit mapsRef yet —
        // clearRock would dispose them.
        applyGreyMaterial(group);

        const maps = api ? await applyTextures(group, api, false) : null;
        if (cancelled) {
          disposeObjectTree(group);
          disposeMaps(maps);
          return;
        }

        clearRock();
        if (maps?.hasAny) {
          mapsRef.current = maps;
        }
        ctx.rockGroup.add(group);
        ctx.currentMesh = group;
        frameCamera(group);
        labelAnchors.current = anchors;
        setWireframe(group, wireRef.current);
        setMode('fbx');
        pushOverlaysRef.current();
        captureRef.current();

        const lodName = lodView === 'compare' ? 'LOD0–2' : `LOD${lodView}`;
        if (maps?.hasAny) {
          setHint(`${lodName} · ${mapLabel()} · ${activeAssetName || displayName}`);
          onStatus?.(
            previewBadgeRef.current
              ? `${mapLabel()} on ${rockLabelOf(activeAssetName || displayName)}, Blender check only, not exported yet`
              : `${mapLabel()} on ${rockLabelOf(activeAssetName || displayName)}, exported as FBX (${lodName})`,
            previewBadgeRef.current ? 'idle' : 'ok',
          );
        } else {
          setHint(`${lodName} · mesh only (no maps) · ${activeAssetName || displayName}`);
          onStatus?.(
            `No textures on ${rockLabelOf(activeAssetName || displayName)}, ${previewBadgeRef.current ? 'Blender check only, not exported yet' : 'FBX exported without maps (export again or pick a texture)'}`,
            'busy',
          );
        }
      } catch (err) {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        onStatus?.(`Preview failed, showing proxy. See log. FBX load failed — using proxy: ${msg}`, 'err');
        await showProxy(hasMapPaths);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    activeAssetName,
    displayName,
    lod0Path,
    albPath,
    nrmPath,
    mgaPath,
    albSource,
    nrmSource,
    mgaSource,
    hasExport,
    previewRevision,
    textureRevision,
    lodView,
    thumbKey,
    proxyKey(params),
    savedParams ? proxyKey(savedParams) : '',
    forceProxy,
  ]);

  return (
    <div className="viewport">
      {overlay}
      <div ref={mountRef} className="viewport-canvas" />
      <ViewMenu
        proxyOn={mode === 'proxy'}
        onToggleProxy={fbxAvailable || forceProxy ? () => setForceProxy((f) => !f) : null}
        proxyTitle={mode === 'proxy' ? (fbxAvailable ? 'Showing the instant proxy - click for the exported LOD0' : 'Instant proxy (no current exported LOD0 to switch to)') : 'Showing the exported LOD0 - click for the instant proxy'}
        showXray
        xray={xray}
        onXrayChange={setXray}
        groundControl={groundControl}
        light={shownLight}
        allowEmptyLight
        onLightChange={(l) => setViewLook({ light: (l || 'studio') as LightPreset, bg: look?.bg ?? 'dark' })}
        lightTitle={shownLight ? LIGHT_PRESETS[shownLight].title : 'Original Rocks studio lighting (preview only)'}
        bg={shownBg || 'dark'}
        onBgChange={(b) => setViewLook({ light: look?.light ?? 'studio', bg: b })}
      />
      <div className={`viewport-overlay ${mode === 'empty' ? 'empty' : ''}`}>
        {mode === 'empty' ? (
          <div className="viewport-empty">{hint}</div>
        ) : (
          <div className="viewport-badge">
            {previewBadge && (
              <span className="chip" style={{ background: 'var(--warn)', color: 'var(--on-accent)', fontWeight: 700 }}>
                {previewBadge}
              </span>
            )}
            <span className="viewport-hint" title={typeof hint === 'string' ? hint : undefined}>
              {hint}
              {slope > 0 ? ` · slope ${Math.round(slope)}°` : ''}
            </span>
            {mode === 'fbx' && lodsAvailable && (
              <span className="viewport-lods" style={{ pointerEvents: 'auto', display: 'inline-flex', gap: 4, alignItems: 'center' }}>
                {LOD_IDS.map((i) => (
                  <button
                    key={i}
                    type="button"
                    className={lodView === i ? 'primary' : ''}
                    style={{ padding: '2px 8px', fontSize: 12 }}
                    onClick={() => setLodView(i)}
                    title={`Show exported LOD${i}`}
                  >
                    LOD{i}
                    {lodTris[i] != null ? ` · ${lodTris[i]!.toLocaleString()} tris` : ''}
                  </button>
                ))}
                <button
                  type="button"
                  className={lodView === 'compare' ? 'primary' : ''}
                  style={{ padding: '2px 8px', fontSize: 12 }}
                  onClick={() => setLodView('compare')}
                  title="All three LODs side by side (one shared orbit camera)"
                >
                  Compare
                </button>
                <label style={{ fontSize: 12, marginLeft: 4 }}>
                  <input type="checkbox" checked={wire} onChange={(e) => setWire(e.target.checked)} /> Wireframe
                </label>
              </span>
            )}
          </div>
        )}
      </div>
      {mode === 'fbx' && lodView === 'compare' &&
        LOD_IDS.map((i) => (
          <div
            key={i}
            ref={(el) => (labelEls.current[i] = el)}
            className="lod-label"
            style={{
              position: 'absolute',
              left: 0,
              top: 0,
              pointerEvents: 'none',
              padding: '2px 8px',
              borderRadius: 4,
              background: 'rgba(0,0,0,0.6)',
              color: 'var(--text)',
              fontSize: 12,
              whiteSpace: 'nowrap',
              textAlign: 'center',
            }}
          >
            <strong>LOD{i}</strong>
            <br />
            {lodTris[i] != null ? `${lodTris[i]!.toLocaleString()} tris` : '—'}
          </div>
        ))}
    </div>
  );
}
