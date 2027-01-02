/**
 * EventWaitlistSweeper
 *
 * Background job that expires stale waitlist spot-offers and promotes the next
 * eligible user in queue. When an RSVP is cancelled the next waitlisted user
 * gets a 24 h window (`offer_expires_at`) to accept via
 * POST /api/events/:id/waitlist/accept. If they do not act in time this sweeper
 * clears the expired offer and promotes the next person, so the freed seat is
 * never stranded.
 *
 * ── WHAT WAS WRONG, AND HOW IT WAS MEASURED ──────────────────────────────────
 * Three of the four supabase results in the per-event loop had their `.error`
 * DISCARDED. supabase-js RESOLVES on a database error rather than throwing, so
 * each of those reads/writes returned the same shape on failure as on an empty
 * success, and the enclosing try/catch never fired — it was dead code for all
 * three. Counted at runtime against a fake that answers `{data:null,error}`:
 *
 *   1. `await sc.from("event_waitlist").delete()…`
 *      The result was dropped entirely, then `expired_count += userIds.length`
 *      credited the sweep with clearing rows the database had refused to delete.
 *      Because the rows survived with `offer_expires_at` still in the past, the
 *      NEXT sweep read the same rows, "cleared" them again, and promoted ANOTHER
 *      user — the previously promoted one now has a non-null offer so the
 *      `IS NULL` queue query skips them and picks someone new. One freed seat,
 *      one promotion per sweep, forever. That is the double-promotion.
 *
 *   2. `const { data: nextRows } = await sc…select…is("offer_expires_at", null)`
 *      `error` was not even destructured. "Nobody is waiting" and "the waitlist
 *      is unreadable" were the SAME value, and the sweep reported success with
 *      the seat silently stranded until a human noticed.
 *
 *   3. `await sc.from("event_waitlist").update({ offer_expires_at })…`
 *      Unchecked, so the sweep logged "promoted next waitlisted users" for a
 *      write the database refused. The seat is stranded and the log says the
 *      opposite.
 *
 * And the status the health surface reads set `consecutiveFailures = 0` at the
 * end of every pass that did not throw — including a pass in which every single
 * event failed, since per-event errors were caught inside the loop.
 *
 * ── WHAT IT DOES NOW ─────────────────────────────────────────────────────────
 * Every result's `.error` is checked. The DELETE and the promotion UPDATE both
 * `.select()`, so the number of rows they ACTUALLY changed is known:
 *
 *   • the sweep promotes exactly as many users as the DELETE really freed, so
 *     two concurrent passes over the same expired rows cannot both promote —
 *     the loser's DELETE matches nothing and it promotes nothing;
 *   • the promotion UPDATE re-asserts `offer_expires_at IS NULL`, so a user who
 *     was promoted by a concurrent pass between the queue read and the write is
 *     not given a second, later-expiring offer;
 *   • an unreadable queue is `unreadable`, never `stranded` — the seat is left
 *     alone and retried next pass rather than written off;
 *   • (census-trust §30.6) the seat goes to the first ELIGIBLE users in queue
 *     order — the same `checkEventEligibility` gate every other way in runs
 *     (block, ban, verified, trust, age). An ineligible user is skipped and
 *     their row left alone; an event or eligibility read that fails makes the
 *     event `unreadable` and nobody is offered a place past the user the gate
 *     could not judge.
 *
 * `runSweep` RETURNS the counts. A sweeper that processed zero rows and one
 * that could not read the table are different values, and the tests assert the
 * counts rather than that the call resolved.
 *
 * Configuration (env vars)
 * ────────────────────────
 *   EVENT_WAITLIST_SWEEP_INTERVAL_HOURS — sweep interval (default: 1)
 *   EVENT_WAITLIST_SWEEP_STARTUP_DELAY_MS — delay before first run (default: 90 000)
 */

