/**
 * RentBuddyRequestSweeper
 *
 * Drives the three time-based transitions in the Rent-a-Buddy booking
 * lifecycle. The logic already existed, as the body of
 * POST /api/internal/buddy-requests/expire — but **nothing ever called it**.
 * The endpoint is secret-gated and referenced only from a test; src/index.ts
 * starts ~25 named schedulers and this was not one of them. Whether an external
 * cron hit it in production was not determinable from the code, and the route's
 * own comment ("Call on a schedule (cron / Supabase pg_cron / external
 * scheduler)") shows it was always meant to be driven by something.
 *
 * If nothing drove it, then on the day real bookings start:
 *   - no unanswered request ever expires (they sit in `requested`/`pending`
 *     past `expires_at` forever),
 *   - no dispute window ever closes, so a booking awaiting traveller
 *     confirmation never auto-completes and the buddy is never paid out,
 *   - no reported no-show ever escalates past its grace period, so the dispute
 *     that should follow is never opened.
 *
 * The logic is extracted here verbatim so the HTTP endpoint and the scheduler
 * share ONE implementation — the endpoint stays (it is useful for manual
 * replay and for an external cron), but it now delegates. Duplicating it would
 * guarantee the two drift.
 *
 * Fail-soft: each phase is independently guarded (its own try/catch), so one
 * failing phase never prevents the others — the header once promised this but
 * only phase 1 delivered it; phases 2 and 3 called `await …from(…)` bare, so a
 * thrown rejection in phase 2 skipped phase 3 and aborted the whole sweep. All
 * phases now wrap their own work. Counts are returned so the caller can log or
 * assert on them.
 *
 * A fourth phase expires stale open marketplace rows — pending
 * `rent_buddy_offers` and open `rent_buddy_requests` past their own `expires_at`
 * — which nothing else swept (offer expiry was only ever applied lazily, at
 * accept-time). It is idempotent (an expired row no longer matches the filter),
 * bounded (one capped batch per table per pass; the backlog drains over
 * successive passes), and gated behind the Rent-a-Buddy master flag
 * (`rent_buddy_enabled`, read fail-closed) so it is a no-op while the feature is
 * off — unlike phases 1–3, which govern already-created bookings and stay
 * ungated as before.
 *
 * Configuration (env vars)
 * ────────────────────────
 *   RAB_REQUEST_SWEEP_INTERVAL_MINUTES  — sweep interval        (default: 15)
 *   RAB_REQUEST_SWEEP_STARTUP_DELAY_MS  — delay before first run (default: 60 000)
 */

import { deliverSlotAlerts, lateRescueView } from "../services/rentBuddy/AppointmentInventory.js";
import { deliverAppointmentNotices } from "../services/rentBuddy/AppointmentNotices.js";
import { getServiceClient } from "./supabase.js";
import { errorText, logger as rootLogger } from "./logger.js";
import { notifyBookingParty } from "./bookingNotify.js";
import { isFlagEnabled } from "./featureFlags.js";
import { AWAITING_BUDDY_STATUSES } from "./rentBuddyBookingStatus.js";
import { affectedIds, affectedRows } from "./affectedRows.js";
import { apiShutdown } from "./apiShutdown.js";
/** Master feature flag that gates the whole Rent-a-Buddy surface. */
const RAB_MASTER_FLAG = "rent_buddy_enabled";

/**
 * Rows expired per table per pass. Keeps each sweep bounded; because the phase
 * is idempotent, any remaining backlog is drained on later passes.
 */
const OFFER_EXPIRY_BATCH_LIMIT = 500;

const logger = rootLogger.child({ service: "RentBuddyRequestSweeper" });

/**
 * Append one row to `buddy_booking_events`.
 *
 * Phases 1 and 2 used to write `void serviceClient.from(…).insert({…})`.
 * `PostgrestBuilder` is a THENABLE, not a promise — it calls `_fetch` inside
 * `then()` — so that statement built a request object and discarded it. No HTTP
 * call, no row: `request_expired` and `auto_completed` were never in the log
 * that GET /rent-a-buddy/bookings/:bookingId/events serves to both parties.
 *
 * Issued and awaited (the sweeper is a background job, so ordering costs
 * nothing), with its own try/catch and a logged failure — the same shape phase
 * 3's `no_show_escalated` write already used. Never throws, so an unwritable
 * audit row cannot abort a sweep phase.
 */
