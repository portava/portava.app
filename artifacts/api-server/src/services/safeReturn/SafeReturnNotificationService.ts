/**
 * SafeReturnNotificationService
 *
 * Sends notifications for Safe Return events through the unified notification
 * pipeline (NotificationService → privacy guard → preference check → persist,
 * then NotificationRouter for push dispatch).
 *
 * Privacy rules:
 *   - Trusted Circle contacts are only notified when trusted_circle_enabled = true.
 *   - Host/crew are only notified when notify_host_enabled/notify_trip_crew_enabled = true.
 *   - Notifications never include exact GPS coordinates.
 *   - Only approximate area (city/district) is shared.
 */
import type { SupabaseClient } from "@supabase/supabase-js"; import { expectedBackTime, travellerTimeZone } from "./expectedBackTime.js";
import { logger as rootLogger } from "../../lib/logger";
import { digestId } from "../notifications/buddySafetyAlertNotifier.js";
import { NotificationService } from "../notifications/NotificationService.js";
import { NotificationRouter } from "../notifications/NotificationRouter.js";
import type { SafeReturnSession, SafeReturnContact } from "./SafeReturnService";

const logger = rootLogger.child({ service: "SafeReturnNotificationService" });

// ── What an alert attempt actually achieved ───────────────────────────────────

/**
 * The result of trying to alert people.
 *
 * ── WHY THESE FUNCTIONS NO LONGER RETURN `void` ─────────────────────────────
 * Every sender here returned `void` and swallowed every failure, so the
 * escalation route could do nothing but answer `{ ok: true }` — "your contacts
 * have been alerted" — whether three notifications were created or none. On a
 * missed check-in that is the single most consequential sentence this API says,
 * and it was unconditional.
 *
 *   attempted   recipients we resolved and tried to reach
 *   delivered   notification rows the pipeline actually created
 *   failed      attempted − delivered
 *   incomplete  a SUPPORTING READ failed, so `attempted` may be short of the
 *               real recipient list — we do not even know who we did not reach
 *
 * `incomplete` is separate from `failed` on purpose: "we tried 3 and 1 bounced"
 * and "we could not find out who to try" are different facts for whoever has to
 * decide whether a person is being looked for.
 */
export interface AlertOutcome {
  attempted: number;
  delivered: number;
  failed: number;
  incomplete: boolean;
  reason?: string;
}

function alertOutcome(attempted: number, delivered: number, incomplete = false, reason?: string): AlertOutcome {
  return {
    attempted,
    delivered,
    failed: Math.max(0, attempted - delivered),
    incomplete,
    ...(reason ? { reason } : {}),
  };
}

/** True when this outcome means somebody who should have been told was not. */
export function alertFellShort(o: AlertOutcome): boolean {
  return o.incomplete || o.failed > 0;
}

// ── Safe Return event audit (separate from notification pipeline) ─────────────
//
// Advisory-only — an audit write must not block an alert — but NOT silent. The
// row is the record an operator reads to answer "was this person's circle
// told?", so writing it must not be able to fail invisibly, and the row itself
// now records what HAPPENED (delivered/attempted) rather than the size of the
// list we intended to use.

async function logNotificationEvent(
  db: SupabaseClient,
  session: SafeReturnSession,
  eventType: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  try {
    const { error } = await db
      .from("safe_return_events")
      .insert({
        session_id: session.id,
        user_id: session.userId,
        event_type: eventType,
        metadata,
      });
    if (error) {
      logger.error(
        { err: error, sessionId: session.id, eventType },
        "SafeReturnNotification: event write failed — the audit trail does not record this alert",
      );
    }
  } catch (err) {
    logger.error({ err, sessionId: session.id, eventType }, "SafeReturnNotification: event write threw");
  }
}

// ── Context helpers ───────────────────────────────────────────────────────────

async function fetchDisplayName(db: SupabaseClient, userId: string): Promise<string> {
  try {
    const { data, error } = await db
      .from("profiles")
      .select("display_name")
      .eq("id", userId)
      .maybeSingle();
    if (error) {
      logger.warn({ err: error, userId }, "fetchDisplayName: profiles read failed — alert will name 'A traveler'");
    }
    return (data as any)?.display_name ?? "A traveler";
  } catch {
    return "A traveler";
  }
}

