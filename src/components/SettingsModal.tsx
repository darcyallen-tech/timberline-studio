import { useEffect, useRef, useState } from 'react';
import { setActiveExportPrefix } from '../lib/exportPrefix';
import { setStyleSuffix } from '../lib/styleSuffix';
import type { ProjectJson } from '../types/api';
import ModelsSettings from './ModelsSettings';
import FailedRunsSettings from './FailedRunsSettings';

export type SettingsSection = 'paths' | 'models' | 'exports';

const SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: 'paths', label: 'Paths & Environment' },
  { id: 'models', label: 'Texture Models' },
  { id: 'exports', label: 'Exports & Maintenance' },
];

const TOOL_FIELDS: { key: string; label: string; folder: boolean }[] = [
  { key: 'blenderPath', label: 'Default Blender executable', folder: false },
  { key: 'treeExporterRoot', label: 'Tree exporter folder', folder: true },
  { key: 'comfyInstallDir', label: 'ComfyUI install', folder: true },
  { key: 'comfyModelsDir', label: 'ComfyUI models', folder: true },
  { key: 'tf3GameDir', label: 'Transport Fever 3 folder', folder: true },
  { key: 'tf3ModDir', label: 'TF3 mod folder', folder: true },
  { key: 'pythonPath', label: 'Python executable', folder: false },
  { key: 'modelsDir', label: 'Downloaded weights folder', folder: true },
];

type ToolRow = { value: string; exists: boolean; source: string; emptyMessage: string };

export function normalizeSettingsSection(value: unknown): SettingsSection {
  const text = String(value ?? '').toLowerCase();
  if (text.includes('model') || text.includes('texture')) return 'models';
  if (text.includes('export') || text.includes('maint') || text.includes('failed')) return 'exports';
  return 'paths';
}

type Props = {
  project: ProjectJson | null;
  libraryRoot: string;
  onSaveProject: (next: ProjectJson) => void;
  onSaveLibraryRoot: (root: string) => Promise<void>;
  onClose: () => void;
  /** Open directly on a section. Hints such as Settings > Models pass `models`. */
  section?: SettingsSection;
};

