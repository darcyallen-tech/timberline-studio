import { useEffect, useState } from 'react';

type ScanItem = { level: 'fail' | 'warn' | 'info'; msg: string; file?: string };
type ScanCheck = { id: string; label: string; status: 'pass' | 'warn' | 'fail'; fail: number; warn: number; items: ScanItem[] };
type ScanPackResult = {
  name: string;
  dir: string;
  loose: boolean;
  status: 'pass' | 'warn' | 'fail';
  checks: ScanCheck[];
  counts: { files: number; bytes: number; mdl: number; mtl: number; msh: number; meshesChecked: number; textures: number };
  revision: { current: number | null; recorded: number | null; recordedSource: string | null; modId: string };
};
export type ScanReport = { ok: boolean; error?: string; folder?: string; status?: 'pass' | 'warn' | 'fail'; packs?: ScanPackResult[]; ms?: number };

type FixAction = { fix: string; what: string; detail?: string[] };
type FixPlan = { pack: string; dir: string; loose: boolean; models: { folder: string; cls: string; actions: FixAction[] }[]; packActions: FixAction[]; warnings: string[] };
type FixPlanResult = { ok: boolean; error?: string; plans?: FixPlan[]; total?: number };
type Fixes = { names: boolean; twosided: boolean; categories: boolean; lod: boolean; lodGroundHalve: boolean; lodFloor: boolean; revision: boolean; mips: boolean };
const FIX_LABELS: [keyof Fixes, string][] = [
  ['names', 'Lowercase names, no ".001" dots in meshes'],
  ['twosided', 'Two-sided foliage (conifer + broadleaf tree leaves/clumps)'],
  ['categories', 'Fill empty categories from a sibling model'],
  ['lod', 'LOD distances (Preset A; trees 80 / 300 m floors) + visibleFrom clamp'],
  ['lodFloor', 'Also raise finished trees under 80 / 300 m to the floors'],
  ['lodGroundHalve', 'Also halve rock/log LOD0+1 (fresh import only)'],
  ['mips', 'Leaf mips keep their cut-out coverage (broadleaf trees, fresh import only)'],
  ['revision', 'Bump mod.json revision +1'],
];

type ScanApi = {
  packFixPlan: (args: { folder: string; fixes: Fixes }) => Promise<FixPlanResult>;
  packFixApply: (args: { folder: string; fixes: Fixes; confirm: boolean }) => Promise<{ ok: boolean; error?: string; log?: string[]; backupDir?: string }>;
  scanPackInfo: () => Promise<{ lastFolder: string | null }>;
  scanPackRun: (args: { folder: string }) => Promise<ScanReport>;
  scanPackMarkUploaded: (args: { modIds?: string[] }) => Promise<{ ok: boolean; error?: string; recorded?: string[] }>;
};

const badge = (s: string) => (s === 'fail' ? 'Fail' : s === 'warn' ? 'Warn' : 'Pass');

