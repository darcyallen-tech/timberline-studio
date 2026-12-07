import { DOWNSCALE_SIZES, suggestedDownscaleSize, type DownscaleSize, type TexDownscale } from '../lib/texDownscale';

/** "Downscale textures" checkbox + size dropdown (export only; source files are never modified). */
export default function DownscaleControl({
  value,
  onChange,
  category,
  disabled,
}: {
  value: TexDownscale;
  onChange: (next: TexDownscale) => void;
  category?: string | null;
  disabled?: boolean;
}) {
  const suggested = suggestedDownscaleSize(category);
  return (
    <div className="downscale-row" title="Resizes only the exported copies of the maps. Off = original resolution (unchanged output).">
      <label className="downscale-check">
        <input
          type="checkbox"
          checked={value.enabled}
          disabled={disabled}
          onChange={(e) => onChange({ ...value, enabled: e.target.checked })}
        />
        Downscale textures
      </label>
      <select
        value={value.size}
        disabled={disabled || !value.enabled}
        aria-label="Downscale size"
        onChange={(e) => onChange({ ...value, size: Number(e.target.value) as DownscaleSize })}
      >
        {DOWNSCALE_SIZES.map((s) => (
          <option key={s} value={s}>
            {s}
            {s === suggested ? ' (suggested)' : ''}
          </option>
        ))}
      </select>
    </div>
  );
}