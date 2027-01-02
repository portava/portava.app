/**
 * Trip Crew Location routes
 *
 * Most endpoints require the caller to be an ACCEPTED trip member (owner or
 * accepted member). Pending invites and removed members receive 403 for
 * mutation endpoints (ghost-mode, live-share start, preferences). Stopping one's OWN live share is open to everybody.
 *
 * Exception — GET /trips/:tripId/crew/map:
 *   Invited (pending) members are also permitted so they can see who else is
 *   on the trip before deciding to accept the invitation. They get names only: no area, no arrival, no share.
 *
 * Exact coordinates are never returned — all responses use blurred area labels.
 *
 * GET  /api/trips/:tripId/crew/map
 * GET  /api/trips/:tripId/crew/location-preferences
 * PUT  /api/trips/:tripId/crew/location-preferences
 * POST /api/trips/:tripId/crew/ghost-mode/enable
 * POST /api/trips/:tripId/crew/ghost-mode/disable
 * POST /api/trips/:tripId/crew/live-share/start
 * POST /api/trips/:tripId/crew/live-share/stop
 * GET  /api/trips/:tripId/crew/live-shares
 */
import { Router, type Response } from "express"; import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireUser, sendError } from "../lib/http.js"; import { isOnlyTheRecord } from "../domain/trips/services/TripCrewSharingStanding.js"; import { startTime } from "pino-http"; import { isHiddenInSettings } from "../services/location/locationSharingAllowed.js";
import { getServiceClient } from "../lib/supabase.js";
import { isFlagEnabled } from "../lib/featureFlags.js";
import { getRestrictionState } from "../services/trust/TrustRestrictionService.js";
import {
  getCrewMap,
  getCrewPreferences,
  upsertCrewPreferences,
  setGhostMode,
  CrewMapUnavailableError,
} from "../domain/trips/services/TripCrewLocationService.js";
import {
  startLiveShare,
  stopLiveShare,
  getActiveLiveShares, readOwnShare,
} from "../domain/trips/services/TripCrewLiveShareService.js";

const router = Router(); router.use("/trips/:tripId/crew", (_req, res, next) => { res[startTime] ??= Date.now(); next(); }); // see inTime

// ── requireTripMember middleware ──────────────────────────────────────────────

/**
 * Returns 'owner' | 'member' | null.
 * Only 'owner' and 'member' (accepted) are granted access.
 * Pending invites, removed members, and non-members get null → 403.
 *
 * "PENDING" IS ENCODED TWICE, AND THIS USED TO CHECK ONLY ONE OF THEM.
 * trip_members carries pending state in BOTH columns:
 *   role   — the legacy encoding; role='invited' is a pending invite, which
 *            routes/invites flips to 'member' on accept. The role filter below
 *            already excluded it.
 *   status — text NOT NULL DEFAULT 'accepted'; status='invited' is a pending
 *            invite under the newer encoding. This function never read it, so
 *            a row of {role:'member', status:'invited'} passed every check and
 *            the doc comment above was false. Production holds exactly one such
 *            row, and this function gates seven crew-location endpoints.
 *
 * The rule now matches requireTripMember (lib/http.ts:430-478), which is the
 * definition of record: coalesce(status,'accepted') = 'accepted'. Status is
 * selected and compared in JS rather than filtered in PostgREST because
 * coalesce-on-a-nullable-column is awkward to express as a filter and easy to
 * get subtly wrong; the row count here is at most one.
 *
 * DELIBERATELY NOT WIDENED: requireTripMember also accepts 'viewer', and
 * migration 2337 widened the RLS policies to match it. This function keeps its
 * narrower owner/co_host/member set, because widening it would GRANT crew
 * location access to a role that does not have it today. Route stricter than
 * RLS is the safe direction; the reverse is not.
 */
/**
 * A membership answer that keeps DENY and UNKNOWN apart.
 *
 * `{ readable: true, role: null }` — the roster was read and this person is not
 * on it. 403 is the honest answer.
 * `{ readable: false, role: null }` — the roster could not be read. The gate
 * still grants nothing, but the request is RETRYABLE and the member is not
 * told they have been taken off their own trip. 503 degraded_unavailable is
 * the vocabulary this codebase already carries for exactly that (lib/http.ts).
 */
type RoleRead<T extends string> =
  | { readable: true; role: T | null; onlyTheRecord?: true }
  | { readable: false; role: null };

