/**
 * Status-bar meter data: one shared ~1.5 s poll of window.rockStudio.sysStats (Electron main: os + nvidia-smi + the
 * texgen memory file, no torch) and the generator's selected model, so the bar and the panel use the same fit rule.
 * Fit rule = texgen_service.py _fit_stop: RAM available >= margin (+ load size when the model is not resident);
 * free VRAM >= registry vramGB (1 GB for a resident SD1.5). MOSS-Image also requires 24-32 GB of system RAM
 * and refuses a load that would pass the 80% ceiling.
 */
import { useEffect, useState } from 'react';
import type { TexgenModelStatus } from '../types/api';
import { mossRamCheck } from './mossModes';

export type SysStats = {
  ok: boolean;
  cpuPct: number | null;
  ram: { totalBytes: number; availableBytes: number; usedBytes: number };
  gpu: { util?: number; tempC?: number; usedBytes?: number; totalBytes?: number; name?: string; error?: string } | null;
  texgen: (TexgenModelStatus & { job?: { state: 'loading' | 'generating'; step?: number; total?: number | null; etaS?: number } | null; ts?: number }) | null;
  disk: { path: string; root: string; freeBytes: number; totalBytes: number } | null;
};
export type SelectedModel = { id: string; name: string; runner: string; sizeGB: number; vramGB: number; diskBytes?: number };

export const GEN_MARGIN = 2.5 * 2 ** 30;
export const GiB = 2 ** 30;
/** Kept for callers that still import the old sentence. The panel shows fit.reason, which names free RAM, the load, and the ceiling. */
export const NO_FIT_MSG = 'Not enough free memory';

let stats: SysStats | null = null;
let selected: SelectedModel | null = null;
let exportDir: string | null = null;
let timer: number | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

async function tick() {
  const api = (window as unknown as { rockStudio?: { sysStats?: (o?: { exportDir?: string | null }) => Promise<SysStats> } }).rockStudio;
  if (!api?.sysStats) return;
  try { stats = await api.sysStats({ exportDir }); emit(); } catch { /* keep last */ }
}
function subscribe(f: () => void) {
  subs.add(f);
  if (timer == null) { void tick(); timer = window.setInterval(() => void tick(), 1500); }
  return () => { subs.delete(f); if (!subs.size && timer != null) { window.clearInterval(timer); timer = null; } };
}
export function setSelectedModel(m: SelectedModel | null) { selected = m; emit(); }
export function setExportDir(d: string | null) { exportDir = d; }
export function refreshSysStats() { void tick(); }

export function useSysStats(): { stats: SysStats | null; selected: SelectedModel | null } {
  const [, set] = useState(0);
  useEffect(() => subscribe(() => set((n) => n + 1)), []);
  return { stats, selected };
}

export type Fit = { known: boolean; loaded: boolean; ramOk: boolean; vramOk: boolean; ok: boolean; ramNeed: number; vramNeed: number; reason: string; warn: string };
export function fitCheck(s: SysStats | null, m: SelectedModel | null): Fit {
  const none: Fit = { known: false, loaded: false, ramOk: true, vramOk: true, ok: true, ramNeed: 0, vramNeed: 0, reason: '', warn: '' };
  if (!s || !m) return none;
  const load = (m.diskBytes && m.diskBytes > 0 ? m.diskBytes : m.sizeGB * 1e9) * 1.08 + GiB;
  // Measured, never the flag alone: the service's real RSS (0 when it is stopped/restarted) vs its boot RSS. A resident
  // Klein must show at least half its load in RSS; anything the load still needs comes out of real available RAM.
  const rss = s.texgen?.rssBytes ?? 0;
  const boot = s.texgen?.bootRssBytes || (rss > 0 ? Math.min(rss, 0.6 * GiB) : 0);
  const loaded = !!s.texgen?.loaded && s.texgen.modelId === m.id && (m.runner !== 'klein' || rss >= boot + load * 0.5);
  const spawn = rss > 0 ? 0 : 0.6 * GiB; // a stopped service costs its Python/torch import again
  const ramNeed = GEN_MARGIN + (loaded ? 0 : Math.max(0, boot + load - rss) + spawn);
  const vramNeed = loaded && m.runner === 'sd15' ? GiB : (m.vramGB || 4) * GiB;
  const ramOkBase = s.ram.availableBytes >= ramNeed;
  const g = s.gpu;
  const vramOk = !(g && g.totalBytes && g.usedBytes != null) || g.totalBytes - g.usedBytes >= vramNeed;
  const moss = m.runner === 'moss' ? mossRamCheck(s.ram.totalBytes, s.ram.availableBytes, loaded) : null;
  const ramOk = ramOkBase && moss?.level !== 'block';
  const gb = (b: number) => (b / GiB).toFixed(1);
  const freeRam = gb(s.ram.availableBytes);
  const parts: string[] = [];
  if (moss?.level === 'block') {
    const loadGb = moss.loadGB > 0 ? moss.loadGB : Number(gb(ramNeed));
    parts.push(`${m.name} needs ${loadGb} GB to load. ${freeRam} GB RAM is free. That load would put system RAM at ${moss.projectedPct}% (ceiling ${moss.ceilingPct}%).`);
    parts.push(loaded ? 'Unload this model, or free RAM until the ceiling clears.' : 'Nothing is loaded. Free RAM until the ceiling clears, or pick another model.');
    if (moss.reason && !moss.reason.includes('ceiling')) parts.push(moss.reason);
  } else if (!ramOkBase) {
    parts.push(`${m.name} needs ${gb(ramNeed)} GB RAM${loaded ? ' while it is loaded' : ' to load'}. ${freeRam} GB is free.`);
    parts.push(loaded ? 'Unload this model or close another app.' : 'Nothing is loaded. Close another app, or pick a smaller model.');
  }
  if (!vramOk && g?.totalBytes) {
    parts.push(`Needs ${gb(vramNeed)} GB VRAM. ${gb(g.totalBytes - (g.usedBytes ?? 0))} GB is free.`);
  }
  const why = parts.join(' ');
  return { known: true, loaded, ramOk, vramOk, ok: ramOk && vramOk, ramNeed, vramNeed, reason: why, warn: moss?.level === 'warn' ? moss.reason : '' };
}