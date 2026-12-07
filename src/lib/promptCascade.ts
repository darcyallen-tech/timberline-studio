/**
 * Cascading Prompt Assistant. Each parent choice limits the next, so a biome
 * cannot keep a surface, material, or species that does not belong to it.
 * Optional details stay out of the prompt until their checkbox is on.
 * SD 1.5 returns a subject only. Klein and MOSS return full prose.
 */
import { SURFACE_SD_CAMERA, surfaceClipTokens } from './surfacePromptAssistant';
import { compileTreePrompt, treeFamily, type TreeCompileResult, type TreeFamily } from './treePromptAssistant';

export type Opt = { id: string; label: string; phrase?: string };
export type RegionId = 'north-america' | 'europe' | 'asia' | 'global';
export type GroupId = 'conifer' | 'broadleaf';
export type AgeId = 'young' | 'mature' | 'old-growth';
export type FoliageType = 'tree' | 'shrub' | 'fern' | 'grass' | 'wildflower' | 'moss';
export type SurfaceCategory = 'ground' | 'bark';

export type GroundState = {
  biome: string; surface: string; material: string; primary: string; secondary: string; form: string; details: string[];
};
export type TreeState = {
  region: string; group: GroupId; family: string; species: string; age: AgeId; primary: string; secondary: string; details: string[];
};
export type FoliageState = TreeState & { type: FoliageType; biome: string; variant: string };
export type CascadeState = {
  mode: 'surface' | 'foliage';
  surfaceCategory: SurfaceCategory;
  ground: GroundState;
  bark: TreeState;
  foliage: FoliageState;
};
export type CascadeCompile = {
  text: string;
  family: TreeFamily;
  card: string;
  state: CascadeState;
  dropped: string[];
  details: string[];
  negative: string | null;
  badge: string;
  status: string;
  tree: TreeCompileResult | null;
};

type Part = { id: string; text: string; priority: number };
type SpeciesRow = { id: string; label: string; query: string; regions: RegionId[]; group: GroupId; family: string; generic?: boolean };
type PlantRow = { id: string; label: string; type: Exclude<FoliageType, 'tree'>; phrase: string; biomes: string[]; card: string };

const PROSE_LIMIT = 512;
/** Straight-on bark camera. Must match TextureGenPanel BARK_CAMERA. */
export const BARK_SD_CAMERA = 'straight-on flat orthographic view, diffuse overcast light, matte, sharp photographic detail';
/** Isolated foliage camera. Must match TextureGenPanel cameraFor('black'). */
export const FOLIAGE_SD_CAMERA = 'isolated on solid black background, whole specimen centered with black margin, flat diffuse light, crisp sharp edges';
export const GROUND_SD_CAMERA = SURFACE_SD_CAMERA;

const FRAME = {
  bottom: 'The cut stem enters cleanly from the bottom center edge, rising naturally with every leaf and tip completely inside the frame and clean black margin around the edges.',
  top: 'The cut stem enters cleanly from the top center edge, hanging straight down naturally with every leaf and tip completely inside the frame and clean black margin around the edges.',
  left: 'The cut stem enters cleanly from the left center edge, extending naturally across the frame with every needle and tip completely inside the frame and clean black margin around the edges.',
};

export const BIOMES: Opt[] = [
  { id: 'any', label: 'Any' },
  { id: 'boreal', label: 'Boreal', phrase: 'boreal' },
  { id: 'temperate-forest', label: 'Temperate Forest', phrase: 'temperate forest' },
  { id: 'alpine', label: 'Alpine', phrase: 'alpine' },
  { id: 'coastal', label: 'Coastal', phrase: 'coastal' },
  { id: 'wetland', label: 'Wetland', phrase: 'wetland' },
  { id: 'meadow', label: 'Meadow', phrase: 'meadow' },
  { id: 'arid', label: 'Arid / Desert', phrase: 'arid desert' },
  { id: 'volcanic', label: 'Volcanic', phrase: 'volcanic' },
  { id: 'subarctic', label: 'Subarctic / Tundra', phrase: 'subarctic tundra' },
  { id: 'riverbank', label: 'Riverbank / Shore', phrase: 'riverbank shore' },
];
export const REGIONS: Opt[] = [
  { id: 'north-america', label: 'North American' },
  { id: 'europe', label: 'European' },
  { id: 'asia', label: 'Asian' },
  { id: 'global', label: 'Global / Generic' },
];
export const TREE_GROUPS: Opt[] = [
  { id: 'conifer', label: 'Conifer' },
  { id: 'broadleaf', label: 'Broadleaf' },
];
export const AGES: Opt[] = [
  { id: 'young', label: 'Young' },
  { id: 'mature', label: 'Mature' },
  { id: 'old-growth', label: 'Old growth' },
];
export const FOLIAGE_TYPES: Opt[] = [
  { id: 'tree', label: 'Tree Leaf / Needles' },
  { id: 'shrub', label: 'Shrub' },
  { id: 'fern', label: 'Fern' },
  { id: 'grass', label: 'Grass' },
  { id: 'wildflower', label: 'Wildflower' },
  { id: 'moss', label: 'Moss / Lichen' },
];
export const SURFACES: Opt[] = [
  { id: 'bedrock', label: 'Bedrock / Rock' },
  { id: 'soil', label: 'Soil / Dirt' },
  { id: 'grass', label: 'Grass / Turf' },
  { id: 'forest-floor', label: 'Forest Floor' },
  { id: 'gravel', label: 'Gravel / Scree' },
  { id: 'sand', label: 'Sand / Shore' },
  { id: 'mud', label: 'Mud / Peat' },
  { id: 'snow', label: 'Snow / Ice' },
  { id: 'moss', label: 'Moss / Lichen' },
];
const SURFACE_BY_BIOME: Record<string, string[]> = {
  any: SURFACES.map((s) => s.id),
  boreal: ['bedrock', 'soil', 'grass', 'forest-floor', 'gravel', 'moss', 'snow', 'mud'],
  'temperate-forest': ['bedrock', 'soil', 'grass', 'forest-floor', 'gravel', 'moss', 'mud'],
  alpine: ['bedrock', 'soil', 'grass', 'gravel', 'snow', 'moss'],
  coastal: ['sand', 'bedrock', 'grass', 'gravel', 'moss', 'soil'],
  wetland: ['mud', 'moss', 'grass', 'soil'],
  meadow: ['grass', 'soil', 'moss'],
  arid: ['bedrock', 'soil', 'grass', 'gravel', 'sand'],
  volcanic: ['bedrock', 'gravel', 'soil', 'sand', 'moss'],
  subarctic: ['snow', 'moss', 'grass', 'gravel', 'bedrock', 'soil'],
  riverbank: ['sand', 'mud', 'gravel', 'soil', 'bedrock', 'grass'],
};

