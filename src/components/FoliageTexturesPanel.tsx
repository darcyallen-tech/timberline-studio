import { useEffect, useMemo, useState, type ReactNode } from 'react';
import CollapsibleSection from './CollapsibleSection';
import FineSlider from './FineSlider';
import { SetSwatch, useThumb, isOverlaySet, type PickerScope } from './TexturePanel';
import type { TextureSetInfo } from '../types/api';
import type { SlotSpec } from '../lib/textureSlots';
import { LEAF_ATLAS, TEX_DEFAULT, isActive, retintPreview, type FoliageTexSlot, type FoliageTexSlotId, type FoliageTextures } from '../lib/foliageTextures';
import { compareVersions } from '../lib/exporterVersion';

/**
 * 0.1.28: 'Current' is re-read after every build (`buildRev`, no stale renderer thumb when a pack is rewritten in place) and
 *         flagged when the shown build came from an older exporter than the one installed. Docked to the viewport's right edge.
 * 0.1.27: `floating` renders it as its own collapsible Textures panel docked over the viewport (same shell as the Rocks /
 *         Trees TexturePanel), instead of a section of the Shape side panel.
 * 0.1.25: one-line intro + '?' tooltip; thumbnails 'Current' / 'Preview'; Reset tint / Use built-in only when overridden.
 * 0.1.23 (P5): Foliage > Bush / plant > Textures. One row per slot (leaf/card atlas, bark/stem strip):
 * built-in code-drawn default · a Textures Library set (same picker as the Textures tab) · the user's own image,
 * then hue / saturation / value retint with a live preview. Saved per preset (this PC) and per project (collection).
 * Export: tree_exporter/tex_override.py writes the result as the uncompressed 32-bit TGA albedo of the |TN leaf / |PN bark material.
 */
const SPEC: Record<FoliageTexSlotId, SlotSpec> = {
  leaf: { id: 'leaf', label: 'Leaf / card atlas', accept: 'alpha', maps: ['alb'], emptyLabel: 'Built-in (code-drawn)', hint: `Leaf/card atlas ${LEAF_ATLAS.w}×${LEAF_ATLAS.h}, 2×2 cells, alpha cut-out (|TN).` },
  bark: { id: 'bark', label: 'Bark / stem', accept: 'opaque', maps: ['alb'], emptyLabel: 'Built-in (code-drawn)', hint: 'Bark / stem strip on canes, stems and stubs (|PN).' },
};
const FOLIAGE_SCOPE: PickerScope = { label: 'Foliage & bark', test: (s) => !isOverlaySet(s) && /(foliage|bush|leaf|leaves|bark|plant|tree)/i.test(`${s.folder ?? ''}/${s.name}`) };

