import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { loadTextureFile } from '../lib/loadPbrMaps';
import { buildTreeProxy, disposeProxy, type TreeProxyInput } from '../lib/treeProxy';
import { buildBushProxy, type BushProxyInput } from '../lib/bushProxy';
import { applyShade, applyMossShade, keepFoliageNormals, type ResolvedShade, type Shade } from '../lib/treeShade';
import { PreviewGround } from '../lib/previewGround';
import { BG_LABEL, LIGHT_PRESETS, SKY_LIGHT, horizonColor, setViewLook, skyGradient, useViewLook, type BgMode, type LightPreset } from '../lib/viewLook';
import type { TreeCheck, TreeManifest } from '../types/api';
import ViewMenu from './ViewMenu';
import { exporterChip } from '../lib/exporterVersion';

type Props = {
  /** 0.1.25: Bush panel - checks row collapses to one 'Checks PASS (n)' pill; click to expand (wraps). */
  collapsibleChecks?: boolean;
  /** Pack folder ({exports}/{id} or the temp preview pack). */
  packDir: string | null;
  manifest: TreeManifest | null;
  checks: TreeCheck[] | null;
  badge?: string | null;
  onStatus?: (m: string, tone?: 'ok' | 'busy' | 'err' | 'idle') => void;
  /** Floating panel docked top-left (Textures panel). */
  overlay?: ReactNode;
  /** 0.1.28: column docked to the right edge, outside the 3D view (the view shrinks; model stays visible). */
  dock?: ReactNode;
  /** 0.1.28 (Foliage): frame the proxy and the loaded mesh to their bounding box (low mats fill the view like shrubs). */
  fitToBounds?: boolean;
  /** Debug: show this pack texture (file name) alone on the LOD0 mesh, unlit. */
  debugMap?: string | null;
  onExitDebug?: () => void;
  /** Instant Three.js approximation from current params; when set it replaces the loaded mesh. */
  proxy?: TreeProxyInput | BushProxyInput | null;
  /** Show a Proxy / Exported toggle (a real mesh exists). */
  onToggleProxy?: (() => void) | null;
  /** Live albedo shade (resolved variant); tints bark/leaf materials and the proxy. */
  shade?: ResolvedShade | null;
  mossShade?: Shade | null;
  onMossLiveReady?: (ready: boolean) => void;
  /** Branch set present: bark atlas right half (uv.x >= 0.5) uses the branch shade. */
  splitBranch?: boolean;
  /** Shared preview-only ground (same as Rocks): albedo path, tile size in metres, grid on/off. Never exported. */
  groundTexture?: { path: string | null; tileM: number; showGrid?: boolean } | null;
  /** Ground swatch / Upload… / tile slider / "not exported" tag (same control as the Rocks viewport). */
  groundControl?: ReactNode;
};

const LODS = ['lod0', 'lod1', 'lod2'] as const;
type Lod = (typeof LODS)[number];

function join(dir: string, f: string) {
  return `${dir.replace(/[\\/]+$/, '')}\\${f}`;
}
function asAb(raw: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (raw instanceof ArrayBuffer) return raw;
  const u = raw as Uint8Array;
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}
/** Free GPU memory of a loaded pack (geometries, materials, their textures). Shared materials/textures are disposed once. */
function disposePack(objs: Partial<Record<Lod, THREE.Object3D>>) {
  const mats = new Set<THREE.Material>();
  for (const o of Object.values(objs)) {
    o?.removeFromParent();
    o?.traverse((c) => {
      const m = c as THREE.Mesh;
      if (!m.isMesh) return;
      m.geometry?.dispose();
      const orig = m.userData.__origMat as THREE.Material | THREE.Material[] | undefined;
      for (const mm of [m.material, orig].flat()) if (mm) mats.add(mm as THREE.Material);
    });
  }
  for (const mm of mats) {
    const sm = mm as THREE.MeshStandardMaterial & THREE.MeshBasicMaterial;
    sm.map?.dispose();
    sm.normalMap?.dispose();
    sm.userData.rsMossSources?.bark?.dispose();
    sm.userData.rsMossSources?.moss?.dispose();
    mm.dispose();
  }
}
/** Far-plane floor for the Trees camera (m); the ground itself is sized per asset by PreviewGround. */
const FAR_MIN = 300;
function readPref<T extends string>(k: string, ok: readonly T[], d: T): T {
  try {
    const v = localStorage.getItem(k) as T | null;
    return v && ok.includes(v) ? v : d;
  } catch {
    return d;
  }
}
function countTris(o: THREE.Object3D) {
  let n = 0;
  o.traverse((c) => {
    const m = c as THREE.Mesh;
    if (!m.isMesh) return;
    const g = m.geometry;
    n += g.index ? g.index.count / 3 : (g.attributes.position?.count ?? 0) / 3;
  });
  return Math.round(n);
}