import { getServiceClient } from "./supabase.js";
import { logger as rootLogger } from "./logger.js";
import { eligibleWaitlisted, WAITLIST_PROMOTE_SCAN, notifyWaitlistOffer, claimWaitlistSeatForSweeper, settleAfterLapsedOffers, offerEachPlace } from "../routes/events.js"; import { offerStillStands, pushWaitlistOffer } from "./eventOfferPush.js"; import { whoMayHearOfEvent } from "./eventViewAccess.js";
import { readFlagState } from "./capability/schemaCapability.js"; import { readEveryRow } from "./moderationCounts.js"; import { offerEventStands } from "./pushRetrySafety.js"; // wave 5 follow-up B2: the four-state reader the routes use for events_waitlist_enabled
const logger = rootLogger.child({ service: "EventWaitlistSweeper" });
import { apiShutdown } from "./apiShutdown.js";
// ── Configuration ─────────────────────────────────────────────────────────────

function parseEnvFloat(raw: string | undefined, def: number): number {
  const v = raw !== undefined ? parseFloat(raw) : NaN;
  return Number.isFinite(v) && v > 0 ? v : def;
}

const SWEEP_INTERVAL_HOURS = parseEnvFloat(process.env["EVENT_WAITLIST_SWEEP_INTERVAL_HOURS"], 1);

export const SWEEP_INTERVAL_MS    = SWEEP_INTERVAL_HOURS * 60 * 60 * 1_000;
export const STARTUP_DELAY_MS     = parseEnvFloat(process.env["EVENT_WAITLIST_SWEEP_STARTUP_DELAY_MS"], 90_000);
export const OFFER_WINDOW_MS      = 24 * 60 * 60 * 1_000;

// ── Status ────────────────────────────────────────────────────────────────────

interface SweepStatus {
  lastRunAt: string | null;
  lastExpiredCount: number;
  consecutiveFailures: number;
}

const _status: SweepStatus = { lastRunAt: null, lastExpiredCount: 0, consecutiveFailures: 0 };
export function getSweepStatus(): Readonly<SweepStatus> { return { ..._status }; }
/** Reset status between test runs — not for production use. */
export function _resetStatus(): void {
  _status.lastRunAt = null;
  _status.lastExpiredCount = 0;
  _status.consecutiveFailures = 0;
}

// ── Result ────────────────────────────────────────────────────────────────────

export interface SweepPassResult {
  /** True when the pass did not run at all (no client). */
  skipped: boolean;
  reason: "no_client" | "error" | null;
  /** Expired-offer rows the initial read returned. */
  scanned: number;
  /** Distinct events those rows belong to. */
  events: number;
  /** Rows the DELETE actually removed — the seats this pass really freed. */
  cleared: number;
  /** Rows the promotion UPDATE actually changed. Never exceeds `cleared`. */
  promoted: number;
  /** Seats freed for which the queue was readable and empty. */
  stranded: number;
  /** Events whose queue could NOT be read — left for the next pass, not written off. */
  unreadable: number;
  /** Events whose DELETE or promotion UPDATE reported `.error`, or whose locked claim (claim_waitlist_seat, 3906) failed. */
  failed: number; held: number; contended: number; // held: seats this pass freed and offered to NOBODY — events_waitlist_enabled read off / absent, or could not be read (wave 5 follow-up B2), or a locked claim failed (sweeper lock lane); contended: seats the event lock found taken by another writer's offer or seat (sweeper lock lane)
  lastError: string | null;
}

const EMPTY: SweepPassResult = {
  skipped: true, reason: null,
  scanned: 0, events: 0, cleared: 0, promoted: 0, stranded: 0, unreadable: 0, failed: 0, held: 0, contended: 0,
  lastError: null,
};

// ── Core logic ────────────────────────────────────────────────────────────────

/**
 * Run one sweep pass.
 *
 * Accepts an optional `client` override so unit tests can inject a fake
 * Supabase client without a live connection. Production always uses the
 * module-level service client.
 */
