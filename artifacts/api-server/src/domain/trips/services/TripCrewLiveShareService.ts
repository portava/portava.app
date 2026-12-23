/**
 * TripCrewLiveShareService
 *
 * Manages timed live-share sessions within a trip crew.
 * Visibility levels are capped at "nearby" — exact coordinates are never shared.
 * Writes audit events to trip_crew_location_events for every state transition.
 */
import { randomUUID } from "node:crypto"; import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../../lib/logger.js";
import { CHANGE_TOO_LATE, CrewMapUnavailableError } from "./TripCrewLocationService.js";
import { presenceFusion } from "../../../presence/fusion/store.js"; import { tellSharersOfEnd } from "./TripCrewShareEndedNotice.js"; import { RUNNING_OR_STARTING, isOnTrip, sharersInView, whoMayReceive, type SharingRefusal } from "./TripCrewSharingStanding.js";
import { CREW_LIVE_SHARE_PURPOSE, SharePurposeUnreadableError, admitSharesForPurpose, isPurposeColumnAbsent } from "../../../lib/locationSharePurpose.js";

const logger = rootLogger.child({ service: "TripCrewLiveShareService" });

// ── Duration helpers ──────────────────────────────────────────────────────────

export type ShareDuration = "15m" | "30m" | "1h" | "plan_end";

function expiresAtFromDuration(
  duration: ShareDuration,
  planEndAt?: string | null,
): string | null {
  const now = Date.now();
  if (duration === "15m") return new Date(now + 15 * 60_000).toISOString();
  if (duration === "30m") return new Date(now + 30 * 60_000).toISOString();
  if (duration === "1h")  return new Date(now + 60 * 60_000).toISOString();
  // Never extend an expired or unknown plan by silently choosing a fixed duration.
  if (duration === "plan_end" && planEndAt) {
    const end = new Date(planEndAt).getTime();
    if (end > now) return new Date(end).toISOString();
  }
  return null;
}

// ── Audit helper ──────────────────────────────────────────────────────────────

async function logEvent(
  db: SupabaseClient,
  tripId: string,
  userId: string,
  eventType: string,
  metadata: Record<string, unknown> = {},
): Promise<void> {
  // best-effort
  const { error } = await db.from("trip_crew_location_events").insert({
    trip_id: tripId,
    user_id: userId,
    event_type: eventType,
    metadata,
  });
  if (error) logger.warn({ err: error, tripId, eventType }, "trip crew event write failed (non-fatal)");
}

// ── Public API ────────────────────────────────────────────────────────────────

export interface StartShareInput {
  tripId: string;
  userId: string;
  duration: ShareDuration;
  visibilityLevel?: "city_only" | "neighborhood" | "nearby";
  allowedMemberIds: string[];
  planEndAt?: string | null;
}

export interface StartShareResult {
  ok: boolean;
  sessionId?: string;
  expiresAt?: string;
  error?: string; /** Set when the start was refused for good, or could not be checked. */ code?: SharingRefusal["code"]; reason?: SharingRefusal["reason"];
}

/** What a request has done to the share that was running before it, for the person to read. */
type Earlier = "" | " Your earlier share has ended." | " Your earlier share may have ended.";

/**
 * Closes the row of a start that is refused, whatever became of it: a switch-on whose answer was lost may have worked.
 * Once this write is confirmed the row can never be on again (the switch-on finds only a row without `stopped_at`). A row
 * that somebody has stopped keeps the time of that Stop. When a read or a write has failed, "nothing was started" is said
 * only after this write was confirmed.
 */
