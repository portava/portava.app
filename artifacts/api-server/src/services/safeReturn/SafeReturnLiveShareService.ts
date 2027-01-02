/**
 * SafeReturnLiveShareService
 *
 * Manages temporary live location sharing within a Safe Return session.
 *
 * Privacy rules (strictly enforced):
 *   - Only contacts listed in safe_return_contacts with can_receive_live_location=true
 *     can access recipient view.
 *   - A share is served only while its session is open and still allows live sharing
 *     (lib/locationPurposes.ts `safety_return`). Ending the session ends the view at
 *     the next read; no second write has to land for that to be true.
 *   - expires_at is a hard cutoff — access is denied from this moment on, even if
 *     status is still 'active' in the DB. A share without one is over (owner, 27 December 2026).
 *   - The recipient view never returns raw lat/lng; only approximate area is returned.
 */
import { refusedOwners } from "../../lib/contentOwnerAccounts.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto"; import { logger as rootLogger } from "../../lib/logger"; import { migrationContracts } from "../../lib/capability/v2MigrationContracts.js";
import { nameVisibilitySet, presentedName, resolveHandle } from "../../lib/publicIdentity.js";
import type { SafeReturnStatus } from "./SafeReturnService"; import { fetchBlockedSet } from "../../lib/blocks.js"; import { classifyPresence, type PresenceFreshnessClass } from "../../domain/trips/policies/tripPresenceFreshness.js";

const logger = rootLogger.child({ service: "SafeReturnLiveShareService" });

// ── Types ─────────────────────────────────────────────────────────────────────

export type LiveShareStatus = "active" | "stopped" | "expired";

export interface LiveShare {
  id: string;
  sessionId: string;
  userId: string;
  recipientUserId: string | null;
  recipientContactId: string | null;
  status: LiveShareStatus;
  startedAt: string;
  expiresAt: string | null;
  stoppedAt: string | null;
}

/**
 * Whether `approximateArea` is a fact or a placeholder.
 *
 * ── WHY THE STRING WAS NOT ENOUGH ───────────────────────────────────────────
 * `approximateArea` fell back to the literal "location unknown" for BOTH "this
 * person has no stored location state" and "user_location_state could not be
 * read". A contact watching a live share because someone did not come home
 * reads "location unknown" as a fact about the person. It was, half the time, a
 * fact about the database — and the same screen would have shown a real area
 * one retry later. The string stays (a recipient must still see something
 * honest); this field says which of the two it is, so the client can offer a
 * retry instead of presenting an outage as a person who cannot be located.
 */
export type AreaStatus = "known" | "none_recorded" | "unavailable";

/** Recipient-safe view: approximate area only, no raw GPS. */
export interface RecipientLiveShareView {
  shareId: string;
  status: LiveShareStatus;
  sharingUserName: string;
  approximateArea: string;
  areaStatus: AreaStatus; areaObservedAt: string | null; areaFreshness: PresenceFreshnessClass; // Trips §10.2: an old area is labelled. A hand-picked city was never observed: null, OFFLINE
  expiresAt: string | null;
  /** Seconds remaining until expiry. A share that is served always has one. */
  secondsRemaining: number | null;
}

// ── Default share duration ────────────────────────────────────────────────────

const DEFAULT_SHARE_DURATION_MINUTES = 60;

// ── Session rule ──────────────────────────────────────────────────────────────

/**
 * May a session in this state carry a live share?
 *
 * `safe` and `cancelled` are the terminal states (lib/stateMachines/registry.ts);
 * the rest are the ones SafeReturnService.getActiveSession calls running. `missed`
 * is deliberately included: it is the state in which a contact most needs the
 * view, and escalation level 2 prompts for a share from it.
 */
export function sessionCarriesLiveShare(status: SafeReturnStatus): boolean {
  return status === "pending" || status === "active" || status === "missed";
}

// ── Mapper ────────────────────────────────────────────────────────────────────

function mapShare(r: any): LiveShare {
  return {
    id:                  r.id,
    sessionId:           r.session_id,
    userId:              r.user_id,
    recipientUserId:     r.recipient_user_id ?? null,
    recipientContactId:  r.recipient_contact_id ?? null,
    status:              r.status as LiveShareStatus,
    startedAt:           r.started_at,
    expiresAt:           r.expires_at ?? null,
    stoppedAt:           r.stopped_at ?? null,
  };
}