type Mat = Opt & { surfaces: string[]; biomes?: string[] };
const MATERIALS: Mat[] = [
  { id: 'granite', label: 'Granite', phrase: 'granite bedrock', surfaces: ['bedrock'] },
  { id: 'basalt', label: 'Basalt', phrase: 'basalt bedrock', surfaces: ['bedrock'] },
  { id: 'slate', label: 'Slate', phrase: 'slate bedrock', surfaces: ['bedrock'] },
  { id: 'dolomite', label: 'Dolomite', phrase: 'dolomite bedrock', surfaces: ['bedrock'] },
  { id: 'limestone', label: 'Limestone', phrase: 'limestone bedrock', surfaces: ['bedrock'] },
  { id: 'sandstone', label: 'Sandstone', phrase: 'sandstone bedrock', surfaces: ['bedrock'] },
  { id: 'quartzite', label: 'Quartzite', phrase: 'quartzite bedrock', surfaces: ['bedrock'] },
  { id: 'cobble', label: 'Cobble', phrase: 'cobblestone', surfaces: ['bedrock'] },
  { id: 'dark-loam', label: 'Dark Loam', phrase: 'dark loam soil', surfaces: ['soil'], biomes: ['any', 'boreal', 'temperate-forest', 'coastal', 'wetland', 'meadow', 'riverbank', 'subarctic'] },
  { id: 'clay', label: 'Clay', phrase: 'clay soil', surfaces: ['soil'] },
  { id: 'silt', label: 'Silt', phrase: 'silt soil', surfaces: ['soil'] },
  { id: 'podzol', label: 'Podzol', phrase: 'podzol soil', surfaces: ['soil'], biomes: ['any', 'boreal', 'temperate-forest', 'alpine', 'subarctic'] },
  { id: 'forest-soil', label: 'Forest Soil', phrase: 'forest soil', surfaces: ['soil'], biomes: ['any', 'boreal', 'temperate-forest', 'coastal', 'meadow', 'riverbank'] },
  { id: 'dry-earth', label: 'Dry Earth', phrase: 'dry earth', surfaces: ['soil'], biomes: ['any', 'arid', 'alpine', 'volcanic', 'meadow', 'subarctic'] },
  { id: 'alpine-turf', label: 'Alpine Turf', phrase: 'alpine turf', surfaces: ['grass'], biomes: ['any', 'alpine', 'subarctic', 'boreal'] },
  { id: 'meadow-grass', label: 'Meadow Grass', phrase: 'meadow grass', surfaces: ['grass'], biomes: ['any', 'meadow', 'temperate-forest', 'coastal', 'riverbank', 'boreal', 'wetland'] },
  { id: 'bunchgrass', label: 'Bunchgrass', phrase: 'bunchgrass', surfaces: ['grass'], biomes: ['any', 'arid', 'meadow', 'volcanic', 'alpine'] },
  { id: 'turf', label: 'Turf', phrase: 'grass turf', surfaces: ['grass'] },
  { id: 'dry-grass', label: 'Dry Grass', phrase: 'dry grass', surfaces: ['grass'], biomes: ['any', 'arid', 'meadow', 'volcanic'] },
  { id: 'needle-litter', label: 'Needle Litter', phrase: 'needle litter forest floor', surfaces: ['forest-floor'], biomes: ['any', 'boreal', 'temperate-forest', 'subarctic', 'coastal'] },
  { id: 'leaf-litter', label: 'Leaf Litter', phrase: 'leaf litter forest floor', surfaces: ['forest-floor'], biomes: ['any', 'temperate-forest', 'boreal', 'coastal', 'riverbank'] },
  { id: 'duff', label: 'Duff', phrase: 'forest duff', surfaces: ['forest-floor'] },
  { id: 'humus', label: 'Humus', phrase: 'humus', surfaces: ['forest-floor'] },
  { id: 'twig-litter', label: 'Twig Litter', phrase: 'twig litter', surfaces: ['forest-floor'] },
  { id: 'talus', label: 'Talus', phrase: 'talus', surfaces: ['gravel'], biomes: ['any', 'alpine', 'boreal', 'subarctic', 'volcanic', 'temperate-forest'] },
  { id: 'scree', label: 'Scree', phrase: 'scree', surfaces: ['gravel'] },
  { id: 'pebble', label: 'Pebble', phrase: 'pebble gravel', surfaces: ['gravel'] },
  { id: 'cobble-gravel', label: 'Cobble Gravel', phrase: 'cobble gravel', surfaces: ['gravel'], biomes: ['any', 'coastal', 'riverbank', 'arid', 'boreal'] },
  { id: 'volcanic-cinder', label: 'Volcanic Cinder', phrase: 'volcanic cinder', surfaces: ['gravel'], biomes: ['any', 'volcanic'] },
  { id: 'beach-sand', label: 'Beach Sand', phrase: 'beach sand', surfaces: ['sand'], biomes: ['any', 'coastal', 'riverbank'] },
  { id: 'dune-sand', label: 'Dune Sand', phrase: 'dune sand', surfaces: ['sand'], biomes: ['any', 'arid', 'coastal'] },
  { id: 'river-sand', label: 'River Sand', phrase: 'river sand', surfaces: ['sand'], biomes: ['any', 'riverbank', 'boreal', 'temperate-forest'] },
  { id: 'volcanic-sand', label: 'Volcanic Sand', phrase: 'volcanic sand', surfaces: ['sand'], biomes: ['any', 'volcanic', 'coastal'] },
  { id: 'wetland-peat', label: 'Wetland Peat', phrase: 'wetland peat', surfaces: ['mud'], biomes: ['any', 'wetland', 'boreal', 'subarctic'] },
  { id: 'mud', label: 'Mud', phrase: 'mud', surfaces: ['mud'] },
  { id: 'silt-mud', label: 'Silt Mud', phrase: 'silty mud', surfaces: ['mud'], biomes: ['any', 'wetland', 'riverbank', 'coastal'] },
  { id: 'organic-muck', label: 'Organic Muck', phrase: 'organic muck', surfaces: ['mud'], biomes: ['any', 'wetland', 'boreal'] },
  { id: 'fresh-snow', label: 'Fresh Snow', phrase: 'fresh snow', surfaces: ['snow'] },
  { id: 'windpacked', label: 'Windpacked Snow', phrase: 'windpacked snow', surfaces: ['snow'] },
  { id: 'ice', label: 'Ice', phrase: 'ice', surfaces: ['snow'] },
  { id: 'firn', label: 'Firn', phrase: 'firn', surfaces: ['snow'], biomes: ['any', 'alpine', 'subarctic'] },
  { id: 'carpet-moss', label: 'Carpet Moss', phrase: 'carpet moss', surfaces: ['moss'], biomes: ['any', 'boreal', 'temperate-forest', 'coastal', 'wetland'] },
  { id: 'cushion-moss', label: 'Cushion Moss', phrase: 'cushion moss', surfaces: ['moss'], biomes: ['any', 'alpine', 'boreal', 'subarctic', 'coastal'] },
  { id: 'sphagnum', label: 'Sphagnum', phrase: 'sphagnum moss', surfaces: ['moss'], biomes: ['any', 'wetland', 'boreal', 'subarctic'] },
  { id: 'crustose-lichen', label: 'Crustose Lichen', phrase: 'crustose lichen', surfaces: ['moss'] },
  { id: 'foliose-lichen', label: 'Foliose Lichen', phrase: 'foliose lichen', surfaces: ['moss'], biomes: ['any', 'alpine', 'boreal', 'temperate-forest', 'coastal', 'subarctic'] },
];

export const FORMS: Opt[] = [
  { id: 'flat', label: 'Flat / Even', phrase: 'flat even surface' },
  { id: 'rolling', label: 'Rolling / Clumped', phrase: 'rolling clumped surface' },
  { id: 'cracked', label: 'Cracked / Layered', phrase: 'cracked layered surface' },
  { id: 'cliff', label: 'Fractured Cliff', phrase: 'fractured cliff' },
  { id: 'talus', label: 'Talus / Scree', phrase: 'talus scree' },
  { id: 'pebble', label: 'Pebble / Gravel', phrase: 'pebble gravel' },
];
const FORM_BY_SURFACE: Record<string, string[]> = {
  bedrock: ['flat', 'cracked', 'cliff'],
  soil: ['flat', 'rolling', 'cracked'],
  grass: ['flat', 'rolling'],
  'forest-floor': ['flat', 'rolling'],
  gravel: ['talus', 'pebble', 'flat'],
  sand: ['flat', 'rolling'],
  mud: ['flat', 'cracked'],
  snow: ['flat', 'cracked'],
  moss: ['flat', 'rolling'],
};

const NAMED_COLOURS: Opt[] = [
  { id: 'grey', label: 'Grey', phrase: 'grey' },
  { id: 'black', label: 'Black', phrase: 'black' },
  { id: 'warm-brown', label: 'Warm Brown', phrase: 'warm brown' },
  { id: 'reddish-brown', label: 'Reddish Brown', phrase: 'reddish brown' },
  { id: 'dark-brown', label: 'Dark Brown', phrase: 'dark brown' },
  { id: 'tan', label: 'Tan / Ochre', phrase: 'tan ochre' },
  { id: 'olive', label: 'Olive', phrase: 'olive' },
  { id: 'deep-green', label: 'Deep Green', phrase: 'deep green' },
  { id: 'pale', label: 'Pale / Cream', phrase: 'pale cream' },
  { id: 'charcoal', label: 'Charcoal', phrase: 'charcoal' },
  { id: 'slate', label: 'Slate Blue-Grey', phrase: 'slate blue-grey' },
  { id: 'rust', label: 'Rust / Iron', phrase: 'rust iron' },
  { id: 'white', label: 'White / Snow', phrase: 'white snow' },
];
export const CASCADE_DETAILS: Opt[] = [
  { id: 'mossy', label: 'mossy', phrase: 'mossy' },
  { id: 'wet', label: 'wet', phrase: 'wet' },
  { id: 'weathered', label: 'weathered', phrase: 'weathered' },
  { id: 'dry', label: 'dry', phrase: 'dry' },
  { id: 'cracked', label: 'cracked', phrase: 'cracked' },
  { id: 'lichen', label: 'lichen', phrase: 'lichen' },
  { id: 'fossils', label: 'fossils', phrase: 'fossils' },
  { id: 'pitting', label: 'pitting', phrase: 'pitting' },
];
const DETAIL_IDS = CASCADE_DETAILS.map((d) => d.id);
const TREE_MODIFIERS = new Set(['mossy', 'wet', 'weathered', 'dry']);

const FAMILY_LABEL: Record<string, string> = {
  spruce: 'Spruce', fir: 'Fir', pine: 'Pine', cedar: 'Cedar', hemlock: 'Hemlock', larch: 'Larch', juniper: 'Juniper', redwood: 'Redwood',
  maple: 'Maple', oak: 'Oak', birch: 'Birch', alder: 'Alder', aspen: 'Aspen', cottonwood: 'Cottonwood', dogwood: 'Dogwood', madrone: 'Madrone', willow: 'Willow',
  ash: 'Ash', elm: 'Elm', beech: 'Beech', hickory: 'Hickory', sycamore: 'Sycamore',
};
const FAMILY_ORDER = Object.keys(FAMILY_LABEL);

const NA: RegionId[] = ['north-america'];
const EU: RegionId[] = ['europe'];
const AS: RegionId[] = ['asia'];
const GL: RegionId[] = ['global'];
const sp = (group: GroupId, family: string, id: string, label: string, query: string, regions: RegionId[], generic = false): SpeciesRow =>
  ({ id, label, query, regions, group, family, generic });

