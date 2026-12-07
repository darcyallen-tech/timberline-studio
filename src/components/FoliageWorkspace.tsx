import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { SettingsSection } from './SettingsModal';
import CollapsibleSection from './CollapsibleSection';
import ExportConfirm from './ExportConfirm';
import FineSlider from './FineSlider';
import BushPanel from './BushPanel';
import GrassViewport from './GrassViewport';
import { GRASS_COLS, GRASS_KIND_LABEL, GRASS_ROWS, effectiveDensity, type GrassCell, type GrassChecks, type GrassElevation, type GrassKind, type GrassLuaCheck, type GrassParams, type GrassSlotInfo } from '../lib/grassTypes';

type Mode = 'grass' | 'bush';
const MODE_KEY = 'rs.foliage.mode';
const PARAMS_KEY = 'rs.grass.params.v1';
const DIST_KEY = 'rs.grass.distance';
// Night Steel tokens
const T = { sapLight: 'var(--moss)', brass: 'var(--warn)', mist: 'var(--accent)', hairline: 'var(--border)', well: 'var(--bg-well)', ash: 'var(--text-muted)' };
const ROW_LABEL = { fresh: 'Fresh', olive: 'Olive', straw: 'Straw' } as const;
const SLOT_KEY = 'rs.grass.slot';
const PRESET_TITLE: Record<string, string> = {
  lush: 'Densest green tufts, tall and short',
  wetland: 'Dense green wetland grass, tall and short tufts',
  meadow: 'Medium density meadow grass',
  dry: 'Short pale straw bunchgrass, greener near the base, never bare',
};

function readJson<V>(key: string): V | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as V | null;
  } catch {
    return null;
  }
}
const randomSeed = () => Math.floor(Math.random() * 1_000_000);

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

function Check({ ok, label, detail, title }: { ok: boolean | null; label: string; detail: string; title?: string }) {
  return (
    <div style={{ display: 'flex', gap: 6, alignItems: 'baseline', fontSize: 12 }} title={title}>
      {ok === null ? (
        <span style={{ color: T.ash, width: 12 }}>·</span>
      ) : ok ? (
        <span style={{ color: T.sapLight, width: 12 }} aria-label="pass">✓</span>
      ) : (
        <span aria-label="fail" style={{ width: 12, display: 'inline-flex', justifyContent: 'center' }}>
          <span style={{ width: 7, height: 7, borderRadius: 4, background: T.brass, display: 'inline-block' }} />
        </span>
      )}
      <span style={{ flex: 'none' }}>{label}</span>
      <span className="hint" style={{ margin: 0, opacity: 0.8 }}>{detail}</span>
    </div>
  );
}

