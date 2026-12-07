import { useEffect, useState } from 'react';
import type { ProjectCard } from '../types/api';
import wordmarkUrl from '../assets/timberline-wordmark.svg';

const CAT_NOUN: Record<string, [string, string]> = {
  Rocks: ['rock', 'rocks'],
  Trees: ['tree', 'trees'],
  Foliage: ['foliage asset', 'foliage assets'],
  Bushes: ['bush', 'bushes'],
  Logs: ['log', 'logs'],
};
/** One plain count line, e.g. "12 rocks, 26 trees". */
function countLine(p: ProjectCard): string {
  const src = p.assetCounts ?? {};
  const parts = Object.entries(src)
    .filter(([, n]) => n > 0)
    .map(([c, n]) => {
      const [one, many] = CAT_NOUN[c] ?? [c.toLowerCase(), c.toLowerCase()];
      return `${n} ${n === 1 ? one : many}`;
    });
  return parts.length ? parts.join(', ') : 'Empty project';
}

function RockThumb({ path }: { path?: string | null }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!path || !window.rockStudio?.thumbAsDataUrl) {
      setSrc(null);
      return;
    }
    void window.rockStudio.thumbAsDataUrl(path).then((u) => {
      if (!cancelled) setSrc(u);
    });
    return () => {
      cancelled = true;
    };
  }, [path]);
  return (
    <div className="project-card-thumb" aria-hidden="true">
      {src ? (
        <img src={src} alt="" draggable={false} />
      ) : (
        // Neutral placeholder rock (no game files)
        <svg viewBox="0 0 64 40"><path d="M8 34 L16 16 L30 8 L46 12 L56 26 L52 34 Z" fill="none" stroke="var(--text-muted)" strokeWidth="1.5" strokeLinejoin="round" /></svg>
      )}
    </div>
  );
}

type Props = {
  onOpenProject: (projectDir: string) => void;
  onNewProject: () => void;
  onAddExisting: () => void;
  onOpenSettings: () => void;
  /** Opens the read-only Scan pack check (0.1.65). */
  onScanPack?: () => void;
  libraryRoot: string | null;
  refreshKey?: number;
  /** Reports how many projects are listed (status bar). */
  onCount?: (n: number) => void;
};

function formatDate(iso?: string) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    return d.toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  } catch {
    return iso;
  }
}

export default function ProjectsLibrary({
  onOpenProject,
  onNewProject,
  onAddExisting,
  onOpenSettings,
  onScanPack,
  libraryRoot,
  refreshKey = 0,
  onCount,
}: Props) {
  const [projects, setProjects] = useState<ProjectCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [weightNote, setWeightNote] = useState<string | null>(null);
  const [weightsMissing, setWeightsMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!window.rockStudio) {
        setLoading(false);
        setError('Timberline Studio API unavailable (run under Electron).');
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const list = await window.rockStudio.listProjects();
        if (!cancelled) {
          setProjects(list);
          onCount?.(list.length);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshKey, libraryRoot]);

  useEffect(() => {
    const api = window.rockStudio;
    if (!api?.modelManifest) return;
    let cancelled = false;
    void api.modelManifest().then((report) => {
      if (cancelled || !report?.ok) return;
      const missing = (report.models || []).filter((item) => item.kind === 'file' && item.state !== 'installed' && item.state !== 'unverified');
      const blocked = !report.modelsDir || missing.length > 0;
      setWeightsMissing(blocked);
      if (!report.modelsDir) {
        setWeightNote('Model weights are not included. Choose a folder in Settings, then download them.');
      } else if (missing.length) {
        setWeightNote(`${missing.length} model file${missing.length === 1 ? '' : 's'} not downloaded yet. Settings can fetch them and check the checksum.`);
      } else {
        setWeightNote(null);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  return (
    <div className="projects-library">
      <div className="projects-hero">
        <div>
          <img className="library-hero-wordmark" src={wordmarkUrl} alt="Timberline Studio" draggable={false} />
          <h1>Projects Library</h1>
          <p className="hint">
            Browse projects under{' '}
            <code className="path-inline path-text">{libraryRoot ?? '…'}</code>
            . No folder hunting — click a card or create a new project.
          </p>
          {weightNote && (
            <p className="hint">
              {weightNote}{' '}
              <button type="button" className="settings-jump" onClick={onOpenSettings}>Open Settings</button>
            </p>
          )}
        </div>
        <div className="btn-row tight">
          <button type="button" className="primary" onClick={onNewProject}>
            New Project
          </button>
          <button type="button" onClick={onAddExisting}>
            Add existing…
          </button>
          {onScanPack && (
            <button type="button" className="ghost" onClick={onScanPack}>
              Scan pack…
            </button>
          )}
          <button type="button" className="ghost" onClick={onOpenSettings}>
            Settings
          </button>
        </div>
      </div>

      {loading && <div className="empty-state" role="status">Loading projects…</div>}
      {error && (
        <div className="empty-state" role="alert" style={{ color: 'var(--danger)' }}>
          {error}
        </div>
      )}
      {!loading && !error && projects.length === 0 && (
        <div className="empty-state" role="status">
          {weightsMissing ? (
            <>
              <p>Download models before you generate.</p>
              <button type="button" className="primary" onClick={onOpenSettings}>Download models</button>
              <p className="hint">Weights are not included with the app. Settings fetches them and checks each file.</p>
            </>
          ) : (
            <>
              No projects yet. Create <span className="chip">Terrain</span> (or
              any name) to get Rocks → General ready. Then add a collection,
              such as Main, and generate your first texture set.
            </>
          )}
        </div>
      )}
      {!loading && projects.length > 0 && (
        <div className="projects-grid">
          {projects.map((p) => (
              <button
                type="button"
                key={p.projectDir}
                className="project-card"
                onClick={() => onOpenProject(p.projectDir)}
              >
                <RockThumb path={p.thumbPath} />
                <div className="project-card-title">{p.name}</div>
                <div className="project-card-count">{countLine(p)}</div>
                <div className="project-card-path" title={p.projectDir}>
                  {p.projectDir}
                </div>
                <div className="project-card-meta">
                  <span>Last opened {formatDate(p.lastOpened)}</span>
                </div>
              </button>
            ))}
        </div>
      )}
    </div>
  );
}
