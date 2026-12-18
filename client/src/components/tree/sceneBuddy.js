/*
 * What the character inside the My Tree scene does and says. Pure functions,
 * so they can be tested on their own. Everything it celebrates comes from a
 * real change between two overviews from the server; the encouraging lines
 * are stored here, so no AI call is ever made for them.
 */

export const GREETING = 'Hey! Ready to grow together?';

/**
 * Lines for quiet moments. `when` keeps a line from claiming progress that
 * has not happened yet.
 */
export const IDLE_LINES = [
  { text: 'Small steps lead to big achievements!' },
  { text: 'Keep going! You’ve got this!' },
  { text: 'You’re doing amazing!', when: (o) => o.growth.tasksCompleted > 0 || o.profile.xp > 0 },
  { text: 'Let’s complete one more task!', when: (o) => o.growth.tasksCompleted > 0 },
  { text: 'Look how much we’ve grown!', when: (o) => o.tree.index > 0 || o.tree.reached > 0 },
  { text: 'Your hard work is paying off!', when: (o) => o.growth.tasksCompleted > 0 },
];

/** Small moves for quiet moments: a side-to-side dance, a wave, a hop or a spin. */
export const IDLE_MOVES = ['dance', 'wave', 'hop', 'spin'];

/** How the character reacts to each kind of real event, most important first. */
const REACTION = {
  stage: { priority: 6, action: 'jump', mood: 'joy' },
  goal: { priority: 5, action: 'celebrate', mood: 'joy' },
  achievement: { priority: 4, action: 'celebrate', mood: 'joy' },
  milestone: { priority: 3, action: 'jump', mood: 'excited' },
  quest: { priority: 3, action: 'cheer', mood: 'joy' },
  level: { priority: 3, action: 'cheer', mood: 'excited' },
  task: { priority: 2, action: 'dance', mood: 'joy' },
};

/** Every move the scene character can make, so tests can check each one ends at home. */
export const SCENE_MOVES = [...new Set(['wave', ...IDLE_MOVES, ...Object.values(REACTION).map((r) => r.action)])];

const missionsOf = (o) => [...o.missions.daily, ...o.missions.weekly, ...(o.missions.boss ? [o.missions.boss] : [])];

/**
 * The events between two overviews, most important first. Without an earlier
 * overview there is nothing to compare, so nothing is celebrated.
 */
export function sceneEvents(before, after) {
  if (!before || !after || before === after) return [];
  const events = [];
  if (after.tree.index > before.tree.index) {
    events.push({ kind: 'stage', text: `We grew into a ${after.tree.name.toLowerCase()}! Look how much we’ve grown!` });
  } else if (after.tree.reached > before.tree.reached) {
    events.push({ kind: 'milestone', text: 'New growth milestone! Look how much we’ve grown!' });
  }
  const goal = (o) => o.growth.dailyGoal;
  if (goal(after) && goal(before) && goal(after).done >= goal(after).target && goal(before).done < goal(before).target) {
    events.push({ kind: 'goal', text: 'Daily goal done! Victory dance!' });
  }
  const had = new Set(before.achievements.filter((a) => a.earnedAt).map((a) => a.key));
  for (const a of after.achievements) {
    if (a.earnedAt && !had.has(a.key)) events.push({ kind: 'achievement', text: `Achievement unlocked: ${a.name}!` });
  }
  const done = new Set(missionsOf(before).filter((m) => m.status === 'COMPLETED').map((m) => m.id));
  if (missionsOf(after).some((m) => m.status === 'COMPLETED' && !done.has(m.id))) {
    events.push({ kind: 'quest', text: 'Quest complete! Your hard work is paying off!' });
  }
  if (after.level.level > before.level.level) events.push({ kind: 'level', text: `Level ${after.level.level}! You’re doing amazing!` });
  const finished = after.growth.tasksCompleted - before.growth.tasksCompleted;
  if (finished > 0) events.push({ kind: 'task', text: finished > 1 ? `${finished} tasks done! You’re doing amazing!` : 'Task done! You’re doing amazing!' });
  return events
    .map((e) => ({ ...e, ...REACTION[e.kind] }))
    .sort((a, b) => b.priority - a.priority);
}

/** At most two reactions for one change, so a big day never turns into a long show. */
export const reactionsFor = (events) => events.slice(0, 2);

/** The quiet-moment lines that are true for this student right now. */
export const idleLinesFor = (overview) => IDLE_LINES.filter((l) => !l.when || l.when(overview)).map((l) => l.text);
