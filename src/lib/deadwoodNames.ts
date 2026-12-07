import type { DeadwoodParams } from '../../shared/deadwood.mjs';
/** Kept local so the single-file TS transform in test-deadwood-names can load this module. */
const exportPrefix = () => {
  const s = String((globalThis as { __TL_EXPORT_PREFIX?: string }).__TL_EXPORT_PREFIX || 'tl_').replace(/[^A-Za-z0-9_-]/g, '');
  return s ? (s.endsWith('_') ? s : `${s}_`) : 'tl_';
};
const withExportPrefix = (rest: string) => `${exportPrefix()}${String(rest || '').replace(/^(?:pnw_|tl_)/, '')}`;
export const deadwoodPrefix = (p: Pick<DeadwoodParams,'mode'|'form'> & {hollow?:boolean;snagType?:DeadwoodParams['snagType']}) => p.mode==='log'&&p.form==='driftwood'?withExportPrefix('driftwood'):p.mode==='snag'?(p.snagType==='conifer'||p.snagType==='broadleaf'?withExportPrefix(`snag_${p.snagType}`):withExportPrefix('snag')):withExportPrefix(`${p.mode}_${p.form}${p.hollow?'_hollow':''}`);
export function numberedDeadwoodName(prefix: string, proposed: string, saved: string[]): string {
 const escaped=prefix.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
 const re=new RegExp(`^${escaped}_(\\d+)$`,'i');
 const start=re.exec(proposed);let next=start?Number(start[1]):1;
 for(const name of saved){const m=re.exec(name);if(m)next=Math.max(next,Number(m[1])+1)}
 return `${prefix}_${String(next).padStart(2,'0')}`;
}
