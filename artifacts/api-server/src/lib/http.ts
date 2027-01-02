import crypto from "node:crypto";
import type { Request, Response } from "express";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { getServiceClient, isServiceClientReady, _setTestServiceClient } from "./supabase"; import { errorText } from "./logger.js"; import { REVOKED_DEVICE_MESSAGE, endRevokedSession, isRevokedDeviceSession } from "./deviceSessionGate.js";
export { _setTestServiceClient } from "./supabase"; import { optionalUserFromToken, sendTokenRefusal, resolveGateAccountRestriction, verifiedBearerUser, restrictionRefusal, withRefusalReason, sendSignInUnchecked, signInDeadline, refusedToSave } from "./accountStateGate.js"; import { isSensitiveRoute } from "./sensitiveRoutes.js"; export { AccountStatusUnavailableError, AccountRestrictedError, optionalUserFromToken, requireUserFromToken, enforceAccountState, resolveAccountRestriction, getGatedUser, rethrowAccountGateRefusal, isAccountGateRefusal } from "./accountStateGate.js"; import { bindIdempotencyKey, type IdempotencyBinding } from "./idempotencyKey"; // one line: census docs cite this file by line (PAY-046, 09 §7, rides on it too)

/**
 * Constant-time comparison for shared secrets (internal API keys, webhook
 * secrets). A plain `===` leaks how many leading characters match through
 * response timing. Hashing both sides first means timingSafeEqual always
 * compares equal-length buffers, so length differences leak nothing either.
 * Returns false (never throws) when either side is not a string.
 */