export async function runSweep(opts?: { client?: any }): Promise<SweepPassResult> {
  // Use opts.client when explicitly provided (even null means "no client" in tests).
  // Fall back to the module-level service client for production.
  const sc: any = (opts !== undefined && "client" in opts) ? opts.client : getServiceClient();
  if (!sc) {
    logger.warn("service client not ready — skipping sweep");
    return { ...EMPTY, reason: "no_client" };
  }

  try {
    // Single clock read — the expiry cutoff and any new offer expiries derive
    // from the same instant so they can never disagree (split-clock risk).
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();

    // Fetch all expired offers: offer_expires_at < now AND offer_expires_at IS NOT NULL
    const { data: expired, error } = await sc
      .from("event_waitlist")
      .select("event_id, user_id")
      .not("offer_expires_at", "is", null)
      .lt("offer_expires_at", now);

    if (error) { throw error; }

    const rows = (expired as any[]) ?? [];
    if (rows.length === 0) {
      _status.lastRunAt = now;
      _status.lastExpiredCount = 0;
      _status.consecutiveFailures = 0;
      return { ...EMPTY, skipped: false };
    }

    // Group by event so we promote once per event after clearing all expired offers
    const byEvent = new Map<string, string[]>();
    for (const row of rows) {
      const eventId = row.event_id as string;
      if (!byEvent.has(eventId)) byEvent.set(eventId, []);
      byEvent.get(eventId)!.push(row.user_id as string);
    }

    const out: SweepPassResult = { ...EMPTY, skipped: false, scanned: rows.length, events: byEvent.size };
    const waitlistFlag = await readFlagState(sc, "events_waitlist_enabled"); if (waitlistFlag === "unreadable") logger.warn({ expired: rows.length }, "events_waitlist_enabled could not be read — lapsed offers are expired, NOBODY is promoted, the freed seats are HELD for the queue"); else if (waitlistFlag !== "on") logger.info({ flag: waitlistFlag, expired: rows.length }, "events_waitlist_enabled is off — lapsed offers are expired, nobody is promoted"); // wave 5 follow-up B2
    for (const [eventId, userIds] of byEvent) {
      try {
        // Remove expired-offer holders from the queue entirely — setting them to
        // null would cause them to be re-queued first by the IS NULL promotion query.
        //
        // `.select()` is load-bearing: postgrest returns no rows without it, and
        // "the DELETE removed nothing" would be indistinguishable from "the
        // DELETE removed everything". The count of rows it really removed is
        // the number of seats this pass freed, and therefore the number of
        // promotions it is entitled to make. A concurrent pass that read the
        // same expired rows deletes zero and promotes zero.
        //
        // The DELETE re-asserts the lapse it read. Between the read and this
        // statement the person may have been re-queued and offered the seat
        // again (a new, live offer on the same key); deleting by key alone
        // removed that live offer after its push had gone out.
        const { data: deleted, error: delErr } = await sc
          .from("event_waitlist")
          .delete()
          .eq("event_id", eventId)
          .in("user_id", userIds)
          .lt("offer_expires_at", now)
          .select("user_id");
        if (delErr) {
          // Previously discarded. The sweep credited itself with clearing these
          // rows, they survived with a past offer_expires_at, and every later
          // sweep promoted one more user for the same single seat.
          out.failed += 1;
          out.lastError = String(delErr.message ?? delErr);
          logger.error({ err: delErr, eventId, attempted: userIds.length },
            "expired-offer delete failed — seats NOT freed, no promotion attempted");
          continue;
        }
        const freed = Array.isArray(deleted) ? deleted.length : 0;
        out.cleared += freed;
        if (freed === 0) {
          // Another pass (or the accept route) got there first. Nothing was
          // freed here, so nothing may be promoted here.
          logger.info({ eventId, attempted: userIds.length },
            "expired offers already cleared by another writer — no promotion");
          continue;
        }
        logger.info({ eventId, expiredCount: freed }, "cleared expired waitlist offers");
        if (waitlistFlag !== "on") { out.held += freed; if (waitlistFlag === "unreadable") { out.unreadable += 1; out.lastError = "events_waitlist_enabled unreadable"; } else await settleAfterLapsedOffers(sc, eventId); continue; } // wave 5 follow-up B2: time expired the offer; the flag decides whether anyone is offered the seat
        // Promote up to the number of reservations we just freed — one per
        // seat actually freed — in queue order. The window reaches past
        // `freed` so an ineligible user near the head does not strand a seat.
        const { data: nextRows, error: nextErr } = await sc
          .from("event_waitlist")
          .select("user_id")
          .eq("event_id", eventId)
          .is("offer_expires_at", null)
          .order("position", { ascending: true })
          .limit(freed + WAITLIST_PROMOTE_SCAN);
        if (nextErr) {
          // `error` was not even destructured here. An unreadable queue read as
          // "nobody is waiting" and the freed seat was written off in silence.
          out.unreadable += 1;
          out.lastError = String(nextErr.message ?? nextErr);
          logger.error({ err: nextErr, eventId, freed },
            "waitlist queue unreadable — seats left unfilled for the next pass, NOT written off");
          continue;
        }

        // census-trust §30.6: the offer is gated like every other way in. The
        // event row is what the gate judges against, so an unreadable event
        // promotes nobody.
        const { data: evRow, error: evErr } = await sc.from("events").select("*").eq("id", eventId).maybeSingle();
        if (evErr) {
          out.unreadable += 1;
          out.lastError = String(evErr.message ?? evErr);
          logger.error({ err: evErr, eventId, freed }, "event unreadable — eligibility cannot be checked, nobody promoted");
          continue;
        }
        const queued = ((nextRows as any[]) ?? []).map((r) => r.user_id as string);
        const pick = evRow ? await eligibleWaitlisted(sc, evRow, queued, freed) : { ids: [] as string[], unavailable: false, message: null };
        if (pick.unavailable) {
          out.unreadable += 1;
          out.lastError = pick.message;
          logger.error({ eventId, freed, eligibleAhead: pick.ids.length },
            "waitlister eligibility unreadable — nobody at or behind them promoted");
        }
        const promoteIds = pick.ids;
        if (promoteIds.length === 0) {
          if (pick.unavailable) continue;
          out.stranded += freed;
          logger.info({ eventId, freed }, "queue exhausted — no one to promote"); await settleAfterLapsedOffers(sc, eventId); // the places are for everybody again
          continue;
        }

        const offerExpiresAt = new Date(nowMs + OFFER_WINDOW_MS).toISOString(); const lock = await promoteUnderEventLock(sc, out, eventId, promoteIds, freed, pick.unavailable, offerExpiresAt); if (lock.unlocked.length === 0) continue; // sweeper lock lane: under 3906 each pick is claimed under the event lock (promoteUnderEventLock, end of file); not established, lock.unlocked IS promoteIds and the UPDATE below runs exactly as before
        const { data: promotedRows, error: updErr } = await sc
          .from("event_waitlist")
          .update({ offer_expires_at: offerExpiresAt })
          .eq("event_id", eventId)
          .in("user_id", lock.unlocked)
          // Re-asserted so a user promoted by a concurrent pass between the read
          // above and this write is not handed a second, later-expiring offer.
          .is("offer_expires_at", null)
          .select("user_id");
        if (updErr) {
          // Unchecked, this logged "promoted next waitlisted users" for a write
          // the database refused.
          out.failed += 1;
          out.lastError = String(updErr.message ?? updErr);
          logger.error({ err: updErr, eventId, attempted: promoteIds.length },
            "promotion write failed — seats NOT filled");
          continue;
        }
        const promoted = Array.isArray(promotedRows) ? promotedRows.length : 0;
        out.promoted += promoted;
        if (promoted < freed - lock.settled && !pick.unavailable) out.stranded += freed - lock.settled - promoted;
        logger.info({ eventId, promotedCount: promoted, freed }, "promoted next waitlisted users"); for (const r of (promotedRows as any[]) ?? []) await notifyWaitlistOffer(sc, eventId, String(r.user_id), offerExpiresAt); for (const r of (promotedRows as any[]) ?? []) await pushWaitlistOffer(sc, eventId, String(r.user_id), logger, offerExpiresAt); // D33-11: every notice first, then the pushes // wave 5 follow-up B2: each person promoted is TOLD (the in-app row, as the route promoter does); it never throws
      } catch (evErr) {
        out.failed += 1;
        out.lastError = evErr instanceof Error ? evErr.message : String(evErr);
        logger.error({ err: evErr, eventId }, "failed to process expired offers for event");
      }
    }

    _status.lastRunAt = now;
    // The seats this pass really freed, not the rows it hoped to free.
    _status.lastExpiredCount = out.cleared;
    // A pass in which every event failed used to reset this to 0 because the
    // per-event catch kept the top-level try from firing. A partial failure is
    // still a failure for the health surface.
    if (out.failed > 0 || out.unreadable > 0) {
      _status.consecutiveFailures += 1;
      logger.warn({ ...out }, "event waitlist sweep completed with failures");
    } else {
      _status.consecutiveFailures = 0;
    }
    return out;
  } catch (err) {
    _status.consecutiveFailures += 1;
    logger.error({ err, consecutiveFailures: _status.consecutiveFailures }, "event waitlist sweep failed");
    return { ...EMPTY, reason: "error", lastError: err instanceof Error ? err.message : String(err) };
  }
}

