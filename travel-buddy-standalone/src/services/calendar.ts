/**
 * Calendar service — adds meetup events to the device calendar via expo-calendar.
 *
 * Web: expo-calendar has no web support; all calls are no-ops on web.
 *
 * Testability: native dependencies are loaded lazily so this module can be
 * imported in Node.js. React Native uses a property-only require: Metro's
 * namespace import would eagerly read unrelated lazy native exports.
 * Call _setTestCalendarDeps() before calling addMeetupToCalendar in tests
 * to inject mock native implementations (same test-slot pattern as the
 * api-server's _setTestClient slot).  Pass null to restore production behaviour.
 *
 * Date arithmetic is co-located with calendarUtils.ts (deriveMeetupDates) —
 * both implement the same logic.  calendarUtils.ts is the dependency-free
 * module imported directly by unit tests; this file uses the same rules inline
 * so the integration tests cover them end-to-end via addMeetupToCalendar.
 */
import type { MeetupDetail } from './meetups.ts';
import { meetupMoment, meetupZone, usableZone, type StageHours } from '../lib/meetupTime.ts'; import { appLocale, tr } from '../i18n/index.ts';

export type CalendarResult =
  | { ok: true; eventId: string }
  | { ok: false; reason: 'denied' | 'error' | 'changed'; message?: string };

// ── Test-slot ──────────────────────────────────────────────────────────────────

export interface CalendarTestDeps {
  /** Overrides Platform.OS detection ('ios' | 'android' | 'web'). */
  platform: string;
  /** Replaces the expo-calendar module with a mock. */
  calendarModule: {
    EntityTypes: { EVENT: string };
    requestCalendarPermissionsAsync: () => Promise<{ status: string }>;
    getCalendarsAsync: (entityType: any) => Promise<Array<{
      id: string;
      allowsModifications: boolean;
      isPrimary?: boolean;
    }>>;
    createEventAsync: (calendarId: string, event: any) => Promise<string>;
  };
}

let _testDeps: CalendarTestDeps | null = null;

/**
 * Override native dependencies in tests.  Call with null to restore production
 * behaviour.  Has zero effect in production because tests never run in the
 * Expo runtime.
 */
export function _setTestCalendarDeps(deps: CalendarTestDeps | null): void {
  _testDeps = deps;
}

// ── The meetup's time zone ────────────────────────────────────────────────────

/** `stages` is null when they could not be read: that is not a trip without stages. */
export interface TripZones { zone: string | null; stages: StageHours[] | null }

export interface TripReaders {
  getTrip: (tripId: string) => Promise<{ timezone?: string | null } | null>;
  fetchTripStructure: (tripId: string) => Promise<
    { state: 'ok'; structure: { stages: StageHours[] } } | { state: 'off' } | { state: 'unavailable' }>;
}

/** Loaded when asked: both reach the Supabase client, which node:test cannot load. */
async function tripReaders(): Promise<TripReaders> {
  const [{ getTrip }, { fetchTripStructure }] = await Promise.all([
    import('./trips.ts'), import('../features/trips/planning/tripDecisions.ts'),
  ]);
  return { getTrip, fetchTripStructure };
}

export async function readTripZones(tripId: string, readers: () => Promise<TripReaders> = tripReaders): Promise<TripZones> {
  const { getTrip, fetchTripStructure } = await readers();
  const [trip, structure] = await Promise.all([
    getTrip(tripId).catch(() => null),
    fetchTripStructure(tripId).catch(() => null),
  ]);
  // 'off' also means that nothing was asked (no login at hand, or it changed meanwhile): only an answer is an answer.
  return { zone: trip?.timezone ?? null, stages: structure?.state === 'ok' ? structure.structure.stages : null };
}

/**
 * The zone the meetup takes place in. The meetup's own answer does not carry
 * one, so it is read from the trip (and its stages) the meetup belongs to. Null
 * when it is not known: without a trip, for somebody who may not read the trip,
 * and when the trip or its stages could not be read (a stage may be in another
 * zone than the trip). The person is then told whose zone is used instead.
 */
export async function readMeetupZone(
  meetup: Pick<MeetupDetail, 'tripId' | 'startsAt'>,
  read: (tripId: string) => Promise<TripZones> = (tripId) => readTripZones(tripId),
): Promise<string | null> {
  if (!meetup.tripId) return null;
  const known = await read(meetup.tripId).catch(() => null);
  return known?.stages ? meetupZone(meetup.startsAt, known.zone, known.stages) : null;
}

/** The zone this phone is set to. */
export function phoneZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

// ── Production function ────────────────────────────────────────────────────────

/**
 * Request calendar write permission, then create an event for the given
 * confirmed meetup, at its hour in `zone` (readMeetupZone), or in the phone's
 * zone when that is not known. Returns a typed result — never throws.
 *
 * The permission question can stay open for long, so `current` is asked right
 * before the entry is written and may read the meetup again: it answers the
 * meetup as it is by then, or null when this must not be written any more
 * (reason 'changed').
 */
export async function addMeetupToCalendar(
  asked: MeetupDetail, zone?: string | null, current: () => MeetupDetail | null | Promise<MeetupDetail | null> = () => asked,
): Promise<CalendarResult> {
  // Resolve platform — either the test-slot override or the real native value.
  const platform: string = _testDeps
    ? _testDeps.platform
    : (require('react-native') as typeof import('react-native')).Platform.OS;

  if (platform === 'web') {
    return { ok: false, reason: 'error', message: tr('ui.calendarNotSupportedWeb') };
  }

  try {
    const Calendar: CalendarTestDeps['calendarModule'] = _testDeps
      ? _testDeps.calendarModule
      : (await import('expo-calendar')) as any;

    const { status } = await Calendar.requestCalendarPermissionsAsync();
    if (status !== 'granted') {
      return { ok: false, reason: 'denied' };
    }

    const calendars = await Calendar.getCalendarsAsync(Calendar.EntityTypes.EVENT);
    const defaultCal =
      calendars.find((c) => c.allowsModifications && c.isPrimary) ??
      calendars.find((c) => c.allowsModifications);

    if (!defaultCal) {
      return { ok: false, reason: 'error', message: tr('ui.noWritableCalendarFoundDevice') };
    }

    const meetup = await current();
    if (!meetup) return { ok: false, reason: 'changed' };

    // Date derivation — same rules as calendarUtils.deriveMeetupDates.
    const startDate = meetupMoment(meetup.startsAt, zone);
    if (!startDate) {
      return { ok: false, reason: 'error', message: tr('ui.meetupHasNoConfirmedStartTime') };
    }
    const endDate = meetupMoment(meetup.endsAt, zone) ?? new Date(startDate.getTime() + 60 * 60 * 1000);

    const entryZone = usableZone(zone) ?? phoneZone();
    const eventId = await Calendar.createEventAsync(defaultCal.id, {
      title: meetup.title,
      startDate,
      endDate,
      location: meetup.locationName ?? undefined,
      notes: meetup.description ?? undefined,
      timeZone: entryZone,
      endTimeZone: entryZone, // Android stores the zone of the end apart
    });

    return { ok: true, eventId };
  } catch (err) {
    return {
      ok: false,
      reason: 'error',
      message: err instanceof Error && appLocale() === 'en' ? err.message : tr('ui.couldNotAddEventCalendar'), // a phone's own words are English
    };
  }
}
