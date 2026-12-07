/**
 * MOSS-Image DiT mode and RAM gate. Same thresholds as texgen/moss/modes.py.
 * Pure: the settings panel, the fit check, and node tests all call these.
 */
export const GiB = 2 ** 30;

export const RESIDENT_MIN_TOTAL_MB = 15 * 1024;
export const RESIDENT_MIN_FREE_MB = 12 * 1024;
export const RESIDENT_LORA_MIN_FREE_MB = 13 * 1024;

export const STANDARD_STEPS = 20;
export const STANDARD_GUIDANCE = 3;
export const DMD_STEPS = 8;
export const DMD_GUIDANCE = 1;

export const MOSS_LOAD_RAM_BYTES = 22 * GiB;
export const MOSS_RAM_TOTAL_MIN_GB = 24;
export const MOSS_RAM_TOTAL_OK_GB = 32;
export const MOSS_RAM_FREE_MIN_GB = 20;
export const MOSS_RAM_FREE_OK_GB = 24;
export const MOSS_RAM_CEILING = 0.8;

export const MOSS_REWRITER_KEY = 'rs.texgen.mossRewriterMode';
/** Packed W4A8 Qwen plus a chunked LM head is about 5.5 GB. Auto wants this much free after the DiT is offloaded. */
export const REWRITER_FAST_FREE_MB = 9 * 1024;

export type DitChoice = 'auto' | 'resident' | 'block';
export type RewriterMode = 'auto' | 'gpu' | 'stream';
export type MossSchedule = 'standard' | 'fast';
export type MossRamLevel = 'ok' | 'warn' | 'block';

export type DitDecision = { mode: 'resident' | 'block'; requested: DitChoice; reason: string };
export type ScheduleDecision = {
  schedule: MossSchedule; requested: MossSchedule; steps: number; guidance: number; lora: boolean; fallback: string;
};
export type MossRamDecision = {
  level: MossRamLevel; ok: boolean; reason: string;
  totalGB: number; availableGB: number; needTotalGB: number; minTotalGB: number;
  needFreeGB: number; minFreeGB: number; loadGB: number; projectedPct: number; ceilingPct: number;
};

export function resolutionAllowsResident(height: number, width: number): boolean {
  const pair = [height, width].map((n) => Math.round(n)).sort((a, b) => a - b);
  return (pair[0] === 512 && pair[1] === 512) || (pair[0] === 512 && pair[1] === 768);
}

function normalizeDit(requested?: string): DitChoice {
  const raw = (requested || 'auto').trim().toLowerCase().replace(/_/g, '-');
  if (raw === 'resident') return 'resident';
  if (raw === 'block' || raw === 'low-vram' || raw === 'lowvram' || raw === 'offload' || raw === 'block-offload') return 'block';
  return 'auto';
}

