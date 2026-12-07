import { useEffect, useRef, useState } from 'react';

type Props = {
  onClose: () => void;
  onCreate: (args: { name: string }) => Promise<void>;
  libraryRoot: string | null;
};

export default function NewProjectModal({
  onClose,
  onCreate,
  libraryRoot,
}: Props) {
  const [name, setName] = useState('Terrain');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // autoFocus can lose to the button that opened the dialog. Focus again after mount.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const submit = async () => {
    setError(null);
    if (!name.trim()) {
      setError('Project name is required.');
      return;
    }
    setBusy(true);
    try {
      await onCreate({ name: name.trim() });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="New Project"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // Keep letters, Backspace and selection inside the field. Window shortcut
          // listeners are on the bubble path and must not see these keys.
          e.stopPropagation();
          if (e.key === 'Escape' && !busy) {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <header>New Project</header>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) void submit();
          }}
        >
          <div className="body">
            <label className="field">
              <div className="label-row">
                <span>Project name</span>
              </div>
              <input
                ref={inputRef}
                type="text"
                aria-label="Project name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoFocus
                spellCheck={false}
                placeholder="Terrain"
                style={{ userSelect: 'text', WebkitUserSelect: 'text' }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Escape' && !busy) {
                    e.preventDefault();
                    onClose();
                  }
                }}
              />
            </label>
            <p className="hint">
              Creates under{' '}
              <code className="path-inline">
                {libraryRoot ?? 'Documents\\Timberline Studio'}
              </code>{' '}
              with Rocks → General ready. Change the library root in Settings.
            </p>
            {error && (
              <p className="hint" style={{ color: 'var(--danger)' }}>
                {error}
              </p>
            )}
          </div>
          <footer>
            <button type="button" onClick={onClose} disabled={busy}>
              Cancel
            </button>
            <button type="submit" className="primary" disabled={busy}>
              Create
            </button>
          </footer>
        </form>
      </div>
    </div>
  );
}
