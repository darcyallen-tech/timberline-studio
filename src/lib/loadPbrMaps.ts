import * as THREE from 'three';
import { TGALoader } from 'three/examples/jsm/loaders/TGALoader.js';

export type PbrMaps = {
  map: THREE.Texture | null;
  normalMap: THREE.Texture | null;
  metalnessMap: THREE.Texture | null;
  roughnessMap: THREE.Texture | null;
  aoMap: THREE.Texture | null;
  /** All textures owned by this bundle (for dispose). */
  owned: THREE.Texture[];
  hasAny: boolean;
  hasAlbedo: boolean;
  hasNormal: boolean;
  hasMga: boolean;
};

type ReadBinaryApi = {
  readBinary: (filePath: string) => Promise<ArrayBuffer>;
  pathExists: (filePath: string) => Promise<boolean>;
};

function asArrayBuffer(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  const u8 = data as Uint8Array;
  return u8.buffer.slice(
    u8.byteOffset,
    u8.byteOffset + u8.byteLength,
  ) as ArrayBuffer;
}

function extOf(filePath: string): string {
  const base = filePath.split(/[/\\]/).pop() ?? '';
  const i = base.lastIndexOf('.');
  return i >= 0 ? base.slice(i + 1).toLowerCase() : '';
}

function mimeFor(ext: string): string {
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'tga':
      return 'image/x-tga';
    default:
      return 'application/octet-stream';
  }
}

type TgaParseResult = {
  data: Uint8Array;
  width: number;
  height: number;
  flipY?: boolean;
  generateMipmaps?: boolean;
};

/** Build a DataTexture from TGALoader.parse result (runtime returns texData, not DataTexture). */
function dataTextureFromTga(
  texData: TgaParseResult,
  colorSpace: THREE.ColorSpace,
): THREE.DataTexture {
  // Copy into a fresh ArrayBuffer-backed view for strict BufferSource typing
  const data = new Uint8Array(texData.data);
  const tex = new THREE.DataTexture(
    data,
    texData.width,
    texData.height,
    THREE.RGBAFormat,
  );
  tex.flipY = texData.flipY ?? true;
  tex.generateMipmaps = texData.generateMipmaps ?? true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = colorSpace;
  tex.needsUpdate = true;
  return tex;
}

