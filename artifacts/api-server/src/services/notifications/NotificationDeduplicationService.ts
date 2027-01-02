/**
 * NotificationDeduplicationService
 *
 * Prevents duplicate / spammy notifications:
 *  - Coalesces repeated "new message" events within a configurable window.
 *  - Throttles nearby-recommendation events (1 per location per interval).
 *  - Rate-limits Compass suggestions (max N per day).
 *  - Deduplicates on (user_id, category, source_type, source_id) within a rolling window — and (census-telegraph T397) on the UNDERLYING causal event, across every category (rule 0b, hasCausalDuplicate).
 *
 * ── THE ROLLING WINDOW IS WHERE TELEGRAPH §19'S PRIORITY BANDS LAND ──────────
 * §19 declares six attention bands (P0 Safety … P5 AI), and census-telegraph
 * T255 measured what they were worth: `important` "carries no delivery
 * difference from `normal` — only `urgent` changes behaviour. It is a label,
 * not a priority."
 *
 * The band is NOT allowed to change delivery: NotificationPreferenceService
 * draws the override line at `urgent` + `admin` on purpose, and a meetup moving
 * is not a reason to wake somebody at 3am. What a band legitimately changes is
 * HOW LONG one notification SUPPRESSES the next, and rule 4 below is the only
 * place that number lived. It was one flat 30 minutes for everything, which
 * meant a second safety alert was a duplicate of the first, and "the meetup
 * moved to 8" then "the meetup moved to the other bar" was one notification.
 *
 * `dedupeWindowFor` (domain/telegraph/policies/attentionLadder.ts) supplies the
 * per-band number. Its three answers are three different instructions and the
 * difference is load-bearing:
 *   undefined -> the ladder does not claim this event; keep the 30-minute default
 *   0         -> P0; never suppress
 *   null      -> P4; not persisted at all
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js";
import { dedupeWindowFor } from "../../domain/telegraph/policies/attentionLadder.js"; import { essentialAttemptKey, takeEssentialAttempt } from "./essentialAttemptBudget.js";

const logger = rootLogger.child({ service: "NotificationDeduplicationService" });

const COALESCE_WINDOW_MS = 5 * 60 * 1000;          // 5 minutes for message coalescence
const NEARBY_THROTTLE_MS = 60 * 60 * 1000;          // 1 hour for nearby recommendations
const COMPASS_DAILY_LIMIT = 3;                        // max Compass suggestions per day
const DEFAULT_DEDUP_WINDOW_MS = 30 * 60 * 1000;     // 30 minutes for general dedup

export interface DeduplicationResult {
  isDuplicate: boolean;
  reason?: string; /** Not a duplicate: every ledger rule this decision READ and PASSED, for the guarded insert to re-check under the recipient's lock in the same transaction as the write (NotificationLedgerFence, file foot). Non-enumerable (withFence): the answer's observable shape is unchanged. */ fence?: NotificationLedgerFence[];
}

export class NotificationDeduplicationService {
  constructor(private readonly db: SupabaseClient) {}