async function writeBookingEvent(serviceClient: any, row: Record<string, unknown>): Promise<void> {
  try {
    const { error } = await serviceClient.from("buddy_booking_events").insert(row);
    if (error) {
      logger.error(
        { err: error, bookingId: row.booking_id, event: row.event },
        "buddy_booking_events insert failed — booking event unaudited",
      );
    }
  } catch (err) {
    logger.error(
      { err, bookingId: row.booking_id, event: row.event },
      "buddy_booking_events insert threw — booking event unaudited",
    );
  }
}

// ── Configuration ─────────────────────────────────────────────────────────────

function parseEnvFloat(raw: string | undefined, def: number): number {
  const v = raw !== undefined ? parseFloat(raw) : NaN;
  return Number.isFinite(v) && v > 0 ? v : def;
}

const INTERVAL_MINUTES = parseEnvFloat(process.env["RAB_REQUEST_SWEEP_INTERVAL_MINUTES"], 15);

export const SWEEP_INTERVAL_MS = INTERVAL_MINUTES * 60 * 1_000;
export const STARTUP_DELAY_MS  = parseEnvFloat(process.env["RAB_REQUEST_SWEEP_STARTUP_DELAY_MS"], 60_000);

// ── Status ────────────────────────────────────────────────────────────────────

export interface SweepStatus {
  lastRunAt: string | null;
  lastExpired: number;
  lastAutoCompleted: number;
  lastNoShowEscalated: number;
  lastOffersExpired: number;
  lastRequestsExpired: number;
  consecutiveFailures: number;
  /** Released-review credits still owed, and the oldest one's age; null until read. */
  reviewEffectsOwed: number | null;
  oldestReviewEffectAgeSeconds: number | null;
}

const _status: SweepStatus = {
  lastRunAt: null,
  lastExpired: 0,
  lastAutoCompleted: 0,
  lastNoShowEscalated: 0,
  lastOffersExpired: 0,
  lastRequestsExpired: 0,
  consecutiveFailures: 0,
  reviewEffectsOwed: null,
  oldestReviewEffectAgeSeconds: null,
};

export function getSweepStatus(): Readonly<SweepStatus> { return { ..._status }; }

/** Reset status between test runs — not for production use. */
export function _resetStatus(): void {
  _status.lastRunAt = null;
  _status.lastExpired = 0;
  _status.lastAutoCompleted = 0;
  _status.lastNoShowEscalated = 0;
  _status.lastOffersExpired = 0;
  _status.lastRequestsExpired = 0;
  _status.consecutiveFailures = 0;
  _status.reviewEffectsOwed = null;
  _status.oldestReviewEffectAgeSeconds = null;
}

// ── Core pass ─────────────────────────────────────────────────────────────────

export interface BuddyRequestSweepResult {
  ok: boolean;
  expired: number;
  autoCompleted: number;
  noShowEscalated: number;
  offersExpired: number;
  requestsExpired: number;
  unavailable?: boolean;
}

/**
 * Run one sweep pass.
 *
 * Accepts an optional client override so tests and the HTTP route can inject
 * their own client; production scheduling uses the service client.
 */
export async function runBuddyRequestSweep(client?: any): Promise<BuddyRequestSweepResult> {
  const serviceClient = client ?? getServiceClient();
  if (!serviceClient) {
    return {
      ok: false, expired: 0, autoCompleted: 0, noShowEscalated: 0,
      offersExpired: 0, requestsExpired: 0, unavailable: true,
    };
  }

  const now = new Date().toISOString();

  // ── 1. Expire unanswered requests in `requested` or `pending` ──────────────
  let staleRequests: { id: string; traveler_id: string; status: string }[] | null = null;
  try {
    const { data, error: staleErr } = await serviceClient
      .from("rent_buddy_bookings")
      .select("id, traveler_id, status")
      // AWAITING_BUDDY_STATUSES, not an inline pair. The canonical creation
      // route writes "requested" and the other four write "pending"; an inline
      // list here is exactly the drift lib/rentBuddyBookingStatus.ts exists to
      // stop, and phase 1 was the one place still carrying a hand-written copy.
      .in("status", [...AWAITING_BUDDY_STATUSES])
      .lt("expires_at", now);
    if (staleErr) {
      logger.error({ err: staleErr }, "stale-request fetch failed");
    } else {
      staleRequests = data as { id: string; traveler_id: string; status: string }[] | null;
    }
  } catch (err) {
    logger.error({ err }, "stale-request fetch threw");
  }

  let expiredCount = 0;
  if (staleRequests && staleRequests.length > 0) {
    const ids = staleRequests.map((r: any) => r.id as string);
    // The status guard is repeated on the WRITE, not just the read. Without it
    // a booking a buddy accepted between the SELECT and the UPDATE was still
    // stomped to 'expired'; with it, that booking simply drops out of the
    // match — and the RETURNING rows below are then the honest answer to
    // "which of these did this sweep actually expire?".
    const { data: expiredRows, error: expireErr } = await serviceClient
      .from("rent_buddy_bookings")
      .update({ status: "expired", updated_at: now })
      .in("id", ids)
      .in("status", [...AWAITING_BUDDY_STATUSES])
      .select("id");

    if (!expireErr) {
      // Drive the events, the notifications AND the count off the rows the
      // WRITE changed, not the rows the READ found. supabase-js resolves a
      // partial (or empty) match as `{ error: null }`, so the old code — which
      // looped over `staleRequests` and set `expiredCount = staleRequests.length`
      // — told every traveler in the read set that their booking had expired
      // even when the update moved none of them.
      const expiredIds = affectedIds(expiredRows);
      if (expiredIds.size < staleRequests.length) {
        logger.warn(
          { selected: staleRequests.length, expired: expiredIds.size },
          "request-expiry matched fewer rows than it selected — notifying only the bookings that really expired",
        );
      }
      for (const bk of staleRequests) {
        if (!expiredIds.has(bk.id as string)) continue;
        await writeBookingEvent(serviceClient, {
          booking_id: bk.id, actor_user_id: bk.traveler_id, event: "request_expired",
          from_status: bk.status as string, to_status: "expired", metadata: {},
        });
        await notifyBookingParty(serviceClient, bk.traveler_id as string, "rent_buddy.booking_expired", bk.id as string);
      }
      expiredCount = expiredIds.size;
    }
  }

  // ── 2. Auto-complete bookings whose dispute window closed without a dispute ─
  // Independently guarded (its own try/catch): a thrown/rejected fetch here is
  // logged and phases 3–4 still run, instead of aborting the whole sweep.
  let autoCompletedCount = 0;
  try {
  const { data: pendingConfirm } = await serviceClient
    .from("rent_buddy_bookings")
    .select("id, traveler_id")
    .eq("status", "completed_pending_traveler_confirmation")
    .lt("dispute_window_expires_at", now);

  if (pendingConfirm && pendingConfirm.length > 0) {
    const ids2 = pendingConfirm.map((r: any) => r.id as string);
    // Status guard repeated on the write (see phase 1): a booking that was
    // DISPUTED between the select and the update must not be auto-completed
    // out of its dispute, and the RETURNING rows are then the real set.
    const { data: completedRows, error: autoCompleteErr } = await serviceClient
      .from("rent_buddy_bookings")
      .update({ status: "completed", updated_at: now })
      .in("id", ids2)
      .eq("status", "completed_pending_traveler_confirmation")
      .select("id");

    if (!autoCompleteErr) {
      // Both people are told 15 minutes later, like after every other ending. The
      // update above wrote a row in rab_ending_notices for each booking it moved, in
      // the same transaction (4406), and lib/rentBuddyEndingNotices.ts sends from it.
      // Sending from here would make the moment depend on how the booking ended.
      //
      // Same rule as phase 1: the event log may only say COMPLETED about bookings
      // this update actually moved.
      const completedIds = affectedIds(completedRows);
      if (completedIds.size < pendingConfirm.length) {
        logger.warn(
          { selected: pendingConfirm.length, completed: completedIds.size },
          "auto-completion matched fewer rows than it selected — recording only the bookings that really completed",
        );
      }
      for (const bk of pendingConfirm) {
        if (!completedIds.has(bk.id as string)) continue;
        await writeBookingEvent(serviceClient, {
          booking_id: bk.id, actor_user_id: bk.traveler_id, event: "auto_completed",
          from_status: "completed_pending_traveler_confirmation", to_status: "completed",
          metadata: { reason: "dispute_window_expired" },
        });
      }
      autoCompletedCount = completedIds.size;
    }
  }
  } catch (err) {
    logger.error({ err }, "auto-complete phase threw — later phases still run");
  }

  // ── 3. Escalate no_show_pending bookings past grace period → disputed ──────
  // Independently guarded (its own try/catch), same as phases 1, 2 and 4.
  let noShowEscalatedCount = 0;
  try {
  const { data: staleNoShows } = await serviceClient
    .from("rent_buddy_bookings")
    .select("id, traveler_id, buddy_id")
    .eq("status", "no_show_pending")
    .lt("no_show_grace_expires_at", now);

  if (staleNoShows && staleNoShows.length > 0) {
    for (const bk of staleNoShows) {
      // Derive the original reporter from the no_show_reported event —
      // do NOT assume traveler; either party can file a no-show report.
      const { data: noShowEvent, error: noShowEventErr } = await serviceClient
        .from("buddy_booking_events")
        .select("actor_user_id")
        .eq("booking_id", bk.id as string)
        .eq("event", "no_show_reported")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      // The fallback below is for a MISSING event row. A failed read returns
      // `{ data: null }` too, and taking the fallback then does the one thing
      // the comment says not to do: it assumes the traveler. `reporterUserId`
      // is written to rent_buddy_disputes.raised_by, so when it was the BUDDY
      // who filed the no-show, an unreadable buddy_booking_events opens a
      // dispute in the traveler's name against themselves — a false attribution
      // in the record a human moderator adjudicates from, and one no later
      // sweep corrects because the booking is already 'disputed'. Skip the
      // booking; it stays no_show_pending and the next pass retries it.
      if (noShowEventErr) {
        console.error("[sweep] no_show_reported event lookup failed for booking", bk.id, errorText(noShowEventErr));
        continue;
      }

      // SECOND SOURCE, before the fallback.
      //
      // `buddy_booking_events` is written fire-and-forget by both no-show
      // routes, and — for every booking reported through
      // rentABuddySpec's POST /bookings/:id/report-no-show before that route
      // gained its producer — was never written at all. An ABSENT row therefore
      // does not mean "the traveller reported it"; it means the primary record
      // is missing, and taking the fallback on it does the one thing the comment
      // above forbids.
      //
      // rent_buddy_safety_events IS written on that path, awaited, and its error
      // is checked before the booking is moved, so a no_show row there is a
      // reliable record of WHO filed. Consult it before assuming.
      let reporterUserId: string | null = (noShowEvent as any)?.actor_user_id ?? null;
      let reporterAssumed = false;
      if (!reporterUserId) {
        const { data: safetyEvent, error: safetyEventErr } = await serviceClient
          .from("rent_buddy_safety_events")
          .select("actor_user_id")
          .eq("booking_id", bk.id as string)
          .eq("event_type", "no_show")
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        // Same rule as the primary read: an unreadable table is not evidence of
        // anything, so skip rather than attribute. The next pass retries.
        if (safetyEventErr) {
          console.error("[sweep] rent_buddy_safety_events no-show lookup failed for booking", bk.id, errorText(safetyEventErr));
          continue;
        }
        reporterUserId = (safetyEvent as any)?.actor_user_id ?? null;
      }
      if (!reporterUserId) {
        // Neither record exists. The dispute still has to be opened — the
        // booking cannot sit in no_show_pending forever — but the attribution is
        // an ASSUMPTION, and it is marked as one in the escalation event so the
        // moderator adjudicating from this record can see that `raised_by` was
        // not evidenced.
        reporterUserId = bk.traveler_id as string;
        reporterAssumed = true;
        logger.warn(
          { bookingId: bk.id },
          "no-show escalation found no report record — raised_by assumed to be the traveller",
        );
      }

      // Resolve or create the dispute row FIRST. If the insert fails we skip the
      // booking update entirely, so the booking stays no_show_pending and
      // noShowEscalatedCount is never incremented.
      const { data: existingDispute, error: existingDisputeErr } = await serviceClient
        .from("rent_buddy_disputes")
        .select("id")
        .eq("booking_id", bk.id as string)
        .eq("reason", "no_show")
        .maybeSingle();

      // "Resolve or create" only resolves if the read is trusted. An unreadable
      // rent_buddy_disputes reads as "no dispute for this booking yet" and the
      // insert below files a SECOND open no_show dispute for the same booking —
      // two moderation cases over one incident, which can be adjudicated
      // independently and in opposite directions. Skip, exactly as the insert
      // failure a few lines down does.
      if (existingDisputeErr) {
        console.error("[sweep] existing-dispute lookup failed for booking", bk.id, errorText(existingDisputeErr));
        continue;
      }

      let disputeId: string | null = (existingDispute as any)?.id ?? null;

      if (!disputeId) {
        const { data: newDispute, error: disputeInsertError } = await serviceClient
          .from("rent_buddy_disputes")
          .insert({ booking_id: bk.id, raised_by: reporterUserId, reason: "no_show", status: "open" })
          .select("id")
          .maybeSingle();
        if (disputeInsertError) {
          console.error("[sweep] failed to insert no_show dispute row for booking", bk.id, errorText(disputeInsertError));
          continue;
        }
        disputeId = (newDispute as any)?.id ?? null;
      }

      // Dispute row is confirmed — now promote the booking to disputed.
      const { data: promoted, error: updateError } = await serviceClient
        .from("rent_buddy_bookings")
        .update({ status: "disputed", updated_at: now })
        .eq("id", bk.id as string)
        .eq("status", "no_show_pending")
        .select("id");

      if (updateError) {
        console.error("[sweep] failed to promote booking to disputed after dispute insert", bk.id, errorText(updateError));
        continue;
      }
      // Zero matched rows: the booking left no_show_pending (resolved, cancelled
      // or deleted) between the select and this write. Nothing was escalated, so
      // it must not be counted as an escalation nor written into the booking's
      // event log as one — the dispute row above is idempotent and the next pass
      // reuses it if the booking really is still pending.
      if (affectedRows(promoted) === 0) {
        console.error("[sweep] no-show escalation matched no row — booking left no_show_pending concurrently", bk.id);
        continue;
      }

      noShowEscalatedCount++;

      try {
        const { error: eventInsertError } = await serviceClient.from("buddy_booking_events").insert({
          booking_id: bk.id, actor_user_id: reporterUserId, event: "no_show_escalated",
          from_status: "no_show_pending", to_status: "disputed",
          metadata: { reason: "grace_period_expired", dispute_id: disputeId, raised_by_assumed: reporterAssumed },
        });
        if (eventInsertError) {
          console.error("[sweep] failed to write no_show_escalated event for booking", bk.id, errorText(eventInsertError));
        }
      } catch (eventErr) {
        console.error("[sweep] unexpected error writing no_show_escalated event for booking", bk.id, errorText(eventErr));
      }
    }
  }
  } catch (err) {
    logger.error({ err }, "no-show escalation phase threw — later phases still run");
  }

  // ── 4. Expire stale open marketplace rows (offers + requests) ──────────────
  // Nothing else sweeps these: pending offers and open requests were only ever
  // expired lazily at accept-time, so an offer/request nobody acted on lingered
  // past its `expires_at` forever. Gated behind the RAB master flag (read
  // fail-closed) so it is a no-op while the feature is off. Idempotent — an
  // already-`expired` row no longer matches the filter — and bounded to one
  // capped batch per table per pass. Independently guarded like phases 1–3.
  let offersExpired = 0;
  let requestsExpired = 0;
  try {
    if (await isFlagEnabled(serviceClient, RAB_MASTER_FLAG)) {
      offersExpired   = await expireStaleOpenRows(serviceClient, "rent_buddy_offers",   "pending", now);
      requestsExpired = await expireStaleOpenRows(serviceClient, "rent_buddy_requests", "open",    now);
    }
  } catch (err) {
    logger.error({ err }, "marketplace-expiry phase threw — booking phases already ran");
  }

  return {
    ok: true,
    expired: expiredCount,
    autoCompleted: autoCompletedCount,
    noShowEscalated: noShowEscalatedCount,
    offersExpired,
    requestsExpired,
  };
}