async function refuseStart(
  db: SupabaseClient,
  sessionId: string,
  arrivedAt: number,
  why: SharingRefusal,
  earlier: Earlier = "",
): Promise<StartShareResult> {
  const { error } = await db
    .from("trip_crew_location_sessions")
    .update({ status: "stopped", stopped_at: justBefore(arrivedAt) })
    .eq("id", sessionId).or(RUNNING_OR_STARTING);
  if (error) logger.error({ err: error, sessionId }, "live share: a refused start could not be closed");
  if (!error || why.code !== "degraded_unavailable") return { ok: false, ...why, ...(why.code === "degraded_unavailable" ? { reason: "not_started" as const } : {}) };
  return { ok: false, code: why.code, error: `We could not confirm this request, so sharing may be on.${earlier} Press Stop sharing to end it.` };
}

/**
 * Start a timed live share session. The row is written switched off and checked against everything newer; then the share
 * that is running is ended, and this one is switched on (switchOn). So there is at most one active session per user and
 * trip, and a start that is refused by a check leaves the running share as it was.
 */
export async function startLiveShare(
  db: SupabaseClient,
  input: StartShareInput, /** False once the server has named the change too late; nothing is started then. */ inTime = () => true, /** When the request reached the server: a Stop or a start that came after it wins. */ arrivedAt = Date.now(),
): Promise<StartShareResult> {
  const { tripId, userId, duration, allowedMemberIds, planEndAt } = input;
  const visibilityLevel = input.visibilityLevel ?? "neighborhood";
  const expiresAt = expiresAtFromDuration(duration, planEndAt);
  if (!expiresAt) return { ok: false, error: "A future plan end is required." }; if (!inTime()) return { ok: false, error: CHANGE_TOO_LATE };

  // The id is chosen here, so that a row whose answer is lost can still be closed.
  const sessionId = randomUUID();
  // PURPOSE BINDING (3753, census-telegraph T149/T215): the row records what
  // this grant is FOR, so a reader serving another purpose refuses it
  // (lib/locationSharePurpose.ts). On a database 3753 has not reached the
  // column is absent and the row is written as before — a legacy row, which
  // the binding keeps visible to crew live-share readers only (LSP-1).
  if (!inTime()) return { ok: false, error: CHANGE_TOO_LATE }; let { error } = await db
    .from("trip_crew_location_sessions")
    .insert({
      id: sessionId,
      trip_id: tripId,
      user_id: userId,
      visibility_level: visibilityLevel,
      status: "stopped", started_at: new Date(arrivedAt).toISOString(), // with no stopped_at: on its way
      allowed_member_ids: allowedMemberIds,
      expires_at: expiresAt,
      purpose: CREW_LIVE_SHARE_PURPOSE,
    })
    .select("id")
    .single();
  if (error && isPurposeColumnAbsent(error)) {
    logger.warn({ tripId }, "startLiveShare: trip_crew_location_sessions.purpose absent (3753 unapplied) — writing a legacy row");
    if (!inTime()) return { ok: false, error: CHANGE_TOO_LATE }; ({ error } = await db
      .from("trip_crew_location_sessions")
      .insert({
        id: sessionId, trip_id: tripId,
        user_id: userId,
        visibility_level: visibilityLevel,
        status: "stopped", started_at: new Date(arrivedAt).toISOString(),
        allowed_member_ids: allowedMemberIds,
        expires_at: expiresAt,
      })
      .select("id")
      .single());
  }

  if (error) {
    logger.error({ err: error, tripId, userId }, "startLiveShare: insert failed");
    return refuseStart(db, sessionId, arrivedAt, { code: "degraded_unavailable", error: "We could not save this request, so nothing was started. Please try again." });
  }

  const recipients = await switchOn(db, sessionId, input, arrivedAt, inTime); if (!Array.isArray(recipients)) return recipients;
  await logEvent(db, tripId, userId, "live_share_started", {
    sessionId,
    duration,
    visibilityLevel,
    allowedCount: recipients.length,
  });

  return { ok: true, sessionId, expiresAt };
}

