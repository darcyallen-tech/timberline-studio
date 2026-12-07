/**
 * Direct generator "Save to…" targets other than a tree species.
 * Stores the library set id only. The texture file stays in the library.
 */
export const ASSET_TEXTURE_KEY = 'timberline.asset-texture-targets.v1';
export const ASSET_TEXTURE_EVENT = 'timberline:asset-texture-target';

export type AssetTextureKind = 'rock' | 'log' | 'stump';
export type AssetTextureTarget = { setId: string; name: string };
export type AssetTextureTargets = Partial<Record<AssetTextureKind, AssetTextureTarget>>;

const KINDS: AssetTextureKind[] = ['rock', 'log', 'stump'];

function isKind(v: string): v is AssetTextureKind {
  return v === 'rock' || v === 'log' || v === 'stump';
}

export function readAssetTextureTargets(store: Pick<Storage, 'getItem'> = window.localStorage): AssetTextureTargets {
  try {
    const raw = JSON.parse(store.getItem(ASSET_TEXTURE_KEY) || '{}') as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: AssetTextureTargets = {};
    for (const kind of KINDS) {
      const v = (raw as Record<string, unknown>)[kind];
      if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
      const setId = (v as { setId?: unknown }).setId;
      const name = (v as { name?: unknown }).name;
      if (typeof setId === 'string' && setId && typeof name === 'string') out[kind] = { setId, name };
    }
    return out;
  } catch {
    return {};
  }
}

export function rememberAssetTextureTarget(
  kind: AssetTextureKind,
  target: AssetTextureTarget,
  store: Pick<Storage, 'getItem' | 'setItem'> = window.localStorage,
): AssetTextureTargets {
  if (!isKind(kind) || !target.setId) throw new Error('Choose a rock, log, or stump target.');
  const data = readAssetTextureTargets(store);
  data[kind] = { setId: target.setId, name: target.name };
  store.setItem(ASSET_TEXTURE_KEY, JSON.stringify(data));
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(ASSET_TEXTURE_EVENT, { detail: { kind, setId: target.setId, name: target.name } }));
  }
  return data;
}
