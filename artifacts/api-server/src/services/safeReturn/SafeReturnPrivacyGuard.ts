/**
 * SafeReturnPrivacyGuard
 *
 * Guards exact GPS from leaking through Safe Return API responses.
 * All public API shapes must go through stripGPS before sending.
 *
 * Also provides requireSafeReturnRecipient — an Express middleware that
 * verifies a caller is an authorized live-share recipient.
 */
import type { Request, Response, NextFunction } from "express";
import { requireUser, sendError } from "../../lib/http";
import { getServiceClient } from "../../lib/supabase";
import { recordTelegraphMetric } from "../../domain/telegraph/services/telegraphObservability.js";

// ── GPS stripping ─────────────────────────────────────────────────────────────

/** Fields that must never appear in public Safe Return API responses. */
const GPS_FIELDS = ["lat", "lng", "latitude", "longitude", "coords", "coordinates"] as const;

/**
 * Deeply remove GPS fields from an object.  Safe to call on null/undefined.
 * Returns a new object (does not mutate the original).
 */
export function stripGPS<T extends Record<string, any>>(obj: T): Omit<T, typeof GPS_FIELDS[number]> {
  if (!obj || typeof obj !== "object") return obj;
  const result: any = Array.isArray(obj) ? [] : {};
  for (const key of Object.keys(obj)) {
    if ((GPS_FIELDS as readonly string[]).includes(key)) continue;
    const val = obj[key];
    result[key] = val && typeof val === "object" ? stripGPS(val) : val;
  }
  return result;
}

/**
 * Public-safe session shape: strip GPS and internal metadata.
 * Call this before every session response.
 */
export function toPublicSession(session: Record<string, any>): Record<string, any> {
  return stripGPS({
    id:                   session.id,
    status:               session.status,
    escalationLevel:      session.escalationLevel,
    timerStartAt:         session.timerStartAt,
    timerEndAt:           session.timerEndAt,
    trustedCircleEnabled: session.trustedCircleEnabled,
    liveShareEnabled:     session.liveShareEnabled,
    notifyHostEnabled:    session.notifyHostEnabled,
    notifyTripCrewEnabled:session.notifyTripCrewEnabled,
    planItemId:           session.planItemId,
    tripId:               session.tripId,
    triggerReason:        session.triggerReason,
    emergencyNote:        session.emergencyNote,
    closedAt:             session.closedAt,
    createdAt:            session.createdAt,
    updatedAt:            session.updatedAt,
    // Deliberately excluded: userId (implied by auth), lastSafeConfirmationAt (internal)
  });
}

/**
 * Public-safe contact shape: strip phone/email unless the caller is the owner.
 */
export function toPublicContact(contact: Record<string, any>, isOwner: boolean): Record<string, any> {
  const base: Record<string, any> = {
    id:                     contact.id,
    sessionId:              contact.sessionId,
    contactUserId:          contact.contactUserId,
    contactName:            contact.contactName,
    contactMethod:          contact.contactMethod,
    canReceiveLiveLocation: contact.canReceiveLiveLocation,
    notifiedAt:             contact.notifiedAt,
    acknowledgedAt:         contact.acknowledgedAt,
  };
  // Only expose phone/email to the session owner
  if (isOwner) {
    base.contactPhone = contact.contactPhone;
    base.contactEmail = contact.contactEmail;
  }
  return base;
}

// ── requireSafeReturnRecipient middleware ─────────────────────────────────────

/*
  TELEGRAPH §28 SLO-04 / CENSUS T349 — "expired precise-location leakage = 0".

  The guarantee was enforced by two independent artifacts — this gate, and
  `stripGPS` on the way out — and counted by NOTHING, so a regression would have
  been silent. `census-telegraph.md` §13.4 classified the row as branch-fixable
  with the emitter's home named as this file, and §12 recorded the same as a
  ceiling it could not pass.

  The metric key is written as a LITERAL at each call below rather than through a
  shared constant, matching `lib/blockGuard.ts` (SLO-05 / SLO-14). That is not
  style: `check:telegraph-slos` finds emission sites with a regex over the
  literal, so a constant would hide every one of them from the guard that exists
  to catch a typo'd key — which the recorder ignores at runtime by design.
*/

/**
 * Express middleware that verifies the authenticated user is an authorized
 * recipient of the live share identified by req.params.shareId.
 *
 * On success: attaches { shareId, callerUserId, db } to req.safeReturnRecipient.
 * On failure: sends the appropriate error response and calls next() without
 * setting the attachment (route should guard on its absence).
 *
 * Use on: GET /api/safe-return/live-share/:shareId
 */
