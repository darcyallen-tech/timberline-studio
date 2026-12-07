import FineSlider from './FineSlider';
import { useEffect, useRef, useState } from 'react';
import type { SetMapSlot, TextureSetInfo } from '../types/api';
import {
  IMAGE_EXTS,
  SET_SLOTS,
  autoDetect,
  baseName,
  buildMgaPng,
  DEFAULT_DERIVE,
  decodeImage,
  deriveFromAlbedo,
  renderSetThumb,
  rgbaToPng,
  type DeriveOptions,
  type Generated,
  type Rgba,
  thumbDataUrl,
} from '../lib/textureSetTools';

type Props = {
  onClose: () => void;
  onSaved: (set: TextureSetInfo) => void;
  onStatus: (message: string, tone?: 'ok' | 'busy' | 'err' | 'idle') => void;
  /** Destination folder relative to Textures/. */
  folder?: string;
  /** Pre-filled image paths (drag-and-drop import) — auto-detected on open. */
  initialFiles?: string[];
  initialName?: string;
};

type Files = Partial<Record<SetMapSlot, string>>;

function isImage(p: string) {
  const ext = p.split('.').pop()?.toLowerCase() ?? '';
  return IMAGE_EXTS.includes(ext);
}

function SlotThumb({ path, preview }: { path?: string; preview?: string | null }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setSrc(null);
    (async () => {
      if (preview) {
        setSrc(preview);
        return;
      }
      if (!path || !window.rockStudio) return;
      const img = await decodeImage(window.rockStudio, path);
      if (!cancelled && img) setSrc(thumbDataUrl(img, 96));
    })();
    return () => {
      cancelled = true;
    };
  }, [path, preview]);
  return (
    <div className="tex-slot-thumb">
      {src ? <img src={src} alt="" draggable={false} /> : <span>{path ? '…' : 'drop / pick'}</span>}
    </div>
  );
}