/** Named rows use the cheat-sheet common name so species bark and foliage prompts stay intact. */
export const TREE_SPECIES: SpeciesRow[] = [
  sp('conifer', 'spruce', 'picea-alpina', 'Alpine Spruce', 'Alpine spruce', NA),
  sp('conifer', 'spruce', 'picea-sitchensis', 'Sitka Spruce', 'Sitka spruce', NA),
  sp('conifer', 'spruce', 'picea-engelmannii', 'Engelmann Spruce', 'Engelmann spruce', NA),
  sp('conifer', 'spruce', 'picea-glauca', 'White Spruce', 'white spruce', NA),
  sp('conifer', 'spruce', 'picea-mariana', 'Black Spruce', 'black spruce', NA),
  sp('conifer', 'spruce', 'picea-pungens', 'Colorado Spruce', 'Colorado spruce', NA),
  sp('conifer', 'fir', 'pseudotsuga-menziesii', 'Douglas-fir', 'Douglas-fir', NA),
  sp('conifer', 'fir', 'abies-grandis', 'Grand Fir', 'grand fir', NA),
  sp('conifer', 'fir', 'abies-amabilis', 'Pacific Silver Fir', 'Pacific silver fir', NA),
  sp('conifer', 'fir', 'abies-lasiocarpa', 'Subalpine Fir', 'subalpine fir', NA),
  sp('conifer', 'fir', 'abies-balsamea', 'Balsam Fir', 'balsam fir', NA),
  sp('conifer', 'pine', 'pinus-ponderosa', 'Ponderosa Pine', 'ponderosa pine', NA),
  sp('conifer', 'pine', 'pinus-contorta', 'Lodgepole Pine', 'lodgepole pine', NA),
  sp('conifer', 'pine', 'pinus-contorta-shore', 'Shore Pine', 'shore pine', NA),
  sp('conifer', 'pine', 'pinus-monticola', 'Western White Pine', 'western white pine', NA),
  sp('conifer', 'pine', 'pinus-strobus', 'Eastern White Pine', 'eastern white pine', NA),
  sp('conifer', 'cedar', 'thuja-plicata', 'Western Redcedar', 'western redcedar', NA),
  sp('conifer', 'cedar', 'thuja-occidentalis', 'Northern White-cedar', 'northern white-cedar', NA),
  sp('conifer', 'cedar', 'callitropsis-nootkatensis', 'Yellow-cedar', 'yellow-cedar', NA),
  sp('conifer', 'cedar', 'calocedrus-decurrens', 'Incense-cedar', 'incense-cedar', NA),
  sp('conifer', 'hemlock', 'tsuga-heterophylla', 'Western Hemlock', 'western hemlock', NA),
  sp('conifer', 'hemlock', 'tsuga-mertensiana', 'Mountain Hemlock', 'mountain hemlock', NA),
  sp('conifer', 'hemlock', 'tsuga-canadensis', 'Eastern Hemlock', 'eastern hemlock', NA),
  sp('conifer', 'larch', 'larix-occidentalis', 'Western Larch', 'western larch', NA),
  sp('conifer', 'larch', 'larix-lyallii', 'Alpine Larch', 'alpine larch', NA),
  sp('conifer', 'larch', 'larix-laricina', 'Tamarack', 'tamarack', NA),
  sp('conifer', 'juniper', 'juniperus-scopulorum', 'Rocky Mountain Juniper', 'Rocky Mountain juniper', NA),
  sp('conifer', 'juniper', 'juniperus-virginiana', 'Eastern Redcedar', 'eastern redcedar', NA),
  sp('conifer', 'redwood', 'sequoia-sempervirens', 'Coast Redwood', 'coast redwood', NA),
  sp('conifer', 'redwood', 'sequoiadendron-giganteum', 'Giant Sequoia', 'giant sequoia', NA),
  sp('broadleaf', 'maple', 'acer-macrophyllum', 'Bigleaf Maple', 'bigleaf maple', NA),
  sp('broadleaf', 'maple', 'acer-circinatum', 'Vine Maple', 'vine maple', NA),
  sp('broadleaf', 'maple', 'acer-saccharum', 'Sugar Maple', 'sugar maple', NA),
  sp('broadleaf', 'maple', 'acer-rubrum', 'Red Maple', 'red maple', NA),
  sp('broadleaf', 'maple', 'acer-saccharinum', 'Silver Maple', 'silver maple', NA),
  sp('broadleaf', 'oak', 'quercus-garryana', 'Garry Oak', 'Garry oak', NA),
  sp('broadleaf', 'oak', 'quercus-rubra', 'Northern Red Oak', 'northern red oak', NA),
  sp('broadleaf', 'oak', 'quercus-virginiana', 'Live Oak', 'live oak', NA),
  sp('broadleaf', 'birch', 'betula-papyrifera', 'Paper Birch', 'paper birch', NA),
  sp('broadleaf', 'birch', 'betula-alleghaniensis', 'Yellow Birch', 'yellow birch', NA),
  sp('broadleaf', 'birch', 'betula-nigra', 'River Birch', 'river birch', NA),
  sp('broadleaf', 'alder', 'alnus-rubra', 'Red Alder', 'red alder', NA),
  sp('broadleaf', 'aspen', 'populus-tremuloides', 'Quaking Aspen', 'quaking aspen', NA),
  sp('broadleaf', 'cottonwood', 'populus-trichocarpa', 'Black Cottonwood', 'black cottonwood', NA),
  sp('broadleaf', 'cottonwood', 'populus-deltoides', 'Eastern Cottonwood', 'eastern cottonwood', NA),
  sp('broadleaf', 'dogwood', 'cornus-nuttallii', 'Pacific Dogwood', 'Pacific dogwood', NA),
  sp('broadleaf', 'dogwood', 'cornus-florida', 'Flowering Dogwood', 'flowering dogwood', NA),
  sp('broadleaf', 'madrone', 'arbutus-menziesii', 'Pacific Madrone', 'Pacific madrone', NA),
  sp('broadleaf', 'willow', 'salix-babylonica', 'Weeping Willow', 'weeping willow', NA),
  sp('broadleaf', 'willow', 'salix-lasiandra', 'Pacific Willow', 'Pacific willow', NA),
  sp('broadleaf', 'willow', 'salix-nigra', 'Black Willow', 'black willow', NA),
  sp('broadleaf', 'ash', 'fraxinus-latifolia', 'Oregon Ash', 'Oregon ash', NA),
  sp('broadleaf', 'ash', 'fraxinus-americana', 'White Ash', 'white ash', NA),
  sp('broadleaf', 'elm', 'ulmus-americana', 'American Elm', 'American elm', NA),
  sp('broadleaf', 'beech', 'fagus-grandifolia', 'American Beech', 'American beech', NA),
  sp('broadleaf', 'hickory', 'carya-ovata', 'Shagbark Hickory', 'shagbark hickory', NA),
  sp('broadleaf', 'sycamore', 'platanus-occidentalis', 'American Sycamore', 'American sycamore', NA),
  sp('conifer', 'spruce', 'generic-spruce', 'Generic spruce', 'spruce', [...EU, ...AS, ...GL], true),
  sp('conifer', 'fir', 'generic-fir', 'Generic fir', 'fir', [...EU, ...AS, ...GL], true),
  sp('conifer', 'pine', 'generic-pine', 'Generic pine', 'pine', [...EU, ...AS, ...GL], true),
  sp('conifer', 'larch', 'generic-larch', 'Generic larch', 'larch', [...EU, ...AS, ...GL], true),
  sp('conifer', 'juniper', 'generic-juniper', 'Generic juniper', 'juniper', [...EU, ...GL], true),
  sp('conifer', 'cedar', 'generic-cedar', 'Generic cedar', 'arborvitae', GL, true),
  sp('conifer', 'hemlock', 'generic-hemlock', 'Generic hemlock', 'hemlock', GL, true),
  sp('conifer', 'redwood', 'generic-redwood', 'Generic redwood', 'sequoia', GL, true),
  sp('broadleaf', 'oak', 'generic-oak', 'Generic oak', 'oak', [...EU, ...AS, ...GL], true),
  sp('broadleaf', 'birch', 'generic-birch', 'Generic birch', 'birch', [...EU, ...AS, ...GL], true),
  sp('broadleaf', 'maple', 'generic-maple', 'Generic maple', 'maple', [...EU, ...AS, ...GL], true),
  sp('broadleaf', 'beech', 'generic-beech', 'Generic beech', 'beech', [...EU, ...GL], true),
  sp('broadleaf', 'ash', 'generic-ash', 'Generic ash', 'ash', [...EU, ...GL], true),
  sp('broadleaf', 'elm', 'generic-elm', 'Generic elm', 'elm', [...EU, ...GL], true),
  sp('broadleaf', 'willow', 'generic-willow', 'Generic willow', 'willow', [...EU, ...AS, ...GL], true),
  sp('broadleaf', 'alder', 'generic-alder', 'Generic alder', 'alder', GL, true),
  sp('broadleaf', 'aspen', 'generic-aspen', 'Generic aspen', 'quaking aspen', GL, true),
  sp('broadleaf', 'cottonwood', 'generic-cottonwood', 'Generic cottonwood', 'cottonwood', GL, true),
  sp('broadleaf', 'dogwood', 'generic-dogwood', 'Generic dogwood', 'dogwood', GL, true),
];

const plant = (type: PlantRow['type'], id: string, label: string, phrase: string, biomes: string[], card?: string): PlantRow =>
  ({ id, label, type, phrase, biomes, card: card ?? (type === 'fern' ? 'fern' : type === 'grass' || type === 'wildflower' ? 'grass' : type === 'shrub' && id === 'salal' ? 'salal' : 'lowbush') });

