import { useEffect, useState } from 'react';
import type { TextureSetInfo } from '../types/api';
import TextureBrowser from './TextureBrowser';

type Props = {
  open: boolean;
  onClose: () => void;
  collectionDir: string | null;
  assetName: string | null;
  activeSetLabel?: string;
  /** setId from the active asset's textures.json (for the highlight). */
  activeSetId?: string | null;
  disabled?: boolean;
  busy?: boolean;
  onApplied: () => void;
  onStatus: (message: string, tone?: 'ok' | 'busy' | 'err' | 'idle') => void;
};

export default function TexturesLibrary({
  open,
  onClose,
  collectionDir,
  assetName,
  activeSetLabel,
  activeSetId,
  disabled,
  busy,
  onApplied,
  onStatus,
}: Props) {
  const [bakeSets, setBakeSets] = useState<TextureSetInfo[]>([]);
  const [working, setWorking] = useState(false);
  const [rev, setRev] = useState(0);

  // The asset's own bake is a virtual set shown at the root of the tree.
  const refresh = async () => {
    setRev((r) => r + 1);
    if (!window.rockStudio || !collectionDir || !assetName) {
      setBakeSets([]);
      return;
    }
    try {
      const list = await window.rockStudio.listTextureSets({ collectionDir, assetName });
      setBakeSets(list.filter((x) => x.kind === 'bake'));
    } catch {
      setBakeSets([]);
    }
  };

  useEffect(() => {
    if (open) void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, collectionDir, assetName]);

  if (!open) return null;

  const canApply = Boolean(collectionDir && assetName) && !disabled;

  const apply = async (set: TextureSetInfo) => {
    if (!window.rockStudio || !collectionDir || !assetName) {
      onStatus('Select an asset first', 'err');
      return;
    }
    setWorking(true);
    onStatus(`Applying ${set.name}…`, 'busy');
    try {
      const result = await window.rockStudio.applyTextureSet({
        collectionDir,
        assetName,
        setId: set.id,
      });
      if (result.ok) {
        onStatus(`Textures → ${result.setName ?? set.name}`, 'ok');
        onApplied();
      } else {
        onStatus(result.error ?? 'Apply failed', 'err');
      }
    } catch (err) {
      onStatus(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setWorking(false);
    }
  };

  const addBake = async () => {
    if (!window.rockStudio || !collectionDir || !assetName) {
      onStatus('Need an exported asset to copy bake maps', 'err');
      return;
    }
    setWorking(true);
    try {
      const set = await window.rockStudio.addBakeToTextureLibrary({
        collectionDir,
        assetName,
        name: `${assetName}_bake`,
      });
      onStatus(`Added bake to library as ${set.name}`, 'ok');
      await refresh();
    } catch (err) {
      onStatus(err instanceof Error ? err.message : String(err), 'err');
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal tex-library-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <header>
          <span>Manage texture library</span>
          <span className="tex-library-sub">Import, rename, move, regenerate or delete sets. Pick a rock's texture from the Texture swatch.</span>
        </header>
        <div className="body tex-library-body">
          <div className="btn-row tight" style={{ marginBottom: 8 }}>
            <button
              type="button"
              disabled={working || busy || !collectionDir || !assetName || disabled}
              onClick={() => void addBake()}
              title="Copy this asset’s bake TGAs into the shared Textures library"
            >
              Add bake to library
            </button>
          </div>
          <TextureBrowser
            mode="page"
            onStatus={onStatus}
            extraSets={bakeSets}
            busy={busy || working}
            refreshKey={rev}
          />
        </div>
        <footer>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </footer>
      </div>
    </div>
  );
}