/**
 * Stop the caller's active live share session for a trip.
 *
 * REVOKES THE FUSION STORE'S COPY FIRST (owner decision A). The store retains
 * the member's last admitted crew estimate under the scope
 * `{ trip_crew, tripId }` for up to its TTL; stopping the share is the consent
 * withdrawal that scope exists to honour, so the estimate goes before the row
 * is closed — a concurrent fused read between the two must already see
 * nothing. The count is returned so a caller (and a test) can see the effect
 * rather than infer it.
 */
export async function stopLiveShare(
  db: SupabaseClient,
  tripId: string,
  userId: string, /** When the request reached the server. */ arrivedAt = Date.now(),
): Promise<{ ok: boolean; error?: string; revokedEstimates?: number }> {
  const revokedEstimates = presenceFusion.revokeSubjectInScope(userId, { kind: "trip_crew", id: tripId });

  const close = () => db
    .from("trip_crew_location_sessions")
    .update({ status: "stopped", stopped_at: new Date(arrivedAt).toISOString() })
    .eq("trip_id", tripId)
    .eq("user_id", userId)
    .or(RUNNING_OR_STARTING).select(CLOSED); const { data: closed, error } = await close();

  if (error) {
    logger.error({ err: error, tripId, userId }, "stopLiveShare: update failed");
    return { ok: false, error: error.message };
  }

  if (closed?.length !== 0) { await logEvent(db, tripId, userId, "live_share_stopped"); await tellOfNewerShare(db, closed, arrivedAt); } else return stopWhatMayCome(db, tripId, userId, arrivedAt, close, revokedEstimates); // anybody may ask, so only a real end, or a member's Stop, is on the record
  return { ok: true, revokedEstimates };
}

/**
 * Get active live shares visible to the viewer in a trip.
 * Owners can also manage their own shares. Only the owner sees the recipient list.
 */
export async function getActiveLiveShares(
  db: SupabaseClient,
  tripId: string,
  viewerId: string,
): Promise<Array<{
  sessionId: string;
  userId: string;
  visibilityLevel: string;
  expiresAt: string;
  startedAt: string; /** The phone's clock may be wrong. */ secondsRemaining: number;
  allowedMemberIds?: string[];
}>> {
  const { data, error } = await db
    .from("trip_crew_location_sessions")
    .select("id, user_id, visibility_level, expires_at, started_at, allowed_member_ids")
    .eq("trip_id", tripId)
    .eq("status", "active");
  // One clock for what still runs and for the seconds left, read when the answer is here.
  const now = Date.now();

  // SWALLOWED READ. `error` was discarded, so an unreadable sessions table came
  // back as [] and the caller answered 200 with an EMPTY live-share list —
  // "nobody on this trip is sharing their location right now" — which is a
  // statement about the crew, not about the reader, and it is the one a member
  // would act on by not looking for anyone. The refusal reuses the crew map's
  // own 503 (CrewMapUnavailableError, degraded_unavailable, retryable) rather
  // than inventing a second vocabulary for the same condition on the same table.
  if (error) throw new CrewMapUnavailableError("trip_crew_location_sessions", String((error as any)?.message ?? (error as any)?.code ?? "db_error"));

  const audience = ((data as any[]) ?? []).filter((row) => Date.parse(row.expires_at) > now && (row.user_id === viewerId || (row.allowed_member_ids ?? []).includes(viewerId)));
  // PURPOSE BINDING (3753): this list serves the crew live share and nothing
  // else; a share granted for another purpose is not on it. An unreadable
  // purpose is the same 503 as an unreadable session table.
  let admitted: any[];
  try {
    admitted = await admitSharesForPurpose(db, audience, CREW_LIVE_SHARE_PURPOSE);
  } catch (err) {
    if (err instanceof SharePurposeUnreadableError) throw new CrewMapUnavailableError("trip_crew_location_sessions", err.detail);
    throw err;
  }
  const inView = await sharersInView(db, tripId, viewerId, [...new Set(admitted.map((row) => row.user_id as string).filter((id) => id !== viewerId))]);
  // The same 503: leaving the others out would say that they do not share. The app then says that it could not check, and
  // keeps Stop for the reader's own share (useCrewSharing, CrewMapSection). Nothing is asked when nobody else shares.
  if (inView === null) throw new CrewMapUnavailableError("profiles", "who of the others may be shown could not be read");
  return admitted.filter((row) => row.user_id === viewerId || inView.has(row.user_id)).map((row) => ({
      sessionId: row.id,
      userId: row.user_id,
      visibilityLevel: row.visibility_level,
      expiresAt: row.expires_at,
      startedAt: row.started_at, secondsRemaining: Math.max(0, Math.ceil((Date.parse(row.expires_at) - now) / 1000)),
      ...(row.user_id === viewerId ? { allowedMemberIds: row.allowed_member_ids ?? [] } : {}),
    }));
}

