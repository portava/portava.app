/**
 * LayoverPrivacyGuard
 *
 * Spec: docs/specs/Portava_Layover_Development_Architecture_Spec_v3.txt
 *   §14   "Aggregate presence should be the default; identity and precise
 *          location are progressively disclosed only with user consent."
 *          The L0..L4 ladder (census L127, L128, L130, L131, L132).
 *   §17   Privacy, permissions and data lifecycle (census L158, L166).
 *   §17.1 "Precise crew sharing: separate explicit control, off by default."
 *
 * ── WHAT THIS HEADER USED TO CLAIM, AND WHY IT WAS FALSE ────────────────────
 * It said this module "Enforces Ghost Mode, location mode settings, and meetup
 * privacy rules". Measured 2026-09-08: `isSharingAllowed` and
 * `sanitizeNearbyTraveler` were referenced ONLY from `src/test/airport.test.ts`.
 * The live presence path — `cityPresence` in `routes/airport.ts`, reached from
 * `GET /:id/presence` and from `/overview` — consulted `share_city_status` and
 * nothing else. A traveller who had set `location_mode: "off"`, or paused
 * sharing, or turned ghost mode on for the trip, was still PUBLISHED to every
 * other opted-in traveller in the city, and still shown the others. The
 * settings were stored correctly and then ignored — the same defect class
 * `LocationPermissionService` fixed for Pulse and Discovery in #442.
 *
 * ── THE FAIL-CLOSED RULE THAT GOVERNS EVERY READ BELOW ──────────────────────
 * supabase-js RESOLVES on a database error. `const { data } = await …` with an
 * unbound `error` therefore reads an UNREADABLE preference row as an ABSENT
 * one, and for a sharing gate the shipped default for "absent" is CONSENT.
 * Every read in this file binds `error` and answers a failure with the CLOSED
 * value — not published, not shown, `degraded: true` so the caller can say so.
 * `loadPreferences` (services/location/LocationPermissionService) already does
 * this for `location_preferences`; the ghost-mode read here does it for
 * `trip_crew_location_preferences`.
 *
 * That table's other reader, `TripCrewLocationService.getCrewPreferences`, had
 * the same defect and it is now FIXED: it binds `error` and throws, so an
 * unreadable row no longer reads as "ghost mode off" on the user's own privacy
 * screen. This note is kept rather than deleted because the finding is what
 * made the fix findable.
 *
 * Also: strips exact GPS from all layover outputs; nearby travellers are shown
 * as approximate city/zone only; meetup location is hidden until accepted.
 */

export interface RawRecommendation {
  id?: string;
  recType: string;
  title: string;
  description?: string | null;
  safetyRating: string;
  /** Null when nobody measured the landside leg (census L293). */
  travelTimeMin: number | null;
  /** Provenance of travelTimeMin. Absent = not measured (travelTimeSourceFor). */
  travelTimeSource?: TravelTimeSource | null;
  /** Null when nobody stated a duration. */
  activityTimeMin: number | null;
  returnBufferMin: number;
  hardReturnTime?: Date | string | null;
  warningReason?: string | null;
  insideAirport: boolean;
  locationLabel?: string | null;
  city?: string | null;
  neighborhood?: string | null;
  // Raw coords — NEVER forwarded to client
  lat?: number | null;
  lng?: number | null;
  planItemId?: string | null;
  placeId?: string | null;
  // Meetup: exact location hidden until accepted
  meetupAccepted?: boolean;
  sortOrder?: number;
}