/**
 * Expire one capped batch of stale open rows for a marketplace table.
 *
 * Selects up to OFFER_EXPIRY_BATCH_LIMIT ids still in `openStatus` whose own
 * `expires_at` is in the past, then flips them to `expired`. Returns the count
 * flipped (0 on any DB error — non-fatal, logged). Idempotent: expired rows
 * drop out of the `openStatus` filter, so re-running never double-counts and a
 * remaining backlog is drained on the next pass.
 */
async function expireStaleOpenRows(
  serviceClient: any,
  table: "rent_buddy_offers" | "rent_buddy_requests",
  openStatus: string,
  now: string,
): Promise<number> {
  const { data, error: selErr } = await serviceClient
    .from(table)
    .select("id")
    .eq("status", openStatus)
    .lt("expires_at", now)
    .limit(OFFER_EXPIRY_BATCH_LIMIT);

  if (selErr) {
    logger.error({ err: selErr, table }, "stale open-row fetch failed");
    return 0;
  }

  const rows = (data ?? []) as { id: string }[];
  if (rows.length === 0) return 0;

  const ids = rows.map((r) => r.id);
  // `.eq(openStatus)` on the write as well as the read, and `.select()` so the
  // count returned is the number of rows this call EXPIRED — not the number it
  // had selected a moment earlier. The count feeds the sweep status and the
  // scheduler log; reporting the read set there made a write that moved
  // nothing look like a drained backlog.
  const { data: updated, error: updErr } = await serviceClient
    .from(table)
    .update({ status: "expired", updated_at: now })
    .in("id", ids)
    .eq("status", openStatus)
    .select("id");

  if (updErr) {
    logger.error({ err: updErr, table }, "stale open-row expire update failed");
    return 0;
  }

  const expired = affectedRows(updated);
  if (expired < ids.length) {
    logger.warn({ table, selected: ids.length, expired }, "stale open-row expiry matched fewer rows than selected");
  }
  return expired;
}