/** 0.1.28: frame a bounding box (bounding sphere fits the view at any aspect), looking from the front-right and slightly down. */
function frameBox(t: { camera: THREE.PerspectiveCamera; controls: { target: THREE.Vector3; update?: () => void }; fitBox?: THREE.Box3 | null; renderer?: THREE.WebGLRenderer }, boxIn: THREE.Box3) {
  let box = boxIn;
  // 0.1.29: remember the box only while the canvas has no layout yet (resize redoes that fit once); never keep re-framing.
  const el = t.renderer?.domElement.parentElement;
  t.fitBox = el && el.clientWidth > 0 && el.clientHeight > 0 ? null : boxIn.clone();
  if (box.isEmpty()) return;
  box = box.clone();
  if (box.max.y > 0.02) box.min.y = Math.max(box.min.y, 0);   // ignore the below-ground sink skirt: frame what is visible
  const c = box.getCenter(new THREE.Vector3());
  const R = Math.max(0.05, box.getSize(new THREE.Vector3()).length() / 2);
  const vfov = (t.camera.fov * Math.PI) / 180;
  const hfov = 2 * Math.atan(Math.tan(vfov / 2) * Math.max(0.3, t.camera.aspect || 1));
  const d = (R / Math.sin(Math.min(vfov, hfov) / 2)) * 0.85;
  const dir = new THREE.Vector3(1, 0.55, 1).normalize();
  t.controls.target.copy(c);
  t.camera.position.copy(c).addScaledVector(dir, d);
  t.camera.near = Math.max(0.01, d / 200);
  t.camera.far = Math.max(d * 40, FAR_MIN);
  t.camera.updateProjectionMatrix();
  t.controls.update?.();
}

