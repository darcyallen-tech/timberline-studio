import { createPortal } from 'react-dom';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { TextureSetInfo } from '../types/api';
import { setFitsSlot, type MapKind, type SlotSpec } from '../lib/textureSlots';
import { canAssignToSpeciesSlot } from '../lib/texturePickerScope';

/* ——— thumbnails (main process converts TGA → PNG) ——— */
const thumbCache = new Map<string, Promise<string | null>>();
/** `rev` (0.1.28): bumps the renderer cache for a path that was rewritten in place (re-export / overwrite to the same file). */
export function useThumb(path: string | null | undefined, rev = ''): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setUrl(null);
    const api = window.rockStudio;
    if (!path || !api) return;
    const ck = rev ? `${path}|${rev}` : path;
    let p = thumbCache.get(ck);
    if (!p) {
      p = api.thumbAsDataUrl(path).catch(() => null);
      thumbCache.set(ck, p);
    }
    void p.then((u) => live && setUrl(u));
    return () => {
      live = false;
    };
  }, [path, rev]);
  return url;
}
export function clearThumbCache() {
  thumbCache.clear();
}

function Thumb({ path, size, title, empty }: { path: string | null | undefined; size: number; title?: string; empty?: string }) {
  const url = useThumb(path);
  return (
    <span className="tp-thumb" style={{ width: size, height: size }} title={title}>
      {url ? <img src={url} alt="" draggable={false} /> : <span className="tp-thumb-empty">{path ? '…' : empty ?? '—'}</span>}
    </span>
  );
}

/* --- set filtering + recents --- */
export const isOverlaySet = (s: TextureSetInfo) => /^overlays(\/|$)/i.test(s.id) || /^overlays(\/|$)/i.test(String(s.folder ?? ''));
/** Rocks base slot: Rock_Textures/ plus root-level non-overlay sets. */
export const isRockSet = (s: TextureSetInfo) => !isOverlaySet(s) && (/^rock_textures(\/|$)/i.test(String(s.folder ?? '')) || !s.folder);
export type PickerScope = { label: string; test: (s: TextureSetInfo) => boolean; allTest?: (s: TextureSetInfo) => boolean };
const RECENT_MAX = 5;
function readRecent(key: string): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : [];
  } catch {
    return [];
  }
}
function pushRecent(key: string, id: string) {
  const next = [id, ...readRecent(key).filter((x) => x !== id)].slice(0, RECENT_MAX);
  localStorage.setItem(key, JSON.stringify(next));
}

/* --- bound slot (registry spec + live state from the workspace) ——— */
export type SubMap = { kind: MapKind; label: string; path: string | null; source?: string; actions?: ReactNode };
export type SlotNote = { tone: 'amber' | 'red'; text: string; title?: string; active?: boolean; onClick?: () => void };
export type BoundSlot = {
  spec: SlotSpec;
  /** Selected set id, or null for the slot's default (spec.emptyLabel). */
  setId: string | null;
  /** Shown name when setId is null or not in the list (e.g. "Bake"). */
  valueLabel?: string;
  /** Thumbnail to show (defaults to the set's preview / albedo). */
  thumbPath?: string | null;
  onPick: (setId: string | null) => void;
  disabled?: boolean;
  /** Per-map rows (albedo / normal / MGA) under the slot. */
  subs?: SubMap[];
  notes?: SlotNote[];
  /** Extra buttons on the row (e.g. Set Pivot). */
  tools?: ReactNode;
  /** Expanded content under the row (e.g. pivot picker). */
  drawer?: ReactNode;
  /** Per-slot set list (overrides the panel's sets), e.g. PNW tree textures filtered to this slot. */
  sets?: TextureSetInfo[];
  /** Initial picker search (e.g. the current species) — clear it to browse everything. */
  pickerQuery?: string;
  /** Picker filter tabs (asset type first, then All). */
  scope?: PickerScope;
  /** localStorage key for the recently used row. */
  recentKey?: string;
  /** Multi-select library textures onto the current species slot. No file copy. */
  libraryAdd?: {
    speciesLabel: string;
    slot: 'bark' | 'leaf';
    assignedIds?: string[];
    onAssign: (sets: TextureSetInfo[]) => void;
  };
};

function setThumbPath(s: TextureSetInfo | undefined | null) {
  return s ? s.previewPath ?? s.albPath ?? null : null;
}
function setLabel(s: TextureSetInfo) {
  return `${s.folder ? `${s.folder}/` : ''}${s.name}`;
}

