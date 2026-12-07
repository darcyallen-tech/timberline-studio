import { useEffect, useRef, useState } from 'react';
import { explainDownload } from '../../shared/downloadStatus.cjs';
import { defaultModel, fmtGB, loadModelDefaults, saveModelDefaults, suggestedModel, type TexgenModel, type TexgenModelList, type TexgenUseCase } from '../lib/texgenModels';
import { mossRamCheck, MOSS_REWRITER_KEY, normalizeRewriterMode, type RewriterMode } from '../lib/mossModes';
import { useSysStats } from '../lib/sysStats';
import type { ModelDownloadProgress } from '../types/api';

// Night Steel tokens only
const T = { navy: 'var(--accent)', mist: 'var(--accent)', well: 'var(--bg-well)', hairline: 'var(--border)', hairlineStrong: 'var(--border-strong)', coolMist: 'var(--text)', ash: 'var(--text-muted)', sapLight: 'var(--moss)', oxideLight: 'var(--danger)', brass: 'var(--warn)' };
const USE_CASES: TexgenUseCase[] = ['foliage', 'surface'];
const tag = (text: string, color: string) => <span style={{ fontSize: 10, color, border: `1px solid ${T.hairlineStrong}`, borderRadius: 3, padding: '0 5px', marginLeft: 6 }}>{text}</span>;

