import * as THREE from 'three';
import type { TextureMapping } from '../types/api';
import { glossRange,
  MAX_OVERLAY_LAYERS,
  OVERLAY_GLSL,
  OVERLAY_TYPE_INDEX,
  overlayFragment,
  type OverlayStack,
} from './overlays';

export const DEFAULT_MAPPING: TextureMapping = {
  mode: 'triplanar',
  scale: 1,
  rotation: 0,
  blend: 4,
};

export function normalizeMapping(
  raw: Partial<TextureMapping> | null | undefined,
): TextureMapping {
  const m = { ...DEFAULT_MAPPING, ...(raw ?? {}) };
  return {
    mode: m.mode === 'uv' ? 'uv' : 'triplanar',
    scale: clamp(Number(m.scale) || 1, 0.1, 4),
    rotation: clamp(Number(m.rotation) || 0, 0, 360),
    blend: clamp(Number(m.blend) || 4, 1, 16),
  };
}

function clamp(v: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, v));
}

type TriUniforms = {
  uTriEnabled: { value: number };
  uTriScale: { value: number };
  uTriRot: { value: number };
  uTriBlend: { value: number };
};

/**
 * Inject world-space triplanar (box) projection into a MeshStandardMaterial.
 * Albedo, normal (whiteout blend), roughness/metalness and AO are sampled
 * with three planar projections blended by |N|^blend. A uniform toggles
 * triplanar vs. the mesh UVs, so changing controls never recompiles.
 */
