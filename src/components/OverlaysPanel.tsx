import type { ReactNode } from 'react';
import FineSlider from './FineSlider';
import { SetSwatch, isOverlaySet } from './TexturePanel';
import type { SlotSpec } from '../lib/textureSlots';

const OVERLAY_SPEC: SlotSpec = { id: 'overlay', label: 'Overlay', accept: 'opaque', maps: ['alb', 'nrm', 'mga'], emptyLabel: 'Flat tint colour', hint: 'Overlays/ texture set (albedo = overlay colour), or a flat tint.' };
import type { TextureSetInfo } from '../types/api';
import {
  GLOSS_PRESETS,
  GLOSS_DRY,
  MAX_OVERLAY_LAYERS,
  OVERLAY_TYPES,
  newLayer,
  type OverlayLayer,
  type OverlayStack,
  type OverlayType,
} from '../lib/overlays';

type Props = {
  /** Gloss slider + presets live in the floating Textures panel. */
  hideGloss?: boolean;
  /** Render only the Surface (gloss) controls. */
  glossOnly?: boolean;
  /** Render Look and Overlays as collapsible sections (floating Textures panel). */
  collapsible?: boolean;
  stack: OverlayStack;
  onChange: (next: OverlayStack) => void;
  sets: TextureSetInfo[];
  disabled?: boolean;
  busy?: boolean;
  hasExport?: boolean;
  onBake?: () => void;
};

