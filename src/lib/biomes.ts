import type { TextureSetInfo } from '../types/api';
export type BiomeSource = { path: string; hash: string; importedAt: string; previewPath?: string; nodeNames?: string[]; keys?: string[] };
export type BiomeSlot = { id: string; label: string; role: string; target: string | null; scope: 'local' | 'all' | 'inventory'; candidateSetId: string | null; source?: BiomeSource; sourceSlotId?: string; sourceMaterialTarget?: string | null; note?: string; /** World metres one albedo tile covers. Omitted on older plans; the role default is used until the user sets one. */ tileSizeMeters?: number };
export type BiomeCollection = { id: string; name: string; kind: 'general' | 'custom' | 'imported' | 'inventory'; slotIds: string[]; source?: BiomeSource; note?: string; features?: string[] };
export type BiomeState = { version: 2; revision: number; collections: BiomeCollection[]; slots: Record<string, BiomeSlot> };
export type BiomeResponse = { ok: boolean; error?: string; cancelled?: boolean; state?: BiomeState; sets?: TextureSetInfo[]; manifestPath?: string; manifestMdPath?: string };
export const BIOME_FEATURES = [
 { id: 'foundation', label: 'Ground and rocky slopes', roles: [['ground','Base ground'],['grass','Grass ground'],['gravel','Gravel'],['talus','Slope dirt / talus'],['weathered','Weathered rock'],['bedrock','Bedrock']] },
 { id: 'forest', label: 'Forest', roles: [['forest','Forest floor'],['moss','Moss / duff patches']] },
 { id: 'shore', label: 'Coast and beaches', roles: [['beach','Beach sand'],['cobble_beach','Pebble / cobble beach'],['tidal','Tidal flat'],['dunes','Dune ground']] },
 { id: 'water', label: 'Rivers and underwater ground', roles: [['bank','River / lake bank'],['riverbed','River bed'],['underwater_sand','Underwater sand'],['underwater_cobbles','Underwater gravel / cobbles'],['silt','Silt / marl bed']] },
 { id: 'wetland', label: 'Wetlands', roles: [['wetland','Wetland soil'],['marsh','Marsh / sedge ground'],['reeds','Reed fringe ground']] },
 { id: 'alpine', label: 'Alpine', roles: [['meadow','Subalpine meadow'],['fellfield','Alpine fellfield'],['scree','Scree']] },
 { id: 'snow', label: 'Snow and glaciers', roles: [['snow','Snow'],['snow_breakup','Patchy snow'],['ice','Glacier ice']] },
 { id: 'dry', label: 'Dry grassland / desert', roles: [['steppe','Steppe / dry soil'],['dry_grass','Dry grass ground'],['desert_sand','Desert sand']] },
] as const;
/** Fill-in-the-blank surfaces for a biome that starts with no textures. Labels and roles stay editable. */
export const BIOME_STARTER: { role: string; label: string }[] = [
 { role: 'ground', label: 'Base Grass / Ground' },
 { role: 'dirt', label: 'Dirt / Soil' },
 { role: 'forest', label: 'Forest Floor' },
 { role: 'rock', label: 'Rock / Cliff' },
 { role: 'scree', label: 'Scree / Talus' },
 { role: 'shore', label: 'Shore / Sand' },
 { role: 'snow', label: 'Snow / Alpine' },
];
export const starterSlots = () => BIOME_STARTER.map((slot) => ({ ...slot }));
export function checklist(features: string[]) { return BIOME_FEATURES.filter(f => features.includes(f.id)).flatMap(f => f.roles.map(([role,label]) => ({role,label}))); }
export function biomeUsers(state: BiomeState, slotId: string) { return state.collections.filter(c => c.id !== 'general' && c.kind !== 'inventory' && c.slotIds.includes(slotId)); }