// ── Scheduler ─────────────────────────────────────────────────────────────────

let _timer: ReturnType<typeof setTimeout> | null = null; let _generation = 0; // which loop is current: a pass re-arms only if no stop() came after its own start(), so a stop()/start() mid-pass cannot leave two loops (schedulerRestartDuringPass.test.ts)

export function startEventWaitlistSweeper(): void {
  if (_timer !== null) return; // already started

  logger.info({ startupDelayMs: STARTUP_DELAY_MS, intervalMs: SWEEP_INTERVAL_MS }, "EventWaitlistSweeper scheduled");

  const generation = ++_generation; _timer = setTimeout(function tick() {
    apiShutdown.job(() => runSweep().then(tellOfOffers).then(() => apiShutdown.stopping() ? undefined : offerToOpenQueues()).finally(() => {
      if (_timer !== null && generation === _generation) { _timer = setTimeout(tick, SWEEP_INTERVAL_MS); _timer.unref?.(); } // a stop() during the run must not re-arm
    }));
  }, STARTUP_DELAY_MS); _timer.unref?.(); // never keep a process alive for a scheduler: the server does that
}

export function stopEventWaitlistSweeper(): void {
  _generation += 1; if (_timer !== null) { clearTimeout(_timer); _timer = null; }
}

/** Test hook: is a timer currently scheduled? */
export function _eventWaitlistSweeperArmed(): boolean {
  return _timer !== null;
}

