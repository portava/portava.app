/**
 * buddyMeetupArea: a Buddy's usual meeting point, as an area of about 100 m.
 *
 * The page where a Buddy sets it promises that the point is rounded and that
 * travellers never see the exact one. The app does round before it sends, but
 * that is only a habit of the app. The promise is kept here:
 *
 *   on the way in   every writer stores `roundMeetupCoord` of what it was sent,
 *                   so the exact point is never kept.
 *   on the way out  every reader gives, and measures distances from, the
 *                   rounded point. That covers rows that were stored exactly
 *                   before, and rows that reached the table past this server.
 *
 * Distances count as a way out: whoever may ask "how far?" from many places can
 * work out the point that was measured. So can whoever may ask "is it inside
 * this box?". Both are answered from the rounded point only.
 *
 * The grid is the app's own (travel-buddy-standalone/src/lib/meetupPin.ts, three
 * decimals), so a point the app has rounded comes back unchanged.
 */

/** Three decimals of a degree: at most 111 m between two lines of the grid. */
const LINES_PER_DEGREE = 1000;

/** One step of the grid. A stored point is never further than half of this from its rounded one, on either axis. */
export const MEETUP_GRID_DEGREES = 1 / LINES_PER_DEGREE;

/** One coordinate on the grid, or null when it is no usable number. */
export function roundMeetupCoord(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.round(value * LINES_PER_DEGREE) / LINES_PER_DEGREE;
}

/** The rounded meeting point of a `rent_buddy_profiles` row, or null when it has none. Measure from this, never from the row. */
export function meetupArea(row: Record<string, unknown> | null | undefined): { lat: number; lng: number } | null {
  const lat = roundMeetupCoord(row?.meetup_base_lat), lng = roundMeetupCoord(row?.meetup_base_lng);
  return lat === null || lng === null ? null : { lat, lng };
}

/** A whole `rent_buddy_profiles` row for an administrator, with its meeting point rounded. Columns that were not read stay away. */
export function withMeetupArea<T>(row: T): T {
  if (!row || typeof row !== "object") return row;
  const shown: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const column of ["meetup_base_lat", "meetup_base_lng"]) {
    if (column in shown) shown[column] = roundMeetupCoord(shown[column]);
  }
  return shown as T;
}