/** Settings > Models: registry (texgen/models.json) with status, size, VRAM, Download (resumable HF, via the service), Remove (confirmed), per-use-case default. */
export default function ModelsSettings() {
  const api = window.rockStudio;
  const [list, setList] = useState<TexgenModelList | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [defs, setDefs] = useState(loadModelDefaults());
  const [weights, setWeights] = useState<Array<{ id: string; name: string; kind: string; state: string; bytes: number; total: number; pct?: number; licence?: string; notes?: string; verified?: boolean; error?: string | null }>>([]);
  const [weightsDir, setWeightsDir] = useState('');
  const [live, setLive] = useState<Record<string, ModelDownloadProgress & { done?: boolean }>>({});
  const [rowMsg, setRowMsg] = useState<Record<string, string>>({});
  const [weightBusy, setWeightBusy] = useState(false);
  const runningIds = useRef<Set<string>>(new Set());
  const timer = useRef<number | null>(null);
  const refresh = async () => {
    try { const r = await api.texgenRun('models', {}); if (r.ok) { setList(r); setErr(null); } else setErr(r.error ?? 'Model list failed'); return r; } catch (e) { setErr(String((e as Error).message ?? e)); return null; }
  };
  const refreshWeights = async () => {
    if (!api.modelManifest) return;
    try {
      const report = await api.modelManifest();
      if (report?.ok) {
        setWeightsDir(report.modelsDir || '');
        setWeights(report.models || []);
      }
    } catch { /* the texture service list still renders */ }
  };
  useEffect(() => { void refresh(); void refreshWeights(); return () => { if (timer.current) window.clearInterval(timer.current); }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const downloading = !!list?.models.some((m) => m.download?.running || m.loraDownload?.running) || weightBusy;
  const pollWeights = async () => {
    for (const id of [...runningIds.current]) {
      const report = await api.modelDownloadStatus?.(id);
      const progress = report?.progress;
      if (!report?.ok || !progress) continue;
      setLive((cur) => ({ ...cur, [id]: { ...progress, done: report.done } }));
      if (report.done) {
        runningIds.current.delete(id);
        const sentence = explainDownload(progress);
        setRowMsg((cur) => ({ ...cur, [id]: progress.state === 'installed' || progress.state === 'unverified' ? '' : sentence }));
        void refreshWeights();
      }
    }
    if (!runningIds.current.size) setWeightBusy(false);
  };
  useEffect(() => {
    if (downloading && !timer.current) {
      timer.current = window.setInterval(() => {
        void refresh();
        void pollWeights();
      }, 1000);
    }
    if (!downloading && timer.current) {
      window.clearInterval(timer.current);
      timer.current = null;
      window.dispatchEvent(new Event('rs-texgen-models'));
    }
  }, [downloading, list]); // eslint-disable-line react-hooks/exhaustive-deps
  const startWeight = async (id: string) => {
    setRowMsg((cur) => ({ ...cur, [id]: '' }));
    const result = await api.modelDownload?.(id);
    if (!result?.ok) {
      setRowMsg((cur) => ({ ...cur, [id]: explainDownload({ state: result?.state, error: result?.error }) }));
      return;
    }
    if (result.progress) setLive((cur) => ({ ...cur, [id]: { ...result.progress!, done: false } }));
    runningIds.current.add(id);
    setWeightBusy(true);
    void pollWeights();
  };

  const act = async (cmd: 'modelDownload' | 'modelCancel', id: string, part?: string) => {
    setErr(null);
    const r = await api.texgenRun(cmd, part ? { id, part } : { id });
    if (!r.ok) setErr(r.error ?? `${cmd} failed`);
    await refresh();
  };
  const remove = async (id: string) => {
    setConfirmRemove(null); setErr(null);
    const r = await api.texgenRun('modelRemove', { id, confirm: true });
    if (!r.ok) setErr(r.error ?? 'Remove failed');
    await refresh();
    window.dispatchEvent(new Event('rs-texgen-models'));
  };
  const setDefault = (uc: TexgenUseCase, id: string) => { const d = { ...defs, [uc]: id }; setDefs(d); saveModelDefaults(d); };

  const { stats: sys } = useSysStats();
  const [rewriterMode, setRewriterMode] = useState<RewriterMode>(() => {
    try { return normalizeRewriterMode(localStorage.getItem(MOSS_REWRITER_KEY)); } catch { return 'auto'; }
  });
  const chooseRewriter = (value: string) => {
    const next = normalizeRewriterMode(value);
    setRewriterMode(next);
    try { localStorage.setItem(MOSS_REWRITER_KEY, next); } catch { /* ignore */ }
    try { window.dispatchEvent(new Event('rs-texgen-rewriter')); } catch { /* ignore */ }
  };
  const status = (m: TexgenModel) => {
    const d = m.download;
    if (d?.running) return <span style={{ color: T.mist }}>Downloading {d.pct}% ({fmtGB(d.bytes)} of {fmtGB(d.total)})</span>;
    if (m.installed) return <span style={{ color: T.sapLight }}>Installed{m.loaded ? ' (loaded)' : ''} | {fmtGB(m.diskBytes)} on disk</span>;
    if (d?.state === 'error') return <span role="alert" style={{ color: T.oxideLight }}>{explainDownload({ state: 'error', error: d.error })}</span>;
    if (d && ['interrupted', 'cancelled'].includes(d.state)) return <span style={{ color: T.brass }}>Paused at {fmtGB(d.bytes)}: Download resumes</span>;
    return <span style={{ color: T.ash }}>Not installed</span>;
  };

  return (
    <div className="settings-models" data-testid="settings-models">
      <p className="hint">Models (texture generator). Defaults apply to new generations; each generation can still pick a model in the generator. Add models in texgen/models.json.</p>
      <p className="hint">Weight files are not included with the app. Pick a folder under Paths, then download them here. A pinned SHA-256 is checked before a file is kept. Cancel leaves a partial file so the next download resumes.</p>
      {!!api.modelManifest && <p className="settings-model-path">{weightsDir || 'No weights folder yet. Set Downloaded weights folder under Paths.'}</p>}
      {!list && !err && <p className="hint">Loading models…</p>}
      {list && (
        <>
          <div className="settings-defaults">
            {USE_CASES.map((uc) => (
              <label key={uc} className="field">
                <div className="label-row"><span>{list.useCases?.[uc]?.label ?? uc}</span></div>
                <select value={defs[uc] ?? defaultModel(list, uc)} onChange={(e) => setDefault(uc, e.target.value)} aria-label={`Default model for ${uc}`}>
                  {list.models.map((m) => <option key={m.id} value={m.id} disabled={!m.installed}>{m.name}{m.id === suggestedModel(list, uc) ? ' (suggested)' : ''}{m.installed ? '' : ' (not installed)'}</option>)}
                </select>
              </label>
            ))}
          </div>
          <div className="settings-model-grid">
            {list.models.map((m) => {
              const d = m.download;
              const caps = [m.capabilities.reference && (m.capabilities.referenceVia === 'ip-adapter' ? 'reference photo (IP-Adapter)' : m.capabilities.referenceVia === 'prompt-rewriter' ? 'reference photo (Prompt Rewriter)' : 'reference photo'), m.capabilities.tile && 'native tiling', m.capabilities.controlnet && 'silhouettes (ControlNet)'].filter(Boolean).join(', ');
              return (
                <article key={m.id} className="settings-model-card" data-model-id={m.id}>
                  <div className="settings-model-head">
                    <h3>{m.name}</h3>
                    <div className="settings-model-tags">
                      {m.suggestedFor.map((uc) => <span key={uc}>{tag(`Suggested: ${uc}`, T.mist)}</span>)}
                    </div>
                  </div>
                  <p className="hint">{status(m)}</p>
                  {d?.running && (
                    <div className="settings-model-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(d.pct)} aria-label={`Downloading ${m.name}`}>
                      <div style={{ width: `${Math.min(100, d.pct)}%` }} />
                    </div>
                  )}
                  <dl className="settings-model-meta">
                    <div><dt>Download</dt><dd>{m.sizeGB.toFixed(2)} GB</dd></div>
                    <div><dt>VRAM</dt><dd>about {m.vramGB} GB</dd></div>
                    <div><dt>Licence</dt><dd>{m.licence}</dd></div>
                  </dl>
                  {caps && <p className="hint">{caps}</p>}
                  <p className="settings-model-path" title={m.installDir}>{m.externalWeights ? (m.installDir || m.path) : `texgen/${m.path}`}</p>
                  {m.notes && <p className="hint">{m.notes}</p>}
                  {m.runner === 'moss' && (() => {
                    const live = sys?.ram ? mossRamCheck(sys.ram.totalBytes, sys.ram.availableBytes, !!m.loaded) : null;
                    const ram = live ?? (m.ramCheck ? { ...m.ramCheck, ok: m.ramCheck.level !== 'block', loadGB: m.memory?.loadRamGB ?? 22, ceilingPct: m.memory?.ceilingPct ?? 80 } : null);
                    const lora = m.loraDownload;
                    const tone = ram?.level === 'block' ? T.oxideLight : ram?.level === 'warn' ? T.brass : T.ash;
                    return (
                      <div className="settings-model-lora">
                        <div className="label-row" style={{ marginTop: 6 }}><span>Prompt Rewriter</span></div>
                        <select value={rewriterMode} aria-label="Prompt Rewriter mode" onChange={(e) => chooseRewriter(e.target.value)}
                          style={{ background: T.well, color: T.coolMist, border: `1px solid ${T.hairlineStrong}`, borderRadius: 3, padding: '3px 6px' }}>
                          <option value="auto">Auto</option>
                          <option value="gpu">Fast (GPU)</option>
                          <option value="stream">Low VRAM (Layer stream)</option>
                        </select>
                        <p className="hint">Auto keeps the Qwen rewrite on the GPU when about 9 GB is free after the DiT is offloaded. Fast is the GPU-resident KV-cache path. Low VRAM streams one layer at a time. A reference photo uses the same Qwen vision tower and is freed before diffusion.</p>
                        <p className="hint" style={{ color: tone }}>
                          System RAM: {ram ? `${ram.totalGB} GB total, ${ram.availableGB} GB free` : 'checking…'}. MOSS-Image needs {m.memory?.ramTotalMinGB ?? 24}–{m.memory?.ramTotalGB ?? 32} GB total and about {m.memory?.ramFreeGB ?? 24} GB free before a load (about {m.memory?.loadRamGB ?? 22} GB while the DiT is in system RAM, ceiling {m.memory?.ceilingPct ?? 80}%).
                          {ram?.reason ? ` ${ram.reason}` : ''}
                        </p>
                        <p className="hint">8-step DMD LoRA: {m.loraInstalled ? 'installed' : 'not downloaded'} | Apache-2.0 | 8 steps, CFG 1 | lodestones/MOSS-Image-SFT-8-steps-dmd</p>
                        <div className="settings-model-actions">
                          {!m.loraInstalled && !lora?.running && <button type="button" disabled={ram?.level === 'block'} title={ram?.level === 'block' ? ram.reason : 'Download into the configured models folder'} onClick={() => void act('modelDownload', m.id, 'dmd-lora')}>Download 8-step LoRA</button>}
                          {lora?.running && <button type="button" onClick={() => void act('modelCancel', `${m.id}-dmd`)}>Cancel LoRA download</button>}
                          {lora?.state === 'error' && <span className="hint" role="alert" style={{ color: T.oxideLight }}>{explainDownload({ state: 'error', error: lora.error }) || 'The LoRA download did not finish. Try it again.'}</span>}
                        </div>
                        {m.loraInstalled && m.loraPath && <p className="settings-model-path">{m.loraPath}</p>}
                      </div>
                    );
                  })()}
                  <div className="settings-model-actions">
                    {!m.installed && !d?.running && m.source && <button type="button" aria-label={`${d && d.bytes > 0 ? 'Resume download' : 'Download'} ${m.name}`} onClick={() => void act('modelDownload', m.id)}>{d && d.bytes > 0 ? 'Resume download' : 'Download'}</button>}
                    {d?.running && <button type="button" onClick={() => void act('modelCancel', m.id)}>Cancel</button>}
                    {m.installed && m.removable && !d?.running && confirmRemove !== m.id && <button type="button" onClick={() => setConfirmRemove(m.id)}>Remove</button>}
                    {confirmRemove === m.id && (<>
                      <span className="hint" style={{ color: T.oxideLight }}>Delete {fmtGB(m.diskBytes)}?</span>
                      <button type="button" onClick={() => void remove(m.id)} style={{ color: T.oxideLight }}>Delete</button>
                      <button type="button" onClick={() => setConfirmRemove(null)}>Keep</button>
                    </>)}
                  </div>
                </article>
              );
            })}
            {weights.filter((item) => item.kind === 'file').map((item) => {
              const job = live[item.id];
              const active = job && !job.done ? job : null;
              const state = active?.state || item.state;
              const bytes = active?.bytes ?? item.bytes ?? 0;
              const total = active?.total || item.total || item.bytes || 0;
              const pct = active?.pct ?? item.pct ?? (total ? Math.round((1000 * Math.min(bytes, total)) / total) / 10 : 0);
              const sentence = rowMsg[item.id] || explainDownload({ state, error: item.error });
              const busy = state === 'downloading' || state === 'starting';
              const failed = !busy && !!sentence && state !== 'installed' && state !== 'unverified' && state !== 'not-installed';
              const canResume = bytes > 0 || state === 'partial' || state === 'cancelled' || state === 'error' || state === 'checksum-mismatch';
              const label = state === 'installed'
                ? 'Installed. Checksum matches.'
                : busy
                  ? `Downloading ${pct}% (${fmtGB(bytes)} of ${fmtGB(total)})`
                  : failed
                    ? sentence
                    : canResume
                      ? 'Paused. Download again to resume.'
                      : 'Not downloaded yet.';
              return (
                <article key={item.id} className="settings-model-card" data-model-id={item.id}>
                  <div className="settings-model-head"><h3>{item.name}</h3></div>
                  <p className="hint" role={failed ? 'alert' : undefined} style={{ color: failed ? T.oxideLight : state === 'installed' ? T.sapLight : undefined }}>{label}</p>
                  {busy && (
                    <div className="settings-model-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label={`Downloading ${item.name}`}>
                      <div style={{ width: `${Math.min(100, pct)}%` }} />
                    </div>
                  )}
                  {item.notes && <p className="hint">{item.notes}</p>}
                  <div className="settings-model-actions">
                    {!busy && state !== 'installed' && (
                      <button type="button" aria-label={`${canResume ? 'Resume download' : 'Download'} ${item.name}`} disabled={state === 'needs-folder'} onClick={() => void startWeight(item.id)}>{canResume ? 'Resume download' : 'Download'}</button>
                    )}
                    {busy && <button type="button" aria-label={`Cancel ${item.name}`} onClick={() => { void api.modelDownloadCancel?.(item.id); }}>Cancel</button>}
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
      {!list && weights.some((item) => item.kind === 'file') && (
        <div className="settings-model-grid">
          {weights.filter((item) => item.kind === 'file').map((item) => (
            <article key={item.id} className="settings-model-card" data-model-id={item.id}>
              <div className="settings-model-head"><h3>{item.name}</h3></div>
              <p className="hint" role={item.state === 'needs-folder' || item.state === 'checksum-mismatch' ? 'alert' : undefined}>{rowMsg[item.id] || explainDownload(item) || item.name}</p>
              <div className="settings-model-actions">
                <button type="button" aria-label={`Download ${item.name}`} disabled={item.state === 'needs-folder'} onClick={() => void startWeight(item.id)}>Download</button>
              </div>
            </article>
          ))}
        </div>
      )}
      {err && <p className="hint" role="alert" style={{ color: T.oxideLight }}>{err}</p>}
    </div>
  );
}
