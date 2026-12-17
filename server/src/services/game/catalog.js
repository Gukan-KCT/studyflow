/**
 * Cosmetic items. Prices are in coins earned by studying; nothing can be bought
 * with money and no item changes how much XP is earned.
 */
export const SLOTS = {
  species: { label: 'Tree species', fallback: 'oak' },
  background: { label: 'Backgrounds', fallback: 'meadow' },
  season: { label: 'Seasons', fallback: 'summer' },
  decoration: { label: 'Decorations', fallback: 'none' },
  effect: { label: 'Visual effects', fallback: 'none' },
  accessory: { label: 'Companion accessories', fallback: 'none' },
};

const item = (slot, id, name, price = 0, minLevel = 1) => ({ key: `${slot}:${id}`, slot, id, name, price, minLevel });

export const ITEMS = [
  item('species', 'oak', 'Oak'),
  item('species', 'maple', 'Maple', 80),
  item('species', 'cherry', 'Cherry blossom', 120),
  item('species', 'pine', 'Pine', 120),
  item('species', 'golden', 'Golden ginkgo', 300, 8),

  item('background', 'meadow', 'Meadow'),
  item('background', 'lake', 'Lakeside', 60),
  item('background', 'mountains', 'Mountains', 90),
  item('background', 'night', 'Starry night', 120, 3),

  item('season', 'summer', 'Summer'),
  item('season', 'spring', 'Spring', 50),
  item('season', 'autumn', 'Autumn', 50),
  item('season', 'winter', 'Winter', 50),

  item('decoration', 'none', 'None'),
  item('decoration', 'mushrooms', 'Mushrooms', 30),
  item('decoration', 'lanterns', 'Lanterns', 60),
  item('decoration', 'swing', 'Swing', 80),
  item('decoration', 'birdhouse', 'Birdhouse', 80),

  item('effect', 'none', 'None'),
  item('effect', 'fireflies', 'Fireflies', 90),
  item('effect', 'petals', 'Falling petals', 90),
  item('effect', 'aurora', 'Aurora', 220, 6),

  item('accessory', 'none', 'None'),
  item('accessory', 'scarf', 'Scarf', 40),
  item('accessory', 'glasses', 'Glasses', 50),
  item('accessory', 'hat', 'Explorer hat', 70),
  item('accessory', 'crown', 'Crown', 250, 10),
];

export const ITEM_BY_KEY = new Map(ITEMS.map((i) => [i.key, i]));

/** Equipped item id per slot, with free defaults filled in. */
export function resolveEquipped(equipped) {
  const out = {};
  for (const [slot, { fallback }] of Object.entries(SLOTS)) {
    const id = equipped?.[slot];
    out[slot] = ITEM_BY_KEY.has(`${slot}:${id}`) ? id : fallback;
  }
  return out;
}

export const AVATARS = ['leaf', 'flower', 'star', 'moon', 'sun', 'book', 'rocket', 'cat', 'bird', 'mountain'];

const COMPANION_FORMS = [
  { key: 'bud', name: 'Bud', level: 1 },
  { key: 'sprite', name: 'Leaf sprite', level: 3 },
  { key: 'guardian', name: 'Grove guardian', level: 7 },
  { key: 'elder', name: 'Elder spirit', level: 12 },
];

export function companionFor(level) {
  const index = COMPANION_FORMS.reduce((best, f, i) => (level >= f.level ? i : best), 0);
  return { form: COMPANION_FORMS[index].key, formName: COMPANION_FORMS[index].name, index, next: COMPANION_FORMS[index + 1] ?? null };
}
