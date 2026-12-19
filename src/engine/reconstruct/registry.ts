// Category registry: recognised object category -> reconstruction family + parameters.
// Plain, versioned data. Games may add categories or override these with registerCategory().
// No gameplay behaviour lives here.
import type { AnatomyFamily, ConversionMethod } from '../types';

/**
 * 2 (2026-12-19): categories may carry a multipart `structure`, and anatomy uses the contract's
 * AnatomyFamily names. (Both changes landed the same day on separate branches.)
 */
export const REGISTRY_VERSION = 2;

export type FamilyId = 'flat' | 'beveled' | 'sphere' | 'ellipsoid' | 'rotational' | 'container' | 'organic' | 'tube';
/** Body plan for anatomical reconstruction (only implemented families build parts; see anatomy/layout.ts). */
export type AnatomyType = AnatomyFamily;
/** Reusable multipart layout; optional, so unconfigured categories keep the existing chain. */
export type StructureId = 'fruit-top' | 'root-top' | 'cap-stalk' | 'stacked-round';

export interface MethodStep {
  method: ConversionMethod;
  /** Settings applied on top of the method defaults (only keys the method has). */
  params?: Record<string, number | string | boolean>;
}

export interface FamilyDefinition {
  id: FamilyId;
  label: string;
  /** Tried in order; the first that succeeds is used. */
  chain: MethodStep[];
  /** Turns outline-only drawings solid in assisted mode (a drawn ball outline means a solid ball). */
  fillOutline: boolean;
  /** Capability the first step provides that later steps may lose. */
  capability?: 'hollow' | 'spine';
}

export interface CategoryDefinition {
  /** Stable id, lower-case, e.g. 'basketball', 'teddy-bear'. */
  id: string;
  name: string;
  family: FamilyId;
  /** Classifier labels that mean this category (e.g. Quick, Draw! names). */
  labels?: string[];
  /** Settings for this category, applied to whichever method is used (only keys the method has). */
  params?: Record<string, number | string | boolean>;
  /** Suggested physical density, kg/m³ (applied by the planner). */
  densityKgPerM3?: number;
  /** Typical longest dimension in metres. Metadata for hosts; never applied automatically. */
  typicalSizeM?: number;
  anatomy?: AnatomyType;
  structure?: StructureId;
  /** Free-form suggestion for material/appearance (metadata). */
  material?: string;
}

const steps = (...m: (ConversionMethod | MethodStep)[]): MethodStep[] => m.map((x) => (typeof x === 'string' ? { method: x } : x));

export const FAMILIES: Record<FamilyId, FamilyDefinition> = {
  flat: { id: 'flat', label: 'Flat extrusion', chain: steps('extrude'), fillOutline: true },
  beveled: { id: 'beveled', label: 'Beveled extrusion', chain: steps('bevel', 'extrude'), fillOutline: true },
  sphere: { id: 'sphere', label: 'Sphere', chain: steps('sphere', 'ellipsoid', 'inflate', 'extrude'), fillOutline: true },
  ellipsoid: { id: 'ellipsoid', label: 'Ellipsoid', chain: steps('ellipsoid', 'inflate', 'extrude'), fillOutline: true },
  rotational: { id: 'rotational', label: 'Rotational solid', chain: steps('lathe', 'inflate', 'extrude'), fillOutline: true },
  container: {
    id: 'container', label: 'Hollow container', fillOutline: true, capability: 'hollow',
    chain: steps({ method: 'lathe', params: { hollow: true } }, { method: 'lathe', params: { hollow: false } }, 'inflate', 'extrude'),
  },
  organic: { id: 'organic', label: 'Organic inflation', chain: steps('inflate', 'bevel', 'extrude'), fillOutline: true },
  tube: { id: 'tube', label: 'Curved tube', chain: steps('tube', 'inflate', 'extrude'), fillOutline: true, capability: 'spine' },
};

const c = (id: string, name: string, family: FamilyId, extra: Partial<CategoryDefinition> = {}): CategoryDefinition =>
  ({ id, name, family, labels: [id], ...extra });

