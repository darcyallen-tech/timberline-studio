import FineSlider from './FineSlider';
import { SHADE_GROUPS, SHADE_RANGE, DEFAULT_VARIANTS, DEFAULT_VARIETY, shadeOf, type ResolvedShade, type Shade, type ShadeGroup, type ShadeSettings } from '../lib/treeShade';

const LABEL: Record<ShadeGroup, string> = { bark: 'Bark', branch: 'Branch', leaf: 'Leaf' };
const KEYS = Object.keys(SHADE_RANGE) as (keyof Shade)[];

/** Tree albedo shade sliders + seed variety (live viewport tint; exporter bakes the variants). */
export default function ShadeControls({
  ui,
  resolved,
  disabled,
  hasBranch,
  onChange,
  onResetSpecies,
  speciesDiffers,
}: {
  ui: ShadeSettings;
  resolved: ResolvedShade;
  disabled?: boolean;
  hasBranch?: boolean;
  onChange: (p: ShadeSettings) => void;
  /** 0.1.77: apply the species' default shade (leaf for Garry oak); geometry and textures untouched. */
  onResetSpecies?: () => void;
  speciesDiffers?: boolean;
}) {
  const setVal = (g: ShadeGroup, k: keyof Shade, v: number) => onChange({ shade: { ...(ui.shade ?? {}), [g]: { ...shadeOf(ui, g), [k]: v } } });
  const o = resolved.offsets;
  return (
    <div className="tree-shade" style={{ display: 'grid', gap: 6, fontSize: 12 }}>
      {SHADE_GROUPS.map((g) => (
        <details key={g} open={g !== 'branch'}>
          <summary title={g === 'branch' && !hasBranch ? 'No branch set: branches use the trunk bark shade' : undefined}>
            {LABEL[g]} shade{g === 'branch' && !hasBranch ? ' (unused)' : ''}
          </summary>
          {KEYS.map((k) => {
            const r = SHADE_RANGE[k];
            // Darken is stored as -0.5..0 (V * (1 + value)); show 0..0.5 so 0 sits left and darker moves right.
            const inv = k === 'value';
            const shown = inv ? -shadeOf(ui, g)[k] : shadeOf(ui, g)[k];
            return (
              <label key={k} style={{ display: 'grid', gridTemplateColumns: '72px 1fr', alignItems: 'center', gap: 4 }}>
                <span>{r.label}{k === 'hue' ? ' °' : ''}</span>
                <FineSlider min={inv ? -r.max : r.min} max={inv ? -r.min : r.max} step={r.step} value={shown === 0 ? 0 : shown} defaultValue={0} disabled={disabled} onChange={(e) => { const n = Number(e.target.value); setVal(g, k, inv ? (n === 0 ? 0 : -n) : n); }} />
              </label>
            );
          })}
        </details>
      ))}
      {onResetSpecies && (
        <button type="button" className="ghost" style={{ fontSize: 11, justifySelf: 'start' }} disabled={disabled || !speciesDiffers} onClick={onResetSpecies} title="Set the shade sliders to this species' defaults (Garry oak leaf: brightness 0.19, saturation 0.14, hue 9.79, darken 0). Size, crown and textures are not changed.">
          Reset shade to species
        </button>
      )}
      <label style={{ display: 'grid', gridTemplateColumns: '72px 1fr', alignItems: 'center', gap: 4 }} title="Per-variant offsets at 1.0: hue ±4°, saturation ±10%, brightness ±8%">
        <span>Seed variety</span>
        <FineSlider min={0} max={1} step={0.005} value={ui.shadeVariety ?? DEFAULT_VARIETY} defaultValue={DEFAULT_VARIETY} disabled={disabled} onChange={(e) => onChange({ shadeVariety: Number(e.target.value) })} />
      </label>
      <label style={{ display: 'grid', gridTemplateColumns: '72px 1fr', alignItems: 'center', gap: 4 }} title="Shade variants per collection; variant = seed mod N">
        <span>Variants</span>
        <FineSlider min={1} max={4} step={1} value={ui.shadeVariants ?? DEFAULT_VARIANTS} defaultValue={DEFAULT_VARIANTS} disabled={disabled} onChange={(e) => onChange({ shadeVariants: Number(e.target.value) })} />
      </label>
      <div className="hint" style={{ opacity: 0.85 }}>
        Variant {resolved.variant + 1} / {resolved.variants} (seed mod {resolved.variants}) · offset hue {o.hue.toFixed(2)}°, sat {(o.saturation * 100).toFixed(1)}%, bright {(o.brightness * 100).toFixed(1)}%
        <br />
        Live tint here; Preview/Export bake shaded PNG copies (userData/tree-shade-cache, sources untouched).
      </div>
    </div>
  );
}
