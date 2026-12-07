/** Bottom-bar system meter: CPU · GPU load/temp · RAM · VRAM · model state (+ disk when the export drive is low). */
import { useState } from 'react';
import { fitCheck, GiB, refreshSysStats, useSysStats } from '../lib/sysStats';

const api = window.rockStudio;
type Tone = 'neutral' | 'ok' | 'warn' | 'err';
const gb = (b?: number | null, d = 0) => ((b ?? 0) / GiB).toFixed(d);

function Pill({ label, text, tone, tip, fill, onClick }: { label: string; text: string; tone: Tone; tip: string; fill?: number; onClick?: () => void }) {
  return (
    <span className={`sys-pill sys-${tone}`} title={tip} aria-label={`${label} ${text}`} role={onClick ? 'button' : undefined} tabIndex={onClick ? 0 : undefined} style={onClick ? { cursor: 'pointer' } : undefined} onClick={onClick} onKeyDown={onClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') onClick(); } : undefined}>
      <span className="sys-dot" aria-hidden="true" />
      <span className="sys-pill-text"><span className="sys-pill-label">{label}</span> {text}</span>
      {fill != null && <span className="sys-fill" aria-hidden="true"><span style={{ width: `${Math.max(0, Math.min(100, fill))}%` }} /></span>}
    </span>
  );
}

export default function SysMeter() {
  const { stats: s, selected } = useSysStats();
  const [unloading, setUnloading] = useState(false);
  if (!s?.ok) return null;
  const fit = fitCheck(s, selected);
  const tg = s.texgen;
  const pyRss = tg?.rssBytes ?? 0;
  const ramPct = (100 * s.ram.usedBytes) / s.ram.totalBytes;
  const ramTone: Tone = fit.known && !fit.ramOk ? 'err' : fit.warn || ramPct > 60 ? 'warn' : 'ok';
  const g = s.gpu && !s.gpu.error ? s.gpu : null;
  const vPct = g?.totalBytes ? (100 * (g.usedBytes ?? 0)) / g.totalBytes : 0;
  const vTone: Tone = fit.known && !fit.vramOk ? 'err' : vPct > 60 ? 'warn' : 'ok';
  const tTone: Tone = g?.tempC == null ? 'neutral' : g.tempC > 87 ? 'err' : g.tempC > 80 ? 'warn' : 'neutral';
  const need = fit.known ? ` · ${selected?.name} needs ${gb(fit.ramNeed, 1)} GB RAM free / ${gb(fit.vramNeed, 1)} GB VRAM free${fit.loaded ? ' (already loaded)' : ''}` : '';
  const job = tg?.job;
  const modelText = job?.state === 'loading' ? 'Loading\u2026'
    : job ? (job.total && job.step ? `Generating \u00b7 step ${job.step}/${job.total}${job.etaS != null ? ` \u00b7 ~${job.etaS} s left` : ''}` : 'Generating\u2026')
    : tg?.loaded ? `${(tg.modelName ?? tg.modelId ?? 'Model').replace(/^FLUX\.2\s*\[?klein\]?.*/i, 'Klein')} loaded` : 'Idle';
  const lowDisk = s.disk && s.disk.freeBytes < 10e9 ? s.disk : null;
  return (
    <span className="sys-meter" role="group" aria-label="System resources">
      <Pill label="CPU" text={s.cpuPct == null ? '\u2013' : `${s.cpuPct}%`} tone="neutral" tip={`CPU load (all cores) ${s.cpuPct ?? '\u2013'}%`} />
      {g && <Pill label="GPU" text={`${g.util}% \u00b7 ${g.tempC}\u00b0C`} tone={tTone} tip={`${g.name ?? 'GPU'}: load ${g.util}%, ${g.tempC}\u00b0C (yellow above 80\u00b0C, red above 87\u00b0C)`} />}
      <Pill label="RAM" text={`${gb(s.ram.usedBytes)} / ${gb(s.ram.totalBytes)} GB`} tone={ramTone} fill={ramPct}
        tip={`RAM ${gb(s.ram.usedBytes, 1)} of ${gb(s.ram.totalBytes, 1)} GB (${Math.round(ramPct)}%), ${gb(s.ram.availableBytes, 1)} GB available\nTimberline Python ${gb(pyRss, 1)} GB \u00b7 Other apps ${gb(Math.max(0, s.ram.usedBytes - pyRss), 1)} GB${need}${!fit.ramOk ? `\n${fit.reason}` : ''}${fit.warn ? `\n${fit.warn}` : ''}`} />
      {g && <Pill label="VRAM" text={`${gb(g.usedBytes)} / ${gb(g.totalBytes)} GB`} tone={vTone} fill={vPct}
        tip={`VRAM ${gb(g.usedBytes, 1)} of ${gb(g.totalBytes, 1)} GB (${Math.round(vPct)}%), ${gb((g.totalBytes ?? 0) - (g.usedBytes ?? 0), 1)} GB free (all apps, nvidia-smi)${need}${!fit.vramOk ? `\n${fit.reason}` : ''}`} />}
      <Pill label="Model" text={unloading ? 'Unloading\u2026' : modelText} tone={job ? 'ok' : 'neutral'} onClick={tg?.loaded && !job && !unloading ? () => { setUnloading(true); void api.texgenRun('modelUnload', {}).finally(() => { setUnloading(false); refreshSysStats(); }); } : undefined} tip={(tg?.loaded && !job ? 'Click to unload the model and free its memory\n' : '') + (!tg || tg.stopped ? 'Texture service not started (starts on the next generate)' : tg.restarting ? 'Texture service restarting\u2026' : tg.starting ? 'Texture service starting\u2026' : `Texture service ${gb(pyRss, 1)} GB RSS${tg.loaded ? ` \u00b7 ${tg.modelName ?? tg.modelId} resident` : ' \u00b7 no model loaded'}${tg?.modelId === 'sd15' ? '\nSD 1.5 frees its VRAM after 5 idle minutes' : ''}`)} />
      {lowDisk && <Pill label="Disk" text={`${gb(lowDisk.freeBytes, 1)} GB free`} tone="warn" tip={`Export drive ${lowDisk.root} has ${gb(lowDisk.freeBytes, 1)} of ${gb(lowDisk.totalBytes)} GB free (under 10 GB)\n${lowDisk.path}`} />}
    </span>
  );
}