/**
 * TripCrewLocationService
 *
 * Assembles the crew map for a trip by joining:
 *   - Accepted members list (trips + trip_members)
 *   - Per-user location preferences (trip_crew_location_preferences)
 *   - Current location (user_location_state — city/district always; lat/lng
 *     only forwarded to buildCrewCard when viewer has active live-share)
 *   - Location preferences (location_preferences — hotel_blur_enabled)
 *   - Plan check-in status (plan_checkins)
 *   - Safe Return active status (safe_return_sessions)
 *   - Active live-share sessions (trip_crew_location_sessions)
 *
 * buildCrewCard() enforces the privacy contract: exact coords are only
 * included in cards where the viewer has an active live-share grant from
 * that member AND hotel_blur_enabled is false.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildCrewCard, type RawMemberLocation, type CrewMemberCard } from "./tripCrewLocation.js";
import { logger as rootLogger } from "../../../lib/logger.js";
import { nameVisibilitySet, presentedName } from "../../../lib/publicIdentity.js";
import { fetchBlockedSet } from "../../../lib/blocks.js";
import { tripOperationalProjectionsGate } from "../policies/tripOperationalProjections.js"; import { CREW_LIVE_SHARE_PURPOSE, SharePurposeUnreadableError, admitSharesForPurpose } from "../../../lib/locationSharePurpose.js"; // 3753: purpose binding (T215)
import {
  PRESENCE_WRITE_CAPABILITIES,
  presenceFusion,
  type FusedPresenceEstimate,
  type PresenceClaim,
  type PresenceRefusal,
} from "../../../presence/fusion/store.js";
import type {
  LocationPrecision,
  PresenceEstimateState,
  PresenceEvidenceType,
} from "../../../presence/domain/types.js";

const logger = rootLogger.child({ service: "TripCrewLocationService" });

/**
 * Refusal for a crew-map input that could not be READ.
 *
 * supabase-js RESOLVES on a database error — `{ data: null, error: {...} }` —
 * so a table that could not be read is byte-for-byte indistinguishable from an
 * empty one at the call site. Every "no rows" default in getCrewMap below is
 * therefore also the DB-error default, and three of them defaulted toward
 * DISCLOSURE: no prefs row means ghost mode off, no location_preferences row
 * means hotel blur off, no trip_members rows means the crew is just its owner.
 *
 * `status` and `code` are read by the global error handler (lib/errorEnvelope),
 * so throwing this becomes 503 `degraded_unavailable` with `retryable: true` —
 * the code this codebase uses for "the check could not be PERFORMED", as
 * opposed to db_error (500) which reads as "your request was wrong or we broke".
 */
export class CrewMapUnavailableError extends Error {
  readonly status = 503;
  readonly code = "degraded_unavailable" as const;
  readonly table: string;
  constructor(table: string, detail: string) {
    super(`crew map input ${table} unavailable — refusing to answer: ${detail}`);
    this.name = "CrewMapUnavailableError";
    this.table = table;
  }
}

function crewMapUnavailable(table: string, error: any): CrewMapUnavailableError {
  return new CrewMapUnavailableError(table, String(error?.message ?? error?.code ?? "db_error"));
}

// ── Public API ────────────────────────────────────────────────────────────────

export interface CrewMapResult {
  /**
   * True when `plan_checkins` could not be read. Every card's
   * `planCheckInStatus` is then `null`, which renders as "has not arrived" —
   * a claim about a person made from a query that failed. A caller that shows
   * arrival state MUST show "unknown" instead when this is true.
   */
  checkInsUnreadable?: boolean;
  members: CrewMemberCard[];
  totalCount: number;
}

// ── The presence fusion gate (census-sensing S3) ──────────────────────────────

/**
 * §10 state for the §10.2 freshness class. A crew position is a real device
 * observation, so a LIVE one may claim a live state — and the store, whose
 * live window is 5 minutes against this module's 15, will downgrade it to
 * `recent` when it is older than that. Two ladders, and the narrower one wins;
 * that is what handing the claim to the store buys.
 */
const CREW_CLAIM_STATE: Readonly<Record<string, PresenceEstimateState>> = Object.freeze({
  LIVE: "precise",
  RECENT: "recent",
  LAST_KNOWN: "last_known",
  OFFLINE: "unknown",
});

/** §8 evidence, from `user_location_state.source` (free text, default 'gps'). */
function crewEvidence(source: string | null): PresenceEvidenceType {
  if (source === "gps") return "gps";
  if (source === "manual" || source === "checkin") return "user_checkin";
  if (source === "wifi") return "wifi_context";
  // Anything else reached us through the API rather than a radio we can name.
  return "server_sync";
}

/** §10.1 confidence band → the store's 0..1. Unknown accuracy is not high. */
const CREW_CONFIDENCE: Readonly<Record<string, number>> = Object.freeze({
  HIGH: 0.9, MEDIUM: 0.6, LOW: 0.3, INSUFFICIENT: 0,
});

export interface CrewPresenceAdmission {
  /** The card as it may be served: its coordinate comes off the estimate. */
  card: CrewMemberCard;
  /** Null when the store refused — see `refusal`. */
  estimate: FusedPresenceEstimate | null;
  refusal: PresenceRefusal | null;
}

/**
 * Put ONE crew card through the presence fusion layer.
 *
 * ── WHY THE CREW MAP GOES THROUGH A PRESENCE STORE AT ALL ────────────────────
 * census-sensing S3 names four coexisting presence models and
 * `trip_crew_location_sessions` is one of them. Until now the disclosure
 * decision for a crew member lived entirely in `buildCrewCard` — which is the
 * finding, not the bug: four models, each folding its own ceilings, each
 * minting its own idea of how revealing a person's position may be.
 *
 * The ARITHMETIC is unchanged. The three bounds below are the three conditions
 * `buildCrewCard` already applies to `exactCoords` — an active, time-boxed
 * grant (§6.1 `canSeePresence`), the member's hotel/home blur, and §10.2's
 * "never draw a stale location as if it were current" — restated as §52 rungs
 * so the ONE store can fold them. What changed is that the coordinate a viewer
 * receives is now `estimate.position`: a point the fusion store retained
 * because the fold landed on `precise`, and which it would have dropped at any
 * other rung. A producer that stamped a coordinate on a card with no grant
 * behind it is NARROWED here rather than served.
 *
 * `nowMs` is the same instant the live-share window and every card's freshness
 * were read at — the whole point of `getCrewMap`'s clock parameter is that
 * there is one, and a second clock inside this gate would reintroduce exactly
 * the defect that parameter closed.
 *
 * The subject is the Portava ACCOUNT (account-scoped), so a crew estimate can
 * be fused with the other same-class models by `PresenceFusionStore.resolve`.
 * The TRIP is the claim's consent scope (owner decision A): a member shared
 * their position with THIS trip's crew, and a reader reaches the estimate only
 * by holding that trip's scope. `stopLiveShare` revokes it from the store the
 * moment the member stops sharing.
 */
