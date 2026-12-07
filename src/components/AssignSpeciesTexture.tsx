import { useEffect, useState } from 'react';
import type { TextureSetInfo } from '../types/api';
import { TREE_GROUPS } from '../lib/treeGroups';
import { assignSpeciesTexture, compatibleSpeciesTexture, type SpeciesTextureSlot } from '../lib/speciesTextureAssignments';
import { useSpeciesTextureAssignments } from '../lib/useSpeciesTextureAssignments';

function Thumb({ path }: { path?: string | null }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true; setSrc(null);
    if (path) void window.rockStudio?.thumbAsDataUrl(path).then(s => { if (live) setSrc(s); }).catch(() => {});
    return () => { live = false; };
  }, [path]);
  return <div style={{ height: 96, background: 'var(--bg-well)', marginBottom: 6 }}>{src ? <img alt="Texture preview" src={src} style={{ width: '100%', height: '100%', objectFit: 'contain' }} /> : <span>No preview</span>}</div>;
}
export default function AssignSpeciesTexture({ source, sets, onClose, onAssigned }: {
  source: TextureSetInfo; sets: TextureSetInfo[]; onClose: () => void; onAssigned: (message: string) => void;
}) {
  const [groupId, setGroupId] = useState('');
  const [species, setSpecies] = useState('');
  const [slot, setSlot] = useState<SpeciesTextureSlot>('leaf');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saved = useSpeciesTextureAssignments();
  const group = TREE_GROUPS.find(g => g.id === groupId);
  const chip = group?.species.find(s => s.key === species);
  const speciesLabel = chip ? (chip.chip.toLowerCase().endsWith(group!.label.toLowerCase()) ? chip.chip : `${chip.chip} ${group!.label}`) : '';
  const collection = saved.data[species]?.[slot];
  const current = collection?.variants.find(v => v.setId === collection.defaultSetId);
  const alreadyAssigned = collection?.variants.some(v => v.setId === source.id) ?? false;
  const currentSet = sets.find(s => s.id === current?.setId);
  const compatible = compatibleSpeciesTexture(source, slot);
  const confirm = () => {
    if (!species || !compatible || saved.error || saving || alreadyAssigned) return;
    setSaving(true);
    try {
      assignSpeciesTexture(species, slot, source);
      onAssigned(`Added ${source.name} to ${speciesLabel} ${slot === 'leaf' ? 'foliage' : 'bark'}`);
      onClose();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); setSaving(false); }
  };
  return <div className="modal-backdrop" onClick={onClose}>
    <div className="modal" role="dialog" aria-modal="true" aria-label="Assign texture to species" style={{ width: 540, maxHeight: '90vh', overflow: 'auto', padding: 16, gap: 8 }} onClick={e => e.stopPropagation()}>
      <h3>Assign to</h3>
      <label>Asset type <select aria-label="Asset type" value="tree" onChange={() => {}}><option value="tree">Tree</option></select></label>
      <label>Tree family <select autoFocus aria-label="Tree family" value={groupId} onChange={e => { setGroupId(e.target.value); setSpecies(''); setError(null); }}>
        <option value="">Choose family…</option>{TREE_GROUPS.map(g => <option key={g.id} value={g.id}>{g.label}</option>)}
      </select></label>
      <label>Species <select aria-label="Tree species" disabled={!group} value={species} onChange={e => setSpecies(e.target.value)}>
        <option value="">Choose species…</option>{group?.species.map(s => <option key={s.key} value={s.key}>{s.chip.toLowerCase().endsWith(group.label.toLowerCase()) ? s.chip : `${s.chip} ${group.label}`}</option>)}
      </select></label>
      <label>Slot <select aria-label="Texture slot" value={slot} onChange={e => setSlot(e.target.value as SpeciesTextureSlot)}><option value="bark">Bark</option><option value="leaf">Foliage</option></select></label>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginTop: 12 }}>
        <div><strong>Current default</strong><Thumb path={currentSet?.previewPath ?? currentSet?.albPath} />{current ? `${current.name}${currentSet ? '' : ' (missing from library)'}` : 'Automatic species texture (no saved assignment)'}</div>
        <div><strong>Add variant</strong><Thumb path={source.previewPath ?? source.albPath} />{source.name}</div>
      </div>
      <p>{collection?.variants.length ? `This species already has ${collection.variants.length} ${slot === 'leaf' ? 'foliage' : 'bark'} variant(s). Adding this one keeps them and the current default. ` : 'The first variant becomes the default. '}Defaults apply to new {speciesLabel || 'species'} trees at every age. Existing saved trees and exports stay unchanged. Bark uses its available colour, normal and MGA maps; foliage uses atlas colour and transparency.</p>
      {!compatible && <p role="alert">{slot === 'leaf' ? 'Foliage requires a PNG or TGA library texture.' : 'Choose a surface texture set for bark, not an overlay.'}</p>}
      {(error || saved.error) && <p role="alert">{error || saved.error}</p>}
      {collection && <p>Assigned variants: {collection.variants.map(v => v.name + (v.setId === collection.defaultSetId ? ' (default)' : '')).join(', ')}</p>}
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}><button type="button" onClick={onClose}>Cancel</button><button type="button" disabled={!species || !compatible || !!saved.error || saving || alreadyAssigned} onClick={confirm}>{alreadyAssigned ? 'Already assigned' : 'Add variant'}</button></div>
    </div>
  </div>;
}
