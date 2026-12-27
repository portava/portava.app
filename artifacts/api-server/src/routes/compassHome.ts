/**
 * Compass Home — Phase 10.
 *
 * GET /api/compass/home
 *   Assembles the context-aware Compass Home payload from real signals only:
 *     - bestNextMove     — top-ranked item from the Phase 7 pipeline (for_you)
 *     - circleActivity   — Phase 9 who's-around (privacy-guarded, approximate only)
 *     - startingSoon     — public events starting within the next 6 hours
 *     - tonightVibe      — tonight's real events (evening/night hours only)
 *     - weatherWindow    — tomorrow's forecast for the user's current city
 *
 *   Honesty rules (master roadmap): every section is backed by real data or
 *   omitted (null) — no template cards, no fabricated content. Weather comes
 *   from the cached Open-Meteo layer; events from the events table with the
 *   same visibility/state guards as the search_events tool; circle presence
 *   through getWhosAround, which gates every target through consent checks.
 *
 * Security: requireUser. Feature-gated on COMPASS_ENABLED like all Compass
 * surfaces — disabled flag returns an honest fallback envelope.
 */
import { Router } from "express";
import { asyncHandler } from "../lib/asyncHandler.js";
import { requireUser, sendError } from "../lib/http.js";
import { getServiceClient } from "../lib/supabase.js";
import { isCompassEnabled } from "../compass/flags.js";
import { getCompassProfile } from "../compass/CompassProfileService.js";
import { buildCompassContext, defaultSignals } from "../compass/CompassContextEngine.js";
import { hydrateCompassItems } from "../compass/CompassItemHydrator.js";
import { buildSection } from "../compass/CompassFeedBuilder.js";
import { getWhosAround } from "../compass/CompassSocialEngine.js";
import { getWeatherContext } from "../lib/weatherCache.js";
import type { CompassProfile } from "../compass/types.js";
import {
  localHourFor,
  parseTzOffsetParam,
  fetchUserTimezone,
  nowUtcInstant as sharedNowUtcInstant,
} from "../lib/localTime.js";

// Re-exported for existing consumers/tests.
export { localHourFor };

const router = Router();

/* ── Test hooks ──────────────────────────────────────────────────────────────
 * The home payload is time-aware (morning vs night differ). Tests inject a
 * fixed UTC hour so both shapes are exercised deterministically.
 */
let _testHourUtc: number | null = null;
export function _setTestHourUtc(hour: number | null): void {
  _testHourUtc = hour;
}

/* ── Per-user short-lived payload cache ─────────────────────────────────────
 * The full home build (Phase 7 ranking + who's-around + events + weather) is
 * expensive (~1.7s observed). Repeat opens within a short window serve the
 * cached payload instantly. Mirrors the discovery L1 in-memory cache pattern.
 *
 * Safety:
 *   - Keyed strictly per user (plus the tz offset param, which shapes the
 *     payload) — never shared across users.
 *   - Checked only AFTER auth and the COMPASS_ENABLED flag check, so the
 *     feature flag and privacy gates always apply.
 *   - Only successful, non-fallback payloads are cached.
 */
const HOME_CACHE_TTL_MS = 45_000;
const HOME_CACHE_MAX_ENTRIES = 1_000;
let _ttlMs = HOME_CACHE_TTL_MS;
const homeCache = new Map<string, { payload: unknown; expiresAt: number }>();

export function _clearCompassHomeCache(): void {
  homeCache.clear();
}

/**
 * Drop every cached home payload for one user (all tz-offset variants).
 * Called by profile/privacy/preference/block/mute write routes so a change
 * is reflected on the very next Home open — not up to TTL later.
 */
export function invalidateCompassHomeCache(userId: string): void {
  const prefix = `${userId}|`;
  for (const key of homeCache.keys()) {
    if (key.startsWith(prefix)) homeCache.delete(key);
  }
}
export function _setTestHomeCacheTtlMs(ms: number | null): void {
  _ttlMs = ms ?? HOME_CACHE_TTL_MS;
}

/**
 * Cache keys must partition by the traveler's clock so a time-of-day boundary
 * crossing within the TTL never serves the previous bucket's payload.
 * Mirrors feedCacheKey in routes/compass.ts:
 *   - explicit client offset → keyed by offset + resolved bucket (the local
 *     hour is already computed before the cache lookup, so a bucket boundary
 *     crossing within the TTL produces a different key even for offset travelers)
 *   - no offset ("auto")     → keyed by the resolved time-of-day bucket,
 *     since the stored-timezone local hour can cross a bucket mid-TTL.
 */
export function homeCacheKey(
  userId: string,
  tzOffsetMinutes: number | null,
  resolvedLocalHour?: number | null,
): string {
  const tzPart =
    tzOffsetMinutes !== null
      ? typeof resolvedLocalHour === "number" && Number.isFinite(resolvedLocalHour)
        ? `${tzOffsetMinutes}-${timeOfDayForHour(resolvedLocalHour)}`
        : String(tzOffsetMinutes)
      : typeof resolvedLocalHour === "number" && Number.isFinite(resolvedLocalHour)
        ? `auto-${timeOfDayForHour(resolvedLocalHour)}`
        : "auto";
  return `${userId}|${tzPart}`;
}

function getCachedHome(key: string): unknown | null {
  const entry = homeCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    homeCache.delete(key);
    return null;
  }
  return entry.payload;
}

function setCachedHome(key: string, payload: unknown): void {
  if (homeCache.size >= HOME_CACHE_MAX_ENTRIES) {
    const now = Date.now();
    for (const [k, v] of homeCache) {
      if (v.expiresAt <= now) homeCache.delete(k);
    }
    // Still full after pruning expired entries — drop the oldest.
    if (homeCache.size >= HOME_CACHE_MAX_ENTRIES) {
      const oldest = homeCache.keys().next().value;
      if (oldest !== undefined) homeCache.delete(oldest);
    }
  }
  homeCache.set(key, { payload, expiresAt: Date.now() + _ttlMs });
}

/** Current UTC instant; when a test hour is injected, today's date at that UTC hour. */
function nowUtcInstant(): Date {
  if (_testHourUtc !== null) {
    const d = new Date();
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), _testHourUtc, 0, 0));
  }
  // Shared clock honours localTime's _setTestNowUtc; real time otherwise.
  return sharedNowUtcInstant();
}

/**
 * PER-SECTION AVAILABILITY — the difference between "nothing" and "we could not look".
 *
 * Every section of this payload is built inside its own try, so one failing
 * source leaves the others intact. That half was always right. The half that
 * was not: a failure returned `null` (or `[]`), which is the SAME value a
 * genuine empty result returns. A traveller whose Circle presence service is
 * down was told, in identical bytes, that nobody is around.
 *
 * The upgrade specification names this exactly — "partial source outage
 * preserves unaffected content with accurate availability" — and the framing
 * document states the rule it rests on twice: "distinguish authorized empty
 * results from dependency failure internally and give an honest user-facing
 * limitation", and "unknown is not zero, no coverage is not quiet".
 *
 * So each section now reports which of the two it is. This is ADDITIVE: the
 * section fields keep their existing shapes and values, an older client that
 * ignores `sources` behaves exactly as before, and nothing new is fabricated —
 * an unavailable source still returns null, it just stops claiming that null
 * means empty.
 */
export type SectionAvailability = "ok" | "unavailable";

/** The five sections whose availability is reported. */
export const HOME_SECTIONS = [
  "bestNextMove",
  "circleActivity",
  "startingSoon",
  "tonightVibe",
  "weatherWindow",
] as const;
export type HomeSection = (typeof HOME_SECTIONS)[number];

export type HomeSources = Record<HomeSection, SectionAvailability>;

/** A section's result and whether its source could be read at all. */
interface Sourced<T> { value: T; ok: boolean }

const sourced  = <T,>(value: T): Sourced<T> => ({ value, ok: true });
const unusable = <T,>(value: T): Sourced<T> => ({ value, ok: false });

export type TimeOfDay = "morning" | "afternoon" | "evening" | "night";