let packUnderstory: PlantRow[] = [];
/** Content-pack plants (the PNW pack puts salal back). Public lists stay generic. */
export function setPackUnderstory(rows: PlantRow[] | null | undefined) {
  packUnderstory = Array.isArray(rows) ? rows.filter((row) => row && row.id && row.type) : [];
}
function allUnderstory(): PlantRow[] {
  if (!packUnderstory.length) return UNDERSTORY;
  const ids = new Set(UNDERSTORY.map((row) => row.id));
  return [...UNDERSTORY, ...packUnderstory.filter((row) => !ids.has(row.id))];
}

export const UNDERSTORY: PlantRow[] = [
  plant('shrub', 'oregongrape', 'Oregon grape', 'holly-like oregon grape leaves, glossy green', ['temperate-forest', 'coastal', 'boreal']),
  plant('shrub', 'salmonberry', 'Salmonberry', 'salmonberry cane tips, soft green leaves', ['temperate-forest', 'coastal', 'riverbank', 'wetland']),
  plant('shrub', 'thimbleberry', 'Thimbleberry', 'thimbleberry leaves, broad soft green lobes', ['temperate-forest', 'coastal', 'meadow']),
  plant('shrub', 'snowberry', 'Snowberry', 'small oval snowberry leaves on fine twigs', ['temperate-forest', 'meadow', 'riverbank']),
  plant('shrub', 'redhuckleberry', 'Red huckleberry', 'fine red huckleberry leaves on green twigs', ['temperate-forest', 'coastal']),
  plant('shrub', 'blackhuckleberry', 'Black huckleberry', 'small black huckleberry leaves', ['boreal', 'subarctic', 'alpine', 'temperate-forest']),
  plant('shrub', 'himalayanblackberry', 'Himalayan blackberry', 'blackberry cane with serrated leaves', ['temperate-forest', 'coastal', 'meadow', 'riverbank']),
  plant('shrub', 'pricklyrose', 'Prickly rose', 'prickly rose shrub, small serrated leaves', ['boreal', 'meadow', 'riverbank', 'temperate-forest']),
  plant('shrub', 'saskatoon', 'Saskatoon', 'saskatoon shrub, oval leaves', ['boreal', 'meadow', 'riverbank', 'temperate-forest']),
  plant('shrub', 'redosierdogwood', 'Red-osier dogwood', 'red-osier dogwood stems with oval leaves', ['wetland', 'riverbank', 'boreal', 'temperate-forest']),
  plant('shrub', 'labradortea', 'Labrador tea', 'labrador tea shrub, leathery leaves with rusty undersides', ['boreal', 'wetland', 'subarctic', 'alpine']),
  plant('shrub', 'vinemapleshrub', 'Vine maple shrub', 'vine maple shrub, palmate leaves', ['temperate-forest', 'coastal']),
  plant('shrub', 'willowclump', 'Willow clump', 'low willow clump, narrow leaves', ['wetland', 'riverbank', 'boreal', 'subarctic', 'alpine']),
  plant('shrub', 'dwarfwillow', 'Dwarf willow', 'dwarf willow mat, tiny oval leaves', ['alpine', 'subarctic']),
  plant('shrub', 'hairymanzanita', 'Hairy manzanita', 'manzanita shrub, smooth red bark and oval leaves', ['arid', 'meadow']),
  plant('shrub', 'snowbrush', 'Snowbrush', 'snowbrush shrub, small glossy leaves', ['arid', 'alpine', 'meadow']),
  plant('shrub', 'antelopebrush', 'Antelope-brush', 'antelope-brush, narrow grey-green leaves', ['arid']),
  plant('shrub', 'bigsagebrush', 'Big sagebrush', 'big sagebrush, narrow grey-green leaves', ['arid']),
  plant('shrub', 'rabbitbrush', 'Rabbitbrush', 'rabbitbrush, narrow grey-green stems', ['arid', 'volcanic']),
  plant('shrub', 'pricklypear', 'Prickly pear', 'prickly pear pads, waxy green', ['arid']),
  plant('shrub', 'heathermat', 'Heather mat', 'low heather mat, tiny evergreen leaves', ['alpine', 'subarctic', 'coastal', 'boreal']),
  plant('shrub', 'kinnikinnick', 'Kinnikinnick', 'kinnikinnick mat, small oval evergreen leaves', ['coastal', 'boreal', 'alpine', 'temperate-forest']),
  plant('shrub', 'commonjuniper', 'Common juniper', 'low common juniper, sharp needles', ['alpine', 'boreal', 'subarctic', 'arid', 'volcanic']),
  plant('shrub', 'genericberrybush', 'Berry bush', 'generic berry bush, small oval leaves', ['temperate-forest', 'boreal', 'coastal', 'meadow']),
  plant('shrub', 'genericdeciduousshrub', 'Deciduous shrub', 'generic deciduous shrub, simple green leaves', ['temperate-forest', 'boreal', 'meadow', 'riverbank']),
  plant('shrub', 'genericevergreenshrub', 'Evergreen shrub', 'generic evergreen shrub, small glossy leaves', ['coastal', 'temperate-forest', 'boreal']),
  plant('fern', 'swordfern', 'Sword fern', 'single sword fern frond, pinnate leaflets, deep green', ['temperate-forest', 'coastal', 'boreal', 'wetland', 'riverbank']),
  plant('fern', 'horsetail', 'Horsetail', 'horsetail stems, jointed green whorls', ['wetland', 'riverbank', 'coastal', 'meadow']),
  plant('fern', 'bracken', 'Bracken', 'single bracken frond, triangular blade, dull green', ['arid', 'meadow', 'alpine', 'volcanic', 'subarctic', 'temperate-forest']),
  plant('fern', 'genericfern', 'Fern', 'generic fern frond, pinnate leaflets', ['temperate-forest', 'coastal', 'boreal', 'wetland']),
  plant('grass', 'pinegrass', 'Pinegrass', 'pinegrass clump, fine upright blades', ['boreal', 'temperate-forest', 'alpine', 'meadow', 'subarctic']),
  plant('grass', 'bluebunchwheatgrass', 'Bluebunch wheatgrass', 'bluebunch wheatgrass, narrow blue-green blades', ['arid', 'meadow', 'volcanic']),
  plant('grass', 'sedgetussock', 'Sedge tussock', 'sedge tussock, stiff narrow blades', ['wetland', 'alpine', 'subarctic', 'boreal', 'riverbank', 'coastal']),
  plant('grass', 'grassclump', 'Grass clump', 'wild grass clump, narrow upright blades', ['meadow', 'temperate-forest', 'coastal', 'riverbank', 'boreal']),
  plant('grass', 'cattail', 'Cattail', 'cattail clump, long upright blades', ['wetland', 'riverbank']),
  plant('grass', 'genericsedgetussock', 'Grass / sedge tussock', 'generic sedge tussock, narrow blades', ['wetland', 'meadow', 'alpine', 'subarctic']),
  plant('wildflower', 'fireweed', 'Fireweed', 'fireweed spike, narrow leaves and magenta blooms', ['meadow', 'boreal', 'coastal', 'volcanic', 'alpine', 'temperate-forest']),
  plant('wildflower', 'arrowleafbalsamroot', 'Arrowleaf balsamroot', 'arrowleaf balsamroot, grey-green leaves and yellow blooms', ['arid', 'meadow']),
  plant('wildflower', 'sulphurbuckwheat', 'Sulphur buckwheat', 'sulphur buckwheat, low mat and cream blooms', ['arid', 'alpine']),
  plant('wildflower', 'arcticlupine', 'Arctic lupine', 'arctic lupine spike, palmate leaves and blue blooms', ['alpine', 'subarctic', 'meadow', 'coastal']),
  plant('wildflower', 'westernpasqueflower', 'Western pasqueflower', 'western pasqueflower, finely cut leaves', ['alpine', 'subarctic', 'meadow']),
  plant('wildflower', 'sitkavalerian', 'Sitka valerian', 'sitka valerian, divided leaves and pale blooms', ['alpine', 'meadow', 'coastal']),
  plant('wildflower', 'skunkcabbage', 'Skunk cabbage', 'skunk cabbage, broad leaves', ['wetland', 'riverbank', 'coastal']),
  plant('wildflower', 'yarrow', 'Yarrow', 'yarrow, feathery leaves and flat white blooms', ['meadow', 'coastal', 'boreal', 'arid']),
  plant('wildflower', 'indianpaintbrush', 'Indian paintbrush', 'indian paintbrush, narrow leaves and red bracts', ['meadow', 'alpine', 'arid', 'coastal']),
  plant('wildflower', 'foxglove', 'Foxglove', 'foxglove spike, broad leaves and bell blooms', ['coastal', 'temperate-forest', 'meadow']),
  plant('wildflower', 'meadowarnica', 'Meadow arnica', 'meadow arnica, yellow blooms', ['meadow', 'alpine', 'boreal']),
  plant('wildflower', 'showymilkweed', 'Showy milkweed', 'showy milkweed, broad leaves and pink blooms', ['arid', 'meadow', 'riverbank']),
  plant('wildflower', 'browneyedsusan', 'Brown-eyed Susan', 'brown-eyed susan, yellow blooms', ['meadow', 'temperate-forest']),
  plant('wildflower', 'tigerlily', 'Columbia tiger lily', 'columbia tiger lily, orange blooms', ['meadow', 'coastal', 'temperate-forest']),
  plant('wildflower', 'shootingstar', 'Shooting star', 'shooting star, basal leaves and swept blooms', ['meadow', 'alpine', 'coastal']),
  plant('wildflower', 'kinggentian', 'King gentian', 'king gentian, deep blue blooms', ['alpine', 'meadow', 'subarctic']),
  plant('wildflower', 'leafybractaster', 'Leafybract aster', 'leafybract aster, pale purple blooms', ['meadow', 'alpine', 'boreal']),
  plant('wildflower', 'scoulershawkweed', 'Scouler\'s hawkweed', 'scouler hawkweed, yellow blooms', ['meadow', 'temperate-forest', 'boreal']),
  plant('moss', 'carpet-moss', 'Carpet moss', 'carpet moss cushion, dense green shoots', ['boreal', 'temperate-forest', 'coastal', 'wetland', 'riverbank']),
  plant('moss', 'cushion-moss', 'Cushion moss', 'cushion moss mound, compact green shoots', ['alpine', 'boreal', 'subarctic', 'coastal']),
  plant('moss', 'sphagnum', 'Sphagnum', 'sphagnum moss, soft pale-green heads', ['wetland', 'boreal', 'subarctic']),
  plant('moss', 'crustose-lichen', 'Crustose lichen', 'crustose lichen crust, pale grey-green', ['arid', 'alpine', 'volcanic', 'subarctic', 'boreal']),
  plant('moss', 'foliose-lichen', 'Foliose lichen', 'foliose lichen rosette, pale grey-green lobes', ['alpine', 'boreal', 'temperate-forest', 'coastal', 'subarctic']),
  plant('moss', 'tree-moss', 'Tree moss', 'tree moss mat, soft green shoots', ['temperate-forest', 'coastal', 'boreal']),
  plant('moss', 'tree-lichen', 'Tree lichen', 'tree lichen, pale grey-green lobes', ['boreal', 'alpine', 'temperate-forest', 'coastal']),
];