export interface SafeRecommendation {
  id?: string;
  recType: string;
  title: string;
  description: string | null;
  safetyRating: string;
  safetyLabel: string;
  /**
   * One-way minutes to the place, or NULL when nobody has measured the journey
   * (census L293). `null` is not 0 and must never be rendered as one: it is the
   * value every landside card on this tree carries, because the only configured
   * travel-time provider is `noRoutedProvider`. A client shows "travel time
   * unknown", not "0m away".
   */
  travelTimeMin: number | null;
  /**
   * How travelTimeMin was obtained. "unmeasured" means there is no figure at
   * all; "category_default" means a per-category constant, not a route, and
   * survives only on rows written before L293 was closed. The client must not
   * present either as measured. Always populated; never "measured" on this
   * tree (no routed provider is configured).
   */
  travelTimeSource: TravelTimeSource;
  /** Minutes at the destination, or NULL when nobody stated a duration. */
  activityTimeMin: number | null;
  returnBufferMin: number;
  hardReturnTime: string | null;
  warningReason: string | null;
  insideAirport: boolean;
  // Safe location info — no coords
  locationLabel: string | null;
  city: string | null;
  neighborhood: string | null;
  // Meetup location hidden until accepted
  meetupLocationHidden: boolean;
  meetupLocationReveal: string | null;
  planItemId: string | null;
  placeId: string | null;
  sortOrder: number;
}

import {
  safetyLabel,
  travelTimeSourceFor,
  persistedTravelTimeSource,
  type TravelTimeSource,
} from "./LayoverSafetyEngine.js";

export function sanitizeRecommendation(rec: RawRecommendation): SafeRecommendation {
  const isMeetup = rec.recType === "meetup";
  // Hide exact meetup location until accepted
  const meetupLocationHidden = isMeetup && !rec.meetupAccepted;

  let hardReturnStr: string | null = null;
  if (rec.hardReturnTime) {
    try {
      hardReturnStr = new Date(rec.hardReturnTime).toISOString();
    } catch { hardReturnStr = null; }
  }

  return {
    id:                   rec.id,
    recType:              rec.recType,
    title:                rec.title,
    description:          rec.description   ?? null,
    safetyRating:         rec.safetyRating,
    safetyLabel:          safetyLabel(rec.safetyRating as any),
    travelTimeMin:        rec.travelTimeMin,
    // `travelTimeSourceFor` is still the fail-closed resolver for an explicit
    // source; what changed with census L293 is the DEFAULT it falls back to. It
    // used to be "category_default" for anything landside, which is now a claim
    // about a constant nothing produces. The fallback is the row's own facts
    // instead: a landside figure that is absent reads "unmeasured".
    travelTimeSource:     travelTimeSourceFor({
      insideAirport:    rec.insideAirport,
      travelTimeSource: rec.travelTimeSource ?? persistedTravelTimeSource(rec),
    }),
    activityTimeMin:      rec.activityTimeMin,
    returnBufferMin:      rec.returnBufferMin,
    hardReturnTime:       hardReturnStr,
    warningReason:        rec.warningReason  ?? null,
    insideAirport:        rec.insideAirport,
    locationLabel:        meetupLocationHidden ? null : (rec.locationLabel ?? null),
    city:                 rec.city           ?? null,
    neighborhood:         meetupLocationHidden ? null : (rec.neighborhood ?? null),
    meetupLocationHidden,
    meetupLocationReveal: meetupLocationHidden
      ? "Exact meetup location revealed after invite is accepted."
      : null,
    planItemId:           rec.planItemId ?? null,
    placeId:              rec.placeId    ?? null,
    sortOrder:            rec.sortOrder  ?? 0,
  };
}

/** Strip GPS from Compass answers — replace any coordinate-like patterns. */
export function sanitizeCompassAnswer(text: string): string {
  // Remove patterns like (12.345, 67.890) or coordinates mentioned literally
  return text
    .replace(/\(?\s*-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}\s*\)?/g, "[location hidden]")
    .replace(/\b-?\d{1,3}\.\d{4,}\b/g, "[coords hidden]");
}

/** Sanitize nearby traveler — return only city/zone, never exact coords. */
export function sanitizeNearbyTraveler(traveler: {
  userId: string;
  username?: string | null;
  avatarUrl?: string | null;
  city?: string | null;
  country?: string | null;
  // strip anything more precise
  lat?: number | null;
  lng?: number | null;
  neighborhood?: string | null;
}): {
  userId: string;
  username: string | null;
  avatarUrl: string | null;
  approximateLocation: string | null;
} {
  const parts = [traveler.city, traveler.country].filter(Boolean);
  return {
    userId:              traveler.userId,
    username:            traveler.username  ?? null,
    avatarUrl:           traveler.avatarUrl ?? null,
    approximateLocation: parts.length > 0 ? parts.join(", ") : null,
  };
}

