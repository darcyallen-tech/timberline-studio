/** Mode-specific MOSS Standard negatives. Ground must not fight grass, soil, or forest-floor prompts. */

export const MOSS_NEG_GROUND = 'worst quality, lowres, jpeg artifact, watermark, text, perspective, sky, horizon, depth of field, blurry, harsh light, cast shadow, specular highlight, glare, vignette, border, visible seam, illustration, painting, people, objects';

export const MOSS_NEG_BARK = 'worst quality, lowres, jpeg artifact, watermark, text, perspective, curved trunk, cylinder, tree silhouette, sky, leaves, branches, ground, depth of field, blurry, harsh light, cast shadow, specular highlight, glare, vignette, border, visible seam, illustration, painting';

export const MOSS_NEG_FOLIAGE = 'worst quality, lowres, jpeg artifact, watermark, text, illustration, watercolor, painting, botanical drawing, pressed plant, dried leaves, cast shadow, glare, vignette, grey background, light background, gradient background, soil, ground, cropped, cut off, blurry edges, depth of field, multiple twigs, overlapping branches, grid, collage';

/** SD 1.5 ground base: NEG-T without bark-only trunk terms. */
export const NEG_GROUND = 'perspective, horizon, sky, vanishing point, depth of field, blur, shadows, harsh light, specular highlights, vignette, border, frame, text, watermark, logo, signature, people, objects, centered composition, seam, lowres, jpeg artifacts, illustration, painting';

const BARK_PRESETS = new Set(['bark', 'barkmoss']);

export type MossNegativeKind = 'ground' | 'bark' | 'foliage';

export function mossNegativeKind(presetKey: string, foliage: boolean): MossNegativeKind {
  if (foliage) return 'foliage';
  if (BARK_PRESETS.has(presetKey)) return 'bark';
  return 'ground';
}

export function mossNegativeBase(kind: MossNegativeKind): string {
  if (kind === 'foliage') return MOSS_NEG_FOLIAGE;
  if (kind === 'bark') return MOSS_NEG_BARK;
  return MOSS_NEG_GROUND;
}

function joinNeg(...parts: string[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    for (const raw of part.split(',')) {
      const item = raw.trim();
      if (!item) continue;
      const key = item.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
  }
  return out.join(', ');
}

/** Default negative for the mode, with optional assistant extras after the base. */
export function defaultMossNegative(kind: MossNegativeKind, extra = ''): string {
  return joinNeg(mossNegativeBase(kind), extra);
}

/** Terms that fight Ground Surface textures and belong on bark or foliage only. */
export const GROUND_NEGATIVE_FORBIDDEN = ['ground', 'curved trunk', 'cylinder', 'tree silhouette', 'leaves', 'branches'] as const;

export function negativeHasForbiddenGroundTerm(text: string): string | null {
  const items = text.split(',').map((part) => part.trim().toLowerCase()).filter(Boolean);
  for (const term of GROUND_NEGATIVE_FORBIDDEN) {
    if (items.includes(term)) return term;
  }
  return null;
}