/**
 * Default categories. Labels are the Quick, Draw! names the bundled classifier knows; categories
 * without labels (egg, orange, bottle, bowl, vase, worm) can still be chosen by hand or passed in
 * by a host that recognises them itself.
 */
export const DEFAULT_CATEGORIES: CategoryDefinition[] = [
  // Round
  c('basketball', 'Basketball', 'sphere', { densityKgPerM3: 85, typicalSizeM: 0.24, material: 'rubber' }),
  c('soccer-ball', 'Soccer ball', 'sphere', { labels: ['soccer ball'], densityKgPerM3: 75, typicalSizeM: 0.22, material: 'leather' }),
  c('baseball', 'Baseball', 'sphere', { densityKgPerM3: 700, typicalSizeM: 0.074, material: 'leather' }),
  c('orange', 'Orange', 'sphere', { labels: [], densityKgPerM3: 900, typicalSizeM: 0.08, material: 'fruit', structure: 'fruit-top' }),
  c('blueberry', 'Blueberry', 'sphere', { densityKgPerM3: 1050, typicalSizeM: 0.012, material: 'fruit' }),
  c('smiley-face', 'Smiley face', 'sphere', { labels: ['smiley face'], densityKgPerM3: 300 }),
  c('sun', 'Sun', 'organic', { params: { thickness: 0.6 } }),
  // Oval
  c('egg', 'Egg', 'ellipsoid', { labels: [], params: { profile: 'drawn', axis: 'principal' }, densityKgPerM3: 1030, typicalSizeM: 0.06, material: 'shell' }),
  c('watermelon', 'Watermelon', 'ellipsoid', { params: { depthRatio: 0.95 }, densityKgPerM3: 960, typicalSizeM: 0.35, material: 'fruit' }),
  c('potato', 'Potato', 'ellipsoid', { params: { depthRatio: 0.75 }, densityKgPerM3: 1080, typicalSizeM: 0.1, material: 'vegetable' }),
  c('pear', 'Pear', 'ellipsoid', { params: { axis: 'vertical' }, densityKgPerM3: 1000, typicalSizeM: 0.1, material: 'fruit', structure: 'fruit-top' }),
  c('apple', 'Apple', 'ellipsoid', { params: { axis: 'vertical' }, densityKgPerM3: 850, typicalSizeM: 0.08, material: 'fruit', structure: 'fruit-top' }),
  c('onion', 'Onion', 'ellipsoid', { params: { axis: 'vertical' }, densityKgPerM3: 950, typicalSizeM: 0.08 }),
  c('carrot', 'Carrot', 'ellipsoid', { densityKgPerM3: 1030, typicalSizeM: 0.18, structure: 'root-top' }),
  c('hot-dog', 'Hot dog', 'ellipsoid', { labels: ['hot dog'], params: { depthRatio: 0.7 }, densityKgPerM3: 1000 }),
  c('lemon', 'Lemon', 'ellipsoid', { labels: [], densityKgPerM3: 950, typicalSizeM: 0.07 }),
  // Rotational
  c('bottle', 'Bottle', 'rotational', { labels: [], densityKgPerM3: 1000, typicalSizeM: 0.3, material: 'glass' }),
  c('vase', 'Vase', 'rotational', { labels: [], densityKgPerM3: 1200, typicalSizeM: 0.3, material: 'ceramic' }),
  c('light-bulb', 'Light bulb', 'rotational', { labels: ['light bulb'], densityKgPerM3: 300, material: 'glass' }),
  c('candle', 'Candle', 'rotational', { densityKgPerM3: 900, material: 'wax' }),
  c('ice-cream', 'Ice cream', 'rotational', { labels: ['ice cream'], densityKgPerM3: 600 }),
  c('cake', 'Cake', 'rotational', { densityKgPerM3: 500 }),
  c('mushroom', 'Mushroom', 'rotational', { densityKgPerM3: 900, structure: 'cap-stalk' }),
  c('hat', 'Hat', 'rotational', { densityKgPerM3: 200, material: 'felt' }),
  c('pencil', 'Pencil', 'rotational', { params: { axis: 'principal' }, densityKgPerM3: 600, typicalSizeM: 0.18, material: 'wood' }),
  c('crayon', 'Crayon', 'rotational', { params: { axis: 'principal' }, densityKgPerM3: 900, material: 'wax' }),
  c('marker', 'Marker', 'rotational', { params: { axis: 'principal' }, densityKgPerM3: 800, material: 'plastic' }),
  c('baseball-bat', 'Baseball bat', 'rotational', { labels: ['baseball bat'], params: { axis: 'principal' }, densityKgPerM3: 650, material: 'wood' }),
  c('dumbbell', 'Dumbbell', 'rotational', { params: { axis: 'principal' }, densityKgPerM3: 7800, material: 'steel' }),
  // Containers
  c('cup', 'Cup', 'container', { densityKgPerM3: 2300, typicalSizeM: 0.1, material: 'ceramic' }),
  c('mug', 'Mug', 'container', { densityKgPerM3: 2300, typicalSizeM: 0.1, material: 'ceramic' }),
  c('bowl', 'Bowl', 'container', { labels: [], densityKgPerM3: 2300, typicalSizeM: 0.16, material: 'ceramic' }),
  c('basket', 'Basket', 'container', { densityKgPerM3: 400, material: 'wicker' }),
  c('bucket', 'Bucket', 'container', { labels: [], densityKgPerM3: 950, material: 'plastic' }),
  // Long and flexible
  c('snake', 'Snake', 'tube', { densityKgPerM3: 1000, anatomy: 'serpentine' }),
  c('worm', 'Worm', 'tube', { labels: [], densityKgPerM3: 1000 }),
  c('banana', 'Banana', 'tube', { params: { depthRatio: 0.9 }, densityKgPerM3: 950, material: 'fruit' }),
  c('rainbow', 'Rainbow', 'tube', { params: { depthRatio: 0.5 }, densityKgPerM3: 100 }),
  c('rope', 'Rope', 'tube', { labels: [], densityKgPerM3: 600 }),
  // Organic (animals carry their future anatomy type)
  c('fish', 'Fish', 'organic', { params: { thickness: 0.55 }, anatomy: 'fish', densityKgPerM3: 1050 }),
  c('shark', 'Shark', 'organic', { params: { thickness: 0.55 }, anatomy: 'fish', densityKgPerM3: 1050 }),
  c('dolphin', 'Dolphin', 'organic', { params: { thickness: 0.6 }, anatomy: 'fish', densityKgPerM3: 1030 }),
  c('whale', 'Whale', 'organic', { params: { thickness: 0.6 }, anatomy: 'fish', densityKgPerM3: 1030 }),
  c('dog', 'Dog', 'organic', { params: { thickness: 0.6 }, anatomy: 'quadruped', densityKgPerM3: 1000 }),
  c('cat', 'Cat', 'organic', { params: { thickness: 0.6 }, anatomy: 'quadruped', densityKgPerM3: 1000 }),
  c('horse', 'Horse', 'organic', { params: { thickness: 0.55 }, anatomy: 'quadruped', densityKgPerM3: 1000 }),
  c('elephant', 'Elephant', 'organic', { params: { thickness: 0.65 }, anatomy: 'elephant', densityKgPerM3: 1000 }),
  c('cow', 'Cow', 'organic', { params: { thickness: 0.6 }, anatomy: 'quadruped', densityKgPerM3: 1000 }),
  c('pig', 'Pig', 'organic', { params: { thickness: 0.7 }, anatomy: 'quadruped', densityKgPerM3: 1000 }),
  c('sheep', 'Sheep', 'organic', { params: { thickness: 0.7 }, anatomy: 'quadruped', densityKgPerM3: 1000 }),
  c('lion', 'Lion', 'organic', { params: { thickness: 0.6 }, anatomy: 'quadruped', densityKgPerM3: 1000 }),
  c('tiger', 'Tiger', 'organic', { params: { thickness: 0.6 }, anatomy: 'quadruped', densityKgPerM3: 1000 }),
  c('bear', 'Bear', 'organic', { params: { thickness: 0.7 }, anatomy: 'quadruped', densityKgPerM3: 1000 }),
  c('rabbit', 'Rabbit', 'organic', { params: { thickness: 0.65 }, anatomy: 'quadruped', densityKgPerM3: 1000 }),
  c('mouse', 'Mouse', 'organic', { params: { thickness: 0.65 }, anatomy: 'quadruped', densityKgPerM3: 1000 }),
  c('giraffe', 'Giraffe', 'organic', { params: { thickness: 0.5 }, anatomy: 'quadruped', densityKgPerM3: 1000 }),
  c('zebra', 'Zebra', 'organic', { params: { thickness: 0.55 }, anatomy: 'quadruped', densityKgPerM3: 1000 }),
  c('bird', 'Bird', 'organic', { params: { thickness: 0.6 }, anatomy: 'bird', densityKgPerM3: 600 }),
  c('duck', 'Duck', 'organic', { params: { thickness: 0.65 }, anatomy: 'bird', densityKgPerM3: 600 }),
  c('owl', 'Owl', 'organic', { params: { thickness: 0.7 }, anatomy: 'bird', densityKgPerM3: 600 }),
  c('butterfly', 'Butterfly', 'organic', { params: { thickness: 0.25 }, anatomy: 'insect', densityKgPerM3: 300 }),
  c('spider', 'Spider', 'organic', { params: { thickness: 0.6 }, anatomy: 'insect', densityKgPerM3: 1000 }),
  c('crab', 'Crab', 'organic', { params: { thickness: 0.5 }, anatomy: 'insect', densityKgPerM3: 1000 }),
  c('octopus', 'Octopus', 'organic', { params: { thickness: 0.6 }, anatomy: 'insect', densityKgPerM3: 1040 }),
  c('teddy-bear', 'Teddy bear', 'organic', { labels: ['teddy-bear'], params: { thickness: 0.75 }, densityKgPerM3: 150, material: 'plush' }),
  c('cloud', 'Cloud', 'organic', { params: { thickness: 0.7 }, densityKgPerM3: 5 }),
  c('snowman', 'Snowman', 'organic', { params: { thickness: 0.9 }, densityKgPerM3: 400, structure: 'stacked-round' }),
  c('strawberry', 'Strawberry', 'organic', { params: { thickness: 0.8 }, densityKgPerM3: 950, structure: 'fruit-top' }),
  c('grapes', 'Grapes', 'organic', { params: { thickness: 0.7 }, densityKgPerM3: 1000 }),
  c('broccoli', 'Broccoli', 'organic', { params: { thickness: 0.7 }, densityKgPerM3: 600 }),
  c('bread', 'Bread', 'organic', { params: { thickness: 0.7 }, densityKgPerM3: 250 }),
  c('donut', 'Donut', 'organic', { params: { thickness: 0.9 }, densityKgPerM3: 400 }),
  c('leaf', 'Leaf', 'organic', { params: { thickness: 0.2 }, densityKgPerM3: 600 }),
  c('person', 'Person', 'organic', { labels: [], params: { thickness: 0.5 }, anatomy: 'upright', densityKgPerM3: 1000 }),
  // Manufactured, mostly flat
  c('book', 'Book', 'beveled', { params: { depth: 0.05, bevelSize: 0.006 }, densityKgPerM3: 700, material: 'paper' }),
  c('eraser', 'Eraser', 'beveled', { params: { depth: 0.04, bevelSize: 0.008 }, densityKgPerM3: 1200, material: 'rubber' }),
  c('cell-phone', 'Cell phone', 'beveled', { labels: ['cell phone'], params: { depth: 0.02, bevelSize: 0.005 }, densityKgPerM3: 2000 }),
  c('laptop', 'Laptop', 'beveled', { params: { depth: 0.03, bevelSize: 0.005 }, densityKgPerM3: 1500 }),
  c('calendar', 'Calendar', 'beveled', { params: { depth: 0.02, bevelSize: 0.004 }, densityKgPerM3: 700 }),
  c('cookie', 'Cookie', 'beveled', { params: { depth: 0.025, bevelSize: 0.01 }, densityKgPerM3: 600 }),
  c('pizza', 'Pizza', 'beveled', { params: { depth: 0.025, bevelSize: 0.008 }, densityKgPerM3: 600 }),
  c('star', 'Star', 'beveled', { params: { depth: 0.06, bevelSize: 0.015 }, densityKgPerM3: 500 }),
  c('house', 'House', 'beveled', { params: { depth: 0.2, bevelSize: 0.01 }, densityKgPerM3: 500 }),
  c('key', 'Key', 'flat', { params: { depth: 0.01 }, densityKgPerM3: 8500, material: 'brass' }),
  c('scissors', 'Scissors', 'flat', { params: { depth: 0.01 }, densityKgPerM3: 7800, material: 'steel' }),
  c('ruler', 'Ruler', 'flat', { labels: [], params: { depth: 0.006 }, densityKgPerM3: 1200, material: 'plastic' }),
  c('sign', 'Sign', 'flat', { labels: [], params: { depth: 0.02 }, densityKgPerM3: 700 }),
  c('snowflake', 'Snowflake', 'flat', { params: { depth: 0.02 }, densityKgPerM3: 300 }),
];

