import { useEffect, useState } from 'react';
import { readSpeciesTextureAssignments, SPECIES_TEXTURE_EVENT, SPECIES_TEXTURE_KEY, type SpeciesTextureAssignments } from './speciesTextureAssignments';
export function useSpeciesTextureAssignments() {
  const [state, setState] = useState<{ data: SpeciesTextureAssignments; error: string | null }>(() => {
    try { return { data: readSpeciesTextureAssignments(), error: null }; }
    catch (e) { return { data: {}, error: e instanceof Error ? e.message : String(e) }; }
  });
  useEffect(() => {
    const refresh = () => {
      try { setState({ data: readSpeciesTextureAssignments(), error: null }); }
      catch (e) { setState(s => ({ ...s, error: e instanceof Error ? e.message : String(e) })); }
    };
    const storage = (e: StorageEvent) => { if (!e.key || e.key === SPECIES_TEXTURE_KEY) refresh(); };
    window.addEventListener(SPECIES_TEXTURE_EVENT, refresh);
    window.addEventListener('storage', storage);
    return () => { window.removeEventListener(SPECIES_TEXTURE_EVENT, refresh); window.removeEventListener('storage', storage); };
  }, []);
  return state;
}