const UNREADABLE = { readable: false, role: null } as const;

/**
 * The one place the two answers turn into two status codes. Returns true when
 * the caller must stop — having already sent the refusal.
 */
function refuseUnlessMember(
  res: Parameters<typeof sendError>[0],
  read: { readable: boolean; role: string | null; onlyTheRecord?: true },
  notMemberMessage?: string, unread?: { reason: string },
): boolean {
  if (!read.readable) {
    sendError(
      res,
      "degraded_unavailable",
      "This trip's membership could not be read, so access could not be decided. Please try again.", unread,
    );
    return true;
  }
  if (!read.role) {
    sendError(res, "not_member", read.onlyTheRecord ? "You have the record of this trip. Where the crew is, is only for people who are on the trip now." : notMemberMessage); // the app shows this sentence
    return true;
  }
  return false;
}

async function getMemberRole(
  db: ReturnType<typeof getServiceClient>,
  tripId: string,
  userId: string, /** "crew": on the trip now, so not with only the record of an ended trip. "own": for what is theirs alone (seeing their choices, hiding), where that record is enough. */ what: "crew" | "own" = "crew",
): Promise<RoleRead<"owner" | "member">> {
  if (!db) return UNREADABLE;
  try {
    const { data: trip, error: tripErr } = await db
      .from("trips")
      .select("owner_id")
      .eq("id", tripId)
      .maybeSingle();
    if (tripErr) return UNREADABLE;
    const owns = (trip as any)?.owner_id === userId; if (owns && what === "own") return { readable: true, role: "owner" };

    // Otherwise the organizer's own row is read first, whatever its role: a row that is only the record of the trip decides against them.
    const { data: member, error: memberErr } = await db
      .from("trip_members")
      .select("role, status, permissions")
      .eq("trip_id", tripId)
      .eq("user_id", userId)
      .maybeSingle();
    // DENY IS NOT UNKNOWN. supabase-js RESOLVES on a database error, so `member`
    // was null both for "there is no such row" and for "the roster could not be
    // read", and this function answered the same `null` to both — which seven
    // endpoints turned into 403 "you are not a member". Fail-closed is right
    // about authorization and stays: an unreadable roster still grants nothing.
    // What it may not do is TELL THE MEMBER THEY ARE NOT ONE, and 403 is not
    // retryable. The error is now carried out so the route can answer 503.
    if (memberErr) return UNREADABLE;
    if (what === "crew" && isOnlyTheRecord(member)) return { readable: true, role: null, onlyTheRecord: true }; if (owns) return { readable: true, role: "owner" };
    const status = (member as any)?.status ?? "accepted";
    if (!["owner", "co_host", "member"].includes((member as any)?.role) || status !== "accepted") return { readable: true, role: null };
    return { readable: true, role: "member" };
  } catch {
    return UNREADABLE;
  }
}

/**
 * The statuses a trip_members row may carry, from migration 0078:
 *   status TEXT NOT NULL DEFAULT 'accepted'
 *          CHECK (status IN ('invited','accepted','declined','removed','left'))
 * A row that is not one of the two "still on the trip" states below describes a
 * person who is GONE — they declined, they were removed, or they left — and the
 * role column does not change when that happens (REMOVE_PARTICIPANT records the
 * role at removal; see migration 2450). So a rule that reads role and not status
 * cannot tell a member from an ex-member. `null`/absent is treated as 'accepted'
 * for pre-0078 rows, exactly as requireTripMember (lib/http.ts) does.
 */
const STILL_ON_TRIP_STATUSES = ["accepted", "invited"];

/** True when a trip_members row's status means the person is still on the trip. */
function statusStillOnTrip(row: any): boolean {
  const status = (row as any)?.status;
  return status == null || STILL_ON_TRIP_STATUSES.includes(String(status));
}

/**
 * Like getMemberRole but also accepts 'invited' role.
 * Used for read-only crew visibility endpoints where pending invitees should be
 * able to see who else is on their trip before deciding to accept.
 *
 * THE STATUS GATE, AND WHY IT IS WIDER HERE THAN IN getMemberRole.
 * This function read ROLE ONLY, so {role:'member', status:'removed'} — the
 * shape a removed member's row keeps — passed it, and the crew map served the
 * trip's roster and area labels to someone taken off the trip. That contradicts
 * this file's own header ("Pending invites and removed members receive 403").
 * getMemberRole demands status === 'accepted'; this one also admits 'invited',
 * because admitting PENDING invitees is this endpoint's documented purpose. The
 * three statuses it now rejects — declined, removed, left — are the ones that
 * mean the person is off the trip, and none of them was ever meant in.
 */