export async function requireSafeReturnRecipient(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const auth = await requireUser(req, res);
  if (!auth) return; // requireUser already sent the error

  const shareId = req.params.shareId;
  if (!shareId) {
    sendError(res, "invalid_payload", "shareId is required");
    return;
  }

  const db = getServiceClient() ?? (auth as any).client;
  if (!db) {
    sendError(res, "server_not_configured");
    return;
  }

  // `error` bound and checked BEFORE `!share`.
  //
  // This middleware is the gate on the recipient view — the page a trusted
  // contact opens when someone has not come home. `const { data: share } = …`
  // made an unreadable `safe_return_live_shares` indistinguishable from a share
  // that does not exist, and the contact was told "Live share not found": a
  // confident, final, reassuring answer produced by a query that did not run.
  // The refusal stays (nothing is served on an unreadable gate) but it now says
  // "try again" instead of "there is nothing here".
  const { data: share, error: shareErr } = await db
    .from("safe_return_live_shares")
    .select("id, session_id, user_id, recipient_user_id, recipient_contact_id, status, expires_at")
    .eq("id", shareId)
    .maybeSingle();

  if (shareErr) {
    (req as any).log?.error?.({ err: shareErr, shareId }, "safe-return live-share gate: share read failed");
    // census T349 / SLO-04. The refusal below is right and it is not a
    // MEASUREMENT of the expiry guarantee: nothing was read, so expiry was
    // never evaluated. `unknown` is the rate at which this privacy gate is
    // failing closed — invisible in any success metric, and the shape a leak
    // begins as. Same distinction `lib/blockGuard.ts` already draws for SLO-05.
    recordTelegraphMetric("expired_precise_location_leakage", "unknown");
    sendError(res, "degraded_unavailable", "This live share could not be loaded. Please try again.");
    return;
  }

  const s = share as any; // Who asks comes first: a share of two other people reads as none, whether it is open, over or stopped.
  if (!s || (s.recipient_user_id !== auth.user.id && s.user_id !== auth.user.id)) {
    sendError(res, "not_found", "Live share not found");
    return;
  }

  // Hard expiry check: the moment of the end counts as ended.
  // An open share without an end time is over as well: every location share has one (owner, 27 December 2026).
  if (s.expires_at ? new Date(s.expires_at) <= new Date() : s.status === "active") {
    // The gate RAN and refused: zero coordinates left for an expired share.
    recordTelegraphMetric("expired_precise_location_leakage", "ok");
    await refuseEndedShare(res, db, s, auth.user.id, "Live share has expired");
    return;
  }

  if (s.status !== "active") {
    // Revocation is the same guarantee reached by the other door — `stopped`
    // and `expired` are both terminal states of the same CHECK constraint.
    recordTelegraphMetric("expired_precise_location_leakage", "ok");
    await refuseEndedShare(res, db, s, auth.user.id, "Live share is no longer active");
    return;
  }

  // Strict recipient-only check — the sharer accesses their own share data
  // through the session endpoints, not this recipient-view endpoint.
  if (s.recipient_user_id !== auth.user.id) {
    sendError(res, "forbidden", "You are not an authorized recipient of this share");
    return;
  }

  // The gate is about to ADMIT a live location view, and the expiry test above
  // bounded it: the share has an end time, and that is still in the future.
  //
  // `safe_return_live_shares.expires_at` is NULLABLE
  // (`baseline/20260819_baseline_structure.sql:9747#expires_at timestamp with time zone,`),
  // and until 27 December 2026 the test asked `if (s.expires_at && …)`. So an
  // active share with no `expires_at` was admitted every time, forever, and all
  // this gate did was count it as a violation (census T349). §30A.20 and T356
  // require a location share to carry an expiry, and the owner decided the same:
  // one without an end time is refused as ended, for its contact as for anybody
  // else.
  //
  // Migration 4450 stops the shares that were stored without one and keeps new
  // ones out with a CHECK. The refusal here does not wait for it, and stays
  // after it: a database without 4450, or one it was taken off again, serves no
  // share for longer than somebody agreed to.
  //
  // So no arm of this gate records a `violation` any more. The SLO keeps its
  // target of zero, and a change that admits an unbounded share again fails
  // `test/telegraphExpiredLocationMeasured.test.ts`, which asks for the refusal
  // and for the count together.
  //
  recordTelegraphMetric("expired_precise_location_leakage", "ok");

  // Attach to request for route handler
  (req as any).safeReturnRecipient = {
    shareId,
    callerUserId: auth.user.id,
    db,
    share: s,
  };

  next();
}

import { readCurrentGrant } from "./SafeReturnLiveShareService.js";

/**
 * A contact with an old link must not read "ended" as the end of sharing while a newer share to them is open.
 * `newerShareId` leads them to it, because the notice of the newer share may never have reached them. It tells them
 * nothing more: only a contact whom that share admits right now gets it.
 *
 * When it cannot be read whether there is a newer share, `newerShareUnknown` asks that contact to try again: "ended" alone
 * would be final. It is a 404 too, because an app that does not know the field takes the area away on 404 and not on 503.
 * Anybody else gets the usual answer, because nothing is read for them.
 */
export async function refuseEndedShare(res: Response, db: any, old: any, callerId: string, ended: string): Promise<void> {
  const newerShareId = await newerShareFor(db, old, callerId);
  if (newerShareId === UNREADABLE) {
    res.status(404).json({ error: "not_found", newerShareUnknown: true,
      message: "We could not check whether a newer one is open. Please open the link again" });
    return;
  }
  if (!newerShareId) { sendError(res, "not_found", ended); return; }
  res.status(404).json({ error: "not_found", newerShareId,
    message: "A newer live share with you is open. Look for it in your notifications, or ask them to share again" });
}

async function newerShareFor(db: any, old: any, callerId: string): Promise<string | typeof UNREADABLE | null> {
  if (old.recipient_user_id !== callerId || !old.session_id) return null;
  try {
    const { data, error } = await db.from("safe_return_live_shares").select("id")
      .eq("session_id", old.session_id).eq("user_id", old.user_id)
      .eq("recipient_user_id", callerId).eq("status", "active")
      .order("started_at", { ascending: false }).limit(1).maybeSingle();
    if (error) return UNREADABLE;
    if (!data || data.id === old.id) return null;
    const grant = await readCurrentGrant(db, data.id, callerId);
    return !("error" in grant) ? data.id : grant.error === "unavailable" ? UNREADABLE : null;
  } catch {
    return UNREADABLE;
  }
}

const UNREADABLE = Symbol("could not read whether a newer share exists");
