import { useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Export name confirm (shared by Rocks and Trees). Enter = "Save as <name>" (a free name, never an overwrite).
 * An existing name shows the Brass note and the Oxide "Overwrite <name>" button, which is never the Enter default.
 */
export default function ExportConfirm({
  initialName,
  existingNames,
  nextName,
  onConfirm,
  onCancel,
  note,
}: {
  initialName: string;
  /** Export names already taken in this collection (case-insensitive). */
  existingNames: string[];
  /** The next free {Prefix}_{NN}; used by "Save as" when the typed name is taken or invalid. */
  nextName?: string | null;
  onConfirm: (o: { name: string; overwrite: boolean }) => void;
  onCancel: () => void;
  note?: string;
}) {
  const [value, setValue] = useState(initialName);
  const draft = value.trim();
  const taken = new Set(existingNames.map((n) => n.toLowerCase()));
  const draftValid = /^[A-Za-z0-9_-]+$/.test(draft);
  const draftExists = draftValid && taken.has(draft.toLowerCase());
  const nextFree = nextName && !taken.has(nextName.toLowerCase()) ? nextName : null;
  const saveAsName = draftValid && !draftExists ? draft : nextFree;
  return createPortal(
    <div className="modal-backdrop" onMouseDown={onCancel}>
    <div className="modal export-modal" role="dialog" aria-modal="true" aria-label="Export" onMouseDown={(e) => e.stopPropagation()}>
    <header>Export</header>
    <div className="body">
    <form
      className="export-confirm"
      onSubmit={(e) => {
        e.preventDefault();
        if (!saveAsName) return;
        onConfirm({ name: saveAsName, overwrite: false });
      }}
    >
      <label className="field">
        <div className="label-row">
          <span>Export name</span>
        </div>
        <input
          type="text"
          autoFocus
          value={value}
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && onCancel()}
        />
      </label>
      {draft !== '' && !draftValid && <p className="hint export-warn">Use letters, numbers, _ or - only.</p>}
      {draftExists && <p className="hint export-warn">{draft} already exists. Overwrite it?</p>}
      <div className="action-row">
        <button type="submit" className="primary" disabled={!saveAsName}>
          Save as {saveAsName ?? '\u2026'}
        </button>
        {draftExists && (
          <button
            type="button"
            className="danger-outline"
            title="The old export folder is moved to exports\\.overwritten first"
            onClick={() => onConfirm({ name: draft, overwrite: true })}
          >
            Overwrite {draft}
          </button>
        )}
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
      {note && <p className="hint">{note}</p>}
    </form>
    </div>
    </div>
    </div>,
    document.body,
  );
}
