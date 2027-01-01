/** Every status and every place in `circle_presence` has an end. Where the trip or event gives none, it is a day after
 * the last time its owner shared something; a row from before that rule counts from then too, never from this read. */
export const UNDATED_PRESENCE_MS = 24 * 60 * 60 * 1000;

type PresenceTime = { status?: unknown; expires_at?: string | null; last_seen_at?: string | null; updated_at?: string | null };

const aDayAfterSharing = (row: PresenceTime): number => Date.parse(row.last_seen_at ?? row.updated_at ?? "") + UNDATED_PRESENCE_MS;

/** A call for help without an end is not ended by a clock: it stays until the person shares something new. */
const isOpenCall = (row: PresenceTime): boolean => row.status === "needs_help" && row.expires_at == null;

function deadline(row: PresenceTime): number {
  if (row.expires_at != null) return Date.parse(row.expires_at);
  return isOpenCall(row) ? Infinity : aDayAfterSharing(row);
}

export function circlePresenceExpired(row: PresenceTime, now = Date.now()): boolean {
  return !(deadline(row) > now);
}

/** `null` for a call for help without an end. */
export function circlePresenceExpiresAt(row: PresenceTime): string | null {
  const end = deadline(row);
  return Number.isFinite(end) ? new Date(end).toISOString() : null;
}

/** The place beside a call for help without an end is a share like any other: a day after it was shared (the call itself
 * does not move `last_seen_at`) the call stands there alone. */
export function withoutEndedPlace<T extends PresenceTime>(row: T, now = Date.now()): T {
  if (!isOpenCall(row) || aDayAfterSharing(row) > now) return row;
  return { ...row, status_label: null, approximate_label: null, venue_label: null, checked_in: false };
}