// ── Scheduler ─────────────────────────────────────────────────────────────────

let _timer: ReturnType<typeof setTimeout> | null = null; let _generation = 0; // which loop is current: a pass re-arms only if no stop() came after its own start(), so a stop()/start() mid-pass cannot leave two loops (schedulerRestartDuringPass.test.ts)

async function tickOnce(): Promise<void> {
  try {
    const r = await runBuddyRequestSweep();
    if (r.unavailable || apiShutdown.stopping()) return; // no service client yet — try again next tick
    const db = getServiceClient();
    if (db) {
      try {
        const purge=await db.rpc("rab_purge_approach");
        if(purge.error) logger.warn({err:purge.error},"RAB approach cleanup awaits retry");
        await publishDueReviews(db).catch(()=>logger.warn("RAB review effects await retry"));
        const missedHandoffs = await db.rpc("rab_expire_service_plans");
        if (missedHandoffs.error) logger.warn({err:missedHandoffs.error},"RAB handoff expiry awaits retry");
        const expired = await db.rpc("rab_expire_late_rescues");
        if (expired.error) throw expired.error;
        const searches = await db.rpc("rab_cash_search_queue");
        if (searches.error) logger.warn({err:searches.error},"Cash rescue inbox refresh awaits retry");
        for (const search of searches.data ?? []) {
          try { await lateRescueView(db,search.traveler,search.offer); }
          catch (err) { logger.warn({err,offer:search.offer},"Cash rescue search awaits retry"); }
        }
        await reconcileRescueFinance(db);
      } catch (err) {
        logger.warn({ err }, "RAB late rescue awaits retry");
      }
    }
    if(db && await isFlagEnabled(db,RAB_MASTER_FLAG) && !apiShutdown.stopping()) { await deliverSlotAlerts(db).catch(err=>logger.warn({err},"RAB slot alerts await retry")); await clearEndedAvailability(db).catch(err=>logger.warn({err},"RAB ended availability awaits retry")); }
    if(db && !apiShutdown.stopping()) await deliverAppointmentNotices(db).catch(err=>logger.warn({err},"RAB appointment notices await retry")); if(db && !apiShutdown.stopping()) await retryTravellerRefundRequests(db).catch(err=>logger.warn({err},"RAB refund requests await retry")); if(db && !apiShutdown.stopping()) await stopPaymentsOfCancelledBookings(db).catch(err=>logger.warn({err},"RAB payments of cancelled bookings await retry"));
    if(db) await repairTripProjections(db);
    _status.lastRunAt = new Date().toISOString();
    _status.lastExpired = r.expired;
    _status.lastAutoCompleted = r.autoCompleted;
    _status.lastNoShowEscalated = r.noShowEscalated;
    _status.lastOffersExpired = r.offersExpired;
    _status.lastRequestsExpired = r.requestsExpired;
    _status.consecutiveFailures = 0;
    if (r.expired || r.autoCompleted || r.noShowEscalated || r.offersExpired || r.requestsExpired) {
      logger.info(
        {
          expired: r.expired,
          autoCompleted: r.autoCompleted,
          noShowEscalated: r.noShowEscalated,
          offersExpired: r.offersExpired,
          requestsExpired: r.requestsExpired,
        },
        "buddy request sweep applied transitions",
      );
    }
  } catch (err) {
    _status.consecutiveFailures += 1;
    logger.error({ err, consecutiveFailures: _status.consecutiveFailures }, "buddy request sweep failed");
  }
}