// ── Wave 5 follow-up B2: the flag, and the person promoted is told ───────────
//
// events_waitlist_enabled, read ONCE per pass through readFlagState (the
// four-state reader the routes use), after the expired offers are found:
//   on                 → as before: the lapsed offers are cleared and the next
//                        eligible users promoted; each promoted person is now
//                        TOLD through notifyWaitlistOffer (routes/events.ts),
//                        the durable in-app row the route promoter writes. It
//                        never throws and never undoes the claim.
//   off / absent       → the lapsed offers are still cleared (time decided
//                        that), NOBODY is promoted, `held` counts the seats. A
//                        disabled waitlist does nothing; this pass is clean. The event opens again when no other offer is out (settleAfterLapsedOffers).
//   unreadable         → as off, and the pass is NOT clean: `unreadable` counts
//                        the event, `consecutiveFailures` rises, warn. The seat
//                        is HELD (the event's state is not touched here); the
//                        next syncEventState that reads the flag ON offers it
//                        to the queue (offerFreedSeatToQueue), not this sweeper:
//                        a held seat has no offer, so no later pass sees it.
// Before this, the sweeper promoted whatever the flag said, and told nobody.

// ── Sweeper lock lane (2026-10-18): the sweeper's claim takes 3906's event lock ───
//
// The promotion above was one unlocked UPDATE over the picks (`.in("user_id", promoteIds).is("offer_expires_at", null)`).
// It counts nothing. A route's catch-up treats a LAPSED offer as no offer, so when a route had already offered the lapsed
// offer's seat to the queue head, this pass deleted the lapsed row, read the queue (now headed by the next person) and
// offered the same seat again: two offers for one seat, in the same instant or minutes apart. promoteUnderEventLock
// claims each pick, in queue order, through claimWaitlistSeatForSweeper (routes/events.ts): the routes' own probe, their
// process-wide memo (a route's verdict is the sweeper's, and the other way round), and claim_waitlist_seat (migration
// 3906), which locks the event row and claims only while going + live offers < max_attendees.
//   not established (missing, unknown, no `.rpc`): `unlocked` IS promoteIds and the UPDATE above runs exactly as before —
//                 the same statement and the same counts. The probe is the only addition: at most once per
//                 ABSENT_TTL_MS per process, shared with the routes, and it writes nothing;
//   claimed     → promoted, and the person is TOLD (notifyWaitlistOffer), as the unlocked path tells them;
//   taken       → `contended`: the lock found no free seat, or the row not claimable — another writer's offer or seat
//                 holds it. Not stranded, not a failure. The next pick is still tried: the lock decides whether a seat
//                 is free;
//   no_event    → the event is gone: this pick and the rest are `stranded`;
//   failed      → the seat is HELD: `failed` counts the event (consecutiveFailures rises), `held` the seats this pick and
//                 the picks after it would have had, lastError says why. Nobody further is offered, and the unlocked
//                 UPDATE is NEVER run after it: a lost answer may already have committed the offer. As for a seat held
//                 under an unreadable flag, the next syncEventState that reads the flag ON offers it to the queue;
//   vanished    → a locked call that answers PGRST202 / 42883 ran nothing (the routes' rule): this pick and the rest go
//                 through the UPDATE above, and `settled` tells its stranded arithmetic what the lock already decided.
// Seats with no eligible pick are stranded as before (not when the eligibility read failed: that event is `unreadable`).
async function promoteUnderEventLock(sc: any, out: SweepPassResult, eventId: string, promoteIds: string[], freed: number, pickUnavailable: boolean, offerExpiresAt: string): Promise<{ unlocked: string[]; settled: number }> {
  const claimed: string[] = [];
  let taken = 0;
  let unlocked: string[] = [];
  for (let i = 0; i < promoteIds.length && !apiShutdown.stopping(); i++) {
    const userId = promoteIds[i]!;
    const claim = await claimWaitlistSeatForSweeper(sc, eventId, userId, offerExpiresAt, logger);
    if (claim.kind === "unlocked") {
      if (i === 0) return { unlocked: promoteIds, settled: 0 };
      unlocked = promoteIds.slice(i);
      break;
    }
    if (claim.kind === "claimed") { claimed.push(userId); continue; }
    if (claim.kind === "taken") { taken += 1; continue; }
    if (claim.kind === "no_event") {
      out.stranded += promoteIds.length - i;
      logger.info({ eventId, freed }, "the event is gone under the lock — nobody promoted");
      break;
    }
    out.failed += 1; out.held += promoteIds.length - i; out.lastError = claim.message;
    logger.error({ eventId, userId, freed, held: promoteIds.length - i, err: claim.message },
      "locked promotion claim failed — the seats are HELD: nobody further offered, the unlocked claim NOT run");
    break;
  }
  out.promoted += claimed.length; out.contended += taken;
  if (unlocked.length === 0 && !pickUnavailable) out.stranded += freed - promoteIds.length;
  logger.info({ eventId, promotedCount: claimed.length, contended: taken, freed }, "promoted next waitlisted users under the event lock");
  for (const userId of claimed) await notifyWaitlistOffer(sc, eventId, userId, offerExpiresAt); for (const userId of claimed) await pushWaitlistOffer(sc, eventId, userId, logger, offerExpiresAt); // D33-11: every in-app notice is written before the first push, which can hang; a restart then loses pushes only
  return { unlocked, settled: claimed.length + taken };
}

