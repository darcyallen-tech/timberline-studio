import { useEffect, useMemo, useState } from 'react';
import type { TextureFolderNode, TextureSetInfo } from '../types/api';
import NewTextureSetModal from './NewTextureSetModal';
import AssignSpeciesTexture from './AssignSpeciesTexture';
import { remapSpeciesTextures } from '../lib/speciesTextureAssignments';
import { prettyName, quickImportImages, regenerateSet } from '../lib/textureImport';

type Status = (message: string, tone?: 'ok' | 'busy' | 'err' | 'idle') => void;

type Props = {
  /** 'page' = full Texture Library tab; 'picker' = generator modal (click applies). */
  mode: 'page' | 'picker';
  onStatus: Status;
  /** Picker: apply set to the active asset. */
  onPick?: (set: TextureSetInfo) => void;
  canPick?: boolean;
  activeSetId?: string | null;
  /** Extra sets shown first in the root (e.g. the asset's virtual bake). */
  extraSets?: TextureSetInfo[];
  busy?: boolean;
  /** Bumped by the parent to force a reload. */
  refreshKey?: number;
  onChanged?: () => void;
  /** Opens the texture generator with this library folder as the save destination. */
  onGenerate?: (folder: string) => void;
  /** Regen on a generated set: reopen the generator with its stored settings. */
  onRegenGenerated?: (set: TextureSetInfo) => void;
};

const DRAG_MIME = 'application/x-rockstudio-texture';

export function SetThumb({ path }: { path: string | null | undefined }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!path || !window.rockStudio) {
        setSrc(null);
        return;
      }
      try {
        const url = await window.rockStudio.thumbAsDataUrl(path);
        if (!cancelled) setSrc(url);
      } catch {
        if (!cancelled) setSrc(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path]);
  return (
    <div className="tex-set-thumb">
      {src ? <img src={src} alt="" draggable={false} /> : <span className="tex-set-placeholder">no preview</span>}
    </div>
  );
}

function countAll(n: TextureFolderNode): number {
  return n.setCount + n.children.reduce((a, c) => a + countAll(c), 0);
}

