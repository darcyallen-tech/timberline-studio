import { ROCK_SIZES, ROCK_SIZE_METRES, applyRockSize, updateRockSizing } from '../lib/rockSizing';
import { cloneElement, isValidElement, useEffect, useRef, useState, type ReactElement } from 'react';
import CollapsibleSection from './CollapsibleSection';
import ExportConfirm from './ExportConfirm';
import FineSlider from './FineSlider';
import type {
  RockParams,
  RockShape,
  TextureMapping,
  TextureSlot,
  TextureSlotSource,
} from '../types/api';
import {
  PRESETS,
  PRESET_LABELS,
  BURY_DEPTH_MIN,
  BURY_DEPTH_MAX,
  randomSeed,
  SHAPE_GROUPS,
  SHAPE_LABELS,
  overhangMax,
} from '../lib/params';
import { SHAPE_PIECES, splitAngle, effectiveSplitGap } from '../lib/proxyRock';
import { DEFAULT_MAPPING } from '../lib/triplanar';

type Props = {
  params: RockParams;
  onChange: (next: RockParams) => void;
  onGenerate: () => void;
  /** Ctrl+S: Save to library (never onGenerate). */
  onSaveProject?: () => void;
  /** Ctrl+4 (Logs) is listed only once Logs is enabled. */
  logsEnabled?: boolean;
  /** Export to `name` (FBX + library entry). overwrite = replace an existing export folder (old one is moved aside). */
  onExport: (o: { name: string; overwrite: boolean }) => void;
  /** Export names already used in this collection (for the overwrite warning). */
  existingExportNames?: string[];
  disabled?: boolean;
  busy?: boolean;
  /** Active library asset name — required for texture overrides. */
  activeAssetName?: string | null;
  albSource?: TextureSlotSource;
  nrmSource?: TextureSlotSource;
  mgaSource?: TextureSlotSource;
  /** Resolved active set label (library name / Bake / Custom / None). */
  activeSetLabel?: string;
  onOpenTexturesLibrary?: () => void;
  onClearTextureSet?: () => void;
  onUploadTexture?: (slot: TextureSlot) => void;
  onClearTexture?: (slot: TextureSlot) => void;
  mapping?: TextureMapping;
  onMappingChange?: (next: TextureMapping) => void;
  /** Extra sections (Look / Overlays) rendered above the action buttons. */
  extra?: React.ReactNode;
  /** Export naming: {prefix}_{NN} */
  exportPrefix?: { prefix: string; defaultPrefix: string; custom: string } | null;
  onExportPrefixChange?: (prefix: string) => void;
  nextExportName?: { name: string; isNew: boolean } | null;
  /** Export name of the asset reopened from the library (enables "Update existing export"). */
  existingExportName?: string | null;
  /** Human name of the rock on screen (e.g. "River Round Granite") for the Export label. */
  rockLabel?: string | null;
  updateExisting?: boolean;
  onUpdateExistingChange?: (v: boolean) => void;
  /** Shown when export_rock.py is missing. Disables mesh export and the Blender check. */
  meshExportNote?: string;
  /** Preview export (temp Blender run, nothing numbered). */
  onPreview?: () => void;
  onCancelPreview?: () => void;
  previewRunning?: { elapsed: number; line: string } | null;
  previewStatus?: string | null;
  previewFull?: boolean;
  /** Export-only options under the Export section (e.g. Downscale textures). */
  exportOptions?: React.ReactNode;
  onPreviewFullChange?: (v: boolean) => void;
  /** Texture row (set swatch) shown at the top of the panel. */
  textureRow?: React.ReactNode;
};

function Field({
  label,
  valueLabel,
  children,
}: {
  label: string;
  valueLabel?: string;
  children: React.ReactNode;
}) {
  const isSlider = isValidElement(children) && children.type === FineSlider;
  return (
    <label className="field">
      <div className="label-row">
        <span>{label}</span>
        {valueLabel != null && !isSlider && <span className="value">{valueLabel}</span>}
      </div>
      {isSlider ? cloneElement(children as ReactElement<{ ariaLabel?: string }>, { ariaLabel: label }) : children}
    </label>
  );
}

function sourceLabel(src: TextureSlotSource | undefined): string {
  if (src === 'custom') return 'Custom';
  if (src === 'bake') return 'Bake';
  return 'None';
}

