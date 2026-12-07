import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SettingsSection } from './SettingsModal';
import CollapsibleSection from './CollapsibleSection';
import ExportConfirm from './ExportConfirm';
import FineSlider from './FineSlider';
import FoliageTexturesPanel from './FoliageTexturesPanel';
import FoliageLibrary from './FoliageLibrary';
import { activeTextures, readLocal, writeLocal, type FoliageTextures } from '../lib/foliageTextures';
import TreeViewport from './TreeViewport';
import { defaultModel, suggestedModel, type TexgenModelList } from '../lib/texgenModels';
import type { BushLibraryEntry, BushParams, BushPreset, FoliagePresetRecord, TreeCheck, TreeManifest } from '../types/api';
import { DEFAULT_CAT, FOLIAGE_CATS, catOf, filteredChips, pickForCat, readCatMemory, remember, selectionLine, tabCounts, type CatMemory, type FoliageCat, type FoliageChip } from '../lib/foliageCatalog';
import type { BushProxyInput } from '../lib/bushProxy';

/**
 * Foliage tab > Bush / plant (0.1.11): salmonberry + fireweed hero presets.
 * 0.1.28: Textures docked in a right-hand column (model stays visible); 'Current' atlas re-read per build.
 * 0.1.27: species search + category tabs with counts + 'Show coming soon' toggle; Textures in their own floating panel over the
 *         viewport (like Rocks / Trees); instant proxy until a Preview / Export of the same params exists.
 * 0.1.25: chips without rig badges (rig name in the tooltip, 'Coming soon' dimmed); Export = filled primary, Preview = outline;
 *   collapsible checks row; Textures panel shows only the selected species' own last build.
 * 0.1.19 (P1): category / species / generic chips from presets/foliage/*.json (stubs = 'soon', not selectable).
 * 0.1.20 (P2): R3 upright woody shrubs are selectable (procedural leaf atlas; card generation comes with P5).
 * 0.1.21 (P3): R6 mats and R7 tussocks (grass clumps as plant models, horsetail rods, cattail) are selectable; procedural too.
 * 0.1.22 (P4): R4 broadleaf rosettes (Oregon grape, skunk cabbage, balsamroot, prickly pear) and R5 fern fountains are selectable; procedural too.
 * 0.1.23 (P5): Textures section (leaf/card atlas + bark/stem): built-in, Textures Library set or own image, HSV retint; per preset + per project.
 * Preview = real Blender export (tree_exporter/export_bush.py) into a temp folder, shown in the Trees viewport
 * (same pack layout: one FBX per LOD, |PN canes/stems, |TN cards, 6-tri LOD2). Export writes exports/<name>/.
 */
const PARAMS_KEY = 'rs.bush.params';
const MODEL_KEY = 'rs.bush.model';
const SOON_KEY = 'rs.bush.showSoon';   // 0.1.27
const CAT_KEY = 'rs.bush.cat';            // 0.1.19: selected category chip
const CAT_MEM_KEY = 'rs.bush.catPick';    // 0.1.19: last-picked species per category

const PROMPT: Record<string, string> = {
  salmonberry: 'salmonberry leaf spray, three-part serrated bright green leaves on a thin prickly cane tip, isolated on plain grey background, botanical cutout, even light',
  fireweed: 'fireweed flower spike, pale buds at the tip, dense band of open violet-pink magenta flowers, narrow willow leaves below, isolated on plain grey background, botanical cutout',
};

function Row({ label, value, children }: { label: string; value?: string; children: ReactNode }) {
  return (
    <label className="field">
      <div className="label-row">
        <span>{label}</span>
        {value != null && <span className="value">{value}</span>}
      </div>
      {children}
    </label>
  );
}
const randomSeed = () => Math.floor(Math.random() * 100000);
function readParams(): BushParams | null {
  try {
    const p = JSON.parse(localStorage.getItem(PARAMS_KEY) || 'null');
    return p && typeof p.preset === 'string' && p.preset ? p : null;   // 0.1.20: unknown ids fall back once presets load
  } catch {
    return null;
  }
}

type Shown = { packDir: string; manifest: TreeManifest | null; checks: TreeCheck[] | null; preview: boolean; /** 0.1.27: params the build was made from (proxy shows when they differ). */ key?: string; /** 0.1.28: unique per build (re-reads texture thumbs rewritten in place). */ rev?: number };

