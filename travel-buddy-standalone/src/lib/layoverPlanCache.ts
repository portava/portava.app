/**
 * layoverPlanCache — census §16 L151 and §20 L233, the CLIENT half.
 *
 * ── WHY A SECOND CACHE AND NOT A BIGGER FIRST ONE ────────────────────────────
 * `components/layover/layoverDeadlineCache.ts` states in its own header what it
 * refuses to store: *"Only the deadline and its certification instants. Not the
 * plan, not the map, not the envelope … §16 gives each of those its own row
 * (L151-L155) and each is a separate decision about what may be shown from a
 * cache; bundling them behind this one would close those rows by accident
 * rather than by argument."*
 *
 * This is two of those decisions, made deliberately and separately:
 *
 *   L151 (map — cache airport + selected route/area). The AIRPORT is cached:
 *        code, name, city, timezone and coordinate, straight off the bundle.
 *        The AREA is cached as the certified envelope's two radii. NO ROUTE is
 *        cached, because there is no routed provider on this tree
 *        (`route: unavailable("no_routing_provider")`) — a cache cannot store a
 *        thing that was never produced, and inventing a line between two points
 *        offline would be the §13 defect with the network off.
 *
 *   L233 (offline after leaving — the cached return plan stays visible with a
 *        stale indicator). The STOPS are cached, in the server's own bundle
 *        shape, so a traveller who lost signal in the city still has the plan
 *        they left with.
 *
 *   L156 (local conservative fallback only if deterministic inputs suffice).
 *        The certified WINDOW and the flight times it was certified against are
 *        cached, because they are exactly the inputs
 *        `components/layover/layoverLocalReplan.localReplan` needs — and that
 *        rule can only ever be asked offline, where nothing else can supply
 *        them. Until this, that module had no caller at all.
 *
 * ── THE BOUND IS THE SERVER'S AND IS NEVER RENEWED ───────────────────────────
 * `certifiedAt` and `staleAfter` are copied verbatim and are never extended,
 * refreshed or recomputed at write time. A cache that renewed the bound as it
 * wrote would turn an hour-old plan into a current one — the single failure
 * §16 exists to prevent — and the suite pins it byte-for-byte.
 *
 * Freshness is decided by ONE rule, `layoverReturnFacts.bundleFreshness`, the
 * same one a live bundle goes through. There is deliberately no second, gentler
 * offline rule here: that is how a cache ends up presenting an old answer as a
 * current one.
 *
 * ── WHAT IS STILL NOT CACHED, AND WHY ────────────────────────────────────────
 *   L152 route         no routing provider exists to cache from.
 *   (L153 flight/gate  CACHED since 2026-10-20 when an observation was recorded
 *                      — see `normaliseFlightStatus`; the traveller's typed
 *                      schedule alone is still not one and is never cached as one.)
 *   (L154 crew point   CACHED since census-layover §48 — see
 *                      `CachedLayoverPlan.crewMeetingPoint`.)
 *   L155 phrases       `no_phrase_catalogue` — there is nothing to cache.
 * Each of those is a server-side absence, not a client decision, and none is
 * papered over here.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { LayoverOfflineBundle, LayoverOfflineFlightStatus, LayoverPhraseSet, LayoverSafeEnvelope, OfflineCapability } from '../services/layover.ts';

/**
 * Bumped whenever the stored SHAPE changes. A record written by another version
 * is discarded whole rather than read field-by-field: once it is JSON, a field
 * that moved is indistinguishable from a field that was never there.
 */
export const CACHED_PLAN_VERSION = 2;

const KEY_PREFIX = 'layover.plan.v1';

/** Per-session, because a plan belongs to one layover. Exported for the suite. */
export function cachedPlanKey(sessionId: string): string {
  return `${KEY_PREFIX}:${sessionId}`;
}

export interface CachedPlanStop {
  title: string;
  durationMin: number;
  travelMin: number;
  insideAirport: boolean;
}