function TextureRow({
  label,
  slot,
  source,
  disabled,
  busy,
  canEdit,
  onUpload,
  onClear,
}: {
  label: string;
  slot: TextureSlot;
  source: TextureSlotSource;
  disabled?: boolean;
  busy?: boolean;
  canEdit: boolean;
  onUpload?: (slot: TextureSlot) => void;
  onClear?: (slot: TextureSlot) => void;
}) {
  return (
    <div className="tex-row">
      <div className="tex-row-meta">
        <span className="tex-label">{label}</span>
        <span className={`tex-source tex-source-${source}`}>
          {sourceLabel(source)}
        </span>
      </div>
      <div className="btn-row tight">
        <button
          type="button"
          disabled={disabled || busy || !canEdit}
          onClick={() => onUpload?.(slot)}
          title="Upload PNG / JPG / TGA / WEBP"
        >
          Upload…
        </button>
        <button
          type="button"
          className="ghost"
          disabled={disabled || busy || !canEdit || source !== 'custom'}
          onClick={() => onClear?.(slot)}
          title="Remove custom override and use bake (if exported)"
        >
          Use bake
        </button>
      </div>
    </div>
  );
}

/** Shared focus guard for every bench shortcut (R, Ctrl+E, Ctrl+S, Ctrl+1–4): no shortcut fires while a
 * text/number field, select, textarea or contenteditable has focus, or inside a dialog. Ctrl+S included. */
