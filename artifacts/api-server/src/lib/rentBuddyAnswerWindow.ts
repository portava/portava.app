/**
 * Rent-a-Buddy answer window: until when a Buddy may still answer a waiting
 * request, and so until when any screen may invite an answer.
 *
 * ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
 * The readers and the routes decided this separately and disagreed:
 *
 *   Live Pulse   retires a request card at the earlier of the answer deadline
 *                and the service limit (routes/pulse.ts, buddyCardExpiry).
 *   Dashboard    GET /rent-a-buddy/dashboard/requests returned every row still
 *                in an awaiting status. Between the deadline and the next run of
 *                rent-buddy-request-sweeper it showed Accept for a request the
 *                accept route refused with 422 request_expired, and the
 *                dashboard's "Pending requests" count included it.
 *   Accept       checked the deadline before its slow reads, not in its write,
 *                and accepted at the deadline instant itself. It ignored the
 *                service date, so a request whose day had ended could still be
 *                scheduled.
 *
 * One rule now, the quoted path's. In SQL, rab_quote_action refuses once
 * `expires_at <= clock_timestamp()` or the start has passed. The window is
 * half-open: an answer is possible strictly before it closes. It closes at the
 * earlier of:
 *
 *   - `expires_at`, the answer deadline (48 h on the canonical and rebook
 *     routes; immutable on quoted rows, rab_apply_quote_guard);
 *   - the service limit: `rab_starts_at` for an exact appointment. A request
 *     that has only a service date stores no zone, so its limit is the moment
 *     that date has ended everywhere: midnight after it at UTC−12. This is the
 *     Live Pulse rule, so a card and the dashboard stop at the same instant.
 *     It never closes a request before its day could have ended anywhere.
 *
 * Read-only. Nothing here expires a booking. The sweeper stays the only writer
 * of `expired`, of its `request_expired` booking event and of the traveller's
 * `rent_buddy.booking_expired` notice. A request with no deadline (rows written
 * before the rebook fix, and POST /rent-a-buddy/buddies/:buddyId/request) is
 * bounded here only by its service limit. Whether to give those rows a deadline
 * is the owner's decision (the unnumbered deadline proposal), not this module's.
 */
import { AWAITING_BUDDY_STATUSES, isOneOf } from "./rentBuddyBookingStatus.js";

/** The booking columns the window reads. Select these wherever it is applied. */
export const ANSWER_WINDOW_COLUMNS =
  "status, expires_at, rab_starts_at, booking_date, rab_quote_version, rab_accepted_version, rab_quote_retired";

export interface AnswerWindowRow {
  status?: string | null;
  expires_at?: string | null;
  rab_starts_at?: string | null;
  booking_date?: string | null;
  rab_quote_version?: number | null;
  rab_accepted_version?: number | null;
  rab_quote_retired?: boolean | null;
}

const DAY_MS = 86_400_000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Epoch ms of the service limit, or null when the row carries no service time.
 * An exact appointment stops at its start. A service date stops when it has
 * ended in every timezone (the following midnight at UTC−12).
 */
export function serviceLimitMs(row: AnswerWindowRow): number | null {
  if (row.rab_starts_at != null) {
    const at = Date.parse(row.rab_starts_at);
    return Number.isFinite(at) ? at : null;
  }
  const day = typeof row.booking_date === "string" ? row.booking_date.slice(0, 10) : null;
  if (day == null || !ISO_DAY.test(day)) return null;
  const end = Date.parse(day + "T00:00:00-12:00") + DAY_MS;
  return Number.isFinite(end) ? end : null;
}

/** Epoch ms of the answer deadline, or null when the row has none. */
export function answerDeadlineMs(row: AnswerWindowRow): number | null {
  if (row.expires_at == null) return null;
  const at = Date.parse(row.expires_at);
  return Number.isFinite(at) ? at : null;
}

/** Epoch ms at which the window closes: the earlier of deadline and service limit. */
export function answerWindowClosesAtMs(row: AnswerWindowRow): number | null {
  const deadline = answerDeadlineMs(row);
  const limit = serviceLimitMs(row);
  if (deadline == null) return limit;
  if (limit == null) return deadline;
  return Math.min(deadline, limit);
}

/** The close as an ISO instant, for a client that rechecks a displayed request. */
export function answerWindowClosesAt(row: AnswerWindowRow): string | null {
  const at = answerWindowClosesAtMs(row);
  return at == null ? null : new Date(at).toISOString();
}

/**
 * The request is still waiting and its window is open at `nowMs`. A
 * Buddy-accepted quote is still open here: it waits for the traveller.
 */
export function answerWindowOpen(row: AnswerWindowRow, nowMs: number): boolean {
  if (!isOneOf(AWAITING_BUDDY_STATUSES, row.status)) return false;
  if (row.rab_quote_retired === true) return false;
  const closes = answerWindowClosesAtMs(row);
  return closes == null || nowMs < closes;
}

/** Open, and the Buddy has not already accepted the current quote version. */
export function awaitingBuddyAnswer(row: AnswerWindowRow, nowMs: number): boolean {
  if (!answerWindowOpen(row, nowMs)) return false;
  return row.rab_quote_version == null || row.rab_accepted_version !== row.rab_quote_version;
}