const blankTree = (partial?: Partial<TreeState>): TreeState => ({
  region: 'north-america', group: 'conifer', family: 'spruce', species: 'picea-sitchensis', age: 'mature', primary: 'natural', secondary: 'none', details: [], ...partial,
});

export const CASCADE_DEFAULT: CascadeState = {
  mode: 'surface',
  surfaceCategory: 'ground',
  ground: { biome: 'any', surface: 'soil', material: 'dark-loam', primary: 'natural', secondary: 'none', form: 'flat', details: [] },
  bark: blankTree(),
  foliage: { ...blankTree(), type: 'tree', biome: 'any', variant: 'salmonberry' },
};

const pick = (id: string, options: Opt[], fallback: string) => options.some((o) => o.id === id) ? id : fallback;
const byId = (id: string, options: Opt[]) => options.find((o) => o.id === id) ?? null;
const allowedBiome = (biomes: string[] | undefined, biome: string) => !biomes || biome === 'any' || biomes.includes('any') || biomes.includes(biome);

export function surfacesFor(biome: string): Opt[] {
  const ids = SURFACE_BY_BIOME[biome] ?? SURFACE_BY_BIOME.any;
  return SURFACES.filter((s) => ids.includes(s.id));
}
export function materialsFor(biome: string, surface: string): Opt[] {
  return MATERIALS.filter((m) => m.surfaces.includes(surface) && allowedBiome(m.biomes, biome));
}
export function formsFor(surface: string): Opt[] {
  const ids = FORM_BY_SURFACE[surface] ?? ['flat'];
  return FORMS.filter((f) => ids.includes(f.id));
}
export function primaryOptions(kind: 'ground' | 'tree'): Opt[] {
  return [{ id: 'natural', label: kind === 'ground' ? 'Natural / Auto' : 'Natural' }, ...NAMED_COLOURS];
}
export function secondaryOptions(primary: string): Opt[] {
  return [{ id: 'none', label: 'None' }, ...NAMED_COLOURS.filter((c) => c.id !== primary)];
}
export function familiesFor(region: string, group: string): Opt[] {
  const ids = new Set(TREE_SPECIES.filter((s) => s.regions.includes(region as RegionId) && s.group === group).map((s) => s.family));
  return FAMILY_ORDER.filter((id) => ids.has(id)).map((id) => ({ id, label: FAMILY_LABEL[id] }));
}
export function speciesFor(region: string, group: string, family: string): Opt[] {
  return TREE_SPECIES.filter((s) => s.regions.includes(region as RegionId) && s.group === group && s.family === family).map((s) => ({ id: s.id, label: s.label }));
}
export function variantsFor(type: string, biome: string): Opt[] {
  return allUnderstory().filter((p) => p.type === type && (biome === 'any' || p.biomes.includes(biome))).map((p) => ({ id: p.id, label: p.label }));
}

function detailIds(ids: string[]): Opt[] {
  return CASCADE_DETAILS.filter((d) => ids.includes(d.id));
}
export function detailsFor(state: CascadeState): Opt[] {
  if (state.mode === 'foliage') {
    if (state.foliage.type === 'tree') return detailIds(['mossy', 'wet', 'weathered', 'dry']);
    if (state.foliage.type === 'moss') return detailIds(['wet', 'dry', 'weathered']);
    return detailIds(['wet', 'weathered', 'dry']);
  }
  if (state.surfaceCategory === 'bark') return detailIds(['mossy', 'wet', 'weathered', 'dry', 'cracked', 'lichen']);
  const surface = state.ground.surface;
  if (surface === 'bedrock') return detailIds(['mossy', 'wet', 'weathered', 'dry', 'cracked', 'lichen', 'fossils', 'pitting']);
  if (surface === 'gravel') return detailIds(['mossy', 'wet', 'weathered', 'dry', 'cracked', 'lichen']);
  if (surface === 'sand') return detailIds(['wet', 'weathered', 'dry']);
  if (surface === 'snow') return detailIds(['wet', 'dry', 'cracked']);
  if (surface === 'moss') return detailIds(['wet', 'weathered', 'dry', 'lichen']);
  if (surface === 'grass') return detailIds(['mossy', 'wet', 'weathered', 'dry']);
  return detailIds(['mossy', 'wet', 'weathered', 'dry', 'cracked', 'lichen']);
}

function keepDetails(selected: string[], allowed: Opt[]): string[] {
  const ok = new Set(allowed.map((d) => d.id));
  return DETAIL_IDS.filter((id) => selected.includes(id) && ok.has(id));
}

function normTree(input: TreeState, kind: 'bark' | 'foliage'): TreeState {
  const region = pick(input.region, REGIONS, 'north-america');
  const group = pick(input.group, TREE_GROUPS, 'conifer') as GroupId;
  const families = familiesFor(region, group);
  const family = pick(input.family, families, families[0]?.id ?? 'spruce');
  const speciesOpts = speciesFor(region, group, family);
  const species = pick(input.species, speciesOpts, speciesOpts[0]?.id ?? '');
  const age = pick(input.age, AGES, 'mature') as AgeId;
  const primary = pick(input.primary, primaryOptions('tree'), 'natural');
  const secondary = pick(input.secondary, secondaryOptions(primary), 'none');
  const allowed = kind === 'bark'
    ? detailIds(['mossy', 'wet', 'weathered', 'dry', 'cracked', 'lichen'])
    : detailIds(['mossy', 'wet', 'weathered', 'dry']);
  return { region, group, family, species, age, primary, secondary, details: keepDetails(input.details ?? [], allowed) };
}

function normFoliage(input: FoliageState): FoliageState {
  const type = pick(input.type, FOLIAGE_TYPES, 'tree') as FoliageType;
  const tree = normTree(input, 'foliage');
  const biome = pick(input.biome, BIOMES, 'any');
  const variants = type === 'tree' ? [] : variantsFor(type, biome);
  const variant = variants.length ? pick(input.variant, variants, variants[0].id) : input.variant;
  const primary = pick(input.primary, primaryOptions('tree'), 'natural');
  const secondary = pick(input.secondary, secondaryOptions(primary), 'none');
  const shell: CascadeState = { ...CASCADE_DEFAULT, mode: 'foliage', foliage: { ...tree, type, biome, variant, primary, secondary, details: input.details ?? [] } };
  return { ...tree, type, biome, variant, primary, secondary, details: keepDetails(input.details ?? [], detailsFor(shell)) };
}

export function normalizeCascade(input: unknown): CascadeState {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<CascadeState>;
  const mode = raw.mode === 'foliage' ? 'foliage' : 'surface';
  const surfaceCategory = raw.surfaceCategory === 'bark' ? 'bark' : 'ground';
  const g = { ...CASCADE_DEFAULT.ground, ...(raw.ground ?? {}) };
  const biome = pick(g.biome, BIOMES, 'any');
  const surfaces = surfacesFor(biome);
  const surface = pick(g.surface, surfaces, surfaces[0].id);
  const materials = materialsFor(biome, surface);
  const material = pick(g.material, materials, materials[0].id);
  const primary = pick(g.primary, primaryOptions('ground'), 'natural');
  const secondary = pick(g.secondary, secondaryOptions(primary), 'none');
  const forms = formsFor(surface);
  const form = pick(g.form, forms, forms[0].id);
  const ground: GroundState = { biome, surface, material, primary, secondary, form, details: g.details ?? [] };
  const draft: CascadeState = {
    mode, surfaceCategory,
    ground,
    bark: normTree({ ...CASCADE_DEFAULT.bark, ...(raw.bark ?? {}) }, 'bark'),
    foliage: normFoliage({ ...CASCADE_DEFAULT.foliage, ...(raw.foliage ?? {}) }),
  };
  draft.ground.details = keepDetails(ground.details, detailsFor({ ...draft, mode: 'surface', surfaceCategory: 'ground' }));
  return draft;
}

