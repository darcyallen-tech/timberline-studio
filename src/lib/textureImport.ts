import type { SetMapSlot, TextureSetInfo } from '../types/api';

type Api = NonNullable<typeof window.rockStudio>;
import {
  DEFAULT_DERIVE,
  autoDetect,
  baseName,
  buildMgaPng,
  decodeImage,
  deriveFromAlbedo,
  renderSetThumb,
  rgbaToPng,
  type DeriveOptions,
  type Generated,
} from './textureSetTools';

type Files = Partial<Record<SetMapSlot, string>>;

const GEN_SLOTS: SetMapSlot[] = ['normal', 'roughness', 'height', 'ao', 'metal'];

export function prettyName(dirOrFile: string): string {
  const b = baseName(dirOrFile).replace(/\.[^.]+$/, '').replace(/^fal-ai-/, '').replace(/[-_]+/g, ' ');
  return b.replace(/\b\w/g, (c) => c.toUpperCase()).trim() || 'Texture Set';
}

async function toPngs(gen: Generated) {
  const out: Partial<Record<SetMapSlot, ArrayBuffer>> = {};
  for (const k of Object.keys(gen) as SetMapSlot[]) out[k] = await rgbaToPng(gen[k]!);
  return out;
}

/**
 * Non-interactive import of one folder of maps (batch import).
 * Auto-detects slots; missing normal/roughness/height are generated from the albedo.
 * Returns null when no albedo could be identified.
 */
export async function quickImportImages(
  api: Api,
  images: string[],
  name: string,
  folder: string,
): Promise<TextureSetInfo | null> {
  if (!images.length) return null;
  const det = images.length === 1 ? { assigned: { albedo: images[0] } as Files } : await autoDetect(api, images);
  const files: Files = det.assigned;
  if (!files.albedo) return null;
  const alb = await decodeImage(api, files.albedo);
  let useGen: Generated = {};
  if (alb) {
    const g = deriveFromAlbedo(alb, DEFAULT_DERIVE);
    for (const k of GEN_SLOTS) if (!files[k] && g[k] && k !== 'metal') useGen[k] = g[k];
  }
  const [mgaPng, thumbPng] = await Promise.all([
    buildMgaPng(api, files, useGen),
    renderSetThumb(api, files, useGen),
  ]);
  const generated = await toPngs(useGen);
  return api.saveTextureSet({
    name,
    files,
    mgaPng,
    thumbPng,
    generated,
    deriveOptions: Object.keys(generated).length ? DEFAULT_DERIVE : undefined,
    folder,
  });
}

/**
 * Re-generate maps of a set from its albedo: re-derives previously derived slots
 * plus any missing normal/roughness/height; then rebuilds MGA + thumbnail.
 * Source maps that came from real files are kept.
 */
export async function regenerateSet(api: Api, set: TextureSetInfo): Promise<TextureSetInfo> {
  const albPath = set.files?.albedo || set.albPath;
  if (!albPath) throw new Error('Set has no albedo to generate from');
  const alb = await decodeImage(api, albPath);
  if (!alb) throw new Error('Could not decode the albedo');
  const opts = { ...DEFAULT_DERIVE, ...((set.deriveOptions as Partial<DeriveOptions>) || {}) };
  const g = deriveFromAlbedo(alb, opts);
  const derived = new Set(set.derived ?? []);
  const files: Files = { ...(set.files ?? {}), albedo: albPath };
  if (!files.normal && set.nrmPath && !derived.has('normal')) files.normal = set.nrmPath;
  const useGen: Generated = {};
  for (const k of ['normal', 'roughness', 'height'] as SetMapSlot[]) {
    if ((derived.has(k) || !files[k]) && g[k]) {
      useGen[k] = g[k];
      delete files[k];
    }
  }
  for (const k of ['ao', 'metal'] as SetMapSlot[]) {
    if (derived.has(k) && g[k]) {
      useGen[k] = g[k];
      delete files[k];
    }
  }
  const [mgaPng, thumbPng] = await Promise.all([
    buildMgaPng(api, files, useGen),
    renderSetThumb(api, files, useGen),
  ]);
  return api.updateTextureSetMaps({
    setId: set.id,
    generated: await toPngs(useGen),
    mgaPng,
    thumbPng,
    deriveOptions: opts,
  });
}