  /**
   * Check whether a notification should be suppressed as a duplicate.
   * Returns { isDuplicate: true } when the notification should be skipped.
   */
  async check(params: {
    userId: string;
    category: string;
    eventType: string;
    sourceType?: string;
    sourceId?: string; /** OD-1012-LAY-1/4a: an essential warning — an unreadable ledger does not suppress it; its attempts are bounded instead (rule 4, essentialAttemptBudget.ts). */ essential?: boolean; /** OD-1012-LAY-1 (V-L99 D1): rows written before this instant are not duplicates of this one — something newer superseded them; `unknown` = that could not be read (rule 4). */ notBefore?: string | 'unknown'; /** census-telegraph T397: the UNDERLYING event this notification is about (causalEventIdOf, file foot). Any notification to this user carrying the same id, in ANY category, makes this one a duplicate (rule 0b). */ causalEventId?: string;
  }): Promise<DeduplicationResult> {
    const { userId, category, eventType, sourceType, sourceId } = params; const fence: NotificationLedgerFence[] = []; /* the ledger rules passed below, re-checked atomically at insert */ let capped = false; const unreadable = params.essential === true ? () => { const ok = takeEssentialAttempt(essentialAttemptKey(params)); capped = !ok; return ok; } : 'duplicate' as const; // OD-1012-LAY-4a: an essential is ATTEMPTED on an unreadable ledger, within a bound (essentialAttemptBudget.ts)

    // 0. §19 P4 — "realtime only; no persistent push". A band the ladder marks
    // as not persisted must not reach the notifications table at all. Nothing
    // maps to P4 today (there is deliberately no typing template anywhere in
    // this repository, T258), so this is a guard against one being added and
    // quietly acquiring a push path rather than a branch with live traffic.
    const ladderWindowMs = dedupeWindowFor(eventType);
    if (ladderWindowMs === null) {
      logger.debug('dedup: ephemeral band is not persisted');
      return { isDuplicate: true, reason: 'ephemeral_not_persisted' };
    } if (ladderWindowMs !== 0 && isCausalEventId(params.causalEventId) && await this.hasCausalDuplicate(userId, params.causalEventId, unreadable, fence)) { logger.debug('dedup: the same causal event already notified this user'); return { isDuplicate: true, reason: capped ? 'essential_attempt_cap' : 'causal_duplicate' }; } // 0b. census-telegraph T397 (§30A.6): one underlying event, one notification, whatever category reports it — see hasCausalDuplicate. P0 is exempt (never suppressed).

    // 1. Message coalescing: suppress repeated "new message" for the same thread.
    // The window comes from the ladder (P2 = 5 minutes, the same number this
    // rule always used) so that the constant and the band cannot drift apart.
    if (category === 'telegraph' && eventType === 'telegraph.message' && sourceId) {
      const isDup = await this.hasRecentNotification(userId, category, sourceType ?? 'thread', sourceId, ladderWindowMs ?? COALESCE_WINDOW_MS, undefined, 'duplicate', undefined, { fence, reason: 'message_coalesced' });
      if (isDup) {
        logger.debug('dedup: coalescing telegraph.message');
        return { isDuplicate: true, reason: 'message_coalesced' };
      }
    }

    // 2. Nearby throttle for location notifications
    if (category === 'location' && (eventType === 'location.nearby_traveler' || eventType === 'airport.traveler_nearby')) {
      const isDup = await this.hasRecentNotification(userId, category, sourceType ?? 'area', sourceId ?? '', NEARBY_THROTTLE_MS, undefined, 'duplicate', undefined, { fence, reason: 'nearby_throttled' });
      if (isDup) {
        logger.debug('dedup: throttling nearby recommendation');
        return { isDuplicate: true, reason: 'nearby_throttled' };
      }
    }

    // 3. Compass daily rate limit
    if (category === 'compass' && eventType === 'compass.recommendation') {
      const count = await this.countTodayNotifications(userId, category, fence);
      if (count >= COMPASS_DAILY_LIMIT) {
        logger.debug({ count }, 'dedup: compass daily limit reached');
        return { isDuplicate: true, reason: 'compass_rate_limited' };
      }
    }

    // 4. General deduplication on (user, category, eventType, sourceType, sourceId).
    // event_type must be part of the match: different events about the same
    // source (e.g. trip.invite then trip.reminder for one trip) are not
    // duplicates of each other and must not suppress one another.
    //
    // The window is the ladder's when the ladder claims the event, and the flat
    // default otherwise. `0` — P0 safety — skips the check entirely: a second
    // SOS is not a duplicate of the first, and the cost of being wrong in that
    // direction is unbounded, whereas the cost of a repeated safety push is an
    // annoyed traveller who is still alive to be annoyed.
    if (sourceType && sourceId) {
      const windowMs = ladderWindowMs ?? DEFAULT_DEDUP_WINDOW_MS;
      if (windowMs > 0) {
        const isDup = await this.hasRecentNotification(userId, category, sourceType, sourceId, windowMs, eventType, unreadable, params.notBefore, { fence, reason: 'general_dedup' });
        if (isDup) {
          logger.debug({ windowMs }, 'dedup: general dedup hit');
          return { isDuplicate: true, reason: capped ? 'essential_attempt_cap' : 'general_dedup' };
        }
      }
    }

    return withFence({ isDuplicate: false }, fence);
  }

