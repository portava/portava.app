/**
 * TripCrewLocationService
 *
 * Assembles the crew map for a trip by joining:
 *   - Accepted members list (trips + trip_members)
 *   - Per-user location preferences (trip_crew_location_preferences)
 *   - Current area and observation metadata from user_location_state
 *   - Location preferences (location_preferences — hotel_blur_enabled)
 *   - Plan check-in status (plan_checkins)
 *   - Safe Return active status (safe_return_sessions)
 *   - Active live-share sessions (trip_crew_location_sessions)
 *
 * Crew shares disclose an area label. Neither the response nor the shared
 * presence store receives a precise point from these grants.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildCrewCard, type RawMemberLocation, type CrewMemberCard } from "./tripCrewLocation.js";
import { logger as rootLogger } from "../../../lib/logger.js";
import { nameVisibilitySet, presentedName } from "../../../lib/publicIdentity.js"; import { insideOwnProtectedPlaces } from "../../../lib/mapPersonalProtection.js";
import { fetchBlockedSet } from "../../../lib/blocks.js"; import { readOwnArrivals } from "./TripOwnArrivals.js"; import { crewSharingIsOver, isAcceptedSeat, isOnlyTheRecord, passiveAreaIsOver, tripDaysHaveBegun } from "./TripCrewSharingStanding.js"; import { withAccountStanding } from "../../../services/airport/LayoverPrivacyGuard.js"; import { whoLetsOthersSee } from "../../../services/location/locationSharingAllowed.js";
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
  totalCount: number; /** The viewer has only the record of this trip. The empty list then says nothing about the crew, so a caller that counts must not count it. */ onlyTheRecord?: true;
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
 * An active share gives access to an area label. Even a fresh observation
 * with blur explicitly disabled must remain below precise. No point enters
 * this store from the crew reader.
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
  // All current choices are approximate. Even an overclaimed input card
  // must not add coordinates back through the shared presence store, nor a card without an area anything at all.
  const grantBound: LocationPrecision =
    card.presenceReason !== null || card.areaLabel === null ? "none" : raw.liveShare?.visibilityLevel === "city_only" ? "presence_only" : "zone";

  // (2) The member's own hotel/home blur. `raw.hotelBlurEnabled` is already
  //     fail-closed in getCrewMap: an unreadable location_preferences sets it
  //     for everybody, so "we could not check" narrows here exactly as "they
  //     said no" does.
  const blurBound: LocationPrecision = raw.hotelBlurEnabled === false ? "precise" : "zone";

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
    point: null,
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
    db.from("trips").select("owner_id, status, start_date, end_date, timezone").eq("id", tripId).maybeSingle(),
    db.from("trip_members")
      .select("user_id, role, status, permissions")
      .eq("trip_id", tripId)
      .in("role", ["owner", "co_host", "member", "invited", "viewer"]), // who only watches the trip is not on this map, but may hold a record
  ]);

  // REFUSE, do not shrink. An unreadable trip_members returned `[]`, which this
  // function renders as "the crew is the owner and nobody else" — a confident
  // claim about who is on the trip, assembled from a query that did not answer.
  // Fail-closed-with-partial-data is not available here: the roster IS the
  // response.
  if (membersRes.error) throw crewMapUnavailable("trip_members", membersRes.error);
  if (ownerRes.error) throw crewMapUnavailable("trips", ownerRes.error);

  const { recordOnly, ownerId } = whoHasOnlyTheRecord(membersRes.data, ownerRes.data); if (recordOnly.has(viewerId)) return { members: [], totalCount: 0, onlyTheRecord: true };
  // trip_members.status ('invited','accepted','declined','removed','left' —
  // migration 0078) is the other half of membership, and the role column does
  // not change when someone is removed. Filtering on role alone published a
  // REMOVED member's area label — and, under an active live share, their exact
  // coordinates — to the crew of a trip they are no longer on. 'invited' stays
  // in: this map deliberately shows pending invitees.
  const memberRows: any[] = ((membersRes.data as any[]) ?? []).filter((r) => {
    const status = (r as any).status;
    return r.role !== "viewer" && !recordOnly.has(r.user_id) && (status == null || status === "accepted" || status === "invited");
  });

  // Bidirectional block filter — enforced HERE on the server, not only in the
  // client. A blocked user hitting this endpoint directly must never receive a
  // crew member's area label or (with live-share) exact coordinates, and a
  // member the viewer blocked must not appear either. REFUSE when the block list
  // can't be read: nobody may be shown then, and an empty crew would say that
  // nobody is on this trip, nobody shares and nobody has a Safe Return running.
  const blockedSet = await fetchBlockedSet(db, viewerId);
  if (blockedSet === null) {
    throw crewMapUnavailable("blocks", { message: "the block list could not be read" });
  }

  // Invitations stay on the map but are not recipients. Mirror getAcceptedMemberIds,
  // including legacy null status, without exposing the member's role.
  const recipients = new Set(
    memberRows.filter(isAcceptedSeat).map(r => r.user_id),
  );
  if (ownerId) recipients.add(ownerId);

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

  // 4a. Load user_location_state — city/district; lat/lng only to ask whether
  //     somebody is inside a place they protected. No card is given them.
  const locationRes = await db
    .from("user_location_state")
    .select("user_id, city, district, country, updated_at, last_known_at, source, accuracy_meters, lat, lng")
    .in("user_id", allUserIds);
  // REFUSE. This IS the map. An unreadable location table produced a full crew
  // map on which every member had no location — indistinguishable from a crew
  // that has genuinely shared nothing, and the more alarming reading of the two
  // when someone is looking for a person.
  if (locationRes.error) throw crewMapUnavailable("user_location_state", locationRes.error);
  const locationMap = new Map<string, any>(
    ((locationRes.data as any[]) ?? []).map((l) => [l.user_id, l]),
  ); const atOwnPlace = await insideOwnProtectedPlaces(db, [...locationMap.values()]); if (atOwnPlace === null) throw crewMapUnavailable("map_personal_protected_places", { message: "the protected places could not be read" }); // the same refusal

  // 4b. Load location_preferences for hotel/home blur flag
  const locPrefsRes = await db
    .from("location_preferences")
    .select("user_id, hotel_blur_enabled")
    .in("user_id", allUserIds);
  // If preferences cannot be read, assume blur for everyone. The crew
  // choices independently limit disclosure to an area even with blur off.
  const hotelBlurUnreadable = Boolean(locPrefsRes.error);
  if (hotelBlurUnreadable) {
    logger.warn(
      { err: locPrefsRes.error, tripId },
      "getCrewMap: location_preferences unreadable — withholding exact coordinates for every member",
    );
  }
  const unblurredMembers = new Set<string>(
    ((locPrefsRes.data as any[]) ?? [])
      .filter((r) => r.hotel_blur_enabled === false)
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
  let checkInsUnreadable = Boolean(checkinsRes.error);
  if (checkInsUnreadable) {
    logger.warn({ err: checkinsRes.error, tripId },
      "getCrewMap: plan_checkins unreadable — arrival status is UNKNOWN, not 'not arrived'");
  }
  const checkinMap = new Map<string, string>(
    ((checkinsRes.data as any[]) ?? []).map((c) => [c.user_id, c.status]),
  ), storedAsArrived = new Set(((checkinsRes.data as any[]) ?? []).filter((c) => c.status === "arrived" || c.status === "late").map((c) => c.user_id)); // whether it counts is asked next

  const passiveOver = passiveAreaIsOver(ownerRes.data as any, nowMs); /* two days after the last day: no area without a share, and no arrival */ const ownArrivals = await readOwnArrivals(db, tripId, allUserIds.filter((id) => recipients.has(viewerId) && !passiveOver && (storedAsArrived.has(id) || prefsMap.get(id)?.default_visibility === "arrived_only")), nowMs); if (ownArrivals === null) checkInsUnreadable = true; // 6. Load active safe-return sessions
  const srRes = await db
    .from("safe_return_sessions")
    .select("user_id, trip_id")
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
    ((srRes.data as any[]) ?? []).filter((r) => recipients.has(viewerId) && (r.trip_id == null ? !passiveOver && tripDaysHaveBegun(ownerRes.data as any, nowMs) : r.trip_id === tripId)).map((r) => r.user_id), // for members only, as in GET /trips/:id/safety. The way home on another trip is not this crew's; one without a trip is, on the days of this one: not at home weeks before it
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
  const purposeAdmitted = await admitCrewLiveShares(db, ((liveShareRes.data as any[]) ?? []).filter((r) => recipients.has(viewerId) && (r.allowed_member_ids ?? []).includes(viewerId))); // 3753: only shares granted for the crew live share (T215), and only for a member: a name left on a share from before a removal does not count again with an invitation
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
  const allowedCrewNames = await nameVisibilitySet(db, allUserIds); const standing = await withAccountStanding(db, crewSharingIsOver(ownerRes.data as any) ? [] : allUserIds, []);
  // REFUSE. Without the account states nobody may be shown, and that would read as "nobody shares, and nobody has a Safe Return running".
  if (standing.kind === "degraded") throw crewMapUnavailable("profiles", { message: "the account states could not be read" });
  const shown = await whoLetsOthersSee(db, standing.value.allowed); if (shown === null) throw crewMapUnavailable("location_preferences", { message: "who lets others see their position could not be read" }); /* the same refusal: a pause in Settings, or location mode Off, hides somebody from this crew too */ const shows = new Set(standing.value.allowed.filter((id) => recipients.has(viewerId) && recipients.has(id) && (shown.has(id) || prefsMap.get(id)?.ghost_mode_enabled))); // (Ghost Mode shows nothing either, and its card stays as it was, so that nobody can tell that this person paused as well) not somebody who is only invited: what they chose, or shared, before a removal does not count again with an invitation, and they could not switch it off
  // 8. Build cards. A trip that is over, an account that is not active and somebody who is not on the trip show no position at all, and nobody shows one to a viewer who has not accepted: they learn who is coming, not where anybody is.
  const cards: CrewMemberCard[] = allUserIds.map((uid) => {
    const profile = profileMap.get(uid);
    const prefs = shows.has(uid) ? prefsMap.get(uid) : undefined;
    const watchedHome = activeSRSet.has(uid) && prefs?.share_safe_return_status; // a Safe Return that this person shares with the crew: who watches over it sees the area
    const loc = shows.has(uid) && (watchedHome || !atOwnPlace.has(uid)) ? locationMap.get(uid) : undefined; // inside a place they protected (home, work, school) the card is that of somebody without a position
    const liveShare = (shows.has(uid) && liveShareMap.get(uid)) || null;
    const hotelBlur = !unblurredMembers.has(uid); const hidesArea = passiveOver && !watchedHome; // a Safe Return that this person shares is not ended by a date
    const raw: RawMemberLocation = {
      userId: uid,
      name: presentedName(profile, allowedCrewNames.has(uid)),
      handle: profile?.username ?? null,
      avatarUrl: profile?.avatar_url ?? null,
      prefs: prefs ? {
        defaultVisibility: hidesArea ? "hidden" : prefs.default_visibility ?? "hidden",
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
      } : null,
      hotelBlurEnabled: hotelBlurUnreadable || hotelBlur,
      checkInStatus: passiveOver || !recipients.has(viewerId) ? null : checkinMap.get(uid) ?? null, ownArrival: ownArrivals?.get(uid) ?? null,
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
    const card = admitCrewPresence(buildCrewCard(raw, nowMs), raw, nowMs, tripId).card;
    return { ...card, ...(recipients.has(viewerId) ? {} : { statusLabel: "location_hidden" as const }), canReceiveLiveShare: recipients.has(uid) }; // not "Not sharing": that would say something about this person
  });

  return { members: cards, totalCount: cards.length, checkInsUnreadable: checkInsUnreadable && recipients.has(viewerId) };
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
  }, /** False once the change is too late to be written (routes/tripCrewLocation.ts). */ inTime = () => true, /** When the change reached the server. */ arrivedAt = Date.now(),
): Promise<{ ok: boolean; error?: string; /** A newer change was saved already, so this one was not. */ newer?: boolean }> {
  const record: Record<string, unknown> = {
    trip_id: tripId,
    user_id: userId,
    updated_at: new Date(arrivedAt).toISOString(), // the order of the changes: an older one never overwrites a newer one
  };
  if (patch.defaultVisibility !== undefined) record.default_visibility = patch.defaultVisibility;
  if (patch.ghostModeEnabled !== undefined) record.ghost_mode_enabled = patch.ghostModeEnabled;
  if (patch.shareArrivalStatus !== undefined) record.share_arrival_status = patch.shareArrivalStatus;
  if (patch.shareSafeReturnStatus !== undefined) record.share_safe_return_status = patch.shareSafeReturnStatus;
  if (!inTime()) return { ok: false, error: CHANGE_TOO_LATE };
  // The historical database default is city_only. Changing Ghost Mode alone
  // must never opt a first-time member into sharing their city. A concurrent
  // explicit choice wins over this initialization.
  {
    const seeded = await db.from("trip_crew_location_preferences")
      .upsert({ trip_id: tripId, user_id: userId, default_visibility: "hidden", updated_at: new Date(arrivedAt - 1).toISOString() }, { onConflict: "trip_id,user_id", ignoreDuplicates: true });
    if (seeded.error) return { ok: false, error: seeded.error.message }; if (!inTime()) return { ok: false, error: CHANGE_TOO_LATE };
  }

  const { error, newer } = await writeInOrder(db, tripId, userId, record, onlyHides(patch), arrivedAt);

  if (error) {
    logger.error({ err: error, tripId, userId }, "upsertCrewPreferences: failed");
    return { ok: false, error: error.message };
  }
  return newer ? { ok: false, error: NEWER_CHANGE_SAVED, newer } : { ok: true };
}

