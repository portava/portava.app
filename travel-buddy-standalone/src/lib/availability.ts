/**
 * Availability resolver — pure & deterministic.
 *
 * Priority: trip-specific window overrides recurring weekly for that
 * destination + date range. If neither applies, we do NOT assume the user is
 * available — we return 'not_set' / 'open_to_meet' and let the UI avoid
 * over-filtering. No scoring, no guessing.
 */
import type {
  Availability,
  AvailabilityStatus,
  TimeBlock,
  Weekday,
  CityEvent,
  TripWindow,
} from '../types/models.ts'; import { tr } from '../i18n/index.ts';
import { splitIso } from './eventDateTime.ts';

const WEEKDAYS: Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/** On the clock of the place, like the hours of an event; without a zone on the phone's. */
function weekdayOf(iso: string, zone?: string | null): Weekday {
  return WEEKDAYS[new Date(`${splitIso(iso, zone).dateStr}T00:00:00Z`).getUTCDay()];
}

function withinTrip(trip: TripWindow, citySlug: string, iso: string, zone?: string | null): boolean {
  const day = splitIso(iso, zone).dateStr;
  return trip.citySlug === citySlug && day >= trip.startDate && day <= trip.endDate;
}

/**
 * Is a given event inside the user's availability?
 * Returns:
 *  - true  : explicitly inside a trip window or weekly block
 *  - false : explicitly outside a window that DOES cover this city/date
 *  - null  : no relevant window set -> "unknown", don't penalize
 */
export function isWithinAvailability(av: Availability | null, ev: CityEvent): boolean | null {
  if (!av) return null;

  // 1. Trip-specific window for this city/date overrides everything.
  const trip = av.trips.find((t) => withinTrip(t, ev.citySlug, ev.startAt, ev.timezone));
  if (trip) return trip.blocks.includes(ev.block);

  // 2. Recurring weekly.
  if (av.weekly) {
    const wd = weekdayOf(ev.startAt, ev.timezone);
    const blocks = av.weekly.days[wd];
    if (blocks && blocks.length) return blocks.includes(ev.block);
  }

  // 3. Nothing relevant set -> unknown.
  return null;
}

/** Friendly status label for the Availability card. Honest about "not set". */
export function resolveStatus(av: Availability | null, nowISO: string, citySlug?: string): AvailabilityStatus {
  if (!av) return 'not_set';

  if (citySlug) {
    const trip = av.trips.find((t) => withinTrip(t, citySlug, nowISO));
    if (trip) return 'trip_active';
  }

  const block = blockOf(nowISO);
  if (av.weekly) {
    const wd = weekdayOf(nowISO);
    const blocks = av.weekly.days[wd];
    if (blocks?.includes(block)) {
      return block === 'evening' || block === 'late' ? 'open_tonight' : 'usually_free';
    }
    if (Object.keys(av.weekly.days).length > 0) return 'flexible_week';
  }

  if (av.openToMeet) return 'open_to_meet';
  return 'not_set';
}

export function blockOf(iso: string): TimeBlock {
  const h = new Date(iso).getHours();
  if (h < 12) return 'morning';
  if (h < 17) return 'afternoon';
  if (h < 22) return 'evening';
  return 'late';
}

export const STATUS_LABEL: Record<AvailabilityStatus, string> = {
  open_tonight: tr('profile.openTonight'),
  usually_free: tr('profile.usuallyFreeNow'),
  flexible_week: tr('profile.flexibleThisWeek'),
  trip_active: tr('profile.tripWindowActive'),
  not_available: tr('profile.notAvailable'),
  open_to_meet: tr('profile.openToMeet'),
  not_set: tr('profile.availabilityNotSet'),
};
