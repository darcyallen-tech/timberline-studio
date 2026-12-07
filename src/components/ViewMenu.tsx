import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BG_LABEL, LIGHT_PRESETS, type BgMode, type LightPreset } from '../lib/viewLook';

/**
 * Compact top-right View menu: Proxy, ground, lighting and sky — kept off the model.
 */
export default function ViewMenu({
  proxyOn,
  onToggleProxy,
  proxyTitle,
  xray,
  onXrayChange,
  showXray = false,
  groundControl,
  light,
  onLightChange,
  allowEmptyLight = false,
  bg,
  onBgChange,
  lightTitle,
}: {
  proxyOn: boolean;
  onToggleProxy: (() => void) | null;
  proxyTitle: string;
  xray?: boolean;
  onXrayChange?: (v: boolean) => void;
  showXray?: boolean;
  groundControl?: ReactNode;
  light: LightPreset | '';
  onLightChange: (light: LightPreset | '') => void;
  allowEmptyLight?: boolean;
  bg: BgMode;
  onBgChange: (bg: BgMode) => void;
  lightTitle?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc, true);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', esc, true);
    };
  }, [open]);

  return (
    <span ref={ref} className="view-menu" style={{ position: 'absolute', top: 8, right: 8, zIndex: 3, pointerEvents: 'auto' }}>
      <button type="button" className={open ? 'mode-on' : ''} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="View options (proxy, ground, lighting)">
        View
      </button>
      {open && (
        <div className="view-menu-panel" role="menu">
          <div className="view-menu-row">
            <button
              type="button"
              className={proxyOn ? 'mode-on' : ''}
              aria-pressed={proxyOn}
              disabled={!onToggleProxy}
              onClick={() => onToggleProxy?.()}
              title={proxyTitle}
            >
              Proxy
            </button>
            {showXray && onXrayChange && (
              <label className="view-menu-check" title="See through the ground plane">
                <input type="checkbox" checked={!!xray} onChange={(e) => onXrayChange(e.target.checked)} />
                X-ray ground
              </label>
            )}
          </div>
          {groundControl && <div className="view-menu-ground">{groundControl}</div>}
          <label className="view-menu-label">
            Lighting
            <select
              value={light}
              onChange={(e) => onLightChange(e.target.value as LightPreset | '')}
              title={lightTitle}
            >
              {allowEmptyLight && !light && <option value="">Rocks studio (default)</option>}
              {(Object.keys(LIGHT_PRESETS) as LightPreset[]).map((k) => (
                <option key={k} value={k} title={LIGHT_PRESETS[k].title}>
                  {LIGHT_PRESETS[k].label}
                </option>
              ))}
            </select>
          </label>
          <div className="view-menu-row view-menu-sky">
            {(Object.keys(BG_LABEL) as BgMode[]).map((b) => (
              <button
                key={b}
                type="button"
                className={bg === b ? 'primary' : ''}
                onClick={() => onBgChange(b)}
                title={`Background: ${BG_LABEL[b]} (preview only)`}
              >
                {BG_LABEL[b]}
              </button>
            ))}
          </div>
        </div>
      )}
    </span>
  );
}
