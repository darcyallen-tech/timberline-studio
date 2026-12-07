import { useSyncExternalStore } from 'react';
import * as THREE from 'three';

/** Viewport lighting presets (preview only). "Game daylight" is an eyeballed approximation, NOT measured from Transport Fever 3. */
export type LightPreset = 'game' | 'studio';
export type BgMode = 'dark' | 'sky' | 'gradient';
export type ViewLook = { light: LightPreset; bg: BgMode };

export const LIGHT_PRESETS: Record<LightPreset, { label: string; title: string; sunDeg: number; sun: number; sunColor: number; sky: number; ground: number; hemi: number; exposure: number }> = {
  // Sun ~45 deg high, bright sky fill, neutral exposure.
  game: { label: 'Game daylight (approx.)', title: 'Approximate outdoor daylight: sun ~45 deg high, bright sky fill, neutral exposure. Not measured from TF3.', sunDeg: 45, sun: 2.6, sunColor: 0xfff4e5, sky: 0xcfe2ff, ground: 0x6b6250, hemi: 1.9, exposure: 1 },
  studio: { label: 'Studio (previous)', title: 'The original viewer lighting', sunDeg: 62, sun: 2.2, sunColor: 0xffffff, sky: 0xdfe8ff, ground: 0x3a3326, hemi: 1.4, exposure: 1 },
};
export const BG_LABEL: Record<BgMode, string> = { dark: 'Dark', sky: 'Light sky', gradient: 'Sky gradient' };
export const SKY_LIGHT = 0xbcd4ea;
/** Horizon colour of a background (gradient = its bottom stop); `dark` is the viewport's own dark background. */
export function horizonColor(bg: BgMode, dark: number): number {
  return bg === 'sky' ? SKY_LIGHT : bg === 'gradient' ? 0xe6eef2 : dark;
}

export function skyGradient(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 4;
  c.height = 256;
  const g = c.getContext('2d')!;
  const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, '#4f86c6');
  gr.addColorStop(0.55, '#a9c9ea');
  gr.addColorStop(1, '#e6eef2');
  g.fillStyle = gr;
  g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * One sky/lighting setting for the Rocks and Trees viewports, persisted. null = never changed:
 * each viewport keeps its own original look (Rocks: its studio lights on near-black; Trees: its old saved prefs).
 */
const KEY = 'rs.view.look';
const listeners = new Set<() => void>();
let current: ViewLook | null = read();
function read(): ViewLook | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<ViewLook> | null;
    if (v && (v.light === 'game' || v.light === 'studio') && (v.bg === 'dark' || v.bg === 'sky' || v.bg === 'gradient')) return { light: v.light, bg: v.bg };
  } catch {
    /* ignore */
  }
  return null;
}
export function setViewLook(next: ViewLook) {
  current = { ...next };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}
export function useViewLook(): ViewLook | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}
