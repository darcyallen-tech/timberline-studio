import { useEffect, useRef, useState, type CSSProperties } from 'react';

/**
 * Shared low-sensitivity slider (drop-in for <input type="range">).
 * - finer steps (0–1 params: 0.005, metre params: 0.01; integer steps unchanged)
 * - Shift while dragging = 0.1× speed; arrow keys nudge one step (Shift: 0.1 step)
 * - value shown beside the track, click to type an exact number
 * - double-click resets to `defaultValue` (or the value when first shown)
 * - wide positive ranges (e.g. size 0.05–50 m) use a power curve for fine small values
 */
type Props = {
  min: number;
  max: number;
  step?: number;
  value: number;
  disabled?: boolean;
  defaultValue?: number;
  curve?: number; // exponent; auto when omitted
  /** Use `step` as given (no automatic finer step). */
  fixedStep?: boolean;
  style?: CSSProperties;
  /** Accessible name (Field/Slider pass their label). */
  ariaLabel?: string;
  onChange: (e: { target: { value: string } }) => void;
};

function fineStep(step: number, min: number, max: number) {
  if (step >= 1) return step;
  return Math.min(step, max - min <= 1 ? 0.005 : 0.01);
}

export default function FineSlider({ min, max, step = 0.01, value, disabled, defaultValue, curve, fixedStep, style, ariaLabel, onChange }: Props) {
  const s = fixedStep ? step : fineStep(step, min, max);
  const g = curve ?? (min >= 0 && max - min > 5 && step < 1 ? 2.5 : 1);
  const initial = useRef(value);
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; t: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const decimals = s >= 1 ? 0 : s >= 0.01 ? 2 : 3;

  const toT = (v: number) => Math.pow(Math.min(1, Math.max(0, (v - min) / (max - min || 1))), 1 / g);
  const fromT = (t: number) => min + (max - min) * Math.pow(Math.min(1, Math.max(0, t)), g);
  const snap = (v: number) => {
    const c = Math.min(max, Math.max(min, v));
    return Number((Math.round((c - min) / s) * s + min).toFixed(6));
  };
  const emit = (v: number) => {
    const n = snap(v);
    if (n !== value) onChange({ target: { value: String(n) } });
  };

  const onDown = (e: React.PointerEvent) => {
    if (disabled || !track.current) return;
    const r = track.current.getBoundingClientRect();
    (e.target as Element).setPointerCapture(e.pointerId);
    const onThumb = (e.target as HTMLElement).dataset.thumb === '1';
    const t = onThumb ? toT(value) : (e.clientX - r.left) / r.width;
    drag.current = { x: e.clientX, t };
    if (!onThumb) emit(fromT(t));
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current || !track.current) return;
    const w = track.current.getBoundingClientRect().width || 1;
    const dt = ((e.clientX - drag.current.x) / w) * (e.shiftKey ? 0.1 : 1);
    drag.current = { x: e.clientX, t: Math.min(1, Math.max(0, drag.current.t + dt)) };
    emit(fromT(drag.current.t));
  };
  const onUp = () => (drag.current = null);
  const onKey = (e: React.KeyboardEvent) => {
    if (disabled) return;
    const k = e.shiftKey ? 0.1 : 1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); emit(value + s * k); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); emit(value - s * k); }
    else if (e.key === 'Home') emit(min);
    else if (e.key === 'End') emit(max);
  };
  const reset = () => !disabled && emit(defaultValue ?? initial.current);
  useEffect(() => { if (disabled) drag.current = null; }, [disabled]);

  const pct = toT(value) * 100;
  return (
    <div className="fine-slider" style={{ display: 'flex', alignItems: 'center', gap: 6, opacity: disabled ? 0.5 : 1, ...style }}>
      <div
        ref={track}
        role="slider"
        className="fine-slider-track"
        aria-label={ariaLabel}
        aria-valuetext={value.toFixed(decimals)}
        aria-disabled={disabled || undefined}
        tabIndex={disabled ? -1 : 0}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        title="Drag (Shift = fine) · arrows nudge · double-click resets"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        onKeyDown={onKey}
        onDoubleClick={reset}
        style={{ position: 'relative', flex: 1, height: 18, cursor: disabled ? 'default' : 'ew-resize', touchAction: 'none' }}
      >
        <div style={{ position: 'absolute', left: 0, right: 0, top: 7, height: 4, borderRadius: 2, background: 'var(--border-strong)' }} />
        <div style={{ position: 'absolute', left: 0, width: `${pct}%`, top: 7, height: 4, borderRadius: 2, background: 'var(--accent)' }} />
        <div data-thumb="1" style={{ position: 'absolute', left: `calc(${pct}% - 6px)`, top: 3, width: 12, height: 12, borderRadius: 6, background: 'var(--accent)', boxShadow: '0 0 0 2px rgba(0,0,0,.35)' }} />
      </div>
      {editing !== null ? (
        <input
          type="number"
          autoFocus
          value={editing}
          step={s}
          style={{ width: 64 }}
          onChange={(e) => setEditing(e.target.value)}
          onBlur={() => { const n = Number(editing); if (editing.trim() !== '' && Number.isFinite(n)) emit(n); setEditing(null); }}
          onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(null); }}
        />
      ) : (
        <span
          className="fine-slider-value"
          title="Click to type a value"
          style={{ width: 64, textAlign: 'right', fontVariantNumeric: 'tabular-nums', cursor: disabled ? 'default' : 'text', fontSize: 12, color: 'var(--text)' }}
          onClick={() => !disabled && setEditing(value.toFixed(decimals))}
        >
          {value.toFixed(decimals)}
        </span>
      )}
    </div>
  );
}