/**
 * Toggle ghost mode for a user in a trip.
 */
export async function setGhostMode(
  db: SupabaseClient,
  tripId: string,
  userId: string,
  enabled: boolean, inTime = () => true, arrivedAt = Date.now(),
): Promise<{ ok: boolean; error?: string; newer?: boolean }> {
  return upsertCrewPreferences(db, tripId, userId, { ghostModeEnabled: enabled }, inTime, arrivedAt);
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

/** The answer to a change that came to its write too late (routes/tripCrewLocation.ts, `lateWriteSeconds`). */
export const CHANGE_TOO_LATE = "This took too long, so it was not saved. Please try again.";

/** The answer to a change that reached its write after a newer one was saved. */
export const NEWER_CHANGE_SAVED = "You saved a newer change after this one, so this one was not saved.";

/** A change that can only show less. */
function onlyHides(patch: Parameters<typeof upsertCrewPreferences>[3]): boolean {
  return (patch.defaultVisibility ?? "hidden") === "hidden" && patch.ghostModeEnabled !== false && !patch.shareArrivalStatus && !patch.shareSafeReturnStatus;
}

/**
 * One UPDATE that finds the row only while no later change is on it, so the order holds between server processes too. A
 * choice to hide is never turned away: when something newer (or something of the same instant) is saved already, it is
 * written over that and leaves its time. Any other change is then not written.
 */
async function writeInOrder(
  db: SupabaseClient, tripId: string, userId: string, record: Record<string, unknown>, hides: boolean, arrivedAt: number,
): Promise<{ error: { message: string } | null; newer?: boolean }> {
  const { data, error } = await db.from("trip_crew_location_preferences").update(record)
    .eq("trip_id", tripId).eq("user_id", userId).lt("updated_at", new Date(arrivedAt).toISOString()).select("user_id");
  if (error || (data ?? []).length > 0) return { error };
  if (!hides) return { error: null, newer: true };
  // `updated_at: undefined` is not sent, so the newer time stays.
  const over = await db.from("trip_crew_location_preferences").update({ ...record, updated_at: undefined }).eq("trip_id", tripId).eq("user_id", userId).select("user_id");
  return { error: over.error ?? ((over.data ?? []).length > 0 ? null : { message: "the preferences row was not found" }) };
}

/**
 * Who has only the record of an ended trip (given back after an appeal) is not on the crew map and is shown nothing of
 * it: not through owning the trip either, and not when the trip is opened again. `ownerId` is the organizer who is on the
 * trip now. It is asked in getCrewMap itself, because every reader of the map comes through there.
 */
function whoHasOnlyTheRecord(seats: unknown, trip: unknown): { recordOnly: Set<string>; ownerId: string | null } {
  const recordOnly = new Set<string>(((seats as any[]) ?? []).filter(isOnlyTheRecord).map((row) => row.user_id));
  const ownerId: string | null = (trip as any)?.owner_id ?? null;
  return { recordOnly, ownerId: ownerId !== null && recordOnly.has(ownerId) ? null : ownerId };
}
