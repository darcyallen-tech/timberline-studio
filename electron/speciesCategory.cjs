'use strict';
/**
 * Built-in species -> Fix-pack class. Used when the public tables are empty
 * or the folder is not in those tables. Palm is a tree (palmate cards), not ground.
 */
const CONIFER = new Set([
  'douglasfir', 'westernredcedar', 'westernhemlock', 'mountainhemlock', 'sitkaspruce', 'engelmannspruce',
  'whitespruce', 'blackspruce', 'lodgepolepine', 'ponderosapine', 'shorepine', 'westernwhitepine', 'whitebarkpine',
  'grandfir', 'subalpinefir', 'pacificsilverfir', 'noblefir', 'westernlarch', 'alpinelarch', 'yellowcedar',
  'pacificyew', 'rockymountainjuniper', 'westernjuniper',
]);

const BROADLEAF = new Set([
  'bigleafmaple', 'vinemaple', 'garryoak', 'pacificmadrone', 'redalder', 'tremblingaspen', 'paperbirch',
  'pacificdogwood', 'blackcottonwood', 'weepingwillow',
]);

const PALM = new Set(['fanpalm']);

const SHRUB = new Set([
  'antelopebrush', 'arcticlupine', 'arrowleafbalsamroot', 'bigsagebrush', 'blackhuckleberry', 'bluebunchwheatgrass',
  'browneyedsusan', 'cattail', 'commonjuniper', 'dwarfwillow', 'fireweed', 'foxglove', 'genericberrybush',
  'genericdeciduousshrub', 'genericevergreenshrub', 'genericfern', 'genericfloweringbush', 'genericforbspike',
  'genericgroundcovermat', 'genericsedgetussock', 'grassclump', 'hairymanzanita', 'heathermat', 'himalayanblackberry',
  'horsetail', 'indianpaintbrush', 'kinggentian', 'kinnikinnick', 'labradortea', 'leafybractaster', 'meadowarnica',
  'oregongrape', 'pinegrass', 'pricklypear', 'pricklyrose', 'rabbitbrush', 'redhuckleberry', 'redosierdogwood',
  'salal', 'salmonberry', 'saskatoon', 'scoulershawkweed', 'sedgetussock', 'shootingstar', 'showymilkweed',
  'sitkavalerian', 'skunkcabbage', 'snowberry', 'snowbrush', 'sulphurbuckwheat', 'swordfern', 'thimbleberry',
  'tigerlily', 'vinemapleshrub', 'westernpasqueflower', 'willowclump', 'yarrow',
]);

function compact(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function categoryForKey(key) {
  const k = compact(key);
  if (!k) return null;
  if (k.includes('snag')) return 'conifer';
  if (PALM.has(k)) return 'palm';
  if (CONIFER.has(k)) return 'conifer';
  if (BROADLEAF.has(k)) return 'broadleaf_tree';
  if (SHRUB.has(k)) return 'shrub';
  return null;
}

/** Species token from a model folder, with an export prefix removed when the remainder is known. */
function speciesKey(folderLower) {
  const f = String(folderLower || '').toLowerCase();
  const numbered = /^(.*?)_(\d+)$/.exec(f);
  const stem = numbered ? numbered[1] : f;
  const aged = /^(.*)_(young|mature|oldgrowth)$/.exec(stem);
  const species = aged ? aged[1] : stem;
  if (categoryForKey(species)) return compact(species);
  const stripped = species.replace(/^(?:tl_|pnw_)/, '');
  if (stripped !== species && categoryForKey(stripped)) return compact(stripped);
  const cut = species.replace(/^[a-z0-9]+_/, '');
  if (cut !== species && categoryForKey(cut)) return compact(cut);
  return compact(species);
}

function categoryForSpecies(folderLower) {
  return categoryForKey(speciesKey(folderLower));
}

module.exports = {
  CONIFER, BROADLEAF, PALM, SHRUB, speciesKey, categoryForSpecies, categoryForKey,
};