export default function TreeViewport({ packDir, manifest, checks, badge, onStatus, overlay, debugMap, onExitDebug, proxy, onToggleProxy, shade, mossShade, onMossLiveReady, splitBranch, groundTexture = null, groundControl, collapsibleChecks = false, dock, fitToBounds = false }: Props) {
  const [checksOpen, setChecksOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const three = useRef<{
    fitBox?: THREE.Box3 | null;   // 0.1.29: bbox of a fit made before layout; redone once on the first real resize, cleared by orbit/zoom
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    root: THREE.Group;
    hemi: THREE.HemisphereLight;
    sun: THREE.DirectionalLight;
    grid: THREE.Object3D;
    ground: PreviewGround;
    groundMat: THREE.MeshStandardMaterial;
  } | null>(null);
  // Shared with the Rocks viewport (lib/viewLook); until first changed, the old Trees prefs apply.
  const shared = useViewLook();
  const [legacy] = useState(() => ({ light: readPref('rs.treeView.light', ['game', 'studio'] as const, 'game'), bg: readPref('rs.treeView.bg', ['dark', 'sky', 'gradient'] as const, 'dark') }));
  const lightPreset: LightPreset = shared?.light ?? legacy.light;
  const bgMode: BgMode = shared?.bg ?? legacy.bg;
  const setLightPreset = (light: LightPreset) => setViewLook({ light, bg: bgMode });
  const setBgMode = (bg: BgMode) => setViewLook({ light: lightPreset, bg });
  const [lod, setLod] = useState<Lod>('lod0');
  const [loaded, setLoaded] = useState<Partial<Record<Lod, number>>>({});
  const cache = useRef<{ key: string; objs: Partial<Record<Lod, THREE.Object3D>> }>({ key: '', objs: {} });
  /** Bumped on every pack load; an async load only commits while it is still the latest (no stale tree after a switch). */
  const loadSeq = useRef(0);
  const lastManifest = useRef<TreeManifest | null>(null);
  const fitted = useRef('');

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x15171b);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 2000);
    camera.position.set(30, 18, 30);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 15, 0);
    controls.addEventListener('start', () => { if (three.current) three.current.fitBox = null; });
    controls.maxPolarAngle = Math.PI * 0.49; // like Rocks: never orbit under the ground
    const hemi = new THREE.HemisphereLight(0xdfe8ff, 0x3a3326, 1.4);
    scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(30, 60, 20);
    scene.add(sun);
    // Flat ground disc styled like the Rocks viewport (same colours, grid and opacity).
    // Asset-sized, edge-faded disc + grid (src/lib/previewGround.ts); 2 m grid cells as before.
    const ground = new PreviewGround({ cell: 2, gridY: 0.01, initialR: 30 });
    scene.add(ground.group);
    const groundMat = ground.mat;
    const grid = ground.grid;
    const root = new THREE.Group();
    scene.add(root);
    three.current = { renderer, scene, camera, controls, root, hemi, sun, grid, groundMat, ground };
    const resize = () => {
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      const tc = three.current;
      // 0.1.29: a fit made before layout (no real aspect yet) is redone ONCE when the size is first known; later
      // resizes (dock collapse, window) never move the camera, and orbit/zoom ('start') cancels any pending fit.
      if (tc?.fitBox && el.clientWidth > 0 && el.clientHeight > 0) {
        const b = tc.fitBox;
        frameBox(tc, b);
        tc.fitBox = null;
      }
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    let raf = 0;
    const loop = () => {
      controls.update();
      ground.track(root);
      renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      ground.dispose();
      renderer.dispose();renderer.forceContextLoss();
      el.removeChild(renderer.domElement);
      three.current = null;
    };
  }, []);

  // Load all three LODs of the pack (textures shared).
  useEffect(() => {
    const t = three.current;
    const api = window.rockStudio;
    if (!t || !api) return;
    const name = manifest?.name;
    // Key on the absolute pack path + name; a new manifest object (re-preview / re-export into the same temp folder,
    // which reuses file names) always reloads, so textures are re-read from disk instead of reused.
    const key = packDir && name ? `${packDir}|${name}|${String(manifest?.elapsed_s ?? '')}` : '';
    if (key === cache.current.key && manifest === lastManifest.current) return;
    lastManifest.current = manifest;
    const seq = ++loadSeq.current;
    t.root.clear();
    disposePack(cache.current.objs);
    cache.current = { key, objs: {} };
    setLoaded({});
    onMossLiveReady?.(false);
    if (!key || !packDir || !name) return;
    let cancelled = false;
    const stale = () => cancelled || seq !== loadSeq.current;
    void (async () => {
      try {
        const tex = async (f: string, srgb: boolean) =>
          loadTextureFile(api, join(packDir, f), srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace);
        // 0.1.58: + 'pad' (prickly pear solid pads, own {name}_pad_* set; older packs used the leaf set) and 'head'
        // (skunk cabbage spathe |PN uses {name}_head_*). They used to fall back to the untextured brown bark colour.
        const mk = async (set: 'bark' | 'leaf' | 'clump' | 'impostor' | 'barkmoss' | 'barkmoss_lod1' | 'pad' | 'head', fileSet: string = set) => {
          const neutralBark = set === 'bark' && await api.pathExists(join(packDir, `${name}_bark_live_alb.tga`));
          const [alb, nrm] = await Promise.all([tex(neutralBark ? `${name}_bark_live_alb.tga` : `${name}_${fileSet}_alb.tga`, true), tex(`${name}_${fileSet}_nrm.tga`, false)]);
          const cut = set !== 'bark' && set !== 'pad' && set !== 'head' && !set.startsWith('barkmoss');
          const mat = new THREE.MeshStandardMaterial({
            name: set,
            map: alb ?? undefined,
            normalMap: nrm ?? undefined,
            roughness: set === 'bark' || set.startsWith('barkmoss') ? 0.92 : 0.7,
            metalness: 0,
            alphaTest: cut ? 0.5 : 0,
            transparent: false,
            side: cut ? THREE.DoubleSide : THREE.FrontSide,
            color: alb ? 0xffffff : set === 'bark' ? 0x6b4a33 : 0x2f5a2a,
          });
          // Cards: use the exporter's up/out normals on both faces (see keepFoliageNormals).
          if (cut) keepFoliageNormals(mat);
          if (set.startsWith('barkmoss') && alb) {
            const base = `${name}_${set}`;
            // 0.1.37/38 live_bark was already shade-baked. Require the neutral-atlas
            // marker so older packs stay baked until one fresh Export preview.
            if (await api.pathExists(join(packDir, `${name}_bark_live_alb.tga`)) && await api.pathExists(join(packDir, `${base}_live_bark.tga`)) && await api.pathExists(join(packDir, `${base}_live_moss.tga`))) {
              // NoColorSpace deliberately preserves encoded sRGB for the compositing shader.
              const [bark, moss] = await Promise.all([tex(`${base}_live_bark.tga`, false), tex(`${base}_live_moss.tga`, false)]);
              if (bark && moss) mat.userData.rsMossSources = { bark, moss };
              else { bark?.dispose(); moss?.dispose(); }
            }
          }
          return mat;
        };
        const hasClump = await api.pathExists(join(packDir, `${name}_clump_alb.tga`));
        // v2.7.0 bark moss band: own material + {name}_barkmoss[_lod1]_{alb,nrm}.tga on LOD0 / LOD1 band faces.
        const hasMoss0 = await api.pathExists(join(packDir, `${name}_barkmoss_alb.tga`));
        const hasMoss1 = await api.pathExists(join(packDir, `${name}_barkmoss_lod1_alb.tga`));
        const matNames = JSON.stringify((manifest as unknown as { materials?: unknown } | null)?.materials ?? '');
        const hasPad = await api.pathExists(join(packDir, `${name}_pad_alb.tga`));
        const hasHead = matNames.includes('_spathe|') && await api.pathExists(join(packDir, `${name}_head_alb.tga`));
        const mats = { bark: await mk('bark'), leaf: await mk('leaf'), clump: hasClump ? await mk('clump') : null, impostor: await mk('impostor'), barkmoss: hasMoss0 ? await mk('barkmoss') : null, barkmoss_lod1: hasMoss1 ? await mk('barkmoss_lod1') : null,
          pad: hasPad ? await mk('pad') : matNames.includes('_pad|') ? await mk('pad', 'leaf') : null, head: hasHead ? await mk('head') : null };
        if (!stale()) onMossLiveReady?.(Boolean(mats.barkmoss?.userData.rsMossSources && (!hasMoss1 || mats.barkmoss_lod1?.userData.rsMossSources)));
        const counts: Partial<Record<Lod, number>> = {};
        const objs: Partial<Record<Lod, THREE.Object3D>> = {};
        if (stale()) {
          disposePack({ lod0: new THREE.Mesh(undefined, Object.values(mats).filter(Boolean) as THREE.Material[]) });
          return;
        }
        for (const l of LODS) {
          const f = join(packDir, `${name}_${l}.fbx`);
          if (!(await api.pathExists(f))) continue;
          const obj = new FBXLoader().parse(asAb(await api.readBinary(f)), '');
          obj.traverse((c) => {
            const m = c as THREE.Mesh;
            if (!m.isMesh) return;
            const pick = (mm: THREE.Material) => {
              const n = (mm?.name || '').toLowerCase();
              // Match the exact set suffix: "bigleaf_maple_s1_bark|PN" contains "leaf".
              const base = n.split('|')[0];
              if (/_barkmoss_lod1$/.test(base)) return mats.barkmoss_lod1 ?? mats.barkmoss ?? mats.bark;
              if (/_barkmoss$/.test(base)) return mats.barkmoss ?? mats.bark;
              const set = base.match(/_(bark|leaf|clump|impostor|pad|spathe)$/)?.[1];
              if (set === 'pad') return mats.pad ?? mats.bark;
              if (set === 'spathe') return mats.head ?? mats.bark;
              if (set === 'impostor') return mats.impostor;
              if (set === 'clump') return mats.clump ?? mats.leaf;
              if (set === 'leaf') return mats.leaf;
              if (set === 'bark') return mats.bark;
              return l === 'lod2' ? mats.impostor : mats.bark;
            };
            m.material = Array.isArray(m.material) ? m.material.map(pick) : pick(m.material);
          });
          counts[l] = countTris(obj);
          objs[l] = obj;
          if (stale()) break;
        }
        // A newer tree/pack started while this one was loading: drop it rather than writing it into the new cache.
        if (stale()) {
          disposePack(objs);
          return;
        }
        cache.current.objs = objs;
        setLoaded(counts);
        onStatus?.(`Loaded ${name}: ${LODS.map((l) => `${l.toUpperCase()} ${counts[l] ?? '—'}`).join(' · ')} tris`, 'ok');
      } catch (err) {
        onStatus?.(`Tree load failed: ${err instanceof Error ? err.message : String(err)}`, 'err');
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [packDir, manifest]);

  // Show the selected LOD; fit camera once per pack.
  const proxyOn = Boolean(proxy);
  const proxyKey = proxy ? JSON.stringify(proxy) : '';
  const proxyFit = useRef<string | false>(false);
  useEffect(() => {
    const t = three.current;
    if (!t || !proxy) {
      proxyFit.current = false;
      return;
    }
    t.root.clear();
    const g = 'kind' in proxy && proxy.kind === 'bush' ? buildBushProxy(proxy) : buildTreeProxy(proxy as TreeProxyInput);
    t.root.add(g);
    const fitKey = 'kind' in proxy ? `bush:${proxy.preset}` : 'tree';   // bushes: refit when the species changes (sizes differ 20×)
    if (proxyFit.current !== fitKey) {
      proxyFit.current = fitKey;
      fitted.current = '';
      const bush = 'kind' in proxy;
      if (bush) frameBox(t, new THREE.Box3().setFromObject(g));
      else {
        t.fitBox = null;
        const H = proxy.height_m;
        t.controls.target.set(0, H * 0.45, 0);
        t.camera.position.set(H * 0.9, H * 0.6, H * 0.9);
        t.camera.far = Math.max(H * 20, FAR_MIN);
        t.camera.updateProjectionMatrix();
      }
    }
    return () => {
      t.root.remove(g);
      disposeProxy(g);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [proxyKey, packDir, manifest]);

  useEffect(() => {
    const t = three.current;
    if (!t || proxyOn) return;
    t.root.clear();
    const obj = cache.current.objs[lod] ?? cache.current.objs.lod0;
    if (!obj) return;
    t.root.add(obj);
    if (fitted.current !== cache.current.key) {
      fitted.current = cache.current.key;
      const box = new THREE.Box3().setFromObject(obj);
      if (fitToBounds) {
        frameBox(t, box);
        return;
      }
      t.fitBox = null;
      const size = box.getSize(new THREE.Vector3());
      const c = box.getCenter(new THREE.Vector3());
      const r = Math.max(size.x, size.y, size.z) || 10;
      t.controls.target.copy(c);
      t.camera.position.set(c.x + r * 0.9, c.y + r * 0.35, c.z + r * 0.9);
      t.camera.far = Math.max(r * 20, FAR_MIN);
      t.camera.updateProjectionMatrix();
    }
  }, [lod, loaded, proxyOn]);

  // Live shade tint on the loaded pack materials and the proxy (re-applied when either changes).
  const shadeKey = shade ? JSON.stringify(shade.groups) : '';
  const mossShadeKey = JSON.stringify(mossShade);
  useEffect(() => {
    const t = three.current;
    if (!t || !shade) return;
    const g = shade.groups;
    const col = new THREE.Color();
    const hsl = { h: 0, s: 0, l: 0 };
    t.root.traverse((c) => {
      const m = c as THREE.Mesh;
      if (!m.isMesh) return;
      for (const mm of Array.isArray(m.material) ? m.material : [m.material]) {
        const sm = mm as THREE.MeshStandardMaterial;
        if (!sm || !sm.isMeshStandardMaterial) continue;
        const n = (sm.name || '').toLowerCase();
        // Old packs keep their baked colour; new packs independently shade the bark and moss before blending.
        if (n.startsWith('barkmoss')) {
          if (mossShade) applyMossShade(sm, mossShade, g.bark);
          continue;
        }
        let leaf: boolean;
        if (n) leaf = !n.includes('bark');
        else {
          // Proxy materials are unnamed: green-ish = foliage, else bark.
          col.copy(sm.color).getHSL(hsl);
          leaf = hsl.h > 0.2 && hsl.h < 0.45;
        }
        if (leaf) applyShade(sm, g.leaf);
        else applyShade(sm, g.bark, n.includes('bark') && splitBranch ? g.branch : null);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shadeKey, mossShadeKey, splitBranch, loaded, proxyKey, proxyOn, lod]);

  // Debug map view: swap LOD0 materials for an unlit view of one texture so a V-flip is visible.
  useEffect(() => {
    const api = window.rockStudio;
    const obj = cache.current.objs.lod0;
    if (!obj || !packDir || proxyOn) return;
    const restore = () =>
      obj.traverse((c) => {
        const m = c as THREE.Mesh;
        if (m.isMesh && m.userData.__origMat) {
          m.material = m.userData.__origMat;
          delete m.userData.__origMat;
        }
      });
    if (!debugMap || !api) {
      restore();
      return;
    }
    let cancelled = false;
    setLod('lod0');
    void loadTextureFile(api, join(packDir, debugMap), THREE.NoColorSpace).then((tex) => {
      if (cancelled) return;
      const mat = new THREE.MeshBasicMaterial({ map: tex ?? undefined, color: tex ? 0xffffff : 0xff00ff, side: THREE.DoubleSide });
      obj.traverse((c) => {
        const m = c as THREE.Mesh;
        if (!m.isMesh) return;
        if (!m.userData.__origMat) m.userData.__origMat = m.material;
        const orig = m.userData.__origMat as THREE.Material | THREE.Material[];
        // Only replace the material slots that use the debugged texture's material (bark / leaf / clump / impostor).
        const tag = /_(bark|leaf|clump|impostor)_/.exec(debugMap)?.[1] ?? '';
        const setOf = (mm: THREE.Material) => (mm?.name || '').toLowerCase().split('|')[0].match(/_(bark|leaf|clump|impostor)$/)?.[1];
        const pick = (mm: THREE.Material) => (tag && setOf(mm) === tag ? mat : mm);
        m.material = Array.isArray(orig) ? orig.map(pick) : pick(orig);
      });
    });
    return () => {
      cancelled = true;
      restore();
    };
  }, [debugMap, packDir, loaded, proxyOn]);

  // Preview ground texture (viewport only; never in params, the export or the library thumbnail —
  // tree thumbnails come from the exporter's own preview_34_colour.png). Same state as the Rocks viewport.
  const groundPath = groundTexture?.path ?? null;
  const groundTile = Math.max(0.1, groundTexture?.tileM ?? 2);
  const groundTileRef = useRef(groundTile);
  groundTileRef.current = groundTile;
  const showGrid = groundTexture?.showGrid !== false;
  useEffect(() => {
    const t = three.current;
    if (t) t.grid.visible = showGrid;
  }, [showGrid]);
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    let cancelled = false;
    const plain = () => {
      const old = t.groundMat.map;
      t.groundMat.map = null;
      t.groundMat.color.setHex(0x1a1a22);
      t.groundMat.opacity = 0.85;
      t.groundMat.depthWrite = true;
      t.groundMat.needsUpdate = true;
      t.ground.applyTile();
      old?.dispose();
    };
    const api = window.rockStudio;
    if (!groundPath || !api) {
      plain();
      return;
    }
    void loadTextureFile(api, groundPath, THREE.SRGBColorSpace).then((tex) => {
      if (cancelled || !three.current) {
        tex?.dispose();
        return;
      }
      if (!tex) {
        plain();
        onStatus?.('Ground texture could not be loaded (preview only)', 'err');
        return;
      }
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = t.renderer.capabilities.getMaxAnisotropy();
      t.ground.setTile(groundTileRef.current);
      tex.needsUpdate = true;
      const old = t.groundMat.map;
      t.groundMat.map = tex;
      t.groundMat.color.setHex(0xffffff);
      t.groundMat.opacity = 1;
      t.groundMat.depthWrite = true;
      t.groundMat.needsUpdate = true;
      t.ground.applyTile();
      old?.dispose();
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groundPath]);
  useEffect(() => {
    three.current?.ground.setTile(groundTile);
  }, [groundTile]);

  // Lighting preset + background (remembered across sessions).
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    const p = LIGHT_PRESETS[lightPreset];
    const el = (p.sunDeg * Math.PI) / 180;
    const az = Math.atan2(20, 30); // keep the previous sun direction in plan
    const d = 70;
    t.sun.position.set(d * Math.cos(el) * Math.cos(az), d * Math.sin(el), d * Math.cos(el) * Math.sin(az));
    t.sun.intensity = p.sun;
    t.sun.color.setHex(p.sunColor);
    t.hemi.color.setHex(p.sky);
    t.hemi.groundColor.setHex(p.ground);
    t.hemi.intensity = p.hemi;
    t.renderer.toneMappingExposure = p.exposure;
  }, [lightPreset]);
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    const old = t.scene.background;
    if (old instanceof THREE.Texture) old.dispose();
    t.scene.background = bgMode === 'gradient' ? skyGradient() : new THREE.Color(bgMode === 'sky' ? SKY_LIGHT : 0x15171b);
    t.ground.setHorizon(horizonColor(bgMode, 0x15171b));
  }, [bgMode]);

  const failed = checks ? checks.some((c) => !c.pass) : false;
  const vp = (
    <div className="viewport" style={{ position: 'relative', minHeight: 0, flex: 1 }}>
      <div ref={host} style={{ position: 'absolute', inset: 0 }} />
      {overlay}
      {debugMap && (
        <button
          type="button"
          onClick={onExitDebug}
          style={{ position: 'absolute', top: 76, right: 8, zIndex: 3, background: 'var(--warn)', color: 'var(--on-accent)', border: 0, borderRadius: 6, padding: '4px 10px', fontSize: 11 }}
          title="Exit debug view"
        >
          DEBUG: {debugMap} alone on LOD0 (unlit) · ✕
        </button>
      )}
      <div style={{ position: 'absolute', top: 8, left: 8, display: 'flex', gap: 4, zIndex: 2 }}>
        {LODS.map((l) => (
          <button
            key={l}
            type="button"
            className={lod === l ? 'primary' : ''}
            disabled={!cache.current.objs[l]}
            onClick={() => setLod(l)}
            style={{ padding: '2px 8px', fontSize: 12 }}
            title={`Show exported ${l.toUpperCase()}`}
          >
            {l.toUpperCase()}
            {(() => {
              const n = manifest?.tris?.[l] ?? loaded[l];
              return n != null ? ` · ${Number(n).toLocaleString()} tris` : '';
            })()}
          </button>
        ))}
      </div>
      <ViewMenu
        proxyOn={proxyOn}
        onToggleProxy={onToggleProxy ?? null}
        proxyTitle={proxyOn ? `Quick preview (live cone${proxy && !('kind' in proxy) && proxy.snag_top_chance >= 0.5 ? ', snag approx.' : ''})${onToggleProxy ? ' — click for Export preview mesh' : ' — run Export preview for the real mesh'}` : 'Showing Export preview mesh — click for Quick preview'}
        groundControl={groundControl}
        light={lightPreset}
        onLightChange={(l) => setLightPreset((l || 'studio') as LightPreset)}
        lightTitle={LIGHT_PRESETS[lightPreset].title}
        bg={bgMode}
        onBgChange={setBgMode}
      />
      {badge && (
        <div className="viewport-overlay" style={{ zIndex: 2 }}>
          <div className="viewport-badge" style={{ marginTop: 40 }} title="Model shown in the preview (moved below the LOD buttons in 0.1.75 so it no longer covers the LOD0 tris readout)">
            <span style={{ padding: '3px 8px', borderRadius: 4, background: 'var(--warn)', color: 'var(--on-accent)', fontSize: 12 }}>{badge}</span>
          </div>
        </div>
      )}
      {checks && !proxyOn && (
        <div style={{ position: 'absolute', left: 8, bottom: 8, right: 8, zIndex: 2, display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center', ...(collapsibleChecks && !checksOpen ? { right: 'auto' } : {}) }}>
          <span
            role={collapsibleChecks ? 'button' : undefined}
            tabIndex={collapsibleChecks ? 0 : undefined}
            aria-expanded={collapsibleChecks ? checksOpen : undefined}
            title={collapsibleChecks ? (checksOpen ? 'Hide the individual checks' : 'Show every check') : undefined}
            onClick={collapsibleChecks ? () => setChecksOpen((o) => !o) : undefined}
            onKeyDown={collapsibleChecks ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setChecksOpen((o) => !o); } } : undefined}
            style={{ padding: '3px 8px', borderRadius: 4, fontWeight: 700, fontSize: 12, cursor: collapsibleChecks ? 'pointer' : undefined, background: failed ? 'var(--danger-fill)' : checks.some((c) => c.warn) ? 'var(--warn)' : 'var(--moss)', color: failed ? 'var(--text)' : 'var(--on-accent)' }}>
            {failed ? 'Export FAILED' : checks.some((c) => c.warn) ? 'Checks PASS (warnings)' : 'Checks PASS'}
            {collapsibleChecks && ` (${failed ? `${checks.filter((c) => !c.pass && !c.na).length} failed of ${checks.length}` : checks.length}) ${checksOpen ? '▾' : '▸'}`}
          </span>
          {(!collapsibleChecks || checksOpen) && checks.map((c) => (
            <span
              key={c.id}
              title={c.detail}
              style={{ padding: '3px 8px', borderRadius: 4, fontSize: 11, background: c.na ? 'var(--bg-hover)' : !c.pass ? 'var(--danger-fill)' : c.warn ? 'var(--warn)' : 'var(--moss)', color: c.na || !c.pass ? 'var(--text)' : 'var(--on-accent)' }}
            >
              {c.na ? 'N/A' : c.pass && c.warn ? '⚠' : c.pass ? '✓' : '✗'} {c.label}
            </span>
          ))}
          {(!collapsibleChecks || checksOpen) && manifest && (() => {
            // Compare against the current version of THAT exporter (tree_exporter / export_bush), read from the
            // exporter files at build time (vite.config.ts __EXPORTER_CURRENT__), never a hard-coded number.
            // 0.1.70: letter suffixes ("v2.8.8f") are part of the version on both sides (src/lib/exporterVersion.ts).
            const chip = exporterChip(manifest.exporter, __EXPORTER_CURRENT__);
            return (
              <span data-testid="exporter-chip" style={{ fontSize: 11, padding: '2px 6px', borderRadius: 4, background: chip.old ? 'var(--warn)' : 'var(--moss)', color: 'var(--on-accent)' }} title={chip.title}>
                {chip.label}{chip.old ? ' · old exporter' : ''}
              </span>
            );
          })()}
          {(!collapsibleChecks || checksOpen) && manifest?.sink_m != null && (
            <span style={{ fontSize: 11, opacity: 0.8, marginLeft: 6 }}>
              sink {Number(manifest.sink_m).toFixed(3)} m{manifest.sink_auto ? ' (auto)' : ''} · flare {Number(manifest.flare_radius_m ?? 0).toFixed(2)} m
              {manifest.age_class ? ` · ${String(manifest.age_class).replace('_', ' ')}` : ''}
              {(() => {
                const st = manifest.snag_top as { built?: boolean; chance?: number; spikes?: number; dead_length_m?: number } | undefined;
                if (!st || typeof st !== 'object') return '';
                return st.built
                  ? ` · snag top: ${st.spikes ?? '?'} spikes, ${Number(st.dead_length_m ?? 0).toFixed(1)} m dead (chance ${Number(st.chance ?? 0).toFixed(2)})`
                  : ` · no snag top (chance ${Number(st.chance ?? 0).toFixed(2)})`;
              })()}
            </span>
          )}
        </div>
      )}
      {!packDir && !proxyOn && (
        <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: 'var(--text-muted)', pointerEvents: 'none' }}>
          Preview export or Export a tree to see LOD0–LOD2 here.
        </div>
      )}
    </div>
  );
  // 0.1.28: right-hand dock column (Foliage textures) beside the viewport, so the panel never covers the model.
  // 0.1.29: ALWAYS the same wrapper element. 0.1.28 returned `vp` bare until `dock` arrived (Bush panel params load async),
  // then wrapped it: React remounted the viewport subtree after the one-shot WebGL setup had run, so a fresh empty host
  // div covered the old canvas (no orbit/zoom) and the ResizeObserver watched a detached node. `display: contents`
  // keeps the Rocks / Trees grid layout identical when there is no dock.
  return (
    <div className={dock ? 'viewport-row' : undefined} style={dock ? undefined : { display: 'contents' }}>
      {vp}
      {dock}
    </div>
  );
}