export type SeenBy = "strangers" | "chosen"; /** Check if GPS sharing context is safe to include (ghost mode / location off). */
export function isSharingAllowed(opts: {
  locationMode: string;
  sharingPaused: boolean;
  ghostMode?: boolean; /** Who sees it: everybody (as when nothing is said), or people this person joined or chose. */ seenBy?: SeenBy;
}): boolean {
  if (opts.sharingPaused || (opts.locationMode === "trusted_circle_live" && opts.seenBy !== "chosen")) return false;
  if (opts.ghostMode) return false;
  if (opts.locationMode === "off") return false;
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// §14 presence ladder and §17 sharing gate
// ─────────────────────────────────────────────────────────────────────────────

import type { SupabaseClient } from "@supabase/supabase-js";
import { logger as rootLogger } from "../../lib/logger.js"; import { withPrivateCopy } from "../../lib/locationPrivateCopy.js";
import { loadPreferences } from "../location/LocationPermissionService.js"; import { readValue, readDegraded, matchRead, readDisclosure, type LayoverRead } from "../layover/layoverRead.js";

const privacyLogger = rootLogger.child({ service: "LayoverPrivacyGuard" });

/**
 * Spec §14 visibility levels, weakest disclosure first.
 *
 *   L0_AGGREGATE            "14 travelers connecting here" — a count, nothing else.
 *   L1_INTENT               "5 open to food" — an opt-in intent bucket, still no identity.
 *   L2_DISCOVERY            profiles visible under policy.
 *   L3_CREW                 a formed crew: shared thread / meeting point.
 *   L4_TEMPORARY_LOCATION   explicit, scoped, auto-expiring precise location.
 *
 * Ordered, because "the highest level this viewer may see" has to be a single
 * comparable value; `presenceLevelAtMost` is the only way to compare them, so a
 * caller cannot accidentally compare the strings.
 */
export const PRESENCE_LEVELS = [
  "L0_AGGREGATE",
  "L1_INTENT",
  "L2_DISCOVERY",
  "L3_CREW",
  "L4_TEMPORARY_LOCATION",
] as const;
export type PresenceLevel = (typeof PRESENCE_LEVELS)[number];

export function presenceLevelRank(level: PresenceLevel): number {
  return PRESENCE_LEVELS.indexOf(level);
}

/** Is `level` no more disclosing than `ceiling`? */
export function presenceLevelAtMost(level: PresenceLevel, ceiling: PresenceLevel): boolean {
  return presenceLevelRank(level) <= presenceLevelRank(ceiling);
}

/**
 * Why a sharing gate refused. Every value is a fact about the traveller's own
 * stored settings except `preferences_unreadable` / `ghost_mode_unreadable`,
 * which are facts about this server's ability to read them — kept separate so a
 * caller never tells a traveller "you turned this off" when it does not know.
 */
export type SharingDenialReason =
  | "sharing_paused"
  | "location_mode_off" | "trusted_circle_only"
  | "ghost_mode"
  | "preferences_unreadable"
  | "ghost_mode_unreadable";

export interface SharingGateResult {
  /** May this traveller's layover presence be published, and may they see others? */
  allowed: boolean;
  reasons: SharingDenialReason[];
  /** TRUE when at least one input is the CLOSED fallback, not the stored value. */
  degraded: boolean;
  locationMode: string;
  sharingPaused: boolean;
  ghostMode: boolean;
}

/**
 * Ghost mode for the trip this layover belongs to, read FAIL-CLOSED.
 *
 * No global ghost-mode store exists on this tree: `user_location_privacy` is
 * the pre-0032 name of `location_preferences` and has no reader or writer, and
 * `location_preferences` has no ghost column. The only real ghost-mode switch a
 * traveller can throw is per-trip (`trip_crew_location_preferences.
 * ghost_mode_enabled`, written by `PATCH /trips/:id/crew-location/preferences`).
 * A layover with no `trip_id` therefore has no ghost-mode input at all, and this
 * returns `false` WITHOUT reading — absence of a switch is not a switch set to
 * off, and inventing a global one would be fabricating a setting.
 *
 * A read that FAILS is DEGRADED, with `true` as its fallback: closed means "hidden" (census L294: a `LayoverRead`, so no caller can take that `true` as read).
 */
export async function readTripGhostMode(
  db: SupabaseClient,
  tripId: string | null | undefined,
  userId: string,
): Promise<LayoverRead<boolean>> {
  if (!tripId) return readValue(false);
  const { data, error } = await db
    .from("trip_crew_location_preferences")
    .select("ghost_mode_enabled")
    .eq("trip_id", tripId)
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    privacyLogger.warn(
      { code: error.code, degraded: true }, "trip_crew_location_preferences unreadable — ghost mode assumed ON (closed); this traveller is not published",
    );
    return readDegraded(true, ["ghost_mode_unreadable"]);
  }
  return readValue(Boolean((data as any)?.ghost_mode_enabled));
}