/**
 * Returns city/country from user_location_state. Never returns exact GPS.
 *
 * "an unknown area" is the honest string for BOTH "we hold no location for this
 * person" and "we could not read it" — the recipient of a missed-check-in alert
 * is told the truth either way, and there is no reassuring reading of it. What
 * was missing is the operator half: an unreadable `user_location_state` looked
 * exactly like a user with location sharing off, so a whole outage's worth of
 * area-less alerts had no visible cause. The fallback text is deliberately
 * unchanged; only the log is new.
 */
async function fetchAreaLabel(db: SupabaseClient, userId: string): Promise<string> {
  try {
    const { data, error } = await db
      .from("user_location_state")
      .select("city, country")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) {
      logger.error(
        { err: error, userId },
        "fetchAreaLabel: user_location_state unreadable — alert will say 'an unknown area'",
      );
      return "an unknown area";
    }
    const parts: string[] = [];
    if ((data as any)?.city)    parts.push((data as any).city);
    if ((data as any)?.country) parts.push((data as any).country);
    return parts.length > 0 ? parts.join(", ") : "an unknown area";
  } catch {
    return "an unknown area";
  }
}

/**
 * The place of the session's plan. "none": there is no plan, or its place is not the traveller's to send. "unchecked":
 * there is a plan, and it could not be decided. The alert says so then: it must not read like that of a session
 * without a plan.
 */
type PlanPlace = { name: string } | "none" | "unchecked";

async function readPlanPlace(db: SupabaseClient, planItemId: string, viewerId: string): Promise<PlanPlace> { // OD-TRIP-3: the session's traveller — a crewmate's private place is not theirs to send to people off the trip
  try {
    const { data, error } = await db
      .from("trip_plan_items")
      .select("id, source_id, source_type, location_name, trip_id, creator_id, location_is_private, privacy_scope") // id and source_id: is it the copy of a gem closed to them
      .eq("id", planItemId)
      .maybeSingle();
    if (error) throw error;
    if (!data) return "none";
    const row = data as Record<string, unknown>;
    if (typeof row.location_name !== "string" || !row.location_name) return "none"; // nothing to name, so nothing to ask
    const name: PlanPlace = { name: row.location_name };
    const access = await planItemAccessFor(db, String(row.trip_id ?? ""), viewerId);
    if (canSeePlanItemLocation(access, row)) return name;
    // Would it be the traveller's to name if everything that could not be read were in their favour? Then it is not decided.
    const { closedGemItems, gemsUnread, ...rest } = access;
    const readings = { ...rest, ...(gemsUnread ? {} : { closedGemItems }) };
    const itemId = String(row.id);
    const atBest = { ...readings, ...(access.status === "unread" ? { status: "ok" as const, grants: new Map([[itemId, String(row.creator_id)]]) } : {}), ...(access.selectionUnread !== undefined ? { selected: new Set([itemId]) } : {}) };
    if (!canSeePlanItemLocation(atBest, row)) return "none";
    // Only the gems are in the way: the traveller's own gem, and a place that is known as an ordinary one, can be named without them.
    const ownGem = row.source_type === GEM_PLAN_SOURCE_BESIDE && row.creator_id === viewerId;
    if (gemsUnread && canSeePlanItemLocation(readings, row) && (ownGem || await isOrdinaryPlace(db, row))) return name;
    logger.warn({ planItemId, code: "plan_place_undecided" }, "Safe Return: whether the place of this plan may be named could not be read");
  } catch (err) {
    logger.warn({ err, planItemId }, "Safe Return: the place of the plan could not be read");
  }
  return "unchecked";
}

/** Is the item's source a place of a catalog, a meetup, an event or a booking? No hidden gem has their ids. False also when it cannot be read. */
async function isOrdinaryPlace(db: SupabaseClient, row: Record<string, unknown>): Promise<boolean> {
  const id = String(row.source_id ?? "");
  if (isGemPlanSource(row.source_type) || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return false;
  const found = await Promise.all([
    db.from("places").select("id").eq("id", id).maybeSingle(),
    db.from("discovery_places").select("id").eq("id", id).maybeSingle(),
    db.from("meetups").select("id").eq("id", id).maybeSingle(),
    db.from("events").select("id").eq("id", id).maybeSingle(),
    db.from("trip_reservations").select("id").eq("id", id).maybeSingle(),
  ]);
  return found.some(({ data, error }) => !error && String(data?.id ?? "").toLowerCase() === id.toLowerCase());
}

/** When something is asked again after a try that decided nothing. A missed check-in does not wait longer than the limit for it, not even for a read that hangs. */
const RETRY_AFTER_MS = [250, 750] as const;
const READ_LIMIT_MS = 3_000;

async function askAgain<T>(read: () => Promise<T>, undecided: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(undecided), READ_LIMIT_MS); });
  const asked = (async () => {
    let answer = await read();
    for (const wait of RETRY_AFTER_MS) {
      if (answer !== undecided) return answer;
      await new Promise((resolve) => setTimeout(resolve, wait));
      answer = await read();
    }
    return answer;
  })();
  try {
    return await Promise.race([asked, limit]);
  } finally {
    clearTimeout(timer);
  }
}