export function startBuddyRequestSweeper(): void {
  if (_timer !== null) return; // already started

  logger.info(
    { startupDelayMs: STARTUP_DELAY_MS, intervalMs: SWEEP_INTERVAL_MS },
    "RentBuddyRequestSweeper scheduled",
  );

  const generation = ++_generation; _timer = setTimeout(function tick() {
    apiShutdown.job(() => tickOnce().finally(() => {
      if (_timer !== null && generation === _generation) { _timer = setTimeout(tick, SWEEP_INTERVAL_MS); _timer.unref?.(); } // a stop() during the run must not re-arm
    }));
  }, STARTUP_DELAY_MS); _timer.unref?.(); // never keep a process alive for a scheduler: the server does that
}

export function stopBuddyRequestSweeper(): void {
  _generation += 1; if (_timer !== null) { clearTimeout(_timer); _timer = null; }
}

/**
 * Bring the itineraries in step with the Buddy bookings, one booking at a time. "retry" says that one could not be
 * repaired. The database puts it back by a minute, so the next call takes another one. Once its traveller or its trip is
 * gone it can never be repaired, and it must not hold up the others. After an error nothing was put back: the pass ends.
 */
export async function repairTripProjections(db: NonNullable<ReturnType<typeof getServiceClient>>): Promise<void> {
  let waiting = 0;
  for (let i = 0; i < 50 && !apiShutdown.stopping(); i++) {
    const repair = await db.rpc("rab_repair_trip_projection", { p_request: null });
    if (repair.error) logger.warn({ err: repair.error }, "RAB itinerary repair pending");
    if (repair.data === "refused") logger.warn("Trips refused a RAB appointment; rab_trip_projections.last_error says why");
    if (repair.error || !["applied", "released_before_projection", "retry", "refused"].includes(repair.data)) break; // one refused is not due again now
    if (repair.data === "retry") waiting++;
  }
  if (waiting > 0) logger.warn({ waiting }, "RAB itinerary repair pending");
}