function TexThumb({ url, w, h, label }: { url: string | null; w: number; h: number; label: string }) {
  return (
    <figure className="ftx-fig" style={{ margin: 0, textAlign: 'center' }}>
      <span className="tp-thumb ftx-checker" style={{ width: w, height: h, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
        {url ? <img src={url} alt={label} draggable={false} style={{ width: '100%', height: '100%', objectFit: 'contain' }} /> : <span className="tp-thumb-empty">—</span>}
      </span>
      <figcaption className="hint" style={{ fontSize: 10, margin: '2px 0 0' }}>{label}</figcaption>
    </figure>
  );
}

function SlotEditor({
  id,
  slot,
  builtPath,
  buildRev,
  sets,
  disabled,
  onChange,
  onStatus,
}: {
  buildRev: string;
  id: FoliageTexSlotId;
  slot: FoliageTexSlot;
  /** The texture the last preview/export wrote ({name}_leaf_alb.tga / _bark_alb.tga), if any. */
  builtPath: string | null;
  sets: TextureSetInfo[];
  disabled?: boolean;
  onChange: (s: FoliageTexSlot) => void;
  onStatus: (m: string, tone?: 'ok' | 'err' | 'busy' | 'idle') => void;
}) {
  const api = window.rockStudio;
  const set = (patch: Partial<FoliageTexSlot>) => onChange({ ...slot, ...patch });
  const builtUrl = useThumb(builtPath, buildRev);
  const srcUrl = useThumb(slot.source === 'default' ? builtPath : slot.path ?? null, slot.source === 'default' ? buildRev : '');
  const [result, setResult] = useState<string | null>(null);
  const w = id === 'leaf' ? 64 : 64, h = id === 'leaf' ? 128 : 128;
  const useBuiltAlpha = id === 'leaf' && (slot.source === 'default' || slot.alpha !== 'image');
  useEffect(() => {
    let live = true;
    if (!srcUrl) return setResult(null);
    void retintPreview(srcUrl, id === 'leaf' ? LEAF_ATLAS.w / 2 : 64, id === 'leaf' ? LEAF_ATLAS.h / 2 : 256, slot.hue, slot.sat, slot.val, useBuiltAlpha ? builtUrl : null)
      .then((u) => live && setResult(u))
      .catch(() => live && setResult(null));
    return () => {
      live = false;
    };
  }, [srcUrl, builtUrl, slot.hue, slot.sat, slot.val, useBuiltAlpha, id]);

  const loadFile = async () => {
    if (!api) return;
    const f = await api.selectFile({ title: `Load ${SPEC[id].label} image`, filters: [{ name: 'Images', extensions: id === 'leaf' ? ['png', 'tga'] : ['png', 'tga', 'jpg', 'jpeg'] }] });
    if (!f) return;
    set({ source: 'file', path: f, setId: null, alpha: id === 'leaf' ? 'image' : 'builtin' });
    onStatus(`${SPEC[id].label}: ${f.split(/[\\/]/).pop()} (preview or export to apply)`, 'ok');
  };
  const cur = slot.setId ? sets.find((s) => s.id === slot.setId) : undefined;
  const fmtH = `${slot.hue > 0 ? '+' : ''}${Math.round(slot.hue)}°`;
  return (
    <div className="ftx-slot" data-slot={id} style={{ borderTop: '1px solid var(--border)', paddingTop: 6, marginTop: 6 }}>
      <div className="label-row" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <strong style={{ fontSize: 12 }} title={SPEC[id].hint}>{SPEC[id].label}</strong>
        {isActive(slot) ? <span className="tp-note tp-note-amber" style={{ fontSize: 10 }}>Override</span> : <span className="hint" style={{ fontSize: 10 }}>Default</span>}
      </div>
      <div style={{ display: 'flex', gap: 8, margin: '4px 0' }}>
        <TexThumb url={builtUrl} w={w} h={h} label={builtPath ? 'Current' : 'Preview to see'} />
        <TexThumb url={result} w={w} h={h} label="Preview" />
      </div>
      <label className="field">
        <div className="label-row"><span>Source</span></div>
        <select
          value={slot.source}
          disabled={disabled}
          aria-label={`${SPEC[id].label} source`}
          onChange={(e) => {
            const v = e.target.value as FoliageTexSlot['source'];
            if (v === 'file') void loadFile();
            else set({ source: v, ...(v === 'default' ? { path: null, setId: null } : {}) });
          }}
        >
          <option value="default">Built-in (code-drawn)</option>
          <option value="library">Textures Library set…</option>
          <option value="file">My image…</option>
        </select>
      </label>
      {slot.source === 'library' && (
        <div className="field" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <SetSwatch
            sets={sets}
            size={40}
            slot={{
              spec: SPEC[id],
              setId: slot.setId ?? null,
              valueLabel: cur ? undefined : 'Pick a set',
              scope: FOLIAGE_SCOPE,
              recentKey: `rs.bush.tex.recent.${id}`,
              onPick: (sid) => {
                const s = sid ? sets.find((x) => x.id === sid) : null;
                if (!s?.albPath) return set({ source: 'default', path: null, setId: null });
                set({ source: 'library', setId: s.id, path: s.albPath, alpha: id === 'leaf' ? 'image' : 'builtin' });
              },
            }}
          />
        </div>
      )}
      {slot.source === 'file' && (
        <div className="btn-row tight">
          <button type="button" disabled={disabled} onClick={() => void loadFile()}>Load image…</button>
          <span className="hint" style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis' }} title={slot.path ?? ''}>{slot.path ? slot.path.split(/[\\/]/).pop() : 'No image'}</span>
        </div>
      )}
      {id === 'leaf' && slot.source !== 'default' && (
        <label className="field" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input type="checkbox" checked={slot.alpha === 'image'} disabled={disabled} onChange={(e) => set({ alpha: e.target.checked ? 'image' : 'builtin' })} />
          <span>Use the image's own alpha (off = built-in card cut-out)</span>
        </label>
      )}
      <label className="field">
        <div className="label-row"><span>Hue</span><span className="value">{fmtH}</span></div>
        <FineSlider min={-180} max={180} step={1} value={slot.hue} defaultValue={0} ariaLabel={`${id} hue`} disabled={disabled} onChange={(e) => set({ hue: Number(e.target.value) })} />
      </label>
      <label className="field">
        <div className="label-row"><span>Saturation</span><span className="value">{slot.sat.toFixed(2)}×</span></div>
        <FineSlider min={0} max={2} step={0.01} value={slot.sat} defaultValue={1} ariaLabel={`${id} saturation`} disabled={disabled} onChange={(e) => set({ sat: Number(e.target.value) })} />
      </label>
      <label className="field">
        <div className="label-row"><span>Value</span><span className="value">{slot.val.toFixed(2)}×</span></div>
        <FineSlider min={0} max={2} step={0.01} value={slot.val} defaultValue={1} ariaLabel={`${id} value`} disabled={disabled} onChange={(e) => set({ val: Number(e.target.value) })} />
      </label>
      {isActive(slot) && (
      <div className="btn-row tight" style={{ display: 'flex', flexWrap: 'nowrap', gap: 6 }}>
        <button type="button" className="ghost" disabled={disabled || (slot.hue === 0 && slot.sat === 1 && slot.val === 1)} onClick={() => set({ hue: 0, sat: 1, val: 1 })}>Reset tint</button>
        <button type="button" className="ghost" disabled={disabled || !isActive(slot)} onClick={() => onChange({ ...TEX_DEFAULT })}>Use built-in</button>
      </div>
      )}
    </div>
  );
}

export default function FoliageTexturesPanel({
  preset,
  textures,
  onChange,
  packDir,
  packName,
  hasBark,
  projectSaved,
  disabled,
  onStatus,
  floating = false,
  buildRev = '',
  builtBy = null,
}: {
  floating?: boolean;
  /** Changes on every Preview / Export (re-reads 'Current'). */
  buildRev?: string;
  /** manifest.exporter of the shown build, e.g. "export_bush v1.12.0". */
  builtBy?: string | null;
  preset: string;
  textures: FoliageTextures;
  onChange: (t: FoliageTextures) => void;
  packDir: string | null;
  packName: string | null;
  /** False for rigs without a bark/stem material (e.g. some tussocks): the bark row is still shown but notes it. */
  hasBark: boolean;
  /** Where the choice is stored ("this PC" / project file path). */
  projectSaved: string | null;
  disabled?: boolean;
  onStatus: (m: string, tone?: 'ok' | 'err' | 'busy' | 'idle') => void;
}) {
  const api = window.rockStudio;
  const [sets, setSets] = useState<TextureSetInfo[]>([]);
  useEffect(() => {
    if (!api?.listTextureSets) return;
    void api.listTextureSets({}).then((l) => setSets(l.filter((s) => s.kind === 'library'))).catch(() => setSets([]));
  }, [api]);
  const built = useMemo(() => {
    const p = (tag: string) => (packDir && packName ? `${packDir}/${packName}_${tag}_alb.tga` : null);
    return { leaf: p('leaf'), bark: hasBark ? p('bark') : null };
  }, [packDir, packName, hasBark]);
  const n = (['leaf', 'bark'] as const).filter((k) => isActive(textures[k])).length;
  const curExp = (typeof __EXPORTER_CURRENT__ !== 'undefined' ? __EXPORTER_CURRENT__.export_bush : '') || '';
  const builtVer = /v(\d+(?:\.\d+)*[a-z]*)/i.exec(builtBy ?? '')?.[1] ?? '';
  const oldBuild = Boolean(packDir && builtVer && curExp && compareVersions(builtVer, curExp) !== 0);
  const title = `Textures${n ? ` (${n} override${n > 1 ? 's' : ''})` : ''}`;
  const body = (<>
      <p className="hint" style={{ opacity: 0.7, marginTop: 0, fontSize: 11, display: 'flex', gap: 6, alignItems: 'center' }}>
        <span>Code-drawn by default. Load your own image or a Library set.</span>
        <span
          className="ftx-help"
          tabIndex={0}
          aria-label="About foliage textures"
          title={`Pick a Textures Library set or load your own image (yours or openly licensed), then retint. Leaf images use the built-in 2×2 cell layout (${LEAF_ATLAS.w}×${LEAF_ATLAS.h}). Export writes uncompressed TGA with alpha. "Current" = the texture of this species' last preview/export; "Preview" = the result with your source and tint.`}
          style={{ cursor: 'help', border: '1px solid var(--border-strong)', borderRadius: '50%', width: 14, height: 14, lineHeight: '12px', textAlign: 'center', fontSize: 10, flex: '0 0 auto' }}
        >?</span>
      </p>
      {oldBuild && (
        <p className="tp-note tp-note-amber" style={{ fontSize: 11, margin: '2px 0' }} title={`Installed exporter: export_bush v${curExp}`}>
          "Current" is from an older build ({builtBy}). Preview again to see the current atlas.
        </p>
      )}
      {(['leaf', 'bark'] as const).map((k) => (
        <SlotEditor
          key={`${preset}.${k}`}
          id={k}
          slot={{ ...TEX_DEFAULT, ...(textures[k] ?? {}) }}
          builtPath={built[k]}
          buildRev={buildRev}
          sets={sets}
          disabled={disabled || (k === 'bark' && !hasBark)}
          onStatus={onStatus}
          onChange={(s) => onChange({ ...textures, [k]: s })}
        />
      ))}
      {!hasBark && <p className="hint" style={{ fontSize: 11 }}>This plant has no bark/stem material.</p>}
      <p className="hint" style={{ fontSize: 10, opacity: 0.7 }} title={projectSaved ?? ''}>
        Saved for {preset} on this PC{projectSaved ? ' and in the project (foliage_textures.json)' : ''}.
      </p>
</>);
  if (floating) return <FloatingShell title={title}>{body}</FloatingShell>;
  return (
    <CollapsibleSection id="foliage.bush.textures" title={title} defaultOpen>
      {body}
    </CollapsibleSection>
  );
}

/** 0.1.28: docked right-hand column beside the viewport (model stays visible); same collapsible header + memory key as the Rocks / Trees TexturePanel. */
/** Was: same floating, collapsible shell (and collapsed memory key scheme) as the Rocks / Trees TexturePanel. */
function FloatingShell({ title, children }: { title: string; children: ReactNode }) {
  const storeKey = 'rockStudio.texPanel.collapsed.Foliage';
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(storeKey) === '1');
  useEffect(() => {
    localStorage.setItem(storeKey, collapsed ? '1' : '0');
  }, [collapsed]);
  return (
    <section className={`ftx-dock${collapsed ? ' collapsed' : ''}`} aria-label="Foliage textures" onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <header className="tp-head" onClick={() => setCollapsed((c) => !c)} title={collapsed ? 'Show textures' : 'Collapse to the right edge'}>
        <span className="tp-title">{title}</span>
        <span className="tp-caret" aria-hidden>
          {collapsed ? '◂' : '▸'}
        </span>
      </header>
      {!collapsed && <div className="tp-body">{children}</div>}
    </section>
  );
}