  /**
   * Has an equivalent notification already been written inside the window?
   *
   * ── AN UNREADABLE LEDGER IS A DUPLICATE ───────────────────────────────────
   * supabase-js RESOLVES on a DB error rather than throwing, so the `catch`
   * below — and its "DB check failed, allowing notification" log — could never
   * fire for the case it was written for: a PostgREST/Postgres failure came
   * back as `{ data: null, error }`, `Array.isArray(null)` was false, and the
   * function answered "not a duplicate" SILENTLY. Every coalescing rule in
   * `check()` (telegraph message bursts, nearby-traveler throttling, the
   * general per-source dedupe) then let the notification through, once per
   * event, for as long as the table stayed unreadable.
   *
   * An unknown ledger now answers `true` — treat as already sent. The direction
   * is not arbitrary: the row this check exists to avoid duplicating is written
   * to `notifications`, the very table that just failed to read, so a read
   * failure is overwhelmingly a write failure too and suppressing costs a
   * notification that was not going to be persisted anyway. Duplicated push
   * spam, by contrast, is delivered, durable and impossible to recall.
   */
  private async hasRecentNotification(
    userId: string,
    category: string,
    sourceType: string,
    sourceId: string,
    windowMs: number,
    eventType?: string, onUnreadable: 'duplicate' | (() => boolean) = 'duplicate', notBefore?: string | 'unknown', fenceTo?: LedgerFenceSink, // OD-1012-LAY-1/4a: only an ESSENTIAL caller passes a budget — true = attempt it (bounded), false = the bound is reached; notBefore: see below
  ): Promise<boolean> {
    let readSince: string | null = null; const fenceRecent = (exceptIds: string[]) => { if (fenceTo && readSince) fenceTo.fence.push({ rule: 'recent', reason: fenceTo.reason, category, source_type: sourceType, source_id: sourceId, event_type: eventType ?? null, since: readSince, except_ids: exceptIds }); }; try {
      // OD-1012-LAY-1 (verifier V-L99 D1): a caller may say that a row written
      // BEFORE an instant is not a duplicate of this one, because something newer
      // superseded it (a layover "leave now" after an intervening "you have more
      // time"). The window then starts at the later of the two. `unknown` = the
      // caller could not read whether anything superseded the row: a row found is
      // then answered as an UNREADABLE ledger is — an essential is attempted
      // within its bound, anything else stays a duplicate.
      const windowStartMs = Date.now() - windowMs;
      const notBeforeMs = notBefore && notBefore !== 'unknown' ? Date.parse(notBefore) : NaN;
      const since = new Date(Number.isFinite(notBeforeMs) && notBeforeMs > windowStartMs ? notBeforeMs : windowStartMs).toISOString();
      readSince = since; let query = this.db
        .from('notifications')
        .select('id')
        .eq('user_id', userId)
        .eq('category', category)
        .eq('source_type', sourceType)
        .eq('source_id', sourceId);
      // notifications.event_type is NOT NULL (0062_notifications_schema.sql) and
      // always written by NotificationService.create — safe to match on.
      if (eventType) {
        query = query.eq('event_type', eventType);
      }
      const { data, error } = await query
        .gt('created_at', since)
        .limit(notBefore === 'unknown' && onUnreadable !== 'duplicate' ? ESSENTIAL_OBSERVED_LIMIT + 1 : 1); // essential + supersession unknown: a found row is attempted past, so the guarded insert must know WHICH rows were seen
      if (error) {
        if (onUnreadable === 'duplicate') { logger.warn('dedup: DB check failed, suppressing as duplicate'); return true; }
        const attempt = onUnreadable(); if (attempt && notBefore !== 'unknown') fenceRecent([]); logger.warn({ essential: true }, attempt ? 'dedup: DB check failed, ESSENTIAL warning attempted (bounded)' : 'dedup: DB check failed, ESSENTIAL warning NOT attempted: bounded-attempt cap reached'); return !attempt;
      }
      const found = Array.isArray(data) && data.length > 0;
      if (found && notBefore === 'unknown' && onUnreadable !== 'duplicate') {
        const attempt = onUnreadable();
        // An incomplete exception list would treat an older, possibly
        // superseded row as a concurrent winner. Preserve the existing
        // bounded essential attempt when the window cannot be enumerated.
        if (attempt && data.length <= ESSENTIAL_OBSERVED_LIMIT) {
          fenceRecent((data as Array<{ id: string }>).map((r) => r.id));
        }
        logger.warn({ essential: true }, attempt ? 'dedup: a prior row exists but whether it was superseded is unknown — ESSENTIAL warning attempted (bounded)' : 'dedup: superseded unknown, ESSENTIAL warning NOT attempted: bounded-attempt cap reached'); return !attempt;
      }
      if (!found) fenceRecent([]); return found;
    } catch (err) {
      if (onUnreadable === 'duplicate') { logger.warn('dedup: DB check threw, suppressing as duplicate'); return true; }
      const attempt = onUnreadable(); if (attempt && notBefore !== 'unknown') fenceRecent([]); logger.warn({ essential: true }, attempt ? 'dedup: DB check threw, ESSENTIAL warning attempted (bounded)' : 'dedup: DB check threw, ESSENTIAL warning NOT attempted: bounded-attempt cap reached'); return !attempt;
    }
  }

