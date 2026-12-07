/** Material-only surface swatches for the separate tree moss/lichen layer. No baked-in bark. */
export const TREE_LAYER_SURFACES = {
  tree_moss: {
    label: 'Tree moss',
    subject: 'moss surface, continuous full coverage',
    negExtra: 'soil, bark, twigs, flowers',
    scale: 1, tint: '#4a6a30', tintAmount: 0, roughness: 0.9, variation: 0.45, chips: [], aoStrength: 1,
    klein: { full: true, subject: 'Seamless tileable moss surface, viewed straight on. Continuous full-frame moss coverage. Uniform evenly lit surface in flat diffuse light, shadowless, without perspective. Albedo texture for a 3D game.' },
  },
  tree_lichen: {
    label: 'Tree lichen',
    subject: 'lichen surface, continuous full coverage',
    negExtra: 'soil, bark, twigs, flowers',
    scale: 1, tint: '#a4ad82', tintAmount: 0, roughness: 0.85, variation: 0.5, chips: [], aoStrength: 1,
    klein: { full: true, subject: 'Seamless tileable lichen surface, viewed straight on. Continuous full-frame lichen coverage. Uniform evenly lit surface in flat diffuse light, shadowless, without perspective. Albedo texture for a 3D game.' },
  },
};