export function admitCrewPresence(
  card: CrewMemberCard,
  raw: RawMemberLocation,
  nowMs: number,
  tripId: string,
): CrewPresenceAdmission {
  // (1) §6.1. A member the presence predicate refused discloses NOTHING, so the
  //     honest rung is `none` and the store suppresses them outright — no
  //     estimate for a ghost is stronger than an estimate nobody may read.
  //     Otherwise: a coordinate needs an active, time-boxed grant; without one
  //     the crew map serves an area LABEL and nothing finer.
  const grantBound: LocationPrecision =
    card.presenceReason !== null ? "none" : card.liveShareActive ? "precise" : "zone";

  // (2) The member's own hotel/home blur. `raw.hotelBlurEnabled` is already
  //     fail-closed in getCrewMap: an unreadable location_preferences sets it
  //     for everybody, so "we could not check" narrows here exactly as "they
  //     said no" does.
  const blurBound: LocationPrecision = raw.hotelBlurEnabled ? "zone" : "precise";

  // (3) §10.2, judged on the position's own clock by `classifyPresence` and
  //     carried on the card. A position we cannot vouch for as current may
  //     still support an area label; it may never support a pin.
  const drawableAsCurrent = card.freshnessClass === "LIVE" || card.freshnessClass === "RECENT";
  const currencyBound: LocationPrecision = drawableAsCurrent ? "precise" : "venue";

  const observedAtMs = card.observedAt === null ? null : Date.parse(card.observedAt);
  const claim: PresenceClaim = {
    subjectKey: raw.userId,
    linkage: "account_scoped",
    scope: { kind: "trip_crew", id: tripId },
    // The most a crew pin can ever be. The three bounds and the source ceiling
    // do the narrowing; §52 has one direction and asking cannot reverse it.
    requestedPrecision: "precise",
    ceilings: [grantBound, blurBound, currencyBound],
    observedAtMs: Number.isFinite(observedAtMs as number) ? (observedAtMs as number) : null,
    state: CREW_CLAIM_STATE[card.freshnessClass] ?? "unknown",
    confidence: CREW_CONFIDENCE[card.confidence] ?? 0,
    evidence: [crewEvidence(card.source)],
    point:
      typeof raw.locationState?.lat === "number" && typeof raw.locationState?.lng === "number"
        ? { lat: raw.locationState.lat, lng: raw.locationState.lng }
        : null,
  };

  const admission = presenceFusion.admit(
    PRESENCE_WRITE_CAPABILITIES.trip_crew_location_sessions,
    claim,
    nowMs,
  );

  // A refusal withholds the coordinate and nothing else. `suppressed` (the
  // member discloses nothing), `expired` (older than the store will serve) and
  // an unreadable clock must all look the same to a viewer, and they look like
  // the crew map has always looked for a member with no live share: a card,
  // with an area label if they permit one, and no pin.
  if (!admission.ok) {
    return {
      card: card.exactCoords == null ? card : { ...card, exactCoords: null },
      estimate: null,
      refusal: admission.refusal,
    };
  }

  const served = admission.estimate.position;
  return {
    card: { ...card, exactCoords: served },
    estimate: admission.estimate,
    refusal: null,
  };
}

/**
 * Build the privacy-filtered crew map for a trip.
 * @param db        Service-role Supabase client
 * @param tripId    Target trip
 * @param viewerId  The user requesting the map (must be an accepted member)
 * @param nowMs
 *   The clock this map is about. Additive, and defaulted to the wall clock, so
 *   every call site that does not pass one is byte-identical in behaviour.
 *
 *   IT EXISTS BECAUSE TWO PROJECTIONS WERE ANSWERING FROM TWO CLOCKS.
 *   `buildTripPulseProjection` and `buildTripTodayProjection` each take a `now`
 *   and thread it into every clock read they own — and then reached this
 *   function, through `readCrewPresenceForPulse` and `readCrewSummary`, which
 *   had nowhere to put it. So the live-share window below (`expires_at > now`)
 *   and every card's freshness class were the only parts of those projections
 *   derived from the real date. It is the `computeTripStatus` defect one
 *   directory over: a function whose answer depends on the wall clock cannot be
 *   tested at the boundary that matters.
 *
 *   `readCrewPresenceLayer` (the map projection's crew layer) is deliberately
 *   NOT in that list: its only caller is the HTTP route, which has no injected
 *   clock, so the default below is the right answer there and stays.
 *
 *   `buildCrewCard` already carries this parameter, and its own comment makes
 *   the argument for it — "A guard whose contract is enforced somewhere else is
 *   not a guard" — about the very `.gt("expires_at", …)` below. It got the
 *   parameter; the function that calls it did not, which is why the gap
 *   survived.
 */