/**
 * The §17 gate: may this traveller's layover be shared, in either direction?
 *
 * Combines the two stores that actually hold the traveller's choices:
 *   `location_preferences`               (location_mode, sharing_paused)
 *   `trip_crew_location_preferences`     (ghost_mode_enabled, per trip)
 * and folds them through `isSharingAllowed`, which is the primitive this
 * module has exported all along and which — until now — nothing live called.
 *
 * The session's own `share_city_status` is NOT read here: it is a separate,
 * per-session opt-in and the caller composes the two (`disclosePresence`). One
 * off switch is enough to deny; requiring the gate to know about the session
 * would make it impossible to explain WHICH switch refused.
 */
export async function evaluateSharingGate(
  db: SupabaseClient,
  ctx: { userId: string; tripId?: string | null; seenBy?: SeenBy },
): Promise<LayoverRead<Omit<SharingGateResult, "degraded">>> {
  try { const [prefs, ghost] = await Promise.all([
    loadPreferences(db, ctx.userId),
    readTripGhostMode(db, ctx.tripId ?? null, ctx.userId),
  ]);
  const ghostMode = matchRead(ghost, { read: (on) => on, degraded: (closed) => closed }); // the closed fallback, taken knowingly: ghost_mode_unreadable is reported below
  const allowed = isSharingAllowed({
    locationMode: prefs.locationMode,
    sharingPaused: prefs.sharingPaused,
    ghostMode, seenBy: ctx.seenBy,
  });

  const reasons: SharingDenialReason[] = [];
  if (prefs.sharingPaused) reasons.push("sharing_paused");
  if (prefs.locationMode === "off") reasons.push("location_mode_off"); else if (prefs.locationMode === "trusted_circle_live" && ctx.seenBy !== "chosen") reasons.push("trusted_circle_only");
  if (ghostMode) reasons.push("ghost_mode");
  if (prefs.degraded) reasons.push("preferences_unreadable");
  if (ghost.kind === "degraded") reasons.push("ghost_mode_unreadable");

  const result = {
    allowed: allowed && !prefs.degraded && ghost.kind === "read",
    reasons,
    // Read confidence is carried by the discriminated union, never beside an apparent measured value.
    locationMode: prefs.locationMode,
    sharingPaused: prefs.sharingPaused,
    ghostMode,
  }; const degraded = prefs.degraded || ghost.kind === "degraded"; if (degraded) { const failures = reasons.filter((r) => r === "preferences_unreadable" || r === "ghost_mode_unreadable") as [SharingDenialReason, ...SharingDenialReason[]]; privacyLogger.warn({ operation: "evaluateSharingGate", reasons: failures }, "sharing gate inputs unreadable; sharing refused"); return readDegraded(result, failures); } return readValue(result); } catch (err) { privacyLogger.warn({ operation: "evaluateSharingGate", reason: "sharing_gate_read_threw" }, "sharing gate read threw; sharing refused"); return readDegraded({ allowed: false, reasons: ["preferences_unreadable", "ghost_mode_unreadable"], locationMode: "off", sharingPaused: true, ghostMode: true }, ["sharing_gate_read_threw"]); }
}

