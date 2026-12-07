import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AssetInfo } from '../types/api';
import { prettyRockName } from '../lib/params';

function libraryCardLabel(name: string): string {
  const seed = name.match(/_s(\d+)$/i);
  const pretty = prettyRockName(name);
  return seed ? `${pretty} · s${seed[1]}` : pretty || name;
}

type Props = {
  assets: AssetInfo[];
  selected: Set<string>;
  onToggleSelect: (name: string, multi: boolean) => void;
  onBatchExport: () => void;
  disabled?: boolean;
  busy?: boolean;
  /** Bumps when a thumbnail file was rewritten. */
  thumbRev?: number;
  /** Empty-state copy (defaults to the rocks Generate hint). */
  emptyHint?: ReactNode;
  /** Clear the selection (Esc, or a click on empty library space). */
  onDeselect?: () => void;
  /** Double-click opens the card (the second click of a double-click would otherwise deselect it). */
  onOpen?: (name: string) => void;
};

function Thumb({ path, rev = 0 }: { path: string | null; rev?: number }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!path || !window.rockStudio) {
        setSrc(null);
        return;
      }
      const url = await window.rockStudio.thumbAsDataUrl(path);
      if (!cancelled) setSrc(url);
    })();
    return () => {
      cancelled = true;
    };
  }, [path, rev]);

  return (
    <div className="thumb">
      {src ? <img src={src} alt="" draggable={false} /> : <span style={{ color: 'var(--text-muted)', fontSize: 10 }}>no thumb</span>}
    </div>
  );
}

export default function Library({
  assets,
  selected,
  onToggleSelect,
  onBatchExport,
  disabled,
  busy,
  thumbRev = 0,
  emptyHint,
  onDeselect,
  onOpen,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);
  const hasSel = selected.size > 0;
  // Esc clears the selection; ignored while typing or with a dialog/modal open, and while this library is hidden.
  useEffect(() => {
    if (!onDeselect || !hasSel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.closest('[role="dialog"], .modal, dialog'))) return;
      if (document.querySelector('.modal-backdrop, .tp-modal-backdrop, [role="dialog"], dialog[open]')) return;
      if (!rootRef.current || rootRef.current.offsetParent === null) return;
      e.preventDefault();
      onDeselect();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onDeselect, hasSel]);
  return (
    <div className="panel right" ref={rootRef}>
      <div className="panel-header">
        <span>Library</span>
        <button
          type="button"
          disabled={disabled || busy || selected.size === 0}
          onClick={onBatchExport}
          title="Batch export selected assets via Blender CLI"
        >
          Batch export ({selected.size})
        </button>
      </div>
      <div
        className="panel-body"
        onClick={(e) => {
          // Empty space (not a card, not a button) deselects.
          if (!onDeselect || !hasSel) return;
          if ((e.target as HTMLElement).closest('.library-card, button, a, input')) return;
          onDeselect();
        }}
      >
        {assets.length === 0 ? (
          <div className="empty-state">
            {emptyHint ?? (
              <>
                No assets yet. Hit <span className="chip">Save to library</span> to write
                the current settings into this project&apos;s library.
              </>
            )}
          </div>
        ) : (
          <div className="library-grid">
            {assets.map((a) => (
              <button
                type="button"
                key={a.name}
                className={`library-card${selected.has(a.name) ? ' selected' : ''}`}
                aria-pressed={selected.has(a.name)}
                onClick={(e) => onToggleSelect(a.name, e.ctrlKey || e.metaKey || e.shiftKey)}
                onDoubleClick={() => onOpen?.(a.name)}
                >
                <Thumb path={a.thumbPath} rev={thumbRev} />
                <div className="meta">
                  <div className="name" title={a.name}>
                    {libraryCardLabel(a.name)}
                  </div>
                  <div className="sub">
                    {a.params?.preset ?? '—'}
                    {a.hasExport ? ' · exported' : ''}
                    {a.params && 'bury_depth' in a.params && (a.params as { bury_depth?: number }).bury_depth != null && (a.params as { bury_depth?: number }).bury_depth! < 0
                      ? ` · bury ${(a.params as { bury_depth: number }).bury_depth.toFixed(2)}`
                      : ''}
                  </div>
                  {typeof (a.params as { seed?: unknown } | null)?.seed === 'number' && (
                    <div className="card-seed">seed {(a.params as { seed: number }).seed}</div>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