/** How often a removal takes the name off the shares before it ends the ones that still have it. */
const REVOKE_ROUNDS = 3;

/**
 * Revoke access for a specific member from all live shares in a trip, also from those that are still on their way.
 * Called when a member is removed from the trip.
 *
 * Another removal, or a start, may write the same list. So each write finds the row only while the list is the one that
 * was read, and the shares are read again until none names this person. A share that still does after REVOKE_ROUNDS is
 * ended: the sharer can start a new one, but the removed person must not go on seeing them. A share on which nobody is
 * left ends too, because its sharer would go on believing that somebody sees them. The answer names both, and their sharers are told.
 */
export async function revokeAccessForMember(
  db: SupabaseClient,
  tripId: string,
  removedUserId: string,
): Promise<{ endedSessionIds: string[] }> {
  let naming: any[] = []; const alone: any[] = []; // the shares that ended because nobody was left on them
  for (let round = 0; round <= REVOKE_ROUNDS; round++) {
    // This read's error was unchecked, and it is the defect: supabase-js RESOLVES
    // on a database error rather than throwing, so `data` is null both when the
    // trip has no active live shares and when the table could not be read. The
    // function then logged "access_revoked", and the removed member KEPT LIVE
    // LOCATION ACCESS with an audit trail asserting it was taken away. Of the
    // fail-open reads in this service that is the one with a physical consequence.
    const { data, error: readError } = await db
      .from("trip_crew_location_sessions")
      .select("id, trip_id, user_id, status, allowed_member_ids, expires_at")
      .eq("trip_id", tripId)
      .or(RUNNING_OR_STARTING);

    if (readError) {
      // The audit trail must record the ATTEMPT and its failure. Staying silent
      // here is what made the original defect invisible: the member is already
      // gone from trip_members, so without this row nothing anywhere says their
      // live-share access may still stand.
      await logEvent(db, tripId, removedUserId, "access_revoked", {
        failed: true, reason: "member_removed", // the table knows no other word for it
        stage: "read_sessions",
        detail: readError.message,
      });
      logger.error({ err: readError, tripId, removedUserId }, "revokeAccessForMember: could not read active sessions; access may still stand");
      throw new Error(
        `revokeAccessForMember: could not read active live-share sessions for trip ${tripId}: ${readError.message}`,
      );
    }

    naming = ((data as any[]) ?? []).filter((row) => (row.allowed_member_ids ?? []).includes(removedUserId));
    if (naming.length === 0 || round === REVOKE_ROUNDS) break;
    for (const row of naming) {
      const current: string[] = row.allowed_member_ids;
      // A write that fails, or finds a changed list, leaves the name on the row, and the next read finds it.
      const left = current.filter((id: string) => id !== removedUserId), ends = left.length === 0;
      const write = db
        .from("trip_crew_location_sessions")
        .update({ allowed_member_ids: left, ...(ends ? { status: "stopped", stopped_at: new Date().toISOString() } : {}) })
        .eq("id", row.id).eq("allowed_member_ids", `{${current.join(",")}}`);
      const { data: written, error: updateError } = ends ? await write.or(RUNNING_OR_STARTING).select("id") : { data: null, error: (await write).error };
      if ((written as any[] | null)?.length) alone.push(row);
      if (updateError) logger.error({ err: updateError, tripId, removedUserId, sessionId: row.id }, "revokeAccessForMember: session update failed");
    }
  }

  const endedSessionIds: string[] = [], failedSessionIds: string[] = [], unchanged: any[] = [];
  for (const row of alone) {
    endedSessionIds.push(row.id as string);
    presenceFusion.revokeSubjectInScope(row.user_id, { kind: "trip_crew", id: tripId });
    await logEvent(db, tripId, row.user_id, "live_share_stopped", { sessionId: row.id, reason: "nobody_left" });
  }
  for (const row of naming) {
    const { error: endError } = await db
      .from("trip_crew_location_sessions")
      .update({ status: "stopped", stopped_at: new Date().toISOString() })
      .eq("id", row.id).or(RUNNING_OR_STARTING);
    if (endError) {
      failedSessionIds.push(row.id as string);
      logger.error({ err: endError, tripId, removedUserId, sessionId: row.id }, "revokeAccessForMember: a share that still names the removed person could not be ended");
      continue;
    }
    endedSessionIds.push(row.id as string);
    presenceFusion.revokeSubjectInScope(row.user_id, { kind: "trip_crew", id: tripId });
    logger.error({ tripId, removedUserId, sessionId: row.id }, "revokeAccessForMember: the removed person could not be taken off this share, so it was ended");
    await logEvent(db, tripId, row.user_id, "live_share_stopped", { sessionId: row.id, reason: "removed_member_could_not_be_taken_off" }); unchanged.push(row);
  }
  // A start that was still on its way answers for itself: its sharer was never told that anybody sees them.
  const ran = (rows: any[]) => rows.filter((row) => row.status === "active").map((row) => ({ id: row.id, trip_id: tripId, user_id: row.user_id, expires_at: row.expires_at }));
  await tellSharersOfEnd(db, ran(alone), "nobody_left"); await tellSharersOfEnd(db, ran(unchanged), "list_not_changed");

  if (failedSessionIds.length > 0) {
    await logEvent(db, tripId, removedUserId, "access_revoked", {
      failed: true, reason: "member_removed",
      stage: "update_sessions",
      failedSessionIds,
    });
    throw new Error(
      `revokeAccessForMember: ${failedSessionIds.length} live-share session(s) still grant access to ${removedUserId} on trip ${tripId}`,
    );
  }

  // Only now, and only because no share that runs or is on its way names them
  // any more. "access_revoked" without `failed` is an assertion about the world,
  // not a note that the function ran.
  await logEvent(db, tripId, removedUserId, "access_revoked", { reason: "member_removed", ...(endedSessionIds.length > 0 ? { endedSessionIds } : {}) });
  return { endedSessionIds };
}