export function timeOfDayForHour(hour: number): TimeOfDay {
  if (hour >= 5 && hour < 11) return "morning";
  if (hour >= 11 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}

/* Local-time resolution (localHourFor / parseTzOffsetParam / fetchUserTimezone)
 * lives in ../lib/localTime.ts — shared with the feed routes and any other
 * time-aware Compass surface. */

function hiddenUserIds(profile: CompassProfile | null): Set<string> {
  return new Set([
    ...(profile?.blockedUserIds ?? []),
    ...(profile?.blockerUserIds ?? []),
    ...(profile?.mutedUserIds ?? []),
  ]);
}

/* ── Events: starting soon / tonight ────────────────────────────────────────
 * Same visibility/state guards as the search_events Compass tool. Hidden
 * (blocked/blocker/muted) hosts are filtered out before anything surfaces.
 */
export interface HomeEvent {
  id: string;
  title: string;
  city: string | null;
  country: string | null;
  startsAt: string | null;
  /** The zone of the event's place: its hour is said on that clock. Never the point itself. */
  timezone: string | null;
  category: string | null;
}

async function fetchUpcomingEvents(
  sc: any, viewerId: string,
  profile: CompassProfile | null,
  fromIso: string,
  toIso: string,
  limit: number, safeReturn: SafetyAttentionReading,
): Promise<Sourced<HomeEvent[]>> {
  try {
    const browse = () => { let q: any = sc
      .from("events")
      .select("id, title, city, country, starts_at, category, tags, host_id, state, visibility, location_lat, location_lng")
      .eq("visibility", "public").not("host_id", "is", null) // without a host an event is offered to nobody new
      // `deleted` and `banned` are not labels of the `event_state` enum (draft |
      // open | full | waitlist | started | completed | cancelled | archived).
      // PostgREST rejected them 22P02, so this read failed whole and the
      // `if (error) return []` below made Compass Home's event rail
      // permanently empty. Predicate copied verbatim from
      // mapSearch.loadNearbyEvents / discoverySearch:615.
      .not("state", "in", '("draft","cancelled","archived")')
      .gte("starts_at", fromIso)
      .lte("starts_at", toIso)
      .order("starts_at", { ascending: true }).order("id", { ascending: true });
    if (profile?.currentCity) q = q.ilike("city", `%${profile.currentCity}%`);
    return q; }, hidden = hiddenUserIds(profile);
    const { data: offered, error } = await readOffers<any>((from, to) => browse().range(from, to),
      async (rows) => offeredWhole(safeReturn, await offersThatHold(sc, viewerId, "event", offeredDuring(safeReturn, rows.filter((e) => !hidden.has(e.host_id as string)), attendedEvent), (e) => e.host_id, recommendedEvent), attendedEvent), limit);
    if (error) return unusable([]);
    // A read that errored, or that gave up before the end without an event, is not an empty
    // calendar. All still surface as no events; only one of them is a fact about the world.
    return !offered ? unusable([]) : sourced(offered
      .slice(0, limit)
      .map((e) => ({
        id: String(e.id),
        title: String(e.title ?? ""),
        city: (e.city as string | null) ?? null,
        country: (e.country as string | null) ?? null,
        startsAt: (e.starts_at as string | null) ?? null,
        timezone: timezoneForCoords(e.location_lat, e.location_lng),
        category: (e.category as string | null) ?? null,
      })));
  } catch {
    return unusable([]);
  }
}

/* ── Tonight's vibe ──────────────────────────────────────────────────────────
 * Real events happening tonight, summarised by their dominant category.
 * Only assembled during evening/night hours; hides honestly when nothing is on.
 */
function buildTonightVibe(events: HomeEvent[]): { headline: string; events: HomeEvent[] } | null {
  if (events.length === 0) return null;
  const counts = new Map<string, number>();
  for (const e of events) {
    const c = (e.category ?? "").trim().toLowerCase();
    if (c) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const headline =
    events.length === 1
      ? `1 event on tonight`
      : `${events.length} events on tonight${top ? ` — ${top} leads the night` : ""}`;
  return { headline, events: events.slice(0, 4) };
}

/* ── Tomorrow's weather window ──────────────────────────────────────────────── */
export interface WeatherWindow {
  city: string;
  date: string;
  summary: string;
  maxTempC: number;
  minTempC: number;
  precipMm: number;
  headline: string;
}

async function fetchWeatherWindow(profile: CompassProfile | null): Promise<Sourced<WeatherWindow | null>> {
  const city = profile?.currentCity;
  // No city is an authorized empty result, not an outage: there is nothing to
  // forecast for, and the traveller can fix it by setting a city.
  if (!city) return sourced(null);
  try {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1_000).toISOString().slice(0, 10);
    const wx = await getWeatherContext(city, tomorrow, tomorrow);
    const f = wx?.forecasts?.find((d) => d.date === tomorrow) ?? wx?.forecasts?.[0];
    // The provider answered with no usable day — reachable, but nothing to say.
    if (!f) return sourced(null);
    const rainy = f.precipMm > 2 || f.weatherCode >= 51;
    const headline = rainy
      ? `${f.summary} tomorrow — plan an indoor window`
      : `${f.summary} tomorrow — good window for outdoor plans`;
    return sourced({
      city,
      date: f.date,
      summary: f.summary,
      maxTempC: f.maxTempC,
      minTempC: f.minTempC,
      precipMm: f.precipMm,
      headline,
    });
  } catch {
    return unusable(null);
  }
}

/* ── Route ──────────────────────────────────────────────────────────────────── */

router.get("/compass/home", asyncHandler(async (req, res) => {
  const auth = await requireUser(req, res);
  if (!auth) return;
  const { user } = auth;

  const sc = getServiceClient();
  if (!sc) {
    sendError(res, "server_not_configured", "Service client not available");
    return;
  }

  const enabled = await isCompassEnabled(sc).catch(() => false);
  if (!enabled) {
    res.json({ compassEnabled: false, fallback: true });
    return;
  }

  const tzOffsetMinutes = parseTzOffsetParam((req.query as any)?.tzOffsetMinutes);

  // Resolve the traveler's local hour BEFORE the cache lookup: for "auto"
  // (no client offset) travelers the cache key must include the resolved
  // time-of-day bucket, or a bucket boundary crossing within the TTL would
  // briefly serve the previous bucket's payload.
  const nowUtc = nowUtcInstant();
  const timezone =
    tzOffsetMinutes !== null ? null : await fetchUserTimezone(sc, user.id).catch(() => null);
  const localHour = localHourFor(nowUtc, tzOffsetMinutes, timezone);

  const choices = await choicesForRecommendations(sc, user.id), cacheKey = `${homeCacheKey(user.id, tzOffsetMinutes, localHour)}|${JSON.stringify(choices)}`; // the choices too: they may have been changed on another server
  const cached = getCachedHome(cacheKey);
  if (cached !== null && await stillSuggestable(sc, user.id, cached as CompassHomeProjection, choices)) {
    res.json(cached);
    return;
  }

  try {
    const projection = await buildCompassHomeProjection(sc, user.id, { localHour });
    const payload = { compassEnabled: true, fallback: false, ...projection };
    // A DEGRADED PAYLOAD IS NOT CACHED. The cache exists to spare a repeat open
    // an expensive rebuild, and caching an outage would pin it for the whole TTL
    // — the traveller would keep being told a source is unavailable for up to
    // 45 s after it recovered, and a retry could not clear it. The header above
    // already restricts caching to "successful, non-fallback payloads"; a
    // payload with a dead source is not one, and now says so.
    if (!projection.degraded) setCachedHome(cacheKey, payload);
    res.json(payload);
  } catch (err) {
    req.log.error({ err }, "compass/home: build failed, returning fallback");
    res.json({ compassEnabled: true, fallback: true });
  }
}));

/**
 * The server-built current-context projection Compass Home renders — and, since
 * census-compass CCL-06, the projection `/compass/ask` READS rather than
 * rebuilding its own (`docs/specs/upgrades-v2/01-COMPASS-v2.md` "Home consumes
 * a server-built UserNow … Compass consumes the current-context projection").
 * ONE implementation: the route above is one caller of two.
 *
 * Honesty rule inherited from the route: every section is `Sourced` — a value
 * with `ok: true`, or `unusable` when its source could not answer — and
 * `sources` says which, so a consumer can tell "nobody is around" from "presence
 * could not be resolved". A consumer that drops `sources` is lying by omission.
 */
export interface CompassHomeProjection {
  timeOfDay: TimeOfDay;
  contextState: string;
  city: string | null;
  bestNextMove: HomeBestNextMove | null;
  circleActivity: { people: HomePerson[] } | null;
  startingSoon: HomeEvent[] | null;
  tonightVibe: ReturnType<typeof buildTonightVibe> | null;
  weatherWindow: WeatherWindow | null;
  sources: HomeSources;
  degraded: boolean;
}

export interface HomeBestNextMove {
  id: string;
  type: string;
  title: string | null;
  category: string | null;
  city: string | null;
  data: unknown;
  explanationKey: string | null;
}

export interface HomePerson {
  label: string;
  handle: string | null;
  status: string;
  statusLabel: string | null;
  approximateArea: string | null;
  venue: string | null;
  context: string | null;
}

export async function buildCompassHomeProjection(
  sc: any,
  userId: string,
  opts: { localHour: number },
): Promise<CompassHomeProjection> {
  const { localHour } = opts;
  {
    const [kept, safeReturn] = await Promise.all([profileNow(sc, userId), readSafetyAttention(sc, userId)]), profile = safeReturn.consulted ? { ...kept, safeReturnActive: safeReturn.suppressed } : kept; // a session that started or ended by way of another server
    const timeOfDay = timeOfDayForHour(localHour);
    const signals = { ...defaultSignals(profile), hourUtc: localHour };
    const context = buildCompassContext(profile, signals);

    const now = new Date();
    const in6h = new Date(now.getTime() + 6 * 60 * 60 * 1_000);
    const in12h = new Date(now.getTime() + 12 * 60 * 60 * 1_000);
    const isEveningOrNight = timeOfDay === "evening" || timeOfDay === "night";

    const [bestNextMove, circleActivity, startingSoon, tonightEvents, weatherWindow] =
      await Promise.all([
        // Best next move — top item from the Phase 7 pipeline (for_you section)
        (async () => {
          try {
            const unread = new Set<string>(), { rows: items, whole } = offeredNow(safeReturn, await hydrateCompassItems(sc, profile, unread), (item) => item); if (!whole) unread.add("safe_return");
            if (items.length === 0) return unread.size > 0 ? unusable(null) : sourced(null);
            const result = await buildSection("for_you", items, profile, context, sc, null, {}, unread);
            const top: any = result.section?.items?.[0] ?? null;
            if (!top?.item) return unread.size > 0 ? unusable(null) : sourced(null);
            return sourced({
              id: String(top.item.id),
              type: String(top.item.type ?? ""),
              title: (top.item.title as string | undefined) ?? null,
              category: (top.item.category as string | undefined) ?? null,
              city: (top.item.city as string | undefined) ?? null,
              data: top.item.data ?? null,
              explanationKey: top.explanationKey ?? null,
            });
          } catch {
            // The ranking pipeline threw. "No best move right now" and "the
            // engine that decides is down" are different answers.
            return unusable(null);
          }
        })(),
        // Circle activity — Phase 9 who's-around, consent-gated per target
        (async () => {
          try {
            const { people, unreadSources } = await getWhosAround(sc, userId, hiddenUserIds(profile));
            // census-compass CT-02. The `catch` below says reporting an
            // unresolved presence lookup as "nobody is around" is the most
            // misleading thing this endpoint can do — and it could not catch
            // the common case: supabase-js RESOLVES `{data, error}`, so an
            // unreadable `trip_members` never threw, `people` came back empty
            // and this returned `sourced(null)`, which the card renders as
            // nobody around. `unreadSources` is that case, routed to the
            // `unusable` channel the comment was written for.
            if (unreadSources.length > 0) return unusable(null);
            if (people.length === 0) return sourced(null);
            return sourced({
              people: people.slice(0, 5).map((p: any) => ({
                label: p.label,
                handle: p.handle ?? null,
                status: p.status,
                statusLabel: p.statusLabel ?? null,
                approximateArea: p.approximateArea ?? null,
                venue: p.venue ?? null,
                context: p.context ?? null,
              })),
            });
          } catch {
            // Presence could not be resolved. Reporting this as "nobody is
            // around" is the single most misleading thing this endpoint can do.
            return unusable(null);
          }
        })(),
        // Starting soon — public events in the next 6 hours
        fetchUpcomingEvents(sc, userId, profile, now.toISOString(), in6h.toISOString(), 5, safeReturn),
        // Tonight — events within 12 hours, only assembled in evening/night hours
        isEveningOrNight
          ? fetchUpcomingEvents(sc, userId, profile, now.toISOString(), in12h.toISOString(), 8, safeReturn)
          : Promise.resolve(sourced([] as HomeEvent[])),
        fetchWeatherWindow(profile),
      ]);

    // `tonightVibe` is assembled from the same read as `startingSoon`'s sibling
    // window, so it inherits that read's availability. Outside evening/night it
    // is not attempted at all — an authorized absence, reported `ok`.
    const tonightAvailable = isEveningOrNight ? tonightEvents.ok : true;

    const sources: HomeSources = {
      bestNextMove:   bestNextMove.ok   ? "ok" : "unavailable",
      circleActivity: circleActivity.ok ? "ok" : "unavailable",
      startingSoon:   startingSoon.ok   ? "ok" : "unavailable",
      tonightVibe:    tonightAvailable  ? "ok" : "unavailable",
      weatherWindow:  weatherWindow.ok  ? "ok" : "unavailable",
    };
    const degraded = HOME_SECTIONS.some((k) => sources[k] === "unavailable");

    return {
      timeOfDay,
      contextState: context.contextState,
      city: profile.currentCity ?? null,
      bestNextMove:   bestNextMove.value,
      circleActivity: circleActivity.value,
      startingSoon: startingSoon.value.length > 0 ? startingSoon.value : null,
      tonightVibe: isEveningOrNight ? buildTonightVibe(tonightEvents.value) : null,
      weatherWindow: weatherWindow.value,
      /** Per-section: did the source answer, or could it not be read? */
      sources,
      /** True when at least one section is `unavailable`. */
      degraded,
    };
  }
}

// Declared below so that no cited line above moves; ESM hoists imports.
import { choicesForRecommendations, recommendedEvent } from "../lib/recommendationChoices.js"; import type { CompassChoices } from "../lib/compassChoices.js";
import { offersThatHold, readOffers } from "../compass/CompassItemStanding.js"; import { cardOfItem, cardsStillShown } from "../compass/CompassCardRecheck.js"; import { fetchCompassFlags } from "../compass/flags.js"; import { timezoneForCoords } from "../lib/inputAssistance/geoResolver.js";
import { attendedEvent, offeredDuring, offeredNow, offeredWhole, readSafetyAttention,type SafetyAttentionReading } from "../compass/CompassSafetyAttention.js";

export default router;

/**
 * Whether a cached payload may still be sent. Its events and its next move are asked what a card in view is asked
 * (CompassCardRecheck): whether each is still offered at all, and to this person. The people around are asked for again.
 * What cannot be read is no yes: the page is then built afresh and says itself what is missing.
 */
async function stillSuggestable(sc: any, viewerId: string, home: CompassHomeProjection, choices: CompassChoices): Promise<boolean> {
  const read = await Promise.all([profileNow(sc, viewerId), fetchCompassFlags(sc)]).catch(() => null);
  if (!read?.[1].ok) return false;
  const [profile, switches] = read, excluded = hiddenUserIds(profile);
  const events = [...(home.startingSoon ?? []), ...(home.tonightVibe?.events ?? [])].map(({ id }) => ({ type: "event", id }));
  const cards = [...new Map([...(home.bestNextMove ? [home.bestNextMove] : []), ...events].map(cardOfItem).map((card) => [card.key, card])).values()];
  const now = { id: viewerId, excluded, hidden: new Set(profile.ignoredItemIds), off: new Set<string>(), choices, flags: switches.flags };
  if (cards.length > 0 && (await cardsStillShown(sc, now, cards))?.length !== cards.length) return false;
  if (!home.circleActivity) return true;
  const around = await getWhosAround(sc, viewerId, excluded).catch(() => null);
  const told = (people: ReadonlyArray<Partial<HomePerson>>) => JSON.stringify(people.map((p) => [p.label, p.handle ?? null, p.status, p.approximateArea ?? null, p.venue ?? null]));
  return !!around && around.unreadSources.length === 0 && told(around.people.slice(0, 5)) === told(home.circleActivity.people);
}

/** The person as of now: whom they blocked or muted, who blocked them and what they hid may have changed on another server, whose word does not reach the profile kept here. */
async function profileNow(sc: any, userId: string): Promise<CompassProfile> {
  const audience = await readCompassAudience(sc, userId);
  return audience && typeof audience !== "string" ? getCompassProfile(sc, userId, false, audience) : getCompassProfile(sc, userId, true); // read whole, it refuses without the blocks and the mutes
}
import { readCompassAudience } from "../compass/CompassProfileService.js";
