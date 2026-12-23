/**
 * The start and end of a meetup, as the server answers them.
 *
 * Every writer (the creation sheet, the edit form, the server's confirm-time)
 * sends the chosen day and hour WITHOUT an offset, and the column is
 * timestamptz, so the answer carries that local hour marked as UTC: a dinner at
 * 19:00 comes back as "…T19:00:00+00:00" wherever it is. The offset says nothing
 * about the meetup. Only the day and the hour written in the text count, and
 * `new Date(value)` on it is wrong in every zone but UTC.
 */
const WALL_TIME = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::(\d{2}))?)?/;

/** The day and hour the person chose, without an offset: "2031-05-10T19:30:00". Null when there is none. */
export function meetupWallTime(value: string | null | undefined): string | null {
  const m = value ? WALL_TIME.exec(value) : null;
  return m ? `${m[1]}T${m[2] ?? '00:00'}:${m[3] ?? '00'}` : null;
}

/**
 * That day and hour in the phone's zone. Its local fields are what to show and
 * edit; the moment itself is what a timer, a calendar entry or "is it past?" needs.
 * Also reads a plain "YYYY-MM-DD" as that local day.
 */
export function meetupWallDate(value: string | null | undefined): Date | null {
  const wall = meetupWallTime(value);
  const d = wall ? new Date(wall) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
}