export async function getCrewMap(
  db: SupabaseClient,
  tripId: string,
  viewerId: string,
  nowMs: number = Date.now(),
): Promise<CrewMapResult> {
  // 1. Load trip owner + accepted members
  const [ownerRes, membersRes] = await Promise.all([
    db.from("trips").select("owner_id").eq("id", tripId).maybeSingle(),
    db.from("trip_members")
      .select("user_id, status")
      .eq("trip_id", tripId)
      .in("role", ["owner", "member", "invited"]),
  ]);

  // REFUSE, do not shrink. An unreadable trip_members returned `[]`, which this
  // function renders as "the crew is the owner and nobody else" — a confident
  // claim about who is on the trip, assembled from a query that did not answer.
  // Fail-closed-with-partial-data is not available here: the roster IS the
  // response.
  if (membersRes.error) throw crewMapUnavailable("trip_members", membersRes.error);
  if (ownerRes.error) throw crewMapUnavailable("trips", ownerRes.error);

  const ownerId: string | null = (ownerRes.data as any)?.owner_id ?? null;
  // trip_members.status ('invited','accepted','declined','removed','left' —
  // migration 0078) is the other half of membership, and the role column does
  // not change when someone is removed. Filtering on role alone published a
  // REMOVED member's area label — and, under an active live share, their exact
  // coordinates — to the crew of a trip they are no longer on. 'invited' stays
  // in: this map deliberately shows pending invitees.
  const memberRows: any[] = ((membersRes.data as any[]) ?? []).filter((r) => {
    const status = (r as any).status;
    return status == null || status === "accepted" || status === "invited";
  });

  // Bidirectional block filter — enforced HERE on the server, not only in the
  // client. A blocked user hitting this endpoint directly must never receive a
  // crew member's area label or (with live-share) exact coordinates, and a
  // member the viewer blocked must not appear either. Fail-closed: if the block
  // list can't be read we return no members rather than risk a leak, mirroring
  // lib/mapTravelers' "never leak when block state is uncertain" contract.
  const blockedSet = await fetchBlockedSet(db, viewerId);
  if (blockedSet === null) {
    return { members: [], totalCount: 0 };
  }

  // Collect all user IDs (owner + accepted members + invited), excluding viewer
  // and anyone in a block relationship with the viewer.
  const allUserIds = Array.from(new Set([
    ...(ownerId ? [ownerId] : []),
    ...memberRows.map((r) => r.user_id),
  ])).filter((id) => id !== viewerId && !blockedSet.has(id));

  if (allUserIds.length === 0) {
    return { members: [], totalCount: 0 };
  }

  // 2. Load profiles for names/handles/avatars
  const profilesRes = await db
    .from("profiles")
    .select("id, display_name, name, full_name, username, avatar_url")
    .in("id", allUserIds);
  // REFUSE. Every card on the map is a person, and a card with no profile is
  // an anonymous pin next to a location — the crew is shown WHERE somebody is
  // without being told WHO. There is no honest sub-part of that to serve.
  if (profilesRes.error) throw crewMapUnavailable("profiles", profilesRes.error);
  const profileMap = new Map<string, any>(
    ((profilesRes.data as any[]) ?? []).map((p) => [p.id, p]),
  );

  // 3. Load crew location preferences
  const prefsRes = await db
    .from("trip_crew_location_preferences")
    .select("user_id, default_visibility, ghost_mode_enabled, share_arrival_status, share_safe_return_status")
    .eq("trip_id", tripId)
    .in("user_id", allUserIds);
  // REFUSE. This row is each member's OWN answer to "what may the crew see of
  // me on this trip", and buildCrewCard reads a missing row as ghost mode OFF.
  // So an unreadable table silently inverted the one setting the module calls
  // an absolute choice: a member with ghost mode on and an active live share
  // came back as `ghostMode:false, statusLabel:"live_sharing_active"` with an
  // area label. Unlike the hotel-blur read below, this one governs EVERY card's
  // disclosure level, so there is no honest sub-part of the response left to
  // serve — the request is refused instead.
  if (prefsRes.error) throw crewMapUnavailable("trip_crew_location_preferences", prefsRes.error);
  const prefsMap = new Map<string, any>(
    ((prefsRes.data as any[]) ?? []).map((p) => [p.user_id, p]),
  );

  // 4a. Load user_location_state — always city/district; lat/lng fetched for
  //     privacy-guard to conditionally expose when live-share is active.
  const locationRes = await db
    .from("user_location_state")
    .select("user_id, city, district, country, updated_at, last_known_at, lat, lng, source, accuracy_meters")
    .in("user_id", allUserIds);
  // REFUSE. This IS the map. An unreadable location table produced a full crew
  // map on which every member had no location — indistinguishable from a crew
  // that has genuinely shared nothing, and the more alarming reading of the two
  // when someone is looking for a person.
  if (locationRes.error) throw crewMapUnavailable("user_location_state", locationRes.error);
  const locationMap = new Map<string, any>(
    ((locationRes.data as any[]) ?? []).map((l) => [l.user_id, l]),
  );

  // 4b. Load location_preferences for hotel/home blur flag
  const locPrefsRes = await db
    .from("location_preferences")
    .select("user_id, hotel_blur_enabled")
    .in("user_id", allUserIds);
  // FAIL CLOSED AT THE FIELD, don't refuse the request. hotel_blur_enabled
  // gates one thing and one thing only: the exact-coordinate upgrade inside an
  // already-granted live share. An empty set means "nobody blurs", and that was
  // also what a DB error produced — so an unreadable location_preferences
  // published exact lat/lng for a member whose setting says never to. Treating
  // every member as blurred when the table cannot be read withholds the
  // strongest claim in the payload and leaves the rest of the map (area labels,
  // check-ins, freshness) intact and true, which a 503 would not.
  const hotelBlurUnreadable = Boolean(locPrefsRes.error);
  if (hotelBlurUnreadable) {
    logger.warn(
      { err: locPrefsRes.error, tripId },
      "getCrewMap: location_preferences unreadable — withholding exact coordinates for every member",
    );
  }
  const hotelBlurSet = new Set<string>(
    ((locPrefsRes.data as any[]) ?? [])
      .filter((r) => r.hotel_blur_enabled === true)
      .map((r) => r.user_id),
  );

  // 5. Load plan check-ins for this trip
  const checkinsRes = await db
    .from("plan_checkins")
    .select("user_id, status")
    .eq("trip_id", tripId)
    .in("user_id", allUserIds);
  // FAIL CLOSED AT THE FIELD, like the hotel blur above rather than like the
  // refusals. A check-in status governs one badge; an unreadable table used to
  // produce `planCheckInStatus: null`, which renders as "has not arrived" — a
  // claim about a person, made from a query that failed. `null` is kept, and
  // `checkInsUnreadable` travels with the response so the caller can render
  // "unknown" instead of "not arrived".
  const checkInsUnreadable = Boolean(checkinsRes.error);
  if (checkInsUnreadable) {
    logger.warn({ err: checkinsRes.error, tripId },
      "getCrewMap: plan_checkins unreadable — arrival status is UNKNOWN, not 'not arrived'");
  }
  const checkinMap = new Map<string, string>(
    ((checkinsRes.data as any[]) ?? []).map((c) => [c.user_id, c.status]),
  );

  // 6. Load active safe-return sessions
  const srRes = await db
    .from("safe_return_sessions")
    .select("user_id")
    .in("user_id", allUserIds)
    .eq("status", "active");
  // REFUSE. This is the safety-critical one. An unreadable table produced
  // `hasSafeReturnActive: false` for everybody, so the crew was told NOBODY is
  // on an active Safe Return walk home when the truth was "we could not look".
  // That is the one wrong answer on this map that could stop someone checking
  // on a person who needed it, and there is no degraded version of it worth
  // serving.
  if (srRes.error) throw crewMapUnavailable("safe_return_sessions", srRes.error);
  const activeSRSet = new Set<string>(
    ((srRes.data as any[]) ?? []).map((r) => r.user_id),
  );

  // 7. Load active live-share sessions visible to this viewer
  const now = new Date(nowMs).toISOString();
  // §9.2 (2780): a live-share scoped to a temporary subgroup is served to that
  // subgroup's current members only. subgroup_id is kernel-era schema, so it is
  // read only under trip_operational_projections_enabled (whose probe covers
  // the column); otherwise every session is trip-scoped, exactly as before.
  const subgroupScoped = (await tripOperationalProjectionsGate(db)).enabled;
  // Two literal select lists, not one computed one: check:write-path-columns
  // resolves each statically, and the column it must see is subgroup_id.
  const liveShareRes = subgroupScoped
    ? await db
        .from("trip_crew_location_sessions")
        .select("id, user_id, visibility_level, expires_at, allowed_member_ids, subgroup_id")
        .eq("trip_id", tripId)
        .eq("status", "active")
        .gt("expires_at", now)
    : await db
        .from("trip_crew_location_sessions")
        .select("id, user_id, visibility_level, expires_at, allowed_member_ids")
        .eq("trip_id", tripId)
        .eq("status", "active")
        .gt("expires_at", now);
  // REFUSE. An unreadable session table means every live share disappears, so
  // a viewer who HAS been granted one sees the sharer as not sharing. That is
  // the same class as the preference refusal above: the row decides each
  // card's disclosure level, and getting it wrong understates what the viewer
  // is entitled to see while looking exactly like the truth.
  if (liveShareRes.error) throw crewMapUnavailable("trip_crew_location_sessions", liveShareRes.error);
  const purposeAdmitted = await admitCrewLiveShares(db, ((liveShareRes.data as any[]) ?? []).filter((r) => (r.allowed_member_ids ?? []).includes(viewerId))); // 3753: only shares granted for the crew live share (T215)
  let viewerSubgroups: Set<string> | null = null;
  if (subgroupScoped && ((liveShareRes.data as any[]) ?? []).some((r) => r.subgroup_id)) {
    const mRes = await db.from("trip_subgroup_members").select("subgroup_id").eq("user_id", viewerId).is("left_at", null);
    // REFUSE on the same principle as the session read: a subgroup-scoped share
    // the viewer IS entitled to would silently vanish.
    if (mRes.error) throw crewMapUnavailable("trip_subgroup_members", mRes.error);
    viewerSubgroups = new Set(((mRes.data as any[]) ?? []).map((m) => String(m.subgroup_id)));
  }
  const liveShareMap = new Map<string, any>();
  for (const row of purposeAdmitted) {
    const allowed: string[] = row.allowed_member_ids ?? [];
    if (!allowed.includes(viewerId)) continue;
    // Only under the gate: a select list that happens to return the column on
    // a database where the gate is off must not scope anything.
    if (subgroupScoped && row.subgroup_id && !(viewerSubgroups?.has(String(row.subgroup_id)) ?? false)) continue;
    liveShareMap.set(row.user_id, row);
  }

  // Universal display-name rule: crew members show real names only when
  // opted in (viewer is already excluded from allUserIds above).
  const allowedCrewNames = await nameVisibilitySet(db, allUserIds);

  // 8. Build cards
  const cards: CrewMemberCard[] = allUserIds.map((uid) => {
    const profile = profileMap.get(uid);
    const prefs = prefsMap.get(uid);
    const loc = locationMap.get(uid);
    const liveShare = liveShareMap.get(uid) ?? null;
    const hotelBlur = hotelBlurSet.has(uid);

    const raw: RawMemberLocation = {
      userId: uid,
      name: presentedName(profile, allowedCrewNames.has(uid)),
      handle: profile?.username ?? null,
      avatarUrl: profile?.avatar_url ?? null,
      prefs: prefs ? {
        defaultVisibility: prefs.default_visibility ?? "hidden",
        ghostModeEnabled: Boolean(prefs.ghost_mode_enabled),
        shareArrivalStatus: prefs.share_arrival_status !== false,
        shareSafeReturnStatus: Boolean(prefs.share_safe_return_status),
      } : null,
      locationState: loc ? {
        city: loc.city ?? null,
        district: loc.district ?? null,
        country: loc.country ?? null,
        updatedAt: loc.updated_at ?? null,
        // §10.1/§10.2 (census-trips §40.6): the position's own clock, the
        // client's source word and the reported accuracy, so the card can
        // carry observed_at / source / confidence and judge freshness on the
        // right clock.
        lastKnownAt: loc.last_known_at ?? null,
        source: loc.source ?? null,
        accuracyMeters: typeof loc.accuracy_meters === "number" ? loc.accuracy_meters : null,
        // lat/lng are forwarded; buildCrewCard only uses them when live-share is active
        lat: loc.lat ?? null,
        lng: loc.lng ?? null,
      } : null,
      hotelBlurEnabled: hotelBlurUnreadable || hotelBlur,
      checkInStatus: checkinMap.get(uid) ?? null,
      hasSafeReturnActive: activeSRSet.has(uid),
      liveShare: liveShare ? {
        id: liveShare.id,
        visibilityLevel: liveShare.visibility_level,
        expiresAt: liveShare.expires_at,
      } : null,
    };

    // The same instant the live-share window above was read at. Two clock reads
    // in one map is how a card came back LIVE under a grant this function had
    // already called expired.
    //
    // Then through the presence fusion layer, at that same instant: the card's
    // coordinate is the one the store admitted, or none. See admitCrewPresence.
    return admitCrewPresence(buildCrewCard(raw, nowMs), raw, nowMs, tripId).card;
  });

  return { members: cards, totalCount: cards.length, checkInsUnreadable };
}

