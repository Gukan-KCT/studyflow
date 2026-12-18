import { z } from 'zod';

/**
 * Progress through the first-run guide, one small JSON value per user:
 *
 *   { startedAt, skippedAt, completedAt,          ISO times or null
 *     tabs: { library: { done: true },             a finished page
 *             tutor: { step: 'tutor-ask', at } } } where an unfinished page stopped
 *
 * Several browser tabs or devices can save at once, so saving merges instead of
 * overwriting: a time once set is kept, a finished page stays finished, and for
 * an unfinished page the newest position wins.
 */

const Stamp = z.string().datetime({ offset: true }).nullable().optional();
const TabKey = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const TabProgress = z
  .object({
    done: z.boolean().optional(),
    step: z.string().regex(/^[a-z0-9-]{1,48}$/).optional(),
    at: z.number().int().nonnegative().optional(),
  })
  .strict();

export const MAX_TABS = 40;

export const OnboardingSchema = z
  .object({
    startedAt: Stamp,
    skippedAt: Stamp,
    completedAt: Stamp,
    tabs: z.record(TabKey, TabProgress).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v.tabs ?? {}).length <= MAX_TABS, { message: 'Too many pages', path: ['tabs'] });

/** A stored value as the schema allows it, or null for anything else. */
export function cleanOnboarding(raw) {
  const parsed = OnboardingSchema.safeParse(raw ?? undefined);
  return parsed.success ? parsed.data : null;
}

const earliest = (a, b) => {
  if (!a) return b ?? null;
  if (!b) return a;
  return Date.parse(a) <= Date.parse(b) ? a : b;
};

function mergeTab(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (a.done || b.done) return { done: true };
  return (b.at ?? 0) >= (a.at ?? 0) ? b : a;
}

/** Combine two progress values (either may be null) without losing anything finished. */
export function mergeOnboarding(prev, next) {
  const a = prev ?? {};
  const b = next ?? {};
  const tabs = {};
  for (const key of new Set([...Object.keys(a.tabs ?? {}), ...Object.keys(b.tabs ?? {})])) {
    const tab = mergeTab(a.tabs?.[key], b.tabs?.[key]);
    if (tab && Object.keys(tab).length) tabs[key] = tab;
  }
  // Finished pages first, so a full list never drops one
  const keys = Object.keys(tabs).sort((x, y) => Number(Boolean(tabs[y].done)) - Number(Boolean(tabs[x].done)));
  return {
    startedAt: earliest(a.startedAt, b.startedAt),
    skippedAt: earliest(a.skippedAt, b.skippedAt),
    completedAt: earliest(a.completedAt, b.completedAt),
    tabs: Object.fromEntries(keys.slice(0, MAX_TABS).map((k) => [k, tabs[k]])),
  };
}