export function SetPicker({
  spec,
  sets,
  value,
  onPick,
  onClose,
  initialQuery,
  scope,
  recentKey,
  libraryAdd,
}: {
  initialQuery?: string;
  scope?: PickerScope;
  recentKey?: string;
  spec: SlotSpec;
  sets: TextureSetInfo[];
  value: string | null;
  onPick: (id: string | null) => void;
  onClose: () => void;
  libraryAdd?: BoundSlot['libraryAdd'];
}) {
  const [q, setQ] = useState(initialQuery ?? '');
  const [tab, setTab] = useState<'scope' | 'all'>('scope');
  const [addMode, setAddMode] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const recentIds = useMemo(() => (recentKey ? readRecent(recentKey) : []), [recentKey]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('mousedown', down);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('mousedown', down);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);
  const libraryCandidates = useMemo(
    () => (libraryAdd ? sets.filter((s) => canAssignToSpeciesSlot(s, libraryAdd.slot)) : []),
    [sets, libraryAdd],
  );
  const assignedIds = useMemo(() => new Set(libraryAdd?.assignedIds ?? []), [libraryAdd]);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    const source = addMode ? libraryCandidates : sets.filter((s) => !s.id.startsWith('__bake__') && setFitsSlot(s.albPath, spec));
    return source
      .filter((s) => addMode || !scope || (tab === 'scope' ? scope.test(s) : scope.allTest ? scope.allTest(s) : true))
      .filter((s) => !t || setLabel(s).toLowerCase().includes(t))
      .sort((a, b) => setLabel(a).localeCompare(setLabel(b)));
  }, [sets, spec, q, scope, tab, addMode, libraryCandidates]);
  const recent = useMemo(() => {
    const byId = new Map(sets.filter((s) => !s.id.startsWith('__bake__') && setFitsSlot(s.albPath, spec) && (!scope || scope.test(s))).map((s) => [s.id, s]));
    return recentIds.map((id) => byId.get(id)).filter((s): s is TextureSetInfo => Boolean(s));
  }, [sets, spec, scope, recentIds]);
  const pick = (id: string | null) => {
    if (id && recentKey) pushRecent(recentKey, id);
    onPick(id);
  };
  const togglePicked = (id: string) => {
    if (assignedIds.has(id)) return;
    setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  };
  const option = (s: TextureSetInfo, k: string) => {
    if (addMode) {
      const already = assignedIds.has(s.id);
      const on = already || picked.includes(s.id);
      return (
        <label key={k} className={`tp-option${on ? ' active' : ''}`} title={setLabel(s)}>
          <input
            type="checkbox"
            checked={on}
            disabled={already}
            aria-label={`Library texture ${s.name}`}
            onChange={() => togglePicked(s.id)}
          />
          <Thumb path={setThumbPath(s)} size={96} />
          <span className="tp-option-name">
            {s.name}
            <small>{already ? 'Already assigned' : s.folder ? s.folder : 'Library'}</small>
          </span>
        </label>
      );
    }
    return (
      <button key={k} type="button" className={`tp-option${value === s.id ? ' active' : ''}`} title={setLabel(s)} onClick={() => pick(s.id)}>
        <Thumb path={setThumbPath(s)} size={96} />
        <span className="tp-option-name">
          {s.name}
          <small>
            {s.folder ? `${s.folder} \u00b7 ` : ''}
            {['alb', s.nrmPath && 'nrm', s.mgaPath && 'mga'].filter(Boolean).join(' / ')}
          </small>
        </span>
      </button>
    );
  };
  return (
    createPortal(
    <div className="tp-modal-backdrop">
    <div className="tp-popover tp-modal" ref={ref} role="dialog" aria-modal="true" aria-label={`${spec.label} texture`}>
      <div className="tp-modal-title">
        <span>Choose {spec.label.toLowerCase()} texture</span>
        <button type="button" className="ghost" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <div className="tp-popover-head">
        {scope && !addMode && (
          <div className="tp-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'scope'} className={`cat-tab${tab === 'scope' ? ' active' : ''}`} onClick={() => setTab('scope')}>{scope.label}</button>
            <button type="button" role="tab" aria-selected={tab === 'all'} className={`cat-tab${tab === 'all' ? ' active' : ''}`} onClick={() => setTab('all')}>All</button>
          </div>
        )}
        <input autoFocus type="search" placeholder={addMode ? 'Search library textures…' : `Search ${spec.label.toLowerCase()} sets…`} value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="tp-popover-list">
        {!addMode && (
          <button type="button" className={`tp-option${value == null ? ' active' : ''}`} onClick={() => pick(null)}>
            <span className="tp-thumb tp-thumb-default" style={{ width: 96, height: 96 }}>
              ∅
            </span>
            <span className="tp-option-name">{spec.emptyLabel}</span>
          </button>
        )}
        {!addMode && recent.length > 0 && !q && (
          <>
            <div className="tp-group-label">Recent</div>
            {recent.map((s) => option(s, `recent:${s.id}`))}
            <div className="tp-group-label">{scope ? (tab === 'scope' ? scope.label : 'All') : 'Sets'}</div>
          </>
        )}
        {list.map((s) => option(s, s.id))}
        {!list.length && q && (
          <button type="button" className="tp-option" onClick={() => setQ('')}>
            <span className="tp-option-name">No “{q}” sets — show all</span>
          </button>
        )}
        {!list.length && <div className="tp-empty">No matching sets{spec.accept === 'alpha' ? ' (needs PNG/TGA with alpha)' : ''}.</div>}
      </div>
      <div className="tp-popover-foot">
        {libraryAdd && (
          <button type="button" onClick={() => { setAddMode((v) => !v); setPicked([]); }}>
            {addMode ? 'Back to picker' : '+ Add from Library'}
          </button>
        )}
        {addMode && libraryAdd ? (
          <button
            type="button"
            className="primary"
            disabled={!picked.length}
            onClick={() => {
              const chosen = libraryCandidates.filter((s) => picked.includes(s.id));
              if (chosen.length) libraryAdd.onAssign(chosen);
              setPicked([]);
              setAddMode(false);
            }}
          >
            Assign selected
          </button>
        ) : (
          <button type="button" className="ghost" disabled={value == null} onClick={() => pick(null)}>
            Reset to {spec.emptyLabel.toLowerCase()}
          </button>
        )}
      </div>
    </div>
    </div>,
    document.body,
  )
  );
}