/**
 * L151's AREA, and only the parts that can be rendered without a basemap.
 *
 * `certifiedInward` is NOT stored, because it is a constant `false` and storing
 * it invites a reader to branch on it. The rendering rule it encodes is carried
 * by the surface instead: being inside the disc is not a certification that
 * anything fits, and no offline surface may say otherwise.
 */
export interface CachedPlanEnvelope {
  /** Metres. Outside this, nothing fits at any speed. */
  radiusMetres: number;
  /** The contracted planning edge after the confidence haircut. */
  plannedRadiusMetres: number;
  /** The certified window the radii were cut from. */
  usableMinutes: number;
  maxOneWayMinutes: number;
}

/**
 * The schedule the bundle was certified against, and the certified window.
 *
 * Stored for ONE caller: `layoverLocalReplan.localReplan`, §16 L156's "local
 * conservative fallback only if deterministic inputs suffice". Those inputs are
 * the certified usable minutes and the flight times the certification assumed;
 * without them the rule cannot be asked offline, which is the only place it is
 * ever meant to be asked.
 */
export interface CachedPlanSchedule {
  /** The certified §7 window, in minutes. */
  usableMinutes: number;
  departureTime: string;
  boardingTime: string | null;
}

export interface CachedLayoverPlan { abortReturnRoute?: AbortReturnRoute | null; routedMap?: RoutedMapData | null; /** §16 L153 — the onward flight's last recorded values as the bundle answered them; `null`/absent = no answer saved (ADDITIVE, no version bump). */ flightStatus?: OfflineCapability<LayoverOfflineFlightStatus> | null;
  sessionId: string;
  /** The server's own bundle-shape version, carried so support can read it. */
  bundleVersion: string;
  certifiedAt: string;
  staleAfter: string;
  airport: { topologyGeometry?: import('./layoverAirportGeometry.ts').AirportTopologyGeometry | null;
    iataCode: string;
    name: string;
    city: string;
    timezone: string;
    lat: number | null;
    lng: number | null;
  };
  /** The plan as the server certified it. `[]` is a real answer. */
  stops: CachedPlanStop[];
  /** `null` for an airport with no usable coordinate — never a zero disc. */
  envelope: CachedPlanEnvelope | null;
  /** `null` when the overview did not state one; the replan rule then refuses. */
  schedule: CachedPlanSchedule | null;
  /**
   * §16 L154 — the traveller's own crew meeting point as the bundle answered
   * it: the label, or the server's reason there is none (`crew_unreadable` is a
   * failed read and stays one). `null` = this record holds no answer at all —
   * a record written before the field existed, which is still served whole.
   * ADDITIVE, so `CACHED_PLAN_VERSION` is not bumped: an older record lacking
   * it reads as the true "nothing is saved", and discarding the rest of an
   * offline traveller's plan for a field it never had would be worse.
   */
  crewMeetingPoint: OfflineCapability<string> | null;
  /**
   * §16 L155 — the return phrases as the bundle answered them, or why there are
   * none. `null` = this record holds no answer (written before the field
   * existed). ADDITIVE, like `crewMeetingPoint`: CACHED_PLAN_VERSION is not bumped.
   */
  translationPhrases: OfflineCapability<LayoverPhraseSet> | null;
  /** DEVICE instant of the write. For support only — never a freshness input. */
  cachedAt: string;
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.length > 0;
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

/**
 * L154 — a crew meeting point as stored. A blank label is NO label (the same
 * rule `describeCrewMeetingPoint` applies), and anything that is not the
 * capability's shape is no answer rather than a guessed one.
 */
function normaliseCrewPoint(raw: unknown): OfflineCapability<string> | null {
  if (!raw || typeof raw !== 'object') return null;
  const cap = raw as Record<string, unknown>;
  const label = typeof cap.value === 'string' ? cap.value.trim() : '';
  if (cap.available === true && label) return { available: true, value: label, reason: null };
  const reason = isNonEmptyString(cap.reason) ? (cap.reason as OfflineCapability<string>['reason']) : null;
  return { available: false, value: null, reason };
}

/**
 * L155 — the phrase set as stored. Every phrase must carry both its local
 * sentence and its English; a set with a malformed phrase is dropped whole
 * rather than shown with a sentence missing.
 */
function normalisePhrases(raw: unknown): OfflineCapability<LayoverPhraseSet> | null {
  if (!raw || typeof raw !== 'object') return null;
  const cap = raw as Record<string, unknown>;
  const reason = isNonEmptyString(cap.reason) ? (cap.reason as OfflineCapability<LayoverPhraseSet>['reason']) : null;
  const v = cap.value as Record<string, unknown> | null | undefined;
  if (cap.available !== true || !v || typeof v !== 'object') return { available: false, value: null, reason };
  if (!isNonEmptyString(v.language) || !isNonEmptyString(v.languageName) || !Array.isArray(v.phrases) || v.phrases.length === 0) {
    return { available: false, value: null, reason };
  }
  const phrases: LayoverPhraseSet['phrases'] = [];
  for (const p of v.phrases as unknown[]) {
    const r = p as Record<string, unknown> | null;
    if (!r || !isNonEmptyString(r.key) || !isNonEmptyString(r.english) || !isNonEmptyString(r.local)) return { available: false, value: null, reason };
    phrases.push({ key: r.key, english: r.english, local: r.local, ...(isNonEmptyString(r.meaning) ? { meaning: r.meaning } : {}) });
  }
  return { available: true, value: { language: v.language, languageName: v.languageName, phrases, ...normalisePhraseOptions(v) }, reason: null };
}

function normaliseStops(raw: unknown): CachedPlanStop[] {
  if (!Array.isArray(raw)) return [];
  const out: CachedPlanStop[] = [];
  for (const s of raw) {
    if (!s || typeof s !== 'object') continue;
    const stop = s as Record<string, unknown>;
    if (!isNonEmptyString(stop.title)) continue;
    out.push({
      title: stop.title,
      durationMin: num(stop.durationMin),
      travelMin: num(stop.travelMin),
      insideAirport: stop.insideAirport === true,
    });
  }
  return out;
}

/**
 * Persist the plan and the certified area from a freshly-read overview.
 *
 * Returns whether anything was written. `false` has the same two causes, and
 * the same meaning, as in `cacheCertifiedDeadline`:
 *
 *   NO BUNDLE / NO INSTANTS   a response that said nothing about the plan is
 *                             not a new answer about it, so any existing record
 *                             is LEFT ALONE rather than cleared.
 *   STORAGE REFUSED           reported, never thrown: the caller is a render
 *                             path and a rejected write must not take the
 *                             screen down with it.
 *
 * The envelope is a SEPARATE argument rather than read off the bundle, because
 * the bundle's own `mapGeometry` is `unavailable("no_envelope_geometry")` — the
 * geometry lives on `overview.safeEnvelope`. Passing it explicitly keeps the
 * fact that they come from two different fields visible at the call site.
 */
export async function cacheCertifiedPlan(
  sessionId: string,
  bundle: LayoverOfflineBundle | null | undefined,
  envelope: LayoverSafeEnvelope | null | undefined,
  schedule?: CachedPlanSchedule | null, routedMap?: RoutedMapData | null,
): Promise<boolean> {
  if (!bundle) return false;
  if (!isNonEmptyString(bundle.certifiedAt) || !isNonEmptyString(bundle.staleAfter)) return false;
  const airport = bundle.airport;
  if (!airport || !isNonEmptyString(airport.iataCode)) return false;

  const record: CachedLayoverPlan & { v: number } = {
    v: CACHED_PLAN_VERSION,
    sessionId,
    bundleVersion: bundle.bundleVersion,
    // VERBATIM. See the header: the bound is the server's.
    certifiedAt: bundle.certifiedAt,
    staleAfter: bundle.staleAfter,
    airport: {
      iataCode: airport.iataCode,
      name: isNonEmptyString(airport.name) ? airport.name : airport.iataCode,
      city: isNonEmptyString(airport.city) ? airport.city : '',
      timezone: isNonEmptyString(airport.timezone) ? airport.timezone : 'UTC',
      lat: typeof airport.lat === 'number' ? airport.lat : null,
      lng: typeof airport.lng === 'number' ? airport.lng : null, topologyGeometry: airportTopologyOf(airport.topologyGeometry),
    },
    stops: normaliseStops(bundle.stops),
    envelope: envelope
      ? {
          radiusMetres: num(envelope.radiusMetres),
          plannedRadiusMetres: num(envelope.plannedRadiusMetres),
          usableMinutes: num(envelope.usableMinutes),
          maxOneWayMinutes: num(envelope.maxOneWayMinutes),
        }
      : null,
    schedule:
      schedule && isNonEmptyString(schedule.departureTime)
        ? {
            usableMinutes: num(schedule.usableMinutes),
            departureTime: schedule.departureTime,
            boardingTime: isNonEmptyString(schedule.boardingTime) ? schedule.boardingTime : null,
          }
        : null,
    crewMeetingPoint: normaliseCrewPoint(bundle.crewMeetingPoint),
    translationPhrases: normalisePhrases(bundle.translationPhrases), flightStatus: normaliseFlightStatus(bundle.flightStatus),
    cachedAt: new Date().toISOString(), routedMap: routedMapForStorage(routedMap === undefined ? (await readCachedPlan(sessionId))?.routedMap : routedMap), abortReturnRoute: await readCachedAbortReturnRoute(sessionId),
  };

  try {
    await AsyncStorage.setItem(cachedPlanKey(sessionId), JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

/**
 * The last certified plan this device wrote down for this session.
 *
 * `null` means NOTHING IS CACHED and must be rendered as that. Every failure —
 * unparseable bytes, an unknown version, another session's record, a storage
 * layer that throws — answers `null` rather than a partial record: a plan with
 * no provenance is the worst thing to put in front of someone deciding whether
 * they still have time to get back.
 */
export async function readCachedPlan(sessionId: string): Promise<CachedLayoverPlan | null> {
  let raw: string | null;
  try {
    raw = await AsyncStorage.getItem(cachedPlanKey(sessionId));
  } catch {
    return null;
  }
  if (!raw) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const rec = parsed as Record<string, unknown>;

  if (rec.v !== CACHED_PLAN_VERSION) return null;
  // One layover's plan shown on another is worse than showing none.
  if (rec.sessionId !== sessionId) return null;
  if (!isNonEmptyString(rec.certifiedAt) || !isNonEmptyString(rec.staleAfter)) return null;

  const airport = (rec.airport ?? null) as Record<string, unknown> | null;
  if (!airport || !isNonEmptyString(airport.iataCode)) return null;

  const env = (rec.envelope ?? null) as Record<string, unknown> | null;
  const sched = (rec.schedule ?? null) as Record<string, unknown> | null;

  return {
    sessionId,
    bundleVersion: typeof rec.bundleVersion === 'string' ? rec.bundleVersion : '',
    certifiedAt: rec.certifiedAt,
    staleAfter: rec.staleAfter,
    airport: {
      iataCode: airport.iataCode,
      name: isNonEmptyString(airport.name) ? airport.name : airport.iataCode,
      city: isNonEmptyString(airport.city) ? airport.city : '',
      timezone: isNonEmptyString(airport.timezone) ? airport.timezone : 'UTC',
      lat: typeof airport.lat === 'number' ? airport.lat : null,
      lng: typeof airport.lng === 'number' ? airport.lng : null, topologyGeometry: airportTopologyOf(airport.topologyGeometry),
    },
    stops: normaliseStops(rec.stops),
    envelope: env
      ? {
          radiusMetres: num(env.radiusMetres),
          plannedRadiusMetres: num(env.plannedRadiusMetres),
          usableMinutes: num(env.usableMinutes),
          maxOneWayMinutes: num(env.maxOneWayMinutes),
        }
      : null,
    schedule:
      sched && isNonEmptyString(sched.departureTime)
        ? {
            usableMinutes: num(sched.usableMinutes),
            departureTime: sched.departureTime,
            boardingTime: isNonEmptyString(sched.boardingTime) ? sched.boardingTime : null,
          }
        : null,
    crewMeetingPoint: normaliseCrewPoint(rec.crewMeetingPoint),
    translationPhrases: normalisePhrases(rec.translationPhrases), flightStatus: normaliseFlightStatus(rec.flightStatus),
    cachedAt: isNonEmptyString(rec.cachedAt) ? rec.cachedAt : rec.certifiedAt, abortReturnRoute: await readCachedAbortReturnRoute(sessionId), routedMap: routedMapForStorage(rec.routedMap),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// §16 L154 — "Crew: cache meeting point; optional peer proximity if enabled"
// (LAYOVER 165, lane B2-CREW; appended so no cited line above moves)
// ─────────────────────────────────────────────────────────────────────────────
//
// The meeting point is cached with the plan (`crewMeetingPoint`, above). The PEER PROXIMITY half exists only when crew
// location sharing is on (3996 + `layover_crew_location_enabled`) and a crewmate is sharing: `GET /crew/location`
// then carries each live share with its proximity BUCKET and its server-cut end (`endsAt`: the share's own expiry, cut
// at the sharer's boarding and at the crew's end). This caches exactly that, and nothing more:
//
//   * a LABEL and a BUCKET per share — never a coordinate, never a ring: an exact or venue position is not written to
//     the device, so a lost phone holds no crewmate's position;
//   * each share's `endsAt`, VERBATIM — and the read drops every share whose end has passed, so an expired grant
//     VANISHES OFFLINE TOO (§14.1 "crew location sharing expires…"; §17 "session scoped; expire automatically");
//   * a server answer that the traveller is in no crew, or that the feature is off, CLEARS the cache: the server has
//     said there is nothing to keep.
// A failed read writes nothing and clears nothing: it is not an answer.
import type { CrewLocationRead, CrewProximity } from '../services/layoverCrewLocationContract.ts';

export const CACHED_CREW_PROXIMITY_VERSION = 1;
const CREW_PROXIMITY_PREFIX = 'layover.crewProximity.v1';
export function cachedCrewProximityKey(sessionId: string): string {
  return `${CREW_PROXIMITY_PREFIX}:${sessionId}`;
}

export interface CachedCrewShare {
  userId: string;
  /** Who, as the server named them (null when it withheld the name). */
  name: string | null;
  handle: string | null;
  label: string;
  proximity: CrewProximity | null;
  /** The server's end of this share. Past it, the share does not exist — online or off. */
  endsAt: string;
  /** The same end on this phone's clock, when the server said how much time was left: that clock may be wrong. */
  endsHere?: string;
}

/**
 * When a remembered share is over, on this phone's clock: at the earlier of its two ends. That clock may be corrected
 * after the write, so a share may leave too early but never stay past its end.
 */
export function cachedShareEndMs(share: { endsAt: string; endsHere?: string }): number {
  return Math.min(Date.parse(share.endsAt), Date.parse(share.endsHere ?? share.endsAt));
}

export interface CachedCrewProximity {
  sessionId: string;
  crewId: string;
  /** DEVICE instant of the write: "as of", never a freshness extension. */
  cachedAt: string;
  crewmates: CachedCrewShare[];
  /** Some share may still run but is not in `crewmates`, so an empty list does not mean that nobody shares. */
  someLeftOut?: true;
}

/**
 * The remembered shares without those that are over by either of their ends. One that is over by only one of them may
 * still run: this phone's clock is, or was, wrong.
 */
export function withoutOverShares(cached: CachedCrewProximity, nowMs: number): CachedCrewProximity {
  const over = cached.crewmates.filter((c) => !(cachedShareEndMs(c) > nowMs));
  const ended = (at: string) => Date.parse(at) <= nowMs;
  const unsure = over.some((c) => !ended(c.endsAt) || !ended(c.endsHere ?? c.endsAt));
  return { ...cached, crewmates: cached.crewmates.filter((c) => !over.includes(c)), ...(unsure ? { someLeftOut: true as const } : {}) };
}

const PROXIMITIES: readonly CrewProximity[] = ['together', 'close', 'same_area', 'far'];

/** Write what a successful crew-location read says. Returns whether storage changed. Never throws. */
export async function cacheCrewProximity(sessionId: string, read: CrewLocationRead, nowMs: number = Date.now()): Promise<boolean> {
  if (!read.ok) return false;
  try {
    if (!read.available || !read.inCrew) {
      await AsyncStorage.removeItem(cachedCrewProximityKey(sessionId));
      return true;
    }
    const crewmates: CachedCrewShare[] = read.crewmates
      .map((c) => ({ userId: c.userId, name: c.name, handle: c.handle, label: c.label, proximity: c.proximity, endsAt: c.endsAt,
        ...(c.secondsRemaining === undefined ? {} : { endsHere: new Date(nowMs + c.secondsRemaining * 1000).toISOString() }) }))
      .filter((c) => cachedShareEndMs(c) > nowMs);
    const record: CachedCrewProximity & { v: number } = {
      v: CACHED_CREW_PROXIMITY_VERSION, sessionId, crewId: read.crewId, cachedAt: new Date(nowMs).toISOString(), crewmates,
      ...(read.crewmatesWithheld || crewmates.length < read.crewmates.filter((c) => c.secondsRemaining !== 0).length ? { someLeftOut: true as const } : {}), // the server says that each of them runs
    };
    await AsyncStorage.setItem(cachedCrewProximityKey(sessionId), JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

/**
 * The cached crew proximity for this session with every EXPIRED share removed at `nowMs`; `null` when nothing is
 * cached or the record cannot be read whole. An empty `crewmates` is a real answer: every share has ended.
 */
export async function readCachedCrewProximity(sessionId: string, nowMs: number = Date.now()): Promise<CachedCrewProximity | null> {
  let raw: string | null;
  try { raw = await AsyncStorage.getItem(cachedCrewProximityKey(sessionId)); } catch { return null; }
  if (!raw) return null;
  let rec: Record<string, unknown>;
  try { const p = JSON.parse(raw); if (!p || typeof p !== 'object') return null; rec = p as Record<string, unknown>; } catch { return null; }
  if (rec.v !== CACHED_CREW_PROXIMITY_VERSION || rec.sessionId !== sessionId || !isNonEmptyString(rec.crewId) || !Array.isArray(rec.crewmates)) return null;
  const crewmates: CachedCrewShare[] = [];
  for (const c of rec.crewmates as unknown[]) {
    const s = c as Record<string, unknown> | null;
    if (!s || !isNonEmptyString(s.userId) || !isNonEmptyString(s.label) || !isNonEmptyString(s.endsAt)) continue;
    const end = { endsAt: s.endsAt, ...(isNonEmptyString(s.endsHere) ? { endsHere: s.endsHere } : {}) };
    crewmates.push({
      userId: s.userId, label: s.label, ...end,
      name: isNonEmptyString(s.name) ? s.name : null,
      handle: isNonEmptyString(s.handle) ? s.handle : null,
      proximity: PROXIMITIES.includes(s.proximity as CrewProximity) ? (s.proximity as CrewProximity) : null,
    });
  }
  // EXPIRED: gone offline as online
  return withoutOverShares({ sessionId, crewId: rec.crewId, cachedAt: isNonEmptyString(rec.cachedAt) ? rec.cachedAt : '', crewmates, ...(rec.someLeftOut === true ? { someLeftOut: true as const } : {}) }, nowMs);
}

import type { AbortReturnRoute } from '../services/layover.ts';

/** The measured itinerary, with its original expiry. No position or device-generated travel time is stored. */
export function normaliseAbortReturnRoute(raw: unknown): AbortReturnRoute | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const instant = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));
  if ((r.mode !== 'walk' && r.mode !== 'drive') || !finite(r.minutes) || !finite(r.conservativeMinutes) || r.conservativeMinutes < r.minutes
    || !finite(r.independentRoutes) || !Number.isInteger(r.independentRoutes) || typeof r.canMeetDeadline !== 'boolean'
    || !instant(r.departAt) || !instant(r.hardReturnBy) || !instant(r.leaveBy) || !instant(r.expectedAirportReturnAt) || !instant(r.expiresAt)
    || !['HIGH', 'MEDIUM', 'LOW', 'INSUFFICIENT'].includes(String(r.confidence)) || !Array.isArray(r.conveyances)) return null;
  const conveyances: AbortReturnRoute['conveyances'] = [];
  for (const value of r.conveyances) {
    if (!value || typeof value !== 'object') return null;
    const leg = value as Record<string, unknown>;
    if (typeof leg.mode !== 'string' || !finite(leg.minutes) || typeof leg.interruptibility !== 'string'
      || (leg.endsAt !== null && typeof leg.endsAt !== 'string')) return null;
    conveyances.push({ mode: leg.mode, minutes: leg.minutes, interruptibility: leg.interruptibility, endsAt: leg.endsAt as string | null });
  }
  return { mode: r.mode, minutes: r.minutes, conservativeMinutes: r.conservativeMinutes, departAt: r.departAt,
    hardReturnBy: r.hardReturnBy, leaveBy: r.leaveBy, expectedAirportReturnAt: r.expectedAirportReturnAt,
    canMeetDeadline: r.canMeetDeadline, confidence: r.confidence as AbortReturnRoute['confidence'],
    expiresAt: r.expiresAt, independentRoutes: r.independentRoutes, conveyances };
}

export async function cacheAbortReturnRoute(sessionId: string, route: AbortReturnRoute | null): Promise<boolean> {
  try {
    await AsyncStorage.setItem(`layover.return-route.v1.${sessionId}`, JSON.stringify({ sessionId, route: normaliseAbortReturnRoute(route) }));
    return true;
  } catch { return false; }
}

import { routedMapForStorage, type RoutedMapData } from './layoverRoutedMap.ts'; import { airportTopologyOf } from './layoverAirportGeometry.ts';
/** Also survives an abort without a selected plan; no airport/stop metadata is invented to make a plan record. */
export async function readCachedAbortReturnRoute(sessionId: string): Promise<AbortReturnRoute | null> {
  try {
    const bytes = await AsyncStorage.getItem(`layover.return-route.v1.${sessionId}`);
    if (!bytes) return null;
    const value: unknown = JSON.parse(bytes);
    if (!value || typeof value !== 'object' || (value as Record<string, unknown>).sessionId !== sessionId) return null;
    return normaliseAbortReturnRoute((value as Record<string, unknown>).route);
  } catch { return null; }
}

function normalisePhraseOptions(v: Record<string, unknown>): Pick<LayoverPhraseSet, 'languageOptions' | 'reviewStatus'> {
  const languageOptions: NonNullable<LayoverPhraseSet['languageOptions']> = [];
  if (!Array.isArray(v.languageOptions) || v.languageOptions.length > 14) return {};
  const phrases = (raw: unknown): LayoverPhraseSet['phrases'] | null => {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) return null;
    const out: LayoverPhraseSet['phrases'] = [];
    for (const p of raw) { if (!p || !isNonEmptyString(p.key) || !isNonEmptyString(p.local) || !isNonEmptyString(p.english)) return null; out.push({ key: p.key, local: p.local, english: p.english, ...(isNonEmptyString(p.meaning) ? { meaning: p.meaning } : {}) }); }
    return out;
  };
  for (const o of v.languageOptions) {
    if (!o || !isNonEmptyString(o.language) || !isNonEmptyString(o.languageName) || !Array.isArray(o.stops) || o.stops.length > 6) return {};
    const main = phrases(o.phrases); if (!main) return {};
    const stops: NonNullable<LayoverPhraseSet['languageOptions']>[number]['stops'] = [];
    for (const s of o.stops) { const p = phrases(s?.phrases); if (!isNonEmptyString(s?.stopTitle) || !p) return {}; stops.push({ stopTitle: s.stopTitle, phrases: p }); }
    languageOptions.push({ language: o.language, languageName: o.languageName, phrases: main, stops });
  }
  return { languageOptions, reviewStatus: 'native_review_pending' };
}

// ─────────────────────────────────────────────────────────────────────────────
// §16 L153 — "Flight/gate: cache last confirmed values with stale indicator"
// (census-layover L153; appended so no cited line above moves)
// ─────────────────────────────────────────────────────────────────────────────
//
// The bundle's `flightStatus` is the onward flight's last RECORDED observation
// (the traveller's own or an approved feed's), with who recorded it, when, and
// the server's `staleAfter` — the bundle TTL from the observation instant. It is
// kept VERBATIM: the bound is never renewed at write time, so an hour-old gate
// read back offline is still an hour old. A value missing its source, its
// instant or its bound is no answer rather than a guessed one, and the server's
// "no" (`no_flight_observation`, `flight_unreadable`, …) is kept as said.
function isoInstant(v: unknown): v is string {
  return isNonEmptyString(v) && Number.isFinite(Date.parse(v));
}

export function normaliseFlightStatus(raw: unknown): OfflineCapability<LayoverOfflineFlightStatus> | null {
  if (!raw || typeof raw !== 'object') return null;
  const cap = raw as Record<string, unknown>;
  const reason = isNonEmptyString(cap.reason) ? (cap.reason as OfflineCapability<LayoverOfflineFlightStatus>['reason']) : null;
  const v = cap.value as Record<string, unknown> | null | undefined;
  if (cap.available !== true || !v || typeof v !== 'object') return { available: false, value: null, reason };
  if (!isNonEmptyString(v.status) || !isNonEmptyString(v.source) || !isoInstant(v.observedAt) || !isoInstant(v.staleAfter)) {
    return { available: false, value: null, reason };
  }
  const text = (x: unknown): string | null => (isNonEmptyString(x) ? x : null);
  return {
    available: true,
    reason: null,
    value: {
      designator: text(v.designator),
      departureAirport: text(v.departureAirport),
      scheduledDepartureAt: isoInstant(v.scheduledDepartureAt) ? v.scheduledDepartureAt : null,
      estimatedDepartureAt: isoInstant(v.estimatedDepartureAt) ? v.estimatedDepartureAt : null,
      terminal: text(v.terminal),
      gate: text(v.gate),
      status: v.status,
      source: v.source,
      observedAt: v.observedAt,
      staleAfter: v.staleAfter,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// The traveller's OWN share with the crew: that one may run, and until when
// (appended so no cited line above moves)
// ─────────────────────────────────────────────────────────────────────────────
//
// For one thing: an app that was closed while a share ran must be able to offer its Stop although no read is answered.
// No place, label or precision is stored, and nothing about a crewmate. `layoverOfflineStorage` erases it at sign-out and
// when another account signs in, but not when one layover is refused: the share goes on then, and its Stop is still needed.
export const MAY_SHARE_PREFIX = 'layover.mayShare.v1:';
/** No share runs longer than four hours, and none arrives later than some minutes after it was sent. */
export const LONGEST_MAY_SHARE_MS = 5 * 3_600_000;
let mayShareWrites: Promise<unknown> = Promise.resolve();

/** `untilMs`: by this phone's clock; 0 erases. One after the other, and only while `isCurrent` says it is still this account. */
export function cacheMayShare(account: string, sessionId: string, untilMs: number, isCurrent: () => boolean): Promise<void> {
  const key = MAY_SHARE_PREFIX + sessionId;
  const written = mayShareWrites.then(async () => {
    if (!isCurrent()) return;
    if (untilMs === 0) await AsyncStorage.removeItem(key);
    else await AsyncStorage.setItem(key, JSON.stringify({ account, until: new Date(untilMs).toISOString() }));
    if (!isCurrent()) await AsyncStorage.removeItem(key); // signed out while it was written
  }).catch(() => {});
  mayShareWrites = written;
  return written;
}

/** For how long a share of this account may still run by what is stored; 0 when none may, or when it cannot be read. */
export async function readMayShareMs(account: string, sessionId: string, nowMs: number = Date.now()): Promise<number> {
  try {
    const record = JSON.parse(await AsyncStorage.getItem(MAY_SHARE_PREFIX + sessionId) ?? 'null') as { account?: unknown; until?: unknown } | null;
    if (record?.account !== account || typeof record.until !== 'string') return 0;
    return Math.min(LONGEST_MAY_SHARE_MS, Math.max(0, Date.parse(record.until) - nowMs)) || 0;
  } catch { return 0; }
}
