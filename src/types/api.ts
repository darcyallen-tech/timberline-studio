/** texgen modelStatus / modelUnload (also returned as modelStatus on every generate). */
export type TexgenModelStatus = { ok: boolean; error?: string; loaded?: boolean; modelId?: string | null; modelName?: string | null; rssBytes?: number | null; bootRssBytes?: number; baselineRssBytes?: number | null; stopped?: boolean; starting?: boolean; restarting?: boolean; restarted?: boolean; freedBytes?: number };
import type { GroundExportResult, GroundSlotInfo, TexgenAlpha, TexgenDerive, TexgenGenerate, TexgenStatus, TexgenTileable } from '../lib/texgenTypes';
import type { GrassBuildResult, GrassCell, GrassExportResult, GrassKind, GrassParams, GrassSlotInfo } from '../lib/grassTypes';
﻿export type RockShape =
  | 'boulder'
  | 'slab'
  | 'columnar_basalt'
  | 'talus'
  | 'tor'
  | 'split_boulder'
  | 'cliff_chunk'
  | 'spire'
  | 'stepped_block'
  | 'stacked_ledge'
  | 'pebble_pile'
  | 'boulder_cluster'
  | 'rubble_scatter';

export type RockParams = {
  seed: number;
  preset:
    | 'river_round_granite'
    | 'volcanic'
    | 'shale_slab'
    | 'cliff_overhang'
    | 'lumpy_boulder'
    | 'faceted_chunk';
  /** Base shape family (Rock_GN_Proof rock_shapes.py). Default boulder. */
  shape?: RockShape;
  /** Pieces for multi-piece shapes, 0 = auto. 0–16, clamped per shape by export. */
  piece_count?: number;
  /** split_boulder only: gap as fraction of width (0–0.3, default 0.16). */
  /** unset = auto (0 if split_angle > 0, else 0.16) */
  split_gap?: number;
  /** split_boulder wedge, degrees 0–30 (default 12) */
  split_angle?: number;
  /** boulder_cluster only: 0 fused lump, 0.5 touching, 1 small gaps */
  cluster_spread?: number;
  /** Optional sizing metadata. Absent on legacy rocks: preserve their exact dimensions/depth. */
  size_category?: 'small' | 'medium' | 'large' | 'massive';
  size_base?: [number, number, number];
  size_variation?: number;
  size_defaults?: boolean;
  auto_sink?: boolean;
  size_x: number;
  size_y: number;
  size_z: number;
  smooth_jagged: number;
  /**
   * Mesh style (Timberline 0.1.65). 'jagged' = convex hull cut by 6–15 seeded planes, crisp 30° edges,
   * edge wear + crack AO in the bake. 'classic' = the original GN noise rock. Absent on legacy rocks = classic.
   */
  rock_style?: 'classic' | 'jagged';
  /** jagged only: layered tilted slabs. auto = spires only. */
  jagged_slabs?: 'auto' | 'on' | 'off';
  /** jagged only: edges sharper than this (degrees, 10–60, default 30) get split normals. */
  sharp_angle?: number;
  overhang: number;
  cracks: number;
  face_budget: number;
  /**
   * Origin / bury depth in metres (−20…2, default 0).
   * 0 = flush on ground; negative = sink (hillside); small positive floats.
   * Mesh translated (0,0,bury_depth) after grounding; origin stays (0,0,0).
   */
  bury_depth: number;
  /** Viewport-only hillside slope preview (0–60Â°). Not used by export. */
  slope_deg?: number;
  name?: string;
  texture_res?: 512 | 1024 | 2048;
  bake_samples?: number;
};

export type ProjectJson = {
  name: string;
  created: string;
  blenderPath?: string;
  exportScriptPath?: string;
  /** Category folder names (Rocks, Trees, …). */
  categories?: string[];
  lastOpened?: string;
  version?: number;
};

export type LibraryJson = {
  libraryRoot: string;
  recentProjectIds: string[];
  version: number;
};

export type CollectionJson = {
  name: string;
  category: string;
  created: string;
};

export type ProjectCard = {
  id: string;
  name: string;
  projectDir: string;
  created?: string;
  lastOpened?: string;
  categoryCounts: Record<string, number>;
  /** Assets (library entries) per category. */
  assetCounts?: Record<string, number>;
  /** Newest real rock thumbnail in the project, if any. */
  thumbPath?: string | null;
};

export type CategoryInfo = {
  id: string;
  name: string;
  /** True when Generate/Export are enabled (Rocks only for now). */
  generative: boolean;
  collectionCount: number;
};

export type CollectionInfo = {
  id: string;
  name: string;
  category: string;
  collectionDir: string;
  assetCount: number;
  created?: string;
};

/** Viewport texture projection, persisted per asset in textures.json. */
export type TextureMapping = {
  mode: 'triplanar' | 'uv';
  /** Tiles per metre (0.1–4). */
  scale: number;
  /** Degrees 0–360. */
  rotation: number;
  /** Blend sharpness exponent (1 soft … 16 hard). */
  blend: number;
};