// ── Service functions ─────────────────────────────────────────────────────────

/**
 * Start a live share for a given contact.
 * Requires live_share_enabled = true on the session (caller must verify).
 */
export async function startShare(
  db: SupabaseClient,
  sessionId: string,
  userId: string,
  recipientUserId: string | null,
  recipientContactId: string | null,
  durationMinutes: number = DEFAULT_SHARE_DURATION_MINUTES,
): Promise<LiveShare | "refused" | null> {
  const expiresAt = new Date(Date.now() + durationMinutes * 60_000).toISOString();
  try {
    const id = randomUUID(); const { data: stored, error } = await db
      .from("safe_return_live_shares")
      .insert({
        id, session_id:           sessionId,
        user_id:              userId,
        recipient_user_id:    recipientUserId,
        recipient_contact_id: recipientContactId,
        expires_at:           expiresAt,
      })
      .select("*")
      .single();

    if (error) logger.warn({ err: error }, "startShare: insert failed"); if (isRefusedStart(error)) return "refused"; const data = error || !stored ? await storedShare(db, id, sessionId, userId) : stored; if (!data) return null; // a lost reply may hide a share that has already replaced the earlier one

    // Write event on the session (non-fatal)
    {
      const { error: evtError } = await db.from("safe_return_events").insert({
        session_id: sessionId,
        user_id: userId,
        event_type: "live_share_started",
        metadata: { shareId: (data as any).id, durationMinutes }, // no recipient: this row outlives their account, and the share names them
      });
      if (evtError) logger.warn({ err: evtError, sessionId }, "live_share_started event write failed (non-fatal)");
    }

    return mapShare(data);
  } catch (err) {
    logger.warn({ err }, "startShare: threw");
    return null;
  }
}

/**
 * ── census L294/C2 — WHY THESE TWO MUTATIONS ANSWER AN OUTCOME ──────────────
 *
 * Both `stopShare` and `expireShare` answered `LiveShare | null`, computed as
 * `if (error || !data) return null` — the identical shape §19.2 removed from
 * every writer in `LayoverSessionService`, surviving one directory over because
 * nobody had swept for the SHAPE rather than for the `catch` keyword. The §20
 * sweep found it.
 *
 * The three cases that `null` collapsed are not interchangeable:
 *
 *   no_match     PostgREST answers a zero-row `.single()` UPDATE with
 *                `PGRST116`, which arrives as an `error`. For `expireShare`
 *                this is the overwhelmingly common case — the scheduler calls
 *                it for rows that are usually already closed — so treating it
 *                as a fault would bury the one that is not.
 *   unavailable  THE STATEMENT DID NOT COMPLETE. For `expireShare` that is a
 *                person's LOCATION STILL BEING SHARED past the moment they
 *                agreed to; for `stopShare` it is a person told their sharing
 *                is off when the write that would have stopped it failed. Both
 *                fail OPEN, which is the one direction a privacy window may
 *                never fail silently.
 *   ok           the row moved.
 *
 * `SafeReturnService.settleMutation` already draws exactly this distinction, in
 * the same product, for the same PostgREST behaviour; these two predate it.
 *
 * The `stopShare` / `expireShare` names keep their old `LiveShare | null`
 * signatures for callers that bind them. They are one-line projections of the
 * settled forms, and the projection is LOSSY ON PURPOSE — see the cross-lane
 * note in census-layover §20. Nothing that ANSWERS A PERSON may use them: the
 * stop route reads `stopShareSettled`, because "already stopped" must not be
 * said about a stop that was never written.
 */
export type LiveShareMutation =
  | { outcome: "ok"; share: LiveShare }
  /** The filter matched no row: wrong id, wrong owner, or already closed. */
  | { outcome: "no_match" }
  /** The statement did not complete. The share's state is UNKNOWN. */
  | { outcome: "unavailable"; reason: string };

/** PostgREST's "no (or multiple) rows returned" — a matched-nothing UPDATE. */
function isNoRowsError(error: unknown): boolean {
  return (error as any)?.code === "PGRST116";
}

function describeShareError(error: unknown): string {
  return String((error as any)?.message ?? (error as any)?.code ?? "db_error");
}

