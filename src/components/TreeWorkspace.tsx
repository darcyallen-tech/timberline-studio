import { cloneElement, isValidElement, useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import FineSlider from './FineSlider';
import { setSpeciesTextureDefault, removeSpeciesTextureVariant, applySpeciesTextureDefaults, assignSpeciesTexture } from '../lib/speciesTextureAssignments';
import { librarySlotHint, slotCompatible, speciesMembershipTest, type PickerSlot } from '../lib/texturePickerScope';
import { useSpeciesTextureAssignments } from '../lib/useSpeciesTextureAssignments';
import Library from './Library';
import CollapsibleSection from './CollapsibleSection';
import ExportConfirm from './ExportConfirm';
import TreeViewport from './TreeViewport';
import type { CollectionInfo, MissingTexture, PnwTreeTexSet } from '../types/api';
import ShadeControls from './ShadeControls';
import DownscaleControl from './DownscaleControl';
import { defaultDownscale, normalizeDownscale, type TexDownscale } from '../lib/texDownscale';
import { Slider as LayerSlider } from './OverlaysPanel';
import { DEFAULT_SHADE, SHADE_RANGE } from '../lib/treeShade';
import { loadTreeShade, resetShadeToSpecies, resolveShade, saveTreeShade, shadeDiffersFromSpecies } from '../lib/treeShade';
import TexturePanel, { SetPicker, type BoundSlot, type SlotNote, type SubMap } from './TexturePanel';
import { isOverlaySet as isOverlaySetLib } from './TexturePanel';
import { slotsFor, type SlotSpec } from '../lib/textureSlots';
import {
  SPLIT_MODES,
  splitAlwaysUnavailable,
  effectiveSplitMode,
  effectiveSplitModeForFamily,
  forkChanceParam,
  resolveProxyFork,
  isRedcedar,
  DEFAULT_SPECIES,
  buildSpecies,
  defaultTreeUi,
  findSpecies,
  speciesForAge,
  heightRangeFor,
  AGE_CLASSES,
  type AgeClass,
  isLocked,
  randomSeed,
  resolveTree,
  GROWTH_FORMS,
  V24_RANGES,
  isShorePine,
  SHORE_PINE_LEAN,
  type GrowthForm,
  round,
  treeAssetName,
  treeParamsFor,
  type LockField,
  TRUNK_THICKNESS_MIN,
  exporterAtLeast,
  trunkThicknessLockedMax,
  TRUNK_THICKNESS_MAX,
  type V26Key,
  normKey,
  V26_SLIDERS,
  v26Preset,
  type TreeUi,
  leafFullnessDefault,
  barkMossParams,
  type BarkMoss,
} from '../lib/treeParams';
import { GENERIC_SOON, collectionMatches, collectionNameFor, groupPick, TREE_GROUPS, applySpeciesPreset, applyAgePreset, applySeedPreset, applyHeightEdit, heightSrcOnLoad, exportNamePrefix, familyOf, genericKey, groupOf, isGeneric, presetDirty, speciesFor, speciesPrefix, texFolderCandidates, withAgeStage } from '../lib/treeGroups';
import { skeletonWillFork } from '../lib/treeProxy';
import type {
  AssetInfo,
  ExportPrefixInfo,
  TextureSetInfo,
  TreeCheck,
  TreeInfo,
  TreeManifest,
} from '../types/api';

type Tone = 'ok' | 'busy' | 'err' | 'idle';
type Props = {
  nav: ReactNode;
  collectionDir: string | null;
  blenderPath: string;
  assets: AssetInfo[];
  refreshAssets: (dir: string) => Promise<void>;
  texSets: TextureSetInfo[];
  onStatus: (m: string, t?: Tone) => void;
  collections: CollectionInfo[];
  activeCollection: CollectionInfo | null;
  onSwitchCollection: (c: CollectionInfo) => Promise<void> | void;
  /** Creates a collection and selects it; return its collectionDir when known. */
  onCreateCollection: (name: string) => Promise<string | void>;
  /** Shared preview-only ground (from App, same as Rocks); never exported. */
  groundTexture?: { path: string | null; tileM: number; showGrid?: boolean } | null;
  groundControl?: ReactNode;
};
type Shown = { packDir: string; manifest: TreeManifest | null; checks: TreeCheck[] | null; preview: boolean; key?: string };

function Field({ label, value, extra, children }: { label: string; value?: string; extra?: ReactNode; children: ReactNode }) {
  const isSlider = isValidElement(children) && children.type === FineSlider;
  return (
    <div className="field">
      <div className="label-row">
        <span>{label}</span>
        <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          {extra}
          {value != null && !isSlider && <span className="value">{value}</span>}
        </span>
      </div>
      {isSlider ? cloneElement(children as ReactElement<{ ariaLabel?: string }>, { ariaLabel: label }) : children}
    </div>
  );
}

function V24Note({ found }: { found?: string | null }) {
  return (
    <div className="hint" style={{ fontSize: 11, color: 'var(--warn)' }} title="Stored in params but only sent to export_tree.py v2.4+">
      Needs exporter v2.4 (found {found ?? 'unknown'})
    </div>
  );
}

function LockToggle({ locked, disabled, onToggle, title }: { locked: boolean; disabled?: boolean; onToggle: () => void; title?: string }) {
  return (
    <button
      type="button"
      className="ghost"
      disabled={disabled}
      onClick={onToggle}
      title={title ?? (locked ? 'Follows height (species ratio) — click to unlock' : 'Unlocked — click to follow height again')}
      style={{ padding: '0 6px', fontSize: 12, lineHeight: '18px' }}
    >
      {locked ? '🔒' : '🔓'}
    </button>
  );
}

function stableKey(p: Record<string, unknown>) {
  const o: Record<string, unknown> = {};
  for (const k of Object.keys(p).sort()) if (k !== 'name' && k !== 'ui' && k !== 'out_dir') o[k] = p[k];
  return JSON.stringify(o);
}

function mossMeshKey(key: string): string {
  try {
    const p = JSON.parse(key);
    if (p.bark_moss) for (const k of ['brightness', 'saturation', 'hue_shift', 'darken']) delete p.bark_moss[k];
    return stableKey(p);
  } catch { return key; }
}

function manifestPivot(m: TreeManifest | null | undefined): [number, number] | null {
  const lp = (m?.foliage as { leaf_pivot?: unknown } | undefined)?.leaf_pivot;
  const uv = Array.isArray(lp) ? lp : lp && typeof lp === 'object' ? (lp as { uv?: unknown }).uv : null;
  return Array.isArray(uv) && uv.length === 2 && uv.every((x) => typeof x === 'number') ? [uv[0], uv[1]] : null;
}

function LeafPivotPicker({
  imagePath,
  pivot,
  detected,
  disabled,
  onPick,
}: {
  imagePath: string | null;
  pivot: [number, number] | null;
  /** Exporter-reported pivot (manifest foliage.leaf_pivot.uv), shown when no pivot is saved. */
  detected?: [number, number] | null;
  disabled?: boolean;
  onPick: (p: [number, number] | null) => void;
}) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setSrc(null);
    if (imagePath) void window.rockStudio?.thumbAsDataUrl(imagePath).then((u) => live && setSrc(u));
    return () => {
      live = false;
    };
  }, [imagePath]);
  if (!imagePath) return <p className="hint">Pick a leaf texture to set its stem pivot (procedural spray uses auto).</p>;
  // pivot is UV [u, v], v=0 at the stem end (image bottom); image row 0 is the top.
  const shown = pivot ?? detected ?? [0.5, 0];
  return (
    <div>
      <div
        title="Click where the stem is"
        onClick={(e) => {
          if (disabled) return;
          const r = (e.currentTarget as HTMLDivElement).getBoundingClientRect();
          const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
          const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
          onPick([round(x, 4), round(1 - y, 4)]);
        }}
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: '1 / 1',
          cursor: disabled ? 'default' : 'crosshair',
          background: 'repeating-conic-gradient(var(--bg-raised) 0 25%, var(--bg-well) 0 50%) 50% / 16px 16px',
          borderRadius: 4,
          overflow: 'hidden',
        }}
      >
        {src ? (
          <img src={src} alt="leaf" draggable={false} style={{ width: '100%', height: '100%', objectFit: 'fill', display: 'block' }} />
        ) : (
          <span className="hint" style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>loading…</span>
        )}
        <div
          style={{
            position: 'absolute',
            left: `calc(${shown[0] * 100}% - 7px)`,
            top: `calc(${(1 - shown[1]) * 100}% - 7px)`,
            width: 14,
            height: 14,
            borderRadius: 7,
            border: '2px solid var(--danger)',
            background: pivot ? 'var(--danger-wash)' : 'transparent',
            boxShadow: '0 0 0 1px #000',
            pointerEvents: 'none',
          }}
        />
      </div>
      <div className="btn-row tight" style={{ marginTop: 4, alignItems: 'center' }}>
        <span className="hint" style={{ flex: 1 }}>
          {pivot ? `Pivot UV ${pivot[0].toFixed(3)}, ${pivot[1].toFixed(3)} (saved for this texture)` : detected ? `Auto (exporter found UV ${detected[0].toFixed(3)}, ${detected[1].toFixed(3)})` : 'Auto-detect (not set)'}
        </span>
        <button type="button" disabled={disabled} onClick={() => onPick([0.5, 0])}>
          Reset to bottom
        </button>
        <button type="button" className="ghost" disabled={disabled || !pivot} onClick={() => onPick(null)} title="Let the exporter auto-detect the narrow alpha end">
          Auto
        </button>
      </div>
    </div>
  );
}

/** 0.1.71: species with a twig_spray.py leaf model (exporter twig-spray card layout is on for bigleaf_maple only, the trial species). */
const TWIG_SPRAY_SPECIES = ['bigleaf_maple', 'vine_maple', 'red_alder', 'weeping_willow']; // 0.1.84: willow = strand atlas (8 x 1 hanging branchlets)