/**
 * Get or create the calling user's crew location preferences for a trip.
 */
export async function getCrewPreferences(
  db: SupabaseClient,
  tripId: string,
  userId: string,
): Promise<{
  defaultVisibility: string;
  ghostModeEnabled: boolean;
  shareArrivalStatus: boolean;
  shareSafeReturnStatus: boolean;
  updatedAt: string | null;
}> {
  // FAIL-CLOSED. This read USED to leave `error` unbound, which made an
  // UNREADABLE preference row indistinguishable from an ABSENT one — and the
  // defaults for "absent" are the SHARING defaults. A user with ghost mode ON
  // was shown "ghost mode off, sharing city" on their own privacy screen, and
  // would have had no reason to doubt it.
  //
  // services/airport/LayoverPrivacyGuard.ts had already found this, written it
  // down, and left it as out of that lane's ownership. It is fixed here.
  //
  // A failure THROWS: the route (routes/tripCrewLocation.ts) already catches
  // and answers db_error, which is the honest answer to "we could not read your
  // privacy settings". Returning a default would be answering a question about
  // consent with a guess.
  const { data, error } = await db
    .from("trip_crew_location_preferences")
    .select("default_visibility, ghost_mode_enabled, share_arrival_status, share_safe_return_status, updated_at")
    .eq("trip_id", tripId)
    .eq("user_id", userId)
    .maybeSingle();

  if (error) {
    throw new Error(`trip_crew_location_preferences unreadable: ${error.message}`);
  }

  const row = data as any;
  return {
    defaultVisibility: row?.default_visibility ?? "hidden",
    ghostModeEnabled: Boolean(row?.ghost_mode_enabled),
    shareArrivalStatus: row?.share_arrival_status !== false,
    shareSafeReturnStatus: Boolean(row?.share_safe_return_status),
    updatedAt: row?.updated_at ?? null,
  };
}

