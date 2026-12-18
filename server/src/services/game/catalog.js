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
  accessory: { label: 'Companion accessories', fallback: 'none', companion: true },
  outfit: { label: 'Companion outfits', fallback: 'student', companion: true },
  hair: { label: 'Companion colours', fallback: 'blue', companion: true },
};

const item = (slot, id, name, price = 0, minLevel = 1) => ({ key: `${slot}:${id}`, slot, id, name, price, minLevel });

/**
 * A look for the companion. It is unlocked one of three ways, all from systems
 * that already exist: bought with coins (`price`), reached by level
 * (`minLevel`, free), or earned with an achievement (`achievement`, free).
 * `section` groups outfits in the wardrobe: everyday 'variants' or
 * 'special' ones. `window` ({ from, to } ISO dates) can limit when an item is
 * on sale for future events; owned items are always kept. None has one yet.
 */
const look = (slot, id, name, { description, section = null, price = 0, minLevel = 1, achievement = null, window = null }) => ({
  ...item(slot, id, name, price, minLevel), description, section, achievement, window,
});

export const ITEMS = [
  item('species', 'oak', 'Oak'),
  item('species', 'maple', 'Maple', 80),
  item('species', 'cherry', 'Cherry Blossom', 120),
  item('species', 'pine', 'Pine', 120),
  item('species', 'golden', 'Golden Ginkgo', 300, 8),

  item('background', 'meadow', 'Meadow'),
  item('background', 'lake', 'Lakeside', 60),
  item('background', 'mountains', 'Mountains', 90),
  item('background', 'night', 'Starry Night', 120, 3),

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
  item('effect', 'petals', 'Falling Petals', 90),
  item('effect', 'aurora', 'Aurora', 220, 6),

  look('accessory', 'none', 'None', { description: 'Just the outfit.' }),
  look('accessory', 'scarf', 'Scarf', { price: 40, description: 'A cosy red scarf.' }),
  look('accessory', 'glasses', 'Glasses', { price: 50, description: 'Round study glasses.' }),
  look('accessory', 'hat', 'Explorer Hat', { price: 70, description: 'A brown hat for curious minds.' }),
  look('accessory', 'crown', 'Crown', { price: 250, minLevel: 10, description: 'A golden crown with gems.' }),

  look('outfit', 'student', 'Student', { section: 'variants', description: 'White shirt with blue accents and dark trousers.' }),
  look('outfit', 'scholar', 'Scholar', { section: 'variants', minLevel: 2, description: 'The student look with round study glasses.' }),
  look('outfit', 'hoodie', 'Hoodie', { section: 'variants', price: 40, description: 'A comfy dark hoodie for casual study days.' }),
  look('outfit', 'labcoat', 'Lab Coat', { section: 'variants', price: 60, description: 'A white lab coat over a blue shirt, ready for research.' }),
  look('outfit', 'jacket', 'Jacket', { section: 'variants', price: 60, minLevel: 3, description: 'A modern blue jacket over a white tee.' }),
  look('outfit', 'uniform', 'Uniform', { section: 'variants', price: 80, minLevel: 3, description: 'A neat dark blazer with a tie.' }),
  look('outfit', 'wizard', 'Wizard', { section: 'variants', price: 120, minLevel: 5, description: 'A starry hat and robe for magical study sessions.' }),
  look('outfit', 'headphones', 'Headphones', { section: 'variants', price: 90, minLevel: 4, description: 'Blue headphones for deep focus.' }),
  look('outfit', 'backpack', 'Backpack', { section: 'variants', price: 50, minLevel: 2, description: 'A trusty backpack for every new topic.' }),
  look('outfit', 'graduation', 'Graduation', { section: 'special', achievement: 'perfect-score', description: 'Cap and gown with a gold tassel.' }),
  look('outfit', 'night', 'Night Mode', { section: 'special', achievement: 'seven-day-streak', description: 'Midnight blues with a soft glow.' }),
  look('outfit', 'festival', 'Festival', { section: 'special', price: 150, description: 'Festive colours, a red scarf and confetti.' }),
  look('outfit', 'limited', 'Limited Edition', { section: 'special', achievement: 'challenge-champion', description: 'A golden crown that sparkles. Earned, never sold.' }),

  look('hair', 'blue', 'Blue', { description: 'Navy hair with blue accents.' }),
  look('hair', 'brown', 'Brown', { description: 'Warm brown hair with amber accents.' }),
  look('hair', 'teal', 'Teal', { minLevel: 2, description: 'Deep teal hair with teal accents.' }),
  look('hair', 'purple', 'Purple', { minLevel: 3, description: 'Violet hair with purple accents.' }),
  look('hair', 'red', 'Red', { minLevel: 4, description: 'Crimson hair with red accents.' }),
  look('hair', 'white', 'White', { minLevel: 6, description: 'Snowy hair with golden accents.' }),
];

export const ITEM_BY_KEY = new Map(ITEMS.map((i) => [i.key, i]));

/** Whether an item can be bought right now (only items with a `window` are ever off sale). */
export function onSale(item, now = new Date()) {
  if (!item.window) return true;
  const t = now.getTime();
  return (!item.window.from || t >= Date.parse(item.window.from)) && (!item.window.to || t < Date.parse(item.window.to));
}

/**
 * Whether the student has an item: bought, or free and unlocked by level and
 * achievement. Levels and achievements never go down, so nothing is lost.
 */
export function ownsItem(item, { level, bought, earned }) {
  if (bought.has(item.key)) return true;
  if (item.price > 0) return false;
  return level >= item.minLevel && (!item.achievement || earned.has(item.achievement));
}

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