/**
 * User explicitly stops the live share.
 *
 * `sessionId` binds the stop to the session the caller named: a share of theirs
 * on another session is `no_match`, and stays as it is.
 */
export async function stopShareSettled(
  db: SupabaseClient,
  shareId: string,
  userId: string,
  sessionId?: string,
): Promise<LiveShareMutation> {
  try {
    const now = new Date().toISOString();
    let write = db
      .from("safe_return_live_shares")
      .update({ status: "stopped", stopped_at: now })
      .eq("id", shareId)
      .eq("user_id", userId)
      .eq("status", "active");
    if (sessionId !== undefined) write = write.eq("session_id", sessionId);
    const { data, error } = await write.select("*").single();

    if (error && !isNoRowsError(error)) {
      logger.error(
        { err: error, shareId, userId },
        "stopShare: the update did not complete — this person's location may still be shared",
      );
      return { outcome: "unavailable", reason: describeShareError(error) };
    }
    if (error || !data) return { outcome: "no_match" };

    {
      const { error: evtError } = await db.from("safe_return_events").insert({
        session_id: (data as any).session_id,
        user_id: userId,
        event_type: "live_share_stopped",
        metadata: { shareId },
      });
      if (evtError) logger.warn({ err: evtError, shareId }, "live_share_stopped event write failed (non-fatal)");
    }

    return { outcome: "ok", share: mapShare(data) };
  } catch (err) {
    logger.error({ err, shareId }, "stopShare: threw — this person's location may still be shared");
    return { outcome: "unavailable", reason: describeShareError(err) };
  }
}

/**
 * Mark a share as expired (called by cron/background job).
 * Service-role only (no userId ownership check).
 */
export async function expireShareSettled(
  db: SupabaseClient,
  shareId: string,
): Promise<LiveShareMutation> {
  try {
    const { data, error } = await db
      .from("safe_return_live_shares")
      .update({ status: "expired" })
      .eq("id", shareId)
      .eq("status", "active")
      .lte("expires_at", new Date().toISOString())
      .select("*")
      .single();

    if (error && !isNoRowsError(error)) {
      logger.error(
        { err: error, shareId },
        "expireShare: the expiry update did not complete — a live share is past its cutoff and still active",
      );
      return { outcome: "unavailable", reason: describeShareError(error) };
    }
    if (error || !data) return { outcome: "no_match" };

    {
      const { error: evtError } = await db.from("safe_return_events").insert({
        session_id: (data as any).session_id,
        user_id: (data as any).user_id,
        event_type: "live_share_expired",
        metadata: { shareId },
      });
      if (evtError) logger.warn({ err: evtError, shareId }, "live_share_expired event write failed (non-fatal)");
    }

    return { outcome: "ok", share: mapShare(data) };
  } catch (err) {
    logger.error({ err, shareId }, "expireShare: threw — a live share may be past its cutoff and still active");
    return { outcome: "unavailable", reason: describeShareError(err) };
  }
}

/** COMPATIBILITY PROJECTION — `stopShareSettled` is the honest one. */
export async function stopShare(
  db: SupabaseClient,
  shareId: string,
  userId: string,
): Promise<LiveShare | null> {
  const r = await stopShareSettled(db, shareId, userId);
  return r.outcome === "ok" ? r.share : null;
}

/** COMPATIBILITY PROJECTION — `expireShareSettled` is the honest one. */
export async function expireShare(
  db: SupabaseClient,
  shareId: string,
): Promise<LiveShare | null> {
  const r = await expireShareSettled(db, shareId);
  return r.outcome === "ok" ? r.share : null;
}

type GrantRefusal = { error: "not_found" | "forbidden" | "expired" | "stopped" | "unavailable" };

/** The share with the session and the contact it depends on, read by ONE statement. */
const GRANT_SELECT =
  "*, " +
  "session:safe_return_sessions!safe_return_live_shares_session_id_fkey(user_id, status, closed_at, live_share_enabled), " +
  "contact:safe_return_contacts!safe_return_live_shares_recipient_contact_id_fkey(session_id, contact_user_id, can_receive_live_location)";