export function applyTriplanar(
  mat: THREE.MeshStandardMaterial,
  mapping: TextureMapping,
): void {
  const u: TriUniforms = {
    uTriEnabled: { value: 0 },
    uTriScale: { value: 1 },
    uTriRot: { value: 0 },
    uTriBlend: { value: 4 },
  };
  mat.userData.triplanar = u;
  setTriplanarUniforms(mat, mapping);
  const ov = makeOverlayUniforms();
  mat.userData.overlay = ov;
  if (lastOverlayState) writeOverlayUniforms(ov, lastOverlayState);

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u, ov);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vTriPos;
varying vec3 vTriNrm;`,
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vTriPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
vTriNrm = normalize(mat3(modelMatrix) * objectNormal);`,
      );

    const header = `
varying vec3 vTriPos;
varying vec3 vTriNrm;
uniform float uTriEnabled;
uniform float uTriScale;
uniform float uTriRot;
uniform float uTriBlend;
vec2 triRot(vec2 p) {
  float c = cos(uTriRot), s = sin(uTriRot);
  return mat2(c, -s, s, c) * p;
}
vec3 triW() {
  vec3 w = pow(abs(normalize(vTriNrm)), vec3(uTriBlend));
  return w / max(w.x + w.y + w.z, 1e-5);
}
vec4 triSample(sampler2D t) {
  vec3 p = vTriPos * uTriScale;
  vec3 w = triW();
  return texture2D(t, triRot(p.zy)) * w.x
       + texture2D(t, triRot(p.xz)) * w.y
       + texture2D(t, triRot(p.xy)) * w.z;
}
`;
    let fs = shader.fragmentShader.replace(
      '#include <common>',
      `#include <common>${header}${OVERLAY_GLSL}`,
    );

    fs = fs.replace(
      '#include <map_fragment>',
      `#ifdef USE_MAP
  vec4 sampledDiffuseColor = uTriEnabled > 0.5 ? triSample(map) : texture2D(map, vMapUv);
  diffuseColor *= sampledDiffuseColor;
#endif
${overlayFragment()}`,
    );
    fs = fs.replace(
      '#include <roughnessmap_fragment>',
      `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  vec4 texelRoughness = uTriEnabled > 0.5 ? triSample(roughnessMap) : texture2D(roughnessMap, vRoughnessMapUv);
  roughnessFactor *= texelRoughness.g;
#endif
  if (uLook.w > 0.0) {
    // Same as the export MGA bake: gloss = gMin + (gMax - gMin) * cleanGloss
    float gMax = uLook.w;
    float gMin = min(gMax, 0.04 * gMax / 0.18);
    roughnessFactor = 1.0 - (gMin + (gMax - gMin) * (1.0 - clamp(roughnessFactor, 0.0, 1.0)));
  }
  roughnessFactor = roughnessFactor * ovRA + ovRB;`,
    );
    fs = fs.replace(
      '#include <metalnessmap_fragment>',
      `float metalnessFactor = metalness;
#ifdef USE_METALNESSMAP
  vec4 texelMetalness = uTriEnabled > 0.5 ? triSample(metalnessMap) : texture2D(metalnessMap, vMetalnessMapUv);
  metalnessFactor *= texelMetalness.b;
#endif`,
    );
    fs = fs.replace(
      '#include <aomap_fragment>',
      `#ifdef USE_AOMAP
  float ambientOcclusion = ((uTriEnabled > 0.5 ? triSample(aoMap).r : texture2D(aoMap, vAoMapUv).r) - 1.0) * aoMapIntensity + 1.0;
  reflectedLight.indirectDiffuse *= ambientOcclusion;
  #if defined( USE_CLEARCOAT )
    clearcoatSpecularIndirect *= ambientOcclusion;
  #endif
  #if defined( USE_SHEEN )
    sheenSpecularIndirect *= ambientOcclusion;
  #endif
  #if defined( USE_ENVMAP ) && defined( STANDARD )
    float dotNV = saturate( dot( geometryNormal, geometryViewDir ) );
    reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNV, ambientOcclusion, material.roughness );
  #endif
#endif`,
    );
    // Normal: whiteout-blended triplanar in world space → view space.
    fs = fs.replace(
      '#include <normal_fragment_maps>',
      `#ifdef USE_NORMALMAP_TANGENTSPACE
if (uTriEnabled > 0.5) {
  vec3 p = vTriPos * uTriScale;
  vec3 nW = normalize(vTriNrm);
  vec3 w = triW();
  float c = cos(uTriRot), s = sin(uTriRot);
  mat2 ir = mat2(c, s, -s, c);
  vec3 tx = texture2D(normalMap, triRot(p.zy)).xyz * 2.0 - 1.0;
  vec3 ty = texture2D(normalMap, triRot(p.xz)).xyz * 2.0 - 1.0;
  vec3 tz = texture2D(normalMap, triRot(p.xy)).xyz * 2.0 - 1.0;
  tx.xy = ir * tx.xy * normalScale; ty.xy = ir * ty.xy * normalScale; tz.xy = ir * tz.xy * normalScale;
  // Whiteout blend (Ben Golus, "Normal Mapping for a Triplanar Shader")
  tx = vec3(tx.xy + nW.zy, abs(tx.z) * nW.x);
  ty = vec3(ty.xy + nW.xz, abs(ty.z) * nW.y);
  tz = vec3(tz.xy + nW.xy, abs(tz.z) * nW.z);
  vec3 wn = normalize(tx.zyx * w.x + ty.xzy * w.y + tz.xyz * w.z);
  normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
} else {
  vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
  mapN.xy *= normalScale;
  normal = normalize( tbn * mapN );
}
#else
#include <normal_fragment_maps>
#endif
  normal = normalize(mix(normal, normalize((viewMatrix * vec4(normalize(vTriNrm), 0.0)).xyz) * (gl_FrontFacing ? 1.0 : -1.0), ovFlat));`,
    );
    shader.fragmentShader = fs;
  };
  mat.customProgramCacheKey = () => 'rs-triplanar-v2';
  mat.needsUpdate = true;
}

export function setTriplanarUniforms(
  mat: THREE.Material,
  mapping: TextureMapping,
): void {
  const u = mat.userData?.triplanar as TriUniforms | undefined;
  if (!u) return;
  const m = normalizeMapping(mapping);
  u.uTriEnabled.value = m.mode === 'triplanar' ? 1 : 0;
  u.uTriScale.value = m.scale;
  u.uTriRot.value = (m.rotation * Math.PI) / 180;
  u.uTriBlend.value = m.blend;
}

/** Update triplanar uniforms on every material under root. */
export function updateTriplanarOnObject(
  root: THREE.Object3D,
  mapping: TextureMapping,
): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    mats.forEach((m) => m && setTriplanarUniforms(m, mapping));
  });
}