/**
 * When a limit is lifted, the server that took the request offers the places one after another, after its answer
 * (offerPlacesToQueue in routes/events.ts). If it stops before the last one, the event is open and those who still wait
 * hear nothing. So each pass goes on with the queue of every event that is open and has not begun. It never throws.
 */
async function offerToOpenQueues(): Promise<void> {
  try {
    const sc: any = getServiceClient();
    if (!sc) return;
    const waiting = await readEveryRow((from, to, count) => sc.from("event_waitlist").select("event_id, events!inner(state, starts_at)", { count })
      .is("offer_expires_at", null).eq("events.state", "open").eq("events.rsvp_closed", false).order("event_id").order("user_id").range(from, to));
    if (waiting.error || !waiting.data) { logger.error({ err: waiting.error }, "the queues of open events could not be read — the next pass tries again"); return; }
    for (const eventId of new Set(waiting.data.filter((r) => offerEventStands(r.events, Date.now())).map((r) => String(r.event_id)))) {
      try { await offerEachPlace(sc, eventId); } catch (err) { logger.error({ err, eventId }, "open event: the offers to its queue stopped — the next pass goes on"); }
    }
  } catch (err) { logger.error({ err }, "the queues of open events were not looked at — the next pass tries again"); }
}

/** Whoever makes an offer tells its person at once. An offer that is older than this and has no notice is told here. */
const TOLD_WITHIN_MS = 60_000;

