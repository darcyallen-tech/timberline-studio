import { useEffect, useState } from 'react';
import { isTypingTarget } from './Controls';

const TIP_KEY = 'timberline.kbdTipDismissed';

const groups = (logs: boolean): { title: string; rows: [string, string][] }[] => [
  { title: 'Navigation', rows: [[logs ? 'Ctrl+1\u20134' : 'Ctrl+1\u20133', 'Category tabs'], ['Ctrl+N', 'New collection'], ['? or Ctrl+/', 'Keyboard shortcuts'], ['Esc', 'Close this panel']] },
  { title: 'Rock', rows: [['R', 'Randomize seed'], ['Ctrl+S', 'Save to library'], ['Ctrl+E', 'Export rock to pack']] },
];

/** True for ? or Ctrl+/ outside text fields. */
export function isShortcutsKey(e: KeyboardEvent): boolean {
  if (e.altKey || e.repeat) return false;
  const hit = (e.key === '?' && !e.ctrlKey && !e.metaKey) || ((e.ctrlKey || e.metaKey) && e.key === '/');
  return hit && !isTypingTarget(e);
}

export default function ShortcutsOverlay({ open, onClose, logsEnabled = false }: { open: boolean; onClose: () => void; logsEnabled?: boolean }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="kbd-overlay-backdrop" onMouseDown={onClose}>
      <div className="kbd-overlay" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" onMouseDown={(e) => e.stopPropagation()}>
        <div className="kbd-overlay-head">
          <span>Keyboard shortcuts</span>
          <button type="button" className="ghost" onClick={onClose} title="Close (Esc)" autoFocus>Close <kbd className="kbd-hint">Esc</kbd></button>
        </div>
        {groups(logsEnabled).map((g) => (
          <section key={g.title} className="kbd-group">
            <h3>{g.title}</h3>
            <dl>
              {g.rows.map(([k, d]) => (
                <div key={g.title + k + d} className="kbd-row"><dt><kbd className="kbd-hint">{k}</kbd></dt><dd>{d}</dd></div>
              ))}
            </dl>
          </section>
        ))}
        <p className="kbd-note">Shortcuts never fire while a text or number field has focus.</p>
      </div>
    </div>
  );
}

/** First-run tip; dismissal is remembered. */
export function KbdTip({ onOpen }: { onOpen: () => void }) {
  const [show, setShow] = useState(() => localStorage.getItem(TIP_KEY) !== '1');
  if (!show) return null;
  const dismiss = () => { localStorage.setItem(TIP_KEY, '1'); setShow(false); };
  return (
    <div className="kbd-tip" role="note">
      <button type="button" className="link-btn" onClick={() => { dismiss(); onOpen(); }}>Press <kbd className="kbd-hint">?</kbd> for keyboard shortcuts</button>
      <button type="button" className="ghost kbd-tip-x" aria-label="Dismiss tip" title="Dismiss" onClick={dismiss}>{'\u00D7'}</button>
    </div>
  );
}