export default function FoliageWorkspace({
  nav,
  collectionDir,
  blenderPath = '',
  groundTexture,
  groundControl,
  onStatus,
  onOpenSettings,
}: {
  nav: ReactNode;
  collectionDir: string | null;
  blenderPath?: string;
  groundTexture?: { path: string | null; tileM: number; showGrid?: boolean } | null;
  groundControl?: ReactNode;
  onStatus: (m: string, tone?: 'ok' | 'err' | 'busy' | 'idle') => void;
  onOpenSettings?: (section: SettingsSection) => void;
}) {
  const api = window.rockStudio;
  const [mode, setModeState] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) === 'bush' ? 'bush' : 'grass'));
  const setMode = (m: Mode) => {
    setModeState(m);
    localStorage.setItem(MODE_KEY, m);
  };
  const [presets, setPresets] = useState<Record<string, GrassParams> | null>(null);
  const [kinds, setKinds] = useState<Record<GrassKind, GrassCell> | null>(null);
  const [params, setParams] = useState<GrassParams | null>(() => readJson<GrassParams>(PARAMS_KEY));
  const [cellIdx, setCellIdx] = useState(0);
  const [atlas, setAtlas] = useState<{ data: Uint8Array; trans: Uint8Array | null; size: number; layout?: 'strip' | 'grid' } | null>(null);
  const [thumb, setThumb] = useState<string | null>(null);
  const [checks, setChecks] = useState<GrassChecks | null>(null);
  const [building, setBuilding] = useState(false);
  const [distance, setDistanceState] = useState<number>(() => Number(localStorage.getItem(DIST_KEY)) || 5);
  const setDistance = (d: number) => {
    setDistanceState(d);
    localStorage.setItem(DIST_KEY, String(d));
  };
  const [exportDraft, setExportDraft] = useState<string | null>(null);
  const [existing, setExisting] = useState<string[]>([]);
  const [exporting, setExporting] = useState(false);
  const [slotInfo, setSlotInfo] = useState<GrassSlotInfo | null>(null);
  const [slot, setSlotState] = useState<string>(() => localStorage.getItem(SLOT_KEY) ?? '');
  const setSlot = (v: string) => {
    setSlotState(v);
    localStorage.setItem(SLOT_KEY, v);
  };
  const [luaCheck, setLuaCheck] = useState<GrassLuaCheck | null>(null);
  useEffect(() => {
    if (!api?.grassListSlots) return;
    void api.grassListSlots().then(setSlotInfo);
  }, [api]);

  useEffect(() => {
    if (!api) return;
    void api.grassPresets().then((r) => {
      setPresets(r.presets);
      setKinds(r.kinds);
      setParams((p) => p ?? structuredClone(r.presets.balsamroot));
    });
  }, [api]);

  useEffect(() => {
    if (params) localStorage.setItem(PARAMS_KEY, JSON.stringify(params));
  }, [params]);

  // Debounced build in electron main (worker thread): atlas for the preview + checks (incl. a full DDS encode/verify).
  const buildKey = params ? JSON.stringify({ t: params.tints, c: params.cells, s: params.seed, g: !!params.tallTufts, l: params.layout ?? 'strip', z: params.sheetSize ?? 1024 }) : '';
  const seq = useRef(0);
  useEffect(() => {
    if (!api || !params) return;
    const mine = ++seq.current;
    setBuilding(true);
    const h = window.setTimeout(() => {
      void api.grassBuild(params).then((r) => {
        if (mine !== seq.current || r.stale) return;
        setBuilding(false);
        if (!r.ok || !r.albedo || !r.size) {
          onStatus(`Grass build failed: ${r.error ?? 'unknown error'}`, 'err');
          return;
        }
        const data = new Uint8Array(r.albedo);
        setAtlas({ data, trans: r.translucency ? new Uint8Array(r.translucency) : null, size: r.size, layout: r.checks?.layout ?? 'strip' });
        setChecks(r.checks ?? null);
        const c = document.createElement('canvas');
        c.width = c.height = r.size;
        const g = c.getContext('2d');
        if (g) {
          g.putImageData(new ImageData(new Uint8ClampedArray(data), r.size, r.size), 0, 0);
          setThumb(c.toDataURL('image/png'));
        }
      });
    }, 300);
    return () => window.clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, buildKey]);

  const refreshExisting = async () => {
    if (!api || !collectionDir) return setExisting([]);
    setExisting(await api.grassListExports({ collectionDir }));
  };
  useEffect(() => {
    void refreshExisting();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collectionDir]);

  const set = (patch: Partial<GrassParams>) => setParams((p) => (p ? { ...p, ...patch } : p));
  const setCell = (i: number, patch: Partial<GrassCell>) => setParams((p) => (p ? { ...p, cells: p.cells.map((c, k) => (k === i ? { ...c, ...patch } : c)) } : p));
  const base = params && presets ? presets[params.preset] ?? presets.balsamroot : null;
  const nextName = useMemo(() => {
    if (!params) return null;
    const taken = new Set(existing.map((n) => n.toLowerCase()));
    if (!taken.has(params.name.toLowerCase())) return params.name;
    for (let i = 2; i < 100; i++) {
      const n = `${params.name}_${String(i).padStart(2, '0')}`;
      if (!taken.has(n.toLowerCase())) return n;
    }
    return null;
  }, [params, existing]);

  const handleExport = async (o: { name: string; overwrite: boolean }) => {
    if (!api || !collectionDir || !params) return;
    setExporting(true);
    onStatus(`Exporting grass ${o.name}...`, 'busy');
    try {
      const r = await api.grassExport({ collectionDir, name: o.name, overwrite: o.overwrite, params });
      if (!r.ok) onStatus(r.error ?? 'Grass export failed', 'err');
      else {
        if (r.checks) setChecks(r.checks);
        onStatus(`Exported ${o.name}${o.overwrite ? ' (old folder moved to exports\\.overwritten)' : ''}: ${r.lua}`, 'ok');
      }
    } finally {
      setExporting(false);
      void refreshExisting();
    }
  };

  const slotPack = slot ? `${slot}_pack` : '';
  const slotPackExists = !!slot && existing.some((n) => n.toLowerCase() === slotPack.toLowerCase());
  const handleSlotExport = async () => {
    if (!api || !collectionDir || !params || !slot) return;
    if (slotPackExists && !window.confirm(`${slotPack} already exists in exports. Move it to exports\\.overwritten and export again?`)) return;
    setExporting(true);
    onStatus(`Exporting slot pack ${slot}...`, 'busy');
    try {
      const r = await api.grassExportSlot({ collectionDir, slot, overwrite: slotPackExists, params });
      setLuaCheck(r.luaCheck ?? null);
      if (r.checks) setChecks(r.checks);
      if (!r.ok) onStatus(r.error ?? 'Slot export failed', 'err');
      else onStatus(`Exported ${slot} pack for Modder: ${r.dir}`, 'ok');
    } finally {
      setExporting(false);
      void refreshExisting();
    }
  };
  const cell = params?.cells[cellIdx];
  const cellR = Math.floor(cellIdx / 3), cellC = cellIdx % 3;
  const segBtn = (m: Mode, label: string) => (
    <button key={m} type="button" className={mode === m ? 'primary' : 'ghost'} onClick={() => setMode(m)} aria-pressed={mode === m}>
      {label}
    </button>
  );
  const ddsFiles = checks?.dds?.files ?? [];

  if (mode === 'bush')
    return (
      <BushPanel
        nav={nav}
        modeButtons={
          <div className="btn-row tight" role="group" aria-label="Foliage mode">
            {segBtn('grass', 'Grass layer')}
            {segBtn('bush', 'Bush / plant')}
          </div>
        }
        collectionDir={collectionDir}
        blenderPath={blenderPath}
        groundTexture={groundTexture}
        groundControl={groundControl}
        onStatus={onStatus}
        onOpenSettings={onOpenSettings}
      />
    );

  return (
    <>
      <div className="left-stack">
        {nav}
        <div className="panel">
          <div className="panel-header">Foliage</div>
          <div className="panel-pinned">
            <div className="btn-row tight" role="group" aria-label="Foliage mode">
              {segBtn('grass', 'Grass layer')}
              {segBtn('bush', 'Bush / plant')}
            </div>
            {mode === 'grass' && (
              <>
                <div className="section-title" style={{ marginTop: 8 }}>Preset</div>
                <div className="btn-row tight" style={{ flexWrap: 'wrap', gap: 4 }}>
                  {presets &&
                    Object.values(presets).map((p) => (
                      <button
                        key={p.preset}
                        type="button"
                        className={params?.preset === p.preset ? 'primary' : 'ghost'}
                        style={{ padding: '2px 8px' }}
                        title={PRESET_TITLE[p.preset] ?? p.label}
                        onClick={() => setParams(structuredClone(p))}
                      >
                        {p.label}
                      </button>
                    ))}
                </div>
                {!collectionDir && <p className="hint">Create or pick a collection under Foliage to export.</p>}
              </>
            )}
          </div>
          {!params || !base ? (
            <div className="panel-body">
              <p className="hint">Loading grass presets...</p>
            </div>
          ) : (
            <div className="panel-body">
              <CollapsibleSection id="foliage.grass.clumps" title="Clumps" defaultOpen>
                <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} title="Nothing below the ground line + a root collar, so all 9 tuft bottoms line up">
                  <input type="checkbox" checked={!!params.tallTufts} onChange={(e) => set({ tallTufts: e.target.checked })} />
                  <span>Tall-tuft option (bottoms on one ground line)</span>
                </label>
                {params.layout !== 'grid' && (
                  <>
                    <div style={{ aspectRatio: '1', marginBottom: 4, borderRadius: 6, border: `1px solid ${T.hairline}`, background: T.well, backgroundImage: thumb ? `url(${thumb})` : undefined, backgroundSize: '100% 100%', opacity: building ? 0.7 : 1 }} title="The whole sheet: every TF3 grass card draws all of it (no tiles). Shown upright; the exported files are flipped for TF3." />
                    <p className="hint" style={{ margin: '0 0 6px', opacity: 0.7 }}>One sheet, 9 tufts spread across the width on one ground line. The buttons below edit each tuft (rows = tint, columns = kind).</p>
                  </>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 4, marginBottom: 8 }}>
                  {params.cells.map((c, i) => {
                    const r = Math.floor(i / 3), k = i % 3;
                    return (
                      <button
                        key={i}
                        type="button"
                        onClick={() => setCellIdx(i)}
                        aria-pressed={i === cellIdx}
                        title={`${ROW_LABEL[GRASS_ROWS[r]]} · ${GRASS_KIND_LABEL[c.kind]}`}
                        style={{
                          aspectRatio: '1',
                          padding: 0,
                          background: T.well,
                          backgroundImage: thumb && params.layout === 'grid' ? `url(${thumb})` : undefined,
                          backgroundSize: '300% 300%',
                          backgroundPosition: `${k * 50}% ${r * 50}%`,
                          border: `1px solid ${i === cellIdx ? T.mist : T.hairline}`,
                          borderRadius: 6,
                          opacity: building ? 0.7 : 1,
                        }}
                      />
                    );
                  })}
                </div>
                {cell && kinds && (
                  <>
                    <p className="hint" style={{ margin: '0 0 6px' }}>
                      {params.layout === 'grid' ? `Cell ${cellR + 1},${cellC + 1} · ${ROW_LABEL[GRASS_ROWS[cellR]]} tint · px ${GRASS_COLS[cellC]}-${GRASS_COLS[cellC + 1]}` : `Tuft ${cellIdx + 1} of 9 · ${ROW_LABEL[GRASS_ROWS[cellR]]} tint`}
                    </p>
                    <Row label="Shape">
                      <select value={cell.kind} onChange={(e) => setCell(cellIdx, { ...kinds[e.target.value as GrassKind] })}>
                        {(Object.keys(GRASS_KIND_LABEL) as GrassKind[]).map((k) => (
                          <option key={k} value={k}>
                            {GRASS_KIND_LABEL[k]}
                          </option>
                        ))}
                      </select>
                    </Row>
                    <Row label="Blades">
                      <FineSlider min={5} max={200} step={1} value={cell.blades} defaultValue={base.cells[cellIdx].blades} ariaLabel="Blades" onChange={(e) => setCell(cellIdx, { blades: Number(e.target.value) })} />
                    </Row>
                    <Row label="Spread (lean)">
                      <FineSlider min={0.05} max={1.2} step={0.01} value={cell.spread} defaultValue={base.cells[cellIdx].spread} ariaLabel="Spread" onChange={(e) => setCell(cellIdx, { spread: Number(e.target.value) })} />
                    </Row>
                    <Row label="Height min (of cell)">
                      <FineSlider min={0.05} max={1} step={0.01} value={cell.hMin} defaultValue={base.cells[cellIdx].hMin} ariaLabel="Height min" onChange={(e) => setCell(cellIdx, { hMin: Math.min(Number(e.target.value), cell.hMax) })} />
                    </Row>
                    <Row label="Height max (of cell)">
                      <FineSlider min={0.05} max={1} step={0.01} value={cell.hMax} defaultValue={base.cells[cellIdx].hMax} ariaLabel="Height max" onChange={(e) => setCell(cellIdx, { hMax: Math.max(Number(e.target.value), cell.hMin) })} />
                    </Row>
                    <Row label="Blade width (px)">
                      <FineSlider min={1} max={10} step={0.1} value={cell.wMax} defaultValue={base.cells[cellIdx].wMax} ariaLabel="Blade width" onChange={(e) => { const w = Number(e.target.value); setCell(cellIdx, { wMax: w, wMin: Math.min(cell.wMin, w) }); }} />
                    </Row>
                    <Row label="Base spread (px)">
                      <FineSlider min={0} max={30} step={0.5} value={cell.jitter} defaultValue={base.cells[cellIdx].jitter} ariaLabel="Base spread" onChange={(e) => setCell(cellIdx, { jitter: Number(e.target.value) })} />
                    </Row>
                    <Row label="Seed heads">
                      <FineSlider min={0} max={0.6} step={0.01} value={cell.seedChance} defaultValue={base.cells[cellIdx].seedChance} ariaLabel="Seed heads" onChange={(e) => setCell(cellIdx, { seedChance: Number(e.target.value) })} />
                    </Row>
                    <Row label="Dry tips">
                      <FineSlider min={0} max={1} step={0.01} value={cell.dry} defaultValue={base.cells[cellIdx].dry} ariaLabel="Dry tips" onChange={(e) => setCell(cellIdx, { dry: Number(e.target.value) })} />
                    </Row>
                    <Row label="Balsamroot flowers">
                      <FineSlider min={0} max={0.3} step={0.01} value={cell.flowerChance ?? 0} defaultValue={base.cells[cellIdx].flowerChance ?? 0} ariaLabel="Balsamroot flowers" onChange={(e) => setCell(cellIdx, { flowerChance: Number(e.target.value) })} />
                    </Row>
                    <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} title="Tall tuft: uses the full cell height above the ground line">
                      <input type="checkbox" checked={!!cell.tall} onChange={(e) => setCell(cellIdx, { tall: e.target.checked })} />
                      <span>Tall tuft</span>
                    </label>
                    <div className="btn-row tight">
                      <button type="button" className="ghost" title="Copy this cell's shape to the other two tints in its column" onClick={() => setParams((p) => (p ? { ...p, cells: p.cells.map((c, k) => (k % 3 === cellC ? { ...p.cells[cellIdx] } : c)) } : p))}>
                        Apply to column
                      </button>
                      <button type="button" className="ghost" title="Back to the preset's shape for this cell" onClick={() => setCell(cellIdx, { ...base.cells[cellIdx] })}>
                        Reset cell
                      </button>
                    </div>
                  </>
                )}
              </CollapsibleSection>
              <CollapsibleSection id="foliage.grass.tints" title="Tints" defaultOpen>
                {GRASS_ROWS.map((row) => {
                  const t = params.tints[row];
                  const setT = (patch: Partial<typeof t>) => set({ tints: { ...params.tints, [row]: { ...t, ...patch } } });
                  return (
                    <div key={row} style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6, fontSize: 12 }}>
                      <span style={{ width: 44 }}>{ROW_LABEL[row]}</span>
                      <input type="color" value={t.dark} title={`${ROW_LABEL[row]} base (dark) ${t.dark}`} aria-label={`${ROW_LABEL[row]} base colour`} onChange={(e) => setT({ dark: e.target.value })} style={{ width: 34, height: 24, padding: 0 }} />
                      <input type="color" value={t.light} title={`${ROW_LABEL[row]} tip (light) ${t.light}`} aria-label={`${ROW_LABEL[row]} tip colour`} onChange={(e) => setT({ light: e.target.value })} style={{ width: 34, height: 24, padding: 0 }} />
                      <span className="hint" style={{ margin: 0 }} title="Translucency strength baked into the translucency map">trans</span>
                      <input type="number" min={0} max={1.5} step={0.05} value={t.trans} aria-label={`${ROW_LABEL[row]} translucency`} onChange={(e) => setT({ trans: Math.max(0, Math.min(1.5, Number(e.target.value) || 0)) })} style={{ width: 58 }} />
                    </div>
                  );
                })}
                <div className="btn-row tight">
                  <button type="button" className="ghost" onClick={() => set({ tints: structuredClone(base.tints) })}>
                    Reset tints
                  </button>
                </div>
              </CollapsibleSection>
              <CollapsibleSection id="foliage.grass.size" title="Size and density">
                {(
                  [
                    ['width', 'Width (m)', 0.1, 3, 0.01],
                    ['height', 'Height (m)', 0.1, 3, 0.01],
                    ['density', 'Density (stems / m², 0-16)', 0, 16, 0.1],
                    ['lodDistance', 'LOD distance (m)', 50, 1000, 10],
                  ] as const
                ).map(([k, label, min, max, step]) => (
                  <Row key={k} label={label}>
                    <input
                      type="number"
                      min={min}
                      max={max}
                      step={step}
                      value={params[k]}
                      placeholder={String(base[k])}
                      onChange={(e) => set({ [k]: e.target.value === '' ? base[k] : Math.max(min, Math.min(max, Number(e.target.value))) } as Partial<GrassParams>)}
                    />
                  </Row>
                ))}
                <Row label="Elevation" value={params.elevation ? `density ${effectiveDensity(params)}` : undefined}>
                  <select value={params.elevation ?? ''} onChange={(e) => set({ elevation: (e.target.value || undefined) as GrassElevation | undefined })}>
                    <option value="">Off (density as typed)</option>
                    <option value="valley">Valley (x1.0)</option>
                    <option value="mid">Mid slope (x0.7)</option>
                    <option value="subalpine">Subalpine (x0.45)</option>
                  </select>
                </Row>
                <p className="hint" style={{ opacity: 0.7 }}>Written to the .grass.lua (preset values shown as placeholders). Card width/height are the whole sheet in metres; vanilla TF3 grass is 1.0 x 1.0, density 12, lodDistance 200, and the game adds random rotation and 0.8-1.2 scale. Elevation thins density, never below {params.minDensity ?? 1}.</p>
              </CollapsibleSection>
              <CollapsibleSection id="foliage.grass.checks" title="Checks">
                <Check
                  ok={checks ? checks.bleed.ok && checks.bleed.darkFringe === 0 : null}
                  label="Edge bleed"
                  detail={checks ? `${checks.bleed.texels.toLocaleString()} texels, ${checks.bleed.crossCell} cross-cell, ${checks.bleed.darkFringe ?? '-'} dark fringe` : 'building...'}
                  title="RGB under soft alpha < 128 comes from the nearest visible texel in the same cell"
                />
                <Check
                  ok={checks?.alphaCut ? checks.alphaCut.ok : null}
                  label="Alpha cut 0.5"
                  detail={checks?.alphaCut ? `${checks.alphaCut.cellsPassing}/${checks.alphaCut.cellsNeeded ?? 9} ${checks.layout === 'grid' ? 'cells' : 'width bands'} pass · coverage ${checks.alphaCut.mipCoverage[0]}%` : 'building...'}
                  title={checks?.alphaCut ? `Per cell (decoded BC3 L0): ${checks.alphaCut.cells.map((c) => `${c.pct}%`).join(' ')}\nCoverage by mip 0-5: ${checks.alphaCut.mipCoverage.join(' / ')}%` : undefined}
                />
                <Check
                  ok={checks?.dds ? checks.dds.ok : null}
                  label="DDS mips"
                  detail={checks?.dds ? `${ddsFiles.filter((f) => f.endOk && (f.fullChain ?? f.mips === 10)).length}/${ddsFiles.length} files · ${ddsFiles.map((f) => f.fmt).join('/')} · ${checks.size ?? 512}→1` : 'building...'}
                  title={checks?.dds?.lines.join('\n')}
                />
                <Check
                  ok={checks?.groundLine ? checks.groundLine.ok : null}
                  label="Ground line"
                  detail={checks?.groundLine ? `bottoms ${checks.groundLine.offsets.map((o) => o ?? '-').join(',')} px · spread ${checks.groundLine.spread}px` : 'building...'}
                  title="Lowest visible row (alpha >= 128) up from the bottom of each cell (grid) or each of 9 width bands (strip); all must sit on the ground line"
                />
                <Check
                  ok={checks?.tf3 ? checks.tf3.ok : null}
                  label="TF3 orientation"
                  detail={checks?.tf3 ? `flipped, normal G inverted · roots ${checks.tf3.rootRowFromTop}px from file top · blades fill ${checks.tf3.fillPct}%${checks.tf3.rootBandPct != null ? ` · root band ${checks.tf3.rootBandPct}% opaque` : ''}` : 'building...'}
                  title="Exported DDS/TGA are stored the way TF3 expects (vanilla grass_brown): roots on the file's top edge, normal green inverted. The preview stays upright."
                />
                <Check
                  ok={luaCheck ? luaCheck.ok : null}
                  label="Lua textures"
                  detail={luaCheck ? luaCheck.items.map((i) => (i.ok ? '4' : `${i.key} ${i.problem}`)).filter((x) => x !== '4').join(', ') || '4/4 paths exist in pack' : 'after slot export'}
                  title={luaCheck?.items.map((i) => `${i.key} = ${i.path}`).join('\n')}
                />
                {checks && <p className="hint" style={{ opacity: 0.6, marginTop: 4 }}>Built in {checks.ms} ms ({checks.layout === 'grid' ? 'atlas' : `${checks.size}px sheet`} + 4 DDS + decode verify).</p>}
              </CollapsibleSection>
              <CollapsibleSection id="foliage.grass.slot" title="Replace mod slot">
                <Row label="Existing slot (read from mod)" value={slotInfo ? `${slotInfo.count}/${slotInfo.cap}` : undefined}>
                  <select value={slot} onChange={(e) => setSlot(e.target.value)} disabled={!slotInfo?.slots.length}>
                    <option value="">Choose a grass.lua slot</option>
                    {slotInfo?.slots.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </Row>
                {slotInfo && !slotInfo.ok && <p className="hint">{slotInfo.error}</p>}
                {slotInfo?.overCap && (
                  <p className="hint" style={{ color: T.brass }}>
                    Mod has {slotInfo.count} grass slots, over the {slotInfo.cap} cap. Overwrite only; no new types.
                  </p>
                )}
                <p className="hint" style={{ opacity: 0.7 }} title={slotInfo?.materialsDir}>
                  Writes exports/{slot || '<slot>'}_pack/content/terrain/materials/{slot || '<slot>'}/ for Modder to install. Never writes into the mod folder, never adds a grass type.
                </p>
                <div className="btn-row tight">
                  <button type="button" disabled={!slot || !collectionDir || exporting} onClick={() => void handleSlotExport()} title={collectionDir ? `Overwrite pack for ${slot || 'a slot'}` : 'Pick a collection first'}>
                    {slotPackExists ? 'Re-export slot pack' : 'Export slot pack'}
                  </button>
                  <button type="button" className="ghost" onClick={() => api && void api.grassListSlots().then(setSlotInfo)}>
                    Rescan
                  </button>
                </div>
              </CollapsibleSection>
            </div>
          )}
          <div className="seed-footer action-footer">
            <div className="action-row">
              <input
                type="number"
                className="seed-field"
                aria-label="Seed"
                title="Seed"
                min={0}
                max={1_000_000}
                value={params?.seed ?? 0}
                disabled={mode !== 'grass' || !params}
                onChange={(e) => set({ seed: Math.max(0, Number(e.target.value) || 0) })}
              />
              <button type="button" disabled={mode !== 'grass' || !params} onClick={() => set({ seed: randomSeed() })}>
                Randomize seed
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
                note="Writes exports/<name>/<name>.grass.lua and tex/*.dds + TGA sources (drop the folder into content/terrain/materials/)."
              />
            ) : (
              <button
                type="button"
                disabled={mode !== 'grass' || !collectionDir || !params || exporting}
                onClick={() => setExportDraft(nextName ?? params?.name ?? '')}
                title={collectionDir ? 'Grass layer into exports/<name>' : 'Pick a collection first'}
                className={`action-big${mode === 'grass' && collectionDir && params && !exporting ? ' primary' : ''}`}
              >
                Export{nextName && mode === 'grass' ? ` → ${nextName}` : ''}
              </button>
            )}
          </div>
        </div>
      </div>
      <GrassViewport
        atlas={mode === 'grass' ? atlas : null}
        width={params?.width ?? 0.7}
        height={params?.height ?? 0.55}
        density={params?.density ?? 5}
        lodDistance={params?.lodDistance ?? 300}
        seed={params?.seed ?? 7}
        distance={distance}
        onDistance={setDistance}
        groundTexture={groundTexture}
        groundControl={groundControl}
        onStatus={onStatus}
      />
    </>
  );
}
