import type { BiomeResponse } from './biomes';
export type BiomeGenerationTarget = {
  collectionId: string;
  collectionName: string;
  slotId: string;
  slotLabel: string;
  /** Checklist role, when the slot has one (`grass`, `cliff`, `scree`, …). */
  slotRole?: string;
  /** Biome tile slider, metres. Ground export writes detailSize = 1 / this. */
  tileSizeMeters?: number;
  /** Planned material target path, when the slot has one. */
  materialTarget?: string | null;
  sourceMaterialTarget?: string | null;
  requestKey: number;
  scope: 'local' | 'all';
  expectedCandidateSetId: string | null;
  affectedBiomeIds: string[];
  affectedBiomeNames: string[];
  projectDir?: string | null;
};
type Api = { biomeRun: (command:string,args?:Record<string,unknown>)=>Promise<BiomeResponse> };
export async function assignBiomeResult(api:Api,target:BiomeGenerationTarget,setId:string,isCurrent:()=>boolean=()=>true) {
 const scoped=target.projectDir?{projectDir:target.projectDir}:{};
 const current=await api.biomeRun('get',scoped);if(!current.ok||!current.state)throw Error(current.error||'Could not reload the biome checklist');
 if(!isCurrent())throw Error('The generation destination changed. The texture is saved; nothing was assigned.');
 const c=current.state.collections.find(c=>c.id===target.collectionId),slot=current.state.slots[target.slotId];
 if(!c||c.kind==='inventory'||!slot||!c.slotIds.includes(target.slotId))throw Error('The original biome or slot is no longer available. The saved texture was kept.');
 if(slot.scope!==target.scope)throw Error('The slot scope changed while generating. Reopen it from Biomes.');
 if(slot.candidateSetId===setId)return current;
 if(slot.candidateSetId!==target.expectedCandidateSetId)throw Error('The slot assignment changed while generating. The saved texture was kept; nothing was replaced.');
 if(slot.scope==='all') { const ids=current.state.collections.filter(c=>c.id!=='general'&&c.kind!=='inventory').map(c=>c.id).sort();if(JSON.stringify(ids)!==JSON.stringify([...target.affectedBiomeIds].sort()))throw Error('The all-biome destination list changed. Reopen the slot to confirm the current affected biomes.'); }
 const result=await api.biomeRun('assign',{...scoped,revision:current.state.revision,collectionId:target.collectionId,slotId:target.slotId,setId,expectedCandidateSetId:target.expectedCandidateSetId,expectedScope:target.scope});if(!result.ok)throw Error(result.error||'Assignment could not be confirmed');return result;
}