// ── Pipeline helper ───────────────────────────────────────────────────────────

/**
 * Create a notification through the unified pipeline then route it.
 *
 * Never throws — advisory-only so the caller's main flow is never blocked — but
 * REPORTS whether a notification row was created. `false` is the difference
 * between "this person was told" and "we ran the code that tells people".
 */
async function createAndRoute(
  db: SupabaseClient,
  userId: string,
  eventType: string,
  params: Record<string, string>,
  sessionId: string,
  missedAt?: string | null,
): Promise<boolean> {
  // A timer can be extended after a miss. One recipient may also be both
  // host and crew. Use the persisted miss instant, never the retry clock.
  const instant = Date.parse(missedAt ?? "");
  const id = Number.isFinite(instant) ? digestId(JSON.stringify([eventType, sessionId, instant, userId])) : undefined;
  const stored = async () => {
    if (!id) return false;
    const { data, error } = await db.from("notifications").select("id")
      .eq("id", id).eq("user_id", userId).eq("source_type", "safe_return_session")
      .eq("source_id", sessionId).eq("event_type", eventType).maybeSingle();
    return !error && data?.id === id;
  };
  try {
    if (await stored()) return true;
    const svc    = new NotificationService(db);
    const router = new NotificationRouter(db);
    const notification = await svc.create({
      ...(id ? { idempotentId: id, dedupNotBefore: new Date(instant).toISOString() } : {}),
      userId,
      eventType,
      params,
      sourceType: "safe_return_session",
      sourceId:   sessionId, claimPush: true, // routed just below: the push claim is stored before the notice
    });
    if (!notification) {
      if (await stored()) return true;
      logger.error({ userId, eventType, sessionId }, "SafeReturn: notification NOT created — this recipient was not alerted");
      return false;
    }
    void router.route(notification).catch((err) =>
      logger.warn({ err, notificationId: notification.id }, "SafeReturn: router dispatch failed"),
    );
    return true;
  } catch (err) {
    logger.error({ err, userId, eventType }, "SafeReturn: createAndRoute failed — this recipient was not alerted");
    return false;
  }
}

// ── Notification senders ──────────────────────────────────────────────────────

/** Remind the session owner that a check-in is due. */
export async function sendUserReminder(
  db: SupabaseClient,
  session: SafeReturnSession,
): Promise<AlertOutcome> {
  const ok = await createAndRoute(db, session.userId, "safe_return.reminder", {}, session.id);
  logger.info({ sessionId: session.id, delivered: ok }, "SafeReturnNotification: reminder queued");
  return alertOutcome(1, ok ? 1 : 0);
}

/** Alert the session owner that their check-in was missed. */
export async function sendMissedCheckIn(
  db: SupabaseClient,
  session: SafeReturnSession,
): Promise<AlertOutcome> {
  if (await checkedInSince(db, session)) return CHECKED_IN;
  const ok = await createAndRoute(db, session.userId, "safe_return.missed", {}, session.id, session.lastPromptAt);
  if (!ok) {
    logger.error({ sessionId: session.id }, "SafeReturnNotification: missed check-in alert to the traveller was NOT created");
  }
  logger.info({ sessionId: session.id, level: session.escalationLevel, delivered: ok }, "SafeReturnNotification: missed check-in queued");
  return alertOutcome(1, ok ? 1 : 0);
}

/**
 * Notify selected Trusted Circle contacts (only when trusted_circle_enabled = true).
 * Uses approximate area — never exact GPS.
 */