export function safeSecretEquals(provided: unknown, expected: unknown): boolean {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const a = crypto.createHash("sha256").update(provided).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

// ---------------------------------------------------------------------------
// Test-only client injection — lets unit tests pass a fake Supabase client
// without module-level mocking. Never set in production (env has no test vars).
// ---------------------------------------------------------------------------
let _testClient: any = null;
let _testReady: boolean | null = null;

/** Call from test helpers before each test to inject a fake client.
 *  Also overrides the service client so routes that call getServiceClient()
 *  directly (e.g. for DOB lookups) hit the same fake instead of the real DB. */
export function _setTestClient(client: any, ready: boolean): void {
  _testClient = client;
  _testReady = ready;
  _setTestServiceClient(client);
}
/** Reset after tests if needed (makeApp re-injects, so usually unnecessary). */
export function _clearTestClient(): void {
  _testClient = null;
  _testReady = null;
}

/**
 * Standard error envelope used by all routes. The `error` field is a stable
 * machine-readable code; `message` is human-facing detail.
 *
 * Codes (per product spec):
 *   unauthenticated | forbidden | not_member | invalid_payload | db_error |
 *   not_found | server_not_configured
 */
export type ApiErrorCode =
  | "server_not_configured"
  | "unauthenticated"
  | "forbidden"
  | "not_member"
  | "invalid_payload"
  | "not_found"
  | "db_error"
  | "feature_disabled"
  | "rate_limited"
  | "comments_disabled"
  | "comments_limited"
  | "sharing_disabled"
  | "blocked_user"
  | "review_not_eligible"
  | "duplicate_review"
  | "duplicate_report"
  | "appeal_already_active"
  | "invalid_state_transition"
  | "reversal_failed"
  | "collection_create_failed"
  | "collection_lookup_failed"
  | "duplicate_event"
  | "conflict"
  | "gone"
  | "e2ee_thread"
  | "no_key_package"
  | "upstream_error"
  | "degraded_unavailable" | "consent_does_not_cover_photos" | "event_under_moderation" | "choice_not_available_yet" | "review_on_booking"; // consent_…: a map photo/video refused because the recorded consent disclosure names no photos (lib/intelEvidenceCapture Gate 2b); event_under_moderation: a host write to a column a moderator's unreversed hide / remove / cancel holds (lib/eventModerationClaim.ts THE HOLD)

const STATUS: Record<ApiErrorCode, number> = {
  server_not_configured: 503,
  unauthenticated: 401,
  forbidden: 403,
  not_member: 403,
  invalid_payload: 400,
  not_found: 404,
  db_error: 500,
  feature_disabled: 404,
  rate_limited: 429,
  comments_disabled: 403,
  comments_limited: 403,
  sharing_disabled: 403,
  blocked_user: 403,
  review_not_eligible: 403,
  duplicate_review: 409,
  duplicate_report: 409,
  appeal_already_active: 409,
  invalid_state_transition: 409,
  reversal_failed: 422,
  collection_create_failed: 503,
  collection_lookup_failed: 503,
  duplicate_event: 409,
  conflict: 409,
  gone: 410,
  e2ee_thread: 422,
  no_key_package: 404,
  upstream_error: 502,
  degraded_unavailable: 503, consent_does_not_cover_photos: 409, event_under_moderation: 409, choice_not_available_yet: 409, /* a setting this database has no room for yet; trying again changes nothing */ review_on_booking: 409, // a Buddy booking is reviewed on the booking (routes/reviews.ts)
};

/**
 * Codes whose response signals the client should offer a retry action rather
 * than treat the request as rejected. `degraded_unavailable` is the case a
 * permission check could not be performed (not that it was performed and
 * failed) — see TrustRestrictionService's `degradedReason`.
 */
const RETRYABLE_CODES: ReadonlySet<ApiErrorCode> = new Set<ApiErrorCode>([
  "degraded_unavailable",
  // A default-collection LOOKUP that failed is transient by definition: the row
  // may well exist and the read could not see it. Retrying is the correct
  // recovery and is safe, because the caller now refuses to create on an
  // unreadable lookup (routes/collections.ts) -- which is precisely what used
  // to turn a transient read failure into a permanent duplicate default.
  // collection_create_failed is deliberately NOT here: an insert that failed
  // for a reason other than the race is not known to be retry-safe.
  "collection_lookup_failed",
]);

/**
 * Does this code mean "retry", as opposed to "rejected"? Exported so the global
 * error handler (lib/errorEnvelope.ts) can put the same `retryable: true` on a
 * refusal that was THROWN as `sendError` puts on one that was SENT. One
 * envelope, one flag, one list of which codes carry it.
 */
export function isRetryableErrorCode(code: string): boolean {
  return RETRYABLE_CODES.has(code as ApiErrorCode);
}

/**
 * Error codes whose caller-supplied message must never reach the client.
 *
 * `db_error` is the problem case: ~750 call sites pass the raw PostgREST/
 * Postgres `error.message` straight through, which leaks table and column
 * names, constraint names, and occasionally row values to anyone who can
 * trigger a failed query. Every one of those call sites already logs the real
 * error server-side (`req.log.error({ err }, "...")`) immediately before the
 * send, so replacing the response body loses no operator-facing detail.
 *
 * Opt back in per-call with `{ exposeDetail: true }` — reserved for admin-only
 * diagnostic routes where surfacing the underlying failure is the point.
 */
const SANITIZED_CODES: ReadonlySet<ApiErrorCode> = new Set<ApiErrorCode>([
  "db_error",
]);

const GENERIC_MESSAGE: Partial<Record<ApiErrorCode, string>> = {
  db_error: "A database error occurred. Please try again.",
};

export function sendError(
  res: Response,
  code: ApiErrorCode,
  message?: string,
  opts?: {
    exposeDetail?: boolean;
    /**
     * Trips spec Appendix B reason code (domain/trips/contracts/tripReasonCodes.ts). ADDITIVE: the
     * envelope is unchanged when absent, so every existing call site emits
     * exactly what it emitted before. Set through `sendTripRefusal`, which also
     * refuses to put an internal-only reason on the wire.
     */
    reason?: string;
  },
) {
  const sanitize = SANITIZED_CODES.has(code) && !opts?.exposeDetail;
  const body = sanitize
    ? (GENERIC_MESSAGE[code] ?? code)
    : (message ?? code);
  const retryable = RETRYABLE_CODES.has(code) ? { retryable: true } : {};
  const reason = opts?.reason ? { reason: opts.reason } : {};
  res.status(STATUS[code]).json({ error: code, message: body, ...retryable, ...reason });
}

/**
 * Like requireUser but returns null (without writing a 401) when the request has no auth header, or for a
 * deleted account's token (also for a write once permanent deletion has started). A banned / suspended account is REFUSED
 * (THROWS a 403, never anonymous), an unreadable account state THROWS a 503 — requireUser's gate, per state in lib/accountStateGate.ts.
 */
export async function optionalUser(
  req: Request,
): Promise<{ client: SupabaseClient; user: User } | null> {
  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;

  const client = (_testClient ?? getServiceClient()) as SupabaseClient | null;
  if (!client) return null;
  // Token verification AND the account-state gate (lib/accountStateGate.ts).
  const user = await optionalUserFromToken(client, token, { log: (req as any).log, req });
  if (user) setLayoverAuditActor(user.id); return user ? { client: auditedLayoverClient(client), user } : null;
}

// ---------------------------------------------------------------------------
// The ban gate's input
// ---------------------------------------------------------------------------

/**
 * The three-state read of `profiles.account_status`: the status was READ, no
 * ban state is RECORDED, or the row could not be read AT ALL.
 *
 * SHAPE. This is deliberately the union PR #467 established for exactly this
 * distinction — `TrustProfileRead` / `getTrustProfileResult` in
 * `services/trust/TrustScoreService.ts`, `ok | absent | unavailable` with the
 * failure carrying its own reason. Inventing a second vocabulary for the same
 * three facts is how two call sites end up disagreeing about which is which.
 */
export type AccountStatusRead =
  | { state: "ok"; status: string }
  | { state: "absent" }
  | { state: "unavailable"; reason: string };

export async function readAccountStatus(
  client: SupabaseClient,
  userId: string,
): Promise<AccountStatusRead> {
  try {
    const result: any = await client
      .from("profiles")
      .select("account_status")
      .eq("id", userId)
      .maybeSingle();

    // supabase-js RESOLVES `{ data, error }` on a rejected PostgREST query — it
    // does not throw — so this branch is the only thing standing between a
    // failed read and a fabricated "active".
    if (!result || typeof result !== "object") {
      return { state: "unavailable", reason: "profiles read returned no result" };
    }
    if (result.error) {
      return {
        state: "unavailable",
        reason: errorText(result.error),
      };
    }
    const status = (result.data as any)?.account_status;
    // No row, or a row whose column is NULL: a SUCCESSFUL read that found no
    // ban state, which is a positive statement rather than a guess. An account
    // is banned by WRITING `account_status`, so a ban always leaves a row
    // behind and can never present as `absent`.
    if (status == null) return { state: "absent" };
    return { state: "ok", status: String(status) };
  } catch (err) {
    // Transport-level rejection only (socket, DNS). PostgREST failures arrive
    // through `error` above, which is why the pre-existing code could never
    // reach a catch written to handle them.
    return { state: "unavailable", reason: errorText(err) };
  }
}

/**
 * Resolve the authenticated user from the request, using the SERVICE-ROLE
 * client to verify the Bearer token via Supabase Auth (auth.getUser), which
 * verifies ECC P-256 tokens regardless of PostgREST's JWT support.
 *
 * Returns either { client, user } on success, or null after having already
 * written the appropriate error response. Callers should `return` on null.
 *
 * IMPORTANT: the token's user is the ONLY source of identity. Never trust any
 * user_id / author_id supplied in the request body.
 */
export async function requireUser(
  req: Request,
  res: Response, asked: "cached" | "current" = "cached",
): Promise<{ client: SupabaseClient; user: User } | null> {
  const freshness = asked === "current" || isSensitiveRoute(req) ? "current" : "cached"; const ready = _testReady !== null ? _testReady : isServiceClientReady; // D32-1: a sensitive route never uses the remembered sign-in
  if (!ready) {
    sendError(res, "server_not_configured", "SUPABASE_SERVICE_ROLE_KEY is missing");
    return null;
  }

  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith("Bearer ")) {
    sendError(res, "unauthenticated", "Missing or malformed Authorization header");
    return null;
  }
  const token = authHeader.slice(7).trim();
  if (!token) {
    sendError(res, "unauthenticated", "Empty bearer token");
    return null;
  }

  const client = (_testClient ?? getServiceClient()!) as SupabaseClient;
  const deadline = signInDeadline(); const { data, error, remembered } = await verifiedBearerUser(client, token, freshness, true, deadline); // client.auth.getUser(token), remembered per lib/hotPathCache.ts (lib/accountStateGate.ts)
  if (error || !data?.user) {
    if (!sendSignInUnchecked(res, error)) sendTokenRefusal(res, error); // 503 when sign-in could not be checked; else 401 — or 403 `account_restricted` when the auth service refuses the token as banned
    return null;
  } if (isRevokedDeviceSession(data.user, token)) { await endRevokedSession(client, token, deadline); sendError(res, "unauthenticated", REVOKED_DEVICE_MESSAGE); return null; } // §30A.7 T401: a revoked device's session (lib/deviceSessionGate.ts)

  // ── THE BAN GATE ─────────────────────────────────────────────────────────
  // A ban or suspension is a row in `user_account_states` (the one
  // authoritative moderation state, owner decision 2026-10-03). Admin moderation
  // also locks the auth session (GoTrue `banned_until`, lib/accountModeration.ts)
  // so refresh stops working — but THIS read is what refuses an access token
  // still in hand, on every authenticated request, for as long as the
  // restriction is in force.
  // WHAT THIS USED TO DO. The read discarded `error` and defaulted to "active",
  // under the comment "Fail-open: if the profile query errors we still allow
  // the request through so a DB outage doesn't lock out all users". supabase-js
  // resolves rather than throws, so `{ data: null, error }` became "active" in
  // silence. That is not graceful degradation. It is an unannounced, unlogged,
  // open-ended revocation of every ban in the system — and the failure shapes
  // most likely to be SUSTAINED rather than transient (a dropped or renamed
  // `account_status` column, an RLS or grant change, a role misconfiguration)
  // are precisely the ones that would have failed open indefinitely while
  // reporting nothing at all.
  //
  // WHY THIS POSTURE, AND NOT SIMPLY "FAIL CLOSED". A hard refusal on every
  // unreadable read is itself a serious failure mode, so the direction was
  // chosen against the alternatives rather than by reflex:
  //
  //  1. IT REFUSES TO MAKE A CLAIM IT CANNOT SUPPORT, IN EITHER DIRECTION. A
  //     403 would assert this user is banned; a 200 would assert they are not.
  //     Neither fact is in evidence. `degraded_unavailable` is this codebase's
  //     own code for "the permission check was NOT PERFORMED" (see
  //     RETRYABLE_CODES above), and it is the only code marked retryable.
  //  2. IT DOES NOT MANUFACTURE THE OUTAGE IT IS ACCUSED OF. `profiles` is this
  //     API's core table: `requireAdmin` already fails CLOSED on this exact
  //     read (lib/requireAdmin.ts), and `lib/privacyFilter.ts` and
  //     `lib/profileVisibility.ts` both gate on it. A database in which
  //     `profiles` cannot be read is ALREADY an outage for authenticated
  //     traffic; what changes here is that the outage becomes loud, retryable
  //     and correctly coded instead of silently serving unchecked requests.
  //  3. IT IS DELIBERATELY NOT A 401. A 401 would make mobile clients discard
  //     the session and log the entire population out — a transient blip turned
  //     into a mass re-authentication event, which is the genuinely
  //     unrecoverable version of this failure. A 503 keeps the session intact
  //     and asks the client to try again.
  //
  // The blast radius is bounded to requests that ALREADY carry a valid bearer
  // token. A request with NO token never reaches this read, so anonymous
  // traffic keeps serving throughout (optionalUser reads only for a token).
  //
  // NO EXCEPTION IS CARVED OUT FOR A MISSING TABLE OR COLUMN, unlike
  // `profileVisibility.ts`, which skips a genuinely absent
  // `user_account_states`. There, absence is a legitimate deploy state. Here it
  // is not: a `profiles` or `account_status` that PostgREST cannot see means
  // ban enforcement has been switched off system-wide, and `10` B-4 records
  // that this schema drifts in BOTH directions. Waiving the one error that
  // signals it is how it would go unnoticed.
  const statusRead = await resolveGateAccountRestriction(client, data.user.id, new Date(), freshness, deadline); // the ONE read path: profiles + user_account_states (only an unrestricted, active answer is remembered, <=30s: lib/hotPathCache.ts)
  if (statusRead.state === "unavailable") {
    (req as any).log?.error?.(
      { userId: data.user.id, reason: statusRead.reason },
      "account state unreadable — refusing to serve an unchecked request",
    );
    sendError(
      res,
      "degraded_unavailable",
      "Could not verify account status. Please try again.",
    );
    return null;
  }

  // An IN-FORCE user_account_states row (expires_at NULL or future; an unban
  // revokes by setting it to now) refuses with 403, read per request (a ban written on ANOTHER instance: within 30s, lib/hotPathCache.ts) — so a token
  // issued before the ban is refused too. deleted / deactivated / pending_deletion / no profile row are served, except a write once permanent deletion has started.
  const accountStatus = statusRead.restriction.kind; // the MODERATION restriction ("none" | "banned" | "suspended"), not profiles.account_status
  if ((accountStatus === "none" || restrictedAccountMayUse(req)) && await refusedToSave(req, res, client, data.user.id, statusRead, remembered && token, deadline)) return null; /* a write once permanent deletion has started (lib/accountErasureGate.ts); an active account is asked nothing */ if (accountStatus !== "none" && restrictedAccountMayUse(req)) { (req as any).accountRestriction = statusRead.restriction; setLayoverAuditActor(data.user.id); return { client: auditedLayoverClient(client), user: data.user as User }; } if (accountStatus !== "none") res = withRefusalReason(res, statusRead.restriction); // TV-4b allow-list first (lib/restrictedAccountAccess.ts); the 403 below also carries `reason` (lib/accountStateGate.ts)
  if (accountStatus === "banned") {
    sendError(res, "forbidden", "Your account has been banned");
    return null;
  }
  if (accountStatus === "suspended") {
    sendError(res, "forbidden", restrictionRefusal(statusRead.restriction)!.message); // names the suspension's end when it has one
    return null;
  }

  setLayoverAuditActor(data.user.id); return { client: auditedLayoverClient(client), user: data.user as User };
}

