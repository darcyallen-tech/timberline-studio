import { useEffect, useState } from 'react';

/**
 * 0.1.69: failed / rolled-back tree export runs the app keeps for inspection (last_failed + exports/.staging).
 * Only folders the app created (marker file) are ever pruned or cleared. 0 = manual only (never auto-delete).
 */
const OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: 'Manual only (never auto-delete)' },
  { value: 1, label: 'Keep newest 1' },
  { value: 3, label: 'Keep newest 3 (default)' },
  { value: 5, label: 'Keep newest 5' },
  { value: 10, label: 'Keep newest 10' },
];

export default function FailedRunsSettings() {
  const api = window.rockStudio;
  const [keep, setKeep] = useState<number | null>(null);
  const [total, setTotal] = useState(0);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = async () => {
    const r = await api?.failedRunsGet?.();
    if (r?.ok) {
      setKeep(r.keep);
      setTotal(r.total);
    }
  };
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!api?.failedRunsGet) return null;
  const options = keep != null && !OPTIONS.some((o) => o.value === keep) ? [...OPTIONS, { value: keep, label: `Keep newest ${keep}` }] : OPTIONS;
  return (
    <div className="field" data-testid="tl-failed-runs">
      <div className="label-row">
        <span>Failed export runs</span>
      </div>
      <div className="btn-row tight">
        <select
          aria-label="Failed runs to keep"
          value={keep ?? 3}
          disabled={keep == null || busy}
          onChange={async (e) => {
            const n = Number(e.target.value);
            const r = await api.failedRunsSetKeep?.(n);
            if (r?.ok) {
              setKeep(r.keep);
              setMsg(r.keep === 0 ? 'Failed runs are only removed when you click Clear failed runs.' : `Older failed runs beyond the newest ${r.keep} are removed after the next failed run.`);
            }
          }}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          data-testid="tl-clear-failed-runs"
          disabled={busy || total === 0}
          onClick={async () => {
            setBusy(true);
            try {
              const r = await api.failedRunsClear?.();
              setMsg(r?.ok ? `Removed ${r.removed} failed run folder(s).` : 'Could not clear failed runs.');
              await refresh();
            } finally {
              setBusy(false);
            }
          }}
        >
          Clear failed runs ({total})
        </button>
      </div>
      <p className="hint">
        Failed or rolled-back tree exports are kept in last_failed and exports\.staging so you can inspect them. Only folders Timberline
        Studio created itself (marked) are ever removed.{msg ? ` ${msg}` : ''}
      </p>
    </div>
  );
}