export async function notifyTrustedCircle(
  db: SupabaseClient,
  session: SafeReturnSession,
  contacts: SafeReturnContact[],
  /**
   * Pass `true` when the caller's `listContacts` read FAILED and `contacts` is
   * therefore a fallback rather than the list. The outcome is then marked
   * `incomplete`, and the audit row says the circle was not (fully) reached —
   * instead of recording a tidy `trusted_circle_notified, contactCount: 0`,
   * which is what an unreadable contacts table used to leave behind.
   */
  contactsIncomplete = false,
): Promise<AlertOutcome> {
  if (!session.trustedCircleEnabled) {
    logger.info({ sessionId: session.id }, "notifyTrustedCircle: skipped (trusted_circle_enabled=false)");
    return alertOutcome(0, 0);
  }

  const { planItemId } = session;
  const [userName, area, planPlace, blocked] = await Promise.all([
    fetchDisplayName(db, session.userId),
    fetchAreaLabel(db, session.userId),
    planItemId ? askAgain<PlanPlace>(() => readPlanPlace(db, planItemId, session.userId), "unchecked") : "none" as const,
    blocksOf(db, session),
  ]);
  if (await checkedInSince(db, session)) return CHECKED_IN;

  // Repair 3 (review of 2026-12-19): the traveller's own time zone, named in the text; UTC, named, when none is known.
  // Before: the server's zone with no name (22:30 in Da Nang read "03:30 PM" from a server in UTC).
  const missedTime = expectedBackTime(session.timerEndAt, await travellerTimeZone(db, session.userId));
  const placeUnchecked = planPlace === "unchecked";
  const locationPhrase = typeof planPlace === "object" ? `around ${planPlace.name} in ${area}`
    : placeUnchecked ? `${area} ${PLAN_UNCHECKED}` : area;
  // Whom the place may be told is not known without the blocks: nobody gets it, and a plan is still said to be there.
  const areaFor = (contactId: string) => (!blocked ? (planPlace === "none" ? UNKNOWN_AREA : `${UNKNOWN_AREA} ${PLAN_UNCHECKED}`) : blocked.has(contactId) ? UNKNOWN_AREA : locationPhrase);
  if (placeUnchecked) logger.error({ sessionId: session.id, code: "plan_place_unchecked" }, "notifyTrustedCircle: the place of the traveller's plan could not be checked; the alert goes out and says so");

  const inAppContacts = contacts.filter(
    (c) => c.contactMethod === "in_app" && c.contactUserId,
  );

  const results = await Promise.all(
    inAppContacts.map((c) =>
      createAndRoute(db, c.contactUserId!, "safe_return.trusted_circle_alert", {
        travelerName: userName,
        area: areaFor(c.contactUserId!),
        missedTime,
      }, session.id, session.lastPromptAt),
    ),
  );

  const delivered = results.filter(Boolean).length;
  const outcome = alertOutcome(inAppContacts.length, delivered, contactsIncomplete);

  // THE AUDIT ROW DESCRIBES WHAT HAPPENED. `trusted_circle_notified` is the
  // event the history endpoint counts as "alerts sent", so it is written only
  // when at least one alert was actually created; anything short of a clean
  // full delivery also leaves a `trusted_circle_alert_incomplete` row naming
  // the shortfall, so a run of unreached circles is visible rather than
  // indistinguishable from a run of empty ones.
  if (delivered > 0) {
    await logNotificationEvent(db, session, "trusted_circle_notified", {
      contactCount: delivered,
      attempted: outcome.attempted, ...(placeUnchecked ? { planPlaceUnchecked: true } : {}), ...(blocked ? {} : { blocksUnread: true }),
    });
  }
  if (alertFellShort(outcome)) {
    logger.error(
      { sessionId: session.id, ...outcome },
      "notifyTrustedCircle: trusted circle NOT fully alerted for a missed check-in",
    );
    await logNotificationEvent(db, session, "trusted_circle_alert_incomplete", {
      attempted: outcome.attempted,
      delivered: outcome.delivered,
      failed: outcome.failed,
      contactsIncomplete,
    });
  }
  logger.info({ sessionId: session.id, ...outcome }, "notifyTrustedCircle: queued");
  return outcome;
}

/**
 * Notify trip host (only when notify_host_enabled = true).
 */
