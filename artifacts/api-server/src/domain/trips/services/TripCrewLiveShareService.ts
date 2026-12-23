/**
 * TripCrewLiveShareService
 *
 * Manages timed live-share sessions within a trip crew.
 * Visibility levels are capped at "nearby" — exact coordinates are never shared.
 * Writes audit events to trip_crew_location_events for every state transition.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../../lib/logger.js";
import { CHANGE_TOO_LATE, CrewMapUnavailableError } from "./TripCrewLocationService.js";
import { presenceFusion } from "../../../presence/fusion/store.js";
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
  error?: string;
}

/**
 * Start a timed live share session. Any existing active session for this
 * user+trip is stopped first (only one active session per user per trip).
 */
export async function startLiveShare(
  db: SupabaseClient,
  input: StartShareInput, /** False once the server has named the change too late; nothing is written then. */ inTime = () => true,
): Promise<StartShareResult> {
  const { tripId, userId, duration, allowedMemberIds, planEndAt } = input;
  const visibilityLevel = input.visibilityLevel ?? "neighborhood";
  const expiresAt = expiresAtFromDuration(duration, planEndAt);
  if (!expiresAt) return { ok: false, error: "A future plan end is required." }; if (!inTime()) return { ok: false, error: CHANGE_TOO_LATE };

  // Stop any existing active session.
  //
  // THE ORDER IS THE CONTRACT: "only one active session per user per trip" is
  // enforced solely by this UPDATE landing before the INSERT below. Its error
  // was never bound, and supabase-js RESOLVES on a database error, so a stop
  // that FAILED was indistinguishable from a stop that matched nothing — and
  // the insert then ran unconditionally. The trip was left holding TWO active
  // sessions for one user, and the stale one still names the OLD
  // allowed_member_ids and the OLD expiry. getCrewMap and getActiveLiveShares
  // both grant on "any active session that names you", so narrowing a share
  // (dropping a recipient, shortening the window) silently did not narrow
  // anything, while the route answered 201. Refusing here leaves the caller's
  // existing share exactly as it was — a state they already consented to — and
  // tells them to retry.
  const { error: stopError } = await db
    .from("trip_crew_location_sessions")
    .update({ status: "stopped", stopped_at: new Date().toISOString() })
    .eq("trip_id", tripId)
    .eq("user_id", userId)
    .eq("status", "active");

  if (stopError) {
    logger.error(
      { err: stopError, tripId, userId },
      "startLiveShare: could not stop the existing session; refusing to add a second active one",
    );
    return { ok: false, error: stopError.message };
  }

  // PURPOSE BINDING (3753, census-telegraph T149/T215): the row records what
  // this grant is FOR, so a reader serving another purpose refuses it
  // (lib/locationSharePurpose.ts). On a database 3753 has not reached the
  // column is absent and the row is written as before — a legacy row, which
  // the binding keeps visible to crew live-share readers only (LSP-1).
  if (!inTime()) return { ok: false, error: CHANGE_TOO_LATE }; let { data, error } = await db
    .from("trip_crew_location_sessions")
    .insert({
      trip_id: tripId,
      user_id: userId,
      visibility_level: visibilityLevel,
      status: "active",
      allowed_member_ids: allowedMemberIds,
      expires_at: expiresAt,
      purpose: CREW_LIVE_SHARE_PURPOSE,
    })
    .select("id")
    .single();
  if (error && isPurposeColumnAbsent(error)) {
    logger.warn({ tripId }, "startLiveShare: trip_crew_location_sessions.purpose absent (3753 unapplied) — writing a legacy row");
    if (!inTime()) return { ok: false, error: CHANGE_TOO_LATE }; ({ data, error } = await db
      .from("trip_crew_location_sessions")
      .insert({
        trip_id: tripId,
        user_id: userId,
        visibility_level: visibilityLevel,
        status: "active",
        allowed_member_ids: allowedMemberIds,
        expires_at: expiresAt,
      })
      .select("id")
      .single());
  }

  if (error) {
    logger.error({ err: error, tripId, userId }, "startLiveShare: insert failed");
    return { ok: false, error: error.message };
  }

  const sessionId = (data as any)?.id as string;
  await logEvent(db, tripId, userId, "live_share_started", {
    sessionId,
    duration,
    visibilityLevel,
    allowedCount: allowedMemberIds.length,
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
  userId: string,
): Promise<{ ok: boolean; error?: string; revokedEstimates?: number }> {
  const revokedEstimates = presenceFusion.revokeSubjectInScope(userId, { kind: "trip_crew", id: tripId });

  const { data: closed, error } = await db
    .from("trip_crew_location_sessions")
    .update({ status: "stopped", stopped_at: new Date().toISOString() })
    .eq("trip_id", tripId)
    .eq("user_id", userId)
    .eq("status", "active").select("id");

  if (error) {
    logger.error({ err: error, tripId, userId }, "stopLiveShare: update failed");
    return { ok: false, error: error.message };
  }

  if (closed?.length !== 0) await logEvent(db, tripId, userId, "live_share_stopped"); // anybody may ask, so only a real end is on the record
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
  const now = new Date().toISOString();
  const { data, error } = await db
    .from("trip_crew_location_sessions")
    .select("id, user_id, visibility_level, expires_at, started_at, allowed_member_ids")
    .eq("trip_id", tripId)
    .eq("status", "active")
    .gt("expires_at", now);

  // SWALLOWED READ. `error` was discarded, so an unreadable sessions table came
  // back as [] and the caller answered 200 with an EMPTY live-share list —
  // "nobody on this trip is sharing their location right now" — which is a
  // statement about the crew, not about the reader, and it is the one a member
  // would act on by not looking for anyone. The refusal reuses the crew map's
  // own 503 (CrewMapUnavailableError, degraded_unavailable, retryable) rather
  // than inventing a second vocabulary for the same condition on the same table.
  if (error) throw new CrewMapUnavailableError("trip_crew_location_sessions", String((error as any)?.message ?? (error as any)?.code ?? "db_error"));

  const audience = ((data as any[]) ?? []).filter((row) => row.user_id === viewerId || (row.allowed_member_ids ?? []).includes(viewerId));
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
  return admitted
    .map((row) => ({
      sessionId: row.id,
      userId: row.user_id,
      visibilityLevel: row.visibility_level,
      expiresAt: row.expires_at,
      startedAt: row.started_at, secondsRemaining: Math.max(0, Math.ceil((Date.parse(row.expires_at) - Date.now()) / 1000)),
      ...(row.user_id === viewerId ? { allowedMemberIds: row.allowed_member_ids ?? [] } : {}),
    }));
}

/**
 * Revoke access for a specific member from all active live shares in a trip.
 * Called when a member is removed from the trip.
 */
export async function revokeAccessForMember(
  db: SupabaseClient,
  tripId: string,
  removedUserId: string,
): Promise<void> {
  // Fetch active sessions for the trip.
  //
  // This read's error was unchecked, and it is the defect: supabase-js RESOLVES
  // on a database error rather than throwing, so `data` is null both when the
  // trip has no active live shares and when the table could not be read. The
  // loop below then iterates nothing, the function falls through to logging
  // "access_revoked", and the removed member KEEPS LIVE LOCATION ACCESS with an
  // audit trail asserting it was taken away. Of the fail-open reads in this
  // service that is the one with a physical consequence.
  const { data, error: readError } = await db
    .from("trip_crew_location_sessions")
    .select("id, allowed_member_ids")
    .eq("trip_id", tripId)
    .eq("status", "active");

  if (readError) {
    // The audit trail must record the ATTEMPT and its failure. Staying silent
    // here is what made the original defect invisible: the member is already
    // gone from trip_members, so without this row nothing anywhere says their
    // live-share access may still stand.
    await logEvent(db, tripId, removedUserId, "access_revoke_failed", {
      reason: "member_removed",
      stage: "read_sessions",
      detail: readError.message,
    });
    logger.error({ err: readError, tripId, removedUserId }, "revokeAccessForMember: could not read active sessions; access may still stand");
    throw new Error(
      `revokeAccessForMember: could not read active live-share sessions for trip ${tripId}: ${readError.message}`,
    );
  }

  const failedSessionIds: string[] = [];
  for (const row of (data as any[]) ?? []) {
    const current: string[] = row.allowed_member_ids ?? [];
    if (current.includes(removedUserId)) {
      const updated = current.filter((id: string) => id !== removedUserId);
      // Same reasoning on the write: an unchecked error here is a revocation
      // that silently did not happen.
      const { error: updateError } = await db
        .from("trip_crew_location_sessions")
        .update({ allowed_member_ids: updated })
        .eq("id", row.id);
      if (updateError) {
        failedSessionIds.push(row.id as string);
        logger.error({ err: updateError, tripId, removedUserId, sessionId: row.id }, "revokeAccessForMember: session update failed");
      }
    }
  }

  if (failedSessionIds.length > 0) {
    await logEvent(db, tripId, removedUserId, "access_revoke_failed", {
      reason: "member_removed",
      stage: "update_sessions",
      failedSessionIds,
    });
    throw new Error(
      `revokeAccessForMember: ${failedSessionIds.length} live-share session(s) still grant access to ${removedUserId} on trip ${tripId}`,
    );
  }

  // Only now, and only because every session that named them was actually
  // rewritten. "access_revoked" is an assertion about the world, not a note
  // that the function ran.
  await logEvent(db, tripId, removedUserId, "access_revoked", { reason: "member_removed" });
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