/** Read-only pre-upload check of a TF3 mod folder (or a whole staging_area). */
export default function ScanPackModal({ onClose }: { onClose: () => void }) {
  const api = window.rockStudio as unknown as ScanApi & { selectFolder: (o: { title: string; defaultPath?: string }) => Promise<string | null> };
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<ScanReport | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [fixes, setFixes] = useState<Fixes>({ names: true, twosided: true, categories: true, lod: true, lodGroundHalve: false, lodFloor: false, revision: false, mips: true });
  const [fixPlan, setFixPlan] = useState<FixPlanResult | null>(null);
  const [fixConfirm, setFixConfirm] = useState(false);
  const [fixLog, setFixLog] = useState<string | null>(null);

  useEffect(() => {
    void api.scanPackInfo().then((i) => setFolder(i.lastFolder || '')).catch(() => setFolder(''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = async () => {
    const p = await api.selectFolder({ title: 'Pick a TF3 mod folder (or staging_area)', defaultPath: folder || undefined });
    if (p) setFolder(p);
  };
  const run = async () => {
    setBusy(true);
    setNote(null);
    try {
      setReport(await api.scanPackRun({ folder }));
    } catch (err) {
      setReport({ ok: false, error: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };
  const planFixes = async () => {
    setBusy(true);
    setFixLog(null);
    setFixConfirm(false);
    try {
      setFixPlan(await api.packFixPlan({ folder, fixes }));
    } finally {
      setBusy(false);
    }
  };
  const applyFixes = async () => {
    setBusy(true);
    try {
      const r = await api.packFixApply({ folder, fixes, confirm: fixConfirm });
      setFixLog(r.ok ? `Done. Backup: ${r.backupDir}. ${(r.log || []).length} step(s). Scan again to check.` : r.error || 'Fix failed');
      setFixPlan(null);
      setFixConfirm(false);
    } finally {
      setBusy(false);
    }
  };
  const mark = async () => {
    const r = await api.scanPackMarkUploaded({});
    setNote(r.ok ? `Recorded as uploaded: ${(r.recorded || []).join(', ') || 'nothing (no mod folders in this scan)'}` : r.error || 'Could not record');
  };

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal scan-pack-modal" onClick={(e) => e.stopPropagation()}>
        <header>Scan pack</header>
        <div className="body">
          <p className="hint">
            Checks a mod before upload: lowercase names, placeholder or missing textures, shared materials, model and texture paths,
            stuck normals, categories, the 500 MB limit and the revision bump. The scan is read-only: nothing in the folder is changed.
          </p>
          <div className="btn-row tight">
            <input type="text" value={folder} onChange={(e) => setFolder(e.target.value)} aria-label="Mod folder" placeholder="Choose a mod folder. Nothing is selected until you do." />
            <button type="button" onClick={pick} disabled={busy}>
              Browse
            </button>
          </div>
          {report && !report.ok && <p className="hint" style={{ color: 'var(--danger)' }}>{report.error}</p>}
          {report?.ok && (
            <div className="scan-results">
              <p className={`scan-overall scan-${report.status}`}>
                {badge(report.status || 'pass')}: {report.packs?.length} {report.packs?.length === 1 ? 'pack' : 'packs'} scanned in {((report.ms || 0) / 1000).toFixed(1)} s
              </p>
              {report.packs?.map((p) => (
                <section key={p.dir} className="scan-pack">
                  <h4>
                    <span className={`scan-badge scan-${p.status}`}>{badge(p.status)}</span> {p.name}
                    <span className="scan-meta">
                      {p.loose ? 'loose folder, ' : ''}
                      {p.revision.current != null ? `rev ${p.revision.current}, ` : ''}
                      {(p.counts.bytes / 1e6).toFixed(1)} MB, {p.counts.mdl} models
                    </span>
                  </h4>
                  {p.checks.map((c) => {
                    const k = `${p.dir}|${c.id}`;
                    const has = c.items.length > 0;
                    return (
                      <div key={k} className="scan-check">
                        <button type="button" className="ghost scan-check-row" onClick={() => has && setOpen((o) => ({ ...o, [k]: !o[k] }))} aria-expanded={!!open[k]} disabled={!has}>
                          <span className={`scan-badge scan-${c.status}`}>{badge(c.status)}</span>
                          <span>{c.label}</span>
                          {(c.fail > 0 || c.warn > 0) && <span className="scan-meta">{c.fail ? `${c.fail} fail` : ''}{c.fail && c.warn ? ', ' : ''}{c.warn ? `${c.warn} warn` : ''}</span>}
                        </button>
                        {(open[k] || (!c.fail && !c.warn && (c.id === 'size'))) && has && (
                          <ul className="scan-items">
                            {c.items.map((it, i) => (
                              <li key={i} className={`scan-${it.level}`}>
                                {it.msg}
                                {it.file && <span className="scan-file"> {it.file}</span>}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    );
                  })}
                </section>
              ))}
            </div>
          )}
          {note && <p className="hint">{note}</p>}
          <details className="scan-fix">
            <summary>Fix pack (after a Model Editor import)</summary>
            <p className="hint">
              Re-applies the Nov 16 hand fixes to freshly imported models. Shows a plan first; nothing changes until you apply.
              Applying backs up every model it touches into the pack backup folder first and refuses while TF3 or the Model Editor is open.
            </p>
            <div className="scan-fix-opts">
              {FIX_LABELS.map(([k, label]) => (
                <label key={k} className="scan-fix-opt">
                  <input type="checkbox" checked={fixes[k]} onChange={(e) => { setFixes((f) => ({ ...f, [k]: e.target.checked })); setFixPlan(null); }} /> {label}
                </label>
              ))}
            </div>
            <div className="btn-row tight">
              <button type="button" onClick={planFixes} disabled={busy || !folder.trim()}>
                Show fix plan
              </button>
            </div>
            {fixPlan && !fixPlan.ok && <p className="hint" style={{ color: 'var(--danger)' }}>{fixPlan.error}</p>}
            {fixPlan?.ok && (
              <div className="scan-results">
                <p className="scan-overall">{fixPlan.total ? `${fixPlan.total} model(s) or pack step(s) to fix` : 'Nothing to fix'}</p>
                {fixPlan.plans?.map((pl) => (
                  <section key={pl.dir} className="scan-pack">
                    <h4>{pl.pack}<span className="scan-meta">{pl.models.length} model(s)</span></h4>
                    <ul className="scan-items" style={{ marginLeft: 8 }}>
                      {pl.models.map((m) => (
                        <li key={m.folder}>
                          <b>{m.folder}</b> <span className="scan-file">{m.cls}</span>
                          {m.actions.map((a, i) => (<div key={i}>{a.fix}{(a as { manual?: boolean }).manual ? " (manual)" : ""}: {a.what}</div>))}
                        </li>
                      ))}
                      {pl.packActions.map((a, i) => (<li key={`p${i}`}>{a.what}</li>))}
                      {pl.warnings.map((w, i) => (<li key={`w${i}`} className="scan-warn">{w}</li>))}
                    </ul>
                  </section>
                ))}
                {!!fixPlan.total && (
                  <>
                    <label className="scan-fix-opt">
                      <input type="checkbox" checked={fixConfirm} onChange={(e) => setFixConfirm(e.target.checked)} /> TF3 and the Model Editor are closed, and I want these files changed
                    </label>
                    <div className="btn-row tight">
                      <button type="button" className="primary" onClick={applyFixes} disabled={busy || !fixConfirm}>
                        Apply fixes
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
            {fixLog && <p className="hint">{fixLog}</p>}
          </details>
        </div>
        <footer>
          {report?.ok && (
            <button type="button" onClick={mark} disabled={busy} title="Record these revisions as uploaded, so the next scan can tell whether files changed without a revision bump">
              Mark as uploaded
            </button>
          )}
          <button type="button" onClick={onClose} disabled={busy}>
            Close
          </button>
          <button type="button" className="primary" onClick={run} disabled={busy || !folder.trim()}>
            {busy ? 'Scanning\u2026' : 'Scan'}
          </button>
        </footer>
      </div>
    </div>
  );
}