export async function notifyHost(
  db: SupabaseClient,
  session: SafeReturnSession,
): Promise<AlertOutcome> {
  if (!session.notifyHostEnabled || !session.tripId) {
    logger.info({ sessionId: session.id }, "notifyHost: skipped");
    return alertOutcome(0, 0);
  }

  try {
    // `error` bound and checked. `const { data: trip } = await …; if (!trip)
    // return;` treated an unreadable `trips` as "this trip has no host", and a
    // level-3 escalation then silently skipped the one person at the
    // destination who could go and look.
    const { data: trip, error: tripErr } = await db
      .from("trips")
      .select("owner_id")
      .eq("id", session.tripId)
      .maybeSingle();

    if (tripErr) {
      logger.error({ err: tripErr, sessionId: session.id, tripId: session.tripId }, "notifyHost: trip read failed — host NOT alerted");
      await logNotificationEvent(db, session, "host_alert_incomplete", { reason: "trip_unreadable" });
      return alertOutcome(0, 0, true, "trips unreadable");
    }

    if (!trip || !(trip as any).owner_id) return alertOutcome(0, 0);
    const hostId: string = (trip as any).owner_id;
    if (hostId === session.userId) return alertOutcome(0, 0); // don't notify yourself

    const [userName, area] = await Promise.all([
      fetchDisplayName(db, session.userId),
      fetchAreaLabel(db, session.userId),
    ]);
    const placeFor = await onTripNow(db, session.tripId, hostId) ? await placeReader(db, session) : () => UNKNOWN_AREA; if (await checkedInSince(db, session)) return CHECKED_IN;

    const ok = await createAndRoute(db, hostId, "safe_return.trusted_circle_alert", {
      travelerName: userName,
      area: placeFor(hostId, area),
      // The traveller's own time zone, named (expectedBackTime.ts).
      missedTime: expectedBackTime(session.timerEndAt, await travellerTimeZone(db, session.userId)),
      // (line kept)
    }, session.id, session.lastPromptAt);

    if (ok) {
      await logNotificationEvent(db, session, "host_notified", { hostId });
    } else {
      logger.error({ sessionId: session.id, hostId }, "notifyHost: host alert NOT created");
      await logNotificationEvent(db, session, "host_alert_incomplete", { hostId, reason: "notification_not_created" });
    }
    logger.info({ sessionId: session.id, hostId, delivered: ok }, "notifyHost: queued");
    return alertOutcome(1, ok ? 1 : 0);
  } catch (err) {
    logger.error({ err, sessionId: session.id }, "notifyHost: threw — host NOT alerted");
    return alertOutcome(0, 0, true, String((err as any)?.message ?? err));
  }
}

/**
 * Notify the crew that is on the trip now, so nobody whose place is only the record of an ended trip (only when notify_trip_crew_enabled = true).
 */
export async function notifyTripCrew(
  db: SupabaseClient,
  session: SafeReturnSession,
): Promise<AlertOutcome> {
  if (!session.notifyTripCrewEnabled || !session.tripId) {
    logger.info({ sessionId: session.id }, "notifyTripCrew: skipped");
    return alertOutcome(0, 0);
  }

  try {
    // `error` bound and checked, for the same reason as notifyHost: `!members`
    // was true both for "this trip has no other crew" and for "trip_members
    // could not be read", and only the first is a reason to alert nobody.
    // §17.4 (2794): a Safe Return attached to a subgroup execution context
    // alerts that subgroup's CURRENT members, not the whole crew (subgroupOnTrip, below).
    const group = await subgroupOnTrip(db, session.tripId, session.subgroupId, session.id);
    const ofGroup = group.id === null ? null : await db
          .from("trip_subgroup_members")
          .select("user_id").eq("subgroup_id", group.id)
          .is("left_at", null)
          .neq("user_id", session.userId);
    if (ofGroup?.error) logger.error({ err: ofGroup.error, sessionId: session.id }, "notifyTripCrew: subgroup members unreadable — the whole crew is alerted, without the place"); const groupUnread = !group.readable || Boolean(ofGroup?.error); const { data: members, error: membersErr } = ofGroup && !ofGroup.error ? ofGroup : await db
          .from("trip_members")
          .select("user_id, status, permissions")
          .eq("trip_id", session.tripId)
          .neq("role", "invited") // stored as accepted; a co-host and a viewer are on the trip like everybody else
          .neq("user_id", session.userId);

    if (membersErr) {
      logger.error(
        { err: membersErr, sessionId: session.id, tripId: session.tripId },
        "notifyTripCrew: trip_members read failed — crew NOT alerted and we cannot say who was missed",
      );
      await logNotificationEvent(db, session, "crew_alert_incomplete", { reason: "trip_members_unreadable" });
      return alertOutcome(0, 0, true, "trip_members unreadable");
    }

    const holders = await crewWithOnlyTheRecord(db, session, group.id !== null && !ofGroup?.error, members ?? []); const onTrip = ((members ?? []) as any[]).filter((m) => isAcceptedStatus(m) && !holders?.has(String(m.user_id))); if (onTrip.length === 0) return alertOutcome(0, 0); // the role does not change when someone leaves; the status does

    const [userName, area] = await Promise.all([
      fetchDisplayName(db, session.userId),
      fetchAreaLabel(db, session.userId),
    ]);
    const memberIds = onTrip.map((m) => m.user_id as string); const placeFor = groupUnread || !holders ? () => UNKNOWN_AREA : await placeReader(db, session); if (await checkedInSince(db, session)) return CHECKED_IN;

    // The traveller's own time zone, named (expectedBackTime.ts).
    const missedTime = expectedBackTime(session.timerEndAt, await travellerTimeZone(db, session.userId));
    // (line kept)

    const results = await Promise.all(
      memberIds.map((id) =>
        createAndRoute(db, id, "safe_return.trusted_circle_alert", {
          travelerName: userName,
          area: placeFor(id, area),
          missedTime,
        }, session.id, session.lastPromptAt),
      ),
    );

    const delivered = results.filter(Boolean).length;
    const outcome = alertOutcome(memberIds.length, delivered, groupUnread, groupUnread ? "subgroup unreadable" : undefined);
    if (delivered > 0) {
      await logNotificationEvent(db, session, "crew_notified", { crewCount: delivered, attempted: outcome.attempted });
    }
    if (alertFellShort(outcome)) {
      logger.error({ sessionId: session.id, ...outcome }, "notifyTripCrew: crew NOT fully alerted");
      await logNotificationEvent(db, session, "crew_alert_incomplete", {
        attempted: outcome.attempted,
        delivered: outcome.delivered,
        failed: outcome.failed,
      });
    }
    logger.info({ sessionId: session.id, ...outcome }, "notifyTripCrew: queued");
    return outcome;
  } catch (err) {
    logger.error({ err, sessionId: session.id }, "notifyTripCrew: threw — crew NOT alerted");
    return alertOutcome(0, 0, true, String((err as any)?.message ?? err));
  }
}