/**
 * Of these candidate travellers, which have consented to being published?
 *
 * `cityPresence` selects other people's sessions by `share_city_status`, which
 * is a per-session flag. It is NOT their location-privacy setting, and until
 * this function existed nothing consulted that setting on the publish side: a
 * traveller who paused sharing, or set location off, was still counted and
 * still named to strangers because a session row somewhere said `true`.
 *
 * ONE query, not N: `location_preferences` is read for the whole candidate set
 * at once. A user with NO row has made no choice and the shipped default
 * (`city_only`, not paused) applies — that is `loadPreferences`' own rule and
 * it is deliberately preserved here, because treating "never opened settings"
 * as a refusal would empty the feature for almost everyone.
 *
 * An UNREADABLE `location_preferences` is DEGRADED (census L294), its fallback denying the whole set. That is the only
 * safe answer: the alternative is publishing people whose opt-out this server
 * could not see.
 *
 * Ghost mode is not consulted here. It is per-trip, the candidate sessions'
 * trip ids are not in hand, and a per-candidate trip read would be the N+1
 * this function exists to avoid — see `evaluateSharingGate` for the viewer's
 * own ghost state, which IS checked, and OWNER note below.
 */
export async function publishableUserIds(
  db: SupabaseClient,
  userIds: string[], seenBy: SeenBy = "strangers",
): Promise<LayoverRead<{ allowed: string[]; denied: string[] }>> {
  if (userIds.length === 0) return readValue({ allowed: [], denied: [] });
  const { data, error } = await withPrivateCopy(db, userIds, db
    .from("location_preferences")
    .select("user_id, location_mode, sharing_paused")
    .in("user_id", userIds));
  if (error || !data) { // supabase-js makes an empty 404 "no error" without data: that is not "no choice made"
    privacyLogger.error(
      { candidates: userIds.length },
      "location_preferences unreadable — no traveller is published; a failed read is not consent",
    );
    return readDegraded({ allowed: [], denied: [...userIds] }, ["sharing_preferences_unreadable"]);
  }

  const byUser = new Map<string, { location_mode?: string; sharing_paused?: boolean }>();
  for (const row of data as any[]) byUser.set(row.user_id, row);

  const allowed: string[] = [];
  const denied: string[] = [];
  for (const id of userIds) {
    const row = byUser.get(id);
    // No row = never touched the settings screen = shipped default, which is
    // `city_only` and not paused. A successful read that found nothing is a
    // real answer, not a degradation (LocationPermissionService, DEFAULT_PREFS).
    const ok = isSharingAllowed({
      locationMode: row?.location_mode ?? "city_only",
      sharingPaused: Boolean(row?.sharing_paused), seenBy,
    });
    (ok ? allowed : denied).push(id);
  }
  return readValue({ allowed, denied });
}

export interface PresenceTraveler {
  id: string;
  handle: string | null;
  name: string | null;
  avatarUrl: string | null;
}

/**
 * D-PRESENCE-K-4 (lead ruling 2026-10-08): why a presence count is not a number.
 *   roster_visible  the viewer is shown people by name — the L2 roster itself,
 *                   or (ladder ON) a crew card / trip crew / buddy roster for the
 *                   city — and a count beside a roster is withheld whole;
 *   below_k         the city's hourly count is under k (zero included);
 *   unreadable      the count's own reads failed (`degraded` says which).
 */
export type PresenceCountWithheld = "roster_visible" | "below_k" | "unreadable";

/** k for every presence count — the same k as `PRESENCE_INTENT_MIN_K` (D-PRESENCE-K); a test pins the two equal. */
export const PRESENCE_COUNT_MIN_K = 5;

