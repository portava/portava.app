/**
 * calendarUtils — pure date-derivation helpers extracted from calendar.ts.
 *
 * These functions carry zero native-module dependencies and can be imported
 * and tested in any JavaScript environment (Node.js, Jest, node:test).
 */

import { meetupMoment } from '../lib/meetupTime.ts';

export interface MeetupDateInput {
  startsAt: string | null;
  endsAt: string | null;
}

export interface DerivedMeetupDates {
  /** null when startsAt is absent — caller should surface an error to the user. */
  startDate: Date | null;
  /** endDate + 1-hour default when endsAt is null; Date(0) sentinel when startDate is null. */
  endDate: Date;
}

/**
 * Derives startDate and endDate from a meetup record.
 *
 * Rules (mirrors the logic in addMeetupToCalendar):
 *   - startDate = startsAt's day and hour in the meetup's zone, or the phone's when that
 *                 is not known (lib/meetupTime.ts), null when absent.
 *   - endDate   = endsAt read the same way when it is present,
 *                 startDate + 1 hour  when endsAt is absent but startDate is present,
 *                 Date(0)             when startDate is also absent (sentinel; caller
 *                 never uses endDate in that case because it checks startDate first).
 */
export function deriveMeetupDates(meetup: MeetupDateInput, zone?: string | null): DerivedMeetupDates {
  const startDate = meetupMoment(meetup.startsAt, zone);
  if (!startDate) {
    return { startDate: null, endDate: new Date(0) };
  }
  const endDate = meetupMoment(meetup.endsAt, zone) ?? new Date(startDate.getTime() + 60 * 60 * 1000);
  return { startDate, endDate };
}