/**
 * Upsert crew location preferences. Returns true on success.
 */
export async function upsertCrewPreferences(
  db: SupabaseClient,
  tripId: string,
  userId: string,
  patch: {
    defaultVisibility?: string;
    ghostModeEnabled?: boolean;
    shareArrivalStatus?: boolean;
    shareSafeReturnStatus?: boolean;
  },
): Promise<{ ok: boolean; error?: string }> {
  const record: Record<string, unknown> = {
    trip_id: tripId,
    user_id: userId,
    updated_at: new Date().toISOString(),
  };
  if (patch.defaultVisibility !== undefined) record.default_visibility = patch.defaultVisibility;
  if (patch.ghostModeEnabled !== undefined) record.ghost_mode_enabled = patch.ghostModeEnabled;
  if (patch.shareArrivalStatus !== undefined) record.share_arrival_status = patch.shareArrivalStatus;
  if (patch.shareSafeReturnStatus !== undefined) record.share_safe_return_status = patch.shareSafeReturnStatus;

  // The historical database default is city_only. Changing Ghost Mode alone
  // must never opt a first-time member into sharing their city. A concurrent
  // explicit choice wins over this initialization.
  if (patch.defaultVisibility === undefined) {
    const seeded = await db.from("trip_crew_location_preferences")
      .upsert({ ...record, default_visibility: "hidden" }, { onConflict: "trip_id,user_id", ignoreDuplicates: true });
    if (seeded.error) return { ok: false, error: seeded.error.message };
  }

  const { error } = await db
    .from("trip_crew_location_preferences")
    .upsert(record, { onConflict: "trip_id,user_id" });

  if (error) {
    logger.error({ err: error, tripId, userId }, "upsertCrewPreferences: failed");
    return { ok: false, error: error.message };
  }
  return { ok: true };
}