async function getMemberRoleAny(
  db: ReturnType<typeof getServiceClient>,
  tripId: string,
  userId: string,
): Promise<RoleRead<string>> {
  if (!db) return UNREADABLE;
  try {
    const { data: trip, error: tripErr } = await db
      .from("trips")
      .select("owner_id")
      .eq("id", tripId)
      .maybeSingle();
    if (tripErr) return UNREADABLE;
    const owns = (trip as any)?.owner_id === userId;

    // As in getMemberRole: the organizer's own row first, whatever its role.
    const { data: member, error: memberErr } = await db
      .from("trip_members")
      .select("role, status, permissions")
      .eq("trip_id", tripId)
      .eq("user_id", userId)
      .maybeSingle();
    // Same ruling as getMemberRole: still fail-closed, no longer mute.
    if (memberErr) return UNREADABLE;
    if (isOnlyTheRecord(member)) return { readable: true, role: null, onlyTheRecord: true }; if (owns) return { readable: true, role: "owner" };
    if (!["owner", "co_host", "member", "invited"].includes((member as any)?.role) || !statusStillOnTrip(member)) return { readable: true, role: null };
    return { readable: true, role: (member as any).role as string };
  } catch {
    return UNREADABLE;
  }
}

/**
 * Returns all accepted member IDs for a trip (owner + accepted member rows).
 * Used to validate allowedMemberIds in live-share start.
 *
 * THIS IS AN ALLOW-LIST FOR EXACT COORDINATES, and it filtered by role alone.
 * A live-share recipient is precisely who getCrewMap will hand exact lat/lng to
 * (TripCrewLocationService step 7 → buildCrewCard), so a removed member named
 * here kept receiving the sharer's position for the life of the share — while
 * the route rejected everyone ELSE with the words "not accepted trip members".
 * `status` is compared in JS rather than filtered in PostgREST for the same
 * reason getMemberRole does it: coalesce-on-a-nullable-column is awkward to
 * express as a filter and easy to get subtly wrong.
 *
 * Note this set is deliberately NARROWER than getMemberRoleAny's: a pending
 * invitee may LOOK at the crew map, but may not be given a live-share grant.
 */
async function getAcceptedMemberIds(
  db: ReturnType<typeof getServiceClient>,
  tripId: string,
): Promise<{ readable: boolean; ids: string[] }> {
  if (!db) return { readable: false, ids: [] };
  try {
    const [ownerRes, membersRes] = await Promise.all([
      db.from("trips").select("owner_id").eq("id", tripId).maybeSingle(),
      db.from("trip_members").select("user_id, status, permissions").eq("trip_id", tripId).in("role", ["owner", "co_host", "member"]),
    ]);
    // THE SHARPEST FORM OF THE SWALLOWED READ IN THIS FILE. An unreadable
    // roster returned [], every requested recipient then failed the
    // `acceptedMemberIds.includes(id)` test, and the caller answered 400
    // invalid_payload "These user IDs are not accepted trip members" — a
    // specific accusation about named people, made out of a query that never
    // answered, on a request that should have been retried.
    if ((ownerRes as any).error || (membersRes as any).error) return { readable: false, ids: [] };
    const ids: string[] = [];
    const ownerId = (ownerRes.data as any)?.owner_id;
    if (ownerId && !((membersRes.data as any[]) ?? []).some((row) => row.user_id === ownerId && isOnlyTheRecord(row))) ids.push(ownerId);
    for (const row of ((membersRes.data as any[]) ?? [])) {
      if (String((row as any).status ?? "accepted") !== "accepted" || isOnlyTheRecord(row)) continue;
      if (row.user_id && !ids.includes(row.user_id)) ids.push(row.user_id);
    }
    return { readable: true, ids };
  } catch {
    return { readable: false, ids: [] };
  }
}

// ── Schemas ───────────────────────────────────────────────────────────────────

const VISIBILITY_VALUES = ["hidden", "city_only", "neighborhood", "nearby", "arrived_only"] as const;
const SHARE_DURATIONS = ["15m", "30m", "1h", "plan_end"] as const;
const LIVE_SHARE_VISIBILITY = ["city_only", "neighborhood", "nearby"] as const;