// ——— Overlay / Look uniforms ———

type OvUniforms = Record<string, { value: unknown }>;

let whiteTex: THREE.DataTexture | null = null;
function white(): THREE.DataTexture {
  if (!whiteTex) {
    whiteTex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    whiteTex.needsUpdate = true;
  }
  return whiteTex;
}

function makeOverlayUniforms(): OvUniforms {
  const z = () => new Array(MAX_OVERLAY_LAYERS).fill(0);
  const u: OvUniforms = {
    uOvCount: { value: 0 },
    uOvType: { value: z() },
    uOvAmt: { value: z() },
    uOvSoft: { value: z() },
    uOvScale: { value: z() },
    uOvSeed: { value: z() },
    uOvTexScale: { value: z() },
    uOvHasTex: { value: z() },
    uOvP: { value: Array.from({ length: MAX_OVERLAY_LAYERS }, () => new THREE.Vector4()) },
    uOvTint: { value: Array.from({ length: MAX_OVERLAY_LAYERS }, () => new THREE.Color(1, 1, 1)) },
    uOvY: { value: new THREE.Vector2(0, 1) },
    uOvUphill: { value: new THREE.Vector2(0, 1) },
    uLook: { value: new THREE.Vector4(0, 0, 0, 0) },
    uLookTint: { value: new THREE.Color(1, 1, 1) },
  };
  for (let i = 0; i < MAX_OVERLAY_LAYERS; i++) u[`uOvTex${i}`] = { value: white() };
  return u;
}

export type OverlayState = {
  stack: OverlayStack;
  /** setId → loaded overlay albedo texture (sRGB, repeat). */
  textures: Map<string, THREE.Texture>;
  minY: number;
  maxY: number;
  uphill: [number, number];
};

let lastOverlayState: OverlayState | null = null;

function writeOverlayUniforms(u: OvUniforms, st: OverlayState) {
  const layers = st.stack.layers.filter((l) => l.enabled).slice(0, MAX_OVERLAY_LAYERS);
  u.uOvCount.value = layers.length;
  layers.forEach((l, i) => {
    (u.uOvType.value as number[])[i] = OVERLAY_TYPE_INDEX[l.type];
    (u.uOvAmt.value as number[])[i] = l.amount;
    (u.uOvSoft.value as number[])[i] = l.softness;
    (u.uOvScale.value as number[])[i] = l.scale;
    (u.uOvSeed.value as number[])[i] = l.seed;
    (u.uOvTexScale.value as number[])[i] = l.texScale;
    (u.uOvP.value as THREE.Vector4[])[i].set(l.p[0], l.p[1], l.p[2], l.p[3]);
    (u.uOvTint.value as THREE.Color[])[i].set(l.tint);
    const tex = l.setId ? st.textures.get(l.setId) : undefined;
    (u.uOvHasTex.value as number[])[i] = tex ? 1 : 0;
    u[`uOvTex${i}`].value = tex ?? white();
  });
  (u.uOvY.value as THREE.Vector2).set(st.minY, st.maxY);
  (u.uOvUphill.value as THREE.Vector2).set(st.uphill[0], st.uphill[1]);
  const lk = st.stack.look;
  (u.uLook.value as THREE.Vector4).set(lk.shade, lk.saturation, lk.tintAmount, glossRange(lk).max || 1e-4);
  (u.uLookTint.value as THREE.Color).set(lk.tint);
}

/** Push overlay/look state to every triplanar material under root (no recompile). */
export function updateOverlaysOnObject(root: THREE.Object3D, st: OverlayState): void {
  lastOverlayState = st;
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      const u = m?.userData?.overlay as OvUniforms | undefined;
      if (u) writeOverlayUniforms(u, st);
    }
  });
}

/** Make sure every MeshStandardMaterial under root has the shader injection. */
export function ensureTriplanarOnObject(root: THREE.Object3D, mapping: TextureMapping): void {
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (m && (m as THREE.MeshStandardMaterial).isMeshStandardMaterial && !m.userData?.triplanar) {
        applyTriplanar(m as THREE.MeshStandardMaterial, mapping);
      }
    }
  });
}