export function patchCascade(state: CascadeState, patch: {
  mode?: CascadeState['mode'];
  surfaceCategory?: SurfaceCategory;
  ground?: Partial<GroundState>;
  bark?: Partial<TreeState>;
  foliage?: Partial<FoliageState>;
}): CascadeState {
  return normalizeCascade({
    mode: patch.mode ?? state.mode,
    surfaceCategory: patch.surfaceCategory ?? state.surfaceCategory,
    ground: { ...state.ground, ...patch.ground },
    bark: { ...state.bark, ...patch.bark },
    foliage: { ...state.foliage, ...patch.foliage },
  });
}

export function resetCascade(state: CascadeState): CascadeState {
  if (state.mode === 'foliage') return normalizeCascade({ ...state, foliage: CASCADE_DEFAULT.foliage });
  if (state.surfaceCategory === 'bark') return normalizeCascade({ ...state, bark: CASCADE_DEFAULT.bark });
  return normalizeCascade({ ...state, ground: CASCADE_DEFAULT.ground });
}

/** Fields Generate New knows about a biome slot. Collection name picks the biome; role, label, id and material target pick the ground surface. */
export type BiomeCascadeTarget = {
  collectionName?: string;
  slotLabel?: string;
  slotId?: string;
  slotRole?: string;
  materialTarget?: string | null;
  sourceMaterialTarget?: string | null;
};

type SlotPick = { surface: string; material: string; form: string };
type SlotRule = { re: RegExp; surface: string; material?: string; form?: string; score: number };

const SLOT_RULES: SlotRule[] = [
  { re: /\b(glacier|firn)\b/, surface: 'snow', material: 'firn', form: 'flat', score: 90 },
  { re: /\bwindpacked\b/, surface: 'snow', material: 'windpacked', form: 'flat', score: 90 },
  { re: /\bice\b/, surface: 'snow', material: 'ice', form: 'flat', score: 88 },
  { re: /\bsnow\b/, surface: 'snow', material: 'fresh-snow', form: 'flat', score: 70 },
  { re: /\bpeat\b/, surface: 'mud', material: 'wetland-peat', form: 'flat', score: 90 },
  { re: /\b(organic muck|muck)\b/, surface: 'mud', material: 'organic-muck', form: 'flat', score: 85 },
  { re: /\b(silty mud|silt mud)\b/, surface: 'mud', material: 'silt-mud', form: 'flat', score: 85 },
  { re: /\b(wetland|marsh|bog|mud)\b/, surface: 'mud', material: 'mud', form: 'flat', score: 70 },
  { re: /\b(needle litter|needles)\b/, surface: 'forest-floor', material: 'needle-litter', form: 'flat', score: 90 },
  { re: /\b(leaf litter|leaves)\b/, surface: 'forest-floor', material: 'leaf-litter', form: 'flat', score: 90 },
  { re: /\bhumus\b/, surface: 'forest-floor', material: 'humus', form: 'flat', score: 80 },
  { re: /\b(twig litter|twigs)\b/, surface: 'forest-floor', material: 'twig-litter', form: 'flat', score: 80 },
  { re: /\bduff\b/, surface: 'forest-floor', material: 'duff', form: 'flat', score: 72 },
  { re: /\bforest\b/, surface: 'forest-floor', form: 'flat', score: 60 },
  { re: /\b(volcanic cinder|cinder)\b/, surface: 'gravel', material: 'volcanic-cinder', form: 'pebble', score: 90 },
  { re: /\bscree\b/, surface: 'gravel', material: 'scree', form: 'talus', score: 85 },
  { re: /\btalus\b/, surface: 'gravel', material: 'talus', form: 'talus', score: 80 },
  { re: /\bcobble\b/, surface: 'gravel', material: 'cobble-gravel', form: 'pebble', score: 75 },
  { re: /\bpebble\b/, surface: 'gravel', material: 'pebble', form: 'pebble', score: 70 },
  { re: /\bgravel\b/, surface: 'gravel', material: 'pebble', form: 'pebble', score: 60 },
  { re: /\bdune\b/, surface: 'sand', material: 'dune-sand', form: 'rolling', score: 85 },
  { re: /\b(riverbed|river bed|river sand)\b/, surface: 'sand', material: 'river-sand', form: 'flat', score: 85 },
  { re: /\bbeach\b/, surface: 'sand', material: 'beach-sand', form: 'flat', score: 80 },
  { re: /\bshore\b/, surface: 'sand', material: 'beach-sand', form: 'flat', score: 70 },
  { re: /\bsand\b/, surface: 'sand', form: 'flat', score: 60 },
  { re: /\bsphagnum\b/, surface: 'moss', material: 'sphagnum', form: 'flat', score: 90 },
  { re: /\bcushion moss\b/, surface: 'moss', material: 'cushion-moss', form: 'rolling', score: 85 },
  { re: /\bcarpet moss\b/, surface: 'moss', material: 'carpet-moss', form: 'flat', score: 85 },
  { re: /\bcrustose\b/, surface: 'moss', material: 'crustose-lichen', form: 'flat', score: 85 },
  { re: /\bfoliose\b/, surface: 'moss', material: 'foliose-lichen', form: 'flat', score: 85 },
  { re: /\blichen\b/, surface: 'moss', material: 'foliose-lichen', form: 'flat', score: 70 },
  { re: /\bmoss\b/, surface: 'moss', form: 'flat', score: 75 },
  { re: /\bcliff\b/, surface: 'bedrock', form: 'cliff', score: 85 },
  { re: /\bquartzite\b/, surface: 'bedrock', material: 'quartzite', score: 70 },
  { re: /\bsandstone\b/, surface: 'bedrock', material: 'sandstone', score: 70 },
  { re: /\bdolomite\b/, surface: 'bedrock', material: 'dolomite', score: 70 },
  { re: /\blimestone\b/, surface: 'bedrock', material: 'limestone', score: 70 },
  { re: /\bbasalt\b/, surface: 'bedrock', material: 'basalt', score: 70 },
  { re: /\bslate\b/, surface: 'bedrock', material: 'slate', score: 70 },
  { re: /\bgranite\b/, surface: 'bedrock', material: 'granite', score: 70 },
  { re: /\b(bedrock|rock)\b/, surface: 'bedrock', score: 55 },
  { re: /\balpine turf\b/, surface: 'grass', material: 'alpine-turf', form: 'flat', score: 85 },
  { re: /\b(bunchgrass|bunch grass)\b/, surface: 'grass', material: 'bunchgrass', form: 'rolling', score: 85 },
  { re: /\bdry grass\b/, surface: 'grass', material: 'dry-grass', form: 'flat', score: 85 },
  { re: /\bmeadow\b/, surface: 'grass', material: 'meadow-grass', form: 'flat', score: 70 },
  { re: /\b(grass|turf)\b/, surface: 'grass', form: 'flat', score: 65 },
  { re: /\bforest soil\b/, surface: 'soil', material: 'forest-soil', form: 'flat', score: 85 },
  { re: /\bpodzol\b/, surface: 'soil', material: 'podzol', form: 'flat', score: 85 },
  { re: /\b(dry earth|dry soil|steppe)\b/, surface: 'soil', material: 'dry-earth', form: 'cracked', score: 80 },
  { re: /\bclay\b/, surface: 'soil', material: 'clay', form: 'flat', score: 80 },
  { re: /\bloam\b/, surface: 'soil', material: 'dark-loam', form: 'flat', score: 80 },
  { re: /\bsilt\b/, surface: 'soil', material: 'silt', form: 'flat', score: 70 },
  { re: /\b(dirt|soil|earth)\b/, surface: 'soil', form: 'flat', score: 60 },
  { re: /\bground\b/, surface: 'soil', form: 'flat', score: 25 },
];

const BIOME_RULES: [RegExp, string][] = [
  [/\b(subarctic|tundra)\b/, 'subarctic'],
  [/\btemperate\b/, 'temperate-forest'],
  [/\briverbank\b|\briver shore\b/, 'riverbank'],
  [/\b(coastal|coast)\b/, 'coastal'],
  [/\b(wetland|marsh|bog|swamp)\b/, 'wetland'],
  [/\b(desert|arid)\b/, 'arid'],
  [/\bvolcanic\b/, 'volcanic'],
  [/\balpine\b/, 'alpine'],
  [/\bboreal\b/, 'boreal'],
  [/\bmeadow\b/, 'meadow'],
];