// ── Background expiry sweep ───────────────────────────────────────────────────

/**
 * Mark all expired active sessions as 'expired' and write audit events.
 * Called by the background cleanup job every 5 minutes.
 */
export async function sweepExpiredLiveShares(db: SupabaseClient): Promise<number> {
  const now = new Date().toISOString();

  const { data, error } = await db
    .from("trip_crew_location_sessions")
    .update({ status: "expired", stopped_at: now })
    .eq("status", "active")
    .lt("expires_at", now)
    .select("id, trip_id, user_id");

  if (error) {
    logger.error({ err: error }, "sweepExpiredLiveShares: update failed");
    return 0;
  }

  const expired = (data as any[]) ?? [];
  for (const row of expired) {
    await logEvent(db, row.trip_id, row.user_id, "live_share_expired", { sessionId: row.id });
  }

  return expired.length;
}

/** The caller's own running share on this trip, or null. For somebody who is not a member of it, too. */
export async function readOwnShare(
  db: SupabaseClient, tripId: string, userId: string,
): Promise<{ ok: true; share: { sessionId: string; expiresAt: string; secondsRemaining: number } | null } | { ok: false }> {
  const { data, error } = await db.from("trip_crew_location_sessions").select("id, expires_at")
    .eq("trip_id", tripId).eq("user_id", userId).eq("status", "active"); const now = Date.now(); // read once, when the answer is here
  if (error) { logger.warn({ err: error, tripId }, "readOwnShare: could not read the caller's own share"); return { ok: false }; }
  const last = ((data as any[]) ?? []).filter((row) => Date.parse(row.expires_at) > now).sort((a, b) => Date.parse(b.expires_at) - Date.parse(a.expires_at))[0];
  return { ok: true, share: last ? { sessionId: last.id, expiresAt: last.expires_at,
    secondsRemaining: Math.max(0, Math.ceil((Date.parse(last.expires_at) - now) / 1000)) } : null };
}

