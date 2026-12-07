// Biome tile sizes and the agent-facing manifest. Writes nothing by itself.
// Tile defaults stay in sync with src/lib/biomeTiles.ts (scripts/test-biome-manifest.cjs checks both).
// Integer metres 2..64. TF3 detailSize = 1/n. The repo does not list a shorter legal set.
const TILE_MIN = 2, TILE_MAX = 64;
const TILE_24 = new Set(['rock', 'cliff', 'bedrock', 'weathered', 'granite', 'basalt', 'stone']);
const TILE_12 = new Set(['scree', 'sand', 'shore', 'beach', 'dune', 'dunes', 'cobble', 'gravel', 'talus', 'pebble', 'pebbles']);
function roleTokens(role) { return String(role || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean); }
function defaultTileSizeMeters(role) {
  const tokens = roleTokens(role);
  if (tokens.some((token) => TILE_24.has(token))) return 24;
  if (tokens.some((token) => TILE_12.has(token))) return 12;
  return 16;
}
function clampTileSizeMeters(value, role = '') {
  const n = Number(value);
  if (!Number.isFinite(n)) return defaultTileSizeMeters(role);
  return Math.min(TILE_MAX, Math.max(TILE_MIN, Math.round(n)));
}
function slotTileSizeMeters(slot) {
  if (slot && typeof slot.tileSizeMeters === 'number' && Number.isFinite(slot.tileSizeMeters)) return clampTileSizeMeters(slot.tileSizeMeters, slot.role || '');
  return defaultTileSizeMeters(slot && slot.role || '');
}
function detailSizeForMeters(meters) {
  const m = clampTileSizeMeters(meters);
  return { value: Number((1 / m).toFixed(6)), formula: `1 / ${m}` };
}
function mapPaths(set) {
  const files = set && set.files && typeof set.files === 'object' ? set.files : {};
  const pick = (...vals) => vals.find((v) => typeof v === 'string' && v) || null;
  return {
    albedo: pick(files.albedo, set && set.albPath),
    normal: pick(files.normal, set && set.nrmPath),
    roughness: pick(files.roughness),
    ao: pick(files.ao),
    height: pick(files.height),
    mga_h: pick(files.mga_h, files.mga, set && set.mgaPath),
  };
}
function generationMeta(set) {
  const g = set && set.generator;
  if (!g || typeof g !== 'object') return undefined;
  const out = {};
  if (typeof g.model === 'string' && g.model) out.model = g.model;
  if (Number.isInteger(g.seed)) out.seed = g.seed;
  if (typeof g.prompt === 'string' && g.prompt) out.prompt = g.prompt;
  const seam = typeof g.seamScore === 'number' ? g.seamScore : (g.seam && typeof g.seam.ratio === 'number' ? g.seam.ratio : undefined);
  if (typeof seam === 'number' && Number.isFinite(seam)) out.seamScore = seam;
  return Object.keys(out).length ? out : undefined;
}
function buildBiomeManifest({ collection, slots, sets, appVersion, exportedAt }) {
  const byId = new Map((sets || []).map((set) => [set.id, set]));
  return {
    id: collection.id,
    name: collection.name,
    exportedAt,
    appVersion,
    slots: (slots || []).map((slot) => {
      const meters = slotTileSizeMeters(slot);
      const detail = detailSizeForMeters(meters);
      const set = slot.candidateSetId ? byId.get(slot.candidateSetId) : undefined;
      const generation = generationMeta(set);
      return {
        slotId: slot.id,
        slotLabel: slot.label,
        slotRole: slot.role,
        materialTarget: slot.target ?? null,
        tileSizeMeters: meters,
        detailSize: detail.value,
        detailSizeFormula: detail.formula,
        textureSetId: set?.id || slot.candidateSetId || null,
        textureSetLabel: set?.name || null,
        maps: set ? mapPaths(set) : { albedo: null, normal: null, roughness: null, ao: null, height: null, mga_h: null },
        ...(generation ? { generation } : {}),
      };
    }),
  };
}
function renderBiomeManifestMd(manifest) {
  const lines = [
    `# ${manifest.name}`,
    '',
    `Biome manifest for agent handoff. Exported ${manifest.exportedAt} by Timberline Studio ${manifest.appVersion}.`,
    '',
    'This file describes the collection plan only. Export does not modify live game or mod files.',
    '',
    `Collection id: \`${manifest.id}\`.`,
    '',
  ];
  for (const slot of manifest.slots) {
    lines.push(`## ${slot.slotLabel}`, '');
    lines.push(`- Slot id: \`${slot.slotId}\``);
    lines.push(`- Role: \`${slot.slotRole}\``);
    lines.push(`- Material target: ${slot.materialTarget ? `\`${slot.materialTarget}\`` : 'none'}`);
    lines.push(`- Tile size: ${slot.tileSizeMeters} m`);
    lines.push(`- Transport Fever 3 detailSize: ${slot.detailSize} (\`${slot.detailSizeFormula}\`)`);
    lines.push(`- Texture set: ${slot.textureSetLabel ? `${slot.textureSetLabel} (\`${slot.textureSetId}\`)` : (slot.textureSetId ? `\`${slot.textureSetId}\` (missing from the library)` : 'none')}`);
    const maps = Object.entries(slot.maps || {}).filter(([, p]) => p);
    if (maps.length) {
      lines.push('- Maps:');
      for (const [key, file] of maps) lines.push(`  - ${key}: \`${file}\``);
    } else lines.push('- Maps: none');
    if (slot.generation) {
      const g = slot.generation;
      const bits = [];
      if (g.model) bits.push(`model \`${g.model}\``);
      if (g.seed != null) bits.push(`seed \`${g.seed}\``);
      if (g.seamScore != null) bits.push(`seam \`${g.seamScore}\``);
      if (bits.length) lines.push(`- Generation: ${bits.join(', ')}`);
      if (g.prompt) lines.push(`- Prompt: ${g.prompt}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
module.exports = {
  TILE_MIN, TILE_MAX, defaultTileSizeMeters, clampTileSizeMeters, slotTileSizeMeters, detailSizeForMeters,
  buildBiomeManifest, renderBiomeManifestMd,
};
