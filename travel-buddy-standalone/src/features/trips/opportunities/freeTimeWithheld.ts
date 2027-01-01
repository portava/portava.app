/**
 * Free time that the server keeps back, told apart from "there is none".
 *
 * Free time lies between fixed plans, and the repeating ones ("yoga every Tuesday") are fixed plans too. When the server
 * could not read them all, or could not count them all in, it sends an empty list of windows (hasCompleteRoutineCoverage
 * in the server's TripRoutineContext.ts). Only what it says about the repeating plans beside that list tells the
 * difference, so an empty list alone is never read as "none".
 */

/** `unread`: they could not be read, and asking again may help. `incomplete`: some are missing, and it will not. */
export type FreeTimeWithheld = 'unread' | 'incomplete';

type RepeatingPlans = { rules?: { status?: unknown } | null; expansion?: { truncated?: unknown; rejected?: unknown } | null };

/**
 * What `routine` in the answer of /freedom-windows means for the free time in it; null when all of it was counted in.
 * An older server that knows no repeating plans sends no `routine`, and keeps nothing back for it.
 */
export function freeTimeWithheld(routine: unknown): FreeTimeWithheld | null {
  if (routine === undefined || routine === null) return null;
  const { rules, expansion } = routine as RepeatingPlans;
  if (rules?.status === 'unread') return 'unread';
  const rejected = expansion?.rejected, whole = rules?.status === 'ok' && !!expansion && !expansion.truncated && (!Array.isArray(rejected) || rejected.length === 0);
  return whole ? null : 'incomplete';
}

export const FREE_TIME_WITHHELD = 'Your free time could not be worked out, because we could not check all repeating plans of this trip. That does not mean you have none.';
/** The same as the answer to "am I free?", now or later. */
export const NOT_KNOWN_IF_FREE = 'We cannot say when you are free, because we could not check all repeating plans of this trip.';

/** What it means that "I'm bored" was answered without any free time. That answer never gives a reason. */
export type NoFreeTime = 'none' | 'withheld' | 'unknown';

/**
 * It means "none" only when the free time itself, read after that answer, was whole and has none left either. `free` is
 * that reading, null when it did not work. Free time that is still ahead in it says that one of the two is out of date.
 */
export function noFreeTimeMeans(free: { windows: readonly { endsAt: string }[]; withheld: FreeTimeWithheld | null } | null, now: number): NoFreeTime {
  if (!free) return 'unknown';
  if (free.withheld) return 'withheld';
  return free.windows.every((w) => Date.parse(w.endsAt) <= now) ? 'none' : 'unknown'; // an end that cannot be read is not over
}

export const NO_FREE_TIME: Record<NoFreeTime, string> = {
  none: 'No free time was found, now or later in this plan.',
  withheld: NOT_KNOWN_IF_FREE,
  unknown: 'We cannot say right now when you are free. That does not mean you have no free time. Try again in a moment.',
};