export default function TreeWorkspace({ nav, collectionDir, blenderPath, assets, refreshAssets, texSets, onStatus, collections, activeCollection, onSwitchCollection, onCreateCollection, groundTexture = null, groundControl }: Props) {
  const api = window.rockStudio;
  const [info, setInfo] = useState<TreeInfo | null>(null);
  const species = useMemo(() => buildSpecies(info), [info]);
  const [ui, setUi] = useState<TreeUi>(() => ({ ...defaultTreeUi(findSpecies(buildSpecies(null), DEFAULT_SPECIES)), ...loadTreeShade(DEFAULT_SPECIES) }));
  // Shade is per tree: remember every change under the current species (one collection per species).
  useEffect(() => saveTreeShade(ui.species, ui), [ui.species, ui.shade, ui.shadeVariety, ui.shadeVariants]); // eslint-disable-line react-hooks/exhaustive-deps
  const supportedList = useMemo(() => [...(info?.supportedSpecies ?? []), ...(info?.supportsFamily ? (info.families ?? []).map((f) => `family:${f}`) : [])], [info]);
  const baseSp = speciesFor(species, ui.species, supportedList);
  const sp = speciesForAge(baseSp, ui.age_class, ui.seed);
  const ageRange = heightRangeFor(baseSp, ui.age_class);
  const spPrefix = exportNamePrefix(baseSp, ui.age_class);
  const [viewGroup, setViewGroup] = useState<string | null>(null);
  const shownGroup = TREE_GROUPS.find((g) => g.id === (viewGroup ?? groupOf(ui.species)?.id)) ?? null;
  const r = resolveTree(ui, sp);
  const ttLockedMax = trunkThicknessLockedMax(ui.age_class ?? 'mature', ui.species, sp.scriptSpecies);
  const ttLocked = isLocked(ui, 'trunk_thickness');
  // Locked trunk thickness never exceeds the species max (also after a species switch).
  useEffect(() => {
    if (ttLocked && (ui.trunk_thickness ?? 1) > ttLockedMax) setUi((u) => ({ ...u, trunk_thickness: ttLockedMax }));
  }, [ttLocked, ttLockedMax, ui.trunk_thickness]);
  const [pivots, setPivots] = useState<Record<string, [number, number]>>({});
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [openedAsset, setOpenedAsset] = useState<string | null>(null);
  /** Export-time texture downscale (per asset; off = original resolution, pack unchanged). */
  const [texDownscale, setTexDownscale] = useState<TexDownscale>(defaultDownscale('Trees'));
  const [updateExisting, setUpdateExisting] = useState(false);
  const [exportPrefix, setExportPrefix] = useState<ExportPrefixInfo | null>(null);
  const [nextName, setNextName] = useState<{ name: string; isNew: boolean } | null>(null);
  /** 0.1.66: opt-in "Lowercase on export" for legacy mixed-case packs (never renamed silently). */
  const [lowercaseLegacy, setLowercaseLegacy] = useState(false);
  /** 0.1.67: missing textures block Export / Export preview until the user picks "Export anyway (use placeholder)". */
  const [missingDlg, setMissingDlg] = useState<{ kind: 'export' | 'preview'; missing: MissingTexture[]; opts?: { name: string; overwrite: boolean } } | null>(null);
  const [tick, setTick] = useState(0);
  const [previewRunning, setPreviewRunning] = useState<{ elapsed: number; line: string } | null>(null);
  const [preview, setPreview] = useState<(Shown & { key: string }) | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [mossLiveReady, setMossLiveReady] = useState(false);
  const [confirmPreview, setConfirmPreview] = useState(false);
  /** Export dialog open (prefilled name) or null. */
  const [exportDraft, setExportDraft] = useState<string | null>(null);
  /** Name-prefix draft when no species collection exists yet (Export creates one). */
  const [prefixDraft, setPrefixDraft] = useState<string | null>(null);
  // Age chips: auto prefix follows; custom text only swaps a trailing _young/_mature/_oldgrowth stage.
  useEffect(() => {
    const age = ui.age_class;
    if (prefixDraft) {
      const next = withAgeStage(prefixDraft, age);
      if (next !== prefixDraft) setPrefixDraft(next === spPrefix ? null : next);
    }
    const custom = exportPrefix?.custom ?? '';
    if (!custom || !api || !collectionDir) return;
    const next = withAgeStage(custom, age);
    if (next === custom) return;
    void api.setExportPrefix({ collectionDir, prefix: next === spPrefix ? '' : next }).then(setExportPrefix);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the age chip changes
  }, [ui.age_class]);

  useEffect(() => {
    if (!api?.treeInfo) return;
    void api.treeInfo().then((i) => {
      setInfo(i);
      const list = buildSpecies(i);
      setUi((u) => (u.species === DEFAULT_SPECIES && !openedAsset ? { ...defaultTreeUi(findSpecies(list, DEFAULT_SPECIES)), ...loadTreeShade(DEFAULT_SPECIES) } : u));
    });
    void api.getLeafPivots().then(setPivots);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api]);

  const openedExportName = openedAsset ? assets.find((a) => a.name === openedAsset)?.exportName ?? null : null;
  useEffect(() => setUpdateExisting(Boolean(openedExportName)), [openedAsset, openedExportName]);
  const updating = Boolean(openedAsset && openedExportName && updateExisting);

  useEffect(() => {
    if (!api || !collectionDir) return setExportPrefix(null);
    void api.getExportPrefix(collectionDir).then(setExportPrefix);
  }, [api, collectionDir, tick]);
  useEffect(() => {
    const match = collections.find((c) => collectionMatches(c.name, baseSp)) ?? null;
    const activeOk = Boolean(activeCollection && collectionMatches(activeCollection.name, baseSp));
    const targetDir = match?.collectionDir ?? (activeOk ? collectionDir : null);
    const prefix = (exportPrefix?.custom || prefixDraft || spPrefix).replace(/[^A-Za-z0-9_-]/g, '') || spPrefix;
    if (!api || !targetDir) {
      setNextName({ name: `${prefix}_01`.toLowerCase(), isNew: true });
      return;
    }
    let live = true;
    void api
      .previewExportName({
        collectionDir: targetDir,
        assetName: updating && activeOk ? openedAsset : null,
        speciesPrefix: prefix,
        lowercase: true,
      })
      .then((n) => live && setNextName(n))
      .catch(() => live && setNextName(null));
    return () => {
      live = false;
    };
  }, [api, collectionDir, collections, activeCollection, baseSp, updating, openedAsset, tick, exportPrefix, assets, spPrefix, prefixDraft]);
  useEffect(() => {
    setOpenedAsset(null);
    setSelected(new Set());
    setShown(null);
  }, [collectionDir]);

  // Exporter loads albedos via Blender (PNG/TGA/JPG); leaves need alpha, so JPG is excluded there.
  // Darcy's PNW tree textures (read-only folder) grouped into <species>_<slot><n> sets by the main process.
  const [pnwSets, setPnwSets] = useState<PnwTreeTexSet[]>([]);
  const [mgaBusy, setMgaBusy] = useState(false);
  // 0.1.71: procedural twig-spray leaf atlas (Darcy option B trial; maple first).
  // 0.1.72: maple tiles = 3 sprays of 4-6 big leaves; on success the Leaf shade goes neutral (atlas is pre-toned).
  const [twigBusy, setTwigBusy] = useState(false);
  const makeTwigSpray = async () => {
    if (!api?.makeTwigSpray || !sp.scriptSpecies) return;
    setTwigBusy(true);
    onStatus?.('Twig spray: generating leaf atlas…', 'busy');
    try {
      const r = await api.makeTwigSpray({ species: String(sp.scriptSpecies), blenderPath });
      if (!r.ok || !r.setId) throw new Error(r.error || 'no set');
      const lib = await api.textureTree();
      setAssignmentLibrary(lib.sets);
      setUi((u) => ({ ...u, leafSetId: r.setId!, shade: { ...(u.shade ?? {}), leaf: { ...DEFAULT_SHADE } } }));
      onStatus?.(`Twig spray: built procedural leaf atlas ${r.setId} (${r.tiles ?? 4} tiles${r.coverage != null ? `, ${Math.round((1 - r.coverage) * 100)}% transparent` : ''}), set it as the Leaf texture and reset the Leaf shade to neutral. Preview to see it.`, 'ok');
    } catch (e) {
      onStatus?.(`Twig spray failed: ${e instanceof Error ? e.message : String(e)}`, 'err');
    } finally {
      setTwigBusy(false);
    }
  };
  useEffect(() => {
    if (!api?.scanTreeTextures) return;
    void api.scanTreeTextures().then((r) => setPnwSets(r.sets)).catch(() => setPnwSets([]));
  }, [api]);
  // Bark/branch pickers never list Overlays (moss/lichen); the moss picker lists only Overlays.
  const speciesTextures = useSpeciesTextureAssignments();
  const [assignmentLibrary, setAssignmentLibrary] = useState(texSets);
  const [assignmentLoadError, setAssignmentLoadError] = useState<string | null>(null);
  const [assignmentLibraryReady, setAssignmentLibraryReady] = useState(false);
  useEffect(() => {
    let live = true;
    setAssignmentLibraryReady(false);
    if (!api) return;
    void api.textureTree().then(r => {
      if (live) { setAssignmentLibrary(r.sets); setAssignmentLoadError(null); setAssignmentLibraryReady(true); }
    }).catch(e => { if (live) { setAssignmentLoadError(String(e)); setAssignmentLibraryReady(true); } });
    return () => { live = false; };
  }, [api, texSets, speciesTextures.data]);
  const libSurface = assignmentLibrary.filter((s) => s.albPath && /\.(png|tga|jpe?g)$/i.test(s.albPath) && !isOverlaySetLib(s) && librarySlotHint(s) !== 'leaf');
  const libLeaf = assignmentLibrary.filter((s) => s.albPath && /\.(png|tga)$/i.test(s.albPath) && librarySlotHint(s) !== 'bark');
  const libBark = libSurface;
  const barkSets: TextureSetInfo[] = [...pnwSets.filter((s) => s.slot !== 'leaf'), ...libBark];
  const leafSets: TextureSetInfo[] = [...pnwSets.filter((s) => s.slot === 'leaf'), ...libLeaf];
  const pnwFor = (slot: 'bark' | 'branch' | 'leaf'): TextureSetInfo[] => [...pnwSets.filter((s) => s.slot === slot), ...(slot === 'leaf' ? libLeaf : libBark)];
  const normSp = (v: string) => v.toLowerCase().replace(/[^a-z]/g, '');
  const speciesQuery = pnwSets.find((s) => normSp(s.species) === normSp(sp.label ?? '') || normSp(s.species) === normSp(String(ui.species)) || normSp(s.species) === normSp(sp.scriptSpecies ?? ''))?.species ?? '';
  /** PNW bark/branch sets carry a roughness map; build the contract MGA (cached in userData) before it is used. */
  const ensureMga = async (id: string | null) => {
    const s = pnwSets.find((x) => x.id === id);
    if (!api || !s?.roughPath || !s.mgaPath) return;
    setMgaBusy(true);
    try {
      await api.ensureTreeMga({ roughPath: s.roughPath, mgaPath: s.mgaPath });
    } catch (e) {
      onStatus?.(`MGA build failed: ${e instanceof Error ? e.message : String(e)}`, 'err');
    } finally {
      setMgaBusy(false);
    }
  };
  useEffect(() => {
    if (ui.branchSetId?.startsWith('pnw:')) void ensureMga(ui.branchSetId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ui.branchSetId, pnwSets]);
  useEffect(() => {
    if (ui.barkSetId?.startsWith('pnw:')) void ensureMga(ui.barkSetId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ui.barkSetId, pnwSets]);
  const barkSet = barkSets.find((s) => s.id === ui.barkSetId) ?? null;
  const branchSet = barkSets.find((s) => s.id === ui.branchSetId) ?? null;
  const leafSet = leafSets.find((s) => s.id === ui.leafSetId) ?? null;
  const mapOk = (f?: string | null) => (f && /\.(png|tga|jpe?g)$/i.test(f) ? f : null);
  const pivot = leafSet ? pivots[leafSet.id] ?? null : null;
  // Custom MGA override (Set / Reset in the Texture panel): the chosen set's MGA, else its image itself.
  const [mgaPick, setMgaPick] = useState<'bark' | 'branch' | null>(null);
  const missingTexture = [
    ui.barkSetId && !barkSet ? 'Bark' : null,
    ui.leafSetId && !leafSet ? 'Foliage' : null,
    ui.branchSetId && !branchSet ? 'Branch' : null,
  ].filter(Boolean).join(', ');
  const speciesTextureError = !openedAsset && (speciesTextures.error || assignmentLoadError);
  const barkMgaSet = ui.barkMgaSetId ? barkSets.find((s) => s.id === ui.barkMgaSetId) ?? null : null;
  const branchMgaSet = ui.branchMgaSetId ? barkSets.find((s) => s.id === ui.branchMgaSetId) ?? null : null;
  const mgaOf = (s: TextureSetInfo | null) => (s ? mapOk(s.mgaPath ?? s.albPath) : null);
  useEffect(() => {
    if (ui.barkMgaSetId?.startsWith('pnw:')) void ensureMga(ui.barkMgaSetId);
    if (ui.branchMgaSetId?.startsWith('pnw:')) void ensureMga(ui.branchMgaSetId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ui.barkMgaSetId, ui.branchMgaSetId, pnwSets]);
  const tex = {
    bark: barkSet?.albPath ?? null,
    leaf: leafSet?.albPath ?? null,
    pivot,
    branch: branchSet?.albPath ?? null,
    barkNrm: mapOk(barkSet?.nrmPath),
    barkMga: barkMgaSet ? mgaOf(barkMgaSet) : mapOk(barkSet?.mgaPath),
    branchNrm: mapOk(branchSet?.nrmPath),
    branchMga: branchMgaSet ? mgaOf(branchMgaSet) : mapOk(branchSet?.mgaPath),
  };
  const assetName = updating && openedAsset ? openedAsset : treeAssetName(ui);
  const params = treeParamsFor(ui, sp, tex, assetName, familyOf(baseSp.key));
  // Shade + trunk kink are in params (and baked/sent at Preview/Export), so changing them marks the preview stale.
  const key = stableKey(params as unknown as Record<string, unknown>);
  const kinkOk = Boolean(info?.supportsTrunkKink);
  const v2612 = exporterAtLeast(info?.exporterVersion, [2, 6, 12]);
  const kink = Math.min(1, Math.max(0, ui.trunk_kink ?? 0.5));
  const v24 = Boolean(info?.supportsV24);
  const archetype = sp.scriptSpecies ? info?.foliageArchetypes?.[sp.scriptSpecies] ?? null : null;
  const shadeRes = resolveShade(ui, ui.seed);
  const previewCurrent = Boolean(preview && preview.key === key);
  const keyRef = useRef(key);
  keyRef.current = key;
  // Shown mesh matches current params (export and preview both store key).
  const meshCurrent = Boolean(shown && (shown.key === key || (mossLiveReady && shown.key && mossMeshKey(shown.key) === mossMeshKey(key))));
  const scriptOk = Boolean(info?.scriptExists && info?.tgaIoExists);
  const speciesOk = Boolean(sp.scriptSpecies);
  // ——— Floating Textures panel (slot registry: Trees) ———
  const [pivotOpen, setPivotOpen] = useState(false);
  const [debugMap, setDebugMap] = useState<string | null>(null);
  useEffect(() => setDebugMap(null), [shown?.packDir, shown?.manifest]);
  const vflip = ((shown?.manifest?.checks as { vflip_check?: Record<string, { status?: string; reason?: string; message?: string; pass?: boolean }> } | undefined)?.vflip_check ?? {}) as Record<
    string,
    { status?: string; reason?: string; message?: string; pass?: boolean }
  >;
  const vflipWarn = ((shown?.manifest?.checks as { vflip_warnings?: Record<string, { status?: string; reason?: string; message?: string }> } | undefined)?.vflip_warnings ?? {}) as Record<
    string,
    { status?: string; reason?: string; message?: string }
  >;
  /** v0.1.75 (exporter v2.8.15): Leaf fullness vs the LOD0 triangle cap, from the last Export preview / export manifest. */
  const fullnessNote = (() => {
    const fb = (shown?.manifest?.checks as { leaf_fullness_budget?: { lod0_budget?: number; requested?: number; young_range?: [number, number] | null; lod0_tris?: number; capped?: boolean; value?: number } } | undefined)?.leaf_fullness_budget;
    if (!fb || fb.requested == null) return null;
    const n = (x: number | undefined) => Number(x ?? 0).toLocaleString('en-US');
    const lod0 = (shown?.manifest?.tris as { lod0?: number } | undefined)?.lod0 ?? fb.lod0_tris;
    const title = `Last preview: leaf fullness ${Number(fb.value ?? 0).toFixed(3)}, LOD0 ${n(lod0)} of ${n(fb.lod0_budget)} tris (cap ${n(fb.requested)}).`;
    if (fb.capped) return { capped: true, title, text: `Capped at ${n(fb.requested)} tris: LOD0 is full (${n(lod0)}), so more fullness only makes leaf cards bigger.` };
    if (fb.young_range) return { capped: false, title, text: `Young tree: fullness spends ${n(fb.young_range[0])}–${n(fb.young_range[1])} LOD0 tris (last preview ${n(lod0)} of ${n(fb.lod0_budget)}).` };
    return null;
  })();
  const packName = shown?.manifest?.name ?? '';
  /** Amber/red notes for this slot's custom normal / MGA maps that the exporter could not auto-check (n/a) or failed. */
  const flipNotes = (material: 'bark' | 'leaf', hasCustom: boolean): SlotNote[] => {
    if (!hasCustom || !packName) return [];
    const out: SlotNote[] = [];
    for (const k of ['nrm', 'mga'] as const) {
      const file = `${packName}_${material}_${k}.tga`;
      // v2.5 vflip_warnings override the per-file entry with {status: warn, reason}.
      const w = vflipWarn[file];
      const e = w && typeof w === 'object' ? { ...(vflip[file] ?? {}), ...w, status: w.status ?? 'warn' } : vflip[file];
      if (!e) continue;
      const st = typeof e.status === 'string' ? e.status.toLowerCase() : e.pass === true ? 'pass' : 'fail';
      if (st === 'pass') continue;
      const na = st === 'n/a' || st === 'na' || st === 'not_applicable';
      const warn = st === 'warn' || st === 'warning';
      out.push({
        tone: na || warn ? 'amber' : 'red',
        text: `${k === 'nrm' ? 'Normal' : 'MGA'}: ${warn ? `warning${e.reason || e.message ? ` (${e.reason || e.message})` : ''}` : na ? 'not auto-checked, check by eye' : 'flip check FAILED'} — ${debugMap === file ? 'showing on LOD0 (click to exit)' : 'click to view on LOD0'}`,
        title: e.reason ?? e.message ?? file,
        active: debugMap === file,
        onClick: () => setDebugMap((d) => (d === file ? null : file)),
      });
    }
    return out;
  };
  const mgaActions = (slot: 'bark' | 'branch') => {
    const k = slot === 'bark' ? 'barkMgaSetId' : 'branchMgaSetId';
    return (
      <>
        <button type="button" disabled={busy} onClick={() => setMgaPick(slot)} title="Choose a custom MGA image">
          Set
        </button>
        {ui[k] && (
          <button type="button" disabled={busy} onClick={() => set(k, null)} title="Back to auto: MGA built from roughness (R=0, G=0.04+0.14*(1-rough), B=1)">
            Reset
          </button>
        )}
      </>
    );
  };
  const subsFor = (set: TextureSetInfo | null, usesMaps: boolean, slot?: 'bark' | 'branch'): SubMap[] =>
    set
      ? [
          { kind: 'alb', label: 'Albedo', path: set.albPath ?? null, source: 'Set' },
          { kind: 'nrm', label: usesMaps ? 'Normal (optional)' : 'Normal (exporter derives)', path: set.nrmPath ?? null, source: set.nrmPath ? (usesMaps ? 'Set' : 'unused') : 'auto' },
          slot && (slot === 'bark' ? barkMgaSet : branchMgaSet)
            ? { kind: 'mga', label: 'MGA (custom)', path: mgaOf(slot === 'bark' ? barkMgaSet : branchMgaSet), source: 'Custom', actions: mgaActions(slot) }
            : { kind: 'mga', label: usesMaps ? 'MGA (optional)' : 'MGA (exporter derives)', path: set.mgaPath ?? null, source: set.mgaPath ? (usesMaps ? (set.id.startsWith('pnw:') ? 'from roughness' : 'Set') : 'unused') : 'auto', actions: slot ? mgaActions(slot) : undefined },
        ]
      : [];
  const treeSlotSpecs = slotsFor('Trees')?.slots ?? [];
  const specOf = (id: string) => treeSlotSpecs.find((x) => x.id === id) as SlotSpec;
  // Membership, not filename search: assigned sets belong to this species even with unrelated names.
  // Species tab is membership only. Fallback folders (cottonwood / maple / fir for willow) still
  // fill an empty default in pnwDefaults, but they must not list another species' bark here.
  const speciesPickerScope = (slot: PickerSlot) => {
    const stored = slot === 'branch' ? undefined : speciesTextures.data[ui.species]?.[slot];
    const otherSlot = slot === 'bark' ? 'leaf' : slot === 'leaf' ? 'bark' : null;
    const { own } = texFolderCandidates(ui.species, [baseSp.label ?? '', baseSp.key, baseSp.scriptSpecies ?? '']);
    return {
      label: baseSp.label,
      test: speciesMembershipTest({
        slot,
        ownNames: own,
        assignedIds: stored?.variants.map((v) => v.setId) ?? [],
        otherSlotIds: otherSlot ? speciesTextures.data[ui.species]?.[otherSlot]?.variants.map((v) => v.setId) ?? [] : [],
      }),
      allTest: (set: TextureSetInfo) => slotCompatible(set, slot),
    };
  };
  const variantTools = (slot: 'bark' | 'leaf') => {
    const collection = speciesTextures.data[ui.species]?.[slot];
    const currentId = slot === 'bark' ? ui.barkSetId : ui.leafSetId;
    const selected = collection?.variants.find(v => v.setId === currentId);
    if (!selected) return null;
    const label = slot === 'leaf' ? 'Foliage' : 'Bark';
    return <>
      <button type="button" aria-label={`Make ${label} variant default`} disabled={busy || !!previewRunning || selected.setId === collection?.defaultSetId} onClick={() => {
        try { setSpeciesTextureDefault(ui.species, slot, selected.setId); onStatus(`${selected.name} is now the species ${label.toLowerCase()} default`, 'ok'); }
        catch (e) { onStatus(String(e), 'err'); }
      }}>{selected.setId === collection?.defaultSetId ? 'Default' : 'Make default'}</button>
      <button type="button" aria-label={`Unassign ${label} variant`} disabled={busy || !!previewRunning} title="Remove from this species only; keep the texture in the library" onClick={() => {
        try {
          const next = removeSpeciesTextureVariant(ui.species, slot, selected.setId);
          const fallback = next[ui.species]?.[slot]?.defaultSetId;
          if (!openedAsset && fallback) setUi(u => slot === 'bark' ? { ...u, barkSetId: fallback, barkMgaSetId: null } : { ...u, leafSetId: fallback });
          onStatus('Variant unassigned; library texture kept', 'ok');
        } catch (e) { onStatus(String(e), 'err'); }
      }}>Unassign</button>
    </>;
  };
  const libraryAddFor = (slot: 'bark' | 'leaf') => ({
    speciesLabel: `${baseSp.label ?? ui.species} ${slot === 'leaf' ? 'foliage' : 'bark'}`,
    slot,
    assignedIds: speciesTextures.data[ui.species]?.[slot]?.variants.map((v) => v.setId) ?? [],
    onAssign: (picked: TextureSetInfo[]) => {
      try {
        for (const set of picked) assignSpeciesTexture(ui.species, slot, set);
        const noun = slot === 'leaf' ? 'foliage' : 'bark';
        onStatus(`Assigned ${picked.length} ${noun} texture${picked.length === 1 ? '' : 's'} to ${baseSp.label ?? ui.species}. Library files were not copied.`, 'ok');
      } catch (e) { onStatus(String(e), 'err'); }
    },
  });
  const panelSlotsAll: BoundSlot[] = [
    {
      spec: specOf('bark'),
      setId: barkSet?.id ?? null,
      onPick: (id) => setUi(u => ({ ...u, barkSetId: id, barkMgaSetId: null })),
      sets: pnwFor('bark'),
      pickerQuery: '',
      scope: speciesPickerScope('bark'),
      libraryAdd: libraryAddFor('bark'),
      tools: variantTools('bark'),
      disabled: busy,
      // export_tree.py v2.2: bark_texture_nrm / _mga (optional; derived from the albedo when absent).
      subs: subsFor(barkSet, true, 'bark'),
      notes: flipNotes('bark', Boolean(tex.barkNrm || tex.barkMga)),
    },
    {
      spec: specOf('branch'),
      setId: branchSet?.id ?? null,
      valueLabel: branchSet ? undefined : barkSet ? `Trunk bark (${barkSet.name})` : 'Trunk bark',
      thumbPath: branchSet ? undefined : barkSet ? barkSet.previewPath ?? barkSet.albPath ?? null : null,
      onPick: (id) => set('branchSetId', id),
      sets: pnwFor('branch'),
      pickerQuery: '',
      scope: speciesPickerScope('branch'),
      disabled: busy,
      subs: subsFor(branchSet, true, 'branch'),
      // Branch normal / MGA are packed into the bark atlas (<name>_bark_nrm/_mga.tga).
      notes: flipNotes('bark', Boolean(branchSet && (tex.branchNrm || tex.branchMga)) && !(tex.barkNrm || tex.barkMga)),
    },
    {
      spec: specOf('leaf'),
      setId: leafSet?.id ?? null,
      sets: pnwFor('leaf'),
      pickerQuery: '',
      scope: speciesPickerScope('leaf'),
      libraryAdd: libraryAddFor('leaf'),
      onPick: (id) => {
        set('leafSetId', id);
        if (!id) setPivotOpen(false);
      },
      disabled: busy,
      subs: leafSet ? [{ kind: 'alb', label: 'Albedo + alpha', path: leafSet.albPath ?? null, source: 'Set' }] : [],
      tools: (
        <>
        {variantTools('leaf')}
        <button type="button" className={pivotOpen ? 'primary' : ''} disabled={busy} onClick={() => setPivotOpen((o) => !o)} title="Click where the stem attaches on the leaf texture">
          Set Pivot
        </button>
        {TWIG_SPRAY_SPECIES.includes(String(sp.scriptSpecies)) && api?.makeTwigSpray && (
          <button type="button" data-testid="tl-twig-spray" disabled={busy || twigBusy} onClick={() => void makeTwigSpray()}
            title={'Twig spray: builds a new twig-with-leaves atlas for this species (2x2 tiles, each a small twig carrying several leaves, drawn procedurally; it does not use the leaf texture selected now), saves it as a new Textures-library set, assigns it as the Leaf texture and resets the Leaf shade to neutral because the atlas is already coloured. Each leaf card then shows a whole twig, so the crown reads fuller. Preview or Export to see it. Takes about 10 s (Blender).'}>
            {String(sp.scriptSpecies) === 'weeping_willow' ? (twigBusy ? 'Strand atlas…' : 'Strand atlas') : twigBusy ? 'Twig spray…' : 'Twig spray'}
          </button>
        )}
        </>
      ),
      drawer: pivotOpen ? (
        <LeafPivotPicker imagePath={leafSet?.albPath ?? null} pivot={pivot} detected={manifestPivot(shown?.manifest)} disabled={busy} onPick={(p) => void savePivot(p)} />
      ) : undefined,
    },
  ];
  // --- Bark moss: its own Textures-panel block after Leaf (same layer controls as the Rocks overlay layers) ---
  const mossOk = Boolean(info?.supportsBarkMoss);
  const moss = barkMossParams(ui.bark_moss);
  const setM = (patch: Partial<BarkMoss>) =>
    setUi((u) => {
      const nx: Partial<BarkMoss> = { ...barkMossParams(u.bark_moss), ...patch };
      if ('seed' in patch && patch.seed === undefined) delete nx.seed;
      return { ...u, bark_moss: nx };
    });
  const mossOff = busy || !mossOk;
  const isOverlaySet = (s: TextureSetInfo) => /^overlays(\/|$)/i.test(s.id) || /^overlays(\/|$)/i.test(String(s.folder ?? ''));
  const mossCur = texSets.find((s) => !s.id.startsWith('__bake__') && s.dir === moss.texture_dir) ?? null;
  const mossSets = texSets.filter((s) => !s.id.startsWith('__bake__') && s.albPath && (isOverlaySet(s) || s.id === mossCur?.id));
  const mossSpec: SlotSpec = { id: 'moss', label: 'Moss', hint: 'Bark moss band (export_tree.py bark_moss)', accept: 'opaque', maps: ['alb', 'nrm', 'mga'], emptyLabel: 'None' };
  const MOSS_SH: { key: 'brightness' | 'saturation' | 'hue_shift' | 'darken'; r: (typeof SHADE_RANGE)['hue'] }[] = [
    { key: 'brightness', r: SHADE_RANGE.brightness },
    { key: 'saturation', r: SHADE_RANGE.saturation },
    { key: 'hue_shift', r: SHADE_RANGE.hue },
    { key: 'darken', r: SHADE_RANGE.value },
  ];
  const mossDrawer = moss.enabled ? (
    <div className="tree-shade" style={{ display: 'grid', gap: 6, fontSize: 12 }}>
      <details>
        <summary>Moss</summary>
        <LayerSlider label={`Height min (${Math.round(moss.height_min * 100)}% of tree)`} hint="Where moss starts (fraction of tree height); kept at or below Height" value={moss.height_min} min={0} max={1} step={0.01} disabled={mossOff} onChange={(v) => setM({ height_min: Math.min(v, moss.height) })} />
        <LayerSlider label={`Height (${Math.round(moss.height * 100)}% of tree)`} hint="How high up the trunk moss climbs (fraction of tree height)" value={moss.height} min={0} max={1} step={0.01} disabled={mossOff} onChange={(v) => setM({ height: v, height_min: Math.min(moss.height_min, v) })} />
        <LayerSlider label={`Density ${moss.density.toFixed(2)}`} hint="Coverage; heaviest at the root flare" value={moss.density} min={0} max={1} step={0.01} disabled={mossOff} onChange={(v) => setM({ density: v })} />
        <LayerSlider label={`Edge softness ${moss.edge_softness.toFixed(2)}`} hint="0 = crisp broken top edge, 1 = soft fade" value={moss.edge_softness} min={0} max={1} step={0.01} disabled={mossOff} onChange={(v) => setM({ edge_softness: v })} />
        <LayerSlider label={`Side angle ${Math.round(moss.side_angle)}°`} hint="Compass side the moss favours (0-360)" value={moss.side_angle} min={0} max={360} step={1} disabled={mossOff} onChange={(v) => setM({ side_angle: v })} />
        <LayerSlider label={`Side bias ${moss.side_bias.toFixed(2)}`} hint="0 = all round, 1 = one side only" value={moss.side_bias} min={0} max={1} step={0.01} disabled={mossOff} onChange={(v) => setM({ side_bias: v })} />
        <LayerSlider label={`Streak ${moss.streak.toFixed(2)}`} hint="Vertical streaks climbing the bark furrows" value={moss.streak} min={0} max={1} step={0.01} disabled={mossOff} onChange={(v) => setM({ streak: v })} />
        <LayerSlider label={`Noise scale (1/m) ${moss.noise_scale.toFixed(1)}`} hint="Pattern noise frequency" value={moss.noise_scale} min={0.1} max={10} step={0.1} disabled={mossOff} onChange={(v) => setM({ noise_scale: v })} />
        <LayerSlider label={`Texture tiling (per m) ${moss.tiling.toFixed(1)}`} hint="Moss texture repeats per metre" value={moss.tiling} min={0.1} max={8} step={0.1} disabled={mossOff} onChange={(v) => setM({ tiling: v })} />
        <label className="field" style={{ flexDirection: 'row', display: 'flex', gap: 6, alignItems: 'center' }} title="Tint (multiplies the moss texture)">
          <input type="color" value={moss.tint} disabled={mossOff} onChange={(e) => setM({ tint: e.target.value })} />
          <span>Tint</span>
        </label>
        <label className="field" style={{ flexDirection: 'row', display: 'flex', gap: 6, alignItems: 'center' }} title="Seeded per-tree variation of the moss pattern">
          <input type="checkbox" checked={moss.jitter} disabled={mossOff} onChange={(e) => setM({ jitter: e.target.checked })} />
          <span>Vary per tree</span>
        </label>
        <LayerSlider label={`Seed ${moss.seed === undefined ? '(unset - ' + (moss.jitter ? 'per tree' : 'exporter default') + ')' : moss.seed}`} hint="Optional moss pattern seed 0-999; unset is not sent" value={moss.seed ?? 0} min={0} max={999} step={1} disabled={mossOff} onChange={(v) => setM({ seed: Math.round(v) })} />
        <div className="btn-row">
          <button type="button" disabled={mossOff} onClick={() => setM({ seed: Math.floor(Math.random() * 1000) })}>Random</button>
          <button type="button" disabled={mossOff || moss.seed === undefined} onClick={() => setM({ seed: undefined })}>Clear seed</button>
        </div>
      </details>
      <details>
        <summary>Moss shade</summary>
        <p className="hint">{mossLiveReady ? 'Live on LOD0 / LOD1. Export saves the new shade; distant LOD2 updates on export.' : 'Run one new Export preview to enable live moss shade on LOD0 / LOD1.'}</p>
        {MOSS_SH.map(({ key, r }) => {
          // Darken shown 0..0.5 (stored/sent -0.5..0), same as Bark/Leaf shade.
          const inv = key === 'darken';
          const shown = inv ? -moss[key] : moss[key];
          return (
            <label key={key} style={{ display: 'grid', gridTemplateColumns: '72px 1fr', alignItems: 'center', gap: 4 }}>
              <span>{r.label}{key === 'hue_shift' ? ' °' : ''}</span>
              <FineSlider min={inv ? -r.max : r.min} max={inv ? -r.min : r.max} step={r.step} value={shown === 0 ? 0 : shown} defaultValue={0} disabled={mossOff} onChange={(e) => { const n = Number(e.target.value); setM({ [key]: inv ? (n === 0 ? 0 : -n) : n }); }} />
            </label>
          );
        })}
      </details>
    </div>
  ) : undefined;
  const mossNotes: SlotNote[] = [];
  if (!mossOk) mossNotes.push({ tone: 'amber', text: `needs tree exporter with bark moss support (v${info?.mossMinExporter ?? '2.7.0'}+, found ${info?.exporterVersion ?? 'unknown'})` });
  else if (moss.enabled && !moss.texture_dir) mossNotes.push({ tone: 'amber', text: 'pick a moss texture set' });
  else if (moss.texture_dir && !mossCur) mossNotes.push({ tone: 'red', text: `missing: ${moss.texture_dir}` });
  const mossSlot: BoundSlot = {
    spec: mossSpec,
    setId: mossCur?.id ?? null,
    valueLabel: mossCur ? undefined : moss.texture_dir ? `${moss.texture_dir} (missing)` : undefined,
    onPick: (id) => setM({ texture_dir: id ? texSets.find((s) => s.id === id)?.dir ?? '' : '' }),
    disabled: mossOff,
    sets: mossSets,
    subs: mossCur ? [
      { kind: 'alb', label: 'Albedo', path: mossCur.albPath ?? null, source: 'Set' },
      { kind: 'nrm', label: 'Normal', path: mossCur.nrmPath ?? null, source: 'Set' },
      { kind: 'mga', label: 'MGA', path: mossCur.mgaPath ?? null, source: 'Set' },
    ] : [],
    notes: mossNotes,
    tools: (
      <label style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 11 }} title="Enable the bark moss band">
        <input type="checkbox" checked={moss.enabled} disabled={mossOff} onChange={(e) => setM({ enabled: e.target.checked })} />
        Moss on bark
      </label>
    ),
    drawer: mossDrawer,
  };
  const panelSlots = [...panelSlotsAll.filter((x) => x.spec), mossSlot];
  // ——— Instant proxy (like the Rocks tab): shown until a real mesh exists, and again when a preview goes stale ———
  const [viewMode, setViewMode] = useState<'auto' | 'proxy' | 'mesh'>('auto');
  useEffect(() => setViewMode('auto'), [key, shown?.packDir]);
  // Sticky Always on a young conifer: fall back to Auto (Always is disabled for that age).
  useEffect(() => {
    if (ui.split_mode === 'always' && splitAlwaysUnavailable(ui.age_class, familyOf(baseSp.key))) {
      setUi((u) => ({ ...u, split_mode: 'auto' }));
    }
  }, [ui.split_mode, ui.age_class, baseSp.key]);
  // Any param change after Preview or Export returns to the live proxy (was stuck on exported mesh).
  const autoProxy = !shown || !meshCurrent;
  const proxyOn = viewMode === 'proxy' || (viewMode === 'auto' && autoProxy) || !shown;
  const proxyFork = resolveProxyFork(
    ui,
    familyOf(baseSp.key),
    r.fork_chance,
    Number(ui.fork_height ?? sp.forkHeight ?? 0.08),
    isShorePine(sp),
  );
  const proxyInput = proxyOn
    ? {
        species: String(sp.scriptSpecies ?? ui.species),
        height_m: r.height_m,
        crown_width: r.crown_width,
        crown_base: r.crown_base,
        flare_radius_m: r.flare_radius_m,
        fork_chance: proxyFork.fork_chance,
        fork_height: proxyFork.fork_height,
        leaders: proxyFork.leaders,
        snag_top_chance: r.snag_top_chance,
        sink_m: r.sink_m,
        trunk_kink: kink,
        branch_density: ui.branch_density ?? 0.5,
        leaf_fullness: ui.leaf_fullness ?? 0.5,
        trunk_lean: isLocked(ui, 'trunk_lean')
          ? (isShorePine(sp) ? SHORE_PINE_LEAN[proxyFork.growth_form ?? ui.growth_form ?? 'auto'] : 0)
          : ui.trunk_lean ?? 0,
        wind_dir_deg: isLocked(ui, 'wind_dir') ? null : ui.wind_dir ?? 0,
        seed: Math.max(0, Math.round(ui.seed)),
      }
    : null;
  const quickFork =
    proxyOn && proxyInput
      ? skeletonWillFork(proxyInput.fork_chance, proxyInput.seed, proxyInput.leaders ?? [2, 2])
      : false;
  const splitTag =
    quickFork && proxyInput
      ? `Split at ${Number(proxyInput.fork_height).toFixed(2)}`
      : null;
  const toggleProxy = shown ? () => setViewMode(proxyOn ? 'mesh' : 'proxy') : null;
  const mgaSpec = (slot: 'bark' | 'branch'): SlotSpec => ({ ...specOf(slot), label: `${slot === 'bark' ? 'Bark' : 'Branch'} MGA`, emptyLabel: 'Auto (from roughness)' });
  const [shadeCache, setShadeCache] = useState<{ bytes: number; files: number } | null>(null);
  useEffect(() => {
    if (!api?.treeShadeCacheInfo || previewRunning) return;
    void api.treeShadeCacheInfo().then(setShadeCache).catch(() => setShadeCache(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, tick, shown, previewRunning, busy]);
  const clearShadeCache = async () => {
    if (!api?.clearTreeShadeCache) return;
    setShadeCache(await api.clearTreeShadeCache());
    onStatus('Shade cache cleared (bakes are rebuilt at the next Preview/Export)', 'ok');
  };
  const texPanel = (
    <>
      <TexturePanel
        category="Trees"
        slots={panelSlots}
        sets={texSets}
        footer={
          <>
            <button type="button" className="ghost" disabled={busy || !!previewRunning || !!speciesTextures.error} onClick={() => setUi(u => ({ ...u, ...pnwDefaults(u, baseSp, true) }))}>Apply species defaults to this tree</button>
            {!pnwSets.length && <p className="hint">No bark or leaf textures yet. Generate a texture set in Textures, then assign it here. A content pack (Settings, Paths) can also supply textures you already have.</p>}
            {(speciesTextureError || missingTexture) && <p role="alert" style={{ color: 'var(--warn)', fontSize: 13 }}>{speciesTextureError || `Missing texture set: ${missingTexture}. Reassign it from the library, choose another texture, or unassign the missing variant before preview/export.`}</p>}
            <ShadeControls ui={ui} resolved={shadeRes} disabled={busy} hasBranch={Boolean(branchSet)} onChange={(p) => setUi((u) => ({ ...u, ...p }))} onResetSpecies={() => setUi((u) => ({ ...u, shade: resetShadeToSpecies(u, u.species) }))} speciesDiffers={shadeDiffersFromSpecies(ui, ui.species)} />
            <button type="button" className="ghost" style={{ marginTop: 6, fontSize: 11 }} disabled={busy || !!previewRunning || !shadeCache?.files} onClick={() => void clearShadeCache()} title="userData/tree-shade-cache: shaded albedo bakes (pruned automatically after each Preview/Export)">
              Clear shade cache ({shadeCache ? `${(shadeCache.bytes / 1048576).toFixed(1)} MB, ${shadeCache.files} files` : '…'})
            </button>
          </>
        }
      />
      {mgaPick && (
        <SetPicker
          spec={mgaSpec(mgaPick)}
          sets={pnwFor(mgaPick)}
          initialQuery={speciesQuery}
          value={(mgaPick === 'bark' ? ui.barkMgaSetId : ui.branchMgaSetId) ?? null}
          onClose={() => setMgaPick(null)}
          onPick={(id) => {
            set(mgaPick === 'bark' ? 'barkMgaSetId' : 'branchMgaSetId', id);
            setMgaPick(null);
          }}
        />
      )}
    </>
  );

  const disabled = !collectionDir || !api;
  // Export never greys out for a missing/wrong collection — first Export creates the species folder.
  const canRun = Boolean(api) && scriptOk && speciesOk && !busy && !mgaBusy && !missingTexture && !speciesTextureError && assignmentLibraryReady;
  const matchColl = collections.find((c) => collectionMatches(c.name, baseSp)) ?? null;
  const activeMatches = Boolean(activeCollection && speciesOk && collectionMatches(activeCollection.name, baseSp));
  const willCreateFolder = Boolean(speciesOk && !matchColl && !activeMatches);
  const effectivePrefix = (exportPrefix?.custom || prefixDraft || spPrefix).replace(/[^A-Za-z0-9_-]/g, '') || spPrefix;
  const exportTargetKey = matchColl?.id ?? (activeMatches ? activeCollection?.id ?? 'active' : 'new');
  const canExport = canRun;
  /** Why Preview/Export are grey — shown on the button title so it does not look broken. */
  const blockedReason = !api
    ? 'App bridge not ready'
    : !scriptOk
      ? (info?.error ?? 'Tree exporter not found')
      : !speciesOk
        ? `${sp.label} is not supported by this exporter yet`
        : busy
          ? 'Busy — wait for the current job to finish'
          : mgaBusy
            ? 'Building MGA maps…'
            : null;
  const previewTitle = previewRunning
    ? 'Export preview is running'
    : blockedReason
      ? blockedReason
      : willCreateFolder
        ? `Creates collection ${collectionNameFor(baseSp)}, then runs Export preview`
        : 'Export preview: real Blender bake into a temp folder (12–15s; not numbered)';
  const exportTitle = previewRunning
    ? 'Preview is running'
    : blockedReason
      ? blockedReason
      : willCreateFolder
        ? `Creates collection ${collectionNameFor(baseSp)} and exports ${nextName?.name ?? `${effectivePrefix}_01`.toLowerCase()}`
        : 'Headless Blender export_tree.py into exports/{Prefix}_{NN}';
  const existingExportNames = assets.map((a) => a.exportName).filter((n): n is string => Boolean(n));
  const nextFreeName = nextName && !existingExportNames.some((n) => n.toLowerCase() === nextName.name.toLowerCase()) ? nextName.name : null;
  /** Switch to or create the species collection; returns its collectionDir for this click. */
  const ensureSpeciesCollection = async (): Promise<string> => {
    if (activeMatches && collectionDir) return collectionDir;
    if (matchColl) {
      await onSwitchCollection(matchColl);
      return matchColl.collectionDir;
    }
    const created = await onCreateCollection(collectionNameFor(baseSp));
    const dir = typeof created === 'string' && created ? created : null;
    if (!dir) throw new Error(`Could not create collection ${collectionNameFor(baseSp)}`);
    if (prefixDraft && api) {
      const v = prefixDraft.replace(/[^A-Za-z0-9_-]/g, '');
      if (v && v !== spPrefix) await api.setExportPrefix({ collectionDir: dir, prefix: v });
      setPrefixDraft(null);
    }
    return dir;
  };

  const set = <K extends keyof TreeUi>(k: K, v: TreeUi[K]) => setUi((u) => ({ ...u, [k]: v }));
  const unlock = (f: LockField) =>
    setUi((u) => {
      const cur = resolveTree(u, sp);
      const now = !isLocked(u, f);
      const seed: Partial<TreeUi> =
        f === 'trunk_lean' || f === 'wind_sweep' || f === 'wind_dir'
          ? { [f]: u[f] ?? 0 }
          : f === 'crown_width'
          ? { crown_width: round(cur.crown_width, 2) }
          : f === 'crown_base'
            ? { crown_base: cur.crown_base }
            : f === 'fork_chance'
              ? { fork_chance: cur.fork_chance }
              : f === 'snag'
                ? { snag_top_chance: cur.snag_top_chance }
                : { flare_radius_m: round(cur.flare_radius_m, 3) };
      return { ...u, ...(now ? {} : seed), unlocked: { ...u.unlocked, [f]: !now }, ...(f === 'flare' ? { flareAuto: now } : {}) };
    });
  /**
   * Bark/leaf defaults on species pick, never blank: the species' own PNW folder (bark1/leaf1), else the explicit
   * fallback chain in treeGroups (texFolderCandidates). Library (non-PNW) picks are kept; another species' PNW pick is
   * replaced. With no PNW sets at all (PNW folder missing) the current pick is kept.
   */
  const pnwDefaults = (u: TreeUi, s: { key: string; label?: string | null; scriptSpecies: string | null }, reset = false) => {
    const { folders, own } = texFolderCandidates(s.key, [s.label ?? '', s.key, s.scriptSpecies ?? '']);
    const has = (folder: string, slot: 'bark' | 'leaf') => pnwSets.find((x) => normSp(x.species) === normSp(folder) && x.id.endsWith(`/${slot}1`) && x.slot === slot);
    const ownOk = (id: string | null) => Boolean(id && own.some((n) => normSp(id.slice(4).split('/')[0]) === normSp(n)));
    // A PNW id that no longer resolves (stale/unknown set) counts as empty, so it can never leave a blank slot.
    const live = (id: string | null) => (id && id.startsWith('pnw:') && pnwSets.length > 0 && !pnwSets.some((x) => x.id === id) ? null : id);
    const pick = (cur0: string | null, slot: 'bark' | 'leaf') => {
      const cur = reset || u.species !== s.key ? null : live(cur0);
      if (cur && !cur.startsWith('pnw:')) return cur;
      if (ownOk(cur) && pnwSets.some((x) => x.id === cur)) return cur;
      // A species with no own PNW folder (e.g. Pacific dogwood) prefers a library bark set named after it.
      if (slot === 'bark' && !own.some((n) => has(n, 'bark'))) {
        const lib = libBark.find((x) => librarySlotHint(x) !== 'leaf' && own.some((n) => normSp(n).length > 3 && normSp(x.name ?? '').startsWith(normSp(n))));
        if (lib) return lib.id;
      }
      for (const f of folders) {
        const hit = has(f, slot);
        if (hit) return hit.id;
      }
      return cur;
    };
    // Branch is optional (null = exporter reuses bark): keep library/own-folder picks, else own branch1, else none.
    const br = reset || u.species !== s.key ? null : live(u.branchSetId ?? null);
    const branchSetId = br && (!br.startsWith('pnw:') || ownOk(br)) ? br : (own.map((n) => pnwSets.find((x) => normSp(x.species) === normSp(n) && x.slot === 'branch' && x.id.endsWith('/branch1'))).find(Boolean)?.id ?? null);
    const defaults = { barkSetId: pick(u.barkSetId, 'bark'), leafSetId: pick(u.leafSetId, 'leaf') };
    const mapped = reset || u.species !== s.key
      ? applySpeciesTextureDefaults(u, speciesTextures.data, s.key, defaults, false)
      : { ...u, ...defaults };
    return { barkSetId: mapped.barkSetId, leafSetId: mapped.leafSetId, branchSetId,
      barkMgaSetId: mapped.barkSetId !== u.barkSetId || reset ? null : u.barkMgaSetId };
  };
  const appliedAssignment = useRef<{ species: string; bark: string | null; leaf: string | null; pnwReady: boolean } | null>(null);
  useEffect(() => {
    if (openedAsset || !assignmentLibraryReady || speciesTextures.error || assignmentLoadError) return;
    const current = speciesTextures.data[ui.species];
    const next = { species: ui.species, bark: current?.bark?.defaultSetId ?? null, leaf: current?.leaf?.defaultSetId ?? null, pnwReady: Boolean(pnwSets.length) };
    const previous = appliedAssignment.current;
    const force = !previous || previous.species !== next.species || previous.pnwReady !== next.pnwReady;
    appliedAssignment.current = next;
    const barkChanged = force || previous?.bark !== next.bark;
    const leafChanged = force || previous?.leaf !== next.leaf;
    if (!barkChanged && !leafChanged) return;
    setUi(u => {
      const defaults = pnwDefaults(u, baseSp, true);
      return { ...u,
        barkSetId: barkChanged ? defaults.barkSetId : u.barkSetId,
        barkMgaSetId: barkChanged ? null : u.barkMgaSetId,
        leafSetId: leafChanged ? defaults.leafSetId : u.leafSetId,
        branchSetId: force ? defaults.branchSetId : u.branchSetId,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [speciesTextures.data, speciesTextures.error, assignmentLoadError, assignmentLibraryReady, assignmentLibrary, pnwSets, ui.species, openedAsset]);
  // Picking a species fills only the preset fields the user hasn't edited by hand (applySpeciesPreset).
  const pickSpecies = (k: string) => {
    const s = speciesFor(species, k, supportedList);
    if (ui.species !== s.key) { setOpenedAsset(null); setUpdateExisting(false); setSelected(new Set()); }
    // Shade belongs to the tree: load the new species' saved shade (neutral if none) instead of carrying it over.
    setUi((u) => (u.species === s.key ? { ...applySpeciesPreset(u, speciesFor(species, u.species, supportedList), s), ...pnwDefaults(u, s) } : { ...applySpeciesPreset(u, speciesFor(species, u.species, supportedList), s), ...loadTreeShade(s.key), ...pnwDefaults(u, s) }));
    // Switch to this species' existing collection (matched by name); none -> amber mismatch + Create button.
    const m = collections.find((c) => collectionMatches(c.name, s));
    if (m && activeCollection?.id !== m.id) {
      void onSwitchCollection(m);
      onStatus(`Switched to collection ${m.name} for ${s.label}`, 'ok');
    }
  };
  // 0.1.77: Reset to species also applies the species' default shade (e.g. the brighter Garry oak leaf).
  const resetToSpecies = () => setUi((u) => ({ ...applySpeciesPreset(u, baseSp, baseSp, true), shade: resetShadeToSpecies(u, u.species) }));
  const comingSoon = `Coming soon - export_tree.py ${info?.exporterVersion ?? ''} has no preset for this yet`.replace('  ', ' ');
  // Age class sets Height to the species' typical height for that age, unless Height was edited by hand
  // (differs from the current age's default). Locked sliders then follow the new height.
  // Age change re-validates textures too (old-growth red alder kept an unresolved bark/branch id -> blank thumbs, untextured trunk).
  const pickAge = (age: AgeClass) => setUi((u) => ({ ...applyAgePreset(u, baseSp, age), ...pnwDefaults(u, baseSp) }));
  // Safety net: once PNW sets are known, any PNW bark/branch/leaf id that does not resolve falls back to the species set.
  useEffect(() => {
    if (!pnwSets.length) return;
    const bad = (id: string | null | undefined) => Boolean(id && id.startsWith('pnw:') && !pnwSets.some((x) => x.id === id));
    if (bad(ui.barkSetId) || bad(ui.leafSetId) || bad(ui.branchSetId)) setUi((u) => ({ ...u, ...pnwDefaults(u, baseSp) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pnwSets, ui.barkSetId, ui.leafSetId, ui.branchSetId, ui.age_class]);
  // v2.6 preset display: the last shown pack's manifest.resolved (v2.6.2+) when it is the same species/family and the
  // value came from the preset, else the hardcoded mirror (v26Preset).
  const resolvedPreset = (k: V26Key): number | null | undefined => {
    const m = shown?.manifest as { species?: string | null; family?: string | null; resolved?: Record<string, { value?: unknown; source?: unknown }> } | null | undefined;
    const r = m?.resolved?.[k];
    if (!r || typeof r.value !== 'number') return undefined;
    const same = sp.familyOnly ? m?.species == null && m?.family === sp.familyOnly : m?.species === sp.scriptSpecies;
    if (!same || String(r.source ?? '').startsWith('explicit')) return undefined;
    return r.value;
  };
  const barkTileFromTable = (): number | undefined => {
    if (sp.familyOnly || !sp.scriptSpecies) return undefined; // table is per species only
    const e = info?.barkTileDefaults?.[sp.scriptSpecies]?.[ui.age_class ?? 'mature'];
    if (!e || typeof e.bark_tile_m !== 'number') return undefined;
    const k = typeof e.height_m === 'number' && e.height_m > 0 ? ui.height_m / e.height_m : 1;
    return Math.round(Math.min(10, Math.max(0.1, e.bark_tile_m * k)) * 100) / 100;
  };
  const renderV26 = (d: (typeof V26_SLIDERS)[number]) => {
    const rg = info!.v26Params![d.key]!;
    const fromManifest = resolvedPreset(d.key);
    // bark_tile: schema table for this species + age, scaled linearly by current height / table height (v2.6.4+).
    const fromTable = d.key === 'bark_tile' && fromManifest === undefined ? barkTileFromTable() : undefined;
    const pre = fromManifest ?? fromTable ?? v26Preset(sp.familyOnly ? null : sp.scriptSpecies, sp.familyOnly ?? familyOf(baseSp.key))[d.key];
    const cur = ui.v26?.[d.key] ?? (d.key === 'stem_count' && ui.stem_count && ui.stem_count !== 1 && normKey(sp.scriptSpecies ?? '') === 'paperbirch' ? ui.stem_count : undefined);
    // Table value is an estimate (exporter uses the real trunk thickness): prefix '~'.
    const preText = pre === null ? d.presetHint ?? 'off' : `${fromManifest === undefined && fromTable !== undefined ? '~' : ''}${d.fmt(pre)}`;
    return (
      <Field
        key={d.key}
        label={d.label}
        value={cur === undefined ? `${preText} (preset${fromManifest !== undefined ? ', from last preview' : fromTable !== undefined ? `, ${String(ui.age_class).replace('_', ' ')} at ${ui.height_m.toFixed(1)} m` : ''})` : d.fmt(cur)}
        extra={cur !== undefined ? <button type="button" className="ghost" style={{ fontSize: 11, padding: '0 6px' }} disabled={busy} title="Back to the exporter preset (not sent)" onClick={() => setV26(d.key, null)}>preset</button> : undefined}
      >
        <FineSlider min={rg.min} max={rg.max} step={rg.integer ? 1 : d.step} fixedStep={d.fixedStep} value={cur ?? pre ?? d.unset ?? rg.min} defaultValue={pre ?? d.unset ?? rg.min} disabled={busy} onChange={(e) => setV26(d.key, Number(e.target.value))} />
      </Field>
    );
  };
  // v2.6 sliders: null = back to the exporter preset (key not sent).
  const setV26 = (k: V26Key, v: number | null) =>
    setUi((u) => {
      const n = { ...(u.v26 ?? {}) };
      if (v === null) delete n[k];
      else n[k] = v;
      return { ...u, v26: n, ...(k === 'stem_count' ? { stem_count: undefined } : {}) };
    });
  const savePivot = async (p: [number, number] | null) => {
    if (!api || !leafSet) return;
    setPivots(await api.setLeafPivot({ key: leafSet.id, pivot: p }));
  };

  const showPack = useCallback(
    async (packDir: string, isPreview: boolean) => {
      if (!api) return;
      const m = await api.treeReadManifest(packDir);
      setShown({ packDir, manifest: m.manifest ?? null, checks: m.checks ?? null, preview: isPreview, key: keyRef.current });
    },
    [api],
  );

  const validateTreeTextures = async () => {
    if (missingTexture || speciesTextureError) throw new Error(String(speciesTextureError || `Missing texture set: ${missingTexture}`));
    // 0.1.67: missing files (every role + moss) are collected by preflightTextures() and shown in the missing-texture dialog.
  };
  /** Read-only resolve check of every texture role + the bark moss overlay; [] when all resolve. */
  const preflightTextures = async (): Promise<MissingTexture[]> => {
    if (!api) return [];
    if (api.treeCheckTextures) {
      const r = await api.treeCheckTextures({ params });
      return r.missing ?? [];
    }
    const out: MissingTexture[] = [];
    const keyed: [string, string | null | undefined][] = [['bark_texture', tex.bark], ['leaf_texture', tex.leaf], ['branch_texture', tex.branch], ['bark_texture_nrm', tex.barkNrm], ['bark_texture_mga', tex.barkMga], ['branch_texture_nrm', tex.branchNrm], ['branch_texture_mga', tex.branchMga]];
    for (const [key, path] of keyed) {
      if (path && !(await api.pathExists(path))) out.push({ key, path, reason: 'file not found' });
    }
    return out;
  };
  // 0.1.68 test hook (TL_TEST_HOOK=1 only): drive the missing-texture dialog's real buttons headlessly.
  const testCalls = useRef<Array<{ fn: 'preview' | 'export'; allowMissing: boolean; opts?: { name: string; overwrite: boolean } }>>([]);
  useEffect(() => {
    if (!api?.testHook) return;
    const w = window as unknown as { __tlTest?: Record<string, unknown> };
    const click = (id: string) => {
      const b = document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
      if (!b) return false;
      b.click();
      return true;
    };
    w.__tlTest = {
      ...(w.__tlTest ?? {}),
      treeDialog: () => (missingDlg ? { kind: missingDlg.kind, missing: missingDlg.missing, opts: missingDlg.opts ?? null } : null),
      showMissingDialog: (kind: 'export' | 'preview', missing: MissingTexture[], opts?: { name: string; overwrite: boolean }) => setMissingDlg({ kind, missing, opts }),
      clickCancel: () => click('tl-missing-cancel'),
      clickExportAnyway: () => click('tl-missing-export-anyway'),
      treeCalls: () => testCalls.current.slice(),
      runPreview: () => handlePreview(),
      runExport: (name: string, overwrite = false) => handleExport({ name, overwrite }),
      canRun: () => canRun,
    };
  });
  const handlePreview = async (allowMissing = false) => {
    if (api?.testHook) testCalls.current.push({ fn: 'preview', allowMissing });
    if (!api || !canRun || previewRunning) return;
    if (!allowMissing) {
      try {
        await validateTreeTextures();
        const missing = await preflightTextures();
        if (missing.length) {
          setMissingDlg({ kind: 'preview', missing });
          onStatus(`Export preview blocked: ${missing.length} texture file(s) missing`, 'err');
          return;
        }
      } catch (err) {
        onStatus(err instanceof Error ? err.message : String(err), 'err');
        return;
      }
    }
    setPreviewRunning({ elapsed: 0, line: 'Starting Blender…' });
    onStatus('Previewing tree export (temp folder, not numbered)…', 'busy');
    const off = api.onTreeProgress((d) => setPreviewRunning({ elapsed: d.elapsed, line: d.line }));
    const timer = window.setInterval(() => setPreviewRunning((p) => (p ? { ...p, elapsed: p.elapsed + 0.5 } : p)), 500);
    try {
      await validateTreeTextures();
      const dir = await ensureSpeciesCollection();
      const name = nextName?.name ?? 'TreePreview';
      const res = await api.treePreview({ blenderPath, params: { ...params, name }, name, collectionDir: dir, allowMissingTextures: allowMissing });
      if (res.blocked === 'textures') {
        setMissingDlg({ kind: 'preview', missing: res.missingTextures ?? [] });
        onStatus(`Export preview blocked: ${(res.missingTextures ?? []).length} texture file(s) missing`, 'err');
        return;
      }
      if (res.exportOk && res.packDir) {
        const s: Shown = { packDir: res.packDir, manifest: res.manifest ?? null, checks: res.checks ?? null, preview: true, key };
        setPreview({ ...s, key });
        setShown(s);
        setViewMode('auto');
        onStatus(
          res.ok
            ? `Preview ready (${Number(res.elapsed_s ?? 0).toFixed(1)}s) — not exported${texNote(res.textureWarnings)}`
            : `Preview: Export FAILED checks — ${res.error ?? ''}${texNote(res.textureWarnings)}`,
          res.ok && !res.textureWarnings?.length ? 'ok' : 'err',
        );
      } else {
        if (!res.cancelled) setShown((p) => (p ? { ...p, checks: null } : p));
        onStatus(res.cancelled ? 'Preview cancelled' : `Preview failed: ${res.error ?? 'unknown'}${res.trace ? ` — ${String(res.trace).split('\n').slice(-2).join(' ')}` : ''}`, res.cancelled ? 'idle' : 'err');
      }
    } catch (err) {
      setShown((p) => (p ? { ...p, checks: null } : p));
      onStatus(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      window.clearInterval(timer);
      off();
      setPreviewRunning(null);
    }
  };

  const texNote = (w?: MissingTexture[]) =>
    w && w.length ? ` · EXPORTED ANYWAY: ${w.length} missing texture(s) replaced by placeholders (${w.map((x) => x.role ?? x.key).join(', ')})` : '';
  const missingBox = missingDlg ? (
    <div className="hint" role="alertdialog" aria-label="Missing textures" style={{ border: '1px solid var(--danger)', borderRadius: 4, padding: '6px 8px', margin: '4px 0' }}>
      <div>
        <strong>{missingDlg.kind === 'export' ? 'Export' : 'Export preview'} blocked:</strong> {missingDlg.missing.length} texture file(s) missing. Reassign them, or export
        with placeholders (logged in the run log).
      </div>
      {missingDlg.missing.some((m) => m.key === 'leaf_texture') && (
        <div data-testid="tl-missing-leaf-warning" style={{ color: 'var(--warn)', margin: '4px 0' }}>
          <strong>Leaf colour texture missing:</strong> Export anyway uses procedural leaves, which make the crown noticeably thinner than with
          the real leaf texture. Reassign the leaf texture for a finished tree.
        </div>
      )}
      <ul style={{ margin: '4px 0 4px 16px', padding: 0, maxHeight: 140, overflow: 'auto' }}>
        {missingDlg.missing.map((m, i) => (
          <li key={i} style={{ wordBreak: 'break-all' }}>
            <strong>{m.role ?? m.key}</strong>: {m.reason ?? 'not found'}
            {m.path ? ` — ${m.path}` : ''}
          </li>
        ))}
      </ul>
      <div style={{ display: 'flex', gap: 6 }}>
        <button
          type="button"
          data-testid="tl-missing-export-anyway"
          disabled={busy || !!previewRunning}
          onClick={() => {
            const d = missingDlg;
            setMissingDlg(null);
            if (d.kind === 'export' && d.opts) void handleExport(d.opts, true);
            else void handlePreview(true);
          }}
        >
          Export anyway (use placeholder)
        </button>
        <button type="button" data-testid="tl-missing-cancel" onClick={() => setMissingDlg(null)}>
          Cancel
        </button>
      </div>
    </div>
  ) : null;
  const legacyNote = (l?: { from: string; to: string; renamed: boolean } | null) =>
    !l ? '' : l.renamed ? ` · renamed ${l.from} → ${l.to} (check mod references)` : ` · kept legacy mixed-case name ${l.from}`;
  const legacyMixedName =
    exportDraft !== null
      ? (/[A-Z]/.test(exportDraft) && existingExportNames.some((n) => n === exportDraft) ? exportDraft : null)
      : nextName && !nextName.isNew && /[A-Z]/.test(nextName.name)
        ? nextName.name
        : null;
  const legacyBox = legacyMixedName ? (
    <div className="hint" style={{ border: '1px solid var(--warn)', borderRadius: 4, padding: '4px 6px', margin: '4px 0' }}>
      <div>
        <strong>{legacyMixedName}</strong> is a legacy mixed-case name. TF3 wants lowercase names, but the mod may still reference this one, so
        re-export keeps it unless you opt in.
      </div>
      <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input type="checkbox" checked={lowercaseLegacy} disabled={busy} onChange={(e) => setLowercaseLegacy(e.target.checked)} />
        Lowercase on export (→ {legacyMixedName.toLowerCase()}; old folder moved to exports/.overwritten)
      </label>
    </div>
  ) : null;

  const handleExport = async (opts: { name: string; overwrite: boolean }, allowMissing = false) => {
    if (api?.testHook) testCalls.current.push({ fn: 'export', allowMissing, opts });
    if (!api || !canRun) return;
    // 0.1.67: check before anything is written (library asset, export folder).
    if (!allowMissing) {
      try {
        await validateTreeTextures();
        const missing = await preflightTextures();
        if (missing.length) {
          setMissingDlg({ kind: 'export', missing, opts });
          onStatus(`Export blocked: ${missing.length} texture file(s) missing`, 'err');
          return;
        }
      } catch (err) {
        onStatus(`Export FAILED: ${err instanceof Error ? err.message : String(err)}`, 'err');
        return;
      }
    }
    setBusy(true);
    onStatus(willCreateFolder ? `Creating collection ${collectionNameFor(baseSp)} and exporting…` : 'Exporting tree via Blender…', 'busy');
    try {
      await validateTreeTextures();
      const dir = await ensureSpeciesCollection();
      // Same rule as rocks: a confirmed overwrite of a pack owned by a library tree updates that tree in place.
      const owner = opts.overwrite ? assets.find((a) => a.exportName?.toLowerCase() === opts.name.toLowerCase()) : undefined;
      const inPlace = Boolean(owner);
      const name = owner ? owner.name : treeAssetName(ui);
      const written = await api.writeAsset({
        collectionDir: dir,
        name,
        params: { ...params, name } as never,
        unique: !inPlace,
      });
      await api.setExportOptions?.({ collectionDir: dir, assetName: written.name, options: { downscale: texDownscale } });
      const res = await api.treeExport({ blenderPath, collectionDir: dir, assetName: written.name, saveAsNew: !inPlace, speciesPrefix: effectivePrefix, exportName: opts.name, overwrite: opts.overwrite, lowercaseLegacy: opts.overwrite && lowercaseLegacy, allowMissingTextures: allowMissing });
      setTick((n) => n + 1);
      if (res.blocked === 'textures') {
        setMissingDlg({ kind: 'export', missing: res.missingTextures ?? [], opts });
        onStatus(`Export blocked: ${(res.missingTextures ?? []).length} texture file(s) missing`, 'err');
        return;
      }
      // Export-time downscale of the pack copies only (Blender's sources / library textures untouched).
      let dsNote = '';
      if (res.exportOk && res.packDir && texDownscale.enabled && api.downscalePack) {
        onStatus(`Downscaling tree textures to ${texDownscale.size}…`, 'busy');
        const d = await api.downscalePack({ packDir: res.packDir, size: texDownscale.size });
        dsNote = d.ok ? ` · downscaled ${(d.files ?? []).filter((f) => !f.skipped).length} map(s) to ${texDownscale.size}` : ` · DOWNSCALE FAILED: ${d.error ?? 'unknown'}`;
      }
      if (res.exportOk && res.packDir) {
        setShown({ packDir: res.packDir, manifest: res.manifest ?? null, checks: res.checks ?? null, preview: false, key });
        setPreview(null);
        setViewMode('auto');
        // Library thumbnail from the exporter's 3/4 colour preview.
        try {
          const png = `${res.packDir}\\preview_34_colour.png`;
          if (await api.pathExists(png)) await api.saveThumb({ collectionDir: dir, assetName: written.name, bytes: new Uint8Array(await api.readBinary(png)) });
        } catch {
          /* thumb optional */
        }
      }
      if (!(res.exportOk && res.packDir)) setShown((p) => (p ? { ...p, checks: null } : p));
      await refreshAssets(dir);
      setOpenedAsset(inPlace ? written.name : null);
      setSelected(new Set([written.name]));
      const t = res.manifest?.tris;
      if (res.ok) {
        onStatus(
          `Export OK: ${res.name} — ${sp.label} seed ${ui.seed} · LOD0 ${t?.lod0 ?? '?'} / LOD1 ${t?.lod1 ?? '?'} / LOD2 ${t?.lod2 ?? '?'} tris · sink ${Number(res.manifest?.sink_m ?? 0).toFixed(3)} m · ${String(res.manifest?.age_class ?? ui.age_class).replace('_', ' ')}${(res.manifest?.snag_top as { built?: boolean } | undefined)?.built ? ' · snag top' : ''}` +
            (res.isNew === false ? ' (updated existing)' : '') +
            dsNote +
            legacyNote(res.legacyName) +
            texNote(res.textureWarnings) +
            (res.warnings?.length ? ` · ${res.warnings.join('; ')}` : ''),
          res.textureWarnings?.length || res.warnings?.length ? 'err' : 'ok',
        );
      } else {
        onStatus(`Export FAILED: ${res.error ?? 'unknown'}${texNote(res.textureWarnings)}${res.oldPackKept?.length ? ' · old pack left in place' : ''}`, 'err');
      }
    } catch (err) {
      setShown((p) => (p ? { ...p, checks: null } : p));
      onStatus(`Export FAILED: ${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  // Deselect: sliders stay as they are; Export goes back to the next free (new) name.
  const handleDeselect = () => {
    setSelected(new Set());
    setOpenedAsset(null);
    onStatus('Deselected — current settings kept; Export will create a new asset', 'idle');
  };

  const onToggleSelect = (name: string, multi: boolean) => {
    // Clicking the only selected card again deselects it.
    if (!multi && selected.size === 1 && selected.has(name)) {
      handleDeselect();
      return;
    }
    setSelected((prev) => {
      const next = new Set(multi ? prev : []);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
    const a = assets.find((x) => x.name === name);
    setTexDownscale(defaultDownscale('Trees'));
    if (a && api?.getExportOptions && collectionDir) {
      void api.getExportOptions({ collectionDir, assetName: name }).then((o) => setTexDownscale(normalizeDownscale(o?.downscale, 'Trees')));
    }
    const raw = a?.params as unknown as { kind?: string; ui?: Partial<TreeUi>; species?: string; seed?: number; height_m?: number } | null;
    // Very old library trees have no ui block: rebuild one from the exporter keys (species/seed/height).
    const p =
      raw && raw.kind === 'tree' && !raw.ui
        ? { ...raw, ui: { species: String(raw.species ?? DEFAULT_SPECIES).replace(/_/g, ''), ...(typeof raw.seed === 'number' ? { seed: raw.seed } : {}), ...(typeof raw.height_m === 'number' ? { height_m: raw.height_m } : {}) } as Partial<TreeUi> }
        : raw;
    if (p && p.kind === 'tree' && p.ui) {
      const s = speciesFor(species, String(p.ui.species ?? DEFAULT_SPECIES), supportedList);
      setViewGroup(null);
      const age = (p.ui.age_class as AgeClass | undefined) ?? 'mature';
      // A saved asset's own shade wins; older assets without one get the tree's saved shade.
      // 0.1.85: a saved tree keeps its stored height exactly (never re-picked from the age ranges); trees saved before
      // 0.1.85 have no height_src and load as 'stored', so their exports keep the exporter's seed jitter as before.
      const d0 = defaultTreeUi(s, age, typeof p.ui.seed === 'number' ? p.ui.seed : 1);
      setUi({ ...d0, ...loadTreeShade(s.key), ...p.ui, age_class: age, unlocked: { ...(p.ui.unlocked ?? {}) }, ...heightSrcOnLoad(p.ui, d0) });
      setOpenedAsset(name);
      if (a?.exportDir && a.hasExport) void showPack(a.exportDir, false);
      else setShown(null);
      onStatus(`Opened ${name}${a?.exportName ? ` (export ${a.exportName})` : ''}`, 'ok');
    } else if (a) {
      onStatus(`${name} is not a tree asset`, 'err');
    }
  };

  const lockedTitle = (f: LockField) => (ui.lockAll ? undefined : 'Turn on Proportion lock to make this follow height');
  const banner = !info ? null : !info.scriptExists || !info.tgaIoExists ? (
    <div className="hint" style={{ background: 'var(--danger-fill)', color: 'var(--text)', padding: 8, borderRadius: 4 }}>
      {info.error ?? `Tree exporter not found: ${info.scriptPath}`}
    </div>
  ) : !speciesOk ? (
    <div className="hint" style={{ background: 'var(--warn)', color: 'var(--on-accent)', padding: 8, borderRadius: 4 }}>
      {sp.label}: coming soon - export_tree.py {info.exporterVersion ?? ''} supports {info.supportedSpecies.join(', ')}. Preview/Export are disabled for this pick.
    </div>
  ) : null;

  return (
    <>
      <div className="left-stack">
        {nav}
        <div className="panel">
          <div className="panel-header">Trees</div>
          <div className="panel-pinned">
            {banner}
            {!collectionDir && <p className="hint">Create or pick a collection under Trees to export.</p>}

            <div className="section-title">Species</div>
            {/* Row 1: groups (click = generic tree of that type). Row 2: species chips. Greyed = coming soon. */}
            <div className="btn-row tight" style={{ flexWrap: 'wrap', gap: 4 }}>
              {TREE_GROUPS.map((g) => {
                const pick = groupPick(g);
                const gen = speciesFor(species, pick, supportedList);
                const on = shownGroup?.id === g.id;
                return (
                  <button
                    key={g.id}
                    type="button"
                    className={on ? 'primary' : 'ghost'}
                    disabled={busy}
                    style={{ opacity: gen.scriptSpecies ? 1 : 0.45, padding: '2px 8px' }}
                    title={`${gen.scriptSpecies ? (g.defaultSpecies ? `${gen.label} (group default)` : `Generic ${g.label.toLowerCase()} (uses ${gen.scriptSpecies})`) : (g.defaultSpecies ? `${comingSoon} (default: ${gen.label})` : GENERIC_SOON)} - family ${familyOf(pick)}`}
                    onClick={() => {
                      setViewGroup(g.id);
                      if (gen.scriptSpecies && groupOf(ui.species)?.id !== g.id) pickSpecies(pick);
                    }}
                  >
                    {g.label}
                  </button>
                );
              })}
            </div>
            {shownGroup && (
              <div className="btn-row tight" style={{ flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                {!shownGroup.defaultSpecies && (() => {
                  const gk = genericKey(shownGroup.id);
                  const gen = speciesFor(species, gk, supportedList);
                  return (
                    <button type="button" className={ui.species === gk ? 'primary' : 'ghost'} disabled={busy || !gen.scriptSpecies} style={{ opacity: gen.scriptSpecies ? 1 : 0.45, padding: '1px 8px', fontSize: 11, borderRadius: 12 }} title={gen.scriptSpecies ? `Generic ${shownGroup.label.toLowerCase()}` : GENERIC_SOON} onClick={() => pickSpecies(gk)}>
                      Generic
                    </button>
                  );
                })()}
                {shownGroup.species.map((c) => {
                  const s = speciesFor(species, c.key, supportedList);
                  const cur = !isGeneric(ui.species) && ui.species.split('_')[0] === c.key;
                  return (
                    <span key={c.key} title={s.scriptSpecies ? c.note ?? s.label : `${comingSoon}${c.note ? ` - ${c.note}` : ''}`}>
                      <button type="button" className={cur ? 'primary' : 'ghost'} disabled={busy || !s.scriptSpecies} style={{ opacity: s.scriptSpecies ? 1 : 0.45, padding: '1px 8px', fontSize: 11, borderRadius: 12 }} onClick={() => pickSpecies(c.key)}>
                        {c.chip}
                      </button>
                    </span>
                  );
                })}
              </div>
            )}
            <p className="hint" style={{ margin: '4px 0', display: 'flex', gap: 8, alignItems: 'center' }}>
              <span>
                <b>{sp.label}</b>
                {ui.species.includes('_') && !isGeneric(ui.species) ? ' (saved variant)' : ''} · next name {nextName?.name ?? `${spPrefix}_NN`}
              </span>
              {(presetDirty(ui, baseSp) || shadeDiffersFromSpecies(ui, ui.species)) && (
                <button type="button" className="ghost" style={{ fontSize: 11, padding: '0 6px' }} disabled={busy} onClick={resetToSpecies} title="Reset size/crown/fork/flare/slope sliders, locks and species shade to this species' preset">
                  Reset to species
                </button>
              )}
            </p>
            <div className="section-title">Age</div>
            <div className="btn-row tight" style={{ flexWrap: 'wrap', gap: 4 }}>
              {AGE_CLASSES.map((a) => (
                <button key={a.id} type="button" className={ui.age_class === a.id ? 'primary' : 'ghost'} disabled={busy} style={{ padding: '1px 8px', fontSize: 11, borderRadius: 12 }} onClick={() => pickAge(a.id)}>
                  {a.label}
                </button>
              ))}
            </div>
          </div>
          <div className="panel-body">
            <CollapsibleSection id="trees.character" title="Character">
            {archetype && (
              <p className="hint" style={{ opacity: 0.8 }} title="foliage_archetype reported by export_tree.py (read-only)">
                Foliage archetype: <b>{archetype}</b>
              </p>
            )}
            {isShorePine(sp) && (
              <Field label="Growth form" value={v24 ? '' : 'needs exporter v2.4'}>
                <select value={ui.growth_form ?? 'auto'} disabled={busy || !v24} onChange={(e) => set('growth_form', e.target.value as GrowthForm)} style={{ width: '100%' }}>
                  {GROWTH_FORMS.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {V26_SLIDERS.filter((d) => !d.section && info?.v26Params?.[d.key]).map(renderV26)}
            {sp.latin && <p className="hint" style={{ opacity: 0.7, fontStyle: 'italic' }}>{sp.latin} · {ageRange ? `${AGE_CLASSES.find((a) => a.id === ui.age_class)?.label ?? ''} ${ageRange[0]}–${ageRange[1]} m` : `${sp.heightRange[0]}–${sp.heightRange[1]} m`}</p>}

            </CollapsibleSection>
            <CollapsibleSection id="trees.size" title="Size" defaultOpen>
            <Field label="Height (m)" value={ui.height_m.toFixed(2)}>
              <FineSlider min={3} max={90} step={0.1} value={ui.height_m} defaultValue={sp.defaultHeight} disabled={busy} onChange={(e) => { const h = Number(e.target.value); setUi((u) => applyHeightEdit(u, baseSp, h)); }} />
            </Field>
            {baseSp.scriptSpecies === 'fan_palm' && (
              <>
                <Field label="Fronds" value={String(ui.palm_fronds ?? 28)}>
                  <FineSlider min={8} max={64} step={1} value={ui.palm_fronds ?? 28} defaultValue={28} disabled={busy} onChange={(e) => set('palm_fronds', Number(e.target.value))} />
                </Field>
                <Field label="Dead-frond skirt" value={(ui.palm_skirt ?? 0.35).toFixed(2)}>
                  <FineSlider min={0} max={1} step={0.05} value={ui.palm_skirt ?? 0.35} defaultValue={0.35} disabled={busy} onChange={(e) => set('palm_skirt', Number(e.target.value))} />
                </Field>
                <p className="hint">Fan palm: slender trunk with ringed leaf-base bark, a crown of palmate fronds, and a skirt of dead fronds. Skirt 0 leaves the trunk bare below the crown. Trunk lean is below.</p>
              </>
            )}
            <label className="hint" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input type="checkbox" checked={ui.lockAll} disabled={busy} onChange={(e) => set('lockAll', e.target.checked)} />
              Proportion lock — crown, flare and branches follow height ({sp.label} ratios)
            </label>
            <Field
              label="Crown width (m)"
              value={r.crown_width.toFixed(2)}
              extra={<LockToggle locked={isLocked(ui, 'crown_width')} disabled={busy || !ui.lockAll} title={lockedTitle('crown_width')} onToggle={() => unlock('crown_width')} />}
            >
              <FineSlider
                min={0.5}
                max={60}
                step={0.05}
                value={r.crown_width}
                defaultValue={round(sp.crownWidthRatio * ui.height_m, 2)}
                disabled={busy || isLocked(ui, 'crown_width')}
                onChange={(e) => set('crown_width', Number(e.target.value))}
              />
            </Field>
            <Field
              label="Crown base (fraction of height)"
              value={`${r.crown_base.toFixed(3)} · ${(r.crown_base * ui.height_m).toFixed(1)} m`}
              extra={<LockToggle locked={isLocked(ui, 'crown_base')} disabled={busy || !ui.lockAll} title={lockedTitle('crown_base')} onToggle={() => unlock('crown_base')} />}
            >
              <FineSlider min={0} max={0.8} step={0.005} value={r.crown_base} defaultValue={sp.crownBaseRatio} disabled={busy || isLocked(ui, 'crown_base')} onChange={(e) => set('crown_base', Number(e.target.value))} />
            </Field>
            <Field
              label="Trunk thickness"
              value={`${(ui.trunk_thickness ?? 1).toFixed(2)}${v2612 ? '' : ' (not sent)'}`}
              extra={<LockToggle locked={isLocked(ui, 'trunk_thickness')} disabled={busy || !ui.lockAll || !v2612} title={lockedTitle('trunk_thickness')} onToggle={() => unlock('trunk_thickness')} />}
            >
              <FineSlider
                min={TRUNK_THICKNESS_MIN}
                max={isLocked(ui, 'trunk_thickness') ? ttLockedMax : TRUNK_THICKNESS_MAX}
                step={0.01}
                value={Math.min(isLocked(ui, 'trunk_thickness') ? ttLockedMax : TRUNK_THICKNESS_MAX, ui.trunk_thickness ?? 1)}
                defaultValue={1}
                disabled={busy || !v2612}
                onChange={(e) => set('trunk_thickness', Number(e.target.value))}
              />
            </Field>
            {v2612 && !isLocked(ui, 'trunk_thickness') && (ui.trunk_thickness ?? 1) > ttLockedMax && <p className="hint" style={{ fontSize: 11, color: 'var(--warn)' }}>above {ttLockedMax.toFixed(1)} may fail trunk-visibility checks on this species</p>}
            <Field label="Seed variance" value={`${(ui.seed_variance ?? 0.05).toFixed(2)}${v2612 ? '' : ' (not sent)'}`}>
              <FineSlider min={0} max={0.1} step={0.01} value={ui.seed_variance ?? 0.05} defaultValue={0.05} disabled={busy || !v2612} onChange={(e) => set('seed_variance', Number(e.target.value))} />
            </Field>
            <p className="hint" style={{ opacity: 0.65 }}>small natural nudge in trunk thickness, first-limb height and height per seed{ui.height_src === 'range' ? ' (height: the seed already picks it inside the age range, so no extra nudge)' : ''}</p>
            {!v2612 && <div className="hint" style={{ fontSize: 11, color: 'var(--warn)' }}>needs tree exporter v2.6.12</div>}
            <p className="hint" style={{ opacity: 0.65 }}>
              Branch sizes: export_tree.py v1 has no separate branch-size input; limb length and spray size come from crown width × height, so they follow the lock through crown width.
            </p>

            </CollapsibleSection>
            <CollapsibleSection id="trees.trunk" title="Trunk">
            {V26_SLIDERS.filter((d) => d.section === 'trunk' && info?.v26Params?.[d.key]).map(renderV26)}
            <Field label="Trunk kink" value={`${kink.toFixed(3)}${kinkOk ? '' : ' (not sent)'}`}>
              <FineSlider min={0} max={1} step={0.005} value={kink} defaultValue={0.5} disabled={busy} onChange={(e) => set('trunk_kink', Number(e.target.value))} />
            </Field>
            {!kinkOk && (
              <div className="hint" style={{ fontSize: 11, color: 'var(--warn)' }} title="trunk_kink is stored in params but only sent to export_tree.py v2.3+">
                Needs exporter v2.3 (found {info?.exporterVersion ?? 'unknown'})
              </div>
            )}

            {(['trunk_lean', 'wind_sweep', 'wind_dir'] as const).map((f) => {
              const rg = V24_RANGES[f];
              const locked = isLocked(ui, f);
              const lbl = f === 'trunk_lean' ? 'Trunk lean' : f === 'wind_sweep' ? 'Wind sweep' : 'Wind direction (°)';
              const tip =
                f === 'trunk_lean'
                  ? '0..1: trunk top shifts 0.40 × height × lean toward wind direction. Locked = preset (shore pine: sheltered 0.02, exposed 0.35, coastal bluff 0.75)'
                  : f === 'wind_sweep'
                    ? '0..1. Locked = preset'
                    : 'Degrees counter-clockwise from +X (0..360). Locked = direction picked from the seed';
              return (
                <Field
                  key={f}
                  label={lbl}
                  value={locked ? (f === 'wind_dir' ? 'from seed' : 'preset') : (ui[f] ?? 0).toFixed(f === 'wind_dir' ? 0 : 3)}
                  extra={<LockToggle locked={locked} disabled={busy || !ui.lockAll} title={lockedTitle(f) ?? tip} onToggle={() => unlock(f)} />}
                >
                  <FineSlider min={rg.min} max={rg.max} step={rg.step} value={ui[f] ?? 0} defaultValue={0} disabled={busy || locked} onChange={(e) => set(f, Number(e.target.value))} />
                </Field>
              );
            })}
            {!v24 && <V24Note found={info?.exporterVersion} />}

            </CollapsibleSection>
            <CollapsibleSection id="trees.branches" title="Branches &amp; foliage" defaultOpen>
            <Field label="Branch density" value={(ui.branch_density ?? 0.5).toFixed(3)}>
              <FineSlider min={0} max={1} step={0.005} value={ui.branch_density ?? 0.5} defaultValue={0.5} disabled={busy} onChange={(e) => set('branch_density', Number(e.target.value))} />
            </Field>
            <Field label="Leaf fullness" value={(ui.leaf_fullness ?? 0.5).toFixed(3)}>
              <FineSlider min={0} max={1} step={0.005} value={ui.leaf_fullness ?? leafFullnessDefault(sp.scriptSpecies)} defaultValue={leafFullnessDefault(sp.scriptSpecies)} disabled={busy} onChange={(e) => set('leaf_fullness', Number(e.target.value))} />
            </Field>
            {fullnessNote && (
              <p className="hint" data-testid="leaf-fullness-note" style={{ fontSize: 11, marginTop: -4, color: fullnessNote.capped ? 'var(--warn)' : undefined }} title={fullnessNote.title}>
                {fullnessNote.text}
              </p>
            )}
            {!v24 && <V24Note found={info?.exporterVersion} />}

            </CollapsibleSection>
            <CollapsibleSection id="trees.fork" title="Fork">
            <Field label="Split">
              <div className="btn-row tight" style={{ flexWrap: 'wrap', gap: 4 }}>
                {SPLIT_MODES.filter((m) => !isRedcedar(ui.species) || m.key === 'never').map((m) => (
                  <button
                    key={m.key}
                    className={effectiveSplitModeForFamily(ui, familyOf(baseSp.key)) === m.key ? 'primary' : 'ghost'}
                    style={{ padding: '1px 8px', fontSize: 11, borderRadius: 12 }}
                    disabled={busy || (m.key === 'always' && splitAlwaysUnavailable(ui.age_class, familyOf(baseSp.key)))}
                    title={m.key === 'always' && splitAlwaysUnavailable(ui.age_class, familyOf(baseSp.key)) ? 'Young conifers never fork (single leader)' : undefined}
                    onClick={() => set('split_mode', m.key)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </Field>
            {splitAlwaysUnavailable(ui.age_class, familyOf(baseSp.key)) && (
              <p className="hint" style={{ fontSize: 11, margin: '0 0 6px' }}>
                Young conifers keep a single leader — Quick preview and export will not split.
              </p>
            )}
            {effectiveSplitModeForFamily(ui, familyOf(baseSp.key)) === 'auto' && (
            <Field
              label="Fork chance"
              value={`${r.fork_chance.toFixed(3)}${isLocked(ui, 'fork_chance') ? ' (preset)' : ''}`}
              extra={<LockToggle locked={isLocked(ui, 'fork_chance')} disabled={busy || !ui.lockAll} title={lockedTitle('fork_chance')} onToggle={() => unlock('fork_chance')} />}
            >
              <FineSlider min={0} max={1} step={0.005} value={r.fork_chance} defaultValue={sp.forkChance} disabled={busy || isLocked(ui, 'fork_chance')} onChange={(e) => set('fork_chance', Number(e.target.value))} />
            </Field>
            )}
            {!isRedcedar(ui.species) && (
            <Field label="Fork height (fraction)" value={`${ui.fork_height.toFixed(3)} · ${(Math.min(0.6, Math.max(0.03, ui.fork_height)) * ui.height_m).toFixed(1)} m`}>
              <FineSlider min={0} max={1} step={0.005} value={ui.fork_height} defaultValue={sp.forkHeight} disabled={busy} onChange={(e) => set('fork_height', Number(e.target.value))} />
            </Field>
            )}

            <Field
              label="Snag top chance"
              value={`${r.snag_top_chance.toFixed(3)}${isLocked(ui, 'snag') ? ' (preset)' : ''}`}
              extra={<LockToggle locked={isLocked(ui, 'snag')} disabled={busy || !ui.lockAll} title={lockedTitle('snag')} onToggle={() => unlock('snag')} />}
            >
              <FineSlider min={0} max={1} step={0.01} value={r.snag_top_chance} defaultValue={sp.snagChance} disabled={busy || isLocked(ui, 'snag')} onChange={(e) => set('snag_top_chance', Number(e.target.value))} />
            </Field>

            </CollapsibleSection>
            <CollapsibleSection id="trees.base" title="Base / origin">
            <Field
              label="Flare radius (m)"
              value={`${r.flare_radius_m.toFixed(3)}${isLocked(ui, 'flare') && ui.flareAuto ? ' (auto)' : ''}`}
              extra={
                <label className="hint" style={{ display: 'flex', gap: 4, alignItems: 'center', margin: 0 }} title={lockedTitle('flare')}>
                  <input type="checkbox" checked={ui.flareAuto && isLocked(ui, 'flare')} disabled={busy || !ui.lockAll} onChange={() => unlock('flare')} />
                  Auto
                </label>
              }
            >
              <FineSlider
                min={0.1}
                max={6}
                step={0.01}
                value={r.flare_radius_m}
                defaultValue={round(sp.flareRatio * ui.height_m, 3)}
                disabled={busy || (ui.flareAuto && isLocked(ui, 'flare'))}
                onChange={(e) => set('flare_radius_m', Number(e.target.value))}
              />
            </Field>
            <Field label="Design slope (°)" value={`${ui.design_slope_deg.toFixed(1)}°`}>
              <FineSlider min={0} max={60} step={0.5} value={ui.design_slope_deg} defaultValue={sp.alpine ? 35 : 25} disabled={busy} onChange={(e) => set('design_slope_deg', Number(e.target.value))} />
            </Field>
            <Field
              label="Sink (m)"
              value={`${r.sink_m.toFixed(3)}${ui.sinkAuto ? ' (auto)' : ''}`}
              extra={
                <label className="hint" style={{ display: 'flex', gap: 4, alignItems: 'center', margin: 0 }}>
                  <input
                    type="checkbox"
                    checked={ui.sinkAuto}
                    disabled={busy}
                    onChange={(e) => setUi((u) => ({ ...u, sinkAuto: e.target.checked, sink_m: e.target.checked ? u.sink_m : round(r.sink_auto_m, 3) }))}
                  />
                  Auto
                </label>
              }
            >
              <FineSlider min={0} max={5} step={0.005} value={r.sink_m} defaultValue={round(r.sink_auto_m, 3)} disabled={busy || ui.sinkAuto} onChange={(e) => set('sink_m', Number(e.target.value))} />
            </Field>
            <p className="hint" style={{ opacity: 0.65 }}>
              Auto = (max(1.25% × {ui.height_m.toFixed(1)} m, {r.flare_radius_m.toFixed(2)} m × tan {ui.design_slope_deg}°) + 0.05) × 1.2 = {r.sink_auto_m.toFixed(3)} m
            </p>

            </CollapsibleSection>
            <CollapsibleSection id="trees.mesh" title="Mesh">
            <Field label="Triangle budget (LOD0)" value={String(Math.round(ui.tri_budget))}>
              <FineSlider min={1500} max={30000} step={100} value={ui.tri_budget} defaultValue={8000} curve={1.6} disabled={busy} onChange={(e) => set('tri_budget', Number(e.target.value))} />
            </Field>


            </CollapsibleSection>
            <CollapsibleSection id="trees.export" title="Export · name prefix, downscale">
            <Field label="Name prefix">
              <input
                type="text"
                key={`${exportTargetKey}-${exportPrefix?.custom ?? ''}-${prefixDraft ?? ''}-${spPrefix}`}
                defaultValue={exportPrefix?.custom || prefixDraft || spPrefix}
                placeholder={spPrefix}
                disabled={busy}
                onBlur={async (e) => {
                  const v = e.target.value.replace(/[^A-Za-z0-9_-]/g, '');
                  if (!v) {
                    e.target.value = spPrefix;
                    setPrefixDraft(null);
                    if (api && collectionDir && (exportPrefix?.custom ?? '')) setExportPrefix(await api.setExportPrefix({ collectionDir, prefix: '' }));
                    return;
                  }
                  if (!collectionDir || !api) {
                    setPrefixDraft(v === spPrefix ? null : v);
                    e.target.value = v;
                    return;
                  }
                  // Empty custom keeps tracking Species_age from the chips; only store a real override.
                  const nextCustom = v === spPrefix ? '' : v;
                  if (nextCustom !== (exportPrefix?.custom ?? '')) setExportPrefix(await api.setExportPrefix({ collectionDir, prefix: nextCustom }));
                }}
                onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                style={{ width: '100%' }}
              />
            </Field>
            {(exportPrefix?.custom || prefixDraft) && (
              <button
                type="button"
                className="ghost"
                disabled={busy}
                style={{ fontSize: 11, padding: 0, marginTop: 2, alignSelf: 'flex-start' }}
                onClick={() => {
                  setPrefixDraft(null);
                  if (api && collectionDir && (exportPrefix?.custom ?? '')) void api.setExportPrefix({ collectionDir, prefix: '' }).then(setExportPrefix);
                }}
              >
                Reset to default
              </button>
            )}
            {openedExportName && (
              <label className="hint" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <input type="checkbox" checked={updateExisting} disabled={busy} onChange={(e) => setUpdateExisting(e.target.checked)} />
                Update existing export ({openedExportName})
              </label>
            )}
            {nextName && (
              <p className="hint" style={{ opacity: 0.8 }}>
                Next export: <strong>{nextName.name}</strong>
                {nextName.isNew ? ' (new asset)' : ' (overwrites this export)'}
              </p>
            )}
            {exportDraft === null && legacyBox}
            <DownscaleControl
              value={texDownscale}
              category="Trees"
              disabled={busy}
              onChange={(next) => {
                setTexDownscale(next);
                if (api?.setExportOptions && collectionDir && openedAsset)
                  void api.setExportOptions({ collectionDir, assetName: openedAsset, options: { downscale: next } });
              }}
            />
            </CollapsibleSection>
          </div>
          <div className="seed-footer action-footer">
            <div className="action-row">
            <input
              type="number"
              className="seed-field"
              aria-label="Seed"
              title="Seed"
              min={0}
              max={1_000_000}
              value={ui.seed}
              disabled={busy}
              onChange={(e) => { const v = Math.max(0, Number(e.target.value) || 0); setUi((u) => applySeedPreset(u, baseSp, v)); }}
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => { const v = randomSeed(); setUi((u) => applySeedPreset(u, baseSp, v)); }}
            >
              Randomize seed
            </button>
            {previewRunning ? (
              <button type="button" onClick={() => void api?.treeCancelPreview()}>
                Cancel export preview ({Math.round(previewRunning.elapsed)}s)
              </button>
            ) : confirmPreview ? (
              <span className="action-confirm" role="group" aria-label="Confirm export preview">
                <button type="button" disabled={!canRun} onClick={() => { setConfirmPreview(false); void handlePreview(); }} title={blockedReason ?? "Starts a Blender run"}>
                  Run export preview
                </button>
                <button type="button" onClick={() => setConfirmPreview(false)}>Cancel</button>
              </span>
            ) : (
              <button
                type="button"
                disabled={!canRun}
                onClick={() => setConfirmPreview(true)}
                title={previewTitle}
              >
                Export preview
              </button>
            )}
            </div>
            <p className="hint" style={{ fontSize: 12, margin: '2px 0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {previewRunning
                ? previewRunning.line
                : shown && meshCurrent && !proxyOn
                  ? 'Showing export preview — shape or seed changes return to Quick preview'
                  : proxyOn
                    ? (splitTag ? `Quick preview — ${splitTag}` : 'Quick preview')
                    : preview
                      ? (previewCurrent ? 'Export preview current — not saved to exports/' : 'Export preview stale — params changed')
                      : ''}
            </p>
            {missingBox}
            {exportDraft !== null && legacyBox}
            {exportDraft !== null ? (
              <ExportConfirm
                initialName={exportDraft}
                existingNames={existingExportNames}
                nextName={nextName?.name ?? null}
                onCancel={() => setExportDraft(null)}
                onConfirm={(o) => {
                  setExportDraft(null);
                  void handleExport(o);
                }}
                note="Builds the tree pack with Blender (export_tree.py) and saves the tree to the library."
              />
            ) : (
              <button
                type="button"
                disabled={!canExport || !!previewRunning}
                onClick={() => setExportDraft(nextFreeName ?? nextName?.name ?? '')}
                title={exportTitle}
                className={`action-big${canExport && !previewRunning ? ' primary' : ''}`}
              >
                Export{nextName ? ` → ${nextName.name}` : ''}{willCreateFolder ? ' (new folder)' : ''}
              </button>
            )}
          </div>
        </div>
      </div>
      <TreeViewport
        packDir={shown?.packDir ?? null}
        manifest={shown?.manifest ?? null}
        checks={shown?.checks ?? null}
        badge={
          proxyOn
            ? (shown && !meshCurrent ? 'Quick preview' : null)
            : shown && meshCurrent
              ? (shown.preview ? 'Export preview (not saved)' : shown.manifest?.name ?? 'Export preview')
              : null
        }
        onStatus={onStatus}
        overlay={texPanel}
        proxy={proxyInput}
        shade={shadeRes}
        mossShade={{ brightness: moss.brightness, saturation: moss.saturation, hue: moss.hue_shift, value: moss.darken }}
        onMossLiveReady={setMossLiveReady}
        splitBranch={Boolean(branchSet)}
        onToggleProxy={toggleProxy}
        debugMap={debugMap}
        onExitDebug={() => setDebugMap(null)}
        groundTexture={groundTexture}
        groundControl={groundControl}
      />
      <Library emptyHint="No assets yet. Export to add this tree to the library." assets={assets} selected={selected} onToggleSelect={onToggleSelect} onDeselect={handleDeselect} onBatchExport={() => onStatus('Batch export is rocks-only for now', 'idle')} disabled busy={busy} />
    </>
  );
}
