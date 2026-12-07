import { useEffect, useRef, useState, type ReactNode } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { loadTextureFile } from '../lib/loadPbrMaps';
import { PreviewGround } from '../lib/previewGround';
import { BG_LABEL, LIGHT_PRESETS, SKY_LIGHT, horizonColor, setViewLook, skyGradient, useViewLook, type BgMode, type LightPreset } from '../lib/viewLook';
import { GRASS_COLS } from '../lib/grassTypes';

/** Preview cap: above this the scatter is thinned evenly (hint shown). */
const MAX_CARDS = 90_000;
const DARK_BG = 0x15171b;
export const GRASS_DISTANCES = [5, 50, 300] as const;

type Props = {
  atlas: { data: Uint8Array; trans: Uint8Array | null; size: number; layout?: 'strip' | 'grid' } | null;
  width: number;
  height: number;
  density: number;
  lodDistance: number;
  seed: number;
  distance: number;
  onDistance: (d: number) => void;
  groundTexture?: { path: string | null; tileM: number; showGrid?: boolean } | null;
  groundControl?: ReactNode;
  overlay?: ReactNode;
  onStatus?: (m: string, tone?: 'ok' | 'err' | 'busy' | 'idle') => void;
};

function rng(seed: number) {
  let a = (seed * 2654435761) | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Camera for a viewing distance: eye a little above the grass, looking at the patch centre. */
function cameraFor(d: number) {
  const elev = d <= 6 ? 0.22 : d <= 60 ? 0.2 : 0.16;
  return { pos: new THREE.Vector3(0, Math.max(1.2, Math.sin(elev) * d), Math.cos(elev) * d), target: new THREE.Vector3(0, d <= 6 ? 0.25 : 0, 0) };
}

/** Merged crossed-quad cards (2 quads each) scattered over a disc; skips cards beyond lodDistance from the camera. */
function buildCards(o: { width: number; height: number; density: number; lodDistance: number; seed: number; radius: number; cam: THREE.Vector3; strip: boolean; size: number }) {
  const area = Math.PI * o.radius * o.radius;
  const want = Math.max(0, o.density) * area;
  const n = Math.min(MAX_CARDS, Math.floor(want));
  const R = rng(o.seed + 1);
  const pos: number[] = [], uv: number[] = [], idx: number[] = [];
  let v = 0;
  const S = GRASS_COLS[3];
  for (let i = 0; i < n; i++) {
    const rr = o.radius * Math.sqrt(R()), th = R() * Math.PI * 2;
    const x = Math.cos(th) * rr, z = Math.sin(th) * rr;
    if (Math.hypot(x - o.cam.x, z - o.cam.z) > o.lodDistance) continue;
    const cell = Math.floor(R() * 9), r = Math.floor(cell / 3), c = cell % 3;
    // TF3 shader: random rotation and 0.8-1.2 scale. Strip: every card draws the whole sheet (like the game).
    const sc = o.strip ? 0.8 + R() * 0.4 : 0.8 + R() * 0.45, w = o.width * sc, h = o.height * sc, rot = R() * Math.PI;
    const u0 = o.strip ? 0 : GRASS_COLS[c] / S, u1 = o.strip ? 1 : GRASS_COLS[c + 1] / S, vt = o.strip ? 0 : GRASS_COLS[r] / S, vb = o.strip ? 1 : GRASS_COLS[r + 1] / S;
    const flip = R() < 0.5;
    // grid: tufts stand 6 px above the cell bottom; strip: roots 1-2 px above the sheet bottom (preview maps are upright)
    const drop = o.strip ? (2 / o.size) * h : (6 / (GRASS_COLS[r + 1] - GRASS_COLS[r])) * h;
    for (let q = 0; q < 2; q++) {
      const a = rot + q * (Math.PI / 2), dx = (Math.cos(a) * w) / 2, dz = (Math.sin(a) * w) / 2;
      pos.push(x - dx, -drop, z - dz, x + dx, -drop, z + dz, x + dx, h - drop, z + dz, x - dx, h - drop, z - dz);
      const ua = flip ? u1 : u0, ub = flip ? u0 : u1;
      uv.push(ua, vb, ub, vb, ub, vt, ua, vt);
      idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
      v += 4;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  // Up-facing normals: soft, even grass lighting from both sides of the card.
  const nrm = new Float32Array(pos.length);
  for (let i = 1; i < nrm.length; i += 3) nrm[i] = 1;
  g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
  g.setIndex(idx);
  return { geo: g, cards: v / 8, thinned: want > MAX_CARDS ? n / area : null };
}

export default function GrassViewport({ atlas, width, height, density, lodDistance, seed, distance, onDistance, groundTexture = null, groundControl, overlay, onStatus }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const three = useRef<{
    renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls;
    hemi: THREE.HemisphereLight; sun: THREE.DirectionalLight; ground: PreviewGround; mat: THREE.MeshStandardMaterial; mesh: THREE.Mesh;
  } | null>(null);
  const shared = useViewLook();
  const lightPreset: LightPreset = shared?.light ?? 'game';
  const bgMode: BgMode = shared?.bg ?? 'gradient';
  const [info, setInfo] = useState<{ cards: number; thinned: number | null }>({ cards: 0, thinned: null });

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 4000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.maxPolarAngle = Math.PI * 0.49;
    const hemi = new THREE.HemisphereLight(0xdfe8ff, 0x3a3326, 1.4);
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    scene.add(hemi, sun);
    const ground = new PreviewGround({ cell: 2, gridY: 0.01, initialR: 30 });
    scene.add(ground.group);
    const mat = new THREE.MeshStandardMaterial({ alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.85, metalness: 0 });
    // Grass lighting (preview): three flips the normal on back faces of DoubleSide materials (faceDirection), so with
    // up-facing card normals every back face pointed DOWN and only got the hemisphere ground colour = near-black clumps.
    // Keep the up normal on both sides, and add a translucency-driven backlight/fill so shade never drops below the tint.
    const transTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
    transTex.needsUpdate = true;
    const uTrans = { value: transTex as THREE.Texture };
    const uBack = { value: 0.35 };
    mat.userData.uTrans = uTrans;
    mat.onBeforeCompile = (sh) => {
      sh.uniforms.uTrans = uTrans;
      sh.uniforms.uBack = uBack;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uTrans;\nuniform float uBack;')
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize( vNormal );')
        .replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\n#ifdef USE_MAP\nfloat grassTr = texture2D( uTrans, vMapUv ).r;\n#else\nfloat grassTr = 0.0;\n#endif\ntotalEmissiveRadiance += diffuseColor.rgb * ( 0.12 + uBack * grassTr );',
        );
    };
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
    mesh.renderOrder = 2;
    mesh.visible = false;
    scene.add(mesh);
    three.current = { renderer, scene, camera, controls, hemi, sun, ground, mat, mesh };
    const resize = () => {
      const w = el.clientWidth || 1, h = el.clientHeight || 1;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    let raf = 0;
    const loop = () => {
      controls.update();
      renderer.render(scene, camera);
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      controls.dispose();
      mesh.geometry.dispose();
      mat.map?.dispose();
      uTrans.value.dispose();
      mat.dispose();
      ground.dispose();
      renderer.dispose();renderer.forceContextLoss();
      el.removeChild(renderer.domElement);
      three.current = null;
    };
  }, []);

  // Atlas -> texture (mipmapped like the DDS chain; alpha test 0.5 like TF3).
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    const old = t.mat.map;
    if (atlas) {
      const tex = new THREE.DataTexture(new Uint8Array(atlas.data), atlas.size, atlas.size, THREE.RGBAFormat);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.generateMipmaps = true;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.magFilter = THREE.LinearFilter;
      tex.anisotropy = t.renderer.capabilities.getMaxAnisotropy();
      tex.needsUpdate = true;
      t.mat.map = tex;
      const u = t.mat.userData.uTrans as { value: THREE.Texture };
      if (atlas.trans) {
        const tt = new THREE.DataTexture(new Uint8Array(atlas.trans), atlas.size, atlas.size, THREE.RGBAFormat);
        tt.generateMipmaps = true;
        tt.minFilter = THREE.LinearMipmapLinearFilter;
        tt.magFilter = THREE.LinearFilter;
        tt.needsUpdate = true;
        u.value.dispose();
        u.value = tt;
      }
    } else t.mat.map = null;
    t.mesh.visible = !!atlas;
    t.mat.needsUpdate = true;
    old?.dispose();
  }, [atlas]);

  // Camera + ground radius per viewing distance.
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    const { pos, target } = cameraFor(distance);
    t.camera.position.copy(pos);
    t.controls.target.copy(target);
    t.camera.near = distance <= 10 ? 0.05 : 0.3;
    t.camera.updateProjectionMatrix();
    t.ground.setRadius(Math.max(20, distance * 2.2));
  }, [distance]);

  // Scatter.
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    const radius = Math.max(20, distance * 2.2) * 0.75;
    const { geo, cards, thinned } = buildCards({ width, height, density, lodDistance, seed, radius, cam: cameraFor(distance).pos, strip: atlas?.layout !== 'grid', size: atlas?.size ?? 1024 });
    t.mesh.geometry.dispose();
    t.mesh.geometry = geo;
    setInfo({ cards, thinned });
  }, [width, height, density, lodDistance, seed, distance, atlas?.layout, atlas?.size]);

  // Ground texture (shared preview ground).
  const groundPath = groundTexture?.path ?? null;
  const groundTile = Math.max(0.1, groundTexture?.tileM ?? 2);
  const showGrid = groundTexture?.showGrid !== false;
  useEffect(() => {
    if (three.current) three.current.ground.grid.visible = showGrid;
  }, [showGrid]);
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    let cancelled = false;
    const plain = () => {
      const old = t.ground.mat.map;
      t.ground.mat.map = null;
      t.ground.mat.color.setHex(0x1a1a22);
      t.ground.mat.opacity = 0.85;
      t.ground.mat.needsUpdate = true;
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
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = t.renderer.capabilities.getMaxAnisotropy();
      t.ground.setTile(groundTile);
      const old = t.ground.mat.map;
      t.ground.mat.map = tex;
      t.ground.mat.color.setHex(0xffffff);
      t.ground.mat.opacity = 1;
      t.ground.mat.needsUpdate = true;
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

  // Shared light + sky (lib/viewLook), same as Rocks/Trees.
  useEffect(() => {
    const t = three.current;
    if (!t) return;
    const p = LIGHT_PRESETS[lightPreset];
    const el = (p.sunDeg * Math.PI) / 180, az = Math.atan2(20, 30), d = 70;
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
    t.scene.background = bgMode === 'gradient' ? skyGradient() : new THREE.Color(bgMode === 'sky' ? SKY_LIGHT : DARK_BG);
    t.ground.setHorizon(horizonColor(bgMode, DARK_BG));
  }, [bgMode]);

  return (
    <div className="viewport" style={{ position: 'relative', minHeight: 0, flex: 1 }}>
      <div ref={host} style={{ position: 'absolute', inset: 0 }} />
      {overlay}
      <div style={{ position: 'absolute', top: 8, right: 8, display: 'flex', gap: 4, zIndex: 2, alignItems: 'center', fontSize: 11 }}>
        {GRASS_DISTANCES.map((d) => (
          <button key={d} type="button" className={distance === d ? 'primary' : ''} style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => onDistance(d)} title={`View the grass layer from ${d} m`}>
            {d} m
          </button>
        ))}
        <input
          type="range"
          min={2}
          max={400}
          step={1}
          value={distance}
          aria-label="Viewing distance"
          title={`Viewing distance ${distance} m`}
          onChange={(e) => onDistance(Number(e.target.value))}
          style={{ width: 110 }}
        />
      </div>
      <div style={{ position: 'absolute', top: 42, right: 8, display: 'flex', gap: 4, zIndex: 2, alignItems: 'center', fontSize: 11 }}>
        <select value={lightPreset} onChange={(e) => setViewLook({ light: e.target.value as LightPreset, bg: bgMode })} title={LIGHT_PRESETS[lightPreset].title} style={{ fontSize: 11 }}>
          {(Object.keys(LIGHT_PRESETS) as LightPreset[]).map((k) => (
            <option key={k} value={k} title={LIGHT_PRESETS[k].title}>
              {LIGHT_PRESETS[k].label}
            </option>
          ))}
        </select>
        {(Object.keys(BG_LABEL) as BgMode[]).map((b) => (
          <button key={b} type="button" className={bgMode === b ? 'primary' : ''} onClick={() => setViewLook({ light: lightPreset, bg: b })} style={{ fontSize: 11, padding: '2px 6px' }} title={`Background: ${BG_LABEL[b]}`}>
            {BG_LABEL[b]}
          </button>
        ))}
      </div>
      <div className="viewport-overlay" style={{ zIndex: 2 }}>
        <div className="viewport-badge">
          <span className="chip" title="Crossed cards with the built atlas, alpha test 0.5 (approximation of TF3's grass, not the game renderer)">
            {distance} m · {info.cards.toLocaleString()} cards{info.thinned != null ? ` · thinned to ${info.thinned.toFixed(2)}/m² for preview` : ''}
          </span>
          {groundControl && (
            <span className="viewport-ground" style={{ pointerEvents: 'auto' }}>
              {groundControl}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
