import { describe, it, expect } from 'vitest';
import { scheduleCard } from '../src/services/srs.js';

const newCard = { ease: 2.5, intervalDays: 0, repetitions: 0 };

describe('scheduleCard (SM-2-lite)', () => {
  it('AGAIN resets the interval to a 10-minute relearn step', () => {
    const r = scheduleCard({ ...newCard, intervalDays: 10, repetitions: 4 }, 'AGAIN');
    expect(r.intervalDays).toBe(0);
    expect(r.repetitions).toBe(0);
    expect(r.dueAt.getTime() - Date.now()).toBeLessThanOrEqual(10 * 60 * 1000);
    expect(r.ease).toBeLessThan(2.5);
  });

  it('GOOD on a fresh card schedules 1 day, then 3 days', () => {
    const first = scheduleCard({ ...newCard }, 'GOOD');
    expect(first.intervalDays).toBe(1);
    expect(first.repetitions).toBe(1);
    const second = scheduleCard({ ...newCard, ...first }, 'GOOD');
    expect(second.intervalDays).toBe(3);
  });

  it('GOOD after learning multiplies by ease', () => {
    const card = { ease: 2.5, intervalDays: 10, repetitions: 3 };
    const r = scheduleCard(card, 'GOOD');
    expect(r.intervalDays).toBe(25); // floor(10 * 2.5)
  });

  it('EASY stretches further and raises ease (new ease applies to the interval)', () => {
    const card = { ease: 2.5, intervalDays: 10, repetitions: 3 };
    const r = scheduleCard(card, 'EASY');
    expect(r.intervalDays).toBe(34); // floor(10 * 2.65 * 1.3) with the bumped ease
    expect(r.ease).toBeCloseTo(2.65);
  });

  it('HARD grows slowly and lowers ease', () => {
    const card = { ease: 2.5, intervalDays: 10, repetitions: 3 };
    const r = scheduleCard(card, 'HARD');
    expect(r.intervalDays).toBe(12);
    expect(r.ease).toBeCloseTo(2.35);
  });

  it('clamps ease to its bounds', () => {
    const low = scheduleCard({ ease: 1.35, intervalDays: 0, repetitions: 0 }, 'AGAIN');
    expect(low.ease).toBeGreaterThanOrEqual(1.3);
    const high = scheduleCard({ ease: 2.95, intervalDays: 10, repetitions: 5 }, 'EASY');
    expect(high.ease).toBeLessThanOrEqual(3.0);
  });

  it('throws on an invalid rating', () => {
    expect(() => scheduleCard(newCard, 'PERFECT')).toThrow('Invalid rating');
  });
});
//