export interface PresenceDisclosure {
  /** The highest level actually served by this response. */
  level: PresenceLevel;
  sharing: boolean;
  /**
   * D-PRESENCE-K-4: a number only on the aggregate rung and only at or above k
   * (the hourly, viewer-invariant snapshot the caller computed); `null` when
   * withheld (`countWithheld` says why). `0` only on a refusal, where nothing
   * about the city was read.
   */
  count: number | null;
  countWithheld: PresenceCountWithheld | null;
  travelers: PresenceTraveler[];
  /** Empty when nothing was withheld. */
  withheld: SharingDenialReason[];
  degraded: boolean;
  /**
   * WHY the answer is degraded, named. census L294/C2 asks for "structured
   * logging AND degraded confidence": a boolean says the count is not a
   * measurement, and these say which read failed to make it one. Empty
   * whenever `degraded` is false.
   */
  degradedReasons: string[];
}

/**
 * §14 progressive disclosure, applied to one presence answer.
 *
 * Three outcomes, and the middle one is the requirement the census scored W:
 *
 *   GATE REFUSES or the session has not opted in
 *       → L0, `sharing: false`, count 0, no travellers. Byte-identical in
 *         shape to what `GET /:id/presence` already returns for a
 *         non-opted-in session, so no client learns a new shape.
 *   GATE ALLOWS and the ladder is ON
 *       → L0: the count, and NOTHING else. This is the spec's "aggregate
 *         presence should be the default". D-PRESENCE-K-4: the count is the
 *         caller's K-3 count (hourly snapshot of the viewer-invariant city
 *         population, withheld beside a roster) and k is applied HERE again,
 *         so a raw count handed in by mistake is still never under k.
 *   GATE ALLOWS and the ladder is OFF
 *       → L2: up to six profiles. D-PRESENCE-K-4 / D-PRESENCE-K rule 2: no
 *         count beside a roster, so the count is withheld (`roster_visible`);
 *         the profiles are the shipped behaviour, unchanged.
 *
 * WHY THE LADDER IS BEHIND A FLAG AND THE GATE IS NOT. The gate applies the
 * traveller's OWN stored setting, which was being ignored — a defect, fixed
 * the way #442 fixed the identical one for Pulse. The ladder changes what the
 * product shows to a traveller who consented to everything it asks about, which
 * on this surface is only ever done behind a flag seeded FALSE
 * (`layover_presence_ladder_enabled`, migration 2740).
 */
export function disclosePresence(input: {
  gate: SharingGateResult;
  sessionOptedIn: boolean;
  ladderEnabled: boolean;
  /** The aggregate rung's count as `presenceCountForViewer` disclosed it: >= k, or null (withheld). Ignored on L2. */
  count: number | null;
  /** Why `count` is null; absent with a null count reads as `below_k`. */
  countWithheld?: PresenceCountWithheld | null;
  travelers: PresenceTraveler[];
  /**
   * census L294/C2. The PRESENCE READ's own degradation, as `cityPresence`
   * reports it. Before this, `degraded` was fed by the sharing GATE alone, so
   * an unreadable `layover_sessions` served `count: 0` with `degraded: false`
   * — "nobody else is here", stated from a read that never happened.
   *
   * OPTIONAL, and its absence degrades nothing: a caller that does not report a
   * read gets exactly the disclosure it got before.
   */
  presenceRead?: { degraded: boolean; reasons: string[] };
}): PresenceDisclosure {
  const { gate, sessionOptedIn, ladderEnabled } = input;
  const read = input.presenceRead ?? { degraded: false, reasons: [] as string[] };
  const degraded = gate.degraded || read.degraded;
  const degradedReasons = [...read.reasons];
  if (!gate.allowed || !sessionOptedIn) {
    return {
      level: "L0_AGGREGATE",
      sharing: false,
      count: 0,
      countWithheld: null,
      travelers: [],
      withheld: gate.allowed ? [] : [...gate.reasons],
      degraded,
      degradedReasons,
    };
  }
  if (ladderEnabled) {
    const n = typeof input.count === "number" && Number.isInteger(input.count) && input.count >= PRESENCE_COUNT_MIN_K ? input.count : null;
    return {
      level: "L0_AGGREGATE",
      sharing: true,
      count: n,
      countWithheld: n !== null ? null : (input.countWithheld ?? "below_k"),
      travelers: [],
      withheld: [],
      degraded,
      degradedReasons,
    };
  }
  return {
    level: "L2_DISCOVERY",
    sharing: true,
    count: null,
    countWithheld: "roster_visible",
    travelers: input.travelers,
    withheld: [],
    degraded,
    degradedReasons,
  };
}