/** Rocks overlay-layer slider (reused by the Trees "Bark moss" layer). */
export function Slider({
  label,
  value,
  min,
  max,
  step,
  disabled,
  hint,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  disabled?: boolean;
  hint?: string;
  onChange: (v: number) => void;
}) {
  return (
    <label className="field" title={hint}>
      <div className="label-row">
        <span>{label}</span>
      </div>
      <FineSlider
        ariaLabel={label}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

/** Section title + body; a collapsible <details> in the floating Textures panel (stable component so open state survives edits). */
function Sec({ title, collapsible, children }: { title: string; collapsible?: boolean; children: ReactNode }) {
  return collapsible ? (
    <details className="tp-section">
      <summary className="section-title">{title}</summary>
      <div className="tp-section-body">{children}</div>
    </details>
  ) : (
    <>
      <div className="section-title">{title}</div>
      {children}
    </>
  );
}

export default function OverlaysPanel({ stack, onChange, sets, disabled, busy, hasExport, onBake, hideGloss, glossOnly, collapsible }: Props) {
  const look = stack.look;
  const setLook = (patch: Partial<OverlayStack['look']>) =>
    onChange({ ...stack, look: { ...look, ...patch } });
  const setLayer = (i: number, patch: Partial<OverlayLayer>) =>
    onChange({ ...stack, layers: stack.layers.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= stack.layers.length) return;
    const layers = stack.layers.slice();
    [layers[i], layers[j]] = [layers[j], layers[i]];
    onChange({ ...stack, layers });
  };
  const sorted = sets
    .filter((s) => !s.id.startsWith('__bake__'))
    .slice()
    .sort((a, b) => {
      const ao = a.id.startsWith('Overlays/') ? 0 : 1;
      const bo = b.id.startsWith('Overlays/') ? 0 : 1;
      return ao - bo || a.id.localeCompare(b.id);
    });

  const surface = (
    <>
      <div className="section-title">Surface</div>
      <Slider
        label={`Gloss (max ${look.gloss.toFixed(2)})`}
        value={look.gloss}
        min={0}
        max={1}
        step={0.01}
        disabled={disabled}
        hint={`Export MGA gloss = min + (max - min) × clean gloss. Dry rock ${GLOSS_DRY}; min stays ~0.04 (scaled). Double-click to reset.`}
        onChange={(v) => setLook({ gloss: v })}
      />
      <div className="btn-row" style={{ flexWrap: 'wrap' }}>
        {GLOSS_PRESETS.map((p) => (
          <button
            key={p.label}
            type="button"
            className={Math.abs(look.gloss - p.value) < 0.005 ? 'active' : undefined}
            disabled={disabled}
            onClick={() => setLook({ gloss: p.value })}
          >
            {p.label} ({p.value})
          </button>
        ))}
      </div>
    </>
  );
  if (glossOnly) return <div className="tp-gloss">{surface}</div>;
  return (
    <>
      {collapsible && !hideGloss && <div className="tp-gloss">{surface}</div>}
      <Sec title="Look" collapsible={collapsible}>
      <Slider
        label="Shade (darker ← → lighter)"
        value={look.shade}
        min={-1}
        max={1}
        step={0.05}
        disabled={disabled}
        hint="Exposure-style multiply on albedo: ×2^shade. Double-click to reset."
        onChange={(v) => setLook({ shade: v })}
      />
      <Slider
        label="Saturation"
        value={look.saturation}
        min={-1}
        max={1}
        step={0.05}
        disabled={disabled}
        hint="Double-click to reset"
        onChange={(v) => setLook({ saturation: v })}
      />
      <div className="field">
        <div className="label-row" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
          <span>Tint</span>
          <span className="value">{Math.round(look.tintAmount * 100)}%</span>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <input
            type="color"
            value={look.tint}
            disabled={disabled}
            onChange={(e) => setLook({ tint: e.target.value })}
          />
          <FineSlider
            min={0}
            max={1}
            step={0.05}
            value={look.tintAmount}
            ariaLabel="Tint amount"
            disabled={disabled}
            style={{ flex: 1 }}
            onChange={(e) => setLook({ tintAmount: Number(e.target.value) })}
          />
        </div>
      </div>

      </Sec>
      {!hideGloss && !collapsible && surface}
      <Sec title="Overlays" collapsible={collapsible}>
      {stack.layers.length === 0 && (
        <div className="hint" style={{ opacity: 0.7, fontSize: 12 }}>
          No overlay layers. Add moss, lichen, droppings, wet streaks or dirt.
        </div>
      )}
      {stack.layers.map((l, i) => {
        const def = OVERLAY_TYPES[l.type];
        return (
          <details key={l.id} className="overlay-layer" open={i === stack.layers.length - 1}>
            <summary style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                type="checkbox"
                checked={l.enabled}
                disabled={disabled}
                title="Enable"
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setLayer(i, { enabled: e.target.checked })}
              />
              <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: l.enabled ? 1 : 0.5 }} title={def.label}>
                {i + 1}. {(l.setId && sets.find((s) => s.id === l.setId)?.name) || def.label}
              </span>
              <button type="button" disabled={disabled || i === 0} className="ov-btn" title="Move up (drawn earlier)" onClick={(e) => { e.preventDefault(); move(i, -1); }}>↑</button>
              <button type="button" disabled={disabled || i === stack.layers.length - 1} className="ov-btn" title="Move down (drawn on top)" onClick={(e) => { e.preventDefault(); move(i, 1); }}>↓</button>
              <button
                type="button"
                className="ov-btn"
                disabled={disabled}
                title="Delete layer"
                onClick={(e) => {
                  e.preventDefault();
                  onChange({ ...stack, layers: stack.layers.filter((_, j) => j !== i) });
                }}
              >
                ✕
              </button>
            </summary>
            <div className="field">
              <div className="label-row">
                <span>Texture</span>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <span style={{ flex: 1, minWidth: 0 }}>
                  <SetSwatch
                    size={40}
                    sets={sets}
                    slot={{
                      spec: OVERLAY_SPEC,
                      setId: l.setId,
                      valueLabel: l.setId && !sets.some((s) => s.id === l.setId) ? `${l.setId} (missing)` : undefined,
                      disabled,
                      onPick: (id) => setLayer(i, { setId: id }),
                      scope: { label: 'Overlays', test: isOverlaySet },
                      recentKey: 'rockStudio.recentSets.Overlays',
                    }}
                  />
                </span>
                <input
                  type="color"
                  value={l.tint}
                  disabled={disabled}
                  title="Tint (multiplies the texture)"
                  onChange={(e) => setLayer(i, { tint: e.target.value })}
                />
              </div>
            </div>
            <Slider label={l.type === 'droppings' ? 'Strength' : 'Amount / coverage'} value={l.amount} min={0} max={1} step={0.01} disabled={disabled} onChange={(v) => setLayer(i, { amount: v })} />
            {l.type !== 'droppings' && (
              <Slider label="Softness" value={l.softness} min={0.02} max={1} step={0.01} disabled={disabled} onChange={(v) => setLayer(i, { softness: v })} />
            )}
            <Slider label="Noise scale (1/m)" value={l.scale} min={0.1} max={10} step={0.1} disabled={disabled} onChange={(v) => setLayer(i, { scale: v })} />
            <Slider label="Seed" value={l.seed} min={0} max={999} step={1} disabled={disabled} onChange={(v) => setLayer(i, { seed: v })} />
            <Slider label="Texture tiling (per m)" value={l.texScale} min={0.1} max={8} step={0.1} disabled={disabled} onChange={(v) => setLayer(i, { texScale: v })} />
            {def.params.map((pd, k) =>
              pd.label === '—' ? null : (
                <Slider
                  key={k}
                  label={pd.label}
                  hint={pd.hint}
                  value={l.p[k]}
                  min={pd.min}
                  max={pd.max}
                  step={pd.step}
                  disabled={disabled}
                  onChange={(v) => {
                    const p = l.p.slice() as OverlayLayer['p'];
                    p[k] = v;
                    setLayer(i, { p });
                  }}
                />
              ),
            )}
          </details>
        );
      })}
      <div className="btn-row" style={{ flexWrap: 'wrap' }}>
        <select
          value=""
          disabled={disabled || stack.layers.length >= MAX_OVERLAY_LAYERS}
          onChange={(e) => {
            const t = e.target.value as OverlayType;
            if (t) onChange({ ...stack, layers: [...stack.layers, newLayer(t)] });
          }}
        >
          <option value="">
            {stack.layers.length >= MAX_OVERLAY_LAYERS ? `Max ${MAX_OVERLAY_LAYERS} layers` : '+ Add layer…'}
          </option>
          {(Object.keys(OVERLAY_TYPES) as OverlayType[]).map((t) => (
            <option key={t} value={t}>
              {OVERLAY_TYPES[t].label}
            </option>
          ))}
        </select>
      </div>
      <label className="field" style={{ flexDirection: 'row', display: 'flex', gap: 6, alignItems: 'center' }}>
        <input
          type="checkbox"
          checked={stack.bake}
          disabled={disabled}
          onChange={(e) => onChange({ ...stack, bake: e.target.checked })}
        />
        <span>Bake look + overlays into export maps</span>
      </label>
      <div className="btn-row">
        <button
          type="button"
          disabled={disabled || busy || !hasExport}
          title={hasExport ? 'Re-bake into the existing pack TGAs (or restore clean maps when off)' : 'Export first'}
          onClick={onBake}
        >
          {stack.bake ? 'Bake into pack now' : 'Restore clean pack maps'}
        </button>
      </div>
      {!hasExport && (
        <p className="hint" style={{ margin: '2px 0', fontSize: 12 }}>
          Bake into pack needs an exported rock. Look and overlays already show on the live proxy and are saved with Save to library / Export.
        </p>
      )}
      </Sec>
    </>
  );
}
