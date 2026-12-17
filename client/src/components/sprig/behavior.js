/* What Sprig does and when. Pure functions, so the rules can be tested without a screen. */

/** How long each action plays, in ms. The CSS reads the same number. */
export const ACTION_MS = {
  jump: 900, spin: 950, wave: 1900, wobble: 1000, stretch: 1900, look: 2400, hop: 700,
  point: 4200, cheer: 2000, celebrate: 2900, evolve: 3400,
};

/** Reactions to real events. A higher priority goes first when several wait. */
export const REACTIONS = {
  evolve: { priority: 6, action: 'evolve', mood: 'joy', burst: 'leaf' },
  achievement: { priority: 5, action: 'celebrate', mood: 'joy', burst: 'confetti' },
  milestone: { priority: 4, action: 'celebrate', mood: 'excited', burst: 'star' },
  quiz: { priority: 3, action: 'cheer', mood: 'excited', burst: 'star', lines: ['Quiz finished! That took focus.', 'You did it! On to the next one.', 'Quiz done. I was cheering for you!'] },
  task: { priority: 3, action: 'cheer', mood: 'joy', burst: 'confetti', lines: ['Done! Nice work.', 'Ticked off. Well done!', 'One less thing to do!', 'Yes! You finished it.'] },
  xp: { priority: 2, action: 'jump', mood: 'excited', burst: 'star' },
  free: { priority: 1, action: 'stretch', mood: 'relaxed', lines: ['Nothing left on your list. Time to relax!', 'All done. Enjoy the break!'] },
  study: { priority: 1, action: 'wave', mood: 'happy', lines: ['Ready to study? I’m right here.', 'Let’s learn something together!', 'Good place to be. Let’s go!'] },
  hello: { priority: 1, action: 'wave', mood: 'happy', lines: ['Hi! Good to see you.', 'Hello again!', 'Hey! Let’s grow a little today.'] },
};

const NEWS_KIND = { stage: 'evolve', level: 'evolve', ach: 'achievement', milestone: 'milestone', mission: 'xp', growth: 'xp', xp: 'xp' };

/** Turn the good news between two overviews into reactions, at most one of each kind. */
export function reactionsFor(news, formChangedTo) {
  const out = new Map();
  for (const n of news) {
    const kind = NEWS_KIND[n.id.slice(0, n.id.indexOf('-'))];
    if (kind && !out.has(kind)) out.set(kind, { kind, text: n.title });
  }
  if (formChangedTo) out.set('evolve', { kind: 'evolve', text: `I grew into a ${formChangedTo.toLowerCase()}!` });
  return [...out.values()];
}

/** Tasks that went from open to done between two lists. Nothing on the first look. */
export function finishedTasks(before, after) {
  if (!before || !after) return [];
  const open = new Set(before.filter((t) => t.status === 'PENDING').map((t) => t.id));
  return after.filter((t) => t.status === 'COMPLETED' && open.has(t.id));
}

export const NAP_AFTER = 60_000;
export function moodFor({ idleMs = 0, tasks }) {
  if (idleMs >= NAP_AFTER) return 'sleepy';
  if (tasks && !tasks.some((t) => t.status === 'PENDING')) return 'relaxed';
  return 'happy';
}

/** Pages where the student reads or answers: Sprig greets, then keeps to the edges. */
export const isStudyPage = (path) => path === '/review' || /^\/(library|documents)\/[^/]+/.test(path);
/** On the tree itself Sprig is already drawn in the scene, so there is never a second one. */
export const isHome = (path, search) => path === '/tree' && ['tree', null].includes(new URLSearchParams(search).get('tab'));

const pick = (list, rng) => list[Math.min(list.length - 1, Math.floor(rng() * list.length))];
/** A random entry that differs from the last one, so nothing repeats back to back. */
export const pickOther = (list, last, rng) => pick(list.length > 1 ? list.filter((x) => x !== last) : list, rng);

/** What to do next: fly to a card, peek from an edge, play on the spot or point something out. */
export function nextMove({ last, study, canGuide, rng }) {
  if (canGuide && last !== 'guide' && rng() < 0.3) return 'guide';
  const options = study ? ['edge', 'play', 'edge'] : ['card', 'card', 'edge', 'play'];
  return pickOther(options, last, rng);
}
export const PLAY = ['jump', 'spin', 'wave', 'wobble', 'look', 'hop'];
export const CALM = ['look', 'stretch', 'wobble'];

/** Pause before the next move. Uneven on purpose, longer where the student is concentrating. */
export const pauseFor = ({ study, rng }) => (study ? 22_000 + rng() * 22_000 : 7_000 + rng() * 11_000);

export const flightMs = (distance) => Math.round(Math.min(2600, 700 + distance * 1.9));

export const clampTo = ({ x, y }, { w, h }, size) => ({
  x: Math.max(0, Math.min(x, Math.max(0, w - size))),
  y: Math.max(0, Math.min(y, Math.max(0, h - size))),
});

/** A peeking place: part of Sprig stays behind the edge, leaning into view. */
export function edgeSpot(side, { w, h }, size, rng) {
  const along = (length) => size + rng() * Math.max(0, length - size * 3);
  if (side === 'left') return { x: -size * 0.36, y: along(h), tilt: 16 };
  if (side === 'bottom') return { x: along(w), y: h - size * 0.62, tilt: 0 };
  return { x: w - size * 0.64, y: along(h), tilt: -16 };
}

const DAY = 86_400_000;
/** Things worth pointing at, most useful first. `find` returns the element on the page, if it is there. */
export function guidesFor({ dueCount, tasks }, root, now = Date.now()) {
  const list = [];
  const open = (tasks ?? []).filter((t) => t.status === 'PENDING');
  const row = (task) => [...root.querySelectorAll('[role="checkbox"]')].find((el) => el.getAttribute('aria-label')?.includes(`“${task.title}”`))?.closest('li');
  const urgent = open.filter((t) => t.dueAt && new Date(t.dueAt) - now < DAY).sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt))[0];
  if (urgent) list.push({ key: `due-${urgent.id}`, text: new Date(urgent.dueAt) < now ? 'This one is overdue. Shall we start here?' : 'This one is due soon.', find: () => row(urgent) });
  if (dueCount > 0) list.push({ key: 'cards', text: dueCount === 1 ? '1 card is ready to review' : `${dueCount} cards are ready to review`, find: () => root.querySelector('a[href="/review"]') });
  const high = open.find((t) => t.priority === 'HIGH' && t !== urgent);
  if (high) list.push({ key: `high-${high.id}`, text: 'You marked this one as important.', find: () => row(high) });
  return list;
}