export default function NewTextureSetModal({ onClose, onSaved, onStatus, folder, initialFiles, initialName }: Props) {
  const [name, setName] = useState(initialName ?? '');
  const [files, setFiles] = useState<Files>({});
  const [why, setWhy] = useState<Record<string, string>>({});
  const [unused, setUnused] = useState<string[]>([]);
  const [working, setWorking] = useState(false);
  const [derive, setDerive] = useState(false);
  const [opts, setOpts] = useState<DeriveOptions>(DEFAULT_DERIVE);
  const [gen, setGen] = useState<Generated>({});
  const [genPreview, setGenPreview] = useState<Partial<Record<SetMapSlot, string>>>({});
  const albRef = useRef<{ path: string; img: Rgba } | null>(null);
  const api = window.rockStudio;

  // Live "Generate from albedo": derive at full res (debounced), preview at 96 px.
  useEffect(() => {
    let cancelled = false;
    const alb = files.albedo;
    if (!derive || !alb || !api) {
      setGen({});
      setGenPreview({});
      return;
    }
    const t = window.setTimeout(async () => {
      try {
        if (albRef.current?.path !== alb) {
          const img = await decodeImage(api, alb);
          if (!img) return;
          albRef.current = { path: alb, img };
        }
        if (cancelled) return;
        const g = deriveFromAlbedo(albRef.current!.img, opts);
        if (cancelled) return;
        setGen(g);
        const pv: Partial<Record<SetMapSlot, string>> = {};
        (Object.keys(g) as SetMapSlot[]).forEach((k) => {
          pv[k] = thumbDataUrl(g[k]!, 96);
        });
        setGenPreview(pv);
      } catch (err) {
        onStatus(err instanceof Error ? err.message : String(err), 'err');
      }
    }, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derive, files.albedo, opts]);

  // Drag-and-drop import: auto-detect the dropped files; a lone image → albedo + Generate.
  useEffect(() => {
    if (!api || !initialFiles?.length) return;
    let cancelled = false;
    (async () => {
      setWorking(true);
      try {
        if (initialFiles.length === 1) {
          setFiles({ albedo: initialFiles[0] });
          setDerive(true);
        } else {
          const r = await autoDetect(api, initialFiles);
          if (cancelled) return;
          setFiles(r.assigned);
          setWhy(r.why);
          setUnused(r.unused);
          if (!r.assigned.normal || !r.assigned.roughness) setDerive(true);
        }
      } finally {
        if (!cancelled) setWorking(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setOpt = <K extends keyof DeriveOptions>(k: K, v: DeriveOptions[K]) =>
    setOpts((o) => ({ ...o, [k]: v }));
  /** Generated maps only fill slots that have no picked file. */
  const genFor = (slot: SetMapSlot) => (derive && !files[slot] ? gen[slot] : undefined);

  const setSlot = (slot: SetMapSlot, p: string | null) =>
    setFiles((prev) => {
      const next = { ...prev };
      if (p) {
        // A file lives in one slot only
        (Object.keys(next) as SetMapSlot[]).forEach((k) => {
          if (next[k] === p) delete next[k];
        });
        next[slot] = p;
      } else delete next[slot];
      return next;
    });

  const pick = async (slot: SetMapSlot) => {
    if (!api) return;
    const p = await api.selectFile({
      title: `Pick ${slot} map`,
      filters: [{ name: 'Images', extensions: IMAGE_EXTS }],
    });
    if (p) setSlot(slot, p);
  };

  const onDrop = (slot: SetMapSlot, e: React.DragEvent) => {
    e.preventDefault();
    const f = e.dataTransfer.files?.[0];
    if (!f || !api) return;
    const p = api.pathForFile(f);
    if (p && isImage(p)) setSlot(slot, p);
    else onStatus('Drop a png / jpg / tga / webp file', 'err');
  };

  const importFolder = async () => {
    if (!api) return;
    const dir = await api.selectFolder({ title: 'Import texture folder (auto-detect maps)' });
    if (!dir) return;
    setWorking(true);
    onStatus('Analysing maps…', 'busy');
    try {
      const list = await api.listImageFiles(dir);
      const result = await autoDetect(api, list.map((x) => x.path));
      setFiles(result.assigned);
      setWhy(result.why);
      setUnused(result.unused);
      if (!name.trim()) {
        const folder = baseName(dir).replace(/^fal-ai-/, '').replace(/[-_]+/g, ' ');
        setName(folder.replace(/\b\w/g, (c) => c.toUpperCase()));
      }
      onStatus(`Auto-detected ${Object.keys(result.assigned).length} of ${list.length} maps — check slots`, 'ok');
    } catch (err) {
      onStatus(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setWorking(false);
    }
  };

  const save = async () => {
    if (!api) return;
    if (!name.trim()) {
      onStatus('Name the set first', 'err');
      return;
    }
    setWorking(true);
    onStatus(`Saving ${name.trim()}…`, 'busy');
    try {
      const useGen: Generated = {};
      (Object.keys(gen) as SetMapSlot[]).forEach((k) => {
        const g = genFor(k);
        if (g) useGen[k] = g;
      });
      const generated: Partial<Record<SetMapSlot, ArrayBuffer>> = {};
      for (const k of Object.keys(useGen) as SetMapSlot[]) {
        generated[k] = await rgbaToPng(useGen[k]!);
      }
      const [mgaPng, thumbPng] = await Promise.all([
        buildMgaPng(api, files, useGen),
        renderSetThumb(api, files, useGen),
      ]);
      const set = await api.saveTextureSet({
        name: name.trim(),
        files,
        mgaPng,
        thumbPng,
        generated,
        deriveOptions: Object.keys(generated).length ? opts : undefined,
        folder,
      });
      onStatus(`Saved texture set ${set.name}`, 'ok');
      onSaved(set);
    } catch (err) {
      onStatus(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setWorking(false);
    }
  };

  const canSave = Boolean(name.trim() && files.albedo) && !working;

  const renderSlot = ({ slot, label }: (typeof SET_SLOTS)[number]) => {
    const p = files[slot];
    const g = genFor(slot);
    return (
      <div
        key={slot}
        className={`tex-slot${p ? ' filled' : g ? ' generated' : ''}`}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => onDrop(slot, e)}
      >
        <button type="button" className="tex-slot-pick" disabled={working} onClick={() => void pick(slot)} title={p ?? 'Pick or drop a file'}>
          <SlotThumb path={p} preview={!p && g ? genPreview[slot] : null} />
        </button>
        <div className="tex-slot-meta">
          <div className="name">
            {label}
            {slot === 'albedo' ? <span className="opt"> · required</span> : <span className="opt"> · optional</span>}
          </div>
          <div className="sub" title={p}>{p ? baseName(p) : g ? 'generated from albedo' : '—'}</div>
          {p && why[p] ? <div className="sub why">{why[p]}</div> : null}
          {p ? (
            <button type="button" className="ghost tiny" onClick={() => setSlot(slot, null)}>
              Clear
            </button>
          ) : null}
        </div>
      </div>
    );
  };

  const slider = (k: keyof DeriveOptions, label: string, min: number, max: number, step: number) => (
    <label className="field" key={k}>
      <div className="label-row">
        <span>{label}</span>
        <span className="value">{Number(opts[k]).toFixed(2)}</span>
      </div>
      <FineSlider min={min} max={max} step={step} value={Number(opts[k])} onChange={(e) => setOpt(k, Number(e.target.value) as never)} />
    </label>
  );

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal tex-new-modal" onClick={(e) => e.stopPropagation()}>
        <header>New Texture Set{folder ? ` → ${folder}` : ''}</header>
        <div className="body">
          <div className="field">
            <label>Name</label>
            <input
              type="text"
              value={name}
              placeholder="Patina Stone"
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
          </div>
          <div className="btn-row tight" style={{ margin: '8px 0 12px' }}>
            <button type="button" disabled={working} onClick={() => void importFolder()}>
              Import folder…
            </button>
            <span className="hint" style={{ margin: 0 }}>
              Guesses slots from file names, then from the pixels (normal = bluish, roughness/height = grey, colour = chroma).
            </span>
          </div>
          <div className="tex-slot-grid">
            {SET_SLOTS.filter((x) => !x.optional).map(renderSlot)}
          </div>
          <div className="tex-derive">
            <label className="tex-derive-toggle">
              <input type="checkbox" checked={derive} disabled={!files.albedo} onChange={(e) => setDerive(e.target.checked)} />
              <span>
                Generate from albedo
                <span className="opt"> — derive normal + roughness (and height / AO) locally; picked files win</span>
              </span>
            </label>
            {derive && (
              <div className="tex-derive-grid">
                {slider('blur', 'Height blur (px)', 0, 8, 1)}
                {slider('heightContrast', 'Height contrast', 0.5, 3, 0.05)}
                {slider('strength', 'Normal strength', 0.5, 10, 0.1)}
                {slider('roughLevel', 'Roughness level', 0, 1, 0.01)}
                {slider('roughContrast', 'Roughness contrast', 0, 2, 0.05)}
                <label className="tex-derive-toggle">
                  <input type="checkbox" checked={opts.invertG} onChange={(e) => setOpt('invertG', e.target.checked)} />
                  <span>Invert G (DirectX normal)</span>
                </label>
                <label className="tex-derive-toggle">
                  <input type="checkbox" checked={opts.ao} onChange={(e) => setOpt('ao', e.target.checked)} />
                  <span>Derive AO from cavities</span>
                </label>
              </div>
            )}
          </div>
          <details className="tex-advanced">
            <summary>Advanced — AO, Metal, Height (optional; metalness defaults to 0)</summary>
            <div className="tex-slot-grid">{SET_SLOTS.filter((x) => x.optional).map(renderSlot)}</div>
          </details>
          {unused.length > 0 && (
            <p className="hint">
              Not used:{' '}
              {unused.map((p) => (
                <span key={p} title={why[p]}>
                  <code className="path-inline">{baseName(p)}</code>
                  {why[p] ? ` (${why[p]}) ` : ' '}
                </span>
              ))}
            </p>
          )}
          <p className="hint">
            Saved to <code className="path-inline">Textures/{'{Set}'}/</code> as{' '}
            <code className="path-inline">{'{slug}'}_albedo / _normal / _roughness…</code> plus a packed{' '}
            <code className="path-inline">_mga.png</code> (gloss = 1 − roughness) and a lit-sphere <code className="path-inline">thumb.png</code>.
          </p>
        </div>
        <footer>
          <button type="button" onClick={onClose} disabled={working}>
            Cancel
          </button>
          <button type="button" className="primary" disabled={!canSave} onClick={() => void save()}>
            {working ? 'Working…' : 'Save set'}
          </button>
        </footer>
      </div>
    </div>
  );
}