export function normalizeRewriterMode(value: string | null | undefined): RewriterMode {
  const raw = (value || 'auto').trim().toLowerCase().replace(/[_()-]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (raw === 'gpu' || raw === 'fast' || raw === 'fast gpu' || raw === 'resident') return 'gpu';
  if (raw === 'stream' || raw === 'low vram' || raw === 'lowvram' || raw === 'layer' || raw === 'layer stream') return 'stream';
  return 'auto';
}

export function resolveDitMode(requested: string | undefined, height: number, width: number, freeMB: number, totalMB: number, lora = false): DitDecision {
  const choice = normalizeDit(requested);
  const small = resolutionAllowsResident(height, width);
  const needFree = lora ? RESIDENT_LORA_MIN_FREE_MB : RESIDENT_MIN_FREE_MB;
  const bigGpu = totalMB >= RESIDENT_MIN_TOTAL_MB;
  const enoughFree = freeMB >= needFree;
  if (choice === 'block') return { mode: 'block', requested: 'block', reason: 'Low-VRAM block offload selected.' };
  if (choice === 'resident') {
    if (!small) return { mode: 'block', requested: 'resident', reason: 'Resident DiT is only used at 512 and 512x768. This size uses block offload so it does not run out of VRAM.' };
    if (!enoughFree) return { mode: 'block', requested: 'resident', reason: `Resident DiT needs about ${Math.round(needFree / 1024)} GB free VRAM${lora ? ' with the 8-step LoRA' : ''}. ${freeMB} MB is free, so block offload is used.` };
    return { mode: 'resident', requested: 'resident', reason: 'Resident DiT selected.' };
  }
  if (small && bigGpu && enoughFree) return { mode: 'resident', requested: 'auto', reason: 'Auto: Resident DiT for 512 / 512x768 on a 16 GB GPU.' };
  if (!small) return { mode: 'block', requested: 'auto', reason: 'Auto: 1024 uses block offload.' };
  if (!bigGpu) return { mode: 'block', requested: 'auto', reason: 'Auto: a GPU under 16 GB uses block offload.' };
  return { mode: 'block', requested: 'auto', reason: `Auto: under about ${Math.round(needFree / 1024)} GB free VRAM uses block offload.` };
}

export function resolveSchedule(requested: string | undefined, loraPresent: boolean, steps?: number, guidance?: number): ScheduleDecision {
  const raw = (requested || 'standard').trim().toLowerCase().replace(/_/g, '-');
  const fast = raw === 'fast' || raw === 'dmd' || raw === '8-step' || raw === '8step' || raw === 'lora';
  if (fast) {
    if (!loraPresent) {
      return { schedule: 'standard', requested: 'fast', steps: STANDARD_STEPS, guidance: STANDARD_GUIDANCE, lora: false, fallback: '8-step DMD LoRA is not downloaded. Using the standard 20-step sampler.' };
    }
    return { schedule: 'fast', requested: 'fast', steps: DMD_STEPS, guidance: DMD_GUIDANCE, lora: true, fallback: '' };
  }
  const useSteps = steps == null || !Number.isFinite(steps) || steps < 1 ? STANDARD_STEPS : Math.round(steps);
  const useGuidance = guidance == null || !Number.isFinite(guidance) || guidance < 0 ? STANDARD_GUIDANCE : guidance;
  return { schedule: 'standard', requested: 'standard', steps: useSteps, guidance: useGuidance, lora: false, fallback: '' };
}

export function mossRamCheck(totalBytes: number, availableBytes: number, loaded = false): MossRamDecision {
  const total = Math.max(0, totalBytes || 0);
  const available = Math.max(0, availableBytes || 0);
  const totalGB = total ? total / GiB : 0;
  const availableGB = total ? available / GiB : 0;
  const extra = loaded ? 0 : MOSS_LOAD_RAM_BYTES;
  const projectedPct = total ? ((total - available) + extra) / total : 1;
  const minFree = loaded ? 2.5 : MOSS_RAM_FREE_MIN_GB;
  const reasons: string[] = [];
  const hits: MossRamLevel[] = [];
  const note = (next: MossRamLevel, text: string) => { hits.push(next); reasons.push(text); };
  if (!total) note('block', 'System RAM could not be read. MOSS-Image needs 24-32 GB.');
  else if (totalGB < 23) note('block', `MOSS-Image needs 24-32 GB of system RAM. This PC has ${Math.round(totalGB)} GB.`);
  else if (totalGB < 48) note('warn', `MOSS-Image is sized for 32 GB of system RAM or more. This PC has ${Math.round(totalGB)} GB.`);
  if (total && availableGB < minFree) {
    note('block', loaded
      ? `MOSS-Image needs about ${minFree.toFixed(1)} GB free while it is loaded. ${availableGB.toFixed(1)} GB is free.`
      : `MOSS-Image needs about ${MOSS_RAM_FREE_MIN_GB} GB free before it loads (the DiT stays in system RAM). ${availableGB.toFixed(1)} GB is free.`);
  } else if (total && !loaded && availableGB < MOSS_RAM_FREE_OK_GB) {
    note('warn', `MOSS-Image wants about ${MOSS_RAM_FREE_OK_GB} GB free. ${availableGB.toFixed(1)} GB is free.`);
  }
  if (total && projectedPct > MOSS_RAM_CEILING) {
    note('block', `Loading MOSS-Image would put system RAM at ${Math.round(100 * projectedPct)}% (ceiling ${Math.round(100 * MOSS_RAM_CEILING)}%).`);
  }
  const level: MossRamLevel = hits.includes('block') ? 'block' : hits.includes('warn') ? 'warn' : 'ok';
  return {
    level, ok: level !== 'block', reason: reasons.join(' '),
    totalGB: Math.round(totalGB * 10) / 10, availableGB: Math.round(availableGB * 10) / 10,
    needTotalGB: MOSS_RAM_TOTAL_OK_GB, minTotalGB: MOSS_RAM_TOTAL_MIN_GB,
    needFreeGB: loaded ? 2.5 : MOSS_RAM_FREE_OK_GB, minFreeGB: minFree,
    loadGB: loaded ? 0 : MOSS_LOAD_RAM_BYTES / GiB, projectedPct: Math.round(100 * projectedPct * 10) / 10,
    ceilingPct: Math.round(100 * MOSS_RAM_CEILING),
  };
}