const prefsSchema = z.object({
  defaultVisibility:      z.enum(VISIBILITY_VALUES).optional(),
  ghostModeEnabled:       z.boolean().optional(),
  shareArrivalStatus:     z.boolean().optional(),
  shareSafeReturnStatus:  z.boolean().optional(),
});

const liveShareSchema = z.object({
  duration:         z.enum(SHARE_DURATIONS),
  visibilityLevel:  z.enum(LIVE_SHARE_VISIBILITY).optional(),
  allowedMemberIds: z.array(z.string()).min(1, "At least one recipient required"),
  planEndAt:        z.string().datetime().optional().nullable(),
}).refine(input => input.duration !== "plan_end" || (!!input.planEndAt && Date.parse(input.planEndAt) > Date.now()),
  { message: "A future plan end is required.", path: ["planEndAt"] });

// ── GET /api/trips/:tripId/crew/map ───────────────────────────────────────────

router.get("/trips/:tripId/crew/map", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { client: db, user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  if (!await isFlagEnabled(sc, "trip_crew_map_enabled")) {
    res.status(200).json({ featureEnabled: false, members: [], totalCount: 0 });
    return;
  }

  const { tripId } = req.params;
  const roleRead = await getMemberRoleAny(sc, tripId, user.id);
  if (refuseUnlessMember(res, roleRead, "Only trip members (including invited) can view crew location data")) return;

  try {
    const result = await getCrewMap(sc, tripId, user.id);
    res.status(200).json({ featureEnabled: true, ...result, members: result.members.map(withoutEmptyPresence) });
  } catch (err) {
    // getCrewMap refuses with CrewMapUnavailableError (503
    // degraded_unavailable, retryable) when an input it cannot answer without
    // could not be READ. Flattening that into db_error (500, not retryable)
    // would tell the client its request failed when the truth is "ask again" —
    // so the refusal is re-thrown for the global handler, which reads the
    // `status`/`code` it carries. Everything else stays a 500.
    if (err instanceof CrewMapUnavailableError) {
      req.log.warn({ err, tripId }, "crew/map: input unavailable — refusing");
      throw err;
    }
    req.log.error({ err }, "crew/map: failed");
    sendError(res, "db_error", "Failed to load crew map", { exposeDetail: true });
  }
});

// ── GET /api/trips/:tripId/crew/location-preferences ─────────────────────────

router.get("/trips/:tripId/crew/location-preferences", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  const { tripId } = req.params;
  const roleRead = await getMemberRole(sc, tripId, user.id, "own");
  if (refuseUnlessMember(res, roleRead, "Only accepted trip members can view crew preferences")) return;

  try {
    const prefs = await getCrewPreferences(sc, tripId, user.id);
    res.status(200).json({ ...prefs, lateWriteSeconds: LATE_WRITE_SECONDS });
  } catch (err) {
    req.log.error({ err }, "crew/location-preferences GET: failed");
    sendError(res, "db_error", "Failed to load preferences", { exposeDetail: true });
  }
});

// ── PUT /api/trips/:tripId/crew/location-preferences ─────────────────────────

router.put("/trips/:tripId/crew/location-preferences", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  const parsed = prefsSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const { tripId } = req.params;
  const roleRead = await getMemberRole(sc, tripId, user.id);
  if (refuseUnlessMember(res, roleRead, "Only accepted trip members can update crew preferences")) return;

  const result = await upsertCrewPreferences(sc, tripId, user.id, parsed.data, inTime(res), res[startTime]);
  if (!result.ok) { sendError(res, result.newer ? "conflict" : "db_error", result.error); return; }
  res.status(200).json({ ok: true });
});

// ── POST /api/trips/:tripId/crew/ghost-mode/enable ───────────────────────────

router.post("/trips/:tripId/crew/ghost-mode/enable", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  if (!await isFlagEnabled(sc, "trip_crew_ghost_mode_enabled")) {
    sendError(res, "feature_disabled", "Ghost Mode is not enabled");
    return;
  }

  const { tripId } = req.params;
  const roleRead = await getMemberRole(sc, tripId, user.id, "own");
  if (refuseUnlessMember(res, roleRead)) return;

  const result = await setGhostMode(sc, tripId, user.id, true, inTime(res), res[startTime]);
  if (!result.ok) { sendError(res, "db_error", result.error); return; }

  // Write audit event (best-effort)
  {
    const { error: evtError } = await sc.from("trip_crew_location_events").insert({
      trip_id: tripId,
      user_id: user.id,
      event_type: "ghost_on",
      metadata: {},
    });
    if (evtError) req.log.warn({ err: evtError, tripId }, "ghost_mode_on event insert failed (best-effort)");
  }

  res.status(200).json({ ok: true });
});