/**
 * Toggle ghost mode for a user in a trip.
 */
export async function setGhostMode(
  db: SupabaseClient,
  tripId: string,
  userId: string,
  enabled: boolean,
): Promise<{ ok: boolean; error?: string }> {
  return upsertCrewPreferences(db, tripId, userId, { ghostModeEnabled: enabled });
}

/**
 * The VIEWER'S OWN position and live-share state on a trip.
 *
 * ── WHY THIS EXISTS SEPARATELY FROM getCrewMap ──────────────────────────────
 * `getCrewMap` is a map of OTHER people. It filters the viewer out of
 * `allUserIds` deliberately — `.filter((id) => id !== viewerId && ...)` — and
 * every read after that point is `.in("user_id", allUserIds)`, so the viewer can
 * never appear in `members`. That is the right contract for every caller it has:
 * a crew map containing yourself would hand each of them a self-entry they do
 * not expect and do not filter.
 *
 * `readCrewPresenceForPulse` is the one caller that also needs the viewer's own
 * point, to measure distance FROM. It had been asking `getCrewMap` for it —
 * `map.members.find((m) => m.userId === viewerId)` — which is structurally
 * always null, so `viewerPoint` was always null, so the §16 "friend nearby"
 * signal could never fire for anybody. That is the defect this closes, and it is
 * closed WITHOUT widening `getCrewMap`, because widening it would change what
 * every other caller receives to fix one caller's need.
 *
 * ── WHY THIS NEEDS NO GRANT, AND WHAT IT STILL REFUSES ──────────────────────
 * Both rows read here are the viewer's OWN. A person is entitled to their own
 * position unconditionally: there is no block to check (you cannot block
 * yourself), no ghost mode to honour (ghost mode hides you from OTHERS), and no
 * live-share window to satisfy (that window governs who may see you, not
 * whether you may see yourself). So this deliberately does NOT re-run the §10
 * disclosure ladder — applying a ladder built to decide what others may see to
 * the viewer's own row would be a category error, and would reintroduce the same
 * always-null result by a longer route.
 *
 * What it does keep is this module's fail-closed posture: an unreadable table
 * THROWS `CrewMapUnavailableError` exactly as the crew reads do, so the caller
 * reports the source as `unread` rather than serving "you have no position",
 * which is indistinguishable from a traveller who has genuinely shared nothing.
 *
 * `liveShareActive` is the viewer's own live-share session on THIS trip, read at
 * the same `nowMs` the caller judges everything else on — one clock, per the
 * note on `getCrewMap`'s own `expires_at` window above.
 */