// ---------------------------------------------------------------------------
// Trip authorization inputs
// ---------------------------------------------------------------------------

/** Which trip authorization read failed. */
export type TripAccessInput = "trip_members" | "trips" | "plan_editors" | "trip_plan_items";

/**
 * A trip AUTHORIZATION INPUT could not be read. Deliberately distinct from "the
 * input is empty", because those two used to be the same observation and the
 * difference decides whether an access answer may be given at all.
 *
 * ── WHY AN EXCEPTION AND NOT A WIDER RETURN TYPE ────────────────────────────
 * This is the mechanism PR #458 established with `TrustInputUnavailableError`:
 * when an input cannot be read, refuse instead of answering. It has to be an
 * exception here for the same structural reason it had to be there — there is
 * nowhere else to put the third state. `requireTripMember` returns
 * `{ role } | null`, `isAcceptedTripMember` returns a bare `boolean`, and
 * `tripExists` returns a bare `boolean`; none of them has room for "unknown",
 * and widening their signatures would rewrite ~174 call sites spread across the
 * very route files the eleven open PRs of `11` §"The in-flight campaign" are
 * landing into. An exception changes these helpers and nothing else.
 *
 * `status` and `code` are read by the global error handler
 * (`lib/errorEnvelope.ts`), so an uncaught one becomes exactly the response a
 * route would have sent by hand: 503 `degraded_unavailable`, retryable. Express
 * 5 forwards a rejected async handler to that handler automatically, so no
 * route needs a `try`/`catch` for this to arrive correctly.
 *
 * The rule it enforces, from `11`: A FAILED READ MUST NEVER BE REPORTED AS
 * EMPTY, CLEAN, OR DONE. "You are not a member of this trip" and "this trip
 * does not exist" are confident claims about a person's access; neither may be
 * assembled out of a query that did not answer.
 */