function SlotRow({ slot, sets: panelSets }: { slot: BoundSlot; sets: TextureSetInfo[] }) {
  const sets = slot.sets ?? panelSets;
  const [open, setOpen] = useState(false);
  const cur = slot.setId ? sets.find((s) => s.id === slot.setId) : undefined;
  const name = cur ? setLabel(cur) : slot.valueLabel ?? slot.spec.emptyLabel;
  const thumb = slot.thumbPath !== undefined ? slot.thumbPath : setThumbPath(cur);
  return (
    <div className="tp-slot">
      <div className="tp-slot-row">
        <div className="tp-slot-meta" title={slot.spec.hint}>
          <span className="tp-slot-label">{slot.spec.label}</span>
          <span className={`tp-slot-value${cur || slot.valueLabel ? '' : ' muted'}`} title={name}>
            {name}
          </span>
          {slot.tools && <div className="tp-slot-tools">{slot.tools}</div>}
        </div>
        <button
          type="button"
          className={`tp-thumb-btn${open ? ' open' : ''}`}
          disabled={slot.disabled}
          onClick={() => setOpen((o) => !o)}
          title={`${slot.spec.label}: ${name} — click to change`}
          aria-haspopup="listbox"
        >
          <Thumb path={thumb} size={64} empty={cur ? '…' : slot.spec.id === 'set' ? slot.spec.emptyLabel : 'auto'} />
          {slot.setId != null && (
            <span
              className="tp-clear"
              role="button"
              title={`Reset to ${slot.spec.emptyLabel}`}
              onClick={(e) => {
                e.stopPropagation();
                slot.onPick(null);
              }}
            >
              ×
            </span>
          )}
        </button>
        {open && (
          <SetPicker
            spec={slot.spec}
            sets={sets}
            initialQuery={slot.pickerQuery}
            scope={slot.scope}
            recentKey={slot.recentKey}
            libraryAdd={slot.libraryAdd}
            value={slot.setId}
            onClose={() => setOpen(false)}
            onPick={(id) => {
              slot.onPick(id);
              setOpen(false);
            }}
          />
        )}
      </div>
      {slot.subs && slot.subs.length > 0 && (
        <div className="tp-subs">
          {slot.subs.map((m) => (
            <div key={m.kind} className="tp-sub" title={m.path ?? `${m.label}: none`}>
              <Thumb path={m.path} size={22} empty="·" />
              <span className="tp-sub-label">{m.label}</span>
              {m.source && <span className={`tp-chip tp-chip-${m.source.toLowerCase()}`}>{m.source}</span>}
              {m.actions}
            </div>
          ))}
        </div>
      )}
      {slot.notes?.map((n, i) => (
        <button key={i} type="button" className={`tp-note tp-note-${n.tone}${n.active ? ' active' : ''}`} title={n.title} onClick={n.onClick} disabled={!n.onClick}>
          {n.text}
        </button>
      ))}
      {slot.drawer && <div className="tp-drawer">{slot.drawer}</div>}
    </div>
  );
}