/**
 * Is this share, right now, a current grant to this caller?
 *
 * Authorization rules (ALL must pass):
 *   1. Share exists
 *   2. Caller is the recipient_user_id (or the sharer themselves for preview)
 *   3. expires_at is set and strictly in the future
 *   4. status = 'active'
 *   5. The session is the sharer's, is still open, and still allows live sharing
 *   6. The contact the share was made to still exists, on that session, for that
 *      recipient, with can_receive_live_location = true
 *
 * ONE STATEMENT, because the rows can change independently: read one after the
 * other, a session can end after its row was read and before the contact's was,
 * and the combination that gets approved never existed. THE CLOCK IS READ LAST,
 * because a read that waits can return after the cutoff it was sent before.
 *
 * A contact that is gone is a REFUSAL, not a skipped check: 0167 declares
 * `recipient_contact_id … ON DELETE SET NULL`, so deleting a contact leaves an
 * active share that still names the recipient and has no consent row behind it.
 */
export async function readCurrentGrant(
  db: SupabaseClient,
  shareId: string,
  callerUserId: string,
): Promise<{ share: LiveShare; nowMs: number } | GrantRefusal> {
  // `error` bound. `const { data: share } = …; if (!share) return not_found`
  // told a contact that a live share they were sent DOES NOT EXIST whenever
  // the table could not be read — the most reassuring possible reading of an
  // outage on the one screen someone opens when they are worried.
  const { data, error } = await db
    .from("safe_return_live_shares")
    .select(GRANT_SELECT)
    .eq("id", shareId)
    .maybeSingle();
  const nowMs = Date.now();

  // FAIL CLOSED on an unreadable share, session or consent row — none of them is
  // ever a grant. But `unavailable` rather than `forbidden`: telling a legitimate
  // recipient they are not authorised is a false accusation that makes them stop
  // trying, where "temporarily unavailable" makes them retry. Neither discloses
  // anything.
  if (error) {
    logger.error({ err: error, shareId }, "getRecipientView: grant read failed — refusing");
    return { error: "unavailable" };
  }
  if (!data) return { error: "not_found" };

  const row = data as any;
  const share = mapShare(row);

  // Who asks comes first: to anybody but the two people of the share it reads as none, whether it is open, over or stopped.
  if (share.recipientUserId !== callerUserId && share.userId !== callerUserId) {
    return { error: "not_found" };
  }

  // Hard expiry check (code-level, before DB status): the moment of the end counts as ended.
  if (row.expires_at !== null && (typeof row.expires_at !== "string" || !Number.isFinite(Date.parse(row.expires_at)))) {
    return { error: "unavailable" };
  }
  if (share.expiresAt && new Date(share.expiresAt) <= new Date(nowMs)) {
    // Opportunistically expire in DB (fire-and-forget)
    expireShare(db, shareId).catch(() => {});
    return { error: "expired" };
  }

  if (share.status === "stopped") return { error: "stopped" };
  if (share.status === "expired") return { error: "expired" };
  if (share.status !== "active" || share.id !== shareId) return { error: "unavailable" }; if (!share.expiresAt) return { error: "expired" }; // nobody agreed to a share without an end

  // PostgREST always returns the key of an embed a select names, `null` when no
  // row matched. A missing key is an answer it cannot give, so it is unreadable.
  const { session, contact } = row;
  if (session === undefined || contact === undefined) {
    logger.error({ shareId }, "getRecipientView: the share came back without its session and contact — refusing");
    return { error: "unavailable" };
  }

  if (!session) return { error: "not_found" };
  if (session.user_id !== share.userId || session.live_share_enabled !== true) return { error: "forbidden" };
  if (session.closed_at != null || !sessionCarriesLiveShare(session.status)) return { error: "stopped" };

  if (
    !contact ||
    contact.session_id !== share.sessionId ||
    contact.contact_user_id !== share.recipientUserId ||
    contact.can_receive_live_location !== true
  ) {
    return { error: "forbidden" };
  }

  // lib/blocks.ts: a block in either direction hides each from the other. Read
  // on both passes, so one made while the area was being read counts. Answered
  // as any other refusal: the caller is not told that a block exists.
  if (callerUserId !== share.userId) {
    // A contact suspended during the read gets nothing. Whether a suspended TRAVELER's share
    // should close is an open owner question: their contact keeps the area until it is answered.
    const [blocked, refused] = await Promise.all([
      fetchBlockedSet(db, share.userId),
      refusedOwners(db, null, [callerUserId], logger, "Safe Return live share"),
    ]);
    if (!blocked || [...refused.values()].includes("owner_unreadable")) return { error: "unavailable" };
    if (refused.size || blocked.has(callerUserId)) return { error: "forbidden" };
  }

  const checkedAt = Date.now();
  if (Date.parse(share.expiresAt) <= checkedAt) return { error: "expired" };
  return { share, nowMs: checkedAt };
}