export default function BushPanel({
  nav,
  modeButtons,
  collectionDir,
  blenderPath,
  groundTexture,
  groundControl,
  onStatus,
  onOpenSettings,
}: {
  nav: ReactNode;
  modeButtons: ReactNode;
  collectionDir: string | null;
  blenderPath: string;
  groundTexture?: { path: string | null; tileM: number; showGrid?: boolean } | null;
  groundControl?: ReactNode;
  onStatus: (m: string, tone?: 'ok' | 'err' | 'busy' | 'idle') => void;
  onOpenSettings?: (section: SettingsSection) => void;
}) {
  const api = window.rockStudio;
  const [presets, setPresets] = useState<Record<BushPreset, BushParams> | null>(null);
  const [refs, setRefs] = useState<Record<string, string>>({});
  // 0.1.58: reference images the exporter cannot find (Preview/Export off, proxy labelled untextured) + the last failed build
  const [missingRefs, setMissingRefs] = useState<Record<string, string[]>>({});
  const [buildErr, setBuildErr] = useState<{ key: string; msg: string } | null>(null);
  const [params, setParamsState] = useState<BushParams | null>(readParams);
  const setParams = (p: BushParams) => {
    setParamsState(p);
    localStorage.setItem(PARAMS_KEY, JSON.stringify(p));
  };
  const set = (patch: Partial<BushParams>) => params && setParams({ ...params, ...patch });
  const [running, setRunning] = useState<{ elapsed: number; line: string } | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [models, setModels] = useState<TexgenModelList | null>(null);
  const [model, setModelState] = useState<string>(() => localStorage.getItem(MODEL_KEY) || '');
  const setModel = (m: string) => {
    setModelState(m);
    localStorage.setItem(MODEL_KEY, m);
  };
  const [genBusy, setGenBusy] = useState(false);
  const [exportDraft, setExportDraft] = useState<string | null>(null);
  const [existing, setExisting] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  const [library, setLibrary] = useState<BushLibraryEntry[]>([]);
  const [openedName, setOpenedName] = useState<string | null>(null);
  const [libraryRev, setLibraryRev] = useState(0);
  const [loadingExport, setLoadingExport] = useState(false);
  const openRequest = useRef(0);
  const currentCollection = useRef(collectionDir);currentCollection.current=collectionDir;
  const clearOpened = () => {openRequest.current++;setOpenedName(null);setLoadingExport(false);};
  useEffect(()=>{clearOpened();setLoadingExport(false);setExportDraft(null);setShown(null);setLibrary([]);setExisting([]);},[collectionDir]);
  const [catalog, setCatalog] = useState<FoliagePresetRecord[]>([]);
  const [cat, setCatState] = useState<FoliageCat | 'all'>(() => { const v = localStorage.getItem(CAT_KEY); return v === 'all' || FOLIAGE_CATS.some((c) => c.id === v) ? (v as FoliageCat | 'all') : DEFAULT_CAT; });
  const [query, setQuery] = useState('');
  const [showSoon, setShowSoon] = useState(() => localStorage.getItem(SOON_KEY) === '1');
  const [catMem, setCatMem] = useState<CatMemory>(() => readCatMemory(localStorage.getItem(CAT_MEM_KEY)));
  // 0.1.23 (P5): texture overrides for the selected preset (project file wins over this PC's copy)
  const [tex, setTexState] = useState<FoliageTextures>({});
  const [projTex, setProjTex] = useState<Record<string, FoliageTextures>>({});
  const [texSavedAt, setTexSavedAt] = useState<string | null>(null);
  useEffect(() => {
    if (!api?.bushTexLoad || !collectionDir) return setProjTex({});
    let cancelled=false;
    void api.bushTexLoad({ collectionDir }).then(v=>{if(!cancelled)setProjTex(v)}).catch(() => {if(!cancelled)setProjTex({})});
    return ()=>{cancelled=true;};
  }, [api, collectionDir]);
  const texPreset = params?.preset ?? null;
  useEffect(() => {
    if (!texPreset || openedName) return;
    setTexState(projTex[texPreset] ?? readLocal(texPreset));
  }, [texPreset, projTex]);
  const setTex = (t: FoliageTextures) => {
    setTexState(t);
    if (!texPreset) return;
    if (openedName) return; // Editing a saved export must not change species/project defaults.
    writeLocal(texPreset, t);
    if (api?.bushTexSave && collectionDir) {
      void api.bushTexSave({ collectionDir, preset: texPreset, textures: activeTextures(t) }).then((r) => {
        if (r.ok) setTexSavedAt(r.path ?? null);
        else onStatus(r.error ?? 'Could not save project textures', 'err');
      });
    }
  };
  const withTex = (p: BushParams): BushParams => {
    const a = activeTextures(tex);
    const { textures: _drop, ...rest } = p;
    return a ? { ...rest, textures: a } : rest;   // nothing overridden -> no textures key (byte-identical default export)
  };

  useEffect(() => {
    if (!api?.bushPresets) return;
    void api.bushPresets({}).then((r) => {
      setPresets(r.presets);
      setRefs(r.refs ?? {});
      setMissingRefs(r.missingRefs ?? {});
      setCatalog(r.catalog ?? []);
      setParamsState((p) => (p && r.presets[p.preset] ? p : structuredClone(r.presets.salmonberry)));   // 0.1.20: drop a remembered id that is no longer exportable
    });
    void api.texgenRun('models', {}).then((l) => {
      if (!l?.ok) return;
      setModels(l);
      setModelState((m) => (m && l.models.some((x) => x.id === m && x.installed) ? m : defaultModel(l, 'foliage')));
    }).catch(() => undefined);
  }, [api]);
  const refreshExisting = async () => {
    if (!api || !collectionDir) {setExisting([]);setLibrary([]);return;}
    const dir = collectionDir;
    const [names, entries] = await Promise.all([api.bushListExports({ collectionDir: dir }),api.bushListAssets({collectionDir:dir})]);
    if(currentCollection.current !== dir) return;
    setExisting(names);setLibrary(entries);setLibraryRev(n=>n+1);
  };
  useEffect(() => {
    void refreshExisting().catch(e=>onStatus(`Library could not refresh: ${String(e)}`,'err'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collectionDir]);

  const openExport = async (name: string) => {
    if(!api || !collectionDir || running || exporting) return;
    const request=++openRequest.current, dir=collectionDir;
    setLoadingExport(true);
    try {
      const entry=await api.bushReadExport({collectionDir:dir,name});
      if(request!==openRequest.current||currentCollection.current!==dir)return;
      if(!entry.ok||!entry.params||!presets?.[entry.params.preset]) throw new Error(entry.error||'Saved settings are unavailable');
      setOpenedName(entry.name);setParams(structuredClone(entry.params));setTexState(structuredClone(entry.params.textures||{}));
      setShown(entry.hasExport?{packDir:entry.packDir,manifest:entry.manifest,checks:entry.checks,preview:false,key:JSON.stringify((()=>{const {textures,...rest}=entry.params!;const t=activeTextures(textures);return t?{...rest,textures:t}:rest})()),rev:Date.now()}:null);
      setBuildErr(null);onStatus(`Opened ${name}${entry.hasExport?'':' — previous export incomplete; ready to rebuild'}`,'ok');
    }catch(e){if(request===openRequest.current)onStatus(e instanceof Error?e.message:String(e),'err');}
    finally{if(request===openRequest.current)setLoadingExport(false);}
  };
  const preset = params?.preset ?? 'salmonberry';
  const base = presets?.[preset];
  const rig = catalog.find((r) => r.id === preset)?.rig;
  const isRosette = rig === 'broadleaf_rosette' || rig === 'fern_fountain';   // 0.1.22 (P4): R4 / R5
  const isGround = rig === 'mat' || rig === 'tussock' || isRosette;   // 0.1.21 (P3): R6 / R7 ground plants; 0.1.22: + R4 / R5
  const isR3 = rig === 'upright_woody_shrub' || isGround || Boolean((base as unknown as { crown?: unknown } | undefined)?.crown);   // 0.1.20 (P2): procedural-card rigs share the R3 panel; 0.1.58: + R3-generated cane mounds (blackberry, berry bush)
  const refMissing = missingRefs[preset];
  const suggested = suggestedModel(models, 'foliage');
  const nextName = useMemo(() => {
    const rec = catalog?.find((r) => r.id === preset);
    const stem = rec ? rec.display_name.replace(/[^A-Za-z0-9]+/g, '') : preset === 'salmonberry' ? 'Salmonberry' : 'Fireweed';
    const taken = new Set(existing.map((n) => n.toLowerCase()));
    for (let i = 1; i < 100; i++) {
      const n = `${stem}_${String(i).padStart(2, '0')}`;
      if (!taken.has(n.toLowerCase())) return n;
    }
    return `${stem}_${Date.now()}`;
  }, [existing, preset, catalog]);

  const runPreview = async () => {
    if (!api || !params || running || exporting || loadingExport) return;
    if (!blenderPath) return onStatus('Set the Blender path in Settings first', 'err');
    if (refMissing?.length) return onStatus(`Reference image missing: ${refMissing[0]}`, 'err');
    setRunning({ elapsed: 0, line: 'Starting Blender…' });
    onStatus(`Previewing ${preset} (temp folder)…`, 'busy');
    const off = api.onBushProgress((d) => setRunning({ elapsed: d.elapsed, line: d.line }));
    try {
      const runKey = JSON.stringify(withTex(params));
      const r = await api.bushPreview({ blenderPath, params: withTex(params) });
      if (r.exportOk && r.packDir) {
        setShown({ packDir: r.packDir, manifest: r.manifest ?? null, checks: r.checks ?? null, preview: true, key: runKey, rev: Date.now() });
        setBuildErr(null);
        const t = r.manifest?.tris as Record<string, number> | undefined;
        onStatus(`${preset} preview: LOD0 ${t?.lod0 ?? '?'} · LOD1 ${t?.lod1 ?? '?'} · LOD2 ${t?.lod2 ?? '?'} tris${r.ok ? '' : ' — a check failed'}`, r.ok ? 'ok' : 'err');
      } else {
        setBuildErr({ key: runKey, msg: r.error ?? 'Bush preview failed' });
        onStatus(r.error ?? 'Bush preview failed', 'err');
      }
    } finally {
      off();
      setRunning(null);
    }
  };

  const generateCard = async () => {
    if (!api || !params || genBusy) return;
    if (isR3) return onStatus(isGround ? (isRosette ? 'Rosettes and ferns use procedural cards for now' : 'Mats and tussocks use procedural cards for now') : 'Upright woody shrubs use procedural cards for now', 'idle');
    const ref = refs[preset];
    const m = models?.models.find((x) => x.id === model);
    if (!m?.installed) return onStatus(`${m?.name ?? model} is not installed (Settings > Models)`, 'err');
    setGenBusy(true);
    onStatus(`Generating a ${preset} card with ${m.name}…`, 'busy');
    try {
      const isKlein = m.runner.startsWith('klein') || m.id.startsWith('flux2-klein');
      const sub = `bush_${preset}_${params.seed}`;
      const g = await api.texgenRun('generate', {
        sub, name: 'albedo', seed: params.seed, prompt: PROMPT[preset], steps: 24, cfg: 6, size: 512, scale: 1, outSize: 1024,
        tile: false, foliage: true, retries: 0, keepLoaded: false, model,
        ...(isKlein ? { reference: ref } : { reference: ref, ipaScale: 0.6, silhouette: preset === 'fireweed' ? 'upright_stalk' : 'arching_canes', cnStrength: 0.6 }),
      });
      if (!g.ok || !g.albedo?.png) throw new Error(g.error ?? 'generation failed');
      set({ card_source: g.albedo.png });
      onStatus(`Card generated (seed ${g.seedUsed ?? params.seed}). Preview to see it on the plant.`, 'ok');
    } catch (err) {
      onStatus(`Card generation failed: ${err instanceof Error ? err.message : String(err)}`, 'err');
    } finally {
      setGenBusy(false);
    }
  };

  const handleExport = async (o: { name: string; overwrite: boolean }) => {
    if (!api || !collectionDir || !params || running || exporting || loadingExport) return;
    setExporting(true);
    onStatus(`Exporting ${o.name}…`, 'busy');
    try {
      const runKey = JSON.stringify(withTex(params));
      const dir=collectionDir;
      const r = await api.bushExport({ blenderPath, collectionDir:dir, name: o.name, overwrite: o.overwrite, params: withTex(params) });
      if(currentCollection.current!==dir)return;
      if (r.ok && r.exportOk && r.packDir) {
        setOpenedName(r.name??o.name);
        setShown({ packDir: r.packDir, manifest: r.manifest ?? null, checks: r.checks ?? null, preview: false, key: runKey, rev: Date.now() });
        setBuildErr(null);
      } else setBuildErr({ key: runKey, msg: r.error ?? 'Export failed' });
      onStatus(r.exportOk ? `Exported ${o.name}: ${r.packDir}${r.ok ? '' : ' (a check failed — see badges)'}` : r.error ?? 'Export failed', r.ok ? 'ok' : 'err');
    } catch(e) {
      onStatus(`Export failed; previous export kept: ${e instanceof Error?e.message:String(e)}`,'err');
    } finally {
      setExporting(false);
      void refreshExisting().catch(e=>onStatus(`Library could not refresh: ${String(e)}`,'err'));
    }
  };

  const exportable = useMemo(() => new Set(Object.keys(presets ?? {})), [presets]);
  const pickChip = (c: FoliageChip, inCat: FoliageCat | 'all') => {
    if (exporting || running || !c.ready || !presets?.[c.id as BushPreset]) return;   // stubs: coming soon, never selectable
    clearOpened();setLoadingExport(false);
    setParams(structuredClone(presets[c.id as BushPreset]));
    const m = remember(catMem, inCat === 'all' ? (catOf(catalog, c.id) ?? DEFAULT_CAT) : inCat, c.id);
    setCatMem(m);
    localStorage.setItem(CAT_MEM_KEY, JSON.stringify(m));
  };
  const pickCat = (c: FoliageCat | 'all') => {
    if(exporting || running)return;
    setCatState(c);
    setQuery('');
    localStorage.setItem(CAT_KEY, c);
    if (c === 'all') return;   // "All" only widens the list; it never changes the selection
    const id = pickForCat(catalog, c, catMem, exportable);
    if (id && id !== preset && presets?.[id as BushPreset]) { clearOpened();setParams(structuredClone(presets[id as BushPreset])); }
  };
  const chipBtn = (c: FoliageChip, inCat: FoliageCat | 'all', muted = false) => (
    <span key={c.id} title={c.ready ? `${c.label} · ${c.rigLabel}` : 'Coming soon'}>
      <button
        type="button"
        className={c.ready && preset === c.id ? 'primary' : 'ghost'}
        disabled={!c.ready || exporting || !!running}
        aria-disabled={!c.ready || exporting || !!running}
        style={{ opacity: c.ready ? (muted ? 0.8 : 1) : 0.4, padding: '1px 8px', fontSize: 11, borderRadius: 12, cursor: c.ready ? 'pointer' : 'default', display: 'inline-flex', alignItems: 'center', gap: 4 }}
        onClick={() => pickChip(c, inCat)}
      >
        {c.label}
      </button>
    </span>
  );
  const searching = query.trim().length > 0;
  const chips = filteredChips(catalog, { tab: cat, query, showSoon }, exportable);
  const counts = tabCounts(catalog, exportable, query, showSoon);
  const soonCount = catalog.filter((r) => !(r.enabled && r.status === 'ready' && exportable.has(r.id))).length;
  const toggleSoon = (v: boolean) => {
    setShowSoon(v);
    localStorage.setItem(SOON_KEY, v ? '1' : '0');
  };
  // ——— 0.1.27: instant proxy (like Rocks / Trees): shown until a build of the SAME params exists, and again when it goes stale ———
  const paramsKey = params ? JSON.stringify(withTex(params)) : '';
  const [viewMode, setViewMode] = useState<'auto' | 'proxy' | 'mesh'>('auto');
  useEffect(() => setViewMode('auto'), [paramsKey, shown?.packDir]);
  const buildCurrent = Boolean(shown && shown.key === paramsKey);
  const proxyOn = viewMode === 'proxy' || (viewMode === 'auto' && !buildCurrent) || !shown;
  const proxyInput: BushProxyInput | null =
    proxyOn && params && rig
      ? { kind: 'bush', rig, preset, height_m: params.height_m, spread_m: params.spread_m, density: params.density, leaf_droop: params.leaf_droop ?? 0, seed: Math.max(0, Math.round(params.seed)), extra: params as unknown as Record<string, unknown> }
      : null;
  const toggleProxy = shown ? () => setViewMode(proxyOn ? 'mesh' : 'proxy') : null;
  const fmt = (v: number, d = 2) => v.toFixed(d);
  return (
    <>
      <div className="left-stack">
        {nav}
        <div className="panel">
          <div className="panel-header">Foliage</div>
          <div className="panel-pinned">
            {modeButtons}
            <div className="section-title" style={{ marginTop: 8 }}>Species</div>
            {catalog.length === 0 ? (
              /* Fallback (no catalog from bush:presets): the 0.1.18 preset buttons */
              <div className="btn-row tight" style={{ flexWrap: 'wrap', gap: 4 }}>
                {presets &&
                  (Object.keys(presets) as BushPreset[]).map((k) => (
                    <button key={k} type="button" className={preset === k ? 'primary' : 'ghost'} style={{ padding: '2px 8px' }} onClick={() => {clearOpened();setParams(structuredClone(presets[k]));}}>
                      {presets[k].label}
                    </button>
                  ))}
              </div>
            ) : (
              <>
                {/* 0.1.27: search (all categories) · tabs with ready counts · coming-soon toggle. Generic shapes keep their own group. */}
                <input
                  type="search"
                  className="foliage-search"
                  placeholder="Search species, e.g. fern, berry, mat"
                  aria-label="Search species"
                  title="Searches every category by name, plant type and category. Enter picks the first match."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setQuery('');
                    if (e.key === 'Enter') {
                      const first = [...chips.species, ...chips.generic].find((c) => c.ready);
                      if (first) pickChip(first, 'all');
                    }
                  }}
                />
                <div className="foliage-tabs" role="tablist" aria-label="Categories">
                  {([{ id: 'all', label: 'All' }, ...FOLIAGE_CATS] as { id: FoliageCat | 'all'; label: string }[]).map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="tab"
                      aria-selected={!searching && cat === c.id}
                      className={`foliage-tab${!searching && cat === c.id ? ' on' : ''}${counts[c.id] ? '' : ' empty'}`}
                      title={`${c.label}: ${counts[c.id]} ${showSoon ? 'species' : 'ready species'}${searching ? ` matching "${query.trim()}"` : ''}`}
                      onClick={() => pickCat(c.id)}
                    >
                      {c.label}
                      <span className="foliage-tab-n">{counts[c.id]}</span>
                    </button>
                  ))}
                </div>
                {chips.species.length > 0 && (
                  <div className="btn-row tight" style={{ flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                    {chips.species.map((c) => chipBtn(c, searching ? 'all' : cat))}
                  </div>
                )}
                {chips.generic.length > 0 && (
                  <>
                    {chips.species.length > 0 && <div style={{ borderTop: '1px solid var(--border)', margin: '6px 0 4px', opacity: 0.7 }} />}
                    <div className="btn-row tight" style={{ flexWrap: 'wrap', gap: 4 }} aria-label="Generic shapes">
                      {chips.generic.map((c) => chipBtn(c, searching ? 'all' : cat === 'all' ? 'generic' : cat, true))}
                    </div>
                  </>
                )}
                {chips.species.length + chips.generic.length === 0 && (
                  <p className="hint" style={{ margin: '4px 0' }}>
                    No {showSoon ? '' : 'ready '}species match{searching ? ` "${query.trim()}"` : ''}.{' '}
                    {!showSoon && <button type="button" className="link-btn" onClick={() => toggleSoon(true)}>Show coming soon</button>}
                  </p>
                )}
                <label className="foliage-soon" title="Also list species that have no generator yet (dimmed, not selectable)">
                  <input type="checkbox" checked={showSoon} onChange={(e) => toggleSoon(e.target.checked)} />
                  Show coming soon{soonCount ? ` (${soonCount})` : ''}
                </label>
                <p className="hint" style={{ margin: '4px 0' }} title={catOf(catalog, preset) && catOf(catalog, preset) !== cat ? `Selected species is in ${FOLIAGE_CATS.find((x) => x.id === catOf(catalog, preset))?.label}` : undefined}>
                  {selectionLine(catalog, preset, nextName)}
                </p>
              </>
            )}
            {!collectionDir && <p className="hint">Create or pick a collection under Foliage to export.</p>}
            {refMissing?.length ? (
              <p className="hint" role="alert" style={{ color: 'var(--danger)' }} title={refMissing.join('\n')}>
                Reference image missing, so Preview and Export are off for this species (the viewport shows only the untextured proxy): {refMissing.map((f) => f.split(/[\\/]/).pop()).join(', ')}
              </p>
            ) : null}
          </div>
          {!params || !base ? (
            <div className="panel-body">
              <p className="hint">Loading bush presets…</p>
            </div>
          ) : (
            <div className="panel-body">
              <CollapsibleSection id="foliage.bush.shape" title="Shape" defaultOpen>
                <Row label="Height" value={`${fmt(params.height_m)} m`}>
                  <FineSlider min={isGround ? 0.05 : isR3 ? 0.3 : preset === 'fireweed' ? 1 : (base as { head_shape?: string }).head_shape ? 0.15 : 0.8} max={isGround ? 3 : isR3 ? 4 : preset === 'fireweed' ? 2 : (base as { head_shape?: string }).head_shape ? 1.5 : 3} step={0.05} value={params.height_m} defaultValue={base.height_m} ariaLabel="Height" onChange={(e) => set({ height_m: Number(e.target.value) })} />
                </Row>
                <Row label={rig === 'mat' ? 'Mat spread' : rig === 'tussock' ? 'Clump spread' : rig === 'fern_fountain' ? 'Frond spread' : rig === 'broadleaf_rosette' ? 'Rosette spread' : isR3 ? 'Crown spread' : preset === 'fireweed' ? 'Clump spread' : 'Cane patch spread'} value={`${fmt(params.spread_m)} m`}>
                  <FineSlider min={isGround ? 0.1 : isR3 ? 0.2 : 0.05} max={isR3 ? 3 : preset === 'fireweed' ? 0.5 : 1.0} step={0.01} value={params.spread_m} defaultValue={base.spread_m} ariaLabel="Spread" onChange={(e) => set({ spread_m: Number(e.target.value) })} />
                </Row>
                <Row label="Density (card count)" value={`${fmt(params.density)}×`}>
                  <FineSlider min={0.5} max={1.6} step={0.05} value={params.density} defaultValue={base.density} ariaLabel="Density" onChange={(e) => set({ density: Number(e.target.value) })} />
                </Row>
                {!isR3 && <Row label="Leaf droop" value={fmt(params.leaf_droop)}>
                  <FineSlider min={0} max={1} step={0.01} value={params.leaf_droop} defaultValue={base.leaf_droop} ariaLabel="Leaf droop" onChange={(e) => set({ leaf_droop: Number(e.target.value) })} />
                </Row>}
              </CollapsibleSection>
              <CollapsibleSection id="foliage.bush.look" title="Season and colour" defaultOpen>
                {isR3 ? (
                  <p className="hint" style={{ opacity: 0.8 }}>Leaf, bark and berry/bloom colours come from the species preset.</p>
                ) : preset === 'salmonberry' ? (
                  <>
                    <Row label="Season">
                      <select value={params.season} onChange={(e) => set({ season: e.target.value as BushParams['season'] })}>
                        <option value="berries">Berries</option>
                        <option value="flowers">Flowers (magenta)</option>
                      </select>
                    </Row>
                    <Row label="Berry colour (one per plant)">
                      <select value={params.berry ?? 'gold'} disabled={params.season === 'flowers'} onChange={(e) => set({ berry: e.target.value as 'gold' | 'ruby' })}>
                        <option value="gold">Gold-orange</option>
                        <option value="ruby">Ruby-red</option>
                      </select>
                    </Row>
                  </>
                ) : (
                  <>
                    <Row label="Season">
                      <select value={params.season} onChange={(e) => set({ season: e.target.value as BushParams['season'] })}>
                        <option value="bloom">Bloom</option>
                        <option value="mid">Mid-season (seed pods / spent flowers below)</option>
                      </select>
                    </Row>
                    <Row label="Flower shift toward violet-pink (preview only)" value={`${Math.round((params.flower_shift ?? 0) * 100)}%`}>
                      <FineSlider min={0} max={0.2} step={0.01} value={params.flower_shift ?? 0} defaultValue={0} ariaLabel="Flower shift" onChange={(e) => set({ flower_shift: Number(e.target.value) })} />
                    </Row>
                    <p className="hint" style={{ opacity: 0.7 }}>Off by default. Exports always use the reference colours.</p>
                  </>
                )}
              </CollapsibleSection>
              <CollapsibleSection id="foliage.bush.cards" title="Cards">
                <p className="hint" style={{ opacity: 0.8 }}>
                  Reference photos, when a content pack provides them, cut the default cards. Without those photos, generate a new {preset === 'fireweed' ? 'spike' : 'leaf-cluster'} card. The preview says when a reference is missing.
                </p>
                <label className="field">
                  <div className="label-row">
                    <span>Model</span>
                    {model === suggested && <span style={{ fontSize: 10, border: '1px solid var(--border)', borderRadius: 3, padding: '0 5px' }}>Suggested</span>}
                  </div>
                  <select value={model} onChange={(e) => setModel(e.target.value)}>
                    {(models?.models ?? []).map((m) => (
                      <option key={m.id} value={m.id} disabled={!m.installed}>
                        {m.name}{m.id === suggested ? ' (suggested)' : ''}{m.installed ? '' : ' (not installed)'}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="settings-jump" onClick={() => onOpenSettings?.('models')}>Settings &gt; Models</button>
                </label>
                <div className="btn-row tight">
                  <button type="button" disabled={genBusy || !models || isR3} title={isR3 ? `Procedural cards for ${isRosette ? 'rosettes and ferns' : isGround ? 'mats and tussocks' : 'upright woody shrubs'} (generator hookup in a later phase)` : undefined} onClick={() => void generateCard()}>
                    {genBusy ? 'Generating…' : 'Generate card'}
                  </button>
                  <button type="button" className="ghost" disabled={!params.card_source} onClick={() => set({ card_source: null })}>
                    Use reference cards
                  </button>
                </div>
                <p className="hint" style={{ opacity: 0.7 }} title={params.card_source ?? ''}>
                  {params.card_source ? `Generated card: ${params.card_source.split(/[\\/]/).pop()}` : 'Using reference cards.'}
                </p>
              </CollapsibleSection>
              {/* 0.1.27: Textures moved to their own floating panel over the viewport (see texPanel). */}
              {shown?.manifest && (
                <CollapsibleSection id="foliage.bush.stats" title="Last build" defaultOpen>
                  <p className="hint" style={{ fontSize: 11 }}>
                    {shown.preview ? 'Preview (temp)' : 'Export'} · {Object.entries((shown.manifest.tris as Record<string, number>) ?? {}).map(([k, v]) => `${k.toUpperCase()} ${v}`).join(' · ')} tris
                    <br />
                    {String((shown.manifest.form as Record<string, unknown> | undefined)?.stems ?? '?')} stems · sink {Number(shown.manifest.sink_m ?? 0).toFixed(3)} m
                  </p>
                </CollapsibleSection>
              )}
            </div>
          )}
          <div className="seed-footer action-footer">
            <div className="action-row">
              <input type="number" className="seed-field" aria-label="Seed" title="Seed" min={0} max={1_000_000} value={params?.seed ?? 0} disabled={!params} onChange={(e) => set({ seed: Math.max(0, Number(e.target.value) || 0) })} />
              <button type="button" disabled={!params} onClick={() => set({ seed: randomSeed() })}>
                Randomize seed
              </button>
            </div>
            <div className="action-row">
              <button type="button" disabled={!params || !!running || exporting || loadingExport || !!refMissing?.length} onClick={() => void runPreview()} className="action-big outline">
                {running ? `Previewing… ${running.elapsed.toFixed(0)} s` : 'Preview'}
              </button>
            </div>
            {exportDraft !== null ? (
              <ExportConfirm
                initialName={exportDraft}
                existingNames={existing}
                nextName={nextName}
                onCancel={() => setExportDraft(null)}
                onConfirm={(o) => {
                  setExportDraft(null);
                  void handleExport(o);
                }}
                note="Writes exports/<name>/: <name>_lod0/1/2.fbx, bark/leaf/impostor TGAs and manifest.json (same layout as trees)."
              />
            ) : (
              <button type="button" disabled={!collectionDir || !params || exporting || loadingExport || !!running || !!refMissing?.length} onClick={() => setExportDraft(openedName ?? nextName)} className="action-big primary" title={collectionDir ? 'Bush pack into exports/<name>' : 'Pick or create a collection under Foliage to export'}>
                {openedName ? `Update export → ${openedName}` : `Export → ${nextName}`}
              </button>
            )}
            {openedName && exportDraft===null && <button type="button" disabled={exporting||!!running||loadingExport} onClick={()=>setExportDraft(nextName)}>Save as new</button>}
          </div>
        </div>
      </div>
      <TreeViewport
        fitToBounds
        dock={params && base ? (
          <div style={{width:320,minWidth:260,display:'flex',flexDirection:'column',minHeight:0,overflow:'hidden'}}>
            <FoliageLibrary entries={library} selected={openedName} revision={libraryRev} disabled={!!running||exporting||loadingExport} onOpen={name=>void openExport(name)} onRefresh={()=>void refreshExisting()} onDeselect={()=>{clearOpened();setLoadingExport(false);}} />
            <details style={{flex:'0 1 auto',maxHeight:'50%',overflow:'auto'}}><summary style={{padding:8,cursor:'pointer'}}>Textures</summary>
                <FoliageTexturesPanel
                  floating
                buildRev={shown ? `${shown.packDir}|${shown.rev ?? ''}` : ''}
                builtBy={shown?.manifest && (shown.manifest.preset == null || shown.manifest.preset === preset) ? String(shown.manifest.exporter ?? '') || null : null}
                  preset={preset}
                  textures={tex}
                  onChange={setTex}
                  packDir={shown?.manifest && (shown.manifest.preset == null || shown.manifest.preset === preset) ? shown.packDir : null}
                  packName={shown?.manifest?.name && (shown.manifest.preset == null || shown.manifest.preset === preset) ? String(shown.manifest.name) : null}   // 0.1.25: only this species' own last build
                  hasBark={!shown?.manifest || !!(shown.manifest.textures as Record<string, unknown> | undefined)?.bark}
                  projectSaved={collectionDir ? texSavedAt ?? `${collectionDir}/foliage_textures.json` : null}
                  disabled={!!running || exporting}
                  onStatus={onStatus}
                />
            </details>
          </div>
        ) : null}
        proxy={proxyInput}
        onToggleProxy={toggleProxy}
        packDir={shown?.packDir ?? null}
        manifest={shown?.manifest ?? null}
        checks={shown?.checks ?? null}
        badge={running ? running.line
          : proxyOn ? (refMissing?.length ? 'Untextured proxy only · reference image missing'
            : buildErr && buildErr.key === paramsKey ? 'Untextured proxy only · last Preview/Export failed'
            : shown && !buildCurrent ? 'Untextured proxy · last build stale (params changed)'
            : 'Untextured instant proxy · not a Blender build')
          : shown && !buildCurrent ? (shown.preview ? 'Preview (stale, params changed)' : 'Export (stale, params changed)') : shown?.preview ? 'Preview' : null}
        onStatus={onStatus}
        groundTexture={groundTexture ?? null}
        groundControl={groundControl}
        collapsibleChecks
      />
    </>
  );
}