/** What a start ends counts as older than the start, so that the start is not turned away by it. */
const justBefore = (arrivedAt: number): string => new Date(arrivedAt - 1).toISOString();

const STOPPED_SINCE = "You stopped sharing after this, so it was not started.";
const ENDED_SINCE = "Something newer ended this request to share, so it was not started.";
const STARTED_SINCE = "A newer request to share took its place, so this one was not started.";

/**
 * Switches a written share on, unless something newer speaks against it: a Stop, a later start, the end of the membership,
 * of the trip or of the account. Whatever comes after these reads finds the row and ends it, because each of them is
 * written BEFORE the update that ends the shares. So the order holds between server processes too.
 *
 * Who is not on the trip any more is taken off the recipients first, and then everything is read again: a removal writes
 * the membership before it looks for shares, so either this read sees it or the removal finds the written list.
 *
 * Only then does the older share end, directly before this one goes on. Answers with the recipients, or with the refusal.
 */
async function switchOn(
  db: SupabaseClient, sessionId: string, { tripId, userId, allowedMemberIds }: StartShareInput, arrivedAt: number, inTime: () => boolean,
): Promise<StartShareResult | string[]> {
  const refuse = (why: SharingRefusal, earlier?: Earlier) => refuseStart(db, sessionId, arrivedAt, why, earlier);
  const unread = (err: unknown, earlier: Earlier = "") => {
    logger.error({ err, tripId, userId }, "live share: a start could not be checked or switched on; refusing it");
    return refuse({ code: "degraded_unavailable", error: `We could not check this request, so nothing was started.${earlier} Please try again.` }, earlier);
  };

  let recipients = allowedMemberIds, running: any[];
  for (;;) {
    const [stops, others, may] = await Promise.all([
      db.from("trip_crew_location_events").select("id").eq("trip_id", tripId).eq("user_id", userId)
        .eq("event_type", "live_share_stopped").gt("created_at", justBefore(arrivedAt)).limit(1),
      db.from("trip_crew_location_sessions").select("id, status, started_at, stopped_at").eq("trip_id", tripId).eq("user_id", userId)
        .neq("id", sessionId).order("created_at", { ascending: false }).limit(50),
      whoMayReceive(db, tripId, userId, recipients),
    ]);
    if (!Array.isArray(may)) return refuse(may);
    if (stops.error || others.error) return unread(stops.error ?? others.error);
    const rows = (others.data as any[]) ?? [];
    running = rows.filter((row) => row.status === "active" || row.stopped_at === null);
    if (running.some((row) => Date.parse(row.started_at) > arrivedAt)) return refuse({ code: "conflict", error: STARTED_SINCE });
    if (stops.data?.length || rows.some((row) => row.status === "stopped" && Date.parse(row.stopped_at) >= arrivedAt)) return refuse({ code: "conflict", error: STOPPED_SINCE });
    if (!inTime()) return { ok: false, error: CHANGE_TOO_LATE }; // the row was never on
    if (may.length === recipients.length) break;
    const { error } = await db.from("trip_crew_location_sessions").update({ allowed_member_ids: may }).eq("id", sessionId);
    if (error) return unread(error);
    recipients = may;
  }

  // Every older share, not only those that were read. When this fails nothing is switched on: with another active session
  // the older one would still name the OLD recipients and the OLD end, and the readers show a share to everybody it names.
  const replaces = running.some((row) => row.status === "active");
  const older = await db.from("trip_crew_location_sessions").update({ status: "stopped", stopped_at: justBefore(arrivedAt) })
    .eq("trip_id", tripId).eq("user_id", userId).neq("id", sessionId).or(RUNNING_OR_STARTING).lt("started_at", new Date(arrivedAt + 1).toISOString());
  if (older.error) return unread(older.error, replaces ? " Your earlier share may have ended." : "");
  const earlier: Earlier = replaces ? " Your earlier share has ended." : "";
  if (!inTime()) return refuse({ code: "degraded_unavailable", error: `This took too long, so nothing was started.${earlier} Please try again.` }, earlier);

  const on = await db.from("trip_crew_location_sessions").update({ status: "active" }).eq("id", sessionId).eq("status", "stopped").is("stopped_at", null).select("id");
  if (on.error) return unread(on.error, earlier);
  return on.data?.length === 0 ? { ok: false, code: "conflict", error: ENDED_SINCE } : recipients;
}

