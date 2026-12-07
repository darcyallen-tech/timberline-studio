import { TREE_LAYER_SURFACES } from '../lib/treeLayerSurfacePresets';
import { useEffect, useMemo, useState } from 'react';
import CollapsibleSection from './CollapsibleSection';
import FineSlider from './FineSlider';
import type { AlphaChecks, GroundExportResult, GroundSlotInfo, SeamResult, TexgenImage, TexgenMaps, TexgenStatus } from '../lib/texgenTypes';

/**
 * Texture generator (docs/TEXTURE_GEN_PLAN.md): SD1.5 fp16 with circular padding, seam check + Make tileable,
 * derived maps with height (MGA_H), ground slot-pack export, alpha cleanup for grass/foliage cards.
 * Prompts follow SD15-Texture-Foliage-Prompting-Guide (tag style, subject first, < 75 CLIP tokens, NEG-T).
 */
// Night Steel tokens only
const T = {
  navy: 'var(--accent)', mist: 'var(--accent)', well: 'var(--bg-well)', panel: 'var(--bg-panel)', hairline: 'var(--border)', hairlineStrong: 'var(--border-strong)',
  coolMist: 'var(--text)', ash: 'var(--text-muted)', sap: 'var(--moss)', sapLight: 'var(--moss)', oxide: 'var(--danger-fill)', oxideLight: 'var(--danger)', brass: 'var(--warn)',
};
const CAMERA = 'seamless tileable texture, top-down orthographic view, flat even lighting, no shadows, high detail, sharp focus, photographic texture';
const NEG_T = 'perspective, horizon, sky, vanishing point, depth of field, blur, shadows, harsh light, specular highlights, vignette, border, frame, text, watermark, logo, signature, people, objects, centered composition, seam, lowres, jpeg artifacts';
type Preset = { label: string; subject: string; negExtra: string; scale: number; tint: string; tintAmount: number; roughness: number; variation: number };
const PRESETS: Record<string, Preset> = {
  ground: { label: 'Ground', subject: 'dark forest soil, humus, scattered conifer needles, small twigs', negExtra: '', scale: 1, tint: '#6a5a44', tintAmount: 0, roughness: 0.85, variation: 0.6 },
  sand: { label: 'Beach sand', subject: 'fine beach sand, pale grey tan, small shell fragments, faint wind ripples, uniform distribution', negExtra: 'water, footprints', scale: 1, tint: '#c8b48c', tintAmount: 0, roughness: 0.8, variation: 0.4 },
  cobble: { label: 'Cobble', subject: 'rounded granite cobblestones, grey and brown, tight joints', negExtra: '', scale: 1, tint: '#808080', tintAmount: 0, roughness: 0.7, variation: 0.5 },
  bark: { label: 'Bark', subject: 'conifer bark, deep vertical furrows, thick corky ridges, grey-brown', negExtra: 'tree trunk, branch, leaves', scale: 1, tint: '#6b4a34', tintAmount: 0, roughness: 0.9, variation: 0.5 },
  rock: { label: 'Rock', subject: 'grey granite rock surface, speckled feldspar, fine cracks, lichen patches', negExtra: 'moss', scale: 1, tint: '#7a7a7a', tintAmount: 0, roughness: 0.75, variation: 0.6 },
  ...TREE_LAYER_SURFACES,
  moss: { label: 'Ground moss', subject: 'thick sphagnum moss, cushion moss, damp forest floor', negExtra: 'flowers', scale: 1, tint: '#4a6a30', tintAmount: 0, roughness: 0.9, variation: 0.6 },
};
type Result = { seed: number; albedo: TexgenImage; seam: SeamResult; maps?: TexgenMaps; urls: Record<string, string>; info: string };
const MAP_KEYS = ['albedo', 'normal', 'roughness', 'ao', 'height', 'mga_h'] as const;
const MAP_LABEL: Record<string, string> = { albedo: 'Albedo', normal: 'Normal', roughness: 'Roughness', ao: 'AO', height: 'Height', mga_h: 'MGA+H' };
const newSeed = () => Math.floor(Math.random() * 2 ** 31);
const SLOT_KEY = 'rs.texgen.slot';

type Props = { open: boolean; onClose: () => void; collectionDir: string | null };

