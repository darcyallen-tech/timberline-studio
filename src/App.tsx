import { rockExportPrefix } from './lib/rockSizing';
import { setActiveExportPrefix } from './lib/exportPrefix';
import { setStyleSuffix } from './lib/styleSuffix';
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_MAPPING, normalizeMapping } from './lib/triplanar';
import Controls, { SingleMapRows, TextureMappingControls } from './components/Controls';
import TexturePanel, { SetSwatch, isOverlaySet, isRockSet, type BoundSlot } from './components/TexturePanel';
import { slotsFor } from './lib/textureSlots';
import Library from './components/Library';
import Viewport from './components/Viewport';
import StatusBar from './components/StatusBar';
import { isTypingTarget } from './components/Controls';
import ShortcutsOverlay, { KbdTip, isShortcutsKey } from './components/ShortcutsOverlay';
import brandIconUrl from './assets/timberline-icon-small.svg';
import SettingsModal, { type SettingsSection } from './components/SettingsModal';
import TopMenu from './components/TopMenu';
import ScanPackModal from './components/ScanPackModal';
import NewProjectModal from './components/NewProjectModal';
import ProjectsLibrary from './components/ProjectsLibrary';
import CollectionNav from './components/CollectionNav';
import TexturesLibrary from './components/TexturesLibrary';
import TextureGenPanel from './components/TextureGenPanel';
import type { TexgenSettings } from './lib/texgenSettings';
import TextureBrowser from './components/TextureBrowser';
import BiomeCollections from './components/BiomeCollections';
import { assignBiomeResult, type BiomeGenerationTarget } from './lib/biomeWorkflow';
import { slotTileSizeMeters } from './lib/biomeTiles';
import OverlaysPanel from './components/OverlaysPanel';
import TreeWorkspace from './components/TreeWorkspace';
import DeadwoodWorkspace from './components/DeadwoodWorkspace';
import FoliageWorkspace from './components/FoliageWorkspace';
import DownscaleControl from './components/DownscaleControl';
import { defaultDownscale, normalizeDownscale, type TexDownscale } from './lib/texDownscale';
import { defaultStack, normalizeStack, type OverlayStack } from './lib/overlays';
import { ensureOverlayDefaults } from './lib/overlayDefaults';
import { bakeOverlaysIntoPack } from './lib/overlayBake';
import {
  assetNameFromParams,
  defaultParams,
  normalizeParams,
  prettyRockName,
} from './lib/params';
import type {
  TextureMapping,
  AssetInfo,
  CategoryInfo,
  CollectionInfo,
  ProjectJson,
  RockParams,
  TextureSlot,
  TextureSetInfo,
  ExportPrefixInfo,
  PreviewResult,
} from './types/api';

type StatusTone = 'ok' | 'busy' | 'err' | 'idle';

class PanelErrorBoundary extends Component<{ children: ReactNode; label: string }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(error: Error) {
    return { error: error.message || 'Something went wrong' };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="hint" role="alert" style={{ padding: 16 }}>
          {this.props.label} hit a problem: {this.state.error}. The rest of Timberline Studio is still open.
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [projectDir, setProjectDir] = useState<string | null>(null);
  const [project, setProject] = useState<ProjectJson | null>(null);
  const [params, setParams] = useState<RockParams>(defaultParams());
  const [assets, setAssets] = useState<AssetInfo[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [activeAsset, setActiveAsset] = useState<string | null>(null);
  /** Rocks texture set on the live proxy (part of the current settings; written to the asset on Save to library / Export). */
  const [liveSetId, setLiveSetId] = useState<string | null>(null);
  /** True only when the user explicitly picked "Baked (default)" for the live rock (Export then clears the set). */
  const [liveSetExplicitBaked, setLiveSetExplicitBaked] = useState(false);
  /** Export-time texture downscale for the live rock (saved per asset on Export; off = original resolution). */
  const [texDownscale, setTexDownscale] = useState<TexDownscale>(defaultDownscale('Rocks'));
  /** Preview-only ground texture (viewport only; never in params, export or bake). */
  const [previewGround, setPreviewGround] = useState<{ setId: string | null; uploadPath: string | null; tileM: number; showGrid: boolean }>(() => {
    try {
      const v = JSON.parse(localStorage.getItem('rockStudio.previewGround') ?? 'null');
      if (v && typeof v === 'object')
        return {
          setId: typeof v.setId === 'string' ? v.setId : null,
          uploadPath: typeof v.uploadPath === 'string' ? v.uploadPath : null,
          tileM: Number.isFinite(Number(v.tileM)) ? Math.min(20, Math.max(0.25, Number(v.tileM))) : 2,
          showGrid: v.showGrid !== false,
        };
    } catch {
      /* ignore */
    }
    return { setId: null, uploadPath: null, tileM: 2, showGrid: true };
  });
  useEffect(() => {
    localStorage.setItem('rockStudio.previewGround', JSON.stringify(previewGround));
  }, [previewGround]);
  const [status, setStatus] = useState('Open or create a project to begin');
  const [tone, setTone] = useState<StatusTone>('idle');
  const [busy, setBusy] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('paths');
  const openSettings = (section: SettingsSection = 'paths') => {
    setSettingsSection(section);
    setShowSettings(true);
  };
  const [showScanPack, setShowScanPack] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showNewCollection, setShowNewCollection] = useState(false);
  const [showTexturesLibrary, setShowTexturesLibrary] = useState(false);
  // Textures tab: Library | Generator (generator stays mounted so results survive switching views).
  const [texView, setTexView] = useState<'library' | 'generator' | 'biomes'>('library');
  const [genFolder, setGenFolder] = useState('');
  const [genInitial, setGenInitial] = useState<{ settings: TexgenSettings | null; name?: string; key: number }>({ settings: null, key: 0 });
  /** Top-level tab: Projects (library / open project) or the Texture Library. */
  const [topTab, setTopTab] = useState<'projects' | 'textures'>('projects');
  // Textures screen: the status bar shows the texture library folder, not the project path.
  const [texLibRoot, setTexLibRoot] = useState<string | null>(null);
  const [texLibRev, setTexLibRev] = useState(0);
  const [biomeGenContext,setBiomeGenContext] = useState<BiomeGenerationTarget|null>(null);
  const biomeContextRef=useRef(biomeGenContext); biomeContextRef.current=biomeGenContext;
  const [biomeReturnCollectionId,setBiomeReturnCollectionId]=useState<string|undefined>();
  const [newCollectionName, setNewCollectionName] = useState('Main');
  const [previewRevision, setPreviewRevision] = useState(0);
  const [textureRevision, setTextureRevision] = useState(0);
  const [libraryRoot, setLibraryRoot] = useState<string | null>(null);
  const [libraryRefresh, setLibraryRefresh] = useState(0);
  const [projectCount, setProjectCount] = useState<number | null>(null);
  const [categories, setCategories] = useState<CategoryInfo[]>([]);
  const [collections, setCollections] = useState<CollectionInfo[]>([]);
  const [activeCategory, setActiveCategory] = useState<string | null>(null);
  const [activeCollection, setActiveCollection] =
    useState<CollectionInfo | null>(null);
  const [defaults, setDefaults] = useState<{
    blenderPath: string;
    exportScriptPath: string;
    libraryRoot: string;
  } | null>(null);
  const [rockMeshNote, setRockMeshNote] = useState('');

  const api = typeof window !== 'undefined' ? window.rockStudio : undefined;

  useEffect(() => {
    if (!api) return;
    api
      .getDefaults()
      .then((d) => {
        setDefaults(d);
        setLibraryRoot(d.libraryRoot);
        if (d.exportPrefix) {
          setActiveExportPrefix(d.exportPrefix);
          (globalThis as { __TL_EXPORT_PREFIX?: string }).__TL_EXPORT_PREFIX = d.exportPrefix;
        }
        if (d.styleSuffix) setStyleSuffix(d.styleSuffix);
        if (d.projectName) setNewCollectionName((v) => (v === 'Main' || v === 'coastal volcanic' ? (d.collectionName || 'Main') : v));
      })
      .catch(() => undefined);
  }, [api]);

  useEffect(() => {
    const scriptRoot = project?.exportScriptPath || defaults?.exportScriptPath || '';
    if (!scriptRoot) {
      // Defaults load asynchronously. An empty path before that is not a missing script.
      if (api && defaults === null && !project?.exportScriptPath) return;
      setRockMeshNote('Rock mesh export is off. export_rock.py was not found in the app resources. Set the Rock script folder in Settings if you keep your own copy.');
      return;
    }
    if (!api?.pathExists) return;
    let cancelled = false;
    void api.pathExists(pathJoin(scriptRoot, 'export_rock.py')).then((found) => {
      if (cancelled) return;
      setRockMeshNote(found ? '' : `Rock mesh export is off. export_rock.py was not found in ${scriptRoot}. Set the Rock script folder in Settings.`);
    }).catch(() => { if (!cancelled) setRockMeshNote('Rock mesh export is off. export_rock.py was not found in the app resources. Set the Rock script folder in Settings if you keep your own copy.'); });
    return () => { cancelled = true; };
  }, [api, project?.exportScriptPath, defaults]);

  const collectionDir = activeCollection?.collectionDir ?? null;
  const categoryGenerative =
    categories.find((c) => c.id === activeCategory)?.generative ?? false;
  const canGenerate = Boolean(
    projectDir && project && collectionDir && categoryGenerative,
  );

