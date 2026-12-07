/** Pan offset for a zoomed preview. Zoom at or below 1 stays centered. */

export type PanOffset = { x: number; y: number };

/**
 * Keep some of the scaled image inside the view. The image cannot be dragged
 * completely off-screen: at least `margin` pixels stay visible on each axis.
 */
export function clampPreviewPan(
  pan: PanOffset,
  zoom: number,
  viewW: number,
  viewH: number,
  contentW = 0,
  contentH = 0,
): PanOffset {
  if (!(zoom > 1) || !(viewW > 0) || !(viewH > 0)) return { x: 0, y: 0 };
  const cw = contentW > 0 ? contentW : viewW;
  const ch = contentH > 0 ? contentH : viewH;
  const scaledW = cw * zoom;
  const scaledH = ch * zoom;
  const margin = Math.min(64, Math.min(viewW, viewH) * 0.2);
  const maxX = Math.max(0, (scaledW + viewW) / 2 - margin);
  const maxY = Math.max(0, (scaledH + viewH) / 2 - margin);
  return {
    x: Math.min(maxX, Math.max(-maxX, pan.x)),
    y: Math.min(maxY, Math.max(-maxY, pan.y)),
  };
}