export default function TextureGenModal({ open, onClose, collectionDir, libraryRoot = null }: Props & { libraryRoot?: string | null }) {
  const api = window.rockStudio;
  const [status, setStatus] = useState<TexgenStatus | null>(null);
  const [presetKey, setPresetKey] = useState('cobble');
  const [subject, setSubject] = useState(PRESETS.cobble.subject);
  const [negExtra, setNegExtra] = useState(PRESETS.cobble.negExtra);
  const [scale, setScale] = useState(1);
  const [tint, setTint] = useState('#808080');
  const [tintAmount, setTintAmount] = useState(0);
  const [roughness, setRoughness] = useState(0.7);
  const [variation, setVariation] = useState(0.5);
  const [steps, setSteps] = useState(25);
  const [cfg, setCfg] = useState(6.5);
  const [size, setSize] = useState(512);
  const [fast, setFast] = useState(false);
  const [normalStrength, setNormalStrength] = useState(3);
  const [heightContrast, setHeightContrast] = useState(1.2);
  const [fixMode, setFixMode] = useState<'inpaint' | 'blend'>('inpaint');
  const [seed, setSeed] = useState(1);
  const [cur, setCur] = useState<Result | null>(null);
  const [pins, setPins] = useState<Result[]>([]);
  const [groundView, setGroundView] = useState(false);
  const [showSeams, setShowSeams] = useState(true);
  const [mapView, setMapView] = useState<(typeof MAP_KEYS)[number]>('albedo');
  const [working, setWorking] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [slots, setSlots] = useState<GroundSlotInfo | null>(null);
  const [slot, setSlot] = useState<string>(() => localStorage.getItem(SLOT_KEY) ?? '');
  const [exportName, setExportName] = useState('rs_ground_cobble');
  const [overwrite, setOverwrite] = useState(false);
  const [exp, setExp] = useState<GroundExportResult | null>(null);
  // alpha cleanup (grass / foliage cards only)
  const [alphaBg, setAlphaBg] = useState(0.5);
  const [alphaNoise, setAlphaNoise] = useState(0.5);
  const [alphaSoft, setAlphaSoft] = useState(0.5);
  const [alpha, setAlpha] = useState<{ before: string; after: string; checks: AlphaChecks; png: string } | null>(null);
  const [split, setSplit] = useState(0.5);

  const prompt = useMemo(() => `${subject.trim()}, ${CAMERA}`, [subject]);
  const negative = useMemo(() => (negExtra.trim() ? `${NEG_T}, ${negExtra.trim()}` : NEG_T), [negExtra]);

  useEffect(() => {
    if (!open || !api) return;
    void api.texgenStatus().then(setStatus);
    void api.texgenListGroundSlots().then(setSlots);
  }, [open, api]);
  useEffect(() => { if (slot) localStorage.setItem(SLOT_KEY, slot); }, [slot]);

  if (!open) return null;
  const ready = !!status?.ok && !!status.models?.sd15 && !!status.gpu;

  const applyPreset = (k: string) => {
    const p = PRESETS[k];
    setPresetKey(k); setSubject(p.subject); setNegExtra(p.negExtra); setScale(p.scale); setTint(p.tint); setTintAmount(p.tintAmount);
    setRoughness(p.roughness); setVariation(p.variation); setExportName(`rs_ground_${k}`);
  };
  const png = async (f: string) => (await api.texgenReadPng(f)) ?? '';

  async function derive(albedo: TexgenImage, sub: string) {
    const d = await api.texgenRun('derive', { path: albedo.png, sub, strength: normalStrength, heightContrast, roughLevel: roughness });
    if (!d.ok) throw new Error(d.error);
    const urls: Record<string, string> = { albedo: await png(albedo.png) };
    for (const k of MAP_KEYS.slice(1)) urls[k] = await png(d.maps[k as keyof TexgenMaps].png);
    return { maps: d.maps as TexgenMaps, urls };
  }

  async function generate(s: number) {
    setErr(null); setExp(null); setWorking('Generating\u2026');
    try {
      setSeed(s);
      const sub = `v${s}`;
      const g = await api.texgenRun('generate', { sub, name: 'albedo', seed: s, prompt, negative, steps: fast ? 6 : steps, cfg: fast ? 1.5 : cfg, lcm: fast, size, scale, variation, tint, tintAmount, outSize: 1024 });
      if (!g.ok) throw new Error(g.error);
      setWorking('Deriving maps\u2026');
      const d = await derive(g.albedo, sub);
      const warn = g.truncated ? ` | prompt over 75 tokens (${g.promptTokens}/${g.negativeTokens}), tail ignored` : '';
      setCur({ seed: s, albedo: g.albedo, seam: g.seam, ...d, info: `seed ${s} | ${g.steps} steps CFG ${g.cfg} ${g.size}px | ${g.ms} ms | peak VRAM ${g.peakReservedMB} MB${warn}` });
    } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setWorking(null); }
  }

  async function makeTileable() {
    if (!cur) return;
    setErr(null); setWorking('Making tileable\u2026');
    try {
      const sub = `v${cur.seed}_t${Date.now() % 100000}`;
      const t = await api.texgenRun('tileable', { sub, path: cur.albedo.png, mode: fixMode, seed: cur.seed });
      if (!t.ok) throw new Error(t.error);
      const d = await derive(t.albedo, sub);
      setCur({ seed: cur.seed, albedo: t.albedo, seam: t.seam, ...d, info: `${cur.info} | Make tileable (${fixMode}): ratio ${t.before.ratio} \u2192 ${t.seam.ratio}` });
    } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setWorking(null); }
  }

  async function exportGround() {
    if (!cur?.maps) return;
    setErr(null); setWorking('Exporting\u2026');
    try {
      const r = await api.texgenExportGround({ collectionDir, slot: slot || undefined, name: slot ? undefined : exportName, overwrite,
        maps: { albedo: cur.albedo.rgba, mga_h: cur.maps.mga_h.rgba, normal: cur.maps.normal.rgba }, meta: { preset: presetKey, seed: cur.seed, prompt, negative, scale, tint, tintAmount, roughness, variation, seam: cur.seam } });
      setExp(r);
      if (!r.ok) setErr(r.error ?? 'Export failed');
    } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setWorking(null); }
  }

  async function runAlpha() {
    const f = await api.selectFile({ title: 'Grass / foliage card (PNG)', filters: [{ name: 'Images', extensions: ['png', 'tga', 'jpg'] }] });
    const file = typeof f === 'string' ? f : (f as { path?: string } | null)?.path;
    if (!file) return;
    setErr(null); setWorking('Cleaning alpha\u2026');
    try {
      const r = await api.texgenRun('alpha', { sub: 'alpha', path: file, name: 'card', bg: alphaBg, noise: alphaNoise, softness: alphaSoft });
      if (!r.ok) throw new Error(r.error);
      setAlpha({ before: await png(r.before.png), after: await png(r.image.png), checks: r.checks, png: r.image.png });
    } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setWorking(null); }
  }

  const url = cur?.urls[mapView] ?? '';
  const seamColor = (bad: boolean) => (bad ? T.oxideLight : T.sapLight);
  const tile = 180;
  const checker = `repeating-conic-gradient(${T.hairlineStrong} 0% 25%, ${T.well} 0% 50%) 0 0 / 16px 16px`;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" style={{ width: 'min(1180px, 96vw)', maxHeight: '94vh', display: 'flex', flexDirection: 'column' }} onClick={(e) => e.stopPropagation()}>
        <header>
          <span>Texture generator</span>
          <span className="hint" style={{ marginLeft: 12 }}>
            {status == null ? 'Starting service\u2026' : ready ? `${status.gpu} | torch ${status.torch} | SD1.5 fp16${status.models?.lcm ? ' + LCM' : ''}${status.models?.inpaint ? ' + inpaint' : ''}` : `Service not ready: ${status.error ?? 'models missing'} (${status.dir ?? ''})`}
          </span>
        </header>
        <div className="body" style={{ display: 'grid', gridTemplateColumns: '320px 1fr', gap: 16, overflow: 'auto' }}>
          <div>
            <div className="section-title">Preset</div>
            <div className="btn-row tight" style={{ flexWrap: 'wrap' }}>
              {Object.entries(PRESETS).map(([k, p]) => (
                <button key={k} type="button" className={k === presetKey ? 'primary' : 'ghost'} onClick={() => applyPreset(k)}>{p.label}</button>
              ))}
            </div>
            <div className="field">
              <div className="label-row"><span>Material</span></div>
              <textarea rows={3} value={subject} onChange={(e) => setSubject(e.target.value)} style={{ width: '100%', background: T.well, color: T.coolMist, border: `1px solid ${T.hairline}` }} title="Subject first, tag style. Camera/lighting terms and the NEG-T negative are added automatically." />
            </div>
            {([['Scale', scale, setScale, 0.25, 1, 0.25, 'Feature size: 1 = one generated tile per texture, 0.5 = 2x2 repeats (smaller stones)'],
              ['Tint amount', tintAmount, setTintAmount, 0, 1, 0.05, 'Blend toward the tint colour, keeping luminance detail'],
              ['Roughness', roughness, setRoughness, 0.2, 1, 0.01, 'Base roughness (gloss = 1 - roughness in MGA+H green)'],
              ['Variation', variation, setVariation, 0, 1, 0.05, '0 flattens large-scale brightness/colour drift (fewer visible repeats at 12 m), 1 keeps it']] as const).map(([label, v, set, min, max, step, title]) => (
              <div className="field" key={label} title={title}>
                <div className="label-row"><span>{label}</span></div>
                <FineSlider min={min} max={max} step={step} value={v} ariaLabel={label} onChange={(e) => (set as (n: number) => void)(Number(e.target.value))} />
              </div>
            ))}
            <div className="field"><div className="label-row"><span>Tint</span></div><input type="color" value={tint} onChange={(e) => setTint(e.target.value)} /></div>
            <CollapsibleSection id="texgen.advanced" title="Advanced">
              <div className="field"><div className="label-row"><span>Negative (added to NEG-T)</span></div><input value={negExtra} onChange={(e) => setNegExtra(e.target.value)} style={{ width: '100%' }} /></div>
              <div className="field"><div className="label-row"><span>Steps (DPM++ 2M Karras)</span></div><FineSlider min={20} max={30} step={1} fixedStep value={steps} onChange={(e) => setSteps(Number(e.target.value))} /></div>
              <div className="field"><div className="label-row"><span>CFG</span></div><FineSlider min={5} max={8} step={0.5} fixedStep value={cfg} onChange={(e) => setCfg(Number(e.target.value))} /></div>
              <div className="field"><div className="label-row"><span>Generate size</span></div>
                <select value={size} onChange={(e) => setSize(Number(e.target.value))}><option value={512}>512 (SD1.5 native)</option><option value={768}>768</option></select></div>
              <label className="hint" title="LCM-LoRA, 6 steps CFG 1.5: about 2 s per variation, lower detail"><input type="checkbox" checked={fast} disabled={!status?.models?.lcm} onChange={(e) => setFast(e.target.checked)} /> Fast preview (LCM)</label>
              <div className="field"><div className="label-row"><span>Normal strength</span></div><FineSlider min={0.5} max={8} step={0.1} value={normalStrength} onChange={(e) => setNormalStrength(Number(e.target.value))} /></div>
              <div className="field"><div className="label-row"><span>Height contrast</span></div><FineSlider min={0.2} max={3} step={0.05} value={heightContrast} onChange={(e) => setHeightContrast(Number(e.target.value))} /></div>
              <div className="field"><div className="label-row"><span>Make tileable mode</span></div>
                <select value={fixMode} onChange={(e) => setFixMode(e.target.value as 'inpaint' | 'blend')}><option value="inpaint">Blend + inpaint seams (GPU)</option><option value="blend">Blend only (CPU)</option></select></div>
              <div className="hint" style={{ wordBreak: 'break-word' }}>Prompt: {prompt}</div>
            </CollapsibleSection>
            <div className="btn-row tight" style={{ marginTop: 8 }}>
              <button type="button" className="primary" disabled={!ready || !!working} onClick={() => void generate(newSeed())}>Generate</button>
              <button type="button" disabled={!ready || !!working || !cur} onClick={() => void generate(newSeed())} title="New seed, same settings">Reroll</button>
              <button type="button" disabled={!cur || pins.length >= 6} onClick={() => cur && setPins((p) => [...p.filter((x) => x.albedo.png !== cur.albedo.png), cur])} title="Keep this variation (up to 6)">Pin</button>
            </div>
            {pins.length > 0 && (
              <div className="btn-row tight" style={{ marginTop: 6, flexWrap: 'wrap' }}>
                {pins.map((p) => (
                  <div key={p.albedo.png} style={{ position: 'relative' }}>
                    <img src={p.urls.albedo} width={44} height={44} onClick={() => setCur(p)} title={p.info} style={{ border: `1px solid ${cur?.albedo.png === p.albedo.png ? T.mist : T.hairline}`, cursor: 'pointer', display: 'block' }} />
                    <button type="button" className="ghost" style={{ position: 'absolute', top: -6, right: -6, padding: '0 4px' }} onClick={() => setPins((x) => x.filter((y) => y !== p))} title="Unpin">{'\u00d7'}</button>
                  </div>
                ))}
              </div>
            )}
            <div className="section-title" style={{ marginTop: 12 }}>Export ground</div>
            <div className="field">
              <div className="label-row"><span>Replace slot</span></div>
              <select value={slot} onChange={(e) => setSlot(e.target.value)} style={{ width: '100%' }} title={slots?.materialsDir}>
                <option value="">New name (stub .tmat.lua)</option>
                {(slots?.slots ?? []).map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              {!slot && <input value={exportName} onChange={(e) => setExportName(e.target.value.replace(/[^A-Za-z0-9_]/g, '_'))} style={{ width: '100%', marginTop: 4 }} />}
              <div className="hint">{slots ? `${slots.count ?? slots.slots.length} ground slots (read only) | ` : ''}{collectionDir ? 'to collection exports/' : libraryRoot ? `to ${libraryRoot.replace(/[\\/]$/, '')}${libraryRoot.includes('\\') ? '\\' : '/'}texgen${libraryRoot.includes('\\') ? '\\' : '/'}exports` : 'to the library texgen/exports folder'} | 1024 BC1 / BC3 (height in A) / BC5, 11 mips, detailSize 1 / 12</div>
              <label className="hint"><input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} /> Replace an existing export (old one is moved to .overwritten)</label>
              <button type="button" className="primary" style={{ marginTop: 6 }} disabled={!cur?.maps || !!working} onClick={() => void exportGround()}>Export</button>
              {cur && !cur.seam.ok && <div className="hint" style={{ color: T.brass }}>Seam check fails: Make tileable before exporting.</div>}
            </div>
            {exp && (
              <div className="hint" style={{ color: exp.ok ? T.sapLight : T.oxideLight, wordBreak: 'break-all' }}>
                {exp.ok ? `Exported ${exp.dir}` : exp.error}
                {(exp.verify ?? []).map((v) => <div key={v.suffix} style={{ color: v.ok ? T.sapLight : T.oxideLight }}>{v.suffix} {v.fmt} {v.w}x{v.h} mips {v.mips}</div>)}
                {exp.luaCheck && !exp.luaCheck.ok && exp.luaCheck.items.filter((i) => !i.ok).map((i) => <div key={i.key}>{i.key}: {i.problem}</div>)}
              </div>
            )}
          </div>

          <div>
            <div className="btn-row tight">
              <label className="hint"><input type="checkbox" checked={groundView} onChange={(e) => setGroundView(e.target.checked)} /> Ground patch</label>
              <label className="hint"><input type="checkbox" checked={showSeams} onChange={(e) => setShowSeams(e.target.checked)} /> Seam overlay</label>
              <button type="button" disabled={!cur || !!working} onClick={() => void makeTileable()} title="Blend + inpaint across the wrap edges, then re-check">Make tileable</button>
              {cur && (
                <span className="hint" style={{ color: cur.seam.ok ? T.sapLight : T.oxideLight }} title={JSON.stringify(cur.seam.detail)}>
                  Seam {cur.seam.ok ? 'OK' : 'visible'}: ratio {cur.seam.ratio} | drift dE {cur.seam.detail.vertical.dE}/{cur.seam.detail.horizontal.dE}
                </span>
              )}
              {working && <span className="hint" style={{ color: T.brass }}>{working}</span>}
            </div>
            <div style={{ perspective: groundView ? 700 : undefined, margin: '8px 0', background: T.well, border: `1px solid ${T.hairline}`, height: tile * 3 + 2, overflow: 'hidden', display: 'grid', placeItems: 'center' }}>
              {cur ? (
                <div style={{ position: 'relative', width: tile * 3, height: tile * 3, backgroundImage: `url(${url})`, backgroundSize: groundView ? `${tile / 2}px ${tile / 2}px` : `${tile}px ${tile}px`, imageRendering: 'auto',
                  transform: groundView ? 'rotateX(58deg) scale(1.6)' : undefined, transformOrigin: '50% 70%' }}>
                  {showSeams && !groundView && [1, 2].flatMap((i) => [0, 1, 2].flatMap((r) => [
                    ...cur.seam.segments.vertical.map((bad, j, a) => (
                      <div key={`v${i}${r}${j}`} style={{ position: 'absolute', left: tile * i - 1, top: tile * r + (tile / a.length) * j, width: 2, height: tile / a.length, background: seamColor(bad), opacity: 0.7 }} />
                    )),
                    ...cur.seam.segments.horizontal.map((bad, j, a) => (
                      <div key={`h${i}${r}${j}`} style={{ position: 'absolute', top: tile * i - 1, left: tile * r + (tile / a.length) * j, height: 2, width: tile / a.length, background: seamColor(bad), opacity: 0.7 }} />
                    )),
                  ]))}
                </div>
              ) : (
                <span className="hint">{ready ? 'Pick a preset and Generate.' : 'Waiting for the texgen service.'}</span>
              )}
            </div>
            {cur && <div className="hint">{cur.info}</div>}
            <div className="btn-row tight" style={{ marginTop: 6 }}>
              {MAP_KEYS.map((k) => (
                <div key={k} style={{ textAlign: 'center', cursor: cur ? 'pointer' : 'default' }} onClick={() => cur && setMapView(k)}>
                  <div style={{ width: 84, height: 84, background: cur?.urls[k] ? `url(${cur.urls[k]}) center / cover` : T.well, border: `1px solid ${mapView === k ? T.mist : T.hairline}` }} />
                  <div className="hint">{MAP_LABEL[k]}</div>
                </div>
              ))}
            </div>

            <CollapsibleSection id="texgen.alpha" title="Alpha cleanup (grass / foliage cards only)">
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                {([['Background', alphaBg, setAlphaBg, 'How aggressively the border background colour is keyed'], ['Denoise', alphaNoise, setAlphaNoise, 'Drop specks and fill pinholes'], ['Edge softness', alphaSoft, setAlphaSoft, 'Blur before the TF3 0.5 cut falloff']] as const).map(([label, v, set, title]) => (
                  <div className="field" key={label} title={title}><div className="label-row"><span>{label}</span></div>
                    <FineSlider min={0} max={1} step={0.05} value={v} ariaLabel={label} onChange={(e) => (set as (n: number) => void)(Number(e.target.value))} /></div>
                ))}
              </div>
              <button type="button" disabled={!ready || !!working} onClick={() => void runAlpha()}>Open card and clean{'\u2026'}</button>
              {alpha && (
                <>
                  <div style={{ position: 'relative', width: 384, height: 384, marginTop: 8, background: checker, border: `1px solid ${T.hairline}` }}>
                    <img src={alpha.after} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain' }} />
                    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden', width: `${split * 100}%` }}>
                      <img src={alpha.before} style={{ width: 384, height: 384, objectFit: 'contain' }} />
                    </div>
                    <div style={{ position: 'absolute', top: 0, bottom: 0, left: `${split * 100}%`, width: 2, background: T.mist }} />
                  </div>
                  <input type="range" min={0} max={1} step={0.01} value={split} onChange={(e) => setSplit(Number(e.target.value))} style={{ width: 384 }} aria-label="Before / after" />
                  <div className="hint" style={{ color: alpha.checks.ok ? T.sapLight : T.oxideLight }}>
                    Before | after. Specks {alpha.checks.specks} (removed {alpha.checks.specksRemoved}) | halo {alpha.checks.halo} | colour bleed {alpha.checks.bleedOk ? 'OK' : 'check'} | coverage {alpha.checks.coverage}% | {alpha.png}
                  </div>
                </>
              )}
            </CollapsibleSection>
            {err && <div className="hint" style={{ color: T.oxideLight, wordBreak: 'break-word' }}>{err}</div>}
          </div>
        </div>
        <footer><button type="button" onClick={onClose}>Close</button></footer>
      </div>
    </div>
  );
}