  const refreshAssets = useCallback(
    async (dir: string) => {
      if (!api) return;
      const list = await api.listAssets(dir);
      setAssets(list);
    },
    [api],
  );

  const refreshCategories = useCallback(
    async (dir: string): Promise<CategoryInfo[]> => {
      if (!api) return [];
      const cats = await api.listCategories(dir);
      setCategories(cats);
      return cats;
    },
    [api],
  );

  const refreshCollections = useCallback(
    async (dir: string, category: string): Promise<CollectionInfo[]> => {
      if (!api) return [];
      const list = await api.listCollections({ projectDir: dir, category });
      setCollections(list);
      return list;
    },
    [api],
  );

  const selectCollection = useCallback(
    async (c: CollectionInfo) => {
      setActiveCollection(c);
      setSelected(new Set());
      setActiveAsset(null);
    setOpenedAsset(null);
      await refreshAssets(c.collectionDir);
      setStatus(`Collection: ${c.name}`);
      setTone('idle');
    },
    [refreshAssets],
  );

  const selectCategory = useCallback(
    async (dir: string, categoryId: string) => {
      // 0.1.83: the Snags tab is a real generator now; make sure its folder exists before listing collections.
      if (categoryId === 'Snags' && api) await api.ensureCategory({ projectDir: dir, category: 'Snags' });
      setActiveCategory(categoryId);
      const list = await refreshCollections(dir, categoryId);
      if (list.length > 0) {
        await selectCollection(list[0]);
      } else {
        setActiveCollection(null);
        setAssets([]);
        setSelected(new Set());
        setActiveAsset(null);
    setOpenedAsset(null);
      }
    },
    [refreshCollections, selectCollection],
  );

  const adoptProject = useCallback(
    async (
      dir: string,
      proj: ProjectJson,
      opts?: { migrated?: boolean },
    ) => {
      setProjectDir(dir);
      setProject(proj);
      setSelected(new Set());
      setActiveAsset(null);
    setOpenedAsset(null);
      const cats = await refreshCategories(dir);
      const rocks =
        cats.find((c) => c.id === 'Rocks') ?? cats[0] ?? null;
      if (rocks) {
        await selectCategory(dir, rocks.id);
      } else {
        setActiveCategory(null);
        setCollections([]);
        setActiveCollection(null);
        setAssets([]);
      }
      const mig = opts?.migrated
        ? ' (migrated flat library → Rocks/General)'
        : '';
      setStatus(`Opened ${proj.name}${mig}`);
      setTone('idle');
      setLibraryRefresh((n) => n + 1);
    },
    [refreshCategories, selectCategory],
  );

  const handleNewProject = async ({ name }: { name: string }) => {
    if (!api) return;
    const { projectDir: dir, project: proj } = await api.createProject({
      name,
    });
    await adoptProject(dir, proj);
    setShowNew(false);
  };

  const handleOpenProjectDir = async (dir: string) => {
    if (!api) return;
    try {
      const result = await api.openProject(dir);
      await adoptProject(result.projectDir, result.project, {
        migrated: result.migrated,
      });
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
      setTone('err');
    }
  };

  const handleAddExisting = async () => {
    if (!api) return;
    const dir = await api.selectFolder({
      title: 'Add existing Timberline Studio project folder',
      defaultPath: libraryRoot || undefined,
    });
    if (!dir) return;
    await handleOpenProjectDir(dir);
  };

  const handleCloseToLibrary = () => {
    setTopTab('projects');
    setProjectDir(null);
    setProject(null);
    setActiveCategory(null);
    setCollections([]);
    setActiveCollection(null);
    setAssets([]);
    setSelected(new Set());
    setActiveAsset(null);
    setOpenedAsset(null);
    setStatus('Projects Library');
    setTone('idle');
    setLibraryRefresh((n) => n + 1);
  };

  const handleSaveSettings = async (next: ProjectJson) => {
    if (!api || !projectDir) return;
    await api.saveProject({ projectDir, project: next });
    setProject(next);
    setShowSettings(false);
    setStatus('Settings saved');
    setTone('idle');
  };

  const handleSaveProjectNow = async () => {
    if (!api || !projectDir || !project) return;
    try {
      await api.saveProject({ projectDir, project });
    } catch (err) {
      setStatus(`Project save failed: ${err instanceof Error ? err.message : String(err)}`);
      setTone('err');
      return;
    }
    // Ctrl+S saves project settings only; an edited rock stays '(unsaved)' until it is exported, so say so.
    // Opened rocks too: not exported yet, or changed since the last export (same test as the viewport status line).
    const rockNamed = !!(activeAsset && displayAssetName === activeAsset);
    const rockUnexported = activeCategory === 'Rocks' && !!collectionDir && (!rockNamed || !activeInfo?.hasExport || !!previewCurrent);
    setStatus(rockUnexported
      ? `Project settings saved. ${prettyRockName(displayAssetName)} ${!rockNamed ? 'has unsaved changes' : 'is not exported yet'}: Export (Ctrl+E) saves the rock.`
      : 'Project saved');
    setTone('idle');
  };

  const handleSaveLibraryRoot = async (root: string) => {
    if (!api) return;
    const lib = await api.setLibraryRoot(root);
    setLibraryRoot(lib.libraryRoot);
    setLibraryRefresh((n) => n + 1);
    setStatus(`Library root → ${lib.libraryRoot}`);
    setTone('idle');
  };

  const handleCreateCollection = async () => {
    if (!api || !projectDir || !activeCategory) return;
    const name = newCollectionName.trim();
    if (!name) return;
    setBusy(true);
    try {
      const { collectionDir: cDir, collection } = await api.createCollection({
        projectDir,
        category: activeCategory,
        name,
      });
      const list = await refreshCollections(projectDir, activeCategory);
      await refreshCategories(projectDir);
      const found =
        list.find((c) => c.collectionDir === cDir) ??
        list.find((c) => c.name === collection.name) ??
        list[list.length - 1];
      if (found) await selectCollection(found);
      setShowNewCollection(false);
      setNewCollectionName('Main');
      setStatus(`Created collection ${collection.name}`);
      setTone('idle');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
      setTone('err');
    } finally {
      setBusy(false);
    }
  };

  const handleGenerate = async () => {
    if (!api || !collectionDir || !canGenerate) {
      setStatus(
        !projectDir
          ? 'Open a project first'
          : !categoryGenerative
            ? `${activeCategory ?? 'This category'} - coming later`
            : 'Select a collection first',
      );
      setTone('err');
      return;
    }
    setBusy(true);
    setTone('busy');
    setStatus('Writing asset…');
    try {
      const normalized = normalizeParams(params);
      const name = assetNameFromParams(normalized);
      const payload: RockParams = { ...normalized, name };
      const written = await api.writeAsset({
        collectionDir,
        name,
        params: payload,
      });
      if (liveSetId) {
        const r = await api.applyTextureSet({ collectionDir, assetName: written.name, setId: liveSetId });
        if (!r.ok) throw new Error(r.error ?? 'texture set apply failed');
        setTextureRevision((n) => n + 1);
      }
      if (JSON.stringify(normalizeMapping(mapping)) !== JSON.stringify(normalizeMapping(null))) {
        const r = await api.setTextureMapping({ collectionDir, assetName: written.name, mapping });
        if (!r.ok) throw new Error(r.error ?? 'mapping not saved');
      }
      // Live look/overlays go with the saved rock (default stack = nothing written, as before).
      const liveStack = overlayStackRef.current;
      if (JSON.stringify(normalizeStack(liveStack)) !== JSON.stringify(normalizeStack(defaultStack()))) {
        const r = await api.setOverlays({ collectionDir, assetName: written.name, stack: liveStack });
        if (!r.ok) throw new Error(r.error ?? 'overlays not saved');
      }
      setParams(payload);
      setActiveAsset(written.name);
      setOpenedAsset(null);
      setSelected(new Set([written.name]));
      await refreshAssets(collectionDir);
      if (projectDir && activeCategory) {
        await refreshCollections(projectDir, activeCategory);
      }
      setStatus(`Saved ${identityLabel(written.name)} to library (not exported)`);
      setTone('idle');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
      setTone('err');
    } finally {
      setBusy(false);
    }
  };

  const blenderPaths = () => {
    const blenderPath =
      project?.blenderPath || defaults?.blenderPath || '';
    const exportScriptPath =
      project?.exportScriptPath || defaults?.exportScriptPath || '';
    return { blenderPath, exportScriptPath };
  };

  const identityLabel = (assetName: string) => {
    const parts = [
      project?.name,
      activeCategory,
      activeCollection?.name,
      assetName,
    ].filter(Boolean);
    return parts.join(' / ');
  };