async function loadImageTexture(
  ab: ArrayBuffer,
  ext: string,
  colorSpace: THREE.ColorSpace,
): Promise<THREE.Texture> {
  const blob = new Blob([ab], { type: mimeFor(ext) });
  const url = URL.createObjectURL(blob);
  try {
    const loader = new THREE.TextureLoader();
    const tex = await loader.loadAsync(url);
    tex.colorSpace = colorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    return tex;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Load a single map file (TGA via TGALoader.parse; PNG/JPG/WEBP via TextureLoader).
 */
export async function loadTextureFile(
  api: ReadBinaryApi,
  filePath: string | null | undefined,
  colorSpace: THREE.ColorSpace,
): Promise<THREE.Texture | null> {
  if (!filePath) return null;
  try {
    if (!(await api.pathExists(filePath))) return null;
    const raw = await api.readBinary(filePath);
    const ab = asArrayBuffer(raw);
    const ext = extOf(filePath);
    if (ext === 'tga') {
      const loader = new TGALoader();
      // @types/three types parse() as DataTexture, but the JS impl returns
      // { data, width, height, flipY, ... } consumed by DataTextureLoader.
      const parsed = loader.parse(ab) as unknown;
      if (parsed instanceof THREE.DataTexture) {
        parsed.colorSpace = colorSpace;
        parsed.wrapS = THREE.RepeatWrapping;
        parsed.wrapT = THREE.RepeatWrapping;
        parsed.needsUpdate = true;
        return parsed;
      }
      return dataTextureFromTga(parsed as TgaParseResult, colorSpace);
    }
    return await loadImageTexture(ab, ext, colorSpace);
  } catch (err) {
    console.warn('[loadPbrMaps] failed', filePath, err);
    return null;
  }
}

/** Read RGBA pixels from a texture (DataTexture or image-backed). */
export async function readRgba(tex: THREE.Texture): Promise<{
  data: Uint8Array;
  width: number;
  height: number;
} | null> {
  if (tex instanceof THREE.DataTexture && tex.image?.data) {
    const img = tex.image as {
      data: Uint8Array | Uint8ClampedArray;
      width: number;
      height: number;
    };
    const src = img.data;
    const data =
      src instanceof Uint8Array
        ? new Uint8Array(src)
        : new Uint8Array(src.buffer.slice(0));
    return { data, width: img.width, height: img.height };
  }
  const image = tex.image as
    | HTMLImageElement
    | ImageBitmap
    | HTMLCanvasElement
    | undefined;
  if (!image) return null;
  const width =
    'naturalWidth' in image
      ? image.naturalWidth || (image as HTMLImageElement).width
      : (image as ImageBitmap).width;
  const height =
    'naturalHeight' in image
      ? image.naturalHeight || (image as HTMLImageElement).height
      : (image as ImageBitmap).height;
  if (!width || !height) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(image as CanvasImageSource, 0, 0);
  const imgData = ctx.getImageData(0, 0, width, height);
  return { data: new Uint8Array(imgData.data.buffer), width, height };
}

function channelTexture(
  rgba: Uint8Array,
  width: number,
  height: number,
  pick: (r: number, g: number, b: number, a: number) => number,
  flipY: boolean,
): THREE.DataTexture {
  const out = new Uint8Array(width * height * 4);
  for (let i = 0, p = 0; i < width * height; i++, p += 4) {
    const v = pick(rgba[p], rgba[p + 1], rgba[p + 2], rgba[p + 3]);
    out[p] = v;
    out[p + 1] = v;
    out[p + 2] = v;
    out[p + 3] = 255;
  }
  const tex = new THREE.DataTexture(
    new Uint8Array(out),
    width,
    height,
    THREE.RGBAFormat,
  );
  tex.colorSpace = THREE.NoColorSpace;
  tex.flipY = flipY;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Unpack TF3 MGA (R=metal, G=gloss=1−roughness, B=AO) into three linear maps.
 * metalnessMap uses R; roughnessMap = inverted G; aoMap = B remapped to R.
 */
export async function unpackMga(
  mgaTex: THREE.Texture,
): Promise<{
  metalnessMap: THREE.DataTexture;
  roughnessMap: THREE.DataTexture;
  aoMap: THREE.DataTexture;
} | null> {
  const rgba = await readRgba(mgaTex);
  if (!rgba) return null;
  const flipY = mgaTex.flipY;
  const metalnessMap = channelTexture(
    rgba.data,
    rgba.width,
    rgba.height,
    (r) => r,
    flipY,
  );
  const roughnessMap = channelTexture(
    rgba.data,
    rgba.width,
    rgba.height,
    (_r, g) => 255 - g,
    flipY,
  );
  const aoMap = channelTexture(
    rgba.data,
    rgba.width,
    rgba.height,
    (_r, _g, b) => b,
    flipY,
  );
  return { metalnessMap, roughnessMap, aoMap };
}

export type MapPaths = {
  albPath?: string | null;
  nrmPath?: string | null;
  mgaPath?: string | null;
};

/** Load alb / nrm / mga in parallel and build a PbrMaps bundle. */
export async function loadPbrMaps(
  api: ReadBinaryApi,
  paths: MapPaths,
): Promise<PbrMaps> {
  const owned: THREE.Texture[] = [];

  const [alb, nrm, mga] = await Promise.all([
    loadTextureFile(api, paths.albPath, THREE.SRGBColorSpace),
    loadTextureFile(api, paths.nrmPath, THREE.NoColorSpace),
    loadTextureFile(api, paths.mgaPath, THREE.NoColorSpace),
  ]);

  if (alb) owned.push(alb);
  if (nrm) owned.push(nrm);

  let metalnessMap: THREE.Texture | null = null;
  let roughnessMap: THREE.Texture | null = null;
  let aoMap: THREE.Texture | null = null;
  let hasMga = false;

  if (mga) {
    owned.push(mga);
    try {
      const unpacked = await unpackMga(mga);
      if (unpacked) {
        metalnessMap = unpacked.metalnessMap;
        roughnessMap = unpacked.roughnessMap;
        aoMap = unpacked.aoMap;
        owned.push(metalnessMap, roughnessMap, aoMap);
        hasMga = true;
      }
    } catch (err) {
      console.warn('[loadPbrMaps] MGA unpack failed', err);
    }
  }

  return {
    map: alb,
    normalMap: nrm,
    metalnessMap,
    roughnessMap,
    aoMap,
    owned,
    hasAny: Boolean(alb || nrm || hasMga),
    hasAlbedo: Boolean(alb),
    hasNormal: Boolean(nrm),
    hasMga,
  };
}

/** Build a MeshStandardMaterial from PbrMaps. */
export function materialFromMaps(maps: PbrMaps): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({
    color: maps.hasAlbedo ? 0xffffff : 0x7a7a82,
    roughness: maps.roughnessMap ? 1 : 0.88,
    metalness: maps.metalnessMap ? 1 : 0.02,
    flatShading: false,
  });
  if (maps.map) mat.map = maps.map;
  if (maps.normalMap) {
    mat.normalMap = maps.normalMap;
    mat.normalScale = new THREE.Vector2(1, 1);
  }
  if (maps.metalnessMap) mat.metalnessMap = maps.metalnessMap;
  if (maps.roughnessMap) mat.roughnessMap = maps.roughnessMap;
  if (maps.aoMap) {
    mat.aoMap = maps.aoMap;
    mat.aoMapIntensity = 1;
  }
  mat.needsUpdate = true;
  return mat;
}

/** Ensure aoMap has a second UV set (duplicate uv → uv2). */
export function ensureUv2(geometry: THREE.BufferGeometry): void {
  if (!geometry.getAttribute('uv')) return;
  if (geometry.getAttribute('uv2')) return;
  geometry.setAttribute('uv2', geometry.getAttribute('uv'));
}

/**
 * Apply ONE shared MeshStandardMaterial with maps to every mesh under root.
 * Disposes previous materials only (textures owned by PbrMaps bundle).
 */
export function applyMapsToObject(root: THREE.Object3D, maps: PbrMaps): void {
  if (!maps.hasAny) return;
  const shared = materialFromMaps(maps);
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    if (mesh.geometry) ensureUv2(mesh.geometry);
    const prev = mesh.material;
    mesh.material = shared;
    if (Array.isArray(prev)) {
      prev.forEach((m) => {
        if (m !== shared) m.dispose();
      });
    } else if (prev && prev !== shared) {
      prev.dispose();
    }
  });
}