/** Slots a New Texture Set can carry (stored as {slug}_{slot}.ext). */
export type SetMapSlot =
  | 'albedo'
  | 'normal'
  | 'roughness'
  | 'ao'
  | 'metal'
  | 'height';

/** Per-slot texture override relative to assetDir (textures/custom_*.ext). */
export type TextureOverrides = {
  alb?: string | null;
  nrm?: string | null;
  mga?: string | null;
  /** Applied library set slug, or null when cleared / single-map edits. */
  setId?: string | null;
  setName?: string | null;
  mapping?: TextureMapping | null;
};

export type TextureSlot = 'alb' | 'nrm' | 'mga';

export type TextureSlotSource = 'custom' | 'bake' | 'none';

export type TextureSetKind = 'library' | 'bake';

export type TextureSetInfo = {
  /** Folder slug under Textures/, or `__bake__:{assetName}` for virtual bake. */
  id: string;
  name: string;
  kind: TextureSetKind;
  /** Absolute set folder (library) or pack dir (bake). */
  dir: string;
  albPath?: string | null;
  nrmPath?: string | null;
  mgaPath?: string | null;
  /** Preview image — thumb.png preferred, else preview.png / albedo. */
  previewPath?: string | null;
  /** Individual source maps from set.json (New Texture Set sets). */
  files?: Partial<Record<SetMapSlot, string>>;
  /** Folder path relative to Textures/ ('' = root). Library sets only. */
  folder?: string;
  /** Slots generated from the albedo (set.json derived). */
  derived?: SetMapSlot[];
  deriveOptions?: unknown;
  /** Texture generator settings (seed, prompt, preset, sliders) when the set came from the generator. */
  generator?: import('../lib/texgenSettings').TexgenSettings | null;
};

export type TextureFolderNode = {
  /** Relative to Textures/ with '/' separators; '' = root. */
  path: string;
  name: string;
  setCount: number;
  children: TextureFolderNode[];
};

export type InspectedPath = {
  kind: 'file' | 'dir';
  path: string;
  images: string[];
  dirs: string[];
};


export type AssetInfo = {
  name: string;
  params: RockParams | null;
  thumbPath: string | null;
  hasExport: boolean;
  /** Absolute path to {exports}/{id}/{id}_lod0.fbx when present. */
  lod0Path?: string | null;
  /**
   * Resolved absolute map paths for the viewport (custom override preferred,
   * else baked pack TGA). Null when neither exists.
   */
  albPath?: string | null;
  nrmPath?: string | null;
  mgaPath?: string | null;
  /** Which source won for each slot after resolution. */
  albSource?: TextureSlotSource;
  nrmSource?: TextureSlotSource;
  mgaSource?: TextureSlotSource;
  /** Raw override relative paths from textures.json (if any). */
  textureOverrides?: TextureOverrides;
  assetDir: string;
  /** Absolute export pack dir when present: {collection}/exports/{id}. */
  exportDir?: string | null;
  /** Display label for Controls: set name, Bake, Custom, or None. */
  activeSetLabel?: string;
  /** Assigned {Prefix}_{NN} export name (null = none / legacy). */
  exportName?: string | null;
};

export type ExportResult = {
  ok: boolean;
  name?: string;
  error?: string;
  exitCode?: number;
  tris?: Record<string, number>;
  pack_dir?: string;
  elapsed_s?: number;
  [key: string]: unknown;
};

export type AppPathSetting = {
  key: string;
  label: string;
  value: string;
  source: 'config' | 'env' | 'detected' | 'suggested' | 'empty' | string;
  exists: boolean;
  emptyMessage: string;
};

export type ModelDownloadProgress = {
  id: string;
  state: string;
  bytes: number;
  total: number;
  pct: number;
  error?: string | null;
};

export type ModelManifestEntry = ModelDownloadProgress & {
  name: string;
  kind: 'file' | 'snapshot' | string;
  licence?: string;
  bytes: number;
  sha256?: string;
  notes?: string;
  verified?: boolean;
  path?: string;
};

