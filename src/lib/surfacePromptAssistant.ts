/**
 * Generic surface-texture prompt compiler. Dropdown ids only; optional details stay out until selected.
 * SD 1.5 returns a tag subject. The panel appends its top-down camera. Klein and MOSS return full albedo prose.
 */
import { treeFamily, type TreeFamily } from './treePromptAssistant';

export type SurfaceFamily = TreeFamily;
export type SurfaceOption = { id: string; label: string; phrase: string };
export type SurfaceAssistState = { environment: string; material: string; tone: string; form: string; details: string[] };
export type SurfaceCompileResult = {
  text: string;
  family: SurfaceFamily;
  dropped: string[];
  details: string[];
  environment: string;
  material: string;
  tone: string;
  form: string;
  state: SurfaceAssistState;
  badge: string;
  status: string;
};

/** Same top-down camera the texture panel appends for ground and rock on SD 1.5. */
export const SURFACE_SD_CAMERA = 'seamless tileable texture, top-down orthographic view, flat even lighting, no shadows, high detail, sharp focus, photographic texture';
const PROSE_LIMIT = 512;

export const SURFACE_ENVIRONMENTS: SurfaceOption[] = [
  { id: 'wetland', label: 'Wetland', phrase: 'wetland' },
  { id: 'alpine', label: 'Alpine', phrase: 'alpine' },
  { id: 'coastal', label: 'Coastal', phrase: 'coastal' },
  { id: 'temperate-forest', label: 'Temperate Forest', phrase: 'temperate forest' },
  { id: 'meadow', label: 'Meadow', phrase: 'meadow' },
  { id: 'boreal', label: 'Boreal / Taiga', phrase: 'boreal taiga' },
  { id: 'arid', label: 'Arid / Desert', phrase: 'arid desert' },
  { id: 'riverbank', label: 'Riverbank / Shore', phrase: 'riverbank shore' },
  { id: 'volcanic', label: 'Volcanic', phrase: 'volcanic' },
  { id: 'subarctic', label: 'Subarctic / Tundra', phrase: 'subarctic tundra' },
];
export const SURFACE_MATERIALS: SurfaceOption[] = [
  { id: 'dirt', label: 'Dirt / Soil', phrase: 'dirt soil' },
  { id: 'grass', label: 'Grass / Turf', phrase: 'grass turf' },
  { id: 'forest-floor', label: 'Forest Floor', phrase: 'forest floor' },
  { id: 'rock', label: 'Rock / Bedrock', phrase: 'rock bedrock' },
  { id: 'gravel', label: 'Gravel / Scree', phrase: 'gravel scree' },
  { id: 'sand', label: 'Sand / Shore', phrase: 'sand shore' },
  { id: 'mud', label: 'Mud / Peat', phrase: 'mud peat' },
  { id: 'snow', label: 'Snow / Ice', phrase: 'snow ice' },
  { id: 'moss', label: 'Moss / Lichen', phrase: 'moss lichen' },
];
export const SURFACE_TONES: SurfaceOption[] = [
  { id: 'neutral', label: 'Neutral / Natural', phrase: 'natural neutral tones' },
  { id: 'warm-brown', label: 'Warm Brown', phrase: 'warm brown' },
  { id: 'cool-slate', label: 'Cool Slate', phrase: 'cool slate' },
  { id: 'deep-green', label: 'Deep Green', phrase: 'deep green' },
  { id: 'olive', label: 'Olive / Dry', phrase: 'olive' },
  { id: 'ochre', label: 'Ochre / Tan', phrase: 'ochre tan' },
  { id: 'charcoal', label: 'Dark Charcoal', phrase: 'dark charcoal' },
  { id: 'ash', label: 'Pale Ash / Limestone', phrase: 'pale ash limestone' },
  { id: 'iron', label: 'Reddish Iron', phrase: 'reddish iron' },
];
export const SURFACE_FORMS: SurfaceOption[] = [
  { id: 'flat', label: 'Flat / Even', phrase: 'flat even surface' },
  { id: 'rolling', label: 'Rolling / Clumped', phrase: 'rolling clumped surface' },
  { id: 'cracked', label: 'Cracked / Layered', phrase: 'cracked layered surface' },
  { id: 'talus', label: 'Talus / Scree', phrase: 'talus scree' },
  { id: 'pebble', label: 'Pebble / Gravel', phrase: 'pebble gravel' },
  { id: 'cliff', label: 'Fractured Cliff', phrase: 'fractured cliff' },
];
export const SURFACE_DETAILS: SurfaceOption[] = [
  { id: 'mossy', label: 'mossy', phrase: 'mossy' },
  { id: 'wet', label: 'wet', phrase: 'wet' },
  { id: 'old', label: 'old', phrase: 'old' },
  { id: 'young', label: 'young', phrase: 'young' },
  { id: 'weathered', label: 'weathered', phrase: 'weathered' },
  { id: 'dry', label: 'dry', phrase: 'dry' },
  { id: 'fossils', label: 'fossils', phrase: 'fossils' },
  { id: 'pitting', label: 'pitting', phrase: 'pitting' },
];