  /**
   * How many notifications of this category has the user already had today?
   *
   * ── SAME LEDGER, SAME DIRECTION ───────────────────────────────────────────
   * `hasRecentNotification` above was fixed to answer "already sent" when the
   * notifications table cannot be read. This function is the OTHER half of the
   * same ledger and it disagreed: `const { data } = await …` discarded the
   * error, `Array.isArray(null)` was false, and an unreadable table counted as
   * ZERO notifications sent today — i.e. the Compass daily cap read as "no
   * budget used" and every Compass suggestion went out, uncapped, for as long
   * as the table stayed unreadable. The `catch { return 0 }` could never fire
   * for that case either: supabase-js RESOLVES on a database error.
   *
   * An unknown count now answers COMPASS_DAILY_LIMIT — treat the budget as
   * spent. Same asymmetry as its sibling: a suppressed suggestion is a
   * suggestion the user can still get tomorrow; a burst of delivered pushes
   * cannot be recalled.
   */
  private async countTodayNotifications(userId: string, category: string, fence?: NotificationLedgerFence[]): Promise<number> {
    try {
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const { data, error } = await this.db
        .from('notifications')
        .select('id')
        .eq('user_id', userId)
        .eq('category', category)
        .gt('created_at', startOfDay.toISOString());
      if (error) {
        logger.warn('dedup: daily-count read failed, treating the daily budget as spent');
        return COMPASS_DAILY_LIMIT;
      }
      if (!Array.isArray(data)) return 0; fence?.push({ rule: 'daily_count', reason: 'compass_rate_limited', category, since: startOfDay.toISOString(), limit: COMPASS_DAILY_LIMIT }); return data.length;
    } catch (err) {
      logger.warn('dedup: daily-count read threw, treating the daily budget as spent');
      return COMPASS_DAILY_LIMIT;
    }
  }

  /**
   * census-telegraph T397 — §30A.6: "Deduplicate notifications by underlying
   * causal event. A single Plan change must not create redundant Plan, Trip,
   * Telegraph, and Compass notifications."
   *
   * Every other rule in `check()` keys on the notification's OWN coordinates
   * (category, event type, source), so two producers in two categories that
   * report one change can never match each other — which is exactly the
   * redundancy the clause names. This rule keys on the EVENT: a producer that
   * passes `causalEventId` (minted by `causalEventIdOf` from the change itself,
   * never from the producer's category) asks "has this person already been told
   * about this event, by anyone?", and the id is persisted in
   * `notifications.metadata.causal_event_id` by NotificationService.create so the
   * next producer can find it. No category, event-type or source filter, on
   * purpose.
   *
   * The window is a query bound, not a policy: one event's notifications are
   * produced within seconds of each other, and a day is far past any of them.
   * An UNREADABLE ledger answers exactly as `hasRecentNotification` does — a
   * duplicate, except that an essential warning is attempted within its bound.
   */
  private async hasCausalDuplicate(
    userId: string,
    causalEventId: string,
    onUnreadable: 'duplicate' | (() => boolean), fence?: NotificationLedgerFence[],
  ): Promise<boolean> { const since = new Date(Date.now() - CAUSAL_DEDUP_WINDOW_MS).toISOString(); const fenceCausal = () => { fence?.push({ rule: 'causal', reason: 'causal_duplicate', causal_event_id: causalEventId, since }); }; // one instant for the read and the guarded insert
    const unknown = (err: unknown): boolean => {
      if (onUnreadable === 'duplicate') { logger.warn('dedup: causal-event read failed, suppressing as duplicate'); return true; }
      const attempt = onUnreadable(); if (attempt) fenceCausal(); logger.warn({ essential: true }, attempt ? 'dedup: causal-event read failed, ESSENTIAL warning attempted (bounded)' : 'dedup: causal-event read failed, ESSENTIAL warning NOT attempted: bounded-attempt cap reached'); return !attempt;
    };
    try {
      // since: computed once above, shared with the fence
      const { data, error } = await this.db
        .from('notifications')
        .select('id')
        .eq('user_id', userId)
        .eq('metadata->>causal_event_id', causalEventId)
        .gt('created_at', since)
        .limit(1);
      if (error || !Array.isArray(data)) return unknown(error ?? 'not a row list');
      if (data.length === 0) fenceCausal(); return data.length > 0;
    } catch (err) {
      return unknown(err);
    }
  }
}

