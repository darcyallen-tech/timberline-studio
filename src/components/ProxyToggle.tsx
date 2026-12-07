import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * One "Proxy" toggle for the Rocks and Trees viewports (first item of the top-left toolbar).
 * Highlighted while the proxy is shown. Optional small ▾ menu (Rocks: X-ray ground).
 */
export default function ProxyToggle({
  on,
  onToggle,
  title,
  menu,
}: {
  on: boolean;
  /** null = nothing to switch to (button stays, disabled). */
  onToggle: (() => void) | null;
  title: string;
  menu?: ReactNode;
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
    <span ref={ref} className="proxy-toggle" style={{ pointerEvents: 'auto' }}>
      <button type="button" className={on ? 'mode-on' : ''} aria-pressed={on} disabled={!onToggle} onClick={() => onToggle?.()} title={title}>
        Proxy
      </button>
      {menu && (
        <button type="button" className={`proxy-menu-btn${on ? ' mode-on' : ''}`} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="View options">
          ▾
        </button>
      )}
      {menu && open && <span className="proxy-menu">{menu}</span>}
    </span>
  );
}