/**
 * Publish reviews whose blind period ended, then deliver the trust and Passport
 * effects of every disclosed review still owed them (timer, pair, hold or appeal
 * disclosure alike). Delivery is receipt-driven and resumes on the next tick.
 */
export async function publishDueReviews(db: NonNullable<ReturnType<typeof getServiceClient>>): Promise<void> {
  const releases = await db.rpc("rab_release_due_reviews");
  if (releases.error) logger.warn({ err: releases.error }, "RAB review publication awaits retry");
  const { applyReleasedBuddyReviews } = await import("../routes/rentABuddy.js");
  try {
    await applyReleasedBuddyReviews(db, null);
  } finally {
    await recordReviewEffectsBacklog(db);
  }
}

/** Owed credits keep retrying, so a long disablement must not become an invisible backlog. */
export const REVIEW_EFFECTS_BACKLOG_ALERT_SECONDS =
  parseEnvFloat(process.env["RAB_REVIEW_EFFECTS_BACKLOG_ALERT_SECONDS"], 6 * 3600);

async function recordReviewEffectsBacklog(db: NonNullable<ReturnType<typeof getServiceClient>>): Promise<void> {
  const backlog = await db.rpc("rab_review_effects_backlog");
  if (backlog.error || !backlog.data) {
    _status.reviewEffectsOwed = null;
    _status.oldestReviewEffectAgeSeconds = null;
    logger.warn("RAB review effects backlog unreadable");
    return;
  }
  const owed = Number(backlog.data.owed ?? 0);
  const oldest = backlog.data.oldestSeconds == null ? null : Number(backlog.data.oldestSeconds);
  _status.reviewEffectsOwed = owed;
  _status.oldestReviewEffectAgeSeconds = oldest;
  // Counts and outcome classifications only: never review content or identifiers.
  if (oldest !== null && oldest >= REVIEW_EFFECTS_BACKLOG_ALERT_SECONDS) {
    logger.warn({ owed, oldestSeconds: oldest, outcomes: backlog.data.outcomes }, "RAB review credits are owed past the alert age");
  }
}