export interface CategoryRegistry {
  version: number;
  categories: Map<string, CategoryDefinition>;
  /** classifier label -> category id */
  labels: Map<string, string>;
}

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

/** Returns problems with a definition (empty = valid). */
export function validateCategory(d: unknown): string[] {
  const out: string[] = [];
  if (!d || typeof d !== 'object') return ['definition is not an object'];
  const x = d as Record<string, unknown>;
  if (typeof x.id !== 'string' || !ID_RE.test(x.id)) out.push('id must be lower-case letters, digits and dashes');
  if (typeof x.name !== 'string' || !x.name) out.push('name is missing');
  if (typeof x.family !== 'string' || !(x.family in FAMILIES)) out.push(`family must be one of ${Object.keys(FAMILIES).join(', ')}`);
  if (x.labels !== undefined && (!Array.isArray(x.labels) || x.labels.some((l) => typeof l !== 'string'))) out.push('labels must be strings');
  if (x.params !== undefined) {
    if (typeof x.params !== 'object' || x.params === null) out.push('params must be an object');
    else for (const [k, v] of Object.entries(x.params)) if (!['number', 'string', 'boolean'].includes(typeof v) || (typeof v === 'number' && !Number.isFinite(v))) out.push(`params.${k} is invalid`);
  }
  if (x.densityKgPerM3 !== undefined && !(typeof x.densityKgPerM3 === 'number' && x.densityKgPerM3 > 0)) out.push('densityKgPerM3 must be > 0');
  if (x.structure !== undefined && !['fruit-top', 'root-top', 'cap-stalk', 'stacked-round'].includes(String(x.structure))) out.push('structure is invalid');
  return out;
}

/** A registry with the defaults plus `extra` definitions (same id = override). Invalid extras are skipped. */
export function createRegistry(extra: CategoryDefinition[] = []): CategoryRegistry {
  const reg: CategoryRegistry = { version: REGISTRY_VERSION, categories: new Map(), labels: new Map() };
  for (const d of DEFAULT_CATEGORIES) registerCategory(reg, d);
  for (const d of extra) registerCategory(reg, d);
  return reg;
}

/** Adds or replaces a category. Returns the validation problems (nothing is registered when there are any). */
export function registerCategory(reg: CategoryRegistry, d: CategoryDefinition): string[] {
  const problems = validateCategory(d);
  if (problems.length) return problems;
  const old = reg.categories.get(d.id);
  if (old) for (const l of old.labels ?? []) if (reg.labels.get(l) === d.id) reg.labels.delete(l);
  reg.categories.set(d.id, d);
  for (const l of d.labels ?? []) reg.labels.set(l, d.id);
  return [];
}

export function categoryForLabel(reg: CategoryRegistry, label: string): CategoryDefinition | null {
  const id = reg.labels.get(label);
  return id ? reg.categories.get(id) ?? null : null;
}