/**
 * Get the recipient-safe view of a live share.
 *
 * The grant is checked twice (`readCurrentGrant`): before anything about the
 * sharer is read, and again once all of it is in hand. The second answer is the
 * one that decides, so a share that expired, was stopped or lost its consent
 * while the area was being read is refused, and the area is dropped.
 */
export async function getRecipientView(
  db: SupabaseClient,
  shareId: string,
  callerUserId: string,
): Promise<{ view: RecipientLiveShareView } | GrantRefusal> {
  try {
    const opening = await readCurrentGrant(db, shareId, callerUserId);
    if ("error" in opening) return opening;
    const sharerId = opening.share.userId;

    const area = await readSharedArea(db, sharerId);

    // Sharer name — @handle unless they opted in to a real name (lib/publicIdentity.ts),
    // the same rule the notice that links here already follows.
    let sharingUserName = "A traveler";
    try {
      const { data: profile, error: profErr } = await db
        .from("profiles")
        .select("id, handle, username, display_name, name, account_status")
        .eq("id", sharerId)
        .maybeSingle();
      if (profErr) logger.warn({ err: profErr, shareId }, "getRecipientView: sharer name read failed");
      // Deletion marks the profile before the sign-in record (and, by cascade, this share) goes; that last step can fail and wait.
      if ((profile as any)?.account_status === "deleted") return { error: "not_found" };
      if (!profErr && profile) {
        const allowed = await nameVisibilitySet(db, [sharerId]);
        const handle = resolveHandle(profile as any);
        sharingUserName =
          presentedName(profile as any, allowed.has(sharerId)) ?? (handle ? `@${handle}` : "A traveler");
      }
    } catch { /* non-fatal */ }

    const current = await readCurrentGrant(db, shareId, callerUserId);
    if ("error" in current) return current;
    const { share, nowMs } = current;
    // A new, independently valid grant cannot authorize data from the old one.
    if (share.userId !== sharerId || share.sessionId !== opening.share.sessionId ||
        share.recipientUserId !== opening.share.recipientUserId ||
        share.recipientContactId !== opening.share.recipientContactId) {
      return { error: "forbidden" };
    }

    const secondsRemaining = share.expiresAt
      ? Math.max(0, Math.floor((new Date(share.expiresAt).getTime() - nowMs) / 1000))
      : null;

    return {
      view: {
        shareId: share.id,
        status: share.status,
        sharingUserName,
        ...area,
        expiresAt: share.expiresAt,
        secondsRemaining,
      },
    };
  } catch (err) {
    // Not `not_found`: a thrown transport error is not evidence the share does
    // not exist.
    logger.error({ err, shareId }, "getRecipientView: threw");
    return { error: "unavailable" };
  }
}

// A stop belongs to a stored share, not just to a contact. A contact may have
// several grants or have been removed since the traveler started sharing.
export async function listSenderShares(db: SupabaseClient, sessionId: string, userId: string, after?: string) {
  const pageSize = 20;
  try {
    let query = db.from("safe_return_live_shares")
      .select("id, started_at, expires_at, recipient_user_id, contact:safe_return_contacts!safe_return_live_shares_recipient_contact_id_fkey(session_id, contact_user_id, contact_name)")
      .eq("user_id", userId)
      .eq("session_id", sessionId)
      .eq("status", "active")
      .gt("expires_at", new Date().toISOString()) // and so no share without an end time: nobody can open one
      .order("id", { ascending: true })
      .limit(pageSize + 1);
    if (after) query = query.gt("id", after);
    const { data, error } = await query;
    if (error || !Array.isArray(data)) { logger.warn({ err: error, sessionId }, "live shares could not be listed"); return null; }
    const rows = data.slice(0, pageSize);
    const shares = [];
    for (const row of rows) {
      if (!row.id || !Number.isFinite(Date.parse(row.started_at)) ||
          !Number.isFinite(Date.parse(row.expires_at))) return null;
      // Keep a detached share stoppable without disclosing a different contact.
      const contact: unknown = row.contact;
      if (contact !== null && (typeof contact !== "object" ||
          !("session_id" in contact && "contact_user_id" in contact && "contact_name" in contact))) return null;
      const name = contact?.session_id === sessionId && contact.contact_user_id === row.recipient_user_id
        ? contact.contact_name : null;
      shares.push({ id:row.id, startedAt:row.started_at, expiresAt:row.expires_at,
        recipientName:typeof name === "string" ? name.trim() || null : null });
    }
    return { shares, next:data.length > pageSize ? rows[pageSize-1]!.id : null };
  } catch {
    return null;
  }
}

