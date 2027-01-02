/**
 * An exact time in the plan is shown on the clock of the stage it lies in. So when a stage gets or changes its dates, the
 * same item can show another hour than somebody chose. And a typed hour is certain only while every clock of the trip
 * reads it as the same moment, so a stage in another zone ends that, with dates or without. The plan is read before and
 * after such a change, and whoever made it is told which items to check.
 */
import { fetchTripPlan } from '../planning/tripPlan.ts';
import { oneMoment, type TripZones } from '../../../lib/bookingTime.ts';
import { planDay, planTimeKind, shownDigits, type PlanTimes } from '../../../lib/planTime.ts';

export type PlanRow = PlanTimes & { id: string; title: string; category?: string | null };
/** `tripZones`: null when the server could not read them, absent from an older one. */
export interface ReadRows { items: PlanRow[]; tripZones?: TripZones | null }
export type ReadPlan = (tripId: string) => Promise<ReadRows | null>;

/** The plan as this person sees it, or null when it could not be read. */
export const readPlan: ReadPlan = async (tripId) => {
  try { return await fetchTripPlan(tripId); } catch { return null; }
};

const shown = (i: PlanRow): string => {
  const kind = planTimeKind(i);
  return [planDay(i), shownDigits(kind, i.startsAt, i.timeZone), shownDigits(kind, i.endsAt, i.timeZone)].join();
};

/** Is the moment of its hour no longer certain? 'maybe': only the server knows whether it came as an exact time, which stays certain. */
function lost(old: PlanRow, i: PlanRow, was: ReadRows, now: ReadRows): 'yes' | 'maybe' | null {
  if (old.endInstant && !i.endInstant) return 'yes';
  const kind = planTimeKind(i);
  const digits = kind === 'written' || kind === 'moment' ? shownDigits(kind, i.startsAt, i.timeZone) : null;
  if (!digits || i.endInstant || i.category === 'transport' || i.category === 'other') return null; // the hours of a journey never were
  if (!was.tripZones || !now.tripZones) return was.tripZones === undefined && now.tripZones === undefined ? null : 'maybe';
  if (oneMoment(digits, was.tripZones) === null || oneMoment(digits, now.tripZones) !== null) return null;
  return kind === 'written' ? 'yes' : 'maybe';
}

const NAMED = 5;
const names = (rows: PlanRow[]): string => `${rows.slice(0, NAMED).map((i) => i.title).join(', ')}${rows.length > NAMED ? ` and ${rows.length - NAMED} more` : ''}`;
const ZONE = 'may now be shown in another time zone';

/** What to say after a stage was added or its dates were saved, or null when every hour is shown as before and as certain. */
export function shiftedHours(before: ReadRows | null, after: ReadRows | null, dated = true): string | null {
  if (!before || !after) return `${dated ? `Hours in the days of this stage ${ZONE}.` : 'With this stage it may no longer be certain in which time zone some hours of the plan are.'} We could not read the plan, so please check them there.`;
  const was = new Map(before.items.map((i) => [i.id, i]));
  const same = after.items.flatMap((i) => { const old = was.get(i.id); return old && old.startsAt === i.startsAt && old.endsAt === i.endsAt ? [{ i, old }] : []; }); // not one that somebody else changed meanwhile
  const moved = same.filter(({ i, old }) => shown(old) !== shown(i)).map(({ i }) => i);
  const rest = same.filter(({ i }) => !moved.includes(i)).map(({ i, old }) => ({ i, is: lost(old, i, before, after) }));
  const unsure = rest.filter(({ is }) => is === 'yes').map(({ i }) => i);
  return [
    moved.length > 0 && `Hours in these days ${ZONE}. Please check: ${names(moved)}.`,
    unsure.length > 0 && `It is no longer certain in which time zone these hours are: ${names(unsure)}. Please check them.`,
    rest.some(({ is }) => is === 'maybe') && 'Please check the hours of the plan: it may no longer be certain in which time zone some of them are.',
  ].filter(Boolean).join(' ') || null;
}