export class TripAccessUnavailableError extends Error {
  /** Which input failed — 'trip_members' | 'trips' | 'plan_editors'. */
  readonly input: TripAccessInput;
  /** Read by the global error handler. */
  readonly status: number = 503;
  /** Read by the global error handler. */
  readonly code: ApiErrorCode = "degraded_unavailable";
  constructor(input: TripAccessInput, detail: string) {
    super(`trip access input ${input} unavailable — refusing to answer: ${detail}`);
    this.name = "TripAccessUnavailableError";
    this.input = input;
  }
}

/** Message text out of a PostgREST error object, for the exception detail. */
function describeReadError(error: any): string {
  return String(error?.message ?? error?.code ?? "db_error");
}

/**
 * Unified membership lookup for trip routes.
 *
 * Returns the membership row `{ role }` when the user is a trip member, or
 * `null` when they are NOT a member. A DB error is neither: it THROWS
 * `TripAccessUnavailableError`, because `null` used to mean both and every
 * caller reads `null` as a confident "not a member" and answers 403.
 *
 * Options:
 *   status: "accepted" (default) — only owner/member rows qualify.
 *   status: "any"                — any role including "invited" qualifies; a place that ended (left, declined, removed, or only the record while the trip goes on) does not.
 *
 * Callers that only need a boolean can call `isAcceptedTripMember`, which
 * delegates here and is kept for back-compat.
 */