export function isTypingTarget(e: KeyboardEvent): boolean {
  for (const el of [document.activeElement, e.target] as (Element | null)[]) {
    const t = el as HTMLElement | null;
    if (!t || !t.tagName) continue;
    if (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return true;
    if (t.closest && t.closest('[role="dialog"], .modal')) return true;
  }
  return false;
}

export default function Controls({
  params,
  onChange,
  onGenerate,
  onSaveProject,
  logsEnabled = false,
  onExport,
  existingExportNames = [],
  disabled,
  busy,
  activeAssetName,
  albSource = 'none',
  nrmSource = 'none',
  mgaSource = 'none',
  activeSetLabel = 'None',
  onOpenTexturesLibrary,
  onClearTextureSet,
  onUploadTexture,
  onClearTexture,
  mapping = DEFAULT_MAPPING,
  onMappingChange,
  extra,
  exportPrefix,
  onExportPrefixChange,
  nextExportName,
  existingExportName,
  rockLabel,
  updateExisting,
  onUpdateExistingChange,
  onPreview,
  meshExportNote = '',
  onCancelPreview,
  previewRunning,
  previewStatus,
  previewFull,
  onPreviewFullChange,
  textureRow,
  exportOptions,
}: Props) {
  const sizeZ = Math.max(Number(params.size_z) || 0, 1e-3);
  const buryPct = Math.round((Math.abs(params.bury_depth) / sizeZ) * 100);
  const setMap = <K extends keyof TextureMapping>(k: K, v: TextureMapping[K]) =>
    onMappingChange?.({ ...mapping, [k]: v });
  const set = <K extends keyof RockParams>(key: K, value: RockParams[K]) => {
    onChange(updateRockSizing(params, key, value));
  };
  const rootRef = useRef<HTMLDivElement>(null);
  const seedRef = useRef({ set, blocked: !!(disabled || busy) });
  seedRef.current = { set, blocked: !!(disabled || busy) };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'r' && e.key !== 'R') return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      if (isTypingTarget(e)) return;
      // Only while the rock bench is visible (not on the Textures tab).
      if (!rootRef.current || rootRef.current.offsetParent === null) return;
      if (seedRef.current.blocked) return;
      e.preventDefault();
      seedRef.current.set('seed', randomSeed());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // Ctrl+E Export, Ctrl+S Save. Ignored while any text/number field (or contenteditable) has focus — Ctrl+S included.
  const kbRef = useRef<{ exportNow: () => void; save: () => void; blocked: boolean }>({ exportNow: () => {}, save: () => {}, blocked: true });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.repeat) return;
      const k = e.key.toLowerCase();
      if (k !== 'e' && k !== 's') return;
      if (isTypingTarget(e)) return;
      if (!rootRef.current || rootRef.current.offsetParent === null) return;
      e.preventDefault();
      if (kbRef.current.blocked) return;
      if (k === 'e') kbRef.current.exportNow();
      else kbRef.current.save();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const canTex = Boolean(activeAssetName);
  const hasAsset = Boolean(activeAssetName);
  const [confirmPreview, setConfirmPreview] = useState(false);
  const [exportDraft, setExportDraft] = useState<string | null>(null);
  const taken = new Set(existingExportNames.map((n) => n.toLowerCase()));
  const nextFree = nextExportName && !taken.has(nextExportName.name.toLowerCase()) ? nextExportName.name : null;
  kbRef.current = {
    exportNow: () => setExportDraft(nextFree ?? nextExportName?.name ?? ''),
    save: () => onSaveProject?.(),
    blocked: Boolean(disabled || busy || previewRunning || exportDraft !== null),
  };
  
  const pieceRange = SHAPE_PIECES[params.shape ?? 'boulder'];
  const ovhMax = overhangMax(params.shape);

  return (
    <div ref={rootRef} className="panel">
      <div className="panel-header">Controls</div>
      <div className="panel-body">
        {textureRow}
        <CollapsibleSection id="rocks.preset" title="Preset" defaultOpen>
        <Field label="Character">
          <select
            value={params.preset}
            disabled={disabled || busy}
            onChange={(e) =>
              set('preset', e.target.value as RockParams['preset'])
            }
          >
            {PRESETS.map((p) => (
              <option key={p} value={p}>
                {PRESET_LABELS[p]}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Shape">
          <select
            value={params.shape ?? 'boulder'}
            disabled={disabled || busy}
            onChange={(e) => {
              const shape = e.target.value as RockShape;
              onChange(updateRockSizing({ ...params, overhang: Math.min(params.overhang, overhangMax(shape)) }, 'shape', shape));
            }}
          >
            {SHAPE_GROUPS.map((g) => (
              <optgroup key={g.label} label={g.label}>
                {g.shapes.map((sh) => (
                  <option key={sh} value={sh}>
                    {SHAPE_LABELS[sh]}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </Field>
        <Field label="Style">
          <select
            value={params.rock_style ?? 'classic'}
            disabled={disabled || busy}
            onChange={(e) => set('rock_style', e.target.value as 'classic' | 'jagged')}
            title="Jagged: fractured facets with crisp edges (new). Classic: the original rounded noise rock."
          >
            <option value="jagged">Jagged (fractured facets)</option>
            <option value="classic">Classic (rounded noise)</option>
          </select>
        </Field>
        {(params.rock_style ?? 'classic') === 'jagged' && (
          <>
            <Field label="Layered slabs">
              <select
                value={params.jagged_slabs ?? 'auto'}
                disabled={disabled || busy}
                onChange={(e) => set('jagged_slabs', e.target.value as 'auto' | 'on' | 'off')}
              >
                <option value="auto">Auto (spires)</option>
                <option value="on">On</option>
                <option value="off">Off</option>
              </select>
            </Field>
            <Field label="Sharp edge angle" valueLabel={`${Math.round(params.sharp_angle ?? 30)}°`}>
              <FineSlider
                min={10}
                max={60}
                step={1}
                value={params.sharp_angle ?? 30}
                disabled={disabled || busy}
                onChange={(e) => set('sharp_angle', Number(e.target.value))}
              />
            </Field>
            <div className="hint">Viewport proxy shows planar-cut jagged geometry; Preview/Export applies this exact sharp-edge angle.</div>
          </>
        )}
        {pieceRange && (
          <Field
            label="Piece count"
            valueLabel={(params.piece_count ?? 0) > 0 ? String(params.piece_count) : `auto (${pieceRange[2]})`}
          >
            <FineSlider
              min={0}
              max={pieceRange[1]}
              step={1}
              value={Math.min(params.piece_count ?? 0, pieceRange[1])}
              disabled={disabled || busy}
              onChange={(e) => {
                const n = Number(e.target.value);
                set('piece_count', n > 0 ? Math.max(pieceRange[0], n) : 0);
              }}
            />
          </Field>
        )}
        {params.shape === 'boulder_cluster' && (
          <Field label="Cluster spread" valueLabel={(params.cluster_spread ?? 0.5).toFixed(3)}>
            <FineSlider
              min={0}
              max={1}
              step={0.005}
              defaultValue={0.5}
              value={params.cluster_spread ?? 0.5}
              disabled={disabled || busy}
              onChange={(e) => set('cluster_spread', Number(e.target.value))}
            />
            <p className="hint" style={{ opacity: 0.6 }}>0 fused lump · 0.5 touching · 1 small gaps</p>
          </Field>
        )}
        {params.shape === 'split_boulder' && (
          <>
          <Field label="Split angle" valueLabel={`${splitAngle(params).toFixed(1)}°`}>
            <FineSlider
              min={0}
              max={30}
              step={0.1}
              defaultValue={12}
              value={splitAngle(params)}
              disabled={disabled || busy}
              onChange={(e) => set('split_angle', Number(e.target.value))}
            />
          </Field>
          <Field
            label={params.split_gap == null ? 'Split gap (auto)' : 'Split gap'}
            valueLabel={effectiveSplitGap(params).toFixed(2)}
          >
            <FineSlider
              min={0}
              max={0.3}
              step={0.005}
              defaultValue={splitAngle(params) > 0 ? 0 : 0.16}
              value={effectiveSplitGap(params)}
              disabled={disabled || busy}
              onChange={(e) => set('split_gap', Number(e.target.value))}
            />
            {params.split_gap != null && (
              <button type="button" className="link" disabled={disabled || busy} onClick={() => onChange({ ...params, split_gap: undefined })}>
                Reset gap to auto
              </button>
            )}
          </Field>
          </>
        )}

        </CollapsibleSection>
        <CollapsibleSection id="rocks.size" title="Size (m)" defaultOpen>
        <div className="button-row" style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {ROCK_SIZES.map(size => <button key={size} type="button" className={params.size_category === size ? 'primary' : 'ghost'}
            disabled={disabled || busy} title={`Starting longest dimension ${ROCK_SIZE_METRES[size]} m; proportions follow shape`}
            onClick={() => onChange(applyRockSize(params, size))}>{size.charAt(0).toUpperCase() + size.slice(1)}</button>)}
        </div>
        {!params.size_category && <p className="hint">Saved/manual size ? pick a category to apply new defaults.</p>}
        <Field label="Seed size variation" valueLabel={`${Math.round((params.size_variation ?? 0) * 100)}%`}>
          <FineSlider min={0} max={0.35} step={0.01} value={params.size_variation ?? 0} disabled={disabled || busy}
            onChange={e => set('size_variation', Number(e.target.value))} />
        </Field>
        <p className="hint">Seed varies X/Y/Z independently. Sliders show the resulting dimensions; 0% locks size.</p>
        <Field label="Size X" valueLabel={params.size_x.toFixed(2)}>
          <FineSlider
            min={0.05}
            max={50}
            step={0.05}
            value={params.size_x}
            disabled={disabled || busy}
            onChange={(e) => set('size_x', Number(e.target.value))}
          />
        </Field>
        <Field label="Size Y" valueLabel={params.size_y.toFixed(2)}>
          <FineSlider
            min={0.05}
            max={50}
            step={0.05}
            value={params.size_y}
            disabled={disabled || busy}
            onChange={(e) => set('size_y', Number(e.target.value))}
          />
        </Field>
        <Field label="Size Z" valueLabel={params.size_z.toFixed(2)}>
          <FineSlider
            min={0.05}
            max={50}
            step={0.05}
            value={params.size_z}
            disabled={disabled || busy}
            onChange={(e) => set('size_z', Number(e.target.value))}
          />
        </Field>

        </CollapsibleSection>
        <CollapsibleSection id="rocks.shape" title="Surface detail">
        <Field
          label="Smooth → Jagged"
          valueLabel={params.smooth_jagged.toFixed(2)}
        >
          <FineSlider
            min={0}
            max={1}
            step={0.01}
            value={params.smooth_jagged}
            disabled={disabled || busy}
            onChange={(e) => set('smooth_jagged', Number(e.target.value))}
          />
        </Field>
        <Field label={ovhMax < 1 ? `Overhang (max ${ovhMax} for this shape)` : "Overhang"} valueLabel={params.overhang.toFixed(2)}>
          <FineSlider
            min={0}
            max={ovhMax}
            step={0.01}
            value={Math.min(params.overhang, ovhMax)}
            disabled={disabled || busy}
            onChange={(e) => set('overhang', Number(e.target.value))}
          />
        </Field>
        <Field label="Slope (preview)" valueLabel={`${Math.round(params.slope_deg ?? 0)}°`}>
          <FineSlider
            min={0}
            max={60}
            step={1}
            value={params.slope_deg ?? 0}
            disabled={disabled || busy}
            onChange={(e) => set('slope_deg', Number(e.target.value))}
          />
        </Field>
        {params.overhang > 0 && !(params.slope_deg ?? 0) && (
          <p className="hint">Overhang rocks are outcrops for steep ground — try Slope 30–45° to see it jut out of the hillside.</p>
        )}
        <Field label="Cracks" valueLabel={params.cracks.toFixed(2)}>
          <FineSlider
            min={0}
            max={1}
            step={0.01}
            value={params.cracks}
            disabled={disabled || busy}
            onChange={(e) => set('cracks', Number(e.target.value))}
          />
        </Field>

        </CollapsibleSection>
        <CollapsibleSection id="rocks.origin" title="Origin">
        <label className="field"><span>Auto-sink</span><input type="checkbox" checked={params.auto_sink === true}
          disabled={disabled || busy} onChange={e => set('auto_sink', e.target.checked)} /></label>
        <p className="hint">Auto scales burial with rock height and size category. Adjusting depth switches to manual.</p>
        <Field
          label="Bury depth"
          valueLabel={`${params.bury_depth.toFixed(2)} m · ${buryPct}%`}
        >
          <FineSlider
            min={BURY_DEPTH_MIN}
            max={BURY_DEPTH_MAX}
            step={0.01}
            value={params.bury_depth}
            disabled={disabled || busy}
            onChange={(e) => set('bury_depth', Number(e.target.value))}
          />
        </Field>
        {buryPct > 25 && (
          <p className="hint" style={{ opacity: 0.6 }}>
            {buryPct}% {params.bury_depth < 0 ? 'buried' : 'floating'}
          </p>
        )}
        <p className="hint">
          0 = flush on the ground. Negative sinks it for hillsides (e.g. −0.5); a small positive value floats it. The mesh moves, the origin stays at 0, 0, 0.
        </p>

        </CollapsibleSection>
        <CollapsibleSection id="rocks.mesh" title="Mesh / Bake">
        <Field label="Face budget" valueLabel={String(params.face_budget)}>
          <FineSlider
            min={200}
            max={30000}
            step={100}
            value={params.face_budget}
            disabled={disabled || busy}
            onChange={(e) => set('face_budget', Number(e.target.value))}
          />
        </Field>
        <Field label="Texture res">
          <select
            value={params.texture_res ?? 1024}
            disabled={disabled || busy}
            onChange={(e) =>
              set(
                'texture_res',
                Number(e.target.value) as RockParams['texture_res'],
              )
            }
          >
            <option value={512}>512</option>
            <option value={1024}>1024</option>
            <option value={2048}>2048</option>
          </select>
        </Field>
        <Field
          label="Bake samples"
          valueLabel={String(params.bake_samples ?? 24)}
        >
          <FineSlider
            min={4}
            max={256}
            step={1}
            value={params.bake_samples ?? 24}
            disabled={disabled || busy}
            onChange={(e) => set('bake_samples', Number(e.target.value))}
          />
        </Field>
        <p className="tp-pointer">Texture: swatch above. Mapping, surface, look and overlays (with bake) are in the Textures panel at the top-left of the viewport.</p>

        {extra}

        </CollapsibleSection>
        <CollapsibleSection id="rocks.export" title="Export · name prefix, downscale">
        <Field label="Name prefix">
          <input
            type="text"
            key={exportPrefix?.custom ?? ''}
            defaultValue={exportPrefix?.custom ?? ''}
            placeholder={exportPrefix?.defaultPrefix ?? 'Collection name'}
            disabled={disabled || busy || !onExportPrefixChange}
            onBlur={(e) => {
              const v = e.target.value.replace(/[^A-Za-z0-9_-]/g, '');
              if (v !== (exportPrefix?.custom ?? '')) onExportPrefixChange?.(v);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            }}
          />
        </Field>
        {exportPrefix?.custom && <button type="button" className="link" disabled={disabled || busy}
          onClick={() => onExportPrefixChange?.('')}>Reset to default</button>}
        {nextExportName && (
          <p className="hint" style={{ opacity: 0.8 }}>
            Next export: <strong>{nextExportName.name}</strong>
          </p>
        )}
        {exportOptions}
        </CollapsibleSection>
        <details className="shortcut-spot">
          <summary>Shortcuts</summary>
          <dl className="shortcut-legend" aria-label="Rock shortcuts">
            <dt>?</dt><dd>All shortcuts</dd>
            <dt>R</dt><dd>Randomize seed</dd>
            <dt>Ctrl+E</dt><dd>Export</dd>
            <dt>Ctrl+S</dt><dd>Save to library</dd>
            <dt>{logsEnabled ? 'Ctrl+1\u20134' : 'Ctrl+1\u20133'}</dt><dd>Category tabs</dd>
          </dl>
        </details>
      </div>
      <div className="seed-footer action-footer">
        {meshExportNote ? <p className="hint" role="status">{meshExportNote}</p> : null}
        {exportDraft !== null ? (
          <ExportConfirm
            initialName={exportDraft}
            existingNames={existingExportNames}
            nextName={nextExportName?.name ?? null}
            onCancel={() => setExportDraft(null)}
            onConfirm={(o) => {
              setExportDraft(null);
              onExport(o);
            }}
            note="Builds the FBX pack with Blender and saves the rock to the library."
          />
        ) : (
          <button
            type="button"
            className="action-big primary"
            disabled={disabled || busy || !!previewRunning || !!meshExportNote}
            onClick={() => setExportDraft(nextFree ?? nextExportName?.name ?? '')}
            title={`Exports ${rockLabel || 'this rock'} to ${nextExportName?.name ?? 'the next {Prefix}_{NN}'}${nextExportName?.isNew ? ' (a new pack)' : ''}: FBX pack via Blender, and saves the rock to the library. Shortcut: Ctrl+E`}
          >
            {`Export ${rockLabel || 'rock'}${nextExportName ? ` → ${nextExportName.name}` : ''}`}
            {nextExportName?.isNew && <span className="export-note">new pack</span>}
            <kbd className="kbd-hint">Ctrl+E</kbd>
          </button>
        )}
        {exportDraft === null && nextExportName && (
          <p className="hint export-pack-hint">
            {nextExportName.isNew
              ? `Creates a new pack. The selected card is the source settings.`
              : `Updates ${nextExportName.name}`}
          </p>
        )}
        <div className="action-row">
          <input
            type="number"
            className="seed-field"
            aria-label="Seed"
            title="Seed"
            min={0}
            max={1_000_000}
            value={params.seed}
            disabled={disabled || busy}
            onChange={(e) => set('seed', Number(e.target.value) || 0)}
          />
          <button
            type="button"
            disabled={disabled || busy}
            onClick={() => set('seed', randomSeed())}
            title="New random seed. Shortcut: R"
          >
            Randomize seed <kbd className="kbd-hint">R</kbd>
          </button>
          {previewRunning ? (
            <button type="button" onClick={onCancelPreview} title="Stop the Blender check">
              Cancel check ({Math.round(previewRunning.elapsed)}s)
            </button>
          ) : !confirmPreview ? (
            <button
              type="button"
              disabled={disabled || busy || !onPreview || !!meshExportNote}
              onClick={() => setConfirmPreview(true)}
              title="Run the real Blender export into a temp folder and show it (not numbered, not in the exports folder)"
            >
              Check mesh in Blender
            </button>
          ) : null}
        </div>
        {confirmPreview && !previewRunning && (
          <div className="action-confirm-box" role="group" aria-label="Check mesh in Blender">
            <label className="hint" style={{ display: 'flex', gap: 6, alignItems: 'center', margin: 0, fontSize: 12 }}>
              <input type="checkbox" checked={!!previewFull} onChange={(e) => onPreviewFullChange?.(e.target.checked)} />
              Full quality (slower; Export then reuses it)
            </label>
            <div className="action-row">
              <button type="button" className="primary" disabled={disabled || busy || !onPreview || !!meshExportNote} onClick={() => { setConfirmPreview(false); onPreview?.(); }} title="Starts a Blender run">
                Run check
              </button>
              <button type="button" onClick={() => setConfirmPreview(false)}>Cancel</button>
            </div>
          </div>
        )}
        {previewRunning ? (
          <p className="hint" style={{ fontSize: 12, margin: '2px 0', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {previewRunning.line}
          </p>
        ) : previewStatus ? (
          <p className="hint" style={{ fontSize: 12, margin: '2px 0' }}>{previewStatus}</p>
        ) : null}
        <button
          type="button"
          className="link-btn"
          disabled={disabled || busy}
          onClick={onGenerate}
          title="Write the current settings (and texture) as a library asset, without running Blender."
        >
          Save to library
        </button>
      </div>
    </div>
  );
}

/** Viewport mapping controls (moved into the floating Textures panel; same behaviour as the old sidebar block). */
export function TextureMappingControls({
  mapping,
  onMappingChange,
  canTex,
}: {
  mapping: TextureMapping;
  onMappingChange?: (m: TextureMapping) => void;
  canTex: boolean;
}) {
  const setMap = <K extends keyof TextureMapping>(k: K, v: TextureMapping[K]) => onMappingChange?.({ ...mapping, [k]: v });
  return (
        <details className="tp-section tex-mapping-sec">
          <summary className="section-title">Mapping</summary>
          <div className="tex-mapping">
          <Field label="Mapping">
            <select
              value={mapping.mode}
              disabled={!canTex}
              onChange={(e) => setMap('mode', e.target.value as TextureMapping['mode'])}
            >
              <option value="triplanar">Triplanar (box projection, no seams)</option>
              <option value="uv">UV (mesh / FBX UVs)</option>
            </select>
          </Field>
          {mapping.mode === 'triplanar' && (
            <>
              <Field label="Scale (tiles / m)" valueLabel={mapping.scale.toFixed(2)}>
                <FineSlider
                  min={0.1}
                  max={4}
                  step={0.05}
                  value={mapping.scale}
                  disabled={!canTex}
                  onChange={(e) => setMap('scale', Number(e.target.value))}
                />
              </Field>
              <Field label="Rotation" valueLabel={`${Math.round(mapping.rotation)}°`}>
                <FineSlider
                  min={0}
                  max={360}
                  step={1}
                  value={mapping.rotation}
                  disabled={!canTex}
                  onChange={(e) => setMap('rotation', Number(e.target.value))}
                />
              </Field>
              <Field label="Blend sharpness" valueLabel={mapping.blend.toFixed(1)}>
                <FineSlider
                  min={1}
                  max={16}
                  step={0.5}
                  value={mapping.blend}
                  disabled={!canTex}
                  onChange={(e) => setMap('blend', Number(e.target.value))}
                />
              </Field>
              <p className="hint">Viewport only — exported FBX keeps its baked UVs.</p>
            </>
          )}
        </div>
        </details>
  );
}

/** "Replace single map" rows (Upload… / Use bake) for the Rocks Textures panel. */
export function SingleMapRows({
  albSource,
  nrmSource,
  mgaSource,
  disabled,
  busy,
  canTex,
  onUploadTexture,
  onClearTexture,
}: {
  albSource: TextureSlotSource;
  nrmSource: TextureSlotSource;
  mgaSource: TextureSlotSource;
  disabled: boolean;
  busy: boolean;
  canTex: boolean;
  onUploadTexture?: (slot: TextureSlot) => void;
  onClearTexture?: (slot: TextureSlot) => void;
}) {
  return (
        <details className="tex-advanced">
          <summary>Replace single map</summary>
          <p className="hint">
            Power-user: override one slot. Prefer the Textures Library for full
            sets.
          </p>
          <TextureRow
            label="Albedo"
            slot="alb"
            source={albSource}
            disabled={disabled}
            busy={busy}
            canEdit={canTex}
            onUpload={onUploadTexture}
            onClear={onClearTexture}
          />
          <TextureRow
            label="Normal"
            slot="nrm"
            source={nrmSource}
            disabled={disabled}
            busy={busy}
            canEdit={canTex}
            onUpload={onUploadTexture}
            onClear={onClearTexture}
          />
          <TextureRow
            label="MGA"
            slot="mga"
            source={mgaSource}
            disabled={disabled}
            busy={busy}
            canEdit={canTex}
            onUpload={onUploadTexture}
            onClear={onClearTexture}
          />
        </details>
  );
}
