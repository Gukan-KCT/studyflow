import { describe, it, expect } from 'vitest';
import {
  MILESTONES, TREE_STAGES, addDays, computeStreaks, dayKeyOf, focusXp, isValidTimezone, levelFor, monthStart, quizXp, treeFor, weekStart, xpForLevel,
} from '../src/services/game/rules.js';
import { DAILY_GOAL, TASK_GROWTH, manualBase, priceTask, titleKey } from '../src/services/game/growth.js';
import { reviewEvents, taskEvent } from '../src/services/game/activity.js';
import { pickMissions } from '../src/services/game/missions.js';
import { rank, rankingScore } from '../src/services/game/leaderboard.js';
import { taskUrgency } from '../src/services/game/coach.js';
import { ITEMS, SLOTS, onSale, ownsItem, resolveEquipped } from '../src/services/game/catalog.js';
import { ACHIEVEMENTS } from '../src/services/game/achievements.js';

describe('game rules', () => {
  it('computes levels exactly at their boundaries', () => {
    expect(levelFor(0)).toMatchObject({ level: 1, into: 0, needed: 100 });
    for (let l = 2; l <= 60; l++) {
      expect(levelFor(xpForLevel(l)).level).toBe(l);
      expect(levelFor(xpForLevel(l) - 1).level).toBe(l - 1);
    }
  });

  const ready = { hard: 1000, days: 1000 };

  it('splits every stage into milestones that get more expensive', () => {
    expect(TREE_STAGES.map((st) => treeFor(st.xp, ready).name)).toEqual(['Seed', 'Sprout', 'Small plant', 'Young tree', 'Growing tree', 'Mature tree', 'Fully developed tree']);
    let previous = null;
    const sizes = [];
    for (let xp = 0; xp <= 5060; xp++) {
      const t = treeFor(xp, ready);
      if (previous) {
        expect(t.reached - previous.reached).toBeGreaterThanOrEqual(0);
        expect(t.reached - previous.reached).toBeLessThanOrEqual(1); // never skips one
        if (t.reached > previous.reached) expect(previous.milestone.remaining).toBe(1);
      }
      if (t.milestone && sizes.at(-1) !== t.milestone.needed) sizes.push(t.milestone.needed);
      previous = t;
    }
    expect(previous).toMatchObject({ stage: 'full', reached: MILESTONES, next: null, milestone: null });
    expect(sizes).toEqual([20, 40, 60, 90, 130, 200]);
  });

  it('holds the tree just before a stage until its other conditions are met', () => {
    const held = treeFor(5060, { hard: 4, days: 30 });
    expect(held).toMatchObject({ stage: 'young', waiting: true, reached: 15, milestone: { remaining: 0 } });
    expect(held.next.needs).toEqual([{ key: 'hard', need: 5, have: 4 }, { key: 'days', need: 12, have: 12 }]);
    expect(treeFor(5060, { hard: 5, days: 30 }).stage).toBe('growing');
    expect(treeFor(420).stage).toBe('plant'); // points alone are not enough for a tree
  });

  it('values a task by difficulty and effort', () => {
    const base = (difficulty, estimatedMinutes) => manualBase({ difficulty, estimatedMinutes });
    expect(Object.keys(TASK_GROWTH).map((d) => base(d, 45))).toEqual([5, 15, 30, 50]);
    expect([10, 25, 45, 90, 240].map((m) => base('HARD', m))).toEqual([18, 24, 30, 36, 42]);
    expect(base('MEDIUM', null)).toBe(12);
  });

  it('adds limited bonuses, and none without a task', () => {
    expect(priceTask({ base: 30 })).toEqual({ base: 30, onTime: 0, streak: 0, goal: 0 });
    expect(priceTask({ base: 30, beforeDeadline: true, streakDays: 6, reachesGoal: true })).toEqual({ base: 30, onTime: 3, streak: 3, goal: DAILY_GOAL.bonus });
    expect(priceTask({ base: 30, streakDays: 500 }).streak).toBe(6);
    expect(priceTask({ base: 0, beforeDeadline: true, streakDays: 50, reachesGoal: true })).toEqual({ base: 0, onTime: 0, streak: 0, goal: 0 });
    expect(titleKey('  Read: Chapter 1! ')).toBe(titleKey('read chapter 1'));
    expect(titleKey('Chapter 1')).not.toBe(titleKey('Chapter 2'));
  });

  it('uses the student\'s own day, also across daylight saving changes', () => {
    const lateEvening = new Date('2026-12-16T20:00:00Z');
    expect(dayKeyOf(lateEvening, 'UTC')).toBe('2026-12-16');
    expect(dayKeyOf(lateEvening, 'Asia/Kolkata')).toBe('2026-12-17');
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30');
    expect(weekStart('2026-12-20')).toBe('2026-12-14'); // Sunday belongs to the week before
    expect(weekStart('2026-12-14')).toBe('2026-12-14');
    expect(monthStart('2026-12-17')).toBe('2026-12-01');
    expect(isValidTimezone('Asia/Kolkata')).toBe(true);
    expect(isValidTimezone('Nowhere/Land')).toBe(false);
  });

  it('keeps a streak over one rest day a week, but not two', () => {
    const run = (...d) => d.map((n) => addDays('2026-12-01', n));
    expect(computeStreaks([], '2026-12-17').current).toBe(0);
    expect(computeStreaks(run(0, 1, 2), '2026-12-03')).toMatchObject({ current: 3, activeToday: true });
    expect(computeStreaks(run(0, 1, 2), '2026-12-04')).toMatchObject({ current: 3, activeToday: false });
    expect(computeStreaks(run(0, 1, 3, 4), '2026-12-05').current).toBe(4); // day 2 off
    expect(computeStreaks(run(0, 1, 3, 5), '2026-12-06').current).toBe(1); // days 2 and 4 off
    expect(computeStreaks(run(0, 1, 3, 4, 5, 6, 7, 8, 10), '2026-12-11').current).toBe(9); // 2 and 9 off
    expect(computeStreaks(run(0, 1, 2, 5), '2026-12-06')).toMatchObject({ current: 1, longest: { days: 3 } });
    expect(computeStreaks(run(0, 1), '2026-12-05').current).toBe(0);
  });

  it('values activity within limits', () => {
    expect(quizXp({ score: 100, totalQuestions: 1 })).toBe(14);
    expect(quizXp({ score: 100, totalQuestions: 50 })).toBe(50);
    expect(quizXp({ score: null, totalQuestions: 10 })).toBe(0);
    expect(focusXp(25)).toBe(10);
  });

  it('tells manual and automatic tasks apart and knows the deadline', () => {
    const at = new Date('2026-12-17T10:00:00Z');
    const task = { id: 't', title: 'T', mode: 'MANUAL', difficulty: 'HARD', completedAt: at, dueAt: null };
    expect(taskEvent(task)).toMatchObject({ sourceType: 'TASK', meta: { beforeDeadline: false } });
    expect(taskEvent({ ...task, dueAt: new Date(at.getTime() + 1) }).meta.beforeDeadline).toBe(true);
    expect(taskEvent({ ...task, dueAt: new Date(at.getTime() - 1) }).meta.beforeDeadline).toBe(false);
    expect(taskEvent({ ...task, mode: 'AUTO' }).sourceType).toBe('AUTO_TASK');
  });

  it('counts a card once per day and only when it was due', () => {
    const log = (time, intervalAfter = 0, cardId = 'c') => ({ cardId, reviewedAt: new Date(`2026-12-${time}:00Z`), intervalAfter });
    const keys = (logs, since = 0) => reviewEvents(logs, since, 'UTC').map((e) => e.sourceKey);
    expect(keys([log('01T10:00'), log('01T10:01'), log('01T10:20')])).toEqual(['c:2026-12-01']);
    expect(keys([log('01T10:00', 3), log('02T10:00', 3)])).toEqual(['c:2026-12-01']); // early
    expect(keys([log('01T10:00', 3), log('04T10:00', 8)])).toEqual(['c:2026-12-01', 'c:2026-12-04']);
    expect(keys([log('01T10:00', 3), log('04T10:00', 8)], Date.parse('2026-12-03T00:00:00Z'))).toEqual(['c:2026-12-04']);
  });

  it('offers only missions the student can do, the same ones all day', () => {
    const none = { pending: 0, high: false, coding: false, withDeadline: false, dueCards: 0, cards: 0, quizzes: 0 };
    expect(pickMissions('DAILY', 'a', none).map((m) => m.key).sort()).toEqual(['focus', 'plan']);
    const full = { pending: 9, high: true, coding: true, withDeadline: true, dueCards: 400, cards: 900, quizzes: 3 };
    const picked = pickMissions('DAILY', 'a', full);
    expect(picked).toHaveLength(3);
    expect(pickMissions('DAILY', 'a', full)).toEqual(picked);
    for (const m of picked) expect(m.target).toBeLessThanOrEqual(10);
    expect(pickMissions('WEEKLY', 'a', { ...full, growthTarget: 100 })[0]).toEqual({ key: 'growth', target: 100 });
  });

  it('ranks measured study above self-reported tasks and shares tied ranks', () => {
    expect(rankingScore({ verified: 0, reported: 700 })).toBe(50);
    expect(rankingScore({ verified: 200, reported: 700 })).toBe(400);
    const e = (score, activeDays = 1) => ({ score, activeDays });
    expect(rank([e(10), e(0), e(30), e(30), e(30, 4)]).map((r) => r.rank)).toEqual([1, 2, 2, 4]);
  });

  it('puts overdue and close deadlines first', () => {
    const now = Date.now();
    const t = (priority, h) => ({ priority, dueAt: h == null ? null : new Date(now + h * 3600e3) });
    const ordered = [t('LOW', -1), t('HIGH', 100), t('HIGH'), t('LOW')].map((x) => taskUrgency(x, now));
    expect(ordered).toEqual([...ordered].sort((a, b) => b - a));
  });

  it('has a free default in every slot and ignores unknown items', () => {
    for (const [slot, { fallback }] of Object.entries(SLOTS)) {
      expect(ITEMS.find((i) => i.slot === slot && i.id === fallback)?.price).toBe(0);
    }
    expect(resolveEquipped({ species: 'bogus', season: 'winter' })).toMatchObject({ species: 'oak', season: 'winter' });
  });

  it('offers nine everyday outfits, four special ones and six colours, each unlocked by an existing system', () => {
    const outfits = ITEMS.filter((i) => i.slot === 'outfit');
    expect(outfits.filter((i) => i.section === 'variants').map((i) => i.id))
      .toEqual(['student', 'scholar', 'hoodie', 'labcoat', 'jacket', 'uniform', 'wizard', 'headphones', 'backpack']);
    expect(outfits.filter((i) => i.section === 'special').map((i) => i.id)).toEqual(['graduation', 'night', 'festival', 'limited']);
    expect(ITEMS.filter((i) => i.slot === 'hair').map((i) => i.id)).toEqual(['blue', 'brown', 'teal', 'purple', 'red', 'white']);
    const achievementKeys = new Set(ACHIEVEMENTS.map((a) => a.key));
    for (const i of [...outfits, ...ITEMS.filter((x) => x.slot === 'hair')]) {
      expect(i.description).toBeTruthy();
      if (i.achievement) expect(achievementKeys.has(i.achievement)).toBe(true);
      expect(i.window).toBeNull(); // nothing pretends to be time-limited
    }
    expect(resolveEquipped({})).toMatchObject({ outfit: 'student', hair: 'blue' });
    expect(resolveEquipped({ outfit: 'pyjamas', hair: 'green' })).toMatchObject({ outfit: 'student', hair: 'blue' });
  });

  it('decides ownership from coins, levels and achievements, and keeps what was bought', () => {
    const get = (key) => ITEMS.find((i) => i.key === key);
    const fresh = { level: 1, bought: new Set(), earned: new Set() };
    expect(ownsItem(get('outfit:student'), fresh)).toBe(true);
    expect(ownsItem(get('outfit:scholar'), fresh)).toBe(false);
    expect(ownsItem(get('outfit:scholar'), { ...fresh, level: 2 })).toBe(true);
    expect(ownsItem(get('outfit:hoodie'), { ...fresh, level: 30 })).toBe(false); // coins, not levels
    expect(ownsItem(get('outfit:hoodie'), { ...fresh, bought: new Set(['outfit:hoodie']) })).toBe(true);
    expect(ownsItem(get('outfit:graduation'), { ...fresh, level: 30 })).toBe(false);
    expect(ownsItem(get('outfit:graduation'), { ...fresh, earned: new Set(['perfect-score']) })).toBe(true);
    expect(ownsItem(get('hair:white'), { ...fresh, level: 6 })).toBe(true);
    expect(ownsItem(get('species:maple'), fresh)).toBe(false);
    expect(ownsItem(get('species:oak'), fresh)).toBe(true);
  });

  it('prices tree items and accessories exactly as listed', () => {
    const table = (slot) => ITEMS.filter((i) => i.slot === slot).map((i) => [i.name, i.price, i.minLevel]);
    expect(table('species')).toEqual([['Oak', 0, 1], ['Maple', 80, 1], ['Cherry Blossom', 120, 1], ['Pine', 120, 1], ['Golden Ginkgo', 300, 8]]);
    expect(table('background')).toEqual([['Meadow', 0, 1], ['Lakeside', 60, 1], ['Mountains', 90, 1], ['Starry Night', 120, 3]]);
    expect(table('season')).toEqual([['Summer', 0, 1], ['Spring', 50, 1], ['Autumn', 50, 1], ['Winter', 50, 1]]);
    expect(table('decoration')).toEqual([['None', 0, 1], ['Mushrooms', 30, 1], ['Lanterns', 60, 1], ['Swing', 80, 1], ['Birdhouse', 80, 1]]);
    expect(table('effect')).toEqual([['None', 0, 1], ['Fireflies', 90, 1], ['Falling Petals', 90, 1], ['Aurora', 220, 6]]);
    expect(table('accessory').map(([n, p]) => [n, p])).toEqual([['None', 0], ['Scarf', 40], ['Glasses', 50], ['Explorer Hat', 70], ['Crown', 250]]);
    expect(Object.entries(SLOTS).filter(([, s]) => s.companion).map(([k]) => k)).toEqual(['accessory', 'outfit', 'hair']);
  });

  it('only stops selling items that have a sale window', () => {
    expect(onSale({ window: null })).toBe(true);
    const window = { from: '2026-12-01T00:00:00Z', to: '2027-01-01T00:00:00Z' };
    expect(onSale({ window }, new Date('2026-12-18T00:00:00Z'))).toBe(true);
    expect(onSale({ window }, new Date('2027-01-02T00:00:00Z'))).toBe(false);
    expect(onSale({ window }, new Date('2026-11-30T00:00:00Z'))).toBe(false);
  });
});