/** Translate a typed sharing read for the existing wire/policy contract; degraded data is always closed. */
export function discloseSharingGate(read: LayoverRead<Omit<SharingGateResult, "degraded">>): SharingGateResult {
  return matchRead<Omit<SharingGateResult, "degraded">, SharingGateResult>(read, {
    read: (value) => ({ ...value, degraded: false }),
    degraded: (fallback) => ({ ...fallback, allowed: false, degraded: true }),
  });
}

/**
 * census-layover §85 (lifecycle audit, 2026-10-24, A5): a traveller is NAMED or LOCATED to another person only while
 * their account is in good standing. The doors that publish a person (crew cards, offered crews, the mutual roster,
 * presence-roster cards, crew location shares) call `publishableInGoodStanding`, or `withAccountStanding` on the cards
 * they show. Counts and notice RECIPIENTS do not: a count names nobody, and a recipient is not published to anyone
 * (an account that is not in good standing cannot sign in to read a notice; requireUser refuses it).
 * Standing is the platform's allow-list (lib/circleLocationsRead, lib/mapTravelers): `profiles.account_status ===
 * 'active'`, AND no in-force `user_account_states` ban or suspension (lib/accountStateGate, the canonical moderation
 * record; requireUser refuses such a CALLER, but nothing stopped others seeing them). Deactivated, pending deletion,
 * deleted, banned, suspended, or no profile row: withheld. An unreadable standing withholds the whole set (degraded),
 * exactly as an unreadable `location_preferences` does: a failed read is not good standing.
 */
export async function publishableInGoodStanding(db: SupabaseClient, userIds: string[], seenBy: SeenBy = "strangers"): Promise<LayoverRead<{ allowed: string[]; denied: string[] }>> {
  const consent = await publishableUserIds(db, userIds, seenBy);
  if (consent.kind === "degraded") return consent;
  return withAccountStanding(db, consent.value.allowed, consent.value.denied);
}

export async function withAccountStanding(db: SupabaseClient, allowed: string[], denied: string[]): Promise<LayoverRead<{ allowed: string[]; denied: string[] }>> {
  if (allowed.length === 0) return readValue({ allowed, denied });
  const { data, error } = await db.from("profiles").select("id, account_status, user_account_states!user_account_states_user_id_fkey(state, expires_at)").in("id", allowed); // = `id, ${ACCOUNT_STATE_GATE_SELECT}`, spelled out so check:write-path-columns can read it (pinned in layoverStandingDoors.test.ts)
  if (error || !Array.isArray(data)) {
    privacyLogger.error({ candidates: allowed.length }, "account standing unreadable — no traveller is published; a failed read is not good standing");
    return readDegraded({ allowed: [], denied: [...denied, ...allowed] }, ["account_standing_unreadable"]);
  }
  const nowMs = Date.now();
  const good = new Set<string>();
  for (const row of data as any[]) {
    // The embed is required where PostgREST answers (a missing one is a shape we cannot read, so not standing); a
    // test double that does not model embeds answers "no moderation rows", exactly as lib/accountStateGate reads it.
    const embedded = row?.user_account_states === undefined && !isPostgrestBackedClient(db) ? [] : row?.user_account_states;
    if (!Array.isArray(embedded)) continue;
    if ((row.account_status ?? "active") !== "active") continue;
    if (pickRestriction(embedded, nowMs).kind !== "none") continue;
    good.add(String(row.id));
  }
  return readValue({ allowed: allowed.filter((id) => good.has(id)), denied: [...denied, ...allowed.filter((id) => !good.has(id))] });
}
import { ACCOUNT_STATE_GATE_SELECT, pickRestriction } from "../../lib/accountStateGate.js"; import { isPostgrestBackedClient } from "../../lib/supabase.js"; // census-layover §85; at the foot so no cited line moves