export async function reconcileRescueFinance(
  db: NonNullable<ReturnType<typeof getServiceClient>>,
  deps?: import("../services/payments/bookingPayments/deps.js").PaymentSliceDeps,
): Promise<void> {
  for (let i = 0; i < 50 && !apiShutdown.stopping(); i++) {
    const claim = await db.rpc("rab_claim_rescue_finance");
    if (claim.error) throw claim.error;
    if (!claim.data) break;
    if (!["reconcile", "requested"].includes(claim.data.state)) continue;
    deps ??= (await import("../routes/rentABuddyPayments.js")).productionPaymentDeps(db);
    const { requestBookingRefund } = await import("../services/payments/bookingPayments/refunds.js");
    const result = await requestBookingRefund(deps, {
      bookingId: claim.data.offerId,
      actorUserId: claim.data.traveler,
      actorIsAdmin: true,
      trigger: "service_unavailable",
      requestKey: "rab-rescue/" + claim.data.offerId, worker: true,
    });
    // Finance persists its request before contacting the provider. The next claim
    // reads that record and the reconciled payment, including an owed cancellation.
    if (result.httpStatus !== 200 && result.httpStatus !== 202)
      logger.warn(
        { status: result.httpStatus },
        "RAB rescue payment awaits reconciliation",
      );
  }
}

/** Refund requests that wait for the payment provider, or that were stored and then interrupted (owner decision, 2026-12-18). */
export async function retryTravellerRefundRequests(
  db: NonNullable<ReturnType<typeof getServiceClient>>,
  deps?: import("../services/payments/bookingPayments/deps.js").PaymentSliceDeps,
): Promise<number> {
  const { retryRefundRequests, supabaseRefundRequestStore } = await import("../services/payments/bookingPayments/refundRequests.js");
  deps ??= (await import("../routes/rentABuddyPayments.js")).productionPaymentDeps(db);
  return retryRefundRequests(deps, supabaseRefundRequestStore(db));
}

/**
 * What is still open with the payment provider for a cancelled booking, whoever cancelled it (owner decision, 2026-12-18).
 * After the refund requests, which end the same payments and answer the traveller who asked.
 */
export async function stopPaymentsOfCancelledBookings(
  db: NonNullable<ReturnType<typeof getServiceClient>>,
  deps?: import("../services/payments/bookingPayments/deps.js").PaymentSliceDeps,
): Promise<number> {
  const [{ stopCancelledPayments, supabaseCancelledPayments }, { handToSupport, supabaseRefundRequestStore }] = await Promise.all([import("../services/payments/bookingPayments/cancelledBookingStop.js"), import("../services/payments/bookingPayments/refundRequests.js")]);
  const d = deps ?? (await import("../routes/rentABuddyPayments.js")).productionPaymentDeps(db);
  return stopCancelledPayments(d, supabaseCancelledPayments(db), (found) => handToSupport(d, supabaseRefundRequestStore(db), found));
}

import { clearEndedAvailability } from "./buddyAvailableNow.js";
