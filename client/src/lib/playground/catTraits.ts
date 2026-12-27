/**
 * Original procedural cat trait generator for the MewVoice Cat Playground.
 * All palettes, markings, ears, eyes, tails, and accessories are 100% original
 * vector art — no game assets are used.
 */

export interface CatCoatPalette {
  id: string;
  label: string;
  body: string;
  belly: string;
  pattern: string;
  secondary?: string;
  earInner: string;
  nose: string;
  outline: string;
}

export type CatPattern = 'solid' | 'tabby' | 'tuxedo' | 'spots' | 'calico';
export type CatEarStyle = 'pointy' | 'folded' | 'tufted' | 'notched';
export type CatEyeStyle = 'round' | 'sleepy' | 'wide' | 'heterochromia';
export type CatAccessory = 'none' | 'collar' | 'bowtie' | 'bandana' | 'crown';
export type CatTailStyle = 'curled' | 'fluffy' | 'swishy';

export interface CatTraits {
  name: string;
  coat: CatCoatPalette;
  pattern: CatPattern;
  ears: CatEarStyle;
  eyeStyle: CatEyeStyle;
  eyeColor: string;
  eyeColorRight: string;
  accessory: CatAccessory;
  tailStyle: CatTailStyle;
  chonk: number;
}

export const CAT_COATS: readonly CatCoatPalette[] = [
  {
    id: 'ginger',
    label: 'Ginger',
    body: '#D9864B',
    belly: '#F4DEC6',
    pattern: '#A65424',
    earInner: '#E7A79B',
    nose: '#C86F66',
    outline: '#221C18',
  },
  {
    id: 'tuxedo',
    label: 'Tuxedo',
    body: '#3C3937',
    belly: '#EFEAE2',
    pattern: '#272422',
    earInner: '#D49E99',
    nose: '#D98B8B',
    outline: '#161311',
  },
  {
    id: 'calico',
    label: 'Calico',
    body: '#F2E7D8',
    belly: '#FBF5EC',
    pattern: '#CF7438',
    secondary: '#433D39',
    earInner: '#E8A8A0',
    nose: '#D67B75',
    outline: '#231D19',
  },
  {
    id: 'charcoal',
    label: 'Charcoal',
    body: '#5A585B',
    belly: '#8F8B8E',
    pattern: '#3B393C',
    earInner: '#B88A8C',
    nose: '#3C3536',
    outline: '#181617',
  },
  {
    id: 'cream',
    label: 'Cream Puff',
    body: '#E8D5B7',
    belly: '#F7EFE1',
    pattern: '#C2A378',
    earInner: '#E9ABA4',
    nose: '#D98882',
    outline: '#2A221C',
  },
  {
    id: 'lilac',
    label: 'Lilac Grey',
    body: '#9E96A3',
    belly: '#DCD5E0',
    pattern: '#72697A',
    earInner: '#D7A5B0',
    nose: '#8A6774',
    outline: '#211C24',
  },
  {
    id: 'cinnamon',
    label: 'Cinnamon',
    body: '#9E6245',
    belly: '#DBBDA5',
    pattern: '#6D3B25',
    earInner: '#D79A8F',
    nose: '#7A463B',
    outline: '#221612',
  },
  {
    id: 'sage-tabby',
    label: 'Mossy Tabby',
    body: '#8B947E',
    belly: '#D8DEC9',
    pattern: '#5A634E',
    earInner: '#D9A79F',
    nose: '#755B57',
    outline: '#1E211B',
  },
] as const;

export const CAT_PATTERNS: readonly CatPattern[] = ['solid', 'tabby', 'tuxedo', 'spots', 'calico'];
export const CAT_EARS: readonly CatEarStyle[] = ['pointy', 'folded', 'tufted', 'notched'];
export const CAT_EYE_STYLES: readonly CatEyeStyle[] = ['round', 'sleepy', 'wide', 'heterochromia'];
export const CAT_ACCESSORIES: readonly CatAccessory[] = ['none', 'collar', 'bowtie', 'bandana', 'crown'];
export const CAT_TAILS: readonly CatTailStyle[] = ['curled', 'fluffy', 'swishy'];

const EYE_COLORS = ['#E2B246', '#72B368', '#6FA9D6', '#D47B47', '#9EC26E', '#C98EC2'] as const;

const CAT_NAMES = [
  'Biscuit',
  'Noodle',
  'Gravy',
  'Mochi',
  'Pickle',
  'Toaster',
  'Sardine',
  'Waffles',
  'Barnaby',
  'Sprout',
  'Crumbs',
  'Turnip',
  'Pebble',
  'Nugget',
  'Clover',
  'Bramble',
  'Anchovy',
  'Mittens',
  'Cheddar',
  'Gizmo',
] as const;

/** Simple deterministic PRNG (Mulberry32) so pack-seeded cats are consistent. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashSeed(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function pick<T>(items: readonly T[], rand: () => number): T {
  const index = Math.min(items.length - 1, Math.floor(rand() * items.length));
  return items[index];
}

export function generateCatTraits(seedInput?: string | number): CatTraits {
  const seed =
    typeof seedInput === 'number'
      ? seedInput
      : typeof seedInput === 'string' && seedInput.length > 0
        ? hashSeed(seedInput)
        : Math.floor(Math.random() * 0xffffffff);
  const rand = mulberry32(seed);

  const coat = pick(CAT_COATS, rand);
  const pattern: CatPattern =
    coat.id === 'calico'
      ? 'calico'
      : coat.id === 'tuxedo'
        ? rand() < 0.7
          ? 'tuxedo'
          : pick(CAT_PATTERNS, rand)
        : pick(CAT_PATTERNS, rand);

  const eyeStyle = pick(CAT_EYE_STYLES, rand);
  const eyeColor = pick(EYE_COLORS, rand);
  let eyeColorRight = eyeColor;
  if (eyeStyle === 'heterochromia') {
    const others = EYE_COLORS.filter((c) => c !== eyeColor);
    eyeColorRight = pick(others, rand);
  }

  // Bias toward none/collar/bowtie slightly so crowns feel special
  const accRoll = rand();
  const accessory: CatAccessory =
    accRoll < 0.35
      ? 'none'
      : accRoll < 0.58
        ? 'collar'
        : accRoll < 0.76
          ? 'bowtie'
          : accRoll < 0.9
            ? 'bandana'
            : 'crown';

  const chonk = 0.94 + rand() * 0.14;

  return {
    name: pick(CAT_NAMES, rand),
    coat,
    pattern,
    ears: pick(CAT_EARS, rand),
    eyeStyle,
    eyeColor,
    eyeColorRight,
    accessory,
    tailStyle: pick(CAT_TAILS, rand),
    chonk: Number(chonk.toFixed(3)),
  };
}

export function cycleCatCoat(traits: CatTraits): CatTraits {
  const idx = CAT_COATS.findIndex((c) => c.id === traits.coat.id);
  const nextCoat = CAT_COATS[(idx + 1) % CAT_COATS.length];
  return {
    ...traits,
    coat: nextCoat,
    pattern: nextCoat.id === 'calico' ? 'calico' : traits.pattern,
  };
}

export function cycleCatAccessory(traits: CatTraits): CatTraits {
  const idx = CAT_ACCESSORIES.indexOf(traits.accessory);
  return {
    ...traits,
    accessory: CAT_ACCESSORIES[(idx + 1) % CAT_ACCESSORIES.length],
  };
}