/**
 * A Stop that found nothing to end may be ahead of a start that is still on its way, on this server or another. It is put
 * on the record first, where the start looks (switchOn), and then the shares are ended once more: a start that looked
 * before the record was there has written its row by then. Only a member can have a start on its way, so nobody else
 * leaves a trace. A Stop that cannot be put on the record is not confirmed.
 */
async function stopWhatMayCome(
  db: SupabaseClient, tripId: string, userId: string, arrivedAt: number,
  close: () => PromiseLike<{ data: unknown; error: { message: string } | null }>, revokedEstimates: number,
): Promise<{ ok: boolean; error?: string; revokedEstimates?: number }> {
  if (await isOnTrip(db, tripId, userId) === false) return { ok: true, revokedEstimates };
  const mark = await db.from("trip_crew_location_events").insert(
    { trip_id: tripId, user_id: userId, event_type: "live_share_stopped", created_at: new Date(arrivedAt).toISOString(), metadata: { nothingRunning: true } });
  const { error, data } = mark.error ? mark : await close();
  if (!error) { await tellOfNewerShare(db, data, arrivedAt); return { ok: true, revokedEstimates }; }
  logger.error({ err: error, tripId, userId }, "stopLiveShare: a start that is on its way could not be ruled out");
  return { ok: false, error: error.message };
}

/** What a Stop reads back of the rows that it closed. */
const CLOSED = "id, trip_id, user_id, started_at, expires_at";

/**
 * A Stop ends everything that runs, also a share that was started after it on another phone while the Stop was held up.
 * It stays that way: the clocks of two servers are not the same, and a share that goes on after a Stop is the worse
 * mistake. But somebody was told that this share is on, so they are told that it ended. A start that was still on its way
 * answers for itself: only a share that is on the record as started was confirmed.
 */
async function tellOfNewerShare(db: SupabaseClient, closed: unknown, arrivedAt: number): Promise<void> {
  const newer = ((closed as any[] | null) ?? []).filter((row) => Date.parse(row.started_at) > arrivedAt);
  if (newer.length === 0) return;
  const { data, error } = await db.from("trip_crew_location_events").select("metadata").eq("trip_id", newer[0].trip_id).eq("user_id", newer[0].user_id)
    .eq("event_type", "live_share_started").gt("created_at", new Date(arrivedAt).toISOString()).limit(50);
  if (error) logger.warn({ err: error }, "whether a newer share was confirmed could not be read; its sharer is told that it ended");
  const confirmed = new Set(((data as any[]) ?? []).map((event) => event.metadata?.sessionId));
  await tellSharersOfEnd(db, newer.filter((row) => error || confirmed.has(row.id)), "late_stop");
}