import { canSeePlanItemLocation, planItemAccessFor } from "./safeReturnPlanItemAccess.js"; import { GEM_PLAN_SOURCE_BESIDE, isGemPlanSource } from "../hiddenGems/gemPlanItems.js"; import { fetchBlockedSet } from "../../lib/blocks.js"; import { isAcceptedStatus, readAcceptedTripMembership } from "../../domain/trips/invariants/tripMembership.js";

/** Nothing was sent because the traveller is already back. Not a shortfall. */
export const CHECKED_IN: AlertOutcome = { attempted: 0, delivered: 0, failed: 0, incomplete: false, reason: "session already closed" };

/**
 * Did the traveller check in (or cancel) after this alert was decided? Asked
 * last, once everything the alert says has been read. Only a closed session that
 * was READ stops an alert: an unreadable one still goes out.
 */
async function checkedInSince(db: SupabaseClient, session: SafeReturnSession): Promise<boolean> {
  try {
    const { data, error } = await db.from("safe_return_sessions").select("status,last_prompt_at").eq("id", session.id).maybeSingle();
    if (error || !data?.status) {
      logger.warn({ reason: statusReadFailure(error) }, "checkedInSince: session status unreadable, continuing alert");
      return false;
    }
    if (session.status === "missed" && (data.status !== "missed" ||
        (data.last_prompt_at && session.lastPromptAt && Date.parse(data.last_prompt_at) !== Date.parse(session.lastPromptAt)))) return true;
    return ["safe", "cancelled"].includes(String(data.status));
  } catch {
    logger.warn({ reason: "read_threw" }, "checkedInSince: session status unavailable, continuing alert");
    return false;
  }
}

const UNKNOWN_AREA = "an unknown area";
/** Said to a trusted contact when there was a plan and its place could not be checked: the alert must not read like that of a session without one. */
const PLAN_UNCHECKED = "(they had a plan, but we could not check its place)";

/** Everybody in a block with the traveller, in either direction (lib/blocks.ts). null: not read, also not when asked again. */
async function blocksOf(db: SupabaseClient, session: SafeReturnSession): Promise<Set<string> | null> {
  const blocked = await askAgain(() => fetchBlockedSet(db, session.userId), null);
  if (!blocked) logger.error({ sessionId: session.id, code: "alert_blocks_unread" }, "Safe Return: the traveller's blocks could not be read; the alert goes out without the place");
  return blocked;
}