/** Apply lit-grey fallback (no maps). */
export function applyGreyMaterial(root: THREE.Object3D): void {
  const shared = new THREE.MeshStandardMaterial({
    color: 0x7a7a82,
    roughness: 0.88,
    metalness: 0.02,
  });
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    const prev = mesh.material;
    mesh.material = shared;
    if (Array.isArray(prev)) {
      prev.forEach((m) => {
        if (m !== shared) m.dispose();
      });
    } else if (prev && prev !== shared) {
      prev.dispose();
    }
  });
}

export function disposeMaps(maps: PbrMaps | null | undefined): void {
  if (!maps) return;
  const seen = new Set<THREE.Texture>();
  for (const t of maps.owned) {
    if (seen.has(t)) continue;
    seen.add(t);
    t.dispose();
  }
  maps.owned.length = 0;
}

/**
 * Dispose geometry + materials on an object tree.
 * Does NOT dispose textures (caller owns those via disposeMaps).
 */
export function disposeObjectTree(obj: THREE.Object3D): void {
  const mats = new Set<THREE.Material>();
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    if (Array.isArray(mesh.material)) {
      mesh.material.forEach((m) => mats.add(m));
    } else if (mesh.material) {
      mats.add(mesh.material);
    }
  });
  mats.forEach((m) => m.dispose());
}