export default function TextureBrowser({
  mode,
  onStatus,
  onPick,
  canPick,
  activeSetId,
  extraSets = [],
  busy,
  refreshKey,
  onChanged,
  onGenerate,
  onRegenGenerated,
}: Props) {
  const api = window.rockStudio;
  const [tree, setTree] = useState<TextureFolderNode | null>(null);
  const [sets, setSets] = useState<TextureSetInfo[]>([]);
  const [rootPath, setRootPath] = useState('');
  const [folder, setFolder] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set(['']));
  const [query, setQuery] = useState('');
  const [working, setWorking] = useState(false);
  const [dropOver, setDropOver] = useState<string | null>(null);
  const [dlg, setDlg] = useState<{
    title: string;
    value: string;
    choices?: string[];
    resolve: (v: string | null) => void;
  } | null>(null);
  // Electron has no window.prompt — small in-app prompt instead.
  const ask = (title: string, value: string, choices?: string[]) =>
    new Promise<string | null>((resolve) => setDlg({ title, value, choices, resolve }));
  const closeDlg = (v: string | null) => {
    dlg?.resolve(v);
    setDlg(null);
  };
  const [assignSource, setAssignSource] = useState<TextureSetInfo | null>(null);
  const [newSet, setNewSet] = useState<{ files?: string[]; name?: string } | null>(null);

  const refresh = async () => {
    if (!api) return;
    try {
      const r = await api.textureTree();
      setTree(r.tree);
      setSets(r.sets);
      setRootPath(r.root);
    } catch (err) {
      onStatus(err instanceof Error ? err.message : String(err), 'err');
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);

  const changed = async () => {
    await refresh();
    onChanged?.();
  };

  const run = async (label: string, fn: () => Promise<void>) => {
    setWorking(true);
    onStatus(label, 'busy');
    try {
      await fn();
    } catch (err) {
      onStatus(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setWorking(false);
    }
  };

  const q = query.trim().toLowerCase();
  const visible = useMemo(() => {
    // Search covers all folders; otherwise only the selected folder.
    const lib = q
      ? sets.filter((s) => `${s.name} ${s.id}`.toLowerCase().includes(q))
      : sets.filter((s) => (s.folder ?? '') === folder);
    const extra = !folder || q ? extraSets.filter((s) => !q || s.name.toLowerCase().includes(q)) : [];
    return [...extra, ...lib];
  }, [sets, folder, q, extraSets]);

  // ——— Folder actions ———
  const newFolder = async () => {
    const name = await ask(`New folder in ${folder || 'Textures'}`, 'New folder');
    if (!name?.trim() || !api) return;
    void run('Creating folder…', async () => {
      const r = await api.createTextureFolder({ parent: folder, name: name.trim() });
      setExpanded((e) => new Set([...e, folder]));
      setFolder(r.path);
      await changed();
      onStatus(`Created ${r.path}`, 'ok');
    });
  };

  const renameFolder = async (path: string) => {
    if (!path || !api) return;
    const cur = path.split('/').pop() ?? path;
    const name = await ask('Rename folder', cur);
    if (!name?.trim() || name.trim() === cur) return;
    void run('Renaming folder…', async () => {
      const r = await api.renameTextureFolder({ folder: path, name: name.trim() });
      remapSpeciesTextures(path, r.path);
      if (folder === path || folder.startsWith(path + '/')) setFolder(r.path + folder.slice(path.length));
      await changed();
      onStatus(`Renamed to ${r.path}`, 'ok');
    });
  };

  const deleteFolder = (path: string) => {
    if (!path || !api) return;
    void run('Deleting folder…', async () => {
      let r = await api.deleteTextureFolder({ folder: path });
      if (r.notEmpty) {
        const node = findNode(tree, path);
        const n = node ? countAll(node) : 0;
        const ok = window.confirm(
          `Folder "${path}" is not empty (${n} texture set${n === 1 ? '' : 's'} inside, including subfolders).\n\nDelete it and everything in it? Assets that already use these sets keep their copied maps.`,
        );
        if (!ok) {
          onStatus('Delete cancelled', 'idle');
          return;
        }
        r = await api.deleteTextureFolder({ folder: path, force: true });
      }
      if (!r.ok) throw new Error(r.error ?? 'Delete failed');
      if (folder === path || folder.startsWith(path + '/')) setFolder(path.split('/').slice(0, -1).join('/'));
      await changed();
      onStatus(`Deleted ${path}`, 'ok');
    });
  };

  const moveItem = (from: string, toFolder: string) => {
    if (!api) return;
    const parent = from.includes('/') ? from.slice(0, from.lastIndexOf('/')) : '';
    if (parent === toFolder) return;
    void run('Moving…', async () => {
      const r = await api.moveTextureItem({ from, toFolder });
      remapSpeciesTextures(from, r.id);
      await changed();
      onStatus(`Moved to ${toFolder || 'Textures'} (${r.id})`, 'ok');
    });
  };

  // ——— Set actions ———
  const renameSet = async (s: TextureSetInfo) => {
    if (!api) return;
    const next = await ask('Rename texture set', s.name);
    if (!next?.trim() || next.trim() === s.name) return;
    void run('Renaming…', async () => {
      const renamed = await api.renameTextureSet({ setId: s.id, name: next.trim() });
      remapSpeciesTextures(s.id, renamed.id, renamed.name);
      await changed();
      onStatus(`Renamed to ${next.trim()}`, 'ok');
    });
  };

  const deleteSet = (s: TextureSetInfo) => {
    if (!api) return;
    if (!window.confirm(`Delete texture set "${s.name}" from the library? Assets that already use it keep their copied maps.`)) return;
    void run('Deleting…', async () => {
      const r = await api.deleteTextureSet(s.id);
      if (!r.ok) throw new Error(r.error ?? 'Delete failed');
      await changed();
      onStatus(`Deleted ${s.name}`, 'ok');
    });
  };

  const moveSetPrompt = async (s: TextureSetInfo) => {
    const paths = flatten(tree).map((n) => n.path || '(root)');
    const to = await ask(`Move "${s.name}" to folder`, s.folder || '(root)', paths);
    if (to == null) return;
    const t = to.trim() === '(root)' ? '' : to.trim().replace(/^\/+|\/+$/g, '');
    if (!paths.includes(t || '(root)')) {
      onStatus(`No folder "${t}"`, 'err');
      return;
    }
    moveItem(s.id, t);
  };

  const regen = (s: TextureSetInfo) => {
    if (s.generator && onRegenGenerated) {
      onRegenGenerated(s);
      return;
    }
    if (!api) return;
    if (!window.confirm(`Re-generate maps for "${s.name}" from its albedo?\nGenerated (and missing) normal / roughness / height plus MGA and thumbnail are overwritten; maps imported from files are kept.`)) return;
    void run(`Re-generating ${s.name}…`, async () => {
      await regenerateSet(api, s);
      await changed();
      onStatus(`Re-generated ${s.name}`, 'ok');
    });
  };

  // ——— Import ———
  const importPaths = async (paths: string[]) => {
    if (!api || !paths.length) return;
    const infos = await Promise.all(paths.map((p) => api.inspectPath(p)));
    const looseImages = infos.filter((i) => i.kind === 'file').flatMap((i) => i.images);
    const dirs = infos.filter((i) => i.kind === 'dir');
    // A single folder with images (or loose files) → interactive dialog
    if (!dirs.length && looseImages.length) {
      setNewSet({ files: looseImages, name: prettyName(looseImages[0]) });
      return;
    }
    if (dirs.length === 1 && !looseImages.length && dirs[0].images.length) {
      setNewSet({ files: dirs[0].images, name: prettyName(dirs[0].path) });
      return;
    }
    // Batch: each dropped dir with images → a set; a dir with only subfolders → one set per subfolder
    const jobs: { name: string; images: string[]; sub: string }[] = [];
    for (const d of dirs) {
      if (d.images.length) jobs.push({ name: prettyName(d.path), images: d.images, sub: '' });
      for (const sd of d.dirs) {
        const si = await api.inspectPath(sd);
        if (si.images.length) {
          jobs.push({ name: prettyName(sd), images: si.images, sub: d.images.length ? '' : prettyName(d.path) });
        }
      }
    }
    if (!jobs.length) {
      onStatus('No png / jpg / tga / webp maps found in the dropped items', 'err');
      return;
    }
    const groupFolders = [...new Set(jobs.map((j) => j.sub).filter(Boolean))];
    const ok = window.confirm(
      `Batch import ${jobs.length} texture set${jobs.length === 1 ? '' : 's'} into "${folder || 'Textures'}"${
        groupFolders.length ? ` (grouped in folder${groupFolders.length > 1 ? 's' : ''} ${groupFolders.join(', ')})` : ''
      }?\nMaps are auto-detected; missing normal / roughness / height are generated from the albedo.`,
    );
    if (!ok) return;
    await run(`Importing ${jobs.length} sets…`, async () => {
      const folderFor: Record<string, string> = {};
      for (const g of groupFolders) {
        try {
          folderFor[g] = (await api.createTextureFolder({ parent: folder, name: g })).path;
        } catch {
          folderFor[g] = [folder, g.replace(/\s+/g, '_')].filter(Boolean).join('/');
        }
      }
      let done = 0;
      const skipped: string[] = [];
      for (const j of jobs) {
        onStatus(`Importing ${j.name} (${done + 1}/${jobs.length})…`, 'busy');
        const s = await quickImportImages(api, j.images, j.name, j.sub ? folderFor[j.sub] : folder);
        if (s) done += 1;
        else skipped.push(j.name);
      }
      await changed();
      onStatus(
        `Imported ${done} set${done === 1 ? '' : 's'}${skipped.length ? ` · no albedo found in: ${skipped.join(', ')}` : ''}`,
        skipped.length ? 'err' : 'ok',
      );
    });
  };

  const importButton = async () => {
    if (!api) return;
    const dir = await api.selectFolder({ title: 'Import a texture folder (or a folder of set folders)' });
    if (dir) await importPaths([dir]);
  };

  const onGridDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDropOver(null);
    if (e.dataTransfer.types.includes(DRAG_MIME)) {
      moveItem(e.dataTransfer.getData(DRAG_MIME), folder);
      return;
    }
    if (!api) return;
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => api.pathForFile(f))
      .filter((p): p is string => Boolean(p));
    void importPaths(paths);
  };

  const onFolderDrop = (path: string, e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDropOver(null);
    if (e.dataTransfer.types.includes(DRAG_MIME)) {
      moveItem(e.dataTransfer.getData(DRAG_MIME), path);
      return;
    }
    if (!api) return;
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => api.pathForFile(f))
      .filter((p): p is string => Boolean(p));
    setFolder(path);
    void importPaths(paths);
  };

  const renderNode = (n: TextureFolderNode, depth: number) => {
    const open = expanded.has(n.path) || Boolean(q);
    const sel = folder === n.path;
    return (
      <div key={n.path || '__root'}>
        <div
          className={`tex-tree-row${sel ? ' active' : ''}${dropOver === `f:${n.path}` ? ' drop' : ''}`}
          style={{ paddingLeft: 6 + depth * 14 }}
          onClick={() => setFolder(n.path)}
          onDoubleClick={() => void renameFolder(n.path)}
          draggable={Boolean(n.path) && mode === 'page'}
          onDragStart={(e) => {
            e.dataTransfer.setData(DRAG_MIME, n.path);
            e.dataTransfer.effectAllowed = 'move';
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDropOver(`f:${n.path}`);
          }}
          onDragLeave={() => setDropOver((d) => (d === `f:${n.path}` ? null : d))}
          onDrop={(e) => onFolderDrop(n.path, e)}
          title={n.path || rootPath}
        >
          <button
            type="button"
            className="tex-tree-twisty"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((x) => {
                const nx = new Set(x);
                if (nx.has(n.path)) nx.delete(n.path);
                else nx.add(n.path);
                return nx;
              });
            }}
            style={{ visibility: n.children.length ? 'visible' : 'hidden' }}
          >
            {open ? '▾' : '▸'}
          </button>
          <span className="tex-tree-name">{n.name}</span>
          <span className="tex-tree-count">{countAll(n)}</span>
        </div>
        {open && n.children.map((c) => renderNode(c, depth + 1))}
      </div>
    );
  };

  const disabled = working || Boolean(busy);

  return (
    <div className={`tex-browser tex-browser-${mode}`}>
      <aside className="tex-tree">
        <div className="tex-tree-tools">
          <button type="button" className="tiny" disabled={disabled} onClick={() => void newFolder()} title="New folder inside the selected folder">
            + Folder
          </button>
          <button type="button" className="ghost tiny" disabled={disabled || !folder} onClick={() => void renameFolder(folder)}>
            Rename
          </button>
          <button type="button" className="ghost tiny danger" disabled={disabled || !folder} onClick={() => deleteFolder(folder)}>
            Delete
          </button>
        </div>
        <div className="tex-tree-list">{tree ? renderNode(tree, 0) : <div className="hint">Loading…</div>}</div>
        <p className="hint tex-tree-hint">Drag a set onto a folder to move it. Drop files on a folder to import into it.</p>
      </aside>
      <section
        className={`tex-grid-pane${dropOver === 'grid' ? ' drop' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          if (dropOver !== 'grid') setDropOver('grid');
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDropOver(null);
        }}
        onDrop={onGridDrop}
      >
        <div className="tex-grid-tools">
          <input
            type="search"
            className="tex-search"
            placeholder="Search all sets…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button type="button" className="outline" disabled={disabled} onClick={() => void importButton()}>
            Import…
          </button>
          {onGenerate && (
            <button type="button" className="primary" disabled={disabled} onClick={() => onGenerate(folder)} title={`Texture generator: saves into ${folder ? `Textures/${folder}` : 'Textures'}`}>
              Generate{'\u2026'}
            </button>
          )}
          <button type="button" disabled={disabled} onClick={() => setNewSet({})}>
            New Texture Set…
          </button>
          <button type="button" className="ghost" disabled={disabled} onClick={() => void refresh()}>
            Refresh
          </button>
        </div>
        <div className="tex-grid-crumb">
          {q ? `Search results for “${query.trim()}” (all folders)` : `Textures/${folder}`}
          <span className="hint"> · {visible.length} set{visible.length === 1 ? '' : 's'}</span>
        </div>
        {visible.length === 0 ? (
          <div className="empty-state">
            {q ? 'No matching sets.' : 'No texture sets yet. Generate your first texture set, then save it here. You can also import image files, or load a content pack from Settings if you already have textures.'}
          </div>
        ) : (
          <div className="tex-sets-grid">
            {visible.map((s) => {
              const active = activeSetId === s.id;
              const lib = s.kind === 'library';
              return (
                <div
                  key={s.id}
                  className={`tex-set-card${s.kind === 'bake' ? ' bake' : ''}${active ? ' active' : ''}`}
                  draggable={lib}
                  onDragStart={(e) => {
                    e.dataTransfer.setData(DRAG_MIME, s.id);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                >
                  <button
                    type="button"
                    className="tex-set-apply"
                    disabled={mode === 'picker' ? !canPick || disabled : false}
                    onClick={() => (mode === 'picker' ? onPick?.(s) : undefined)}
                    // Double-click opens the set: generated sets reopen in the Texture Generator, others show their folder.
                    onDoubleClick={() => { if (mode === 'picker') return; if (s.generator && onRegenGenerated) onRegenGenerated(s); else void api?.showItemInFolder(s.dir); }}
                    title={mode === 'picker' ? (canPick ? `Apply ${s.name}` : 'Select an asset first') : s.dir}
                  >
                    <SetThumb path={s.previewPath} />
                    <div className="tex-set-meta">
                      <div className="name">{s.name}</div>
                      <div className="sub">
                        {active ? 'active · ' : ''}
                        {s.kind === 'bake' ? 'bake' : q && s.folder ? s.folder : 'library'}
                        {s.albPath ? ' · alb' : ''}
                        {s.nrmPath ? ' · nrm' : ''}
                        {s.mgaPath ? ' · mga' : ''}
                        {s.generator && Number.isFinite(s.generator.seed) ? <span className="card-seed" title="Generator seed">seed {s.generator.seed}</span> : null}
                        {s.generator ? <span className="tex-set-tag" style={{ marginLeft: 6, padding: '0 5px', border: '1px solid var(--moss)', borderRadius: 3, color: 'var(--moss)' }} title={`Generated: seed ${s.generator.seed}, ${s.generator.preset}`}>generated</span> : null}
                      </div>
                    </div>
                  </button>
                  {lib && (
                    <div className="tex-set-actions">
                        <button type="button" disabled={!!working} onClick={(e) => { e.stopPropagation(); setAssignSource(s); }}>Assign to…</button>
                      <button type="button" className="ghost tiny" disabled={disabled} onClick={() => void renameSet(s)}>
                        Rename
                      </button>
                      <button type="button" className="ghost tiny" disabled={disabled} onClick={() => void moveSetPrompt(s)}>
                        Move
                      </button>
                      <button type="button" className="ghost tiny" disabled={disabled} onClick={() => regen(s)} title="Re-generate maps from albedo">
                        Regen
                      </button>
                      <button type="button" className="ghost tiny danger" disabled={disabled} onClick={() => deleteSet(s)}>
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
      {assignSource && <AssignSpeciesTexture source={assignSource} sets={sets} onClose={() => setAssignSource(null)} onAssigned={message => onStatus(message, 'ok')} />}
      {dlg && (
        <div className="modal-backdrop" onClick={() => closeDlg(null)}>
          <div className="modal tex-prompt" onClick={(e) => e.stopPropagation()}>
            <header>{dlg.title}</header>
            <div className="body">
              {dlg.choices ? (
                <select autoFocus value={dlg.value} onChange={(e) => setDlg({ ...dlg, value: e.target.value })}>
                  {dlg.choices.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  autoFocus
                  value={dlg.value}
                  onChange={(e) => setDlg({ ...dlg, value: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') closeDlg(dlg.value);
                    if (e.key === 'Escape') closeDlg(null);
                  }}
                />
              )}
            </div>
            <footer>
              <button type="button" onClick={() => closeDlg(null)}>
                Cancel
              </button>
              <button type="button" className="primary" onClick={() => closeDlg(dlg.value)}>
                OK
              </button>
            </footer>
          </div>
        </div>
      )}
      {newSet && (
        <div onClick={(e) => e.stopPropagation()}>
          <NewTextureSetModal
            folder={folder}
            initialFiles={newSet.files}
            initialName={newSet.name}
            onClose={() => setNewSet(null)}
            onStatus={onStatus}
            onSaved={() => {
              setNewSet(null);
              void changed();
            }}
          />
        </div>
      )}
    </div>
  );
}

function findNode(n: TextureFolderNode | null, path: string): TextureFolderNode | null {
  if (!n) return null;
  if (n.path === path) return n;
  for (const c of n.children) {
    const f = findNode(c, path);
    if (f) return f;
  }
  return null;
}

function flatten(n: TextureFolderNode | null): TextureFolderNode[] {
  if (!n) return [];
  return [n, ...n.children.flatMap(flatten)];
}