/**
 * The place, for the people of the trip who may still know it. A block in either
 * direction, a traveller who has left the trip whose host or crew is being
 * told, a host with only the record of the trip (onTripNow), or a read that failed: the alert still goes out, without the place.
 * Whether it should go out at all in those cases is not decided here.
 */
async function placeReader(db: SupabaseClient, session: SafeReturnSession): Promise<(recipientId: string, place: string) => string> {
  const [blocked, onTrip] = await Promise.all([
    blocksOf(db, session),
    readAcceptedTripMembership(db, session.tripId!, session.userId).then((m) => m.member),
  ]);
  return (recipientId, place) => blocked && onTrip && !blocked.has(recipientId) ? place : UNKNOWN_AREA;
}

/**
 * The session's subgroup, if it is one of the session's own trip. A row written before migration
 * 4399 can name a subgroup of another trip: that one counts as no subgroup, so the trip's own crew
 * is told. `readable` is false when it could not be asked.
 */
async function subgroupOnTrip(db: SupabaseClient, tripId: string, subgroupId: string | null | undefined, sessionId: string): Promise<{ id: string | null; readable: boolean }> {
  if (!subgroupId) return { id: null, readable: true };
  const { data, error } = await db.from("trip_subgroups").select("id").eq("id", subgroupId).eq("trip_id", tripId).maybeSingle();
  if (error) logger.error({ err: error, sessionId }, "Safe Return: the session's subgroup could not be read");
  else if (!data) logger.warn({ sessionId }, "Safe Return: the session names a subgroup that is not on its trip; it is ignored");
  return { id: data ? subgroupId : null, readable: !error };
}

// Keep diagnostics actionable without recording session IDs or provider text.
function statusReadFailure(error: { code?: string } | null): string {
  if (!error) return "missing_status";
  switch (error.code) {
    case "42501": return "read_denied";
    case "57014": return "read_cancelled";
    case "PGRST116": return "unexpected_row_count";
    default: return "read_error";
  }
}

/**
 * For a late push retry of a trusted-circle, host or crew alert: the text a
 * first dispatch would write now for a recipient who must not see the place,
 * or null when the place may still be shown. The rule is placeReader's, asked
 * again (placeStillAllowed, below): a block either way, a traveller or
 * recipient no longer on the trip the alert went through, or a read that fails
 * hides the place. A trusted contact is still told that there was a plan with a place
 * of the traveller when only the blocks could not be read. Never throws for a failed read.
 */
export async function safeReturnAlertWithoutPlace(db: SupabaseClient, sessionId: string, recipientId: string): Promise<{ title: string; body: string } | null> {
  let travellerId: string | null = null;
  let tripId: string | null = null;
  let timerEndAt: string | null = null; let how: PlaceRule = { tripId: null, subgroupId: null, trustedCircle: false }; let planItemId: string | null = null;
  try {
    const { data, error } = await db.from("safe_return_sessions").select("user_id, trip_id, subgroup_id, plan_item_id, trusted_circle_enabled, timer_end_at").eq("id", sessionId).maybeSingle();
    if (!error && data) { travellerId = (data as any).user_id ?? null; tripId = (data as any).trip_id ?? null; timerEndAt = (data as any).timer_end_at ?? null; planItemId = (data as any).plan_item_id ?? null; how = { tripId, subgroupId: (data as any).subgroup_id ?? null, trustedCircle: (data as any).trusted_circle_enabled === true }; } else if (error) logger.warn({ err: error, sessionId }, "safeReturnAlertWithoutPlace: session unreadable, the place is left out");
  } catch { /* hidden below */ }
  const allowed = travellerId ? await placeStillAllowed(db, sessionId, travellerId, how, recipientId) : false;
  if (allowed === true) return null;
  const { renderTemplate } = await import("../notifications/NotificationTemplateService.js");
  const rendered = renderTemplate("safe_return.trusted_circle_alert", {
    travelerName: travellerId ? await fetchDisplayName(db, travellerId) : "A traveler",
    area: allowed === "contact, blocks unread" && planItemId && travellerId && (await readPlanPlace(db, planItemId, travellerId)) !== "none" ? `${UNKNOWN_AREA} ${PLAN_UNCHECKED}` : UNKNOWN_AREA,
    missedTime: expectedBackTime(timerEndAt, await travellerTimeZone(db, travellerId)),
  });
  // The template is registered in this repository; without it the queued text is all there is, and it names the place.
  if (!rendered) throw new Error("safe_return.trusted_circle_alert template missing");
  return { title: rendered.title, body: rendered.body };
}