/** The database checked the session and the contact again under lock, and stored nothing. */
function isRefusedStart(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  return e?.code === "PT409" && e.message === "safe_return_share_refused";
}

/** Whether a start whose reply was lost was stored after all. Not found proves nothing: the insert may still be waiting. */
async function storedShare(db: SupabaseClient, id: string, sessionId: string, userId: string): Promise<Record<string, any> | null> {
  for (const wait of [0, 100, 300]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    const { data, error } = await db.from("safe_return_live_shares").select("*")
      .eq("id", id).eq("session_id", sessionId).eq("user_id", userId).eq("status", "active").maybeSingle();
    if (error) {
      logger.warn({ code: error.code, waitMs: wait }, "storedShare: could not confirm live share after lost reply");
      continue;
    }
    if (data) return data as Record<string, any>;
  }
  return null;
}

/** Why a keyed start or retry was refused. The phone decides by it what it may say and whether it keeps the request. */
export type KeyedRefusal = "ended" | "receipt_missing" | "request_changed" | "contact_changed" | "not_started";
const KEYED_REFUSALS = new Map<unknown, KeyedRefusal>([
  ["ended", "ended"], ["receipt_missing", "receipt_missing"], ["request_changed", "request_changed"],
  ["contact_not_found", "contact_changed"], ["not_permitted", "contact_changed"],
  ["session_closed", "not_started"], ["not_enabled", "not_started"],
]);

/** A keyed start must never retry through the unkeyed insert, even if the
 * command is absent. A lost response may already have replaced a prior share.
 * After one, the receipt is asked for: that question cannot start a share. */
export async function startShareWithReceipt(db: SupabaseClient, input: {
  sessionId: string; userId: string; recipientContactId: string;
  reviewedRecipientUserId: string | null; durationMinutes: number; requestId: string; recoverOnly: boolean;
}): Promise<{ outcome: "ok" | "replayed"; share: LiveShare } | { outcome: "refused"; reason: KeyedRefusal } | { outcome: "unknown" }> {
  for (const wait of [0, 100, 300]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    const recoverOnly = input.recoverOnly || wait > 0;
    const answer = await askForReceipt(db, input, recoverOnly);
    // The first question may still be on its way, so "no receipt" does not prove that nothing starts.
    if (wait && answer.outcome === "refused" && answer.reason === "receipt_missing" && !input.recoverOnly) return { outcome: "unknown" };
    if (answer.outcome !== "lost") return answer;
  }
  return { outcome: "unknown" };
}

