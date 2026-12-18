/**
 * How many questions or cards a student may ask for in one generation: the
 * server's limits (server/src/services/ai/limits.js), shown in the UI.
 */
export const QUIZ_COUNT = { min: 1, max: 30, default: 10, noun: 'question' };
export const FLASHCARD_COUNT = { min: 1, max: 50, default: 10, noun: 'card' };
export const COUNT_PRESETS = [5, 10, 15, 20];

/** The number to send, or null when what was typed is not a whole number within the limits. */
export function parseCount(value, { min, max }) {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max ? n : null;
}