/** What the session says about who is alerted: read with it, so the retry applies the first dispatch's rule. */
interface PlaceRule { tripId: string | null; subgroupId: string | null; trustedCircle: boolean }

/**
 * placeReader's rule, asked again for one recipient of a stored alert. The notice does not record
 * which of the three alerts it was, so the session decides, as the first dispatch does:
 *
 *  - a trusted-circle contact (the circle is switched on for the session, and the session lists
 *    the recipient as an in-app contact) is held to the block rule alone (notifyTrustedCircle);
 *  - anybody else was told as the trip's host or crew (placeReader): the traveller must still be
 *    on the trip, and so must the recipient. For a session attached to a subgroup of its trip the crew is that
 *    subgroup's current members, so the recipient must be one of them, or the trip's host, whom
 *    the first dispatch alerts whatever the subgroup.
 *
 * Any read that fails hides the place: the alert goes out without it.
 */
async function placeStillAllowed(db: SupabaseClient, sessionId: string, travellerId: string, how: PlaceRule, recipientId: string): Promise<boolean | "contact, blocks unread"> {
  // Outside the try on purpose: fetchBlockedSet answers null when it cannot read, and null hides the place.
  const blocked = await fetchBlockedSet(db, travellerId);
  if (blocked?.has(recipientId)) return false;
  const unreadable = (what: string, err: unknown): false => {
    logger.warn({ err, sessionId }, `safeReturnAlertWithoutPlace: ${what} unreadable, the place is left out`);
    return false;
  };
  try {
    if (how.trustedCircle) {
      const contact = await db.from("safe_return_contacts").select("id").eq("session_id", sessionId).eq("contact_user_id", recipientId).eq("contact_method", "in_app").limit(1);
      if (contact.error || !Array.isArray(contact.data)) return unreadable("contacts", contact.error);
      if (contact.data.length > 0) return blocked ? true : "contact, blocks unread";
    }
    if (!blocked || !how.tripId) return false;
    const [traveller, recipient] = await Promise.all([
      readAcceptedTripMembership(db, how.tripId, travellerId),
      readAcceptedTripMembership(db, how.tripId, recipientId),
    ]);
    if (!(traveller.readable && traveller.member && recipient.readable && recipient.member)) return false; if (!(await onTripNow(db, how.tripId, recipientId))) return false; // as at the first dispatch
    const group = await subgroupOnTrip(db, how.tripId, how.subgroupId, sessionId); // the first dispatch's rule: a subgroup of another trip counts as none
    if (!group.readable) return false;
    if (group.id === null) return true;
    const inSubgroup = await db.from("trip_subgroup_members").select("user_id").eq("subgroup_id", group.id).eq("user_id", recipientId).is("left_at", null).limit(1);
    if (inSubgroup.error || !Array.isArray(inSubgroup.data)) return unreadable("subgroup members", inSubgroup.error);
    if (inSubgroup.data.length > 0) return true;
    const trip = await db.from("trips").select("owner_id").eq("id", how.tripId).maybeSingle();
    if (trip.error) return unreadable("trip host", trip.error);
    return (trip.data as { owner_id?: unknown } | null)?.owner_id === recipientId;
  } catch { return false; }
}

/**
 * Who of the crew has only the record of an ended trip, given back after an appeal: they are not on the trip now, and the
 * alert is for who is. The rows of a subgroup do not say it, so it is asked beside them. Null when it could not be read:
 * then the alert still goes to everybody it would have gone to, and names no place.
 */
async function crewWithOnlyTheRecord(db: SupabaseClient, session: SafeReturnSession, ofSubgroup: boolean, members: readonly unknown[]): Promise<Set<string> | null> {
  if (!ofSubgroup) return new Set(members.filter(isOnlyTheRecord).map((m: any) => String(m.user_id)));
  return askAgain(() => readRecordHolders(db, session.tripId!), null);
}

/**
 * Is this person on the trip now, with more than its record? Asked where somebody is told whatever their place on the trip:
 * the host, whom the traveller chose to have told. A host with only the record still hears that somebody did not check in,
 * because nobody else may, and not where they were last. Unread is no: the alert goes out without the place.
 */
async function onTripNow(db: SupabaseClient, tripId: string, userId: string): Promise<boolean> {
  const holders = await askAgain(() => readRecordHolders(db, tripId), null);
  return holders !== null && !holders.has(userId);
}
import { isOnlyTheRecord, readRecordHolders } from "../../domain/trips/services/TripCrewSharingStanding.js";