export async function getViewerOwnPresence(
  db: SupabaseClient,
  tripId: string,
  viewerId: string,
  nowMs: number = Date.now(),
): Promise<{ point: { lat: number; lng: number } | null; liveShareActive: boolean }> {
  const nowIso = new Date(nowMs).toISOString();

  const [locRes, shareRes] = await Promise.all([
    db.from("user_location_state")
      .select("lat, lng")
      .eq("user_id", viewerId)
      .maybeSingle(),
    db.from("trip_crew_location_sessions")
      .select("id")
      .eq("trip_id", tripId)
      .eq("user_id", viewerId)
      // The SAME two predicates getCrewMap applies to everybody else's session
      // (`status = 'active'` AND an unexpired window). Omitting `status` here
      // counted an ended or cancelled session as an active share, which would
      // have made `bothSharing` claim reciprocity the viewer had revoked.
      .eq("status", "active")
      .gt("expires_at", nowIso),
      // NO .limit (3753): the purpose filter below runs after the read, so a limit could keep only another purpose's row.
  ]);

  if (locRes.error) throw crewMapUnavailable("user_location_state", locRes.error);
  if (shareRes.error) throw crewMapUnavailable("trip_crew_location_sessions", shareRes.error);
  const ownShares = await admitCrewLiveShares(db, (shareRes.data as any[]) ?? []); // 3753: the viewer's own CREW live share, not a share of another purpose

  const row: any = locRes.data ?? null;
  const lat = typeof row?.lat === "number" ? row.lat : null;
  const lng = typeof row?.lng === "number" ? row.lng : null;

  return {
    // BOTH or neither. A half-populated row is not half a position.
    point: lat !== null && lng !== null ? { lat, lng } : null,
    liveShareActive: ownShares.length > 0,
  };
}

/**
 * The crew map's purpose gate (migration 3753, census-telegraph T149/T215):
 * keeps only the share rows granted for the crew live share. A purpose that
 * cannot be read is the same refusal as an unreadable session table.
 */
async function admitCrewLiveShares<T extends { id: unknown }>(db: SupabaseClient, rows: readonly T[]): Promise<T[]> {
  try {
    return await admitSharesForPurpose(db, rows, CREW_LIVE_SHARE_PURPOSE);
  } catch (err) {
    if (err instanceof SharePurposeUnreadableError) throw new CrewMapUnavailableError("trip_crew_location_sessions", err.detail);
    throw err;
  }
}
