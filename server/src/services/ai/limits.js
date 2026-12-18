/**
 * How many questions or cards a student may ask for in one generation. Each
 * provider call writes only a few (MAX_QUIZ_PER_CALL, MAX_CARDS_PER_CALL), so
 * larger counts stay within every model's token limits; they just take more calls.
 * The client shows the same limits (client/src/lib/generationLimits.js).
 */
export const QUIZ_COUNT = { min: 1, max: 30, default: 10 };
export const FLASHCARD_COUNT = { min: 1, max: 50, default: 10 };