async function askForReceipt(db: SupabaseClient, input: Parameters<typeof startShareWithReceipt>[1], recoverOnly: boolean):
  Promise<Awaited<ReturnType<typeof startShareWithReceipt>> | { outcome: "lost" }> {
  try {
    const { data, error } = await db.rpc("safe_return_start_live_share", {
      p_session_id: input.sessionId, p_user_id: input.userId, p_contact_id: input.recipientContactId,
      p_recipient: input.reviewedRecipientUserId, p_minutes: input.durationMinutes, p_request_id: input.requestId, p_recover_only: recoverOnly,
    });
    if (error) {
      // The code only: a database error can quote the row, and the row names the contact.
      logger.error({ code: error.code, sessionId: input.sessionId, recoverOnly }, "startShareWithReceipt: the command did not answer; the share is unconfirmed");
      return !NOT_ASKED.has(error.code) ? { outcome: "lost" } : recoverOnly ? { outcome: "unknown" } : { outcome: "refused", reason: "not_started" }; // asking again cannot help, and a first request started nothing
    }
    const { outcome, share } = (Array.isArray(data) && data.length === 1 ? data[0] : null) ?? {};
    const reason = KEYED_REFUSALS.get(outcome);
    if (reason) return { outcome: "refused", reason };
    if (recoverOnly && outcome === "ok") { logger.error({ sessionId: input.sessionId }, "startShareWithReceipt: a recovery answered with a new share"); return { outcome: "unknown" }; }
    if ((outcome !== "ok" && outcome !== "replayed") || !share ||
        typeof share.id !== "string" || !share.id.trim() || share.status !== "active" ||
        share.session_id !== input.sessionId || share.user_id !== input.userId ||
        share.recipient_contact_id !== input.recipientContactId || share.recipient_user_id !== input.reviewedRecipientUserId ||
        typeof share.started_at !== "string" || typeof share.expires_at !== "string" ||
        Date.parse(share.expires_at) - Date.parse(share.started_at) !== input.durationMinutes * 60_000) {
      logger.error({ sessionId: input.sessionId }, "startShareWithReceipt: the receipt is not the requested share; it is unconfirmed");
      return { outcome: "unknown" };
    }
    return { outcome, share: mapShare(share) };
  } catch {
    logger.error({ sessionId: input.sessionId, recoverOnly }, "startShareWithReceipt: threw; the share is unconfirmed");
    return { outcome: "lost" };
  }
}

/** The receipt command is not on this database, or our own check (v2SchemaCapability) did not send the request. Nothing ran. */
const NOT_ASKED = new Set<string | undefined>(["PGRST202", "SCHEMA_MISSING", "SCHEMA_UNKNOWN"]);

/** The migration that brings the receipts, with its exact text. */
export const SHARE_RECEIPTS = (([filename, checksum]) => ({ filename, checksum }))(
  migrationContracts.find(([, , objects]) => objects.includes("safe_return_start_live_share()"))!);

/** May a phone ask for a receipt of its start here? Only then does it use that way. Otherwise it starts as it always did. */
export async function shareReceiptsReady(db: SupabaseClient): Promise<boolean> {
  try {
    const { data, error } = await db.from("schema_migration_ledger").select("filename, checksum")
      .eq("filename", SHARE_RECEIPTS.filename).maybeSingle();
    if (error) logger.warn({ err: error }, "the receipt of the share migration could not be read"); return !error && data?.checksum === SHARE_RECEIPTS.checksum;
  } catch { return false; }
}

/** What an open share shows of the sharer right now. */
async function readSharedArea(
  db: SupabaseClient,
  sharerId: string,
): Promise<Pick<RecipientLiveShareView, "approximateArea" | "areaStatus" | "areaObservedAt" | "areaFreshness">> {
  // city/country from user_location_state — no raw GPS
  const { data, error } = await db
    .from("user_location_state")
    .select("city, country, last_known_at, manual_city")
    .eq("user_id", sharerId)
    .maybeSingle();
  const row = data as { city?: string | null; country?: string | null; last_known_at?: string | null; manual_city?: unknown } | null;
  const observed = classifyPresence({
    lastKnownAt: error || row?.manual_city ? null : row?.last_known_at ?? null,
    updatedAt: null, expiresAt: null, source: null, accuracyMeters: null,
  });
  const seen = { areaObservedAt: observed.observedAt, areaFreshness: observed.freshnessClass };
  if (error) {
    logger.error({ err: error, userId: sharerId }, "readSharedArea: location state unreadable");
    return { approximateArea: "location temporarily unavailable", areaStatus: "unavailable", ...seen };
  }
  const parts = [row?.city, row?.country].filter(Boolean);
  return parts.length > 0
    ? { approximateArea: parts.join(", "), areaStatus: "known", ...seen }
    : { approximateArea: "location unknown", areaStatus: "none_recorded", ...seen };
}

/** For the sharer's own list: whether their contacts are shown an area at all, and how old it is. Which area stays out of that answer. */
export async function sharedAreaState(db: SupabaseClient, sharerId: string) {
  try {
    const { areaStatus, areaObservedAt, areaFreshness } = await readSharedArea(db, sharerId);
    return { areaStatus, areaObservedAt, areaFreshness };
  } catch (err) {
    logger.error({ err, userId: sharerId }, "sharedAreaState: threw");
    return { areaStatus: "unavailable" as const, areaObservedAt: null, areaFreshness: "OFFLINE" as const };
  }
}