  // ——— Export naming ({Prefix}_{NN}) ———
  const [exportPrefix, setExportPrefix] = useState<ExportPrefixInfo | null>(null);
  const [nextExportName, setNextExportName] = useState<{ name: string; isNew: boolean } | null>(null);
  /** Asset explicitly reopened from the library; only then can Export update in place. */
  const [openedAsset, setOpenedAsset] = useState<string | null>(null);
  const [updateExisting, setUpdateExisting] = useState(false);
  const openedExportName = openedAsset ? assets.find((a) => a.name === openedAsset)?.exportName ?? null : null;
  useEffect(() => {
    setUpdateExisting(Boolean(openedExportName));
  }, [openedAsset, openedExportName]);
  const updating = Boolean(openedAsset && openedExportName && updateExisting);
  const [exportNameTick, setExportNameTick] = useState(0);
  const rockPrefix = rockExportPrefix(params);
  const effectiveRockPrefix = exportPrefix ? { ...exportPrefix, defaultPrefix: rockPrefix, prefix: exportPrefix.custom || rockPrefix } : null;
  useEffect(() => {
    if (!api || !collectionDir) {
      setExportPrefix(null);
      return;
    }
    let live = true;
    void api.getExportPrefix(collectionDir).then((p) => live && setExportPrefix(p));
    return () => {
      live = false;
    };
  }, [api, collectionDir, exportNameTick]);
  useEffect(() => {
    if (!api || !collectionDir) {
      setNextExportName(null);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      void api
        .previewExportName({ collectionDir, assetName: null, speciesPrefix: rockPrefix })
        .then((n) => live && setNextExportName(n))
        .catch(() => live && setNextExportName(null));
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [api, collectionDir, openedAsset, updating, exportNameTick, exportPrefix, assets, rockPrefix]);
  const handleExportPrefix = async (prefix: string) => {
    if (!api || !collectionDir) return;
    setExportPrefix(await api.setExportPrefix({ collectionDir, prefix }));
  };

  // ——— Preview export (temp folder; nothing numbered, exports/ untouched) ———
  const [previewFull, setPreviewFull] = useState(false);
  const [previewRunning, setPreviewRunning] = useState<{ elapsed: number; line: string } | null>(null);
  const [preview, setPreview] = useState<(PreviewResult & { clientKey: string }) | null>(null);
  const [thumbRev, setThumbRev] = useState(0);
  const clientKey = (p: RockParams) => {
    const n = normalizeParams(p) as Record<string, unknown>;
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(n).sort()) if (k !== 'name') o[k] = n[k];
    return JSON.stringify(o);
  };
  const paramsKeyNow = clientKey(params);
  const previewCurrent = Boolean(preview && preview.clientKey === paramsKeyNow);
  const handlePreview = async () => {
    if (!api || previewRunning) return;
    const { blenderPath, exportScriptPath } = blenderPaths();
    if (!blenderPath) {
      setStatus('Set Blender path in Settings');
      setTone('err');
      return;
    }
    if (rockMeshNote) {
      setStatus(rockMeshNote);
      setTone('err');
      return;
    }
    const normalized = normalizeParams(params);
    const key = clientKey(normalized);
    const quality = previewFull ? 'full' : 'fast';
    setPreviewRunning({ elapsed: 0, line: 'Starting Blender…' });
    setStatus(`Previewing export (${quality === 'full' ? 'full quality' : 'fast: 512 px'})…`);
    setTone('busy');
    const off = api.onPreviewProgress((d) => setPreviewRunning({ elapsed: d.elapsed, line: d.line }));
    const timer = window.setInterval(
      () => setPreviewRunning((r) => (r ? { ...r, elapsed: r.elapsed + 0.5 } : r)),
      500,
    );
    try {
      const r = await api.runPreview({
        blenderPath,
        exportScriptPath,
        params: normalized,
        name: nextExportName?.name ?? 'RockPreview',
        quality,
      });
      if (r.ok) {
        setPreview({ ...r, clientKey: key });
        setStatus(`Preview ready (${r.quality}, ${Number(r.elapsed_s ?? 0).toFixed(1)}s) — not exported`);
        setTone('idle');
      } else {
        setStatus(r.cancelled ? 'Preview cancelled' : `Preview failed, showing proxy. See log${(r as { logPath?: string }).logPath ? ` (${(r as { logPath?: string }).logPath})` : ''}: ${r.error ?? 'unknown'}`);
        setTone(r.cancelled ? 'idle' : 'err');
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
      setTone('err');
    } finally {
      window.clearInterval(timer);
      off();
      setPreviewRunning(null);
    }
  };
  const handleCancelPreview = () => void api?.cancelPreview();

  const handleExport = async (opts: { name: string; overwrite: boolean }) => {
    if (!api || !collectionDir || !project || !canGenerate) {
      setStatus(
        !projectDir
          ? 'Open a project first'
          : !categoryGenerative
            ? `${activeCategory ?? 'This category'} — Export coming later`
            : 'Select a collection first',
      );
      setTone('err');
      return;
    }
    const { blenderPath, exportScriptPath } = blenderPaths();
    if (!blenderPath) {
      setStatus('Set Blender path in Settings');
      setTone('err');
      return;
    }
    if (rockMeshNote) {
      setStatus(rockMeshNote);
      setTone('err');
      return;
    }
    setBusy(true);
    setTone('busy');
    setStatus('Exporting via Blender…');
    try {
      const normalized = normalizeParams(params);
      // Export = library entry + pack named in the Export dialog. A confirmed overwrite of a pack owned by a
      // library rock updates that rock in place; otherwise a new library asset is written.
      const owner = opts.overwrite ? assets.find((a) => a.exportName?.toLowerCase() === opts.name.toLowerCase()) : undefined;
      const inPlace = Boolean(owner);
      const name = owner ? owner.name : assetNameFromParams(normalized);
      const written = await api.writeAsset({
        collectionDir,
        name,
        params: { ...normalized, name },
        unique: !inPlace,
        // New asset inherits the shown asset's custom maps, triplanar mapping and overlays.
        inheritFrom: inPlace ? null : activeAsset,
        mapping,
      });
      const payload: RockParams = { ...normalized, name: written.name };
      const exportStack = overlayStackRef.current;
      await api.setOverlays({ collectionDir, assetName: written.name, stack: exportStack });
      // The live texture set is part of the current settings: store it on the asset before the pack is built.
      // writeAsset(inheritFrom) already copied the shown asset's custom_* maps + textures.json. Only an explicit
      // "Baked (default)" pick clears them; otherwise the inherited/active set (e.g. Okanagan Gneiss) is carried
      // into the new asset and from there into the overlay bake of the pack.
      const inheritedSetId = (inPlace ? owner?.textureOverrides?.setId : activeInfo?.textureOverrides?.setId) ?? null;
      let carriedSetId: string | null = null;
      if (liveSetId) {
        const r = await api.applyTextureSet({ collectionDir, assetName: written.name, setId: liveSetId });
        if (!r.ok) throw new Error(r.error ?? 'texture set apply failed');
        carriedSetId = liveSetId;
      } else if (liveSetExplicitBaked) {
        await api.clearTextureSet({ collectionDir, assetName: written.name });
      } else {
        carriedSetId = inheritedSetId;
      }
      // Per-asset export options (downscale). Off = original resolution, nothing resized.
      await api.setExportOptions?.({ collectionDir, assetName: written.name, options: { downscale: texDownscale } });
      const result = await api.runExport({
        blenderPath,
        exportScriptPath,
        paramsPath: written.paramsPath,
        outDir: pathJoin(collectionDir, 'exports'),
        collectionDir,
        assetName: written.name,
        saveAsNew: !inPlace,
        exportName: opts.name,
        overwrite: opts.overwrite,
        reusePreview: previewCurrent && preview?.quality === 'full',
        expectParams: payload,
      });
      if (result.ok) setPreview(null);
      setOpenedAsset(null);
      setExportNameTick((n) => n + 1);
      await refreshAssets(collectionDir);
      setActiveAsset(written.name);
      setSelected(new Set([written.name]));
      setParams(payload);
      // Keep the live set in step with the asset now shown (it carries carriedSetId on disk).
      setLiveSetId(carriedSetId);
      setLiveSetExplicitBaked(false);
      setTextureRevision((n) => n + 1);
      if (result.ok) {
        // Carry the current Look/overlays to the exported asset and bake them.
        const bakeMsg = await runOverlayBake(written.name, payload.seed, exportStack, texDownscale);
        setPreviewRevision((n) => n + 1);
        if (bakeMsg?.startsWith('Overlay bake failed')) {
          setStatus(`Export FAILED: ${bakeMsg}`);
          setTone('err');
          return;
        }
        setStatus(
          `${rockTextureName ? `${rockTextureName} on ` : ''}${prettyRockName(written.name, (written as { dedupeBase?: string | null }).dedupeBase)}, exported to ${result.name ?? written.name}` +
            (result.reused_preview ? ' (reused preview)' : '') +
            (result.elapsed_s != null
              ? ` (${Number(result.elapsed_s).toFixed(1)}s)`
              : '') +
            (bakeMsg ? ` · ${bakeMsg}` : ''),
        );
        setTone('ok');
      } else {
        setStatus(`Export failed: ${result.error ?? 'unknown'}`);
        setTone('err');
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
      setTone('err');
    } finally {
      setBusy(false);
    }
  };

  const handleBatchExport = async () => {
    if (!api || !collectionDir || !project || selected.size === 0) return;
    if (!categoryGenerative) {
      setStatus(`${activeCategory} — batch export coming later`);
      setTone('err');
      return;
    }
    const { blenderPath, exportScriptPath } = blenderPaths();
    if (!blenderPath) {
      setStatus('Set Blender path in Settings');
      setTone('err');
      return;
    }
    setBusy(true);
    setTone('busy');
    const names = [...selected];
    setStatus(`Batch exporting ${names.length} asset(s)…`);
    try {
      const results = await api.batchExport({
        blenderPath,
        exportScriptPath,
        collectionDir,
        assetNames: names,
      });
      setExportNameTick((n) => n + 1);
      await refreshAssets(collectionDir);
      const ok = results.filter((r) => r.ok).length;
      const fail = results.length - ok;
      const names2 = results.filter((r) => r.ok && r.exportName).map((r) => r.exportName).join(', ');
      setStatus(`Batch done: ${ok} ok, ${fail} failed${names2 ? ` → ${names2}` : ''}`);
      setTone(fail ? 'err' : 'ok');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
      setTone('err');
    } finally {
      setBusy(false);
    }
  };

  const ensureActiveAssetOnDisk = async (): Promise<string | null> => {
    if (!api || !collectionDir) return null;
    if (activeAsset) return activeAsset;
    const normalized = normalizeParams(params);
    const name = assetNameFromParams(normalized);
    const payload: RockParams = { ...normalized, name };
    const written = await api.writeAsset({
      collectionDir,
      name,
      params: payload,
    });
    setParams(payload);
    setActiveAsset(written.name);
    setSelected(new Set([written.name]));
    await refreshAssets(collectionDir);
    return written.name;
  };

  const handleUploadTexture = async (slot: TextureSlot) => {
    if (!api || !collectionDir) {
      setStatus('Open a project and collection first');
      setTone('err');
      return;
    }
    try {
      const assetName = await ensureActiveAssetOnDisk();
      if (!assetName) return;
      const sourcePath = await api.selectFile({
        title: `Upload ${slot.toUpperCase()} texture`,
        filters: [
          {
            name: 'Textures',
            extensions: ['png', 'jpg', 'jpeg', 'tga', 'webp'],
          },
        ],
      });
      if (!sourcePath) return;
      setBusy(true);
      setTone('busy');
      setStatus(`Copying ${slot} override…`);
      const result = await api.setTextureOverride({
        collectionDir,
        assetName,
        slot,
        sourcePath,
      });
      await refreshAssets(collectionDir);
      if (result.ok) {
        setTextureRevision((n) => n + 1);
        setStatus(`Custom ${slot} → ${result.relPath}`);
        setTone('idle');
      } else {
        setStatus(`Texture upload failed: ${result.error ?? 'unknown'}`);
        setTone('err');
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
      setTone('err');
    } finally {
      setBusy(false);
    }
  };

  const handleClearTexture = async (slot: TextureSlot) => {
    if (!api || !collectionDir || !activeAsset) return;
    setBusy(true);
    setTone('busy');
    try {
      const result = await api.clearTextureOverride({
        collectionDir,
        assetName: activeAsset,
        slot,
      });
      await refreshAssets(collectionDir);
      if (result.ok) {
        setTextureRevision((n) => n + 1);
        setStatus(`Cleared custom ${slot} — using bake if present`);
        setTone('idle');
      } else {
        setStatus(`Clear failed: ${result.error ?? 'unknown'}`);
        setTone('err');
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
      setTone('err');
    } finally {
      setBusy(false);
    }
  };


  const handleClearTextureSet = async () => {
    if (!api || !collectionDir || !activeAsset) {
      setStatus('Select an asset first');
      setTone('err');
      return;
    }
    setBusy(true);
    setTone('busy');
    try {
      const result = await api.clearTextureSet({
        collectionDir,
        assetName: activeAsset,
      });
      await refreshAssets(collectionDir);
      if (result.ok) {
        setTextureRevision((n) => n + 1);
        setStatus('Cleared texture set — using bake if present');
        setTone('idle');
      } else {
        setStatus(`Clear failed: ${result.error ?? 'unknown'}`);
        setTone('err');
      }
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
      setTone('err');
    } finally {
      setBusy(false);
    }
  };

  /** Live-settings key at the moment of a manual deselect: auto-select stays off until the settings change. */
  const suppressAutoSelectKey = useRef<string | null>(null);
  // Deselect: keep the current sliders/textures as they are; Export goes back to the next free (new) name.
  const handleDeselect = () => {
    setSelected(new Set());
    setActiveAsset(null);
    setOpenedAsset(null);
    suppressAutoSelectKey.current = paramsKeyNow;
    setStatus('Deselected — current settings kept; Export will create a new asset');
    setTone('idle');
  };

  const onToggleSelect = (name: string, multi: boolean) => {
    // Clicking the only selected card again deselects it.
    if (!multi && selected.size === 1 && selected.has(name)) {
      handleDeselect();
      return;
    }
    suppressAutoSelectKey.current = null;
    setSelected((prev) => {
      const next = new Set(multi ? prev : []);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
    const asset = assets.find((a) => a.name === name);
    if (asset?.params) {
      setParams(normalizeParams(asset.params));
      setActiveAsset(name);
      setOpenedAsset(name);
      setLiveSetId(asset.textureOverrides?.setId ?? null);
      setLiveSetExplicitBaked(false);
      setTexDownscale(defaultDownscale('Rocks'));
      if (api?.getExportOptions && collectionDir) {
        void api.getExportOptions({ collectionDir, assetName: name }).then((o) => setTexDownscale(normalizeDownscale(o?.downscale, 'Rocks')));
      }
      loadOverlaysFor(name);
      setMapping(normalizeMapping(asset.textureOverrides?.mapping));
    }
  };

  const hasProject = Boolean(projectDir && project);
  const activeInfo = activeAsset
    ? assets.find((a) => a.name === activeAsset)
    : undefined;

  // Per-asset texture mapping (textures.json → mapping), saved debounced.
  const [mapping, setMapping] = useState<TextureMapping>(DEFAULT_MAPPING);
  const savedMappingJson = JSON.stringify(
    normalizeMapping(activeInfo?.textureOverrides?.mapping),
  );
  // Mapping is part of the current settings: loaded when a library asset is selected, kept on the live proxy otherwise.
  void savedMappingJson;
  const mappingTimer = useRef<number | null>(null);
  const handleMappingChange = (next: TextureMapping) => {
    const m = normalizeMapping(next);
    setMapping(m);
    if (!api || !collectionDir || !activeAsset || !(activeInfo?.params && clientKey(activeInfo.params) === clientKey(params))) return;
    const assetName = activeAsset;
    setAssets((prev) =>
      prev.map((a) =>
        a.name === assetName
          ? { ...a, textureOverrides: { ...(a.textureOverrides ?? {}), mapping: m } }
          : a,
      ),
    );
    const dir = collectionDir;
    if (mappingTimer.current) window.clearTimeout(mappingTimer.current);
    mappingTimer.current = window.setTimeout(() => {
      void api
        .setTextureMapping({ collectionDir: dir, assetName, mapping: m })
        .then((r) => {
          if (!r.ok) {
            setStatus(`Mapping not saved: ${r.error ?? 'unknown'}`);
            setTone('err');
          }
        });
    }, 300);
  };

  // ——— Per-asset Look + overlay stack (overlays.json) ———
  const [overlayStack, setOverlayStack] = useState<OverlayStack>(defaultStack());
  const overlayStackRef = useRef(overlayStack);
  overlayStackRef.current = overlayStack;
  const [texSets, setTexSets] = useState<TextureSetInfo[]>([]);
  const refreshTexSets = useCallback(async () => {
    if (!api?.textureTree) return;
    try {
      const r = await api.textureTree();
      setTexSets(r.sets);
    } catch {
      /* no textures root yet */
    }
  }, [api]);
  useEffect(() => {
    if (!api?.textureTree) return;
    void (async () => {
      try {
        const made = await ensureOverlayDefaults(api);
        if (made.length) setStatus(`Created bundled overlay textures: ${made.join(', ')}`);
      } catch (err) {
        console.warn('overlay defaults', err);
      }
      await refreshTexSets();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, projectDir]);
  useEffect(() => {
    void refreshTexSets();
  }, [topTab, showTexturesLibrary, refreshTexSets]);
  const overlayTexPaths: Record<string, string> = {};
  for (const s of texSets) {
    const p = s.albPath ?? s.previewPath;
    if (p) overlayTexPaths[s.id] = p;
  }
  // Look + overlays are part of the current settings (like the live texture set): they stay on the live proxy
  // across Save to library / Export and are only replaced when a library asset is explicitly selected.
  const loadOverlaysFor = (assetName: string) => {
    setOverlayStack(defaultStack());
    if (!api?.getOverlays || !collectionDir) return;
    const dir = collectionDir;
    void api.getOverlays({ collectionDir: dir, assetName }).then((raw) => {
      setOverlayStack(raw ? normalizeStack(raw) : defaultStack());
    });
  };
  const overlayTimer = useRef<number | null>(null);
  const handleOverlayChange = (next: OverlayStack) => {
    const st = normalizeStack(next);
    // keep ids stable (normalize keeps them) and update immediately for the viewport
    setOverlayStack(st);
    // Only persist straight to the asset while the live rock still is that asset; otherwise it is saved on Save to library / Export.
    if (!api || !collectionDir || !activeAsset || !(activeInfo?.params && clientKey(activeInfo.params) === clientKey(params))) return;
    const dir = collectionDir;
    const assetName = activeAsset;
    if (overlayTimer.current) window.clearTimeout(overlayTimer.current);
    overlayTimer.current = window.setTimeout(() => {
      void api.setOverlays({ collectionDir: dir, assetName, stack: st }).then((r) => {
        if (!r.ok) {
          setStatus(`Overlays not saved: ${r.error ?? 'unknown'}`);
          setTone('err');
        }
      });
    }, 300);
  };
  const runOverlayBake = async (
    assetName: string,
    seed: number,
    stack: OverlayStack,
    downscale?: TexDownscale,
  ): Promise<string | null> => {
    if (!api || !collectionDir) return null;
    try {
      setTone('busy');
      const r = await bakeOverlaysIntoPack({
        api,
        collectionDir,
        assetName,
        stack,
        seed,
        texPaths: overlayTexPaths,
        onProgress: (m) => setStatus(m),
      });
      let msg = r.message;
      // Export-time downscale of the pack copies (library sources and _clean_maps stay full size).
      if (downscale?.enabled && api.downscalePack) {
        setStatus(`Downscaling pack textures to ${downscale.size}…`);
        const d = await api.downscalePack({ collectionDir, assetName, size: downscale.size });
        if (!d.ok) throw new Error(`downscale failed: ${d.error ?? 'unknown'}`);
        const n = (d.files ?? []).filter((f) => !f.skipped).length;
        msg += ` · downscaled ${n} map(s) to ${downscale.size}`;
      }
      setStatus(msg);
      setTone('idle');
      return msg;
    } catch (err) {
      const msg = `Overlay bake failed: ${err instanceof Error ? err.message : String(err)}`;
      setStatus(msg);
      setTone('err');
      return msg;
    }
  };
  const handleBakeNow = async () => {
    if (!activeAsset || !collectionDir || !api) return;
    setBusy(true);
    try {
      await api.setOverlays({ collectionDir, assetName: activeAsset, stack: overlayStack });
      await runOverlayBake(activeAsset, params.seed, overlayStack, assetInSync ? texDownscale : undefined);
    } finally {
      setBusy(false);
    }
  };

  // Trees lives in the category row only (no top tab). Older projects without a Trees folder still
  // get the entry; selecting it creates the category like the old Trees tab did.
  const navCategoriesBase: CategoryInfo[] = categories.some((c) => c.id === 'Trees')
    ? categories
    : [...categories, { id: 'Trees', name: 'Trees', generative: false, collectionCount: 0 }];
  // Foliage tab (Grass layer | Bush / plant) = the 'Foliage' folder. Main renames an old 'Bushes' folder to 'Foliage';
  // when both exist, 'Bushes' stays as a read-only-ish legacy entry that opens the same workspace.
  const navCategories: CategoryInfo[] = (navCategoriesBase.some((c) => c.id === 'Foliage')
    ? navCategoriesBase
    : [...navCategoriesBase, { id: 'Foliage', name: 'Foliage', generative: true, collectionCount: 0 }]
  ).flatMap((c) => (c.id === 'Logs' && !navCategoriesBase.some((x) => x.id === 'Snags') ? [c, { id: 'Snags', name: 'Snags', generative: true, collectionCount: 0 }] : [c]))
  .map((c) => (c.id === 'Snags' ? { ...c, generative: true } : c.id === 'Logs' ? {...c,name:'Logs & Stumps',generative:true} : c.id === 'Foliage' ? { ...c, generative: true } : c.id === 'Bushes' ? { ...c, name: 'Bushes (legacy)', generative: true } : c));

  // Ctrl+1..Ctrl+4: category tabs (same order as CollectionNav). Never while a text/number field has focus.
  const [showKeys, setShowKeys] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isShortcutsKey(e)) return;
      e.preventDefault();
      setShowKeys((v) => !v);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const catKeyRef = useRef<(i: number) => void>(() => {});
  catKeyRef.current = (i: number) => {
    const c = navCategories[i];
    if (!c || !projectDir || topTab !== 'projects') return;
    if (c.id === 'Trees') void openTreesTab();
    else if (c.id === 'Foliage') void openFoliageTab();
    else void selectCategory(projectDir, c.id);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.repeat) return;
      if (!/^[1-4]$/.test(e.key)) return;
      if (isTypingTarget(e)) return;
      e.preventDefault();
      catKeyRef.current(Number(e.key) - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const openFoliageTab = async () => {
    if (!api || !projectDir) return;
    try {
      await api.ensureCategory({ projectDir, category: 'Foliage' });
      await refreshCategories(projectDir);
      if (activeCategory !== 'Foliage') await selectCategory(projectDir, 'Foliage');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
      setTone('err');
    }
  };

  const openTreesTab = async () => {
    setTopTab('projects');
    if (!api || !projectDir) {
      setStatus('Open or create a project first, then use the Trees tab');
      setTone('err');
      return;
    }
    try {
      await api.ensureCategory({ projectDir, category: 'Trees' });
      await refreshCategories(projectDir);
      if (activeCategory !== 'Trees') await selectCategory(projectDir, 'Trees');
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
      setTone('err');
    }
  };

  // 0.1.68 test hook (TL_TEST_HOOK=1 only): lets a headless harness open a project and the Trees tab.
  useEffect(() => {
    if (!api?.testHook) return;
    const w = window as unknown as { __tlTest?: Record<string, unknown> };
    w.__tlTest = {
      ...(w.__tlTest ?? {}),
      openProject: (dir: string) => handleOpenProjectDir(dir),
      openTrees: () => openTreesTab(),
      status: () => status,
      category: () => activeCategory,
      projectDir: () => projectDir,
    };
  });

  const breadcrumb = hasProject
    ? [project?.name, activeCategory, activeCollection?.name]
        .filter(Boolean)
        .join(' › ')
    : 'Projects Library';

  /** Name for what is on screen: the saved asset while its params match, else the name the current settings will write. */
  const liveAssetName = assetNameFromParams(normalizeParams(params));
  const displayAssetName =
    activeAsset && activeInfo?.params && clientKey(activeInfo.params) === paramsKeyNow ? activeAsset : liveAssetName;
  useEffect(() => {
    if (topTab !== 'textures' || !api?.textureTree) return;
    let dead = false;
    void api.textureTree().then((t) => { if (!dead) setTexLibRoot(t?.root ?? null); }).catch(() => {});
    return () => { dead = true; };
  }, [topTab, api]);
  const statusPath = collectionDir && activeCategory === 'Rocks'
    ? identityLabel(activeAsset && displayAssetName === activeAsset ? activeAsset : `${displayAssetName} (unsaved)`)
    : activeAsset
      ? identityLabel(activeAsset)
      : collectionDir || projectDir;

  // ——— Floating Textures panel (Rocks) ———
  const canTex = Boolean(activeAsset);
  const applyRockSet = async (setId: string | null) => {
    if (!setId) return void handleClearTextureSet();
    if (!api || !collectionDir || !activeAsset) return;
    try {
      const r = await api.applyTextureSet({ collectionDir, assetName: activeAsset, setId });
      if (!r.ok) throw new Error(r.error ?? 'apply failed');
      await refreshAssets(collectionDir);
      setTextureRevision((n) => n + 1);
      setStatus(`Applied texture set ${r.setName ?? setId}`);
      setTone('idle');
    } catch (e) {
      setStatus(`Texture set failed: ${e instanceof Error ? e.message : String(e)}`);
      setTone('err');
    }
  };
  const rocksSetSpec = slotsFor('Rocks')?.slots[0];
  // Reads the selected asset's textures.json overrides (set / custom maps) and baked maps from listAssets.
  const rocksHasMaps = Boolean(
    activeInfo &&
      (activeInfo.textureOverrides?.setId || activeInfo.albSource !== 'none' || activeInfo.nrmSource !== 'none' || activeInfo.mgaSource !== 'none'),
  );
  const assetInSync = Boolean(activeAsset && displayAssetName === activeAsset);
  // Unsaved = live Rocks settings match no library rock (auto-select below picks a matching card).
  const unsavedNow = Boolean(hasProject && topTab === 'projects' && collectionDir && activeCategory === 'Rocks' && !assets.some((a) => a.params && clientKey(a.params) === paramsKeyNow));
  const statusContext = topTab === 'textures' ? 'Texture Library' : !hasProject ? 'Projects Library' : breadcrumb;
  // Status follows the tab / project / collection: drop the previous message (no stale "Opened ...").
  useEffect(() => {
    setStatus('');
    setTone('idle');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topTab, projectDir, activeCategory, collectionDir]);
  // When the live settings equal a library rock, select its card (Export still writes the next name).
  useEffect(() => {
    if (!collectionDir || activeCategory !== 'Rocks') return;
    // The user just deselected: don't re-select until the live settings change.
    if (suppressAutoSelectKey.current !== null) {
      if (suppressAutoSelectKey.current === paramsKeyNow) return;
      suppressAutoSelectKey.current = null;
    }
    if (activeInfo?.params && clientKey(activeInfo.params) === paramsKeyNow) return;
    const match = assets.find((a) => a.params && clientKey(a.params) === paramsKeyNow);
    if (!match) return;
    setActiveAsset(match.name);
    setSelected(new Set([match.name]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramsKeyNow, assets, collectionDir, activeCategory]);
  const leaveProject = () => {
    if (unsavedNow && !window.confirm('Leave this project? The current rock settings are not saved to the library.')) return;
    handleCloseToLibrary();
  };
  // Wordmark and Projects tab are one action: back to Projects; from an open project bench, to the Projects Library.
  const goProjects = () => {
    if (topTab === 'projects' && hasProject) leaveProject();
    else setTopTab('projects');
  };
  const liveSet = liveSetId ? texSets.find((x) => x.id === liveSetId) ?? null : null;
  /** Live proxy shows the picked set when it is not (yet) what the saved asset carries. */
  const useLiveSet = Boolean(liveSet && (!assetInSync || activeInfo?.textureOverrides?.setId !== liveSetId));
  /** Real name of the texture on the rock on screen (e.g. "Okanagan Gneiss"); null = no named set. */
  const rockTextureName: string | null = useLiveSet
    ? liveSet?.name ?? null
    : activeInfo?.activeSetLabel && !['None', 'Bake', 'Custom'].includes(activeInfo.activeSetLabel)
      ? activeInfo.activeSetLabel
      : activeInfo?.activeSetLabel === 'Bake'
        ? 'Baked textures'
        : activeInfo?.activeSetLabel === 'Custom'
          ? 'Custom maps'
          : null;
  const pickRockSet = (id: string | null) => {
    setLiveSetId(id);
    setLiveSetExplicitBaked(id === null);
    if (activeAsset && assetInSync) {
      void applyRockSet(id);
      return;
    }
    const nm = id ? texSets.find((x) => x.id === id)?.name ?? id : 'Baked (default)';
    setStatus(`Texture: ${nm} on the live rock - saved with Save to library / Export`);
    setTone('idle');
  };
  const rocksSlots: BoundSlot[] = rocksSetSpec
    ? [
        {
          spec: rocksSetSpec,
          setId: liveSetId,
          valueLabel:
            !liveSetId && assetInSync && activeInfo?.activeSetLabel && !['None', 'Bake'].includes(activeInfo.activeSetLabel)
              ? activeInfo.activeSetLabel
              : 'Baked (default)',
          thumbPath: liveSetId ? undefined : assetInSync ? activeInfo?.albPath ?? null : null,
          onPick: pickRockSet,
          disabled: !canGenerate || busy,
          scope: { label: 'Rocks', test: isRockSet, allTest: (x) => !isOverlaySet(x) },
          recentKey: 'rockStudio.recentSets.Rocks',
          subs: !rocksHasMaps || !assetInSync
            ? []
            : [
            { kind: 'alb', label: 'Albedo', path: activeInfo?.albPath ?? null, source: activeInfo?.albSource ?? 'none' },
            { kind: 'nrm', label: 'Normal', path: activeInfo?.nrmPath ?? null, source: activeInfo?.nrmSource ?? 'none' },
            { kind: 'mga', label: 'MGA', path: activeInfo?.mgaPath ?? null, source: activeInfo?.mgaSource ?? 'none' },
          ],
        },
      ]
    : [];
  // --- Preview ground (viewport only; never in export params, files or the bake) ---
  const groundSet = previewGround.setId ? texSets.find((x) => x.id === previewGround.setId) ?? null : null;
  const groundTexPath = previewGround.uploadPath ?? groundSet?.albPath ?? groundSet?.previewPath ?? null;
  const groundSlot: BoundSlot = {
    spec: { id: 'ground', label: 'Ground', accept: 'opaque', maps: ['alb'], emptyLabel: 'None', hint: 'Viewport ground texture - preview only, not exported.' },
    setId: previewGround.setId,
    valueLabel: previewGround.uploadPath ? previewGround.uploadPath.split(/[\\/]/).pop() : 'None',
    thumbPath: previewGround.uploadPath ? previewGround.uploadPath : undefined,
    onPick: (id) => setPreviewGround((g) => ({ ...g, setId: id, uploadPath: null })),
    scope: { label: 'All', test: () => true },
    recentKey: 'rockStudio.recentSets.Ground',
  };
  const groundControl = (
    <span className="ground-control" title="Viewport ground only - not exported">
      <span className="ground-label">Ground</span>
      <SetSwatch slot={groundSlot} sets={texSets} size={22} showName={false} />
      <button
        type="button"
        className="ground-upload"
        title="Use an image file as the preview ground"
        onClick={() => {
          void api
            ?.selectFile({ title: 'Ground texture (preview only)', filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'tga', 'webp'] }] })
            .then((p) => {
              if (p) setPreviewGround((g) => ({ ...g, setId: null, uploadPath: p }));
            });
        }}
      >
        Upload…
      </button>
      {groundTexPath && (
        <label className="ground-tile" title="Texture tile size on the ground plane (real-world metres)">
          <input
            type="range"
            min={0.25}
            max={20}
            step={0.25}
            value={previewGround.tileM}
            onChange={(e) => setPreviewGround((g) => ({ ...g, tileM: Number(e.target.value) }))}
          />
          <span className="ground-tile-value">{previewGround.tileM.toFixed(2)} m</span>
        </label>
      )}
      <label className="ground-grid" title="Show the grid over the preview ground">
        <input type="checkbox" checked={previewGround.showGrid} onChange={(e) => setPreviewGround((g) => ({ ...g, showGrid: e.target.checked }))} /> Grid
      </label>
      <span className="chip ground-not-exported">not exported</span>
    </span>
  );
  /** One preview ground for Rocks and Trees (viewport only; never in params, export, bake or thumbnails). */
  const previewGroundTexture = { path: groundTexPath, tileM: previewGround.tileM, showGrid: previewGround.showGrid };

  const rocksTexPanel =
    activeCategory === 'Rocks' ? (
      <TexturePanel
        category="Rocks"
        startCollapsed
        slots={rocksSlots}
        sets={texSets}
        footer={
          <>
            <SingleMapRows
              albSource={activeInfo?.albSource ?? 'none'}
              nrmSource={activeInfo?.nrmSource ?? 'none'}
              mgaSource={activeInfo?.mgaSource ?? 'none'}
              disabled={!canGenerate}
              busy={busy}
              canTex={canTex}
              onUploadTexture={handleUploadTexture}
              onClearTexture={handleClearTexture}
            />
            <TextureMappingControls mapping={mapping} onMappingChange={handleMappingChange} canTex={canGenerate} />
            <OverlaysPanel stack={overlayStack} onChange={handleOverlayChange} sets={texSets} disabled={!canGenerate} busy={busy} hasExport={Boolean(activeAsset && activeInfo?.hasExport)} onBake={() => void handleBakeNow()} collapsible />
            <div className="btn-row tight">
              <button type="button" disabled={busy} onClick={() => setShowTexturesLibrary(true)} title="Import, rename, move, regenerate or delete texture sets">
                Manage library…
              </button>
            </div>
          </>
        }
      />
    ) : null;

  return (
    <div className="app-shell">
      <header className="topbar">
        <button
          type="button"
          className="brand brand-btn"
          onClick={goProjects}
          title={hasProject && topTab === 'projects' ? 'Projects Library' : 'Projects'}
        >
          <img className="mark" src={brandIconUrl} alt="" draggable={false} />
          Timberline Studio
        </button>
        <nav className="top-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={topTab === 'projects'}
            className={`top-tab${topTab === 'projects' ? ' active' : ''}`}
            onClick={goProjects}
          >
            Projects
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={topTab === 'textures'}
            className={`top-tab${topTab === 'textures' ? ' active' : ''}`}
            onClick={() => {
              setTopTab('textures');
              setTexLibRev((n) => n + 1);
            }}
          >
            Textures
          </button>
        </nav>
        {hasProject ? (
          <TopMenu
            items={[
              { label: 'Projects Library', onSelect: () => leaveProject() },
              { label: 'New Project', onSelect: () => setShowNew(true) },
              { label: 'Add existing\u2026', onSelect: () => void handleAddExisting() },
              { label: 'Scan pack\u2026', onSelect: () => setShowScanPack(true) },
              { label: 'Settings', onSelect: () => openSettings() },
            ]}
          />
        ) : topTab === 'textures' ? (
          // The Projects Library headline owns these actions; only show them here when it is hidden.
          <TopMenu
            items={[
              { label: 'New Project', onSelect: () => setShowNew(true) },
              { label: 'Add existing\u2026', onSelect: () => void handleAddExisting() },
              { label: 'Scan pack\u2026', onSelect: () => setShowScanPack(true) },
              { label: 'Settings', onSelect: () => openSettings() },
            ]}
          />
        ) : null}
        <div className="spacer" />
        <KbdTip onOpen={() => setShowKeys(true)} />
        <button type="button" className="ghost kbd-btn" onClick={() => setShowKeys(true)} title="Keyboard shortcuts (?)" aria-label="Keyboard shortcuts" aria-keyshortcuts="? Control+/">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><rect x="1.5" y="4" width="13" height="8" rx="1.5" /><path d="M4 6.5h1M7 6.5h1M10 6.5h2M4 9.5h8" strokeLinecap="round" /></svg>
        </button>
        {topTab !== 'textures' && (
          <span className="project-name" title={breadcrumb}>
            {breadcrumb}
          </span>
        )}
      </header>
      <ShortcutsOverlay logsEnabled={!!navCategories.find((c) => c.id === 'Logs')?.generative} open={showKeys} onClose={() => setShowKeys(false)} />

      {topTab === 'textures' && (
        <div className="main main-textures">
          <div className="tex-subheader">
          <nav className="top-tabs tex-subtabs" role="tablist" aria-label="Textures view">
            <button
              type="button"
              role="tab"
              aria-selected={texView === 'library'}
              className={`top-tab${texView === 'library' ? ' active' : ''}`}
              onClick={() => setTexView('library')}
            >
              Library
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={texView === 'generator'}
              className={`top-tab${texView === 'generator' ? ' active' : ''}`}
              onClick={() => setTexView('generator')}
            >
              Generator
            </button>
            <button type="button" role="tab" aria-selected={texView === 'biomes'} className={`top-tab${texView === 'biomes' ? ' active' : ''}`} onClick={() => setTexView('biomes')}>Biomes</button>
          </nav>
          </div>
          <div className="tex-view" style={texView === 'generator' ? { display: 'flex', flexDirection: 'column' } : undefined}>
          <div style={{ display: texView === 'generator' ? 'contents' : 'none' }}>
            {biomeGenContext && <div className="biome-generator-context"><span>Generating for {biomeGenContext.collectionName} / {biomeGenContext.slotLabel}. Save &amp; Assign returns the approved result to this slot. Generating alone changes nothing.</span><button type="button" onClick={()=>{setBiomeReturnCollectionId(biomeGenContext.collectionId);setTexView('biomes');setBiomeGenContext(null)}}>Back without assigning</button></div>}
            <PanelErrorBoundary label="Texture generator">
            <TextureGenPanel
              shown={texView === 'generator'}
              collectionDir={collectionDir}
              folder={genFolder}
              initial={genInitial.settings}
              initialName={genInitial.name}
              initialKey={genInitial.key}
              biomeTarget={biomeGenContext}
              onOpenSettings={openSettings}
              libraryRoot={libraryRoot}
              onSaveAndAssign={async (savedSet)=>{
                const target=biomeGenContext;
                if(!target||!api)throw Error('No biome destination is active; the saved texture is retained.');
                const isCurrent=()=>biomeContextRef.current?.requestKey===target.requestKey&&biomeContextRef.current?.slotId===target.slotId;
                await assignBiomeResult(api,target,savedSet.id,isCurrent);
                setTexLibRev(n=>n+1);
                if(isCurrent()){setBiomeReturnCollectionId(target.collectionId);setTexView('biomes');setBiomeGenContext(null)}
                setStatus(`Assigned ${savedSet.name} to ${target.collectionName} / ${target.slotLabel}. No mod files changed.`);setTone('ok');
              }}

              onSaved={(set) => {
                setTexLibRev((n) => n + 1);
                setStatus(biomeGenContext ? `Saved ${set.name}. Use Save & Assign to place it in ${biomeGenContext.slotLabel}; nothing installed.` : `Saved ${set.name} to the texture library`);
                setTone('idle');
              }}
              onAssignAsset={(kind, set) => {
                if (kind === 'rock') {
                  setLiveSetId(set.id);
                  setLiveSetExplicitBaked(false);
                }
                const label = kind === 'rock' ? 'Rock' : kind === 'log' ? 'Log' : 'Stump';
                setStatus(`Saved ${set.name} and assigned it to ${label}. The library file was not copied again.`);
                setTone('ok');
              }}
            />
            </PanelErrorBoundary>
          </div>
          {texView === 'biomes' && <BiomeCollections projectDir={projectDir} initialCollectionId={biomeReturnCollectionId} refreshKey={texLibRev} onStatus={(message,t)=>{setStatus(message);if(t)setTone(t)}} onGenerate={(slot,collection,candidate,affected=[])=>{
            if(slot.scope==='inventory')return;
            const requestKey=genInitial.key+1;
            setBiomeGenContext({collectionId:collection.id,collectionName:collection.name,slotId:slot.id,slotLabel:slot.label,slotRole:slot.role,tileSizeMeters:slotTileSizeMeters(slot),materialTarget:slot.target,sourceMaterialTarget:slot.sourceMaterialTarget??null,requestKey,scope:slot.scope,expectedCandidateSetId:slot.candidateSetId,affectedBiomeIds:affected.map(c=>c.id),affectedBiomeNames:affected.map(c=>c.name),projectDir});
            setBiomeReturnCollectionId(collection.id);
            setGenFolder(candidate?.folder ?? `Biomes/${collection.name.replace(/[<>:"/\\|?*]/g,'_')}`);
            setGenInitial({settings:candidate?.generator??null,name:slot.label,key:requestKey});
            setTexView('generator');
          }}/>}
          {texView === 'library' && (
          <TextureBrowser
            mode="page"
            refreshKey={texLibRev}
            onGenerate={(folder) => {
              setBiomeGenContext(null);
              setGenFolder(folder);
              setTexView('generator');
            }}
            onRegenGenerated={(set) => {
              setBiomeGenContext(null);
              setGenFolder(set.folder ?? '');
              setGenInitial((g) => ({ settings: set.generator ?? null, name: set.name, key: g.key + 1 }));
              setTexView('generator');
            }}
            onStatus={(message, t) => {
              setStatus(message);
              if (t) setTone(t);
            }}
          />
          )}
          </div>
        </div>
      )}
      <div className="tab-pane" style={{ display: topTab === 'projects' ? 'contents' : 'none' }}>

      {!hasProject ? (
        <div className="main main-library">
          <ProjectsLibrary
            libraryRoot={libraryRoot}
            refreshKey={libraryRefresh}
            onOpenProject={handleOpenProjectDir}
            onNewProject={() => setShowNew(true)}
            onAddExisting={handleAddExisting}
            onOpenSettings={() => openSettings()}
            onScanPack={() => setShowScanPack(true)}
            onCount={setProjectCount}
          />
        </div>
      ) : (
        <div className="main main-project">
          {activeCategory === 'Logs' || activeCategory === 'Snags' ? (
            <DeadwoodWorkspace key={activeCategory} kind={activeCategory === 'Snags' ? 'snags' : 'logs'} collectionDir={collectionDir} blenderPath={blenderPaths().blenderPath} sets={texSets} onOpenSettings={() => openSettings('paths')} onStatus={(m,t)=>{setStatus(m);if(t)setTone(t)}} nav={<CollectionNav categories={navCategories} collections={collections} activeCategory={activeCategory} activeCollectionId={activeCollection?.id??null} onSelectCategory={id=>{if(id==='Trees')void openTreesTab();else if(id==='Foliage')void openFoliageTab();else if(projectDir)void selectCategory(projectDir,id)}} onSelectCollection={c=>{void selectCollection(c)}} onNewCollection={()=>setShowNewCollection(true)}/>}/>
          ) : activeCategory === 'Trees' ? (
            <TreeWorkspace
              nav={
                <CollectionNav
                  categories={navCategories}
                  collections={collections}
                  activeCategory={activeCategory}
                  activeCollectionId={activeCollection?.id ?? null}
                  onSelectCategory={(id) => {
                    if (id === 'Trees') void openTreesTab();
                    else if (id === 'Foliage') void openFoliageTab();
                    else if (projectDir) void selectCategory(projectDir, id);
                  }}
                  onSelectCollection={(c) => {
                    void selectCollection(c);
                  }}
                  onNewCollection={() => setShowNewCollection(true)}
                />
              }
              collectionDir={collectionDir}
              blenderPath={blenderPaths().blenderPath}
              groundTexture={previewGroundTexture}
              groundControl={groundControl}
              assets={assets}
              refreshAssets={refreshAssets}
              texSets={texSets}
              collections={collections}
              activeCollection={activeCollection}
              onSwitchCollection={(c) => selectCollection(c)}
              onCreateCollection={async (name) => {
                if (!api || !projectDir || !activeCategory) throw new Error('Open a project first');
                const { collectionDir: cDir, collection } = await api.createCollection({ projectDir, category: activeCategory, name });
                const list = await refreshCollections(projectDir, activeCategory);
                await refreshCategories(projectDir);
                const found = list.find((c) => c.collectionDir === cDir) ?? list.find((c) => c.name === collection.name);
                if (found) await selectCollection(found);
                setStatus(`Created collection ${collection.name}`);
                setTone('idle');
                return found?.collectionDir ?? cDir;
              }}
              onStatus={(message, t) => {
                setStatus(message);
                if (t) setTone(t);
              }}
            />
          ) : activeCategory === 'Foliage' || activeCategory === 'Bushes' ? (
            <FoliageWorkspace
              nav={
                <CollectionNav
                  categories={navCategories}
                  collections={collections}
                  activeCategory={activeCategory}
                  activeCollectionId={activeCollection?.id ?? null}
                  onSelectCategory={(id) => {
                    if (id === 'Trees') void openTreesTab();
                    else if (id === 'Foliage') void openFoliageTab();
                    else if (projectDir) void selectCategory(projectDir, id);
                  }}
                  onSelectCollection={(c) => {
                    void selectCollection(c);
                  }}
                  onNewCollection={() => setShowNewCollection(true)}
                />
              }
              collectionDir={collectionDir}
              blenderPath={blenderPaths().blenderPath}
              groundTexture={previewGroundTexture}
              groundControl={groundControl}
              onOpenSettings={openSettings}
              onStatus={(message, t) => {
                setStatus(message);
                if (t) setTone(t);
              }}
            />
          ) : (
          <>
          <div className="left-stack">
            <CollectionNav
              categories={navCategories}
              collections={collections}
              activeCategory={activeCategory}
              activeCollectionId={activeCollection?.id ?? null}
              onSelectCategory={(id) => {
                if (id === 'Foliage') void openFoliageTab();
                else if (projectDir) void selectCategory(projectDir, id);
              }}
              onSelectCollection={(c) => {
                void selectCollection(c);
              }}
              onNewCollection={() => setShowNewCollection(true)}
            />
            <Controls
              params={params}
              onChange={setParams}
              onGenerate={handleGenerate}
          onSaveProject={() => void handleSaveProjectNow()}
              onExport={(o) => void handleExport(o)}
        existingExportNames={assets.map((a) => a.exportName).filter((n): n is string => Boolean(n))}
              disabled={!canGenerate}
              busy={busy}
              activeAssetName={activeAsset}
              textureRow={
                rocksSlots[0] ? (
                  <div className="texture-row">
                    <div className="section-title" style={{ margin: 0 }}>Texture</div>
                    <SetSwatch slot={rocksSlots[0]} sets={texSets} size={56} />
                  </div>
                ) : null
              }
              albSource={activeInfo?.albSource ?? 'none'}
              nrmSource={activeInfo?.nrmSource ?? 'none'}
              mgaSource={activeInfo?.mgaSource ?? 'none'}
              activeSetLabel={activeInfo?.activeSetLabel ?? 'None'}
              onOpenTexturesLibrary={() => setShowTexturesLibrary(true)}
              onClearTextureSet={() => void handleClearTextureSet()}
              onUploadTexture={handleUploadTexture}
              onClearTexture={handleClearTexture}
              mapping={mapping}
              onMappingChange={handleMappingChange}
              exportOptions={
                <DownscaleControl
                  value={texDownscale}
                  category="Rocks"
                  disabled={!canGenerate || busy}
                  onChange={(next) => {
                    setTexDownscale(next);
                    // Saved per asset: straight to the shown asset while it is in sync, otherwise on Export.
                    if (api?.setExportOptions && collectionDir && activeAsset && assetInSync)
                      void api.setExportOptions({ collectionDir, assetName: activeAsset, options: { downscale: next } });
                  }}
                />
              }
              exportPrefix={effectiveRockPrefix}
              onExportPrefixChange={(p) => void handleExportPrefix(p)}
              nextExportName={nextExportName}
              onPreview={() => void handlePreview()}
              meshExportNote={rockMeshNote}
              onCancelPreview={handleCancelPreview}
              previewRunning={previewRunning}
              previewStatus={
                preview
                  ? previewCurrent
                    ? `Preview current (${preview.quality})${preview.quality === 'full' ? ' — Export will reuse it if the name still matches' : ''}`
                    : 'Preview stale — params changed'
                  : null
              }
              previewFull={previewFull}
              onPreviewFullChange={setPreviewFull}
              existingExportName={openedExportName}
              rockLabel={prettyRockName(displayAssetName, displayAssetName === activeAsset ? (activeInfo as { dedupeBase?: string | null } | undefined)?.dedupeBase : null)}
          logsEnabled={!!navCategories.find((c) => c.id === 'Logs')?.generative}
              updateExisting={updateExisting}
              onUpdateExistingChange={setUpdateExisting}
            />
          </div>
          <Viewport
            overlay={rocksTexPanel}
            activeAssetName={activeAsset}
            textureName={rockTextureName}
            displayName={collectionDir ? (activeAsset && displayAssetName === activeAsset ? activeAsset : `${displayAssetName} (unsaved)`) : null}
            params={params}
            hasExport={previewCurrent ? true : Boolean(activeInfo?.hasExport)}
            lod0Path={previewCurrent ? preview!.lod0Path ?? null : activeInfo?.lod0Path ?? null}
            albPath={useLiveSet ? liveSet!.albPath ?? null : previewCurrent && activeInfo?.albSource !== 'custom' ? preview!.albPath ?? null : activeInfo?.albPath ?? null}
            nrmPath={useLiveSet ? liveSet!.nrmPath ?? null : previewCurrent && activeInfo?.nrmSource !== 'custom' ? preview!.nrmPath ?? null : activeInfo?.nrmPath ?? null}
            mgaPath={useLiveSet ? liveSet!.mgaPath ?? null : previewCurrent && activeInfo?.mgaSource !== 'custom' ? preview!.mgaPath ?? null : activeInfo?.mgaPath ?? null}
            albSource={useLiveSet ? 'custom' : previewCurrent && activeInfo?.albSource !== 'custom' ? 'bake' : activeInfo?.albSource ?? 'none'}
            nrmSource={useLiveSet ? 'custom' : previewCurrent && activeInfo?.nrmSource !== 'custom' ? 'bake' : activeInfo?.nrmSource ?? 'none'}
            mgaSource={useLiveSet ? 'custom' : previewCurrent && activeInfo?.mgaSource !== 'custom' ? 'bake' : activeInfo?.mgaSource ?? 'none'}
            savedParams={
              previewCurrent
                ? normalizeParams(params)
                : activeInfo?.params
                  ? normalizeParams(activeInfo.params)
                  : null
            }
            previewBadge={previewCurrent ? `PREVIEW (not exported · ${preview!.quality})` : null}
            thumbKey={
              activeAsset && !previewCurrent && activeInfo?.params && clientKey(activeInfo.params) === paramsKeyNow
                ? `${activeAsset}|${previewRevision}|${activeInfo.hasExport ? 'x' : 'p'}`
                : null
            }
            onThumb={(png) => {
              if (!api || !collectionDir || !activeAsset) return;
              void api.saveThumb({ collectionDir, assetName: activeAsset, bytes: png }).then(() => setThumbRev((n) => n + 1));
            }}
            previewRevision={previewRevision}
            groundTexture={previewGroundTexture}
            groundControl={groundControl}
            textureRevision={textureRevision}
            mapping={mapping}
            overlays={overlayStack}
            overlayTexPaths={overlayTexPaths}
            onStatus={(message, t) => {
              setStatus(message);
              if (t) setTone(t);
            }}
          />
          <Library
            assets={assets}
            selected={selected}
            onToggleSelect={onToggleSelect}
            onOpen={(name) => { if (!(selected.size === 1 && selected.has(name))) onToggleSelect(name, false); }}
            onBatchExport={handleBatchExport}
            onDeselect={handleDeselect}
            disabled={!canGenerate}
            busy={busy}
            thumbRev={thumbRev}
          />
          </>
          )}
        </div>
      )}

      </div>
      <StatusBar
        projectPath={topTab === 'textures' ? texLibRoot : statusPath}
        message={status}
        tone={tone}
        context={statusContext}
        unsaved={unsavedNow}
        emptyLabel={projectCount == null ? 'No project open' : `${projectCount} project${projectCount === 1 ? '' : 's'}`}
      />

      {showNew && (
        <NewProjectModal
          libraryRoot={libraryRoot}
          onClose={() => setShowNew(false)}
          onCreate={handleNewProject}
        />
      )}
      {showScanPack && <ScanPackModal onClose={() => setShowScanPack(false)} />}
      {showSettings && (
        <SettingsModal
          project={project}
          libraryRoot={libraryRoot ?? defaults?.libraryRoot ?? ''}
          section={settingsSection}
          onClose={() => setShowSettings(false)}
          onSaveProject={handleSaveSettings}
          onSaveLibraryRoot={handleSaveLibraryRoot}
        />
      )}
      {showNewCollection && (
        <div
          className="modal-backdrop"
          onClick={() => setShowNewCollection(false)}
        >
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <header>New Collection</header>
            <div className="body">
              <label className="field">
                <div className="label-row">
                  <span>
                    Name under {activeCategory ?? 'category'}
                  </span>
                </div>
                <input
                  type="text"
                  value={newCollectionName}
                  onChange={(e) => setNewCollectionName(e.target.value)}
                  autoFocus
                  placeholder="Main"
                />
              </label>
              <p className="hint">
                Folder slug uses letters, numbers, _ and - (spaces → _).
                Display name keeps spaces.
              </p>
            </div>
            <footer>
              <button
                type="button"
                onClick={() => setShowNewCollection(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => void handleCreateCollection()}
              >
                Create
              </button>
            </footer>
          </div>
        </div>
      )}
      {showTexturesLibrary && (
        <TexturesLibrary
          open={showTexturesLibrary}
          onClose={() => setShowTexturesLibrary(false)}
          collectionDir={collectionDir}
          assetName={activeAsset}
          activeSetLabel={activeInfo?.activeSetLabel}
          activeSetId={activeInfo?.textureOverrides?.setId ?? null}
          disabled={!canGenerate}
          busy={busy}
          onApplied={() => {
            if (collectionDir) void refreshAssets(collectionDir);
            setTextureRevision((n) => n + 1);
          }}
          onStatus={(message, t) => {
            setStatus(message);
            if (t) setTone(t);
          }}
        />
      )}

    </div>
  );
}

/** Join path segments with backslash for Windows display/IPC defaults. */
function pathJoin(root: string, ...parts: string[]) {
  const sep = root.includes('/') && !root.includes('\\') ? '/' : '\\';
  return [root.replace(/[\\/]+$/, ''), ...parts].join(sep);
}