/** census-telegraph T397: how far back the causal rule looks — a query bound (see hasCausalDuplicate). */
export const CAUSAL_DEDUP_WINDOW_MS = 24 * 60 * 60 * 1000;

const CAUSAL_ID = /^[A-Z][A-Z_]{1,40}:[A-Za-z0-9._:-]{1,200}(@[A-Za-z0-9._:-]{1,64})?$/;

/** A causal event id this service will act on: the shape `causalEventIdOf` mints, nothing else. */
export function isCausalEventId(v: unknown): v is string {
  return typeof v === 'string' && CAUSAL_ID.test(v);
}

/**
 * census-telegraph T397 — the ONE way a producer names the underlying event.
 *
 * Built from the CHANGE, never from the producer: the object that changed (its
 * §5 family, upper case, and its id) and, where the source domain versions its
 * changes, the version the change produced. So the Plan, Trip, Telegraph and
 * Compass producers reporting one Plan change compute the same id — `PLAN:<id>@<version>`
 * — without knowing about each other, and the second one to reach a person is
 * a duplicate. A coordination act is its own event: the message that records it
 * (`MESSAGE:<id>`). Returns null for anything that would not round-trip through
 * `isCausalEventId`, so a malformed id is never stored as if it named an event.
 */
export function causalEventIdOf(e: { objectType: string; objectId: string; version?: string | number | null }): string | null {
  const v = e.version === undefined || e.version === null || e.version === '' ? '' : `@${String(e.version)}`;
  const id = `${e.objectType}:${e.objectId}${v}`;
  return isCausalEventId(id) ? id : null;
}


/**
 * ── ONE DECISION, ONE WRITE, ACROSS PROCESSES ────────────────────────────────
 * Every rule in `check()` is a READ of the ledger followed, much later, by the
 * insert in NotificationService.createDetailed. Two API workers handling the
 * same event could both read "nothing yet" and both insert (lab S6.1: 201, 201,
 * two stored notices, two pushes). A fence is the decision made portable: each
 * ledger rule this decision read and PASSED, with the exact instant its window
 * started (`since`, the app clock, the supersession time already folded in).
 * The guarded insert (`notification_insert_unless_duplicate`) takes the
 * recipient's transaction-scoped lock, re-evaluates every fence entry against
 * the committed ledger, and writes only if all still pass — so the second of
 * two concurrent producers is answered `duplicate`, by the same rule and window
 * the first one passed. Nothing here is a time bucket, a permanent unique key or
 * a process-local lock: the windows still roll, and the lock is the database's.
 *
 *   causal       rule 0b: same `metadata.causal_event_id`, any category
 *   recent       rules 1, 2, 4: same category/source (and event type for rule 4)
 *                inside the window; `except_ids` = rows an essential warning was
 *                deliberately attempted past (supersession unknown)
 *   daily_count  rule 3: the Compass budget for the day
 *
 * Rules that never read the ledger (P4 ephemeral, P0 safety) add nothing: a P0
 * alert is never suppressed, so there is nothing to re-check.
 */
export type NotificationLedgerFence =
  | { rule: 'causal'; reason: 'causal_duplicate'; causal_event_id: string; since: string }
  | { rule: 'recent'; reason: string; category: string; source_type: string; source_id: string; event_type: string | null; since: string; except_ids: string[] }
  | { rule: 'daily_count'; reason: 'compass_rate_limited'; category: string; since: string; limit: number };

type LedgerFenceSink = { fence: NotificationLedgerFence[]; reason: string };

/** How many prior rows an essential warning reads when it may be attempted past them (supersession unknown). */
const ESSENTIAL_OBSERVED_LIMIT = 50;

/**
 * The fence rides on the not-duplicate answer as a NON-enumerable property: `check()` still answers
 * exactly `{ isDuplicate: false }` to every reader that compares or serialises it, and
 * NotificationService.createDetailed (its one production caller) reads `result.fence`.
 */
function withFence(result: DeduplicationResult, fence: NotificationLedgerFence[]): DeduplicationResult {
  Object.defineProperty(result, 'fence', { value: fence, enumerable: false, writable: false, configurable: false });
  return result;
}