export const SURFACE_ASSIST_DEFAULT: SurfaceAssistState = { environment: '', material: 'dirt', tone: 'neutral', form: 'flat', details: [] };

const pick = (id: string, options: SurfaceOption[]) => options.find((option) => option.id === id) ?? null;

export function normalizeSurfaceAssist(input: unknown): SurfaceAssistState {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<SurfaceAssistState>;
  const environment = pick(typeof raw.environment === 'string' ? raw.environment : '', SURFACE_ENVIRONMENTS)?.id ?? '';
  const material = pick(typeof raw.material === 'string' ? raw.material : '', SURFACE_MATERIALS)?.id ?? SURFACE_ASSIST_DEFAULT.material;
  const tone = pick(typeof raw.tone === 'string' ? raw.tone : '', SURFACE_TONES)?.id ?? SURFACE_ASSIST_DEFAULT.tone;
  const form = pick(typeof raw.form === 'string' ? raw.form : '', SURFACE_FORMS)?.id ?? SURFACE_ASSIST_DEFAULT.form;
  const allowed = new Set(SURFACE_DETAILS.map((detail) => detail.id));
  const details = Array.isArray(raw.details) ? SURFACE_DETAILS.map((detail) => detail.id).filter((id) => raw.details!.includes(id) && allowed.has(id)) : [];
  return { environment, material, tone, form, details };
}

/** Same rough CLIP count the texture panel uses. */
export const surfaceClipTokens = (text: string) => (text.toLowerCase().match(/[a-z0-9]+|[^\sa-z0-9]/g) ?? []).reduce((n, word) => n + (/^[a-z0-9]+$/.test(word) ? Math.max(1, Math.ceil(word.length / 7)) : 1), 0);

type Part = { id: string; text: string; priority: number };

function prose(parts: string[]): string {
  return `Seamless tileable texture, macro shot of ${parts.join(', ')} viewed straight down. Uniform evenly lit surface in soft diffuse natural daylight, shadowless, consistent brightness and colour from edge to edge, repeating pattern with no focal point. Albedo map for a 3D game.`;
}

function fitParts(parts: Part[], limit: number, wrap: (text: string) => string): { kept: Part[]; dropped: string[] } {
  const kept = new Set<Part>();
  for (const part of [...parts].sort((a, b) => a.priority - b.priority)) {
    const trial = parts.filter((item) => kept.has(item) || item === part).map((item) => item.text).join(', ');
    if (surfaceClipTokens(wrap(trial)) <= limit) kept.add(part);
  }
  const material = parts.find((part) => part.priority === 0);
  if (material && !kept.has(material)) kept.add(material);
  return { kept: parts.filter((part) => kept.has(part)), dropped: parts.filter((part) => !kept.has(part)).map((part) => part.id) };
}

export function compileSurfacePrompt(input: unknown, model: string = 'sd15'): SurfaceCompileResult {
  const state = normalizeSurfaceAssist(input);
  const family = treeFamily(model);
  const material = pick(state.material, SURFACE_MATERIALS)!;
  const tone = pick(state.tone, SURFACE_TONES)!;
  const form = pick(state.form, SURFACE_FORMS)!;
  const environment = pick(state.environment, SURFACE_ENVIRONMENTS);
  const details = state.details.map((id) => pick(id, SURFACE_DETAILS)).filter((detail): detail is SurfaceOption => !!detail);
  const parts: Part[] = [
    { id: material.id, text: material.phrase, priority: 0 },
    { id: form.id, text: form.phrase, priority: 1 },
    { id: tone.id, text: tone.phrase, priority: 2 },
  ];
  if (environment) parts.push({ id: environment.id, text: environment.phrase, priority: 3 });
  details.forEach((detail, index) => parts.push({ id: detail.id, text: detail.phrase, priority: 4 + index }));
  const fitted = family === 'sd15'
    ? fitParts(parts, 75, (text) => `${text}, ${SURFACE_SD_CAMERA}`)
    : fitParts(parts, PROSE_LIMIT, (text) => prose(text.split(', ').filter(Boolean)));
  const text = family === 'sd15' ? fitted.kept.map((part) => part.text).join(', ') : prose(fitted.kept.map((part) => part.text));
  const keptDetails = details.filter((detail) => !fitted.dropped.includes(detail.id)).map((detail) => detail.id);
  const place = environment && !fitted.dropped.includes(environment.id) ? environment.label : '';
  const badge = `${family === 'sd15' ? 'SD 1.5' : family === 'moss' ? 'MOSS' : 'Klein'} · ${material.label}`;
  const status = fitted.dropped.length
    ? `Compiled ${material.label}${place ? ` in ${place}` : ''}. Left out to fit the token limit: ${fitted.dropped.join(', ')}.`
    : `Compiled ${material.label}${place ? ` in ${place}` : ''}. Optional details: ${keptDetails.length ? keptDetails.join(', ') : 'none'}.`;
  return { text, family, dropped: fitted.dropped, details: keptDetails, environment: place ? environment!.id : '', material: material.id, tone: tone.id, form: form.id, state: { ...state, details: keptDetails, environment: place ? environment!.id : '' }, badge, status };
}