export async function requireTripMember(
  client: SupabaseClient,
  tripId: string,
  userId: string,
  options: { status?: "accepted" | "any"; liveAudience?: boolean } = {},
): Promise<{ role: string } | null> {
  const { status = "accepted" } = options;

  // `permissions` says whether the place is a full one or only the record of an
  // ended trip; both kinds of caller need to know (recordStands, end of file).
  const { data, error } = await client
    .from("trip_members").select("role, status, permissions")
    .eq("trip_id", tripId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw new TripAccessUnavailableError("trip_members", describeReadError(error));

  if (!data) {
    // The trip owner is never given an explicit trip_members row on trip
    // creation (see POST /trips), so a missing row does NOT mean "not a
    // member" when the caller is the trip's owner_id — check that before
    // concluding no membership exists. Without this, every gate built on
    // requireTripMember (plan add/edit/reorder, etc.) incorrectly blocks
    // the trip owner.
    const { data: trip, error: tripErr } = await client
      .from("trips")
      .select("owner_id")
      .eq("id", tripId)
      .maybeSingle();
    // Unbound before: an unreadable `trips` row denied the trip's own OWNER
    // every plan gate built on this helper, and said "not a member" to do it.
    if (tripErr) throw new TripAccessUnavailableError("trips", describeReadError(tripErr));
    if (trip && (trip as any).owner_id === userId) return { role: "owner" };
    return null;
  }

  const row = data as { role: string; status?: string | null; permissions?: {access?:string} | null };
  if (row.permissions?.access === "retained_record_only" && (options.liveAudience || ((status === "accepted" || isAcceptedMembership(row)) && !(await recordStands(client, tripId))))) return null;

  if (status === "accepted" && !isAcceptedMembership(row)) return null; if (["left", "declined", "removed"].includes(row.status ?? "")) return null;

  return { role: row.role };
}

export function isAcceptedMembership(row: { role: string; status?: string | null }): boolean {
  return ["owner", "co_host", "member", "viewer"].includes(row.role)
    && (row.status == null || row.status === "accepted");
}

/** The list equivalent of requireTripMember. Only a confirmed absent membership
 * may fall back to the trip owner. A truncated page cannot establish absence. */
export async function readAcceptedTripIds(client: SupabaseClient, tripIds: readonly string[], userId: string, options: { liveAudience?: boolean } = {}) {
  const accepted = new Set<string>();
  const unread = new Set<"trip_members" | "trips">();
  const ids = [...new Set(tripIds)];
  for (let offset = 0; offset < ids.length; offset += 64) {
    const batch = ids.slice(offset, offset + 64);
    try {
      const query = options.liveAudience
        ? client.from("trip_members").select("trip_id, role, status, permissions", { count: "exact" })
        : client.from("trip_members").select("trip_id, role, status", { count: "exact" });
      const members = await query.eq("user_id", userId).in("trip_id", batch).limit(batch.length);
      if (members.error || !members.data || members.count !== members.data.length) {
        unread.add("trip_members");
        continue;
      }
      const present = new Set<string>();
      for (const row of members.data) {
        present.add(row.trip_id);
        if (options.liveAudience && "permissions" in row && row.permissions?.access === "retained_record_only") continue;
        if (isAcceptedMembership(row)) accepted.add(row.trip_id);
      }
      const missing = batch.filter(id => !present.has(id));
      if (!missing.length) continue;
      try {
        const owned = await client.from("trips").select("id", { count: "exact" })
          .eq("owner_id", userId).in("id", missing).limit(missing.length);
        if (owned.error || !owned.data || owned.count !== owned.data.length) unread.add("trips");
        else for (const row of owned.data) accepted.add(row.id);
      } catch {
        unread.add("trips");
      }
    } catch {
      unread.add("trip_members");
    }
  }
  return { accepted, unread };
}

/**
 * Is `userId` an ACCEPTED participant (owner or member, NOT 'invited') of the
 * trip? Delegates to requireTripMember. Kept for back-compat.
 */
export async function isAcceptedTripMember(
  client: SupabaseClient,
  tripId: string,
  userId: string,
): Promise<boolean> {
  return (await requireTripMember(client, tripId, userId)) !== null;
}

/** A restored historical record grants no current crew audience. Other Trips
 * callers keep access to the retained record through requireTripMember. */
export async function isLiveTripMember(client: SupabaseClient, tripId: string, userId: string): Promise<boolean> {
  return (await requireTripMember(client, tripId, userId, {liveAudience:true})) !== null;
}

/**
 * Does the trip exist? (service-role read)
 *
 * `false` means the row is genuinely absent. An unreadable `trips` THROWS
 * rather than returning `false`, because every caller turns `false` into a 404
 * — so a failed read used to tell a user their trip did not exist.
 */
export async function tripExists(client: SupabaseClient, tripId: string): Promise<boolean> {
  const { data, error } = await client
    .from("trips")
    .select("id")
    .eq("id", tripId)
    .maybeSingle();
  if (error) throw new TripAccessUnavailableError("trips", describeReadError(error));
  return Boolean(data);
}

// ---------------------------------------------------------------------------
// Plan editing permission
// ---------------------------------------------------------------------------

export type PlanEditPermission = "owner_only" | "all_members" | "specific_members";

/**
 * Checks whether `userId` has trip-level permission to add or edit plan items.
 *
 * Rules:
 *   - Trip owner is always permitted.
 *   - 'all_members': any accepted member is permitted.
 *   - 'owner_only': only the owner is permitted.
 *   - 'specific_members': owner + users listed in plan_editors are permitted.
 *
 * Returns true/false. Does NOT write any HTTP response.
 * Returns null when the trip is genuinely NOT FOUND (caller treats as 403/404).
 *
 * Neither read bound `error` before, so an unreadable `trips` row produced
 * `null` — reported to the user as "trip not found" — and an unreadable
 * `plan_editors` produced `false`, reported as "you may not edit this". Both
 * now throw `TripAccessUnavailableError`; absent and unreadable are different
 * facts and only one of them is an answer.
 */
export async function canEditPlan(
  client: SupabaseClient,
  tripId: string,
  userId: string,
): Promise<boolean | null> {
  const { data: trip, error: tripErr } = await client
    .from("trips")
    .select("owner_id, plan_edit_permission")
    .eq("id", tripId)
    .maybeSingle();

  if (tripErr) throw new TripAccessUnavailableError("trips", describeReadError(tripErr));
  if (!trip) return null;

  const ownerId  = (trip as any).owner_id as string;
  const perm     = ((trip as any).plan_edit_permission as PlanEditPermission | null) ?? "all_members";

  if (userId === ownerId) return true;

  const membership = await requireTripMember(client, tripId, userId);
  if (!membership) return false;

  if (perm === "all_members") return true;
  if (perm === "owner_only")  return false;

  // specific_members: check plan_editors table
  const { data: editorRow, error: editorErr } = await client
    .from("plan_editors")
    .select("user_id")
    .eq("trip_id", tripId)
    .eq("user_id", userId)
    .maybeSingle();

  if (editorErr) throw new TripAccessUnavailableError("plan_editors", describeReadError(editorErr));
  return Boolean(editorRow);
}

/** Discriminated union returned by canEditPlanItem. */
export type CanEditPlanItemResult =
  | { permitted: true;  role: "owner" | "member"; creatorId: string; /** The item's current status, so a flag-off write can hold §3.3's arrows (TR48). */ status: string | null }
  | { permitted: false; code: ApiErrorCode; message: string };

/**
 * Single authoritative check for edit / remove / reorder operations on a
 * trip plan item.  Consolidates item-fetch + membership-check + ownership
 * rule so every mutating route applies the same logic from one place.
 *
 * Rules (default, ownerOnly = false):
 *   - Item must exist and not be soft-deleted  → not_found
 *   - Caller must be an accepted member         → not_member
 *   - Trip owner may edit any item              → permitted
 *   - Member may only edit their own item       → forbidden if creator_id ≠ userId
 *
 * When ownerOnly = true (reorder):
 *   - Item must exist and not be soft-deleted   → not_found
 *   - Caller must be accepted member            → not_member
 *   - Caller must be trip owner                 → forbidden otherwise
 *
 * No HTTP response is written; callers inspect the result and decide.
 */
export async function canEditPlanItem(
  client: SupabaseClient,
  tripId: string,
  itemId: string,
  userId: string,
  ownerOnly = false,
): Promise<CanEditPlanItemResult> {
  // `error` bound for the reason this whole file records: this read decides
  // BOTH whether the item exists AND, through creator_id, whether the caller
  // may edit it. Unbound, a failed read answered "Plan item not found" — the
  // 404 an author would see for someone else's item, said about their own.
  // Refuse instead, the same way requireTripMember does: 503, retryable.
  const { data: item, error: itemErr } = await client
    .from("trip_plan_items")
    .select("creator_id, status")
    .eq("id", itemId)
    .eq("trip_id", tripId)
    .is("removed_at", null)
    .maybeSingle();
  if (itemErr) throw new TripAccessUnavailableError("trip_plan_items", describeReadError(itemErr));
  if (!item) {
    return { permitted: false, code: "not_found", message: "Plan item not found" };
  }

  const membership = await requireTripMember(client, tripId, userId);
  if (!membership) {
    return { permitted: false, code: "not_member", message: "Not a trip member" };
  }

  const role = membership.role as "owner" | "member";
  const creatorId = (item as { creator_id: string }).creator_id;
  const status = (item as { status?: string | null }).status ?? null;

  if (ownerOnly) {
    if (role !== "owner") {
      return { permitted: false, code: "forbidden", message: "Only the trip owner can reorder plan items" };
    }
    return { permitted: true, role, creatorId, status };
  }

  if (role !== "owner" && creatorId !== userId) {
    return { permitted: false, code: "forbidden", message: "You can only edit your own plan items" };
  }

  return { permitted: true, role, creatorId, status };
}

// ---------------------------------------------------------------------------
// Idempotency-Key — `09` §7 part 1, PAY-046
// ---------------------------------------------------------------------------

/**
 * Require the `Idempotency-Key` header on a request that moves money, and
 * NAMESPACE it by who is asking.
 *
 * Returns `{ scope, idempotencyKey }`, or null after having already written the
 * response. Callers `return` on null, exactly as with `requireUser`, and call
 * this BEFORE any write or provider call: a money request that reaches a write
 * without a key cannot be made safe afterwards.
 *
 * The pair is handed, unchanged, to `postPaymentTransaction`
 * (`services/payments/PaymentLedger.ts`); the database's UNIQUE (scope,
 * idempotency_key) index then decides whether the request is new, a replay, or
 * the same key over different money. The header is the CLIENT's choice, so the
 * key alone is never returned: `scope` is `http:<operation>:<actorPartyId>`,
 * built here from the REQUIRED `binding`, so no producer can forget to say
 * whose key it is. Two users who send the same key do not collide; one user
 * retrying replays. `actorPartyId` is the authorised caller's payment party id
 * (`ensurePaymentAccount(...).partyId`), not their profile id — the ledger
 * refuses a profile id in a scope.
 *
 * A missing or malformed header is a 400 `invalid_payload` whose `reason` is
 * `idempotency_key_required` or `idempotency_key_malformed`. A binding that is
 * not an operation slug plus a party id is the route's bug: 500 `db_error`
 * (generic message), never a key without its namespace. The shape rules, and
 * what a present header does NOT prove, are in `lib/idempotencyKey.ts`.
 *
 * Not attached to any route here. The money routes that must call it belong to
 * the workstreams that own them (tips, capture, refunds, payouts).
 */
export function requireIdempotencyKey(
  req: Request,
  res: Response,
  binding: IdempotencyBinding,
): { scope: string; idempotencyKey: string } | null {
  const bound = bindIdempotencyKey(req.headers["idempotency-key"], binding);
  if (bound.ok) return { scope: bound.scope, idempotencyKey: bound.idempotencyKey };
  if (bound.reason === "idempotency_binding_invalid") {
    sendError(res, "db_error", bound.message);
    return null;
  }
  sendError(res, "invalid_payload", bound.message, { reason: bound.reason });
  return null;
}

// TV-4b (lane B, 2026-10-06): the routes a banned or suspended account may still use. Imported at the foot so every cited line keeps its number.
import { restrictedAccountMayUse } from "./restrictedAccountAccess.js";

import { auditedLayoverClient, setLayoverAuditActor } from './layoverServiceAudit.js';

// ── What a place on a trip is worth now ──────────────────────────────────────
// Appended at the foot so every cited line keeps its number.
import { tripHasEnded } from "../domain/trips/invariants/tripStatus.js";

type TripEnd = Parameters<typeof tripHasEnded>[0];

/**
 * A place that is only the record of an ended trip (owner's ruling of
 * 2026-10-04) stands while that trip is over. A trip that got new dates is not
 * the one the record is about: until it ends, its holder has no place on it.
 * With `status: "any"` it is the same: such a place is one that ended. The
 * holder comes back when they accept a new invitation, not by asking or a link.
 */
async function recordStands(client: SupabaseClient, tripId: string): Promise<boolean> {
  const { data, error } = await client.from("trips").select("status, end_date, timezone").eq("id", tripId).maybeSingle();
  if (error) throw new TripAccessUnavailableError("trips", describeReadError(error));
  return data !== null && tripHasEnded(data as TripEnd);
}

/**
 * requireTripMember for a list of trips that somebody has already read: the
 * accepted role of `userId` on each. A trip that is not in the answer has no row
 * for them; that they organize it is for the caller to see in `owner_id`.
 * `live` is false for the record of an ended trip. Null: it could not be read.
 */
export async function readPlacesOnTrips(
  client: SupabaseClient, userId: string, trips: ReadonlyArray<TripEnd & { id: string }>, now = new Date(),
): Promise<ReadonlyMap<string, { role: string; live: boolean }> | null> {
  const byId = new Map(trips.map((t) => [t.id, t]));
  const ids = [...byId.keys()];
  const places = new Map<string, { role: string; live: boolean }>();
  try {
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await client.from("trip_members").select("trip_id, role, status, permissions").eq("user_id", userId).in("trip_id", ids.slice(i, i + 100));
      if (error || !Array.isArray(data)) return null;
      for (const row of data as unknown as Array<{ trip_id: string; role: string; status?: string | null; permissions?: { access?: string } | null }>) {
        const trip = byId.get(row.trip_id);
        if (!trip || !isAcceptedMembership(row)) continue;
        const live = row.permissions?.access !== "retained_record_only";
        if (live || tripHasEnded(trip, now)) places.set(row.trip_id, { role: row.role, live });
      }
    }
  } catch { return null; }
  return places;
}

/**
 * The trips of somebody's own list, from their accepted rows (`trip_id` and
 * `permissions`): without a trip they only hold the record of and that has got
 * new dates. The trips are read only when there is a record among the rows.
 */
export async function tripIdsThatStand(
  client: SupabaseClient, rows: ReadonlyArray<{ trip_id: string; permissions?: unknown }>, now = new Date(),
): Promise<string[]> {
  const isRecord = (row: { permissions?: unknown }) => (row.permissions as { access?: string } | null | undefined)?.access === "retained_record_only";
  const records = [...new Set(rows.filter(isRecord).map((row) => row.trip_id))];
  const over = new Set<string>();
  for (let i = 0; i < records.length; i += 100) {
    const { data, error } = await client.from("trips").select("id, status, end_date, timezone").in("id", records.slice(i, i + 100));
    if (error) throw new TripAccessUnavailableError("trips", describeReadError(error));
    for (const trip of data ?? []) if (tripHasEnded(trip as TripEnd, now)) over.add(trip.id);
  }
  return rows.filter((row) => !isRecord(row) || over.has(row.trip_id)).map((row) => row.trip_id);
}