export default function SettingsModal({
  project,
  libraryRoot,
  onSaveProject,
  onSaveLibraryRoot,
  onClose,
  section: initialSection = 'paths',
}: Props) {
  const [blenderPath, setBlenderPath] = useState(project?.blenderPath ?? '');
  const [exportScriptPath, setExportScriptPath] = useState(project?.exportScriptPath ?? '');
  const [root, setRoot] = useState(libraryRoot);
  const [packDir, setPackDir] = useState('');
  const [packReady, setPackReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<SettingsSection>(normalizeSettingsSection(initialSection));
  const [tools, setTools] = useState<Record<string, ToolRow>>({});
  const [pyBusy, setPyBusy] = useState(false);
  const [pyStatus, setPyStatus] = useState('');
  const [modName, setModName] = useState('');
  const [modAuthor, setModAuthor] = useState('');
  const [modPrefix, setModPrefix] = useState('tl_');
  const [modParent, setModParent] = useState('');
  const [modStatus, setModStatus] = useState('');
  const backRef = useRef<HTMLButtonElement>(null);

  useEffect(() => { setSection(normalizeSettingsSection(initialSection)); }, [initialSection]);
  useEffect(() => {
    const api = window.rockStudio;
    if (!api?.getContentPack) return;
    void api.getContentPack().then((p) => { setPackDir(p?.dir || ''); setPackReady(true); }).catch(() => setPackReady(true));
  }, []);
  useEffect(() => { backRef.current?.focus(); }, []);
  useEffect(() => {
    const off = window.rockStudio?.onPythonProgress?.((progress) => {
      if (progress?.message) setPyStatus(progress.message);
    });
    return () => { off?.(); };
  }, []);
  useEffect(() => {
    const api = window.rockStudio;
    if (!api?.getAppPaths) return;
    void api.getAppPaths().then((result) => {
      if (!result?.ok) return;
      const next: Record<string, ToolRow> = {};
      for (const row of result.paths) {
        next[row.key] = { value: row.value || '', exists: !!row.exists, source: row.source || '', emptyMessage: row.emptyMessage || '' };
      }
      setTools(next);
    }).catch(() => {});
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const pickBlender = async () => {
    const p = await window.rockStudio.selectFile({
      title: 'Select Blender executable',
      filters: [
        { name: 'Blender', extensions: ['exe'] },
        { name: 'All', extensions: ['*'] },
      ],
      defaultPath: blenderPath || undefined,
    });
    if (p) setBlenderPath(p);
  };

  const pickExportRoot = async () => {
    const p = await window.rockStudio.selectFolder({
      title: 'Select rock export folder',
      defaultPath: exportScriptPath || undefined,
    });
    if (p) setExportScriptPath(p);
  };

  const pickLibraryRoot = async () => {
    const p = await window.rockStudio.selectFolder({
      title: 'Select Projects Library root',
      defaultPath: root || undefined,
    });
    if (p) setRoot(p);
  };

  const setTool = (key: string, value: string) => setTools((cur) => ({
    ...cur,
    [key]: { value, exists: false, source: 'config', emptyMessage: cur[key]?.emptyMessage || '' },
  }));
  const toolStatus = (row: ToolRow | undefined, value: string) => {
    if (!value) return row?.emptyMessage || 'Not set yet. Nothing is assumed to exist.';
    if (row?.source === 'detected') return 'Found on this PC. Save to keep it.';
    if (row?.source === 'suggested') return 'Suggested folder. It is created when a download starts.';
    if (row && row.exists === false && row.source !== 'suggested') return 'This path was not found.';
    return 'Saved on this PC.';
  };
  const browseTool = async (key: string, label: string, folder: boolean) => {
    const value = tools[key]?.value || '';
    const picked = folder
      ? await window.rockStudio.selectFolder({ title: label, defaultPath: value || undefined })
      : await window.rockStudio.selectFile({ title: label, filters: [{ name: 'Executable', extensions: ['exe'] }, { name: 'All', extensions: ['*'] }], defaultPath: value || undefined });
    if (picked) setTool(key, picked);
  };
  const toolField = (key: string, label: string, folder: boolean) => {
    const row = tools[key];
    const value = row?.value ?? '';
    return (
      <label className="field" key={key}>
        <div className="label-row"><span>{label}</span></div>
        <div className="btn-row tight">
          <input type="text" aria-label={label} value={value} placeholder="Not set" onChange={(e) => setTool(key, e.target.value)} />
          <button type="button" onClick={() => void browseTool(key, label, folder)}>Browse</button>
        </div>
        <p className="hint">{toolStatus(row, value)}</p>
      </label>
    );
  };

  const setupPython = async () => {
    const run = window.rockStudio?.pythonSetup;
    if (!run) { setPyStatus('Python setup is not available in this window.'); return; }
    setPyBusy(true);
    setPyStatus('Looking for Python 3.12.');
    try {
      const result = await run();
      setPyStatus(result?.message || result?.error || 'Python setup finished.');
      if (result?.ok && result.pythonPath) setTool('pythonPath', result.pythonPath);
    } catch (err) {
      setPyStatus(err instanceof Error ? err.message : String(err));
    } finally { setPyBusy(false); }
  };
  const createMod = async () => {
    const run = window.rockStudio?.createMod;
    if (!run) { setModStatus('Creating a mod is not available in this window.'); return; }
    setModStatus('Writing the mod folder.');
    try {
      const result = await run({ parentDir: modParent, name: modName, author: modAuthor, prefix: modPrefix });
      setModStatus(result?.ok ? `Wrote ${result.dir}. Prefix ${result.exportPrefix}.` : (result?.error || 'The mod folder was not written.'));
    } catch (err) {
      setModStatus(err instanceof Error ? err.message : String(err));
    }
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      if (root.trim() && root.trim() !== libraryRoot) {
        await onSaveLibraryRoot(root.trim());
      }
      if (packReady && window.rockStudio?.setContentPack) {
        const pack = await window.rockStudio.setContentPack(packDir.trim());
        if (pack?.exportPrefix) {
          setActiveExportPrefix(pack.exportPrefix);
          (globalThis as { __TL_EXPORT_PREFIX?: string }).__TL_EXPORT_PREFIX = pack.exportPrefix;
        }
        if (pack && 'styleSuffix' in pack) setStyleSuffix(String((pack as { styleSuffix?: string }).styleSuffix || ''));
      }
      if (window.rockStudio?.setAppPaths && Object.keys(tools).length) {
        const partial: Record<string, string> = {};
        for (const field of TOOL_FIELDS) {
          if (tools[field.key]) partial[field.key] = tools[field.key].value;
        }
        await window.rockStudio.setAppPaths(partial);
      }
      if (project) {
        onSaveProject({
          ...project,
          blenderPath,
          exportScriptPath,
        });
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <div className="settings-page" role="dialog" aria-modal="true" aria-label="Settings" data-testid="settings-page">
      <header className="settings-page-header">
        <button ref={backRef} type="button" className="ghost" onClick={onClose} aria-label="Close">
          Back
        </button>
        <h1>Settings</h1>
        <div className="settings-page-actions">
          <button type="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={busy} onClick={save}>
            Save
          </button>
        </div>
      </header>
      <div className="settings-page-body">
        <nav className="settings-nav" aria-label="Settings sections" data-testid="settings-nav">
          {SECTIONS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="settings-nav-btn"
              aria-current={section === item.id ? 'page' : undefined}
              onClick={() => setSection(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="settings-page-main">
          {error && (
            <p className="hint" role="alert" style={{ color: 'var(--danger)' }}>
              {error}
            </p>
          )}
          {section === 'paths' && (
            <section className="settings-section" aria-labelledby="settings-paths-title" data-testid="settings-section-paths">
              <h2 id="settings-paths-title">Paths & Environment</h2>
              <p className="hint">
                {project
                  ? 'Blender paths are stored in this project\'s project.json. Library root is user-level (all projects).'
                  : 'Library root is where New Project creates folders. Until you pick one, that is Documents/Timberline Studio.'}
              </p>
              <label className="field">
                <div className="label-row">
                  <span>Projects library root</span>
                </div>
                <div className="btn-row tight">
                  <input
                    type="text"
                    aria-label="Projects library root"
                    value={root}
                    onChange={(e) => setRoot(e.target.value)}
                  />
                  <button type="button" onClick={pickLibraryRoot}>
                    Browse
                  </button>
                </div>
              </label>
              <label className="field">
                <div className="label-row">
                  <span>Content pack</span>
                </div>
                <div className="btn-row tight">
                  <input
                    type="text"
                    aria-label="Content pack folder"
                    value={packDir}
                    placeholder="Optional folder with pack.json"
                    onChange={(e) => setPackDir(e.target.value)}
                  />
                  <button type="button" onClick={async () => {
                    const p = await window.rockStudio.selectFolder({ title: 'Select a content pack folder', defaultPath: packDir || undefined });
                    if (p) setPackDir(p);
                  }}>
                    Browse
                  </button>
                </div>
                <p className="hint">Leave this empty for the public defaults (prefix tl_, no bundled textures). A pack folder with pack.json can add textures, grass presets and a mod path you already have. Existing projects and the library root are not moved.</p>
              </label>
              {project ? (
                <label className="field">
                  <div className="label-row"><span>Blender</span></div>
                  <div className="btn-row tight">
                    <input type="text" aria-label="Blender executable" value={blenderPath} onChange={(e) => setBlenderPath(e.target.value)} />
                    <button type="button" onClick={pickBlender}>Browse</button>
                  </div>
                  <p className="hint">Used by this project. Saved in project.json.</p>
                </label>
              ) : toolField('blenderPath', 'Blender executable', false)}
              {toolField('modelsDir', 'Downloaded weights folder', true)}
              <div className="settings-path-group">
                <h3>Python</h3>
                <p className="hint">Texture generation needs Python 3.12. Set up Python environment creates a venv in the app data folder and installs the pinned packages, including the CUDA 12.8 torch build. It does not replace a Python path that is already saved. Use existing Python points at a python.exe you already have.</p>
                <button type="button" onClick={() => void setupPython()} disabled={pyBusy}>{pyBusy ? 'Setting up Python…' : 'Set up Python environment'}</button>
                {pyStatus ? <p className="hint" role="status">{pyStatus}</p> : null}
                {toolField('pythonPath', 'Use existing Python', false)}
              </div>
              <div className="settings-path-group">
                <h3>Transport Fever 3</h3>
                {toolField('tf3GameDir', 'Transport Fever 3 folder', true)}
                {toolField('tf3ModDir', 'TF3 mod folder', true)}
                <h3>New TF3 mod</h3>
                <p className="hint">Writes mod.json, mod.lua, and strings.lua, plus content/terrain/materials and content/assets/vegetation. Nothing is written inside the game folder.</p>
                <label className="field"><div className="label-row"><span>Mod name</span></div><input aria-label="New mod name" value={modName} onChange={(e) => setModName(e.target.value)} /></label>
                <label className="field"><div className="label-row"><span>Author</span></div><input aria-label="New mod author" value={modAuthor} onChange={(e) => setModAuthor(e.target.value)} /></label>
                <label className="field"><div className="label-row"><span>Prefix</span></div><input aria-label="New mod prefix" value={modPrefix} onChange={(e) => setModPrefix(e.target.value)} /></label>
                <label className="field">
                  <div className="label-row"><span>Folder</span></div>
                  <div className="btn-row tight">
                    <input aria-label="New mod folder" value={modParent} onChange={(e) => setModParent(e.target.value)} />
                    <button type="button" onClick={async () => { const p = await window.rockStudio.selectFolder({ title: 'Folder for the new mod', defaultPath: modParent || undefined }); if (p) setModParent(p); }}>Browse</button>
                  </div>
                </label>
                <button type="button" onClick={() => void createMod()}>Create mod folder</button>
                {modStatus ? <p className="hint" role="status">{modStatus}</p> : null}
              </div>
              <div className="settings-path-group">
                <h3>ComfyUI</h3>
                {toolField('comfyInstallDir', 'ComfyUI install', true)}
                {toolField('comfyModelsDir', 'ComfyUI models', true)}
              </div>
              <details className="settings-advanced">
                <summary>Advanced and project paths</summary>
                {toolField('treeExporterRoot', 'Tree exporter folder', true)}
                {project && (
                  <label className="field">
                    <div className="label-row"><span>Rock export folder</span></div>
                    <div className="btn-row tight">
                      <input type="text" aria-label="Rock export folder" value={exportScriptPath} onChange={(e) => setExportScriptPath(e.target.value)} />
                      <button type="button" onClick={pickExportRoot}>Browse</button>
                    </div>
                    <p className="hint">Project export script folder. Saved in project.json.</p>
                  </label>
                )}
              </details>
            </section>
          )}
          {section === 'models' && (
            <section className="settings-section" aria-labelledby="settings-models-title" data-testid="settings-section-models">
              <h2 id="settings-models-title">Texture Models</h2>
              <ModelsSettings />
            </section>
          )}
          {section === 'exports' && (
            <section className="settings-section" aria-labelledby="settings-exports-title" data-testid="settings-section-exports">
              <h2 id="settings-exports-title">Exports & Maintenance</h2>
              <p className="hint">Failed or rolled-back exports stay on disk until you prune them. Nothing here touches a live mod.</p>
              <FailedRunsSettings />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