function slotWords(value: string): string {
  return value.toLowerCase().replace(/[_./\\-]+/g, ' ').replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function blob(parts: (string | null | undefined)[]): string {
  return slotWords(parts.filter((part): part is string => typeof part === 'string' && part.trim().length > 0).join(' '));
}

/** Collection titles such as Coastal, Boreal, or Arid / Desert. A custom name such as Test stays Any. */
export function biomeFromCollectionName(name: string): string {
  const text = slotWords(name);
  if (!text || /^(test|general|any|custom|my|new)$/.test(text)) return 'any';
  for (const [re, id] of BIOME_RULES) if (re.test(text)) return id;
  for (const biome of BIOMES) {
    if (biome.id === 'any') continue;
    const label = biome.label.toLowerCase();
    if (text.includes(label) || text.includes(biome.id.replace(/-/g, ' '))) return biome.id;
  }
  return 'any';
}

function bestRule(text: string): SlotRule | null {
  let best: SlotRule | null = null;
  for (const rule of SLOT_RULES) {
    if (!rule.re.test(text)) continue;
    if (!best || rule.score > best.score) best = rule;
  }
  return best;
}

function rockMaterial(text: string): string {
  const named: [RegExp, string][] = [
    [/\bquartzite\b/, 'quartzite'], [/\bsandstone\b/, 'sandstone'], [/\bdolomite\b/, 'dolomite'],
    [/\blimestone\b/, 'limestone'], [/\bbasalt\b/, 'basalt'], [/\bslate\b/, 'slate'], [/\bgranite\b/, 'granite'],
  ];
  for (const [re, id] of named) if (re.test(text)) return id;
  return 'granite';
}

function grassMaterial(biome: string, text: string): string {
  if (biome === 'alpine' || biome === 'subarctic' || /\balpine turf\b/.test(text)) return 'alpine-turf';
  if (/\b(bunchgrass|bunch grass)\b/.test(text)) return 'bunchgrass';
  if (/\bdry grass\b/.test(text) || biome === 'arid' || biome === 'volcanic') return 'dry-grass';
  if (/\bmeadow\b/.test(text) || biome === 'meadow') return 'meadow-grass';
  return 'turf';
}

function soilMaterial(biome: string): string {
  if (biome === 'arid' || biome === 'volcanic') return 'dry-earth';
  if (biome === 'boreal' || biome === 'alpine' || biome === 'subarctic') return 'podzol';
  if (biome === 'temperate-forest') return 'forest-soil';
  return 'dark-loam';
}

function forestMaterial(biome: string): string {
  if (biome === 'temperate-forest' || biome === 'riverbank') return 'leaf-litter';
  if (biome === 'boreal' || biome === 'subarctic' || biome === 'coastal') return 'needle-litter';
  return 'duff';
}

function sandMaterial(biome: string, text: string): string {
  if (/\bdune\b|\bdesert\b/.test(text)) return 'dune-sand';
  if (/\bvolcanic\b/.test(text) || (biome === 'volcanic' && !/\bbeach\b|\bshore\b/.test(text))) return 'volcanic-sand';
  if (/\briver\b/.test(text) || biome === 'riverbank') return 'river-sand';
  if (/\bbeach\b|\bshore\b/.test(text) || biome === 'coastal') return 'beach-sand';
  if (biome === 'arid') return 'dune-sand';
  return 'beach-sand';
}

function mudMaterial(biome: string, text: string): string {
  if (/\bpeat\b/.test(text)) return 'wetland-peat';
  if (/\bmuck\b/.test(text)) return 'organic-muck';
  if (/\bsilt\b/.test(text)) return 'silt-mud';
  if (/\bmud\b/.test(text)) return 'mud';
  if (biome === 'wetland' || biome === 'boreal' || biome === 'subarctic') return 'wetland-peat';
  return 'mud';
}

function mossMaterial(biome: string): string {
  if (biome === 'arid' || biome === 'volcanic') return 'crustose-lichen';
  if (biome === 'alpine') return 'cushion-moss';
  if (biome === 'wetland' || biome === 'subarctic') return 'sphagnum';
  return 'carpet-moss';
}

function defaultMaterial(surface: string, biome: string, text: string): string {
  if (surface === 'bedrock') return rockMaterial(text);
  if (surface === 'grass') return grassMaterial(biome, text);
  if (surface === 'soil') return soilMaterial(biome);
  if (surface === 'forest-floor') return forestMaterial(biome);
  if (surface === 'sand') return sandMaterial(biome, text);
  if (surface === 'mud') return mudMaterial(biome, text);
  if (surface === 'moss') return mossMaterial(biome);
  if (surface === 'snow') return 'fresh-snow';
  if (surface === 'gravel') return 'pebble';
  return soilMaterial(biome);
}

function defaultForm(surface: string, text: string): string {
  if (surface === 'bedrock' && /\b(cliff|face|wall)\b/.test(text)) return 'cliff';
  if (surface === 'bedrock' && /\b(cracked|layered|weathered)\b/.test(text)) return 'cracked';
  if (surface === 'gravel' && /\b(scree|talus)\b/.test(text)) return 'talus';
  if (surface === 'gravel') return 'pebble';
  if (surface === 'sand' && /\bdune\b/.test(text)) return 'rolling';
  if (surface === 'soil' && /\b(cracked|dry earth|steppe)\b/.test(text)) return 'cracked';
  if (surface === 'grass' && /\bbunch\b/.test(text)) return 'rolling';
  if (surface === 'moss' && /\bcushion\b/.test(text)) return 'rolling';
  return 'flat';
}

function clampPick(biome: string, surface: string, material: string, form: string): SlotPick {
  const surfaces = surfacesFor(biome);
  const surfaceId = surfaces.some((item) => item.id === surface) ? surface : surfaces[0].id;
  const materials = materialsFor(biome, surfaceId);
  const materialId = materials.some((item) => item.id === material) ? material : materials[0].id;
  const forms = formsFor(surfaceId);
  const formId = forms.some((item) => item.id === form) ? form : forms[0].id;
  return { surface: surfaceId, material: materialId, form: formId };
}

function pickFromText(text: string, biome: string): (SlotPick & { score: number; namedMaterial: boolean }) | null {
  if (!text) return null;
  // "Snow / Ice" is the surface name. A slot that is only ice still resolves to the ice material below.
  if (/\bsnow\b/.test(text) && /\bice\b/.test(text) && !/\b(glacier|firn)\b/.test(text)) {
    return { ...clampPick(biome, 'snow', 'fresh-snow', 'flat'), score: 86, namedMaterial: true };
  }
  const rules = SLOT_RULES.filter((rule) => rule.re.test(text));
  if (!rules.length) return null;
  const surfaceRule = rules.reduce((best, rule) => (rule.score > best.score ? rule : best));
  const same = rules.filter((rule) => rule.surface === surfaceRule.surface);
  const materialRule = same.filter((rule) => rule.material).reduce<SlotRule | null>((best, rule) => (!best || rule.score > best.score ? rule : best), null);
  const formRule = same.filter((rule) => rule.form).reduce<SlotRule | null>((best, rule) => (!best || rule.score > best.score ? rule : best), null);
  const material = materialRule?.material ?? defaultMaterial(surfaceRule.surface, biome, text);
  const form = formRule?.form ?? defaultForm(surfaceRule.surface, text);
  return { ...clampPick(biome, surfaceRule.surface, material, form), score: surfaceRule.score, namedMaterial: !!materialRule?.material };
}

function resolveSlot(target: BiomeCascadeTarget, biome: string): SlotPick {
  const primaryText = blob([target.slotRole, target.slotLabel]);
  const secondaryText = blob([target.slotId, target.materialTarget, target.sourceMaterialTarget]);
  const primary = pickFromText(primaryText, biome);
  const secondary = pickFromText(secondaryText, biome);
  // A specific role or label wins. A vague "ground" still yields to a material path that names the surface.
  if (primary && (primary.score >= 50 || !secondary)) {
    if (!primary.namedMaterial && secondary && secondary.surface === primary.surface && secondary.namedMaterial) {
      return clampPick(biome, primary.surface, secondary.material, primary.form);
    }
    return primary;
  }
  if (secondary) return secondary;
  return clampPick(biome, 'soil', soilMaterial(biome), 'flat');
}

/**
 * Ground Surface cascade for a biome slot. Switches to Surface → Ground Surface and
 * leaves bark, foliage, and the caller's object untouched. Colours and opt-in details reset.
 */
export function cascadeForBiomeTarget(target: BiomeCascadeTarget, currentCascade: CascadeState = CASCADE_DEFAULT): CascadeState {
  const biome = biomeFromCollectionName(target.collectionName ?? '');
  const picked = resolveSlot(target, biome);
  return patchCascade(currentCascade, {
    mode: 'surface',
    surfaceCategory: 'ground',
    ground: {
      biome,
      surface: picked.surface,
      material: picked.material,
      form: picked.form,
      primary: 'natural',
      secondary: 'none',
      details: [],
    },
  });
}

function prose(parts: string[]): string {
  return `Seamless tileable texture, macro shot of ${parts.filter(Boolean).join(', ')} viewed straight down. Uniform evenly lit surface in soft diffuse natural daylight, shadowless, consistent brightness and colour from edge to edge, repeating pattern with no focal point. Albedo map for a 3D game.`;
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

function colourPhrase(id: string): string {
  return NAMED_COLOURS.find((c) => c.id === id)?.phrase ?? '';
}

function groundCard(state: GroundState): string {
  if (state.surface === 'sand') return 'sand';
  if (state.surface === 'bedrock' && state.material === 'cobble') return 'cobble';
  if (state.surface === 'bedrock' || state.surface === 'gravel') return 'rock';
  if (state.surface === 'moss') return 'moss';
  return 'ground';
}

function compileGround(state: CascadeState, family: TreeFamily): CascadeCompile {
  const g = state.ground;
  const material = MATERIALS.find((m) => m.id === g.material)!;
  const form = byId(g.form, FORMS)!;
  const biome = byId(g.biome, BIOMES);
  const primary = colourPhrase(g.primary);
  const noun = primary ? `${primary} ${material.phrase}` : material.phrase!;
  const rock = g.surface === 'bedrock' || g.surface === 'gravel';
  const secondary = g.secondary !== 'none' ? `${colourPhrase(g.secondary)} ${rock ? 'flecks and veins' : 'accents'}` : '';
  const details = g.details.map((id) => byId(id, CASCADE_DETAILS)).filter((d): d is Opt => !!d);
  const parts: Part[] = [{ id: material.id, text: noun, priority: 0 }, { id: form.id, text: form.phrase || form.label, priority: 1 }];
  if (secondary) parts.push({ id: 'secondary', text: secondary, priority: 2 });
  if (biome?.phrase) parts.push({ id: biome.id, text: biome.phrase, priority: 3 });
  details.forEach((d, i) => parts.push({ id: d.id, text: d.phrase || d.label, priority: 4 + i }));
  const wrap = (text: string) => family === 'sd15' ? `${text}, ${GROUND_SD_CAMERA}` : prose(text.split(', ').filter(Boolean));
  const fitted = fitParts(parts, family === 'sd15' ? 75 : PROSE_LIMIT, wrap);
  const kept = fitted.kept.map((p) => p.text);
  const text = family === 'sd15' ? kept.join(', ') : prose(kept);
  const keptDetails = details.filter((d) => !fitted.dropped.includes(d.id)).map((d) => d.id);
  const place = biome?.phrase && !fitted.dropped.includes(biome.id) ? biome.label : '';
  const badge = `${family === 'sd15' ? 'SD 1.5' : family === 'moss' ? 'MOSS' : 'Klein'} · ${material.label}`;
  const status = fitted.dropped.length
    ? `Compiled ${material.label}${place ? ` in ${place}` : ''}. Left out to fit the token limit: ${fitted.dropped.join(', ')}.`
    : `Compiled ${material.label}${place ? ` in ${place}` : ''}. Optional details: ${keptDetails.length ? keptDetails.join(', ') : 'none'}.`;
  return { text, family, card: groundCard(g), state, dropped: fitted.dropped, details: keptDetails, negative: null, badge, status, tree: null };
}

function appendBudget(base: string, additions: string[], family: TreeFamily, camera: string): { text: string; dropped: string[] } {
  if (!additions.length) return { text: base, dropped: [] };
  if (family !== 'sd15') {
    const extra = additions.join(', ');
    const text = /[.]$/.test(base.trim()) ? `${base.trim()} ${extra}.` : `${base.trim()}, ${extra}`;
    return surfaceClipTokens(text) <= PROSE_LIMIT ? { text, dropped: [] } : { text: base, dropped: additions };
  }
  let text = base;
  const dropped: string[] = [];
  for (const add of additions) {
    const trial = `${text}, ${add}`;
    if (surfaceClipTokens(`${trial}, ${camera}`) <= 75) text = trial;
    else dropped.push(add);
  }
  return { text, dropped };
}

function treeAdditions(primary: string, secondary: string, details: string[], kind: 'bark' | 'foliage'): string[] {
  const adds: string[] = [];
  const colour = colourPhrase(primary);
  const accent = colourPhrase(secondary);
  if (colour) adds.push(kind === 'bark' ? `${colour} bark` : `${colour} foliage`);
  if (accent) adds.push(kind === 'bark' ? `${accent} flecks` : `${accent} accents`);
  for (const id of details) if (!TREE_MODIFIERS.has(id)) adds.push(id);
  return adds;
}

function compileTree(query: string, age: AgeId, primary: string, secondary: string, details: string[], kind: 'bark' | 'foliage', family: TreeFamily, model: string): { text: string; dropped: string[]; tree: TreeCompileResult } {
  const mods = [...details.filter((id) => TREE_MODIFIERS.has(id))];
  if (age === 'young') mods.push('young');
  if (age === 'old-growth') mods.push('old');
  const target = kind === 'bark' ? 'bark' : 'foliage';
  const tree = compileTreePrompt([query, target, ...mods].join(' '), model);
  const camera = kind === 'bark' ? BARK_SD_CAMERA : FOLIAGE_SD_CAMERA;
  const fitted = appendBudget(tree.text, treeAdditions(primary, secondary, details, kind), family, camera);
  return { text: fitted.text, dropped: fitted.dropped, tree };
}

function foliageCard(tree: TreeCompileResult): string {
  return tree.card === 'fir' || tree.card === 'cedar' || tree.card === 'twig' ? tree.card : 'twig';
}

function compileBark(state: CascadeState, family: TreeFamily, model: string): CascadeCompile {
  const row = TREE_SPECIES.find((s) => s.id === state.bark.species);
  const built = compileTree(row?.query || 'tree', state.bark.age, state.bark.primary, state.bark.secondary, state.bark.details, 'bark', family, model);
  const keptDetails = state.bark.details.filter((id) => !built.dropped.includes(id) && (TREE_MODIFIERS.has(id) || built.text.toLowerCase().includes(id)));
  const badge = `${family === 'sd15' ? 'SD 1.5' : family === 'moss' ? 'MOSS' : 'Klein'} · ${built.tree.badge}`;
  const status = built.dropped.length ? `${built.tree.status} Left out to fit the token limit: ${built.dropped.join(', ')}.` : built.tree.status;
  return { text: built.text, family, card: 'bark', state, dropped: built.dropped, details: keptDetails, negative: built.tree.negative, badge, status, tree: built.tree };
}

function compileFoliageTree(state: CascadeState, family: TreeFamily, model: string): CascadeCompile {
  const row = TREE_SPECIES.find((s) => s.id === state.foliage.species);
  const built = compileTree(row?.query || 'tree', state.foliage.age, state.foliage.primary, state.foliage.secondary, state.foliage.details, 'foliage', family, model);
  const keptDetails = state.foliage.details.filter((id) => !built.dropped.includes(id));
  const badge = `${family === 'sd15' ? 'SD 1.5' : family === 'moss' ? 'MOSS' : 'Klein'} · ${built.tree.badge}`;
  const status = built.dropped.length ? `${built.tree.status} Left out to fit the token limit: ${built.dropped.join(', ')}.` : built.tree.status;
  return { text: built.text, family, card: foliageCard(built.tree), state, dropped: built.dropped, details: keptDetails, negative: built.tree.negative, badge, status, tree: built.tree };
}

function compileUnderstory(state: CascadeState, family: TreeFamily): CascadeCompile {
  const plants = allUnderstory();
  const row = plants.find((p) => p.id === state.foliage.variant && p.type === state.foliage.type) ?? plants.find((p) => p.type === state.foliage.type)!;
  const colour = colourPhrase(state.foliage.primary);
  const accent = colourPhrase(state.foliage.secondary);
  const detailWords = state.foliage.details.map((id) => byId(id, CASCADE_DETAILS)?.phrase || id);
  const colourBit = [colour, accent ? `with ${accent} accents` : ''].filter(Boolean).join(' ');
  const tail = [colourBit, ...detailWords].filter(Boolean);
  let text: string;
  let dropped: string[] = [];
  if (family === 'sd15') {
    const parts: Part[] = [{ id: 'plant', text: row.phrase, priority: 0 }];
    tail.forEach((bit, i) => parts.push({ id: `extra-${i}`, text: bit, priority: 1 + i }));
    const fitted = fitParts(parts, 75, (body) => `${body}, ${FOLIAGE_SD_CAMERA}`);
    text = fitted.kept.map((p) => p.text).join(', ');
    dropped = fitted.dropped;
  } else {
    const extra = tail.length ? `, ${tail.join(', ')}` : '';
    text = `Orthographic flat-lay studio photograph of a single fresh, living ${row.phrase}${extra} isolated on a pure uniform solid black background. ${FRAME.bottom} Flat, even, diffuse studio lighting with crisp, finely detailed edges cleanly separated from the pitch-black background.`;
    if (surfaceClipTokens(text) > PROSE_LIMIT) {
      text = `Orthographic flat-lay studio photograph of a single fresh, living ${row.phrase} isolated on a pure uniform solid black background. ${FRAME.bottom} Flat, even, diffuse studio lighting with crisp, finely detailed edges cleanly separated from the pitch-black background.`;
      dropped = tail;
    }
  }
  const badge = `${family === 'sd15' ? 'SD 1.5' : family === 'moss' ? 'MOSS' : 'Klein'} · ${row.label}`;
  const status = `Compiled ${row.label}. Optional details: ${state.foliage.details.length && !dropped.length ? state.foliage.details.join(', ') : 'none'}.`;
  return { text, family, card: row.card, state, dropped, details: dropped.length ? [] : state.foliage.details, negative: null, badge, status, tree: null };
}

export function compileCascade(input: unknown, model = 'sd15'): CascadeCompile {
  const state = normalizeCascade(input);
  const family = treeFamily(model);
  if (state.mode === 'foliage') return state.foliage.type === 'tree' ? compileFoliageTree(state, family, model) : compileUnderstory(state, family);
  return state.surfaceCategory === 'bark' ? compileBark(state, family, model) : compileGround(state, family);
}

export const cascadeClipTokens = surfaceClipTokens;