/** Large swatch + name that opens the slot's set picker (Rocks Controls "Texture" row, collapsed panel thumbs). */
export function SetSwatch({ slot, sets: panelSets, size = 56, showName = true }: { slot: BoundSlot; sets: TextureSetInfo[]; size?: number; showName?: boolean }) {
  const sets = slot.sets ?? panelSets;
  const [open, setOpen] = useState(false);
  const cur = slot.setId ? sets.find((s) => s.id === slot.setId) : undefined;
  const name = cur ? setLabel(cur) : slot.valueLabel ?? slot.spec.emptyLabel;
  const thumb = slot.thumbPath !== undefined ? slot.thumbPath : setThumbPath(cur);
  return (
    <span className={`tp-swatch${showName ? '' : ' mini'}`} onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={`tp-thumb-btn${open ? ' open' : ''}`}
        disabled={slot.disabled}
        onClick={() => setOpen((o) => !o)}
        title={`${slot.spec.label}: ${name} - click to change`}
        aria-haspopup="dialog"
      >
        <Thumb path={thumb} size={size} empty={cur ? '.' : showName ? '-' : ''} />
      </button>
      {showName && (
        <span className="tp-swatch-name" title={name}>
          {name}
        </span>
      )}
      {open && (
        <SetPicker
          spec={slot.spec}
          sets={sets}
          initialQuery={slot.pickerQuery}
          scope={slot.scope}
          recentKey={slot.recentKey}
          libraryAdd={slot.libraryAdd}
          value={slot.setId}
          onClose={() => setOpen(false)}
          onPick={(id) => {
            slot.onPick(id);
            setOpen(false);
          }}
        />
      )}
    </span>
  );
}

/** Floating, collapsible Textures panel docked top-left over a viewport. */
export default function TexturePanel({
  category,
  title = 'Textures',
  slots,
  sets,
  footer,
  emptyHint,
  startCollapsed = false,
}: {
  category: string;
  title?: string;
  slots: BoundSlot[];
  sets: TextureSetInfo[];
  /** Category-specific controls under the slots (rocks: mapping + gloss). */
  footer?: ReactNode;
  emptyHint?: string | null;
  /** Always open collapsed on mount (Rocks: keep the viewport clear for the live proxy). */
  startCollapsed?: boolean;
}) {
  const storeKey = `rockStudio.texPanel.collapsed.${category}`;
  const [collapsed, setCollapsed] = useState(() => startCollapsed || localStorage.getItem(storeKey) === '1');
  useEffect(() => {
    localStorage.setItem(storeKey, collapsed ? '1' : '0');
  }, [collapsed, storeKey]);
  return (
    <section className={`tp-panel${collapsed ? ' collapsed' : ''}`} aria-label={`${category} textures`} onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <header className="tp-head" onClick={() => setCollapsed((c) => !c)} title={collapsed ? 'Show textures' : 'Collapse'}>
        <span className="tp-title">{title}</span>
        {collapsed && (
          <span className="tp-mini">
            {slots.map((s) => (
              <SetSwatch key={s.spec.id} slot={s} sets={sets} size={20} showName={false} />
            ))}
          </span>
        )}
        <span className="tp-caret" aria-hidden>
          {collapsed ? '▸' : '▾'}
        </span>
      </header>
      {!collapsed && (
        <div className="tp-body">
          {emptyHint && <p className="tp-hint">{emptyHint}</p>}
          {slots.map((s) => (
            <SlotRow key={s.spec.id} slot={s} sets={sets} />
          ))}
          {footer && <div className="tp-footer">{footer}</div>}
        </div>
      )}
    </section>
  );
}
