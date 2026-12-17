/**
 * SM-2-lite spaced repetition. AGAIN resets to a 10-minute relearn step,
 * HARD stretches slightly with a small ease penalty, GOOD advances normally,
 * EASY advances further with an ease bonus. Ease is clamped to [1.3, 3.0].
 */
const RELEARN_DELAY_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function scheduleCard(card, rating) {
  let { ease, intervalDays, repetitions } = card;

  if (rating === 'AGAIN') {
    repetitions = 0;
    intervalDays = 0;
    ease = Math.max(1.3, ease - 0.2);
    return { ease, intervalDays, repetitions, dueAt: new Date(Date.now() + RELEARN_DELAY_MS) };
  }

  if (rating === 'HARD') {
    ease = Math.max(1.3, ease - 0.15);
    const next = intervalDays > 0 ? Math.max(1, Math.floor(intervalDays * 1.2)) : 1;
    intervalDays = next;
  } else if (rating === 'GOOD') {
    if (repetitions === 0) intervalDays = 1;
    else if (repetitions === 1) intervalDays = 3;
    else intervalDays = Math.max(1, Math.floor(intervalDays * ease));
  } else if (rating === 'EASY') {
    ease = Math.min(3.0, ease + 0.15);
    if (repetitions === 0) intervalDays = 3;
    else if (repetitions === 1) intervalDays = 6;
    else intervalDays = Math.max(1, Math.floor(intervalDays * ease * 1.3));
  } else {
    throw new Error('Invalid rating');
  }

  repetitions += 1;
  return {
    ease,
    intervalDays,
    repetitions,
    dueAt: new Date(Date.now() + intervalDays * DAY_MS),
  };
}
//