export type RockStudioApi = {
  /** 0.1.68: true only when the app was started with TL_TEST_HOOK=1 (exposes window.__tlTest for headless UI tests). */
  testHook?: boolean;
  getDefaults: () => Promise<{
    blenderPath: string;
    exportScriptPath: string;
    libraryRoot: string;
    productName: string;
    exportPrefix?: string;
    projectName?: string;
    collectionName?: string;
    styleSuffix?: string;
    contentPackDir?: string;
    contentPackName?: string;
    contentPackError?: string;
  }>;
  getContentPack?: () => Promise<{ dir: string | null; name: string | null; exportPrefix: string; error: string | null; treeTextures?: string; modRoot?: string; prompts?: { presets?: Record<string, unknown>; understory?: { id: string; label: string; type: string; phrase: string; biomes: string[]; card?: string }[] } | null; foliageTree?: { insert?: { category: string; level: string; node: Record<string, unknown> }[]; nextLinks?: { id: string; add: string[] }[] } | null }>;
  getAppPaths?: () => Promise<{ ok: boolean; paths: AppPathSetting[] }>;
  setAppPaths?: (partial: Record<string, string>) => Promise<{ ok: boolean; paths: AppPathSetting[] }>;
  pythonSetup?: () => Promise<{ ok: boolean; error?: string; message?: string; pythonPath?: string; python?: string; wroteConfig?: boolean }>;
  onPythonProgress?: (cb: (progress: { phase?: string; message?: string; pct?: number }) => void) => () => void;
  createMod?: (args: { parentDir: string; name: string; author: string; prefix?: string }) => Promise<{ ok: boolean; error?: string; dir?: string; modId?: string; exportPrefix?: string }>;
  modelManifest?: () => Promise<{ ok: boolean; modelsDir: string; models: ModelManifestEntry[] }>;
  modelDownload?: (id: string) => Promise<{ ok: boolean; error?: string; state?: string; running?: boolean; progress?: ModelDownloadProgress }>;
  modelDownloadStatus?: (id?: string) => Promise<{ ok: boolean; progress?: ModelDownloadProgress; done?: boolean; models?: ModelManifestEntry[] }>;
  modelDownloadCancel?: (id: string) => Promise<{ ok: boolean }>;
  setContentPack?: (dir: string) => Promise<{ dir: string | null; name: string | null; exportPrefix: string; error: string | null }>;
  getLibrary: () => Promise<LibraryJson>;
  setLibraryRoot: (root: string) => Promise<LibraryJson>;
  listProjects: () => Promise<ProjectCard[]>;
  selectFolder: (opts?: {
    title?: string;
    defaultPath?: string;
  }) => Promise<string | null>;
  selectFile: (opts?: {
    title?: string;
    defaultPath?: string;
    filters?: { name: string; extensions: string[] }[];
  }) => Promise<string | null>;
  createProject: (args: {
    name: string;
  }) => Promise<{ projectDir: string; project: ProjectJson }>;
  openProject: (
    projectDir: string,
  ) => Promise<{
    projectDir: string;
    project: ProjectJson;
    migrated?: boolean;
  }>;
  saveProject: (args: {
    projectDir: string;
    project: ProjectJson;
  }) => Promise<{ ok: boolean }>;
  listCategories: (projectDir: string) => Promise<CategoryInfo[]>;
  ensureCategory: (args: {
    projectDir: string;
    category: string;
  }) => Promise<CategoryInfo>;
  listCollections: (args: {
    projectDir: string;
    category: string;
  }) => Promise<CollectionInfo[]>;
  createCollection: (args: {
    projectDir: string;
    category: string;
    name: string;
  }) => Promise<{ collectionDir: string; collection: CollectionJson }>;
  /** List assets under a collection's library/ folder. */
  listAssets: (collectionDir: string) => Promise<AssetInfo[]>;
  hasCustomAlbedo?: (args: { collectionDir: string; assetName: string }) => Promise<boolean>;
  writeAsset: (args: {
    collectionDir: string;
    name: string;
    params: RockParams;
    /** Create a new asset folder (suffix _2, _3…) instead of overwriting. */
    unique?: boolean;
    /** Copy textures/, textures.json (custom maps + mapping) and overlays.json from this asset. */
    inheritFrom?: string | null;
    /** Mapping to store in the inherited textures.json (latest UI value). */
    mapping?: unknown;
  }) => Promise<{
    assetDir: string;
    name: string;
    paramsPath: string;
    thumbPath: string;
    exportDir: string;
  }>;
  setTextureOverride: (args: {
    collectionDir: string;
    assetName: string;
    slot: TextureSlot;
    sourcePath: string;
  }) => Promise<{
    ok: boolean;
    slot: TextureSlot;
    relPath: string;
    absPath: string;
    error?: string;
  }>;
  clearTextureOverride: (args: {
    collectionDir: string;
    assetName: string;
    slot: TextureSlot;
  }) => Promise<{ ok: boolean; slot: TextureSlot; error?: string }>;
  readText: (filePath: string) => Promise<string>;
  readJson: (filePath: string) => Promise<unknown>;
  /** Read a file as ArrayBuffer (FBX / textures for viewport). */
  readBinary: (filePath: string) => Promise<ArrayBuffer>;
  pathExists: (filePath: string) => Promise<boolean>;
  thumbAsDataUrl: (filePath: string) => Promise<string | null>;
  runExport: (opts: {
    blenderPath: string;
    exportScriptPath: string;
    paramsPath: string;
    /** Parent of pack dirs — typically {collectionDir}/exports */
    outDir: string;
    collectionDir?: string;
    assetName?: string;
    /** Force a new {Prefix}_{NN} instead of reusing the asset's export name. */
    saveAsNew?: boolean;
    /** Copy the current full-quality preview if it matches name + params. */
    reusePreview?: boolean;
    /** UI params at click time; main aborts if the params file differs. */
    expectParams?: RockParams;
    /** Explicit pack name from the Export dialog. */
    exportName?: string;
    /** Confirmed overwrite: existing exports/<name> is moved to exports/.overwritten first. */
    overwrite?: boolean;
  }) => Promise<ExportResult & { reused_preview?: boolean }>;
  batchExport: (opts: {
    blenderPath: string;
    exportScriptPath: string;
    collectionDir: string;
    assetNames: string[];
    saveAsNew?: boolean;
  }) => Promise<(ExportResult & { name: string; exportName?: string })[]>;
  runPreview: (opts: {
    blenderPath: string;
    exportScriptPath: string;
    params: RockParams;
    /** Predicted export name, so a full-quality preview can be reused verbatim. */
    name: string;
    quality: 'fast' | 'full';
  }) => Promise<PreviewResult>;
  cancelPreview: () => Promise<{ ok: boolean }>;
  clearPreview: () => Promise<{ ok: boolean }>;
  onPreviewProgress: (cb: (d: { line: string; elapsed: number }) => void) => () => void;
  saveThumb: (args: { collectionDir: string; assetName: string; bytes: Uint8Array }) => Promise<{ ok: boolean }>;
  getExportPrefix: (collectionDir: string) => Promise<ExportPrefixInfo | null>;
  setExportPrefix: (args: { collectionDir: string; prefix: string }) => Promise<ExportPrefixInfo>;
  previewExportName: (args: {
    collectionDir: string;
    assetName?: string | null;
    saveAsNew?: boolean;
    /** Trees: species-based prefix used when the collection has no custom prefix. */
    speciesPrefix?: string;
    /** Trees (0.1.65): new names come back lowercase, matching what tree:export writes. */
    lowercase?: boolean;
  }) => Promise<{ name: string; isNew: boolean } | null>;
  showItemInFolder: (targetPath: string) => Promise<boolean>;
  loadSchema: (exportScriptPath?: string) => Promise<unknown>;

  listTextureSets: (opts?: {
    collectionDir?: string | null;
    assetName?: string | null;
  }) => Promise<TextureSetInfo[]>;
  importTextureSet: (opts: {
    name?: string;
    /** Folder containing alb/nrm/mga files. */
    sourceDir?: string;
    /** Explicit file paths to classify by name. */
    sourceFiles?: string[];
  }) => Promise<TextureSetInfo>;
  applyTextureSet: (args: {
    collectionDir: string;
    assetName: string;
    setId: string;
  }) => Promise<{
    ok: boolean;
    setId?: string;
    setName?: string;
    error?: string;
  }>;
  clearTextureSet: (args: {
    collectionDir: string;
    assetName: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  /** Save a New Texture Set: copy sources with clean names + write generated PNGs. */
  saveTextureSet: (args: {
    name: string;
    files: Partial<Record<SetMapSlot, string>>;
    /** Renderer-generated PNG bytes. */
    mgaPng?: ArrayBuffer | null;
    thumbPng?: ArrayBuffer | null;
    /** Maps derived from the albedo (slot → PNG) when no file was picked. */
    generated?: Partial<Record<SetMapSlot, ArrayBuffer>>;
    deriveOptions?: unknown;
    /** Destination folder relative to Textures/ (default root). */
    folder?: string;
    /** Generator settings stored in set.json so Regen can reopen the generator. */
    generator?: import('../lib/texgenSettings').TexgenSettings | null;
  }) => Promise<TextureSetInfo>;
  deadwoodList: (opts:{collectionDir:string}) => Promise<{name:string;params:import('../../shared/deadwood.mjs').DeadwoodParams}[]>;
  deadwoodSave: (opts:{collectionDir:string;name:string;params:import('../../shared/deadwood.mjs').DeadwoodParams}) => Promise<{ok:boolean;error?:string;path?:string}>;
  deadwoodPreview: (opts:DeadwoodJobOptions) => Promise<DeadwoodPreviewResult>;
  deadwoodExport: (opts:DeadwoodJobOptions & {previewToken?:string}) => Promise<{ok:boolean;error?:string;packDir?:string;manifest?:unknown}>;
  biomeRun: (command: string, args?: Record<string, unknown>) => Promise<import('../lib/biomes').BiomeResponse>;
  textureTree: () => Promise<{ root: string; tree: TextureFolderNode; sets: TextureSetInfo[] }>;
  createTextureFolder: (args: { parent: string; name: string }) => Promise<{ path: string }>;
  renameTextureFolder: (args: { folder: string; name: string }) => Promise<{ path: string }>;
  deleteTextureFolder: (args: {
    folder: string;
    force?: boolean;
  }) => Promise<{ ok: boolean; notEmpty?: boolean; count?: number; error?: string }>;
  /** Move a set id or folder path into toFolder. */
  moveTextureItem: (args: { from: string; toFolder: string }) => Promise<{ id: string }>;
  updateTextureSetMaps: (args: {
    setId: string;
    generated?: Partial<Record<SetMapSlot, ArrayBuffer>>;
    mgaPng?: ArrayBuffer | null;
    thumbPng?: ArrayBuffer | null;
    deriveOptions?: unknown;
  }) => Promise<TextureSetInfo>;
  inspectPath: (p: string) => Promise<InspectedPath>;
  getOverlays: (args: { collectionDir: string; assetName: string }) => Promise<unknown>;
  setOverlays: (args: {
    collectionDir: string;
    assetName: string;
    stack: unknown;
  }) => Promise<{ ok: boolean; error?: string }>;
  prepareOverlayBake: (args: { collectionDir: string; assetName: string }) => Promise<{
    packDir: string;
    lod0: string;
    originals: Partial<Record<TextureSlot, string | null>>;
    overrides: Partial<Record<TextureSlot, string | null>>;
    mapping: TextureMapping;
  }>;
  writeOverlayPack: (args: {
    collectionDir: string;
    assetName: string;
    slot: TextureSlot;
    bytes: ArrayBuffer;
  }) => Promise<{ ok: boolean; path: string }>;
  writeMgaStats?: (args: {
    collectionDir: string;
    assetName: string;
    stats: Record<string, unknown>;
  }) => Promise<{ ok: boolean; path?: string }>;
  restoreOverlayPack: (args: {
    collectionDir: string;
    assetName: string;
  }) => Promise<{ ok: boolean; restored: number }>;
  /** Per-asset export options (library/{asset}/export_options.json). */
  getExportOptions?: (args: { collectionDir: string; assetName: string }) => Promise<{ downscale?: { enabled?: boolean; size?: number } } | null>;
  setExportOptions?: (args: {
    collectionDir: string;
    assetName: string;
    options: { downscale: { enabled: boolean; size: number } };
  }) => Promise<{ ok: boolean; error?: string }>;
  /** Resize the maps of an export pack (exported copies only). */
  downscalePack?: (args: { collectionDir?: string; assetName?: string; packDir?: string; size: number }) => Promise<{
    ok: boolean;
    error?: string;
    files?: { file: string; kind?: string; from: string; to?: string; skipped?: boolean }[];
  }>;
  pathForFile: (file: File) => string | null;
  deleteTextureSet: (setId: string) => Promise<{ ok: boolean; error?: string }>;
  renameTextureSet: (args: {
    setId: string;
    name: string;
  }) => Promise<TextureSetInfo>;
  /** List image files in a folder (for Import folder… auto-detect). */
  listImageFiles: (dir: string) => Promise<{ path: string; size: number }[]>;
  setTextureMapping: (args: {
    collectionDir: string;
    assetName: string;
    mapping: TextureMapping;
  }) => Promise<{ ok: boolean; error?: string }>;
  addBakeToTextureLibrary: (args: {
    collectionDir: string;
    assetName: string;
    name?: string;
  }) => Promise<TextureSetInfo>;
};


export type ExportPrefixInfo = {
  /** Effective prefix (custom or default). */
  prefix: string;
  /** Collection name in PascalCase. */
  defaultPrefix: string;
  /** Saved per-collection override ('' = none). */
  custom: string;
};

export type PreviewResult = {
  ok: boolean;
  error?: string;
  cancelled?: boolean;
  name?: string;
  quality?: 'fast' | 'full';
  key?: string;
  lod0Path?: string;
  albPath?: string | null;
  nrmPath?: string | null;
  mgaPath?: string | null;
  elapsed_s?: number;
};

// ——— Trees (export_tree.py v1) ———
/** 0.1.20: any enabled preset id from presets/foliage (R1 salmonberry, R2 fireweed, R3 upright woody shrubs; 0.1.21: R6 mats, R7 tussocks). */
export type BushPreset = 'salmonberry' | 'fireweed' | (string & {});
/** 0.1.18 (P0): one tree_exporter/presets/foliage/<id>.json per species/generic (schema timberline.foliage_preset/1). */
export type FoliageCategory = 'shrubs' | 'dry_interior' | 'groundcover' | 'flowers' | 'ferns_wetland' | 'grass' | 'generic';
export type FoliageRig = 'cane_mound' | 'spire_clump' | 'upright_woody_shrub' | 'broadleaf_rosette' | 'fern_fountain' | 'mat' | 'tussock';
export interface FoliagePresetRecord {
  schema: string; id: string; display_name: string; category: FoliageCategory; rig: FoliageRig; rig_code: string;
  enabled: boolean; status: 'ready' | 'coming_soon'; generic: boolean;
  size: { height_m: number; spread_m: number }; density: number; rig_params: Record<string, unknown>;
  silhouette: { branch_angle_deg: number; leaf_size: string; openness: number; overall_shape: string };
  atlas: Record<string, unknown>; variants: { n: number; seed: number }[]; budgets: Record<string, unknown>;
  tf3: Record<string, unknown>; notes: string; exporter?: Record<string, unknown>;
}
/** Foliage > Bush / plant params (tree_exporter/export_bush.py). */
export type BushParams = {
  preset: BushPreset; label?: string; height_m: number; spread_m: number; density: number; leaf_droop: number; seed: number;
  /** salmonberry: one berry colour per plant; season berries OR flowers. fireweed: bloom | mid (seed pods). */
  berry?: 'gold' | 'ruby'; season: 'berries' | 'flowers' | 'bloom' | 'mid';
  /** fireweed: preview-only shift toward violet-pink (0..0.2); exports always 0. */
  flower_shift?: number;
  /** Optional generated card PNG used instead of the reference crops. */
  card_source?: string | null;
  /** 0.1.23 (P5): leaf/bark texture overrides (omitted when nothing is overridden -> byte-identical default export). */
  textures?: import('../lib/foliageTextures').FoliageTextures | null;
  name?: string;
};
export type BushLibraryEntry = { name: string; packDir: string; params: BushParams | null; manifest: TreeManifest | null; checks: TreeCheck[] | null; hasExport: boolean; thumbPath: string | null; error?: string | null };
export type BushResult = { ok: boolean; exportOk?: boolean; error?: string; packDir?: string; name?: string; manifest?: TreeManifest | null; checks?: TreeCheck[]; preview?: boolean; scriptMissing?: boolean };

export type TreeCheck = { id: string; label: string; pass: boolean; na?: boolean; /** Passed with a warning (amber, reason in detail). */ warn?: boolean; detail: string };

export type TreeManifest = {
  ok: boolean;
  name: string;
  species?: string;
  seed?: number;
  height_m?: number;
  crown_width_m?: number;
  flare_radius_m?: number;
  sink_m?: number;
  sink_auto?: boolean;
  lowest_root_lobe_z?: number;
  tris?: Record<string, number>;
  lods?: Record<string, { tris: number; z_min: number; z_max: number; fbx_bytes: number; mesh_bytes_est: number }>;
  materials?: Record<string, unknown>;
  textures?: Record<string, unknown>;
  checks?: Record<string, unknown>;
  fbx?: Record<string, string>;
  warnings?: string[];
  [key: string]: unknown;
};

/** 0.1.67: one unresolved texture (any role, including the bark moss overlay). */
export type MissingTexture = { key: string; role?: string; path: string; reason?: string; /** 0.1.68: what Export anyway used instead */ substitute?: string };

export type TreeExportResult = {
  ok: boolean;
  exportOk?: boolean;
  scriptMissing?: boolean;
  cancelled?: boolean;
  name?: string;
  packDir?: string;
  manifest?: TreeManifest | null;
  checks?: TreeCheck[];
  allPass?: boolean;
  error?: string;
  trace?: string;
  isNew?: boolean;
  elapsed_s?: number;
  /** 0.1.66: texture paths that were set but missing (the exporter used its procedural default). */
  textureWarnings?: MissingTexture[];
  /** 0.1.67: export refused because textures are missing (pass allowMissingTextures to export anyway). */
  blocked?: 'textures';
  missingTextures?: MissingTexture[];
  /** 0.1.66: re-export of a legacy mixed-case pack; renamed only when lowercaseLegacy was ticked. */
  legacyName?: { from: string; to: string; renamed: boolean } | null;
  /** 0.1.68: existing pack(s) left in place because the run was blocked / failed / cancelled. */
  oldPackKept?: string[];
  /** 0.1.68: where the replaced pack(s) were moved after a successful overwrite. */
  overwritten?: string[];
  /** 0.1.68: an overwrite run that exported but failed a check stays here; the old pack is untouched. */
  stagedPackDir?: string;
  /** 0.1.69: FBX texture paths moved from .staging to the final folder after an overwrite. */
  fbxRepointed?: { files: number; strings: number; errors: string[] };
  prunedRuns?: string[];
  warnings?: string[];
};

export type TreeInfo = {
  root: string;
  scriptPath: string;
  scriptExists: boolean;
  tgaIoExists: boolean;
  supportedSpecies: string[];
  presetsPath: string;
  /** VERSION string parsed from export_tree.py, e.g. "tree_exporter v2.2". */
  exporterVersion?: string | null;
  /** export_tree.py >= v2.3 (trunk_kink). */
  supportsTrunkKink?: boolean;
  /** export_tree.py >= v2.4 (branch_density, leaf_fullness, growth_form, lean/wind, new species). */
  supportsV24?: boolean;
  /** export_tree.py >= MOSS_MIN_EXPORTER (electron/treeExport.cjs): bark_moss block supported. */
  supportsBarkMoss?: boolean;
  /** MOSS_MIN_EXPORTER as reported by the main process (e.g. "2.7.0"). */
  mossMinExporter?: string;
  /** v2.6 schema: family enum (non-empty = family-only export supported) and geometry param ranges. */
  families?: string[];
  supportsFamily?: boolean;
  /** v2.6.4 schema x-species-bark-tile-default.species: species -> age class -> { height_m, bark_tile_m }. */
  barkTileDefaults?: Record<string, Partial<Record<string, { height_m?: number; bark_tile_m?: number }>>> | null;
  v26Params?: Partial<Record<'stem_count' | 'stem_splay' | 'limb_crook' | 'leader_droop' | 'trunk_fork_height' | 'bark_tile', { min: number; max: number; integer: boolean; description: string }>>;
  /** v2.4: SPECIES[k].foliage_archetype when the script exposes it. */
  foliageArchetypes?: Record<string, string>;
  presets: { species?: Record<string, Record<string, unknown>>; windswept_variants?: Record<string, Record<string, unknown>> } | null;
  error: string | null;
};

export type TreeApi = {
  treeInfo: (opts?: { scriptRoot?: string }) => Promise<TreeInfo>;
  treeExport: (opts: {
    blenderPath: string;
    scriptRoot?: string;
    collectionDir: string;
    assetName: string;
    saveAsNew?: boolean;
    speciesPrefix?: string;
    /** Explicit name from the Export dialog; an existing pack needs overwrite (moved to exports/.overwritten). */
    exportName?: string;
    overwrite?: boolean;
    /** 0.1.66: opt-in rename of a legacy mixed-case pack to lowercase (old folder moved to exports/.overwritten). */
    lowercaseLegacy?: boolean;
    /** 0.1.67: "Export anyway (use placeholder)" after the missing-texture dialog; logged in the run log. */
    allowMissingTextures?: boolean;
  }) => Promise<TreeExportResult>;
  /** 0.1.67: read-only pre-export texture resolve check (every role + bark moss). */
  treeCheckTextures?: (opts: { params: unknown }) => Promise<{ ok: boolean; missing: MissingTexture[]; error?: string }>;
  treePreview: (opts: { blenderPath: string; scriptRoot?: string; params: unknown; name: string; collectionDir?: string | null; allowMissingTextures?: boolean }) => Promise<TreeExportResult>;
  treeShadeCacheInfo: () => Promise<{ bytes: number; files: number }>;
  clearTreeShadeCache: () => Promise<{ bytes: number; files: number }>;
  treeCancelPreview: () => Promise<{ ok: boolean }>;
  treeCancelExport?: () => Promise<{ ok: boolean }>;
  /** 0.1.69 failed / rolled-back runs kept for inspection (last_failed + exports/.staging), marked folders only. */
  failedRunsGet?: () => Promise<{ ok: boolean; keep: number; total: number; folders: { root: string; count: number }[] }>;
  failedRunsSetKeep?: (n: number) => Promise<{ ok: boolean; keep: number }>;
  failedRunsClear?: () => Promise<{ ok: boolean; removed: number }>;
  treeReadManifest: (packDir: string) => Promise<{ ok: boolean; manifest?: TreeManifest; checks?: TreeCheck[]; allPass?: boolean; error?: string }>;
  onTreeProgress: (cb: (d: { line: string; elapsed: number }) => void) => () => void;
  bushPresets: (opts?: { scriptRoot?: string }) => Promise<{ presets: Record<BushPreset, BushParams>; refs?: Record<string, string>; catalog?: FoliagePresetRecord[]; presetsDir?: string; refsDir?: string; missingRefs?: Record<string, string[]> }>;
  bushPreview: (opts: { blenderPath: string; scriptRoot?: string; params: BushParams }) => Promise<BushResult>;
  bushExport: (opts: { blenderPath: string; scriptRoot?: string; collectionDir: string; name: string; overwrite: boolean; params: BushParams }) => Promise<BushResult>;
  bushListAssets: (opts: { collectionDir: string }) => Promise<BushLibraryEntry[]>;
  bushReadExport: (opts: { collectionDir: string; name: string }) => Promise<BushLibraryEntry & { ok: boolean }>;
  bushListExports: (opts: { collectionDir: string }) => Promise<string[]>;
  /** 0.1.23 (P5): per-project foliage texture overrides (<collectionDir>/foliage_textures.json, preset id -> textures). */
  bushTexLoad: (opts: { collectionDir: string }) => Promise<Record<string, import('../lib/foliageTextures').FoliageTextures>>;
  bushTexSave: (opts: { collectionDir: string; preset: string; textures: import('../lib/foliageTextures').FoliageTextures | null }) => Promise<{ ok: boolean; path?: string; error?: string }>;
  onBushProgress: (cb: (d: { line: string; elapsed: number }) => void) => () => void;
  getLeafPivots: () => Promise<Record<string, [number, number]>>;
  /** External tree texture folder from the loaded content pack, grouped into sets. Empty when no pack is loaded. */
  scanTreeTextures: () => Promise<{ root: string; sets: PnwTreeTexSet[] }>;
  /** Build/reuse an MGA (contract: R=0, G=0.04+0.14*(1-rough), B=1) from a PNW roughness map. */
  ensureTreeMga: (opts: { roughPath: string; mgaPath: string }) => Promise<string>;
  /** 0.1.71: procedural twig-spray leaf atlas -> new Textures-library set (set.json carries the atlas grid). */
  makeTwigSpray?: (opts: { species: string; seed?: number; blenderPath?: string }) => Promise<{ ok: boolean; setId?: string; dir?: string; tiles?: number; coverage?: number; error?: string }>;
  setLeafPivot: (args: { key: string; pivot: [number, number] | null }) => Promise<Record<string, [number, number]>>;
  /** Foliage > Grass layer (electron/grassBuild.cjs). */
  grassPresets: () => Promise<{ presets: Record<string, GrassParams>; kinds: Record<GrassKind, GrassCell> }>;
  /** Plant picker: user copy of the foliage tree (custom entries) in userData. */
  foliageTreeUserLoad?: () => Promise<{ version: 1; entries: { category: string; level: string; label: string; prompt: string }[] } | null>;
  foliageTreeUserSave?: (t: { version: 1; entries: { category: string; level: string; label: string; prompt: string }[] }) => Promise<{ ok: boolean }>;
  grassBuild: (params: GrassParams) => Promise<GrassBuildResult>;
  grassListExports: (opts: { collectionDir: string }) => Promise<string[]>;
  grassExport: (opts: { collectionDir: string; name: string; overwrite: boolean; params: GrassParams }) => Promise<GrassExportResult>;
  /** Existing pnw_*.grass.lua slots read (read-only) from the newest content/terrain/materials in the PNW mod. */
  grassListSlots: (opts?: { modRoot?: string }) => Promise<GrassSlotInfo>;
  /** Overwrite-one-slot install pack: exports/<slot>_pack/content/terrain/materials/<slot>/. */
  grassExportSlot: (opts: { collectionDir: string; slot: string; overwrite: boolean; params: GrassParams; /** Generated foliage card (512x512 RGBA raw from texgen alpha). */ card?: { rgba: string; normalStrength?: number } }) => Promise<GrassExportResult>;
  /** Texture generator sidecar (electron/texgen.cjs, texgen/texgen_service.py). */
  texgenStatus: () => Promise<TexgenStatus>;
  /** Status-bar meter (electron/texgen.cjs sys:stats): CPU, RAM, nvidia-smi GPU, texgen memory file, export-drive free. */
  sysStats?: (opts?: { exportDir?: string | null }) => Promise<import('../lib/sysStats').SysStats>;
  /** Exact FLUX.2 Klein prompt token count with its local tokenizer (prompt text only). */
  texgenCountTokens?: (text: string) => Promise<{ ok: boolean; tokens?: number; exact?: boolean; error?: string }>;
  texgenRun: {
    (cmd: 'generate', args: Record<string, unknown>): Promise<TexgenGenerate>;
    (cmd: 'useAsReference', args: { path: string }): Promise<{ ok: boolean; path?: string; error?: string }>;
    (cmd: 'tileable', args: Record<string, unknown>): Promise<TexgenTileable>;
    (cmd: 'derive', args: Record<string, unknown>): Promise<TexgenDerive>;
    (cmd: 'alpha', args: Record<string, unknown>): Promise<TexgenAlpha>;
    (cmd: 'models', args: Record<string, unknown>): Promise<import('../lib/texgenModels').TexgenModelList>;
    (cmd: 'modelDownload' | 'modelCancel', args: { id: string; part?: string }): Promise<{ ok: boolean; error?: string; running?: boolean }>;
    (cmd: 'modelStatus' | 'modelUnload', args: Record<string, unknown>): Promise<TexgenModelStatus>;
    (cmd: 'modelRemove', args: { id: string; confirm: true }): Promise<{ ok: boolean; error?: string; freedBytes?: number }>;
    (cmd: 'kleinDefaults', args: Record<string, unknown>): Promise<{ ok: boolean; error?: string; presets?: Record<string, { reference?: { path: string; label: string }; shapes?: { path: string; label: string }[] }> }>;
    (cmd: 'refPreview', args: { path: string; sub?: string }): Promise<{ ok: boolean; error?: string; png?: string }>;
    (cmd: 'shapegen', args: { op?: 'defaults'; params?: Record<string, unknown>; sub?: string }): Promise<{ ok: boolean; error?: string; png?: string; coverage?: number; sparse?: boolean; rerolled?: boolean; seedUsed?: number; families?: Record<string, Record<string, number | string | null>> }>;
    (cmd: 'silhouettes', args: Record<string, unknown>): Promise<{ ok: boolean; error?: string; dir?: string; cnDefault?: number; silhouettes?: { key: string; label: string; file?: string; png?: string; canvas?: 'tall' | 'square'; presets?: string[] }[] }>;
  };
  /** data: URL for a PNG inside the texgen work dir (null otherwise). */
  texgenReadPng: (file: string) => Promise<string | null>;
  /** Installed ground slots (*.tmat.lua with detailColorTexture), read only. */
  texgenListGroundSlots: (opts?: { materialsDir?: string }) => Promise<GroundSlotInfo>;
  texgenExportGround: (opts: { collectionDir: string | null; slot?: string; name?: string; overwrite: boolean; maps: { albedo: string; mga_h: string; normal: string }; meta?: Record<string, unknown> }) => Promise<GroundExportResult>;
};

export type PnwTreeTexSet = TextureSetInfo & { species: string; slot: 'bark' | 'branch' | 'leaf'; roughPath: string | null };

export type DeadwoodJobOptions={collectionDir:string;name:string;blenderPath:string;params:import('../../shared/deadwood.mjs').DeadwoodParams;images:Record<string,string>};
export type DeadwoodExportModels={lods:{lod:number;fbx:string}[];textures:{bark:string;wood:string;rot?:string}};
export type DeadwoodPreviewResult={ok:boolean;error?:string;previewToken?:string;previews?:Record<string,string>;models?:DeadwoodExportModels;manifest?:{lods:{lod:number;triangles:number;dimensions:number[]}[];files:string[];note:string}};