// ── POST /api/trips/:tripId/crew/ghost-mode/disable ──────────────────────────

router.post("/trips/:tripId/crew/ghost-mode/disable", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  if (!await isFlagEnabled(sc, "trip_crew_ghost_mode_enabled")) {
    sendError(res, "feature_disabled", "Ghost Mode is not enabled");
    return;
  }

  const { tripId } = req.params;
  const roleRead = await getMemberRole(sc, tripId, user.id);
  if (refuseUnlessMember(res, roleRead)) return;

  const result = await setGhostMode(sc, tripId, user.id, false, inTime(res), res[startTime]);
  if (!result.ok) { sendError(res, result.newer ? "conflict" : "db_error", result.error); return; }

  // best-effort
  {
    const { error: evtError } = await sc.from("trip_crew_location_events").insert({
      trip_id: tripId,
      user_id: user.id,
      event_type: "ghost_off",
      metadata: {},
    });
    if (evtError) req.log.warn({ err: evtError, tripId }, "ghost_mode_off event insert failed (best-effort)");
  }

  res.status(200).json({ ok: true });
});

// ── POST /api/trips/:tripId/crew/live-share/start ─────────────────────────────

router.post("/trips/:tripId/crew/live-share/start", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  if (!await isFlagEnabled(sc, "trip_crew_live_share_enabled")) {
    sendError(res, "feature_disabled", "Live sharing is not enabled");
    return;
  }

  const parsed = liveShareSchema.safeParse(req.body);
  if (!parsed.success) {
    sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid payload");
    return;
  }

  const { tripId } = req.params;
  const roleRead = await getMemberRole(sc, tripId, user.id);
  if (refuseUnlessMember(res, roleRead, undefined, NOT_STARTED)) return;

  // ── Trust: location_plan_join, the other restriction nothing enforced ──────
  //
  // "cannot join location-based plans" (TrustRestrictionService:8). Like
  // private_plan_access it reached the user as a Passport capability chip and
  // was enforced NOWHERE (census-trust A13). Starting a live location share with
  // a trip's crew is the location-based join this type names: it is the moment a
  // restricted user begins broadcasting their position to a group, which is the
  // harm the restriction exists to prevent.
  //
  // Gated on START only, never on STOP — a restricted user must always be able
  // to stop sharing.
  //
  // census-trust §31: an UNREAD restriction state no longer leaves this type
  // OPEN ("low-risk") — it would start a location broadcast on a read that never
  // answered. A degraded read refuses retryably, BEFORE the restriction message,
  // because an outage is not a restriction on this person.
  const locTrust = await getRestrictionState(sc, user.id);
  if (locTrust.degradedReason === "fail_closed") {
    sendError(res, "degraded_unavailable", "We could not verify your permissions right now. Please try again shortly.", NOT_STARTED);
    return;
  }
  if (!locTrust.canJoinLocationPlans) {
    res.status(403).json({
      error: "trust_restriction",
      message: "Your account is currently restricted from joining location-based plans.",
    });
    return;
  }

  const { duration, visibilityLevel, allowedMemberIds, planEndAt } = parsed.data;

  // Validate allowedMemberIds are accepted members of this trip (not pending/non-members)
  const acceptedRead = await getAcceptedMemberIds(sc, tripId);
  if (!acceptedRead.readable) {
    sendError(
      res,
      "degraded_unavailable",
      "This trip's membership could not be read, so the recipients could not be checked. Please try again.", NOT_STARTED,
    );
    return;
  }
  const acceptedMemberIds = acceptedRead.ids;
  const invalid = allowedMemberIds.filter((id) => !acceptedMemberIds.includes(id));
  if (invalid.length > 0) {
    sendError(res, "invalid_payload", `These user IDs are not accepted trip members: ${invalid.join(", ")}`);
    return;
  }

  const result = await startLiveShare(sc, {
    tripId,
    userId: user.id,
    duration,
    visibilityLevel,
    allowedMemberIds,
    planEndAt,
  }, inTime(res), res[startTime]);

  if (!result.ok) { sendError(res, result.code ?? "db_error", result.error, { reason: result.reason }); return; }
  res.status(201).json({ ok: true, sessionId: result.sessionId, expiresAt: result.expiresAt });
});