/**
 * An offer is stored first, and its person is told after that. If the server stops in between, somebody holds a place for a
 * day and does not know it. So each pass looks for running offers without a notice, and tells those people. It never throws.
 */
async function tellOfOffers(): Promise<void> {
  try {
    const sc: any = getServiceClient();
    if (!sc) return;
    const nowMs = Date.now(), now = new Date(nowMs).toISOString(), madeBefore = new Date(nowMs + OFFER_WINDOW_MS - TOLD_WITHIN_MS).toISOString();
    const offers = await readEveryRow((from, to, count) => sc.from("event_waitlist").select("event_id, user_id, offer_expires_at, events!inner(state, starts_at)", { count })
      .gt("offer_expires_at", now).lt("offer_expires_at", madeBefore).order("event_id").order("user_id").range(from, to));
    if (offers.error || !offers.data) { logger.error({ err: offers.error }, "the running offers could not be read — the next pass looks whether everybody was told"); return; }
    const open = offers.data.filter((r) => offerEventStands(r.events, nowMs));
    const offerOf = (userId: unknown, eventId: unknown, expiresAt: unknown) => `${userId} ${eventId} ${Date.parse(String(expiresAt))}`;
    for (let i = 0; i < open.length; i += 100) {
      const some = open.slice(i, i + 100);
      const notices = await readEveryRow((from, to, count) => sc.from("notifications").select("user_id, metadata", { count })
        .eq("event_type", "event.waitlist_offer").in("user_id", [...new Set(some.map((r) => r.user_id))]).gt("expires_at", now).order("id").range(from, to));
      if (notices.error || !notices.data) { logger.error({ err: notices.error }, "the notices of the running offers could not be read — nobody is told twice, the next pass looks again"); return; }
      const told = new Set(notices.data.map((n) => offerOf(n.user_id, n.metadata?.eventId, n.metadata?.offerExpiresAt)));
      for (const r of some.filter((o) => !told.has(offerOf(o.user_id, o.event_id, o.offer_expires_at)))) await tellOfOffer(sc, String(r.event_id), String(r.user_id), new Date(r.offer_expires_at).toISOString());
    }
  } catch (err) { logger.error({ err }, "whether everybody was told of their offer was not looked at — the next pass tries again"); }
}

/** Tells this person of their offer, if it still stands and they may hear of the event. Only who writes the notice sends the push. */
async function tellOfOffer(sc: any, eventId: string, userId: string, offerExpiresAt: string): Promise<void> {
  try {
    if (await offerStillStands(sc, eventId, userId, offerExpiresAt, Date.now()) !== true || !(await whoMayHearOfEvent(sc, eventId, [userId])).has(userId)) return;
    if (await notifyWaitlistOffer(sc, eventId, userId, offerExpiresAt)) await pushWaitlistOffer(sc, eventId, userId, logger, offerExpiresAt);
  } catch (err) { logger.error({ err, eventId, userId }, "a person with an offer could not be told — the next pass tries again"); }
}