// ── POST /api/trips/:tripId/crew/live-share/stop ──────────────────────────────

router.post("/trips/:tripId/crew/live-share/stop", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  const { tripId } = req.params;
  // No membership check: a person who was removed, left or is only invited may still have a share running here, and it
  // must never be harder to stop than to start. Only the caller's own share is touched.

  const result = await stopLiveShare(sc, tripId, user.id, res[startTime]);
  if (!result.ok) { sendError(res, "db_error", result.error); return; }
  res.status(200).json({ ok: true });
});

// ── GET /api/trips/:tripId/crew/live-shares ───────────────────────────────────

router.get("/trips/:tripId/crew/live-shares", async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) { sendError(res, "server_not_configured"); return; }

  const { tripId } = req.params;
  const roleRead = await getMemberRole(sc, tripId, user.id);
  if (roleRead.readable && !roleRead.role) { await refuseNonMemberShares(res, sc, tripId, user.id); return; } if (refuseUnlessMember(res, roleRead)) return;

  try {
    const [liveShares, sharingPaused] = await Promise.all([getActiveLiveShares(sc, tripId, user.id), isHiddenInSettings(sc, user.id)]); // about the reader alone: nobody sees their own share while it is true. Null: it could not be checked
    res.status(200).json({ liveShares, sharingPaused, lateWriteSeconds: LATE_WRITE_SECONDS });
  } catch (err) {
    // An unreadable sessions table is "ask again", not "your request failed":
    // the same disposition crew/map records above, for the same reason.
    if (err instanceof CrewMapUnavailableError) {
      req.log.warn({ err, tripId }, "crew/live-shares: input unavailable — refusing");
      throw err;
    }
    req.log.error({ err }, "crew/live-shares GET: failed");
    sendError(res, "db_error", "Failed to load live shares", { exposeDetail: true });
  }
});

export default router;

/** The crew stays closed to somebody who is not a member. Whether their OWN share still runs is added to the refusal, so
 * that they can stop it (POST live-share/stop). When it could not be read the refusal says that: nobody is told that nothing runs. */
async function refuseNonMemberShares(res: Response, sc: SupabaseClient, tripId: string, userId: string): Promise<void> {
  const own = await readOwnShare(sc, tripId, userId);
  res.status(403).json({ error: "not_member", message: "not_member", lateWriteSeconds: LATE_WRITE_SECONDS, ...(own.ok ? { ownShare: own.share } : { ownShareUnread: true }) });
}

/**
 * An app gives up on a change after fifteen seconds, but the request goes on here: for as long as the database keeps it
 * waiting, or until an idle instance that was frozen wakes up again. So that the app can know when the change cannot be
 * saved any more, no write is begun later than `WRITE_LIMIT_MS` after the request arrived, and `lateWriteSeconds` names
 * that limit plus twenty seconds for a write that was begun just before it (ten to connect, eight for the statement).
 * It is longer than the app waits, so nobody who still waits is turned away. Stopping has no limit.
 */
const WRITE_LIMIT_MS = 20_000;
const LATE_WRITE_SECONDS = WRITE_LIMIT_MS / 1000 + 20;
/** Counted from the arrival, as the request log has it: what runs before the handler can wait too. */
function inTime(res: Response): () => boolean {
  return () => Date.now() - res[startTime] < WRITE_LIMIT_MS;
}

/** Beside a "try again": this start was surely not made, so the app need not wait for it to arrive. */
const NOT_STARTED = { reason: "not_started" } as const;

/**
 * An arrival or a Safe Return that comes without any position has no age of a position either. An app from before "Arrived
 * only" would write "Offline" under the name for it, which nobody has said.
 */
function withoutEmptyPresence<T extends { statusLabel: string; areaLabel: string | null; observedAt: string | null; freshnessClass: unknown }>(card: T): Omit<T, "freshnessClass"> & { freshnessClass?: T["freshnessClass"] } {
  const bare = (card.statusLabel === "arrived" || card.statusLabel === "safe_return_active") && card.areaLabel === null && card.observedAt === null;
  return bare ? { ...card, freshnessClass: undefined } : card;
}
