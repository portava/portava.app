/**
 * Compass service — all API calls for the Compass personalisation system.
 *
 * Uses the same authedFetch / freshToken pattern as intelligence.ts.
 */
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { freshToken as freshApiToken } from './apiToken.ts';
import { currentDiscoveryScope, invalidateDiscoveryCaches, isCurrentDiscoveryScope, onDiscoveryScopeChange, viewerKeyForToken, type DiscoveryScope } from './discoveryViewerScope.ts';
import { captureObservedOwnerSnapshot, type MessagingOwnerRequest } from './observedOwnerSnapshot.ts';
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';
import { withSensingZone } from './sensing/sensingZoneHint.ts'; import type { CardFeedback } from '../types/hideableCard.ts';

type AsyncStorageStub = {
  setItem(k: string, v: string): Promise<void>;
  getItem(k: string): Promise<string | null>;
  removeItem(k: string): Promise<void>;
};
const getStorage = (): AsyncStorageStub | null => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { Platform } = require('react-native') as { Platform: { OS: string } };
    if (Platform.OS === 'web') return null;
    return require('@react-native-async-storage/async-storage').default as AsyncStorageStub;
  } catch {
    return null;
  }
};

const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

let _testAuthToken: string | null = null;
/** For tests only — override the token used by authedFetch. */
export function _setTestAuthToken(t: string | null): void { _testAuthToken = t; }

async function freshToken(): Promise<string | null> {
  if (_testAuthToken !== null) return _testAuthToken;
  return freshApiToken();
}

interface DispatchGuard {
  current(): boolean;
  token(): Promise<string | null>;
}

async function tokenForCompass(owner?: DiscoveryScope, guard?: DispatchGuard): Promise<string | null> {
  const token = guard ? await guard.token() : await freshToken();
  if (guard && (!token || !guard.current())) throw new Error('session_changed');
  if (owner && (!isCurrentDiscoveryScope(owner) || (owner.viewer !== undefined && owner.viewer !== viewerKeyForToken(token)))) {
    throw new Error('session_changed');
  }
  return token;
}

async function authedFetch(path: string, opts: RequestInit = {}, owner?: DiscoveryScope, guard?: DispatchGuard): Promise<Response> {
  const token = await tokenForCompass(owner, guard);
  if (guard && !guard.current()) throw new Error('session_changed');
  if (owner && !isCurrentDiscoveryScope(owner)) throw new Error('session_changed');
  return fetch(`${apiBase()}${path}`, {
    ...opts,
    ...(guard ? { redirect: 'error' as const, credentials: 'omit' as const, cache: 'no-store' as const } : {}),
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers ?? {}),
    },
  });
}

// Planning can require several bounded model/tool rounds. Keep one finite
// end-to-end deadline without cutting off deliberation after the first round.
export const COMPASS_ASK_TIMEOUT_MS = 90_000;

/** Rejects with an Error whose message is 'timeout' after `ms` unless `signal` fires first. */
function timeoutSignal(ms: number): { signal: AbortSignal; cancel: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { signal: controller.signal, cancel: () => clearTimeout(timer) };
}

function notConfigured() {
  return { ok: false as const, error: 'not_configured' };
}

// ── Feed ──────────────────────────────────────────────────────────────────────

export interface CompassFeedSection {
  name: string;
  items: CompassFeedItem[];
  total: number;
}

export interface CompassFeedItem {
  id: string;
  type: string;
  category: string;
  title?: string;
  score?: number;
  recommendationToken?: string;
  explanationKey?: string; /** What can be hidden from it; `category` may be only the kind of card. */ feedback?: { category: string | null; hashtags: string[] };
  data?: Record<string, unknown>;
}

export interface CompassFeedResponse {
  sections: CompassFeedSection[];
  nextCursor: string | null;
  fallback: boolean;
  fallbackReason?: string;
  compassEnabled?: boolean; /** Names of what the server could not read. The sections then lack something. */ unreadSources?: string[];
  safeItems?: CompassFeedItem[];
}

/**
 * The device's real UTC offset in minutes (UTC+8 → 480). JS
 * getTimezoneOffset() is inverted, so negate it. Sent on all time-aware
 * Compass calls so evening styling follows the traveler's clock even when
 * no timezone is saved server-side.
 */
function deviceTzOffsetMinutes(): number {
  return -new Date().getTimezoneOffset();
}

// ── fetchCompassFeed — RETIRED (testing-mode WP-12, flow COMP-F03) ──────────
//
// This called the whole GET /api/compass/feed and nothing ever called it. The
// Compass tab renders Compass Home (GET /compass/home: the server-built
// current-context projection the Compass v2 spec asks for, CPV2-05) and the
// per-section feed below (fetchCompassSection via useCompassFeed). A whole-feed
// call would be a second recommendation surface beside Home, so it is retired
// rather than wired. The server route stays for API callers; the decision and
// its reasons are in docs/architecture/census-compass.md §31.
//
// These comment lines hold the function's former line span, because this file
// is cited by line number throughout the censuses.
//
//
//
//

/**
 * Normalize a raw section API response to the CompassFeedResponse envelope.
 * Handles two historical shapes:
 *  - Old: { section: FeedSection, nextCursor, fallback }  (singular)
 *  - New: { sections: FeedSection[], nextCursor, fallback } (plural, matches full feed)
 * In either case, FeedItem shape is also normalized to flat CompassFeedItem.
 */
function normalizeSectionResponse(raw: any): CompassFeedResponse {
  // Determine the sections array regardless of response shape
  let rawSections: any[] = [];
  if (Array.isArray(raw.sections)) {
    rawSections = raw.sections;
  } else if (raw.section && typeof raw.section === 'object') {
    rawSections = [raw.section];
  }

  // Normalize items from FeedItem (nested .item) → CompassFeedItem (flat)
  const sections: CompassFeedSection[] = rawSections.map((sec: any) => ({
    name:  sec.name ?? '',
    total: sec.total ?? 0,
    items: (sec.items ?? []).map((fi: any): CompassFeedItem => {
      // FeedItem has nested fi.item (CompassItem), flat fields on fi
      const inner = fi.item ?? fi;
      return {
        id:                 String(inner.id ?? fi.id ?? ''),
        type:               String(inner.type ?? fi.type ?? ''),
        category:           String(inner.category ?? fi.category ?? ''),
        title:              inner.title ?? fi.title ?? undefined,
        score:              fi.finalScore ?? undefined,
        recommendationToken: fi.recommendationId ?? fi.recommendationToken ?? undefined,
        explanationKey:     fi.explanationKey ?? undefined, feedback: inner.feedback ?? undefined, // what the card's menu can hide
        data:               inner.data ?? undefined,
      };
    }),
  }));

  return {
    sections,
    nextCursor:    raw.nextCursor ?? null,
    fallback:      raw.fallback ?? false,
    fallbackReason: raw.fallbackReason ?? undefined,
    compassEnabled: raw.compassEnabled ?? !raw.fallback, unreadSources: Array.isArray(raw.unreadSources) ? raw.unreadSources : undefined,
    safeItems:     (raw.safeItems ?? []).map((fi: any): CompassFeedItem => {
      const inner = fi.item ?? fi;
      return {
        id:       String(inner.id ?? fi.id ?? ''),
        type:     String(inner.type ?? fi.type ?? ''),
        category: String(inner.category ?? fi.category ?? ''),
        title:    inner.title ?? fi.title ?? undefined,
        data:     inner.data ?? undefined,
        recommendationToken: fi.recommendationId ?? fi.recommendationToken ?? undefined,
        explanationKey:      fi.explanationKey ?? undefined, feedback: inner.feedback ?? undefined,
      };
    }),
  };
}

// A section fetch normally resolves quickly even for a cold/uncached city;
// this bounds a stalled request (e.g. a slow live lookup for a low-confidence
// city) so the caller's loading state always clears instead of leaving a
// skeleton spinning forever with no feedback.
const COMPASS_SECTION_TIMEOUT_MS = 15_000;

export async function fetchCompassSection(
  section: string,
  params: { city?: string; cursor?: string } = {},
  session?: MessagingOwnerRequest,
): Promise<{ ok: boolean; data?: CompassFeedResponse; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  const { signal, cancel } = timeoutSignal(COMPASS_SECTION_TIMEOUT_MS);
  try {
    const qs = new URLSearchParams();
    if (params.city) qs.set('city', params.city);
    if (params.cursor) qs.set('cursor', params.cursor);
    qs.set('tzOffsetMinutes', String(deviceTzOffsetMinutes()));
    const path = `/api/compass/feed/section/${encodeURIComponent(section)}?${qs.toString()}`;
    const r = session
      ? await fetchOwnedApi(path, { owner: session, signal })
      : await authedFetch(path, { signal, cache: 'no-store' }, currentDiscoveryScope());
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const data = normalizeSectionResponse(await r.json());
    if (data.sections.some(row => row.name !== section)) return { ok: false, error: 'wrong_section' };
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err instanceof Error && err.name === 'AbortError' ? 'timeout' : 'network_error' };
  } finally {
    cancel();
  }
}

// ── Why ───────────────────────────────────────────────────────────────────────

export interface CompassWhyFactor {
  key:     string;
  label:   string;
  weight:  number;
  detail?: string;
}

export async function fetchCompassWhy(
  recommendationId: string,
  session?: MessagingOwnerRequest,
): Promise<{
  ok: boolean;
  explanation?: string;
  factors?: CompassWhyFactor[];
  compassMatch?: number | null;
  communityScore?: number | null;
  error?: string;
}> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const path = `/api/compass/why/${encodeURIComponent(recommendationId)}`;
    const r = session ? await fetchOwnedApi(path, { owner: session }) : await authedFetch(path);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    return {
      ok: true,
      explanation:    body.explanation ?? 'Based on your travel preferences.',
      factors:        Array.isArray(body.factors) ? body.factors : [],
      compassMatch:   typeof body.compassMatch   === 'number' ? body.compassMatch   : null,
      communityScore: typeof body.communityScore === 'number' ? body.communityScore : null,
    };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Feedback ──────────────────────────────────────────────────────────────────

export type CompassFeedbackAction =
  | 'show_more'
  | 'show_less'
  | 'not_interested'
  | 'hide_category'
  | 'hide_user'
  | 'mute_topic'
  | 'report'
  | 'block'
  | 'too_expensive'
  | 'not_my_vibe'
  | 'save'
  // Phase 5 — feedback loop actions
  | 'not_now'
  | 'hide_this'
  | 'wrong_city'
  | 'already_went'
  | 'not_safe';

export async function postCompassFeedback(body: {
  recommendationId: string;
  servedItemId?: string;
  action: CompassFeedbackAction;
  itemType: string;
  category?: string;
  hashtag?: string;
  topic?: string;
  targetUserId?: string;
}, session?: MessagingOwnerRequest): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const path = '/api/compass/feedback';
    const r = session ? await fetchOwnedApi(path, { owner: session, method: 'POST', body })
      : await authedFetch(path, { method: 'POST', body: JSON.stringify(body) });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    if ((await r.json())?.updated !== true) return { ok: false, error: 'not_updated' };
    if (session?.isCurrent()) await clearCachedFeed(session.ownerId);
    return { ok: true };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Outcomes ──────────────────────────────────────────────────────────────────

/** One-shot dedupe: recommendationIds already reported as viewed this session. */
const reportedViewedIds = new Set<string>();
onDiscoveryScopeChange(() => reportedViewedIds.clear());

/** For tests only — clear the one-shot viewed dedupe set. */
export function _resetReportedOutcomes(): void { reportedViewedIds.clear(); }

/**
 * Fire-and-forget "viewed" outcome report for a recommendation the user
 * actually opened (not merely scrolled past). One-shot per recommendationId
 * per session; the server also dedupes per user, item and stage for 30 days.
 * Never blocks the UI and never throws — failures are silent.
 */
export function reportCompassViewed(
  recommendationId: string | null | undefined,
  itemId?: string | null,
  session?: MessagingOwnerRequest,
): void {
  const receipt = recommendationId ?? (itemId ? `item:${itemId}` : null);
  if (!receipt || (session && (!session.isCurrent() || !recommendationId))) return;
  const key = session ? JSON.stringify([session.ownerId, session.sessionId, receipt]) : receipt;
  if (!isSupabaseConfigured || !apiBase()) return;
  if (reportedViewedIds.has(key)) return;
  reportedViewedIds.add(key);
  if (session) {
    void fetchOwnedApi('/api/compass/outcomes', { owner: session, method: 'POST', body: { recommendationId, stage: 'viewed' } })
      .then(result => { if (!result.ok) reportedViewedIds.delete(key); }, () => reportedViewedIds.delete(key));
    return;
  }
  void authedFetch('/api/compass/outcomes', {
    method: 'POST',
    body: JSON.stringify(
      recommendationId
        ? { recommendationId, stage: 'viewed' }
        : { itemId, stage: 'viewed' },
    ),
  }).catch(() => { /* silent — outcome reporting must never surface errors */ });
}

// ── Preferences ───────────────────────────────────────────────────────────────

export interface CompassPreferences {
  user_id?: string;
  interests?: string[];
  travel_styles?: string[];
  preferred_languages?: string[];
  hidden_categories?: string[];
  muted_hashtags?: string[];
  exclude_budget_styles?: string[];
  category_weights?: Record<string, number>;
  notification_preferences?: Record<string, boolean>;
  boost_visibility_enabled?: boolean;
  location_privacy_mode?: string;
  delayed_post_default?: boolean;
  visibility_sub_controls?: Record<string, boolean>;
  safety_preference?: string;
  rent_buddy_discoverable?: boolean; avoid_styles?: string[]; verified_users_only?: boolean; public_meetups_only?: boolean;
} export type CompassListKey = 'interests' | 'travel_styles' | 'preferred_languages' | 'hidden_categories' | 'muted_hashtags' | 'exclude_budget_styles' | 'avoid_styles'; export type CompassPreferencesPatch = Partial<CompassPreferences> & { list_changes?: Partial<Record<CompassListKey, { add?: string[]; remove?: string[] }>> }; // one entry in or out of a list, whatever another phone saved meanwhile

// ── City confidence ───────────────────────────────────────────────────────────

export interface CityConfidence {
  city: string;
  depthScore: number;
  tier: 'deep' | 'moderate' | 'thin';
  note: string | null;
  computedAt: string | null;
}

// Short-lived in-memory cache, keyed by normalized city. Confidence only
// changes on graph rebuilds, so repeat Discovery visits within the TTL can
// skip the network round-trip (same pattern as the discovery counts cache).
const _cityConfidenceCache = new Map<string, { data: CityConfidence; at: number }>();
const CITY_CONFIDENCE_TTL_MS = 10 * 60 * 1_000; // 10 minutes

// L2 — AsyncStorage persistence (native only; getStorage() returns null on web).
// Entries older than the hard cap are dropped; entries past the soft TTL are
// served immediately (instant badge paint on relaunch) while a background
// network refresh updates both cache layers (stale-while-revalidate).
export const CITY_CONFIDENCE_STORAGE_KEY = 'city_confidence_cache_v1';
const CITY_CONFIDENCE_MAX_AGE_MS = 24 * 60 * 60 * 1_000; // 24 hours hard cap

type CityConfidenceBlob = Record<string, { data: CityConfidence; at: number }>;

async function readCityConfidenceBlob(storage: AsyncStorageStub): Promise<CityConfidenceBlob> {
  try {
    const raw = await storage.getItem(CITY_CONFIDENCE_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as CityConfidenceBlob;
  } catch {
    return {};
  }
}

function persistCityConfidence(cacheKey: string, data: CityConfidence, at: number): void {
  const storage = getStorage();
  if (!storage) return;
  void (async () => {
    try {
      const blob = await readCityConfidenceBlob(storage);
      const now = Date.now();
      // Prune hard-expired entries so the blob doesn't grow indefinitely.
      for (const [k, v] of Object.entries(blob)) {
        if (!v || now - v.at > CITY_CONFIDENCE_MAX_AGE_MS) delete blob[k];
      }
      blob[cacheKey] = { data, at };
      await storage.setItem(CITY_CONFIDENCE_STORAGE_KEY, JSON.stringify(blob));
    } catch {
      // Fire-and-forget — storage failures must never break the badge.
    }
  })();
}

/** For tests only — clear the city-confidence cache (memory + storage). */
export function _clearCityConfidenceCache(): void {
  _cityConfidenceCache.clear();
  const storage = getStorage();
  if (storage) void storage.removeItem(CITY_CONFIDENCE_STORAGE_KEY).catch(() => {});
}

async function fetchCityConfidenceFromNetwork(
  city: string,
  cacheKey: string,
): Promise<{ ok: boolean; data?: CityConfidence; error?: string }> {
  try {
    const r = await authedFetch(`/api/compass/city-confidence?city=${encodeURIComponent(city.trim())}`);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    const data = body as CityConfidence;
    const at = Date.now();
    _cityConfidenceCache.set(cacheKey, { data, at });
    persistCityConfidence(cacheKey, data, at);
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export async function fetchCityConfidence(
  city: string,
): Promise<{ ok: boolean; data?: CityConfidence; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  if (!city.trim()) return { ok: false, error: 'no_city' };
  const cacheKey = city.trim().toLowerCase();
  const cached = _cityConfidenceCache.get(cacheKey);
  if (cached && Date.now() - cached.at < CITY_CONFIDENCE_TTL_MS) {
    return { ok: true, data: cached.data };
  }

  // L2 — check persisted cache (native only) before paying the round-trip.
  const storage = getStorage();
  if (storage && !cached) {
    const blob = await readCityConfidenceBlob(storage);
    const entry = blob[cacheKey];
    if (entry && Date.now() - entry.at <= CITY_CONFIDENCE_MAX_AGE_MS) {
      _cityConfidenceCache.set(cacheKey, entry);
      if (Date.now() - entry.at < CITY_CONFIDENCE_TTL_MS) {
        return { ok: true, data: entry.data };
      }
      // Stale-while-revalidate: paint instantly, refresh in the background.
      void fetchCityConfidenceFromNetwork(city, cacheKey).catch(() => {});
      return { ok: true, data: entry.data };
    }
  }

  return fetchCityConfidenceFromNetwork(city, cacheKey);
}

export async function fetchCompassPreferences(session?: MessagingOwnerRequest): Promise<{ ok: boolean; data?: CompassPreferences; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = session ? await fetchOwnedApi('/api/compass/me/preferences', { owner: session }) : await authedFetch('/api/compass/me/preferences');
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    return { ok: true, data: body.preferences };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export async function patchCompassPreferences(
  patch: CompassPreferencesPatch, session?: MessagingOwnerRequest,
): Promise<{ ok: boolean; data?: CompassPreferences; /** Hidden or muted before this request; missing from an older server. */ already?: { hidden_categories?: string[]; muted_hashtags?: string[] }; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = session ? await fetchOwnedApi('/api/compass/me/preferences', { owner: session, method: 'PATCH', body: patch }) : await authedFetch('/api/compass/me/preferences', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    if (session?.isCurrent()) await clearCachedFeed(session.ownerId).catch(() => {}); return { ok: true, data: body.preferences, already: body.already }; // picks kept on the phone were made for the old choices
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Active reward ─────────────────────────────────────────────────────────────

export interface CompassActiveReward {
  tier: string;
  tierLabel: string;
  badges: string[];
  visibilityMessage: string;
  boostEnabled: boolean;
}

export async function fetchCompassActiveReward(session?: OwnedApiContext): Promise<{ ok: boolean; data?: CompassActiveReward; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = await fetchOwnedApi('/api/compass/me/active-reward', session);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const { tier, tierLabel, badges, visibilityMessage, boostEnabled } = await r.json();
    if (typeof tier !== 'string' || typeof tierLabel !== 'string' || typeof visibilityMessage !== 'string'
      || typeof boostEnabled !== 'boolean' || !Array.isArray(badges) || !badges.every(b => typeof b === 'string')) {
      return { ok: false, error: 'invalid_reward' };
    }
    return { ok: true, data: { tier, tierLabel, badges, visibilityMessage, boostEnabled } };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Frontload ─────────────────────────────────────────────────────────────────

export interface CompassFrontloadData {
  compassEnabled: boolean;
  tier0: Record<string, unknown>;
  preloadedAt: number;
}

export async function fetchCompassFrontload(params: {
  city?: string | null;
  interests?: string[];
} = {}, session?: OwnedApiContext): Promise<{ ok: boolean; data?: CompassFrontloadData; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const qs = new URLSearchParams('maxTier=0&only=feature_flags');
    if (params.city) qs.set('city', params.city);
    if (params.interests?.length) qs.set('interests', params.interests.join(','));
    const r = await fetchOwnedApi(`/api/compass/frontload?${qs.toString()}`, session);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    // Older servers may ignore maxTier. Retain only the flag this surface uses.
    const flags = Array.isArray(body?.tier0) ? body.tier0.filter((entry: { tier?: number; type?: string }) =>
      entry?.tier === 0 && entry.type === 'feature_flags') : [];
    const compassEnabled = flags.length === 1 && flags[0].data?.COMPASS_ENABLED === true;
    return { ok: true, data: { compassEnabled, tier0: { COMPASS_ENABLED: compassEnabled }, preloadedAt: Date.now() } };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export async function postCompassFrontloadEvent(event: {
  eventType: string;
  screen?: string;
  city?: string;
  itemId?: string;
}, session?: OwnedApiContext): Promise<void> {
  if (!isSupabaseConfigured || !apiBase()) return;
  try {
    // Server schema uses snake_case: event_type, screen, city.
    const body = {
      event_type: event.eventType,
      screen:     event.screen,
      city:       event.city,
    };
    await fetchOwnedApi('/api/compass/frontload/event', { ...session, method: 'POST', body });
  } catch {
    // fire-and-forget
  }
}

// ── Boost visibility ──────────────────────────────────────────────────────────

export async function putCompassBoostVisibility(
  enabled: boolean, session?: MessagingOwnerRequest,
): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = session ? await fetchOwnedApi('/api/compass/me/boost-visibility', { owner: session, method: 'PUT', body: { enabled } }) : await authedFetch('/api/compass/me/boost-visibility', {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── AI Buddy (ask) — Phase 1 ─────────────────────────────────────────────────

export interface CompassQuickAction {
  label:       string;
  actionType:  string;
  params?:     Record<string, unknown>;
}

export interface CompassAskPayload {
  type:         'recommendation' | 'itinerary';
  picks?:       Array<{ title: string; category?: string; why?: string; priceLevel?: string }>;
  primaryPick?: number;
  destination?: string;
  days?:        Array<{ label: string; highlights: string[] }>;
}

// ── Phase 5: dynamic UI blocks — server-validated, hydrated from tool results ──

/** Phase 8 — confidence source class carried end-to-end (API → UI). */
export type CompassSourceClass =
  | 'verified_live'
  | 'community_reported'
  | 'historical'
  | 'ai_inference';

export interface CompassUiConfidence {
  sourceClass: CompassSourceClass;
  label:       string;
  checkedAt?:  string;
  dataNote?:   string;
}

export interface CompassUiPlace {
  id:           string;
  name:         string;
  category:     string | null;
  city:         string | null;
  neighborhood: string | null;
  rating:       number | null;
  blurb:        string | null;
  verified:     boolean;
  lat:          number | null;
  lng:          number | null;
  /** Phase 8 — data confidence label; absent on older server payloads. */
  confidence?:  CompassUiConfidence | null;
  /** Phase 8 — live open-now status; null/absent when not verifiable. */
  openNow?:     boolean | null;
  /** Signed recommendation token for outcome attribution; absent on older payloads. */
  recommendationToken?: string;
  /** Optional hero photo URL — rendered when present, emoji fallback when absent. */
  headerImageUrl?: string | null;
  /**
   * How the hero image was sourced. Used by the client resolver to set the
   * correct priority and flag AI representations for disclosure.
   */
  headerImageSource?: 'ai_generated' | 'provider' | 'user_upload' | 'official' | 'portava_media' | null; /** What its card offers to hide; absent on older servers and on the viewer's own. */ feedback?: CardFeedback;
}

export interface CompassUiEvent {
  id:          string;
  title:       string;
  city:        string | null;
  country:     string | null;
  startsAt:    string | null;
  /** The zone of the event's place. Missing from an older server. */
  timezone?:   string | null;
  category:    string | null;
  description: string | null;
  /** Phase 8 — data confidence label; absent on older server payloads. */
  confidence?: CompassUiConfidence | null;
  /** Venue coordinates — hydrated server-side; absent on older payloads. */
  lat?:        number | null;
  lng?:        number | null;
  /** Signed recommendation token for outcome attribution; absent on older payloads. */
  recommendationToken?: string; /** As with a place. */ feedback?: CardFeedback;
}

export interface CompassUiPerson {
  handle:     string;
  circleName: string | null;
}

export interface CompassComparisonRow {
  kind:   'place' | 'event';
  id:     string;
  label:  string;
  values: string[];
  place?: CompassUiPlace;
  event?: CompassUiEvent;
}

export type CompassUiBlock =
  | { type: 'place_cards'; places: CompassUiPlace[] }
  | { type: 'event_cards'; events: CompassUiEvent[] }
  | { type: 'person_cards'; people: CompassUiPerson[] }
  | { type: 'map'; places: CompassUiPlace[] }
  | { type: 'comparison'; columns: string[]; rows: CompassComparisonRow[] };

/** Phase-4 add_to_trip pending proposal — awaiting explicit user confirmation. */
export interface CompassPendingProposal {
  proposalId: string;
  tripId:     string;
  tripTitle:  string | null;
  placeId:    string | null;
  title:      string;
  category:   string;
  dayDate:    string | null;
  status:     'pending_confirmation';
}

/** Phase-1 response shape from POST /api/compass/ask. */
export interface CompassAskResponse {
  conversationId:  string | null;
  message:         string;
  payload:         CompassAskPayload | null;
  quickActions:    CompassQuickAction[];
  /** Phase 4: add_to_trip proposals awaiting confirm/decline. */
  pendingProposals?: CompassPendingProposal[];
  /** Phase 5: server-validated UI blocks — every entity is real tool data. */
  uiBlocks?:       CompassUiBlock[];
  promptVersion:   string;
  intent?:         { intent: string; confidence: number };
  fallback?:       boolean;
  fallbackReason?: string;
}

/**
 * @deprecated Legacy shape — kept for types that reference it.
 * New code should use CompassAskResponse.
 */
export type CompassAskRecommendation = CompassAskResponse;

// S39: both ask paths spread `withSensingZone(opts)` (services/sensing/
// sensingZoneHint) so only an area explicitly chosen for the current turn travels while
// capture runs. The rule lives in that module so it is testable under node.
export async function postCompassAsk(
  prompt:  string,
  opts: {
    city?:            string;
    currentCity?:     string;
    conversationId?:  string;
    tripId?:          string;
    /** @deprecated ignored when conversationId is present */
    conversationContext?: string;
    stream?:          boolean;
    /** Optional media context (§32): the server hydrates it via CompassMediaContext. */
    mediaId?:         string;
    /** Coarse area explicitly included by the traveler for this question. */
    sensingZoneIds?:  string[];
  } = {},
  guard?: DispatchGuard,
): Promise<{ ok: boolean; data?: CompassAskResponse; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  const owner = currentDiscoveryScope();
  const { signal, cancel } = timeoutSignal(COMPASS_ASK_TIMEOUT_MS);
  try {
    const r = await untilCompassTimeout(authedFetch('/api/compass/ask', {
      method: 'POST',
      body:   JSON.stringify({ prompt, ...withSensingZone(opts), tzOffsetMinutes: deviceTzOffsetMinutes() }),
      signal,
    }, owner, guard), signal);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await untilCompassTimeout(r.json(), signal);
    if (!isCurrentDiscoveryScope(owner)) return { ok: false, error: 'session_changed' };
    return compassResponse(body);
  } catch {
    return { ok: false, error: signal.aborted ? 'timeout' : 'network_error' };
  } finally {
    cancel();
  }
}

// expo/fetch can leave a native read pending after abort. Race the deadline
// against each outstanding operation, including token refresh and body reads.
export function untilCompassTimeout<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const timeout = () => reject(new Error('timeout'));
    if (signal.aborted) timeout();
    else signal.addEventListener('abort', timeout, { once: true });
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', timeout));
  });
}

function compassResponse(event: Record<string, unknown>, raw = ''): { ok: boolean; data?: CompassAskResponse; error?: string } {
  const message = typeof event.message === 'string' && event.message.trim() ? event.message : finalizeCompassMessage(raw);
  if (!message.trim()) return { ok: false, error: 'empty_response' };
  return {
    ok: true,
    data: {
      conversationId: typeof event.conversationId === 'string' ? event.conversationId : null,
      message,
      payload: (event.payload as CompassAskPayload | undefined) ?? null,
      quickActions: Array.isArray(event.quickActions) ? event.quickActions as CompassQuickAction[] : [],
      pendingProposals: Array.isArray(event.pendingProposals) ? event.pendingProposals as CompassPendingProposal[] : [],
      uiBlocks: Array.isArray(event.uiBlocks) ? event.uiBlocks as CompassUiBlock[] : [],
      promptVersion: typeof event.promptVersion === 'string' ? event.promptVersion : '',
      intent: (event.intent as CompassAskResponse['intent']) ?? undefined,
      fallback: event.error === true || event.fallback === true,
      fallbackReason: typeof event.fallbackReason === 'string' ? event.fallbackReason : undefined,
    },
  };
}

// The terminal event contains the grounded, persisted answer. Deltas can be
// absent or contain an earlier version before grounding corrected its text.
/**
 * Extract the value of the envelope's "message" field from a PARTIAL raw model
 * stream, decoding JSON string escapes as far as the stream has progressed.
 * Returns '' until the message field starts. If the stream doesn't look like a
 * JSON envelope, the raw text is shown as-is (matches server fallback parse).
 * Exported for tests.
 */
export function extractPartialCompassMessage(raw: string): string {
  const cleaned = raw.replace(/^\s*```(?:json)?\n?/, '');
  const trimmed = cleaned.trimStart();
  if (!trimmed.startsWith('{')) {
    // Plain-text answer — strip a trailing fence if one has arrived.
    return cleaned.replace(/\n?```\s*$/, '');
  }
  const key = trimmed.indexOf('"message"');
  if (key === -1) return '';
  let i = trimmed.indexOf(':', key + 9);
  if (i === -1) return '';
  i = trimmed.indexOf('"', i + 1);
  if (i === -1) return '';
  let out = '';
  for (let j = i + 1; j < trimmed.length; j++) {
    const ch = trimmed[j]!;
    if (ch === '\\') {
      const next = trimmed[j + 1];
      if (next === undefined) break; // dangling escape mid-stream
      if (next === 'n') out += '\n';
      else if (next === 't') out += '\t';
      else if (next === 'r') out += '\r';
      else if (next === 'u') {
        const hex = trimmed.slice(j + 2, j + 6);
        if (hex.length < 4) break; // incomplete \uXXXX mid-stream
        const code = parseInt(hex, 16);
        if (!Number.isNaN(code)) out += String.fromCharCode(code);
        j += 4;
      } else out += next;
      j++;
      continue;
    }
    if (ch === '"') break; // message string closed
    out += ch;
  }
  return out;
}

/**
 * Finalize the assistant message from the complete raw model output — same
 * logic as the server's envelope parse (strip fences, JSON.parse, take
 * .message, else the raw text). Exported for tests.
 */
export function finalizeCompassMessage(raw: string): string {
  const cleaned = raw.trim().replace(/^```(?:json)?\n?/m, '').replace(/\n?```$/m, '');
  try {
    const p = JSON.parse(cleaned);
    if (p && typeof p.message === 'string') return p.message.slice(0, 2000);
  } catch { /* not JSON — plain message */ }
  return raw.slice(0, 2000);
}

/**
 * Split an SSE text buffer into complete parsed `data:` events plus the
 * unterminated remainder to carry into the next chunk. Exported for tests.
 */
export function splitCompassSseBuffer(buffer: string): { events: Array<Record<string, unknown>>; rest: string } {
  const parts = buffer.split(/\r?\n\r?\n/);
  const rest = parts.pop() ?? '';
  const events: Array<Record<string, unknown>> = [];
  for (const part of parts) {
    const data = part.split(/\r?\n/).filter(line => line.startsWith('data:'))
      .map(line => line.slice(5).trimStart()).join('\n');
    if (!data) continue;
    try {
      const parsed = JSON.parse(data);
      if (parsed && typeof parsed === 'object') events.push(parsed);
    } catch { /* Ignore comments, keepalives and malformed events. */ }
  }
  return { events, rest };
}

/** Streaming-capable fetch: expo/fetch on native (RN's global fetch has no
 *  response.body streams); the global fetch on web/tests. */
function getStreamFetch(): typeof fetch | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('expo/fetch') as { fetch?: typeof fetch };
    if (typeof mod?.fetch === 'function') return mod.fetch;
  } catch { /* expo/fetch unavailable (web bundles, node tests) */ }
  return typeof fetch === 'function' ? fetch : null;
}

let _testStreamFetch: typeof fetch | null | undefined;
/** For tests only — override the streaming fetch implementation. */
export function _setTestStreamFetch(f: typeof fetch | null | undefined): void { _testStreamFetch = f; }

export interface CompassAskStreamHandlers {
  guard?: DispatchGuard;
  /** Called with the progressively decoded assistant message (already stripped
   *  of the JSON envelope scaffolding) each time new delta text arrives. */
  onDelta?: (messageSoFar: string) => void;
}

/**
 * Use one POST per prompt. A streaming-capable client consumes deltas as they
 * arrive. Buffered clients parse the same response once it arrives. The server
 * may return a regular JSON refusal before it opens the event stream.
 */
export async function postCompassAskStream(
  prompt: string,
  opts: { city?: string; currentCity?: string; conversationId?: string; tripId?: string; mediaId?: string; sensingZoneIds?: string[] } = {},
  handlers: CompassAskStreamHandlers = {},
): Promise<{ ok: boolean; data?: CompassAskResponse; error?: string; streamed?: boolean }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  const doFetch = _testStreamFetch !== undefined ? _testStreamFetch : getStreamFetch();
  if (!doFetch) return { ...await postCompassAsk(prompt, opts, handlers.guard), streamed: false };
  const owner = currentDiscoveryScope();
  const { signal, cancel } = timeoutSignal(COMPASS_ASK_TIMEOUT_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const token = await untilCompassTimeout(tokenForCompass(owner, handlers.guard), signal);
    if (handlers.guard && !handlers.guard.current()) return { ok: false, error: 'session_changed' };
    if (!isCurrentDiscoveryScope(owner)) return { ok: false, error: 'session_changed' };
    const r = await untilCompassTimeout(doFetch(`${apiBase()}/api/compass/ask`, {
      ...(handlers.guard ? { redirect: 'error' as const, credentials: 'omit' as const, cache: 'no-store' as const } : {}),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ prompt, ...withSensingZone(opts), stream: true, tzOffsetMinutes: deviceTzOffsetMinutes() }),
      signal,
    }), signal);
    if (!r.ok) return { ok: false, error: `http_${r.status}`, streamed: false };
    if (r.headers.get('content-type')?.includes('application/json')) {
      const body = await untilCompassTimeout(r.json(), signal);
      if (!isCurrentDiscoveryScope(owner)) return { ok: false, error: 'session_changed' };
      return { ...compassResponse(body), streamed: false };
    }
    const body = r.body;
    const live = typeof body?.getReader === 'function' && typeof TextDecoder === 'function';
    let buffer = '';
    let raw = '';
    if (live) reader = body!.getReader();
    else buffer = await untilCompassTimeout(r.text(), signal);
    const decoder = reader ? new TextDecoder() : null;
    for (;;) {
      const chunk = reader ? await untilCompassTimeout(reader.read(), signal) : { done: true, value: undefined };
      if (!isCurrentDiscoveryScope(owner)) return { ok: false, error: 'session_changed' };
      if (chunk.value) buffer += decoder!.decode(chunk.value, { stream: true });
      if (chunk.done) buffer += (decoder?.decode() ?? '') + '\n\n';
      const { events, rest } = splitCompassSseBuffer(buffer);
      buffer = rest;
      for (const event of events) {
        if (event.done || event.error) {
          return { ...compassResponse(event, event.error ? '' : raw), streamed: live };
        }
        if (typeof event.delta === 'string') {
          raw += event.delta;
          const partial = extractPartialCompassMessage(raw);
          if (partial && live) handlers.onDelta?.(partial);
        }
      }
      if (chunk.done) return { ok: false, error: 'stream_incomplete', streamed: live };
    }
  } catch {
    return { ok: false, error: signal.aborted ? 'timeout' : 'network_error', streamed: false };
  } finally {
    cancel();
    if (reader) void reader.cancel?.().catch(() => {});
  }
}

/** Confirm a pending add_to_trip proposal — this is the ONLY path that executes the write. */
export async function confirmCompassProposal(
  proposalId: string,
  conversationId: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = await authedFetch(`/api/compass/proposals/${encodeURIComponent(proposalId)}/confirm`, {
      method: 'POST',
      body:   JSON.stringify({ conversationId }),
    }, currentDiscoveryScope());
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

/** Decline a pending add_to_trip proposal. */
export async function declineCompassProposal(
  proposalId: string,
  conversationId: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = await authedFetch(`/api/compass/proposals/${encodeURIComponent(proposalId)}/decline`, {
      method: 'POST',
      body:   JSON.stringify({ conversationId }),
    }, currentDiscoveryScope());
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Compass recommendations ───────────────────────────────────────────────────

export interface CompassRecommendation {
  id:       string;
  type:     string;
  category: string;
  title?:   string;
  reason?:  string;
  city?:    string;
  data?:    Record<string, unknown>;
}

/**
 * Trips §17.2 (census-trips TR319): the trip's priority switch as the brief
 * consulted it. `suppressed` means commercial and entertainment items were
 * withheld because the trip needs attention; `consulted: false` means the
 * switch could not be read and nothing was withheld.
 */
export interface CompassBriefAttention {
  consulted: boolean;
  tripId: string | null;
  mode: 'NORMAL' | 'AT_RISK' | 'SAFETY_EVENT' | null;
  suppressed: boolean;
  reason: 'TRIP_DISRUPTION_SUPPRESSED' | null;
  withheld: number;
  detail: string | null;
  info: string | null;
}

export interface CompassRecommendationsResponse {
  recommendations: CompassRecommendation[];
  surface: string;
  /** Present only on the trip surface. */
  attention?: CompassBriefAttention; /** What the server understood of a question for the map, see readCompassAnswer. */ question?: unknown; /** What could not be read: the list then lacks something. */ unreadSources?: string[];
}

export async function fetchCompassRecommendations(params: {
  surface?:   string;
  q?:         string;
  city?:      string; /** The map shows a place without a known city: not the home city then. */ cityUnknown?: boolean;
  limit?:     number;
  startDate?: string;
  endDate?:   string;
  tripId?:    string;
  /**
   * §13 TemporaryIntent addend (Table 9). The flattened
   * IntentRankingContext — intent kind + the two sliders + the horizon the
   * server re-checks. Send these ONLY for a live intent (build them with
   * intentToRankingContext, which returns nulls once the intent has expired);
   * omit them and the server ranks with no intent, exactly as before.
   */
  intent?:         string;
  intentEnergy?:   number;
  intentNovelty?:  number;
  intentExpiresAt?: string;
} = {}, context?: OwnedApiContext): Promise<{ ok: boolean; data?: CompassRecommendationsResponse; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const qs = new URLSearchParams();
    if (params.surface)   qs.set('surface', params.surface);
    if (params.q)         qs.set('q', params.q);
    if (params.city)      qs.set('city', params.city); else if (params.cityUnknown) qs.set('cityUnknown', '1');
    if (params.limit != null) qs.set('limit', String(params.limit));
    if (params.startDate) qs.set('startDate', params.startDate);
    if (params.endDate)   qs.set('endDate', params.endDate);
    if (params.tripId)    qs.set('tripId', params.tripId);
    if (params.intent)               qs.set('intent', params.intent);
    if (params.intentEnergy != null) qs.set('intentEnergy', String(params.intentEnergy));
    if (params.intentNovelty != null) qs.set('intentNovelty', String(params.intentNovelty));
    if (params.intentExpiresAt)      qs.set('intentExpiresAt', params.intentExpiresAt);
    qs.set('tzOffsetMinutes', String(deviceTzOffsetMinutes()));
    const path = `/api/compass/recommendations?${qs.toString()}`;
    const r = context ? await fetchOwnedApi(path, context) : await authedFetch(path);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    return { ok: true, data: await r.json() };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Trip brief (surface=trip shorthand) ───────────────────────────────────────

export async function fetchCompassTripBrief(params: {
  tripId:     string;
  city?:      string;
  startDate?: string;
  endDate?:   string;
  limit?:     number;
}): Promise<{ ok: boolean; data?: CompassRecommendationsResponse; error?: string }> {
  return fetchCompassRecommendations({
    surface:   'trip',
    city:      params.city,
    startDate: params.startDate,
    endDate:   params.endDate,
    limit:     params.limit ?? 6,
    tripId:    params.tripId,
  });
}

// ── Create suggestions ────────────────────────────────────────────────────────

export interface CompassCreateSuggestion {
  category: string;
  vibe:     string;
  reason:   string;
}

export async function postCompassCreateSuggestions(params: {
  type: 'event';
  titleDraft: string;
}): Promise<{ ok: boolean; suggestions?: CompassCreateSuggestion[]; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = await authedFetch('/api/compass/create-suggestions', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const data = await r.json();
    return { ok: true, suggestions: data.suggestions ?? [] };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Compass context (city switcher) ───────────────────────────────────────────

export async function postCompassContext(params: {
  city?: string;
  country?: string;
  contextState?: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const body: Record<string, string> = {};
    if (params.city)         body['city']          = params.city;
    if (params.country)      body['country']        = params.country;
    if (params.contextState) body['context_state']  = params.contextState;
    const r = await authedFetch('/api/compass/context', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Compass settings ─────────────────────────────────────────────────────────

export interface CompassSettings {
  use_location?: boolean;
  use_chosen_city?: boolean;
  use_trip_data?: boolean;
  use_saved_items?: boolean;
  use_history?: boolean;
  show_buddy_recommendations?: boolean;
  show_people_recommendations?: boolean;
  allow_smart_notifications?: boolean;
  onboarding_completed?: boolean;
  onboarding_completed_at?: string; current_city?: string | null; /** The city could not be read: it is not known that there is none. */ current_city_unavailable?: boolean;
  updated_at?: string;
}

// ── Compass Sense (Phase 11) ─────────────────────────────────────────────────

export type CompassSensePresence = 'passive' | 'aware' | 'active';

export interface CompassSenseSettings {
  presenceLevel: CompassSensePresence;
  categories: Record<string, boolean>;
}

export interface CompassSenseSettingsResult {
  ok: boolean;
  data?: CompassSenseSettings;
  compassEnabled?: boolean;
  error?: string;
}

export async function fetchCompassSenseSettings(): Promise<CompassSenseSettingsResult> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = await authedFetch('/api/compass/sense/settings');
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    if (body.compassEnabled === false) return { ok: true, compassEnabled: false };
    return { ok: true, compassEnabled: true, data: body.settings };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export async function putCompassSenseSettings(
  patch: { presenceLevel?: CompassSensePresence; categories?: Record<string, boolean> },
): Promise<CompassSenseSettingsResult> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = await authedFetch('/api/compass/sense/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    if (body.compassEnabled === false) return { ok: true, compassEnabled: false };
    return { ok: true, compassEnabled: true, data: body.settings };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Compass Live (Phase 12) ──────────────────────────────────────────────────

export interface CompassLivePlanItem {
  id: string;
  title: string;
  startsAt: string | null;
}

export interface CompassLiveSessionEvent {
  at: string;
  kind: string;
  detail: string;
}

export interface CompassLiveContext {
  city: string | null;
  tripId: string | null;
  currentStop: CompassLivePlanItem | null;
  nextItem: CompassLivePlanItem | null;
  minutesToNext: number | null;
  recentEvents: CompassLiveSessionEvent[];
  updatedAt: string;
}

export interface CompassLiveSession {
  id: string;
  status: 'active' | 'ended';
  context: CompassLiveContext;
  checksRun: number;
  nudgesDelivered: number;
  startedAt: string;
}

export interface CompassLiveNudge {
  type: string;
  title: string;
  body: string;
  actionUrl: string;
}

export interface CompassLiveSummary {
  durationMinutes: number;
  checksRun: number;
  nudgesDelivered: number;
  eventsRecorded: number;
  stopsReached: number;
  city: string | null;
}

export interface CompassLiveResult {
  ok: boolean;
  compassEnabled?: boolean;
  active?: boolean;
  session?: CompassLiveSession | null;
  delivered?: CompassLiveNudge[];
  summary?: CompassLiveSummary | null;
  error?: string; partial?: boolean; failedSources?: string[]; // census-compass §32: a live check names the Sense sources it could not read
}

async function liveCall(path: string, method: 'GET' | 'POST'): Promise<CompassLiveResult> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = await authedFetch(path, method === 'POST' ? { method } : undefined);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    if (body.compassEnabled === false) return { ok: true, compassEnabled: false };
    return {
      ok: true,
      compassEnabled: true,
      active: Boolean(body.active),
      session: body.session ?? null,
      delivered: body.delivered ?? [],
      summary: body.summary ?? null, ...(body.partial === true || Array.isArray(body.failedSources) ? { partial: true, failedSources: Array.isArray(body.failedSources) ? body.failedSources.map(String) : ['unknown'] } : {}),
    };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export function fetchCompassLiveSession(): Promise<CompassLiveResult> {
  return liveCall('/api/compass/live/session', 'GET');
}
export function startCompassLive(): Promise<CompassLiveResult> {
  return liveCall('/api/compass/live/start', 'POST');
}
export function stopCompassLive(): Promise<CompassLiveResult> {
  return liveCall('/api/compass/live/stop', 'POST');
}
export function checkCompassLive(): Promise<CompassLiveResult> {
  return liveCall('/api/compass/live/check', 'POST');
}

// ── Trip Autopilot / Heartbeat (Phase 13) ────────────────────────────────────

export interface TripHeartbeatIssue {
  type: string;
  severity: 'watch' | 'attention' | 'high';
  itemIds: string[];
  reason: string;
}

export interface TripHeartbeatRisk {
  type: string;
  label: string;
  detail: string;
}

export interface TripHeartbeat {
  status: 'healthy' | 'attention' | 'at_risk' | 'unknown';
  issues: TripHeartbeatIssue[];
  risks: TripHeartbeatRisk[];
  pendingProposals: number | null;
  itemCounts: { fixed: number; flexible: number; optional: number; total: number } | null;
  nextItem: { id: string; title: string; startsAt: string | null; dayDate: string | null } | null;
  unreadSources: string[];
}

export interface AutopilotProposalChange {
  itemId: string;
  title: string;
  lockType: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export interface AutopilotProposal {
  id: string;
  issueType: string;
  severity: string;
  reason: string;
  changes: AutopilotProposalChange[];
  status: 'pending' | 'confirmed' | 'declined' | 'expired';
  createdAt: string;
  resolvedAt: string | null;
}

export interface TripHeartbeatResult {
  ok: boolean;
  compassEnabled?: boolean;
  heartbeat?: TripHeartbeat;
  error?: string;
}

export async function fetchTripHeartbeat(tripId: string): Promise<TripHeartbeatResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const r = await authedFetch(`/api/trips/${tripId}/heartbeat`);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    if (body.compassEnabled === false) return { ok: true, compassEnabled: false };
    return { ok: true, compassEnabled: true, heartbeat: body.heartbeat };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export async function runTripAutopilotCheck(tripId: string): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const r = await authedFetch(`/api/trips/${tripId}/autopilot/check`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    return r.ok ? { ok: true } : { ok: false, error: `http_${r.status}` };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export async function fetchAutopilotProposals(
  tripId: string,
): Promise<{ ok: boolean; proposals?: AutopilotProposal[]; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const r = await authedFetch(`/api/trips/${tripId}/autopilot/proposals`);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    return { ok: true, proposals: body.proposals ?? [] };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export async function resolveAutopilotProposal(
  proposalId: string,
  action: 'confirm' | 'decline',
): Promise<{ ok: boolean; applied?: number; blocked?: string[]; /** What it was to repair is gone. */ expired?: boolean; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const r = await authedFetch(`/api/autopilot/proposals/${proposalId}/${action}`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    if (!r.ok) return { ok: false, error: r.status === 409 && (await r.json().catch(() => null))?.status === 'pending' ? 'under_way' : `http_${r.status}` };
    const body = await r.json();
    return { ok: true, applied: body.applied, blocked: body.blocked, expired: body.status === 'expired' };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export interface AutopilotSettings {
  enabled: boolean;
  allowMoveFlexible: boolean;
  allowMoveOptional: boolean;
  allowRemoveOptional: boolean;
}

export interface AutopilotSettingsResult {
  ok: boolean;
  compassEnabled?: boolean;
  settings?: AutopilotSettings;
  error?: string;
}

export async function fetchAutopilotSettings(tripId: string): Promise<AutopilotSettingsResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const r = await authedFetch(`/api/trips/${tripId}/autopilot/settings`);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    if (body.compassEnabled === false) return { ok: true, compassEnabled: false };
    return { ok: true, compassEnabled: true, settings: body.settings };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export async function putAutopilotSettings(
  tripId: string,
  patch: Partial<AutopilotSettings>,
): Promise<AutopilotSettingsResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const r = await authedFetch(`/api/trips/${tripId}/autopilot/settings`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    if (body.compassEnabled === false) return { ok: true, compassEnabled: false };
    return { ok: true, compassEnabled: true, settings: body.settings };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export interface CompassSettingsResult {
  ok: boolean;
  data?: CompassSettings;
  stored?: boolean;
  error?: string;
}

export async function fetchCompassSettings(session?: MessagingOwnerRequest): Promise<CompassSettingsResult> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  const owner = currentDiscoveryScope();
  try {
    const r = session
      ? await fetchOwnedApi('/api/compass/settings', { owner: session })
      : await authedFetch('/api/compass/settings', { cache: 'no-store' }, owner);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    if (!isCurrentDiscoveryScope(owner)) return { ok: false, error: 'session_changed' };
    if (!body?.settings || typeof body.settings !== 'object') return { ok: false, error: 'invalid_settings' };
    return { ok: true, data: body.settings, stored: body.stored };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export async function patchCompassSettings(
  patch: Partial<CompassSettings>,
  session?: MessagingOwnerRequest,
): Promise<CompassSettingsResult> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  const owner = currentDiscoveryScope();
  try {
    const r = session
      ? await fetchOwnedApi('/api/compass/settings', { owner: session, method: 'PATCH', body: patch })
      : await authedFetch('/api/compass/settings', { method: 'PATCH', body: JSON.stringify(patch) }, owner);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    if (!isCurrentDiscoveryScope(owner)) return { ok: false, error: 'session_changed' };
    // The settings screen invalidates once for the entire decision, including
    // ambiguous outcomes. Other callers retain the existing success path.
    if (!session && patch.show_people_recommendations !== undefined) invalidateDiscoveryCaches();
    if (body?.refreshRequired || !body?.settings ||
        !Object.entries(patch).every(([key, value]) => body.settings[key] === value)) {
      return { ok: false, error: 'refresh_required' };
    }
    return { ok: true, data: body.settings };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export async function deleteCompassContext(session?: MessagingOwnerRequest): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = await fetchOwnedApi('/api/compass/context', { owner: session, method: 'DELETE' });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    return { ok: (await r.json())?.ok === true };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

/** Semantic version of the Compass ranking engine used in analytics events. */
export const COMPASS_ENGINE_VERSION = '1.0';

// ── Analytics ─────────────────────────────────────────────────────────────────

export type CompassAnalyticsEventName =
  | 'compass_card_viewed'
  | 'compass_card_tapped'
  | 'compass_feedback_submitted'
  | 'compass_settings_changed'
  | 'compass_onboarding_completed'
  | 'compass_onboarding_skipped';

export interface CompassAnalyticsEvent {
  event_name: CompassAnalyticsEventName;
  compass_engine_version?: string;
  item_id?: string;
  item_type?: string;
  section_name?: string;
  city?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Fire-and-forget analytics event write.
 * Never throws. No private fields or coordinates.
 */
export async function postCompassAnalyticsEvent(
  event: CompassAnalyticsEvent,
  session?: MessagingOwnerRequest,
): Promise<void> {
  if (!isSupabaseConfigured || !apiBase()) return;
  try {
    if (session) {
      await fetchOwnedApi('/api/compass/analytics', { owner: session, method: 'POST', body: event });
      return;
    }
    await authedFetch('/api/compass/analytics', {
      method: 'POST',
      body: JSON.stringify(event),
    });
  } catch {
    // fire-and-forget
  }
}

// ── Buddy matches ─────────────────────────────────────────────────────────────

export interface CompassBuddyData {
  userId: string;
  verified: boolean;
  averageRating: number | null;
  reviewCount: number;
  languages: string[];
  categories: string[];
  coverPhotoUrl: string | null;
  hourlyRateUsd: number | null;
  availabilityStatus: 'available_today' | 'available_this_week' | 'not_available';
  reasonCode: string;
}

export interface CompassBuddyResult {
  id: string;
  type: 'buddy';
  category: string;
  title: string | null;
  reason: string;
  city: string | null;
  data: CompassBuddyData;
}

export interface CompassBuddyMatchesResult {
  ok: boolean;
  data?: CompassBuddyResult[];
  disabled?: boolean;
  error?: string;
}

export async function fetchCompassBuddyMatches(params: {
  city?: string | null;
  limit?: number;
} = {}): Promise<CompassBuddyMatchesResult> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured() as CompassBuddyMatchesResult;
  try {
    const qs = new URLSearchParams({ surface: 'buddy' });
    if (params.city) qs.set('city', params.city);
    if (params.limit != null) qs.set('limit', String(params.limit));
    qs.set('tzOffsetMinutes', String(deviceTzOffsetMinutes()));
    const r = await authedFetch(`/api/compass/recommendations?${qs.toString()}`);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    if (body.disabled) return { ok: true, data: [], disabled: true };
    return { ok: true, data: (body.recommendations ?? []) as CompassBuddyResult[] };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Traveler matches ──────────────────────────────────────────────────────────

export interface CompassTravelerData {
  userId: string;
  username: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  homeCity: string | null;
  isPrivate: boolean;
  verified: boolean;
  sharedInterests: string[];
  reasonCode: string;
  followStatus: 'following' | 'requested' | 'not_following';
}

export interface CompassTravelerResult {
  id: string;
  type: 'traveler';
  category: 'traveler';
  title: string | null;
  reason: string;
  city: string | null;
  data: CompassTravelerData;
}

export interface CompassTravelerMatchesResult {
  ok: boolean;
  data?: CompassTravelerResult[];
  disabled?: boolean;
  error?: string;
}

export async function fetchCompassTravelerMatches(params: {
  city?: string | null;
  limit?: number;
} = {}): Promise<CompassTravelerMatchesResult> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured() as CompassTravelerMatchesResult;
  const owner = currentDiscoveryScope();
  try {
    const qs = new URLSearchParams({ surface: 'traveler' });
    if (params.city) qs.set('city', params.city);
    if (params.limit != null) qs.set('limit', String(params.limit));
    qs.set('tzOffsetMinutes', String(deviceTzOffsetMinutes()));
    const r = await authedFetch(`/api/compass/recommendations?${qs.toString()}`, {}, owner);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    if (!isCurrentDiscoveryScope(owner)) return { ok: false, error: 'session_changed' };
    if (body.disabled) return { ok: true, data: [], disabled: true };
    return { ok: true, data: (body.recommendations ?? []) as CompassTravelerResult[] };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Telegraph surface ─────────────────────────────────────────────────────────

export interface CompassTelegraphCard {
  id:          string;
  type:        'event' | 'place' | 'hidden_gem' | 'activity' | string;
  title:       string | null;
  city:        string | null;
  category:    string | null;
  description: string | null;
  imageUrl:    string | null;
  data?:       Record<string, unknown>;
}

export interface CompassTelegraphResult {
  ok:           boolean;
  cards?:       CompassTelegraphCard[];
  city?:        string | null;
  flagDisabled?: boolean;
  error?:       string;
}

/**
 * Fetch Compass recommendation cards for the Ask Compass chip in Telegraph.
 * Returns up to 4 cards relevant to the chat thread context.
 * Returns flagDisabled=true when the compass_telegraph flag is off.
 */
export async function fetchCompassTelegraphCards(
  threadId: string,
): Promise<CompassTelegraphResult> {
  if (!isSupabaseConfigured || !apiBase()) {
    return { ok: false, error: 'not_configured' };
  }
  try {
    const qs = new URLSearchParams({ threadId, tzOffsetMinutes: String(deviceTzOffsetMinutes()) });
    const r = await authedFetch(`/api/compass/telegraph?${qs.toString()}`);
    if (r.status === 404 || r.status === 403) {
      const body = await r.json().catch(() => ({}));
      if ((body as any)?.error === 'feature_disabled') {
        return { ok: true, cards: [], flagDisabled: true };
      }
      return { ok: false, error: r.status === 403 ? 'forbidden' : `http_${r.status}` };
    }
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    return {
      ok:    true,
      cards: (body.cards ?? []) as CompassTelegraphCard[],
      city:  body.city ?? null,
    };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

/**
 * Lightweight flag check: returns true when COMPASS_TELEGRAPH is enabled for
 * this thread. Returns false when the flag is off or on any network/auth error.
 * Use this to gate the Ask Compass chip without loading full card data.
 */
export async function checkCompassTelegraphAvailable(threadId: string): Promise<boolean> {
  const result = await fetchCompassTelegraphCards(threadId);
  return result.ok && !result.flagDisabled;
}

// Recommendations carry private context and issued tokens. Never replay
// user-only disk entries across sign-ins or persist a new response there.
export interface CompassFeedScope {
  owner: MessagingOwnerRequest;
  section: string;
  city?: string | null;
}
const FEED_CACHE_PREFIX = 'compass_feed_cache:';
const feedPages = new Map<string, { owner: MessagingOwnerRequest; feed: CompassFeedResponse; at: number }>();
onDiscoveryScopeChange(() => feedPages.clear());

function feedKey(scope: CompassFeedScope): string {
  return JSON.stringify([scope.owner.ownerId, scope.section, scope.city ?? null, deviceTzOffsetMinutes()]);
}

async function removeLegacyFeed(userId: string) {
  try { await getStorage()?.removeItem(FEED_CACHE_PREFIX + userId); } catch { /* Never read it back. */ }
}

export async function getCachedFeed(userId: string, scope: CompassFeedScope): Promise<CompassFeedResponse | null> {
  if (!scope.owner.isCurrent() || scope.owner.ownerId !== userId) return null;
  void removeLegacyFeed(userId);
  const key = feedKey(scope);
  const page = feedPages.get(key);
  if (!page) return null;
  const age = Date.now() - page.at;
  if (!page.owner.isCurrent() || page.owner.sessionId !== scope.owner.sessionId || age < 0 || age >= 60_000) {
    feedPages.delete(key);
    return null;
  }
  return page.feed;
}

export async function setCachedFeed(userId: string, feed: CompassFeedResponse, scope: CompassFeedScope): Promise<void> {
  if (!scope.owner.isCurrent() || scope.owner.ownerId !== userId) return;
  const key = feedKey(scope);
  feedPages.delete(key);
  if (feed.fallback || feed.compassEnabled === false || feed.sections.some(row => row.name !== scope.section)) return;
  if (feedPages.size >= 8) feedPages.delete(feedPages.keys().next().value!);
  feedPages.set(key, { owner: scope.owner, feed, at: Date.now() });
}

/** Logout clears every section for this account. A denied request retires its page. */
export async function clearCachedFeed(userId: string, scope?: CompassFeedScope): Promise<void> {
  if (scope) {
    if (scope.owner.isCurrent() && scope.owner.ownerId === userId) feedPages.delete(feedKey(scope));
    return;
  }
  for (const [key, page] of feedPages) {
    if (page.owner.ownerId === userId) feedPages.delete(key);
  }
  await removeLegacyFeed(userId);
}

// ── Phase 6: Compass Remembers — layered memory ───────────────────────────────

export type CompassMemoryScope = 'session' | 'trip' | 'long_term' | 'circle';

export interface CompassMemory {
  id:             string;
  userId:         string;
  scope:          CompassMemoryScope;
  circleOwnerId:  string | null;
  tripId:         string | null;
  conversationId: string | null;
  category:       string;
  content:        string;
  source:         'taught' | 'compressed' | 'inferred';
  confidence:     number;
  createdAt:      string;
  updatedAt:      string;
}

function validOwnedMemory(row: CompassMemory, ownerId: string) {
  return row?.userId === ownerId && typeof row.id === 'string' && !!row.id.trim()
    && typeof row.content === 'string' && !!row.content.trim() && typeof row.category === 'string'
    && typeof row.updatedAt === 'string' && Number.isFinite(Date.parse(row.updatedAt))
    && ['trip', 'session', 'long_term', 'circle'].includes(row.scope)
    && (row.scope === 'circle' ? typeof row.circleOwnerId === 'string' && !!row.circleOwnerId.trim()
      : row.circleOwnerId === null);
}

export async function fetchCompassMemories(
  scope?: CompassMemoryScope,
  context: OwnedApiContext = {},
): Promise<{ ok: boolean; data?: CompassMemory[]; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const qs = scope ? `?scope=${encodeURIComponent(scope)}` : '';
    const owner = context.owner ?? captureObservedOwnerSnapshot();
    if (!owner) return { ok: false, error: 'session_changed' };
    const r = await fetchOwnedApi(`/api/compass/me/memories${qs}`, { ...context, owner });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    const rows: CompassMemory[] = body.memories;
    if (!Array.isArray(rows) || !rows.every(row => validOwnedMemory(row, owner.ownerId)
      && (!scope || row.scope === scope)) || new Set(rows.map(row => row.id)).size !== rows.length) {
      return { ok: false, error: 'invalid_memories' };
    }
    return { ok: true, data: rows };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

/** "Teach My Compass": turn an explicit statement into a structured preference. */
export async function teachCompassMemory(
  statement: string,
  opts: { circleOwnerId?: string } = {},
  context: OwnedApiContext = {},
): Promise<{ ok: boolean; data?: CompassMemory; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const owner = context.owner ?? captureObservedOwnerSnapshot();
    if (!owner) return { ok: false, error: 'session_changed' };
    const r = await fetchOwnedApi('/api/compass/me/memories/teach', {
      ...context, owner, method: 'POST', body: { statement, ...opts },
    });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    return validOwnedMemory(body.memory, owner.ownerId)
      ? { ok: true, data: body.memory }
      : { ok: false, error: 'invalid_memory' };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export async function updateCompassMemory(
  memoryId: string,
  patch: { content?: string; category?: string },
  context: OwnedApiContext & { reviewedAt?: string } = {},
): Promise<{ ok: boolean; data?: CompassMemory; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const owner = context.owner ?? captureObservedOwnerSnapshot();
    if (!owner) return { ok: false, error: 'session_changed' };
    const r = await fetchOwnedApi(`/api/compass/me/memories/${encodeURIComponent(memoryId)}`, {
      ...context, owner, method: 'PATCH', body: patch,
      headers: context.reviewedAt ? { 'If-Match': JSON.stringify(context.reviewedAt) } : {},
    });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    return validOwnedMemory(body.memory, owner.ownerId)
      ? { ok: true, data: body.memory }
      : { ok: false, error: 'invalid_memory' };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

export async function forgetCompassMemory(
  memoryId: string,
  context: OwnedApiContext & { reviewedAt?: string } = {},
): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = await fetchOwnedApi(`/api/compass/me/memories/${encodeURIComponent(memoryId)}`, {
      ...context, method: 'DELETE',
      headers: context.reviewedAt ? { 'If-Match': JSON.stringify(context.reviewedAt) } : {},
    });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    return (await r.json())?.forgotten === true ? { ok: true } : { ok: false, error: 'invalid_receipt' };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Compass Home (Phase 10) ───────────────────────────────────────────────────

export interface CompassHomeEvent {
  id:       string;
  title:    string;
  city:     string | null;
  country:  string | null;
  startsAt: string | null;
  /** The zone of the event's place. Missing from an older server. */
  timezone?: string | null;
  category: string | null;
}

export interface CompassHomePerson {
  label:           string;
  handle:          string | null;
  status:          string;
  statusLabel:     string | null;
  approximateArea: string | null;
  venue:           string | null;
  context:         { type: string; title: string } | null;
}

export interface CompassHomeResponse {
  compassEnabled: boolean;
  fallback:       boolean; /** Per section: did the server get an answer? An older one does not say. */ sources?: Partial<Record<'bestNextMove' | 'circleActivity' | 'startingSoon' | 'tonightVibe' | 'weatherWindow', 'ok' | 'unavailable'>>;
  timeOfDay?:    'morning' | 'afternoon' | 'evening' | 'night';
  contextState?:  string;
  city?:          string | null;
  bestNextMove?:  {
    id:             string;
    type:           string;
    title:          string | null;
    category:       string | null;
    city:           string | null;
    data:           Record<string, unknown> | null;
    explanationKey: string | null;
  } | null;
  circleActivity?: { people: CompassHomePerson[] } | null;
  startingSoon?:   CompassHomeEvent[] | null;
  tonightVibe?:    { headline: string; events: CompassHomeEvent[] } | null;
  weatherWindow?:  {
    city:     string;
    date:     string;
    summary:  string;
    maxTempC: number;
    minTempC: number;
    precipMm: number;
    headline: string;
  } | null;
}

export async function fetchCompassHome(): Promise<{
  ok: boolean;
  data?: CompassHomeResponse;
  error?: string;
}> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    // Send the device's real UTC offset so time-of-day buckets follow the
    // traveler's clock (JS getTimezoneOffset() is inverted: UTC+8 → -480).
    const tzOffsetMinutes = -new Date().getTimezoneOffset();
    const r = await authedFetch(`/api/compass/home?tzOffsetMinutes=${tzOffsetMinutes}`);
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    return { ok: true, data: await r.json() };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

// ── Memory + Experience Intelligence (derived memory, migrations 2183-2197) ─────
// The projected-memory contract: Rediscovery (§8), plus view / feedback / export
// / reset (§17). Everything here is empty until the server's `memory_projection`
// flag is on and the projector has populated memory_projections — so the client
// surfaces render graceful empty states, never errors, when nothing comes back.

/** Why a rediscovered memory is being resurfaced now. */
export type RediscoverReason = 'been_here_before' | 'you_saved' | 'you_know' | 'relevant';

/** A memory resurfaced on returning to a city (GET /memory/rediscover). */
export interface RediscoverMemory {
  id: string;
  memory_type: string;
  subject_type: string;
  subject_id: string;
  content: string;
  confidence: number;
  reason: RediscoverReason;
}

/** A currently-served projected memory (GET /memory). */
export interface ProjectedMemory {
  id: string;
  memory_type: string;
  subject_type: string;
  subject_id: string;
  content: string;
  confidence: number;
  last_supported_at: string | null;
  valid_from: string | null;
}

/** A row from the full export (GET /memory/export) — includes suppressed/decayed. */
export interface ExportedMemory {
  memory_type: string;
  subject_type: string;
  subject_id: string;
  content: string;
  confidence: number;
  state: string;
  sensitivity?: string;
  visibility?: string;
  retention_class?: string;
  valid_from: string | null;
  valid_to: string | null;
  last_supported_at: string | null;
  suppressed_by?: unknown;
}

/** Feedback the user can give on a single derived memory. */
export type MemoryFeedbackKind = 'hide' | 'forget' | 'incorrect' | 'not_interested' | 'already_known';

/** Memory classes that a reset can be scoped to (omit for a full reset). */
export type MemoryClass = 'episodic' | 'semantic' | 'social' | 'place' | 'intent';

export interface MemoryResetResult {
  reset: boolean;
  projectionsCleared: number;
  eventsCleared: number;
  feedbackKept: number;
}

/**
 * Rediscovery (§8) — on returning to a city, the user's prior memory that
 * matters now, each tagged with a `reason`. Empty array (not an error) when
 * there is nothing to resurface.
 */
export async function fetchRediscover(
  city: string,
  limit = 20,
): Promise<{ ok: boolean; data?: RediscoverMemory[]; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  if (!city.trim()) return { ok: false, error: 'no_city' };
  try {
    const r = await authedFetch(
      `/api/compass/me/memory/rediscover?city=${encodeURIComponent(city.trim())}&limit=${limit}`,
    );
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    return { ok: true, data: (body.rediscover ?? []) as RediscoverMemory[] };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

/**
 * View (§17/§10) — the ranked projected memories currently served on a surface.
 */
export async function fetchProjectedMemories(
  surface: 'compass' | 'discovery' | 'passport' = 'compass',
  limit = 50,
): Promise<{ ok: boolean; data?: ProjectedMemory[]; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = await authedFetch(
      `/api/compass/me/memory?surface=${encodeURIComponent(surface)}&limit=${limit}`,
    );
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    return { ok: true, data: (body.memories ?? []) as ProjectedMemory[] };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

/**
 * Feedback (§17) — hide / forget / incorrect / not_interested / already_known
 * on one memory. Pass `projectionId` (preferred — ownership is enforced server
 * side) or a durable `subjectType`+`subjectId` pair.
 */
export async function postMemoryFeedback(body: {
  kind: MemoryFeedbackKind;
  projectionId?: string;
  subjectType?: string;
  subjectId?: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = await authedFetch('/api/compass/me/memory/feedback', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

/**
 * Export (§17) — everything derived about the user, including suppressed and
 * decayed rows and what suppresses them.
 */
export async function fetchMemoryExport(): Promise<{ ok: boolean; data?: ExportedMemory[]; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = await authedFetch('/api/compass/me/memory/export');
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    return { ok: true, data: (body.memories ?? []) as ExportedMemory[] };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

/**
 * Reset (§17) — clear the derived picture (all classes, or only the ones given).
 * Destructive: rebuilds personalization from scratch. Previous "forget" choices
 * survive (feedbackKept), so suppressed memory is never resurrected.
 */
export async function postMemoryReset(
  memoryTypes?: MemoryClass[],
): Promise<{ ok: boolean; data?: MemoryResetResult; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return notConfigured();
  try {
    const r = await authedFetch('/api/compass/me/memory/reset', {
      method: 'POST',
      body: JSON.stringify(memoryTypes && memoryTypes.length ? { memoryTypes } : {}),
    });
    if (!r.ok) return { ok: false, error: `http_${r.status}` };
    const body = await r.json();
    return {
      ok: true,
      data: {
        reset: Boolean(body.reset),
        projectionsCleared: Number(body.projectionsCleared ?? 0),
        eventsCleared: Number(body.eventsCleared ?? 0),
        feedbackKept: Number(body.feedbackKept ?? 0),
      },
    };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}

/** A served Compass place is a community record, not a canonical location. */
export async function readCompassPlace(id: string, context: OwnedApiContext) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return null;
  try {
    const result = await fetchOwnedApi('/api/compass/places/' + id, context);
    if (!result.ok) return null;
    const place = (await result.json())?.place;
    if (place?.id !== 'db/' + id || typeof place.name !== 'string' || !place.name.trim() ||
        typeof place.category !== 'string') return null;
    return place as import('./discovery.ts').DiscoveryPlace & { city?: string };
  } catch { return null; }
}

/** Only the visible pick that received an acknowledged Collections save can earn credit. */
export function reportCompassPlaceSaved(recommendationId: string, itemId: string, session: MessagingOwnerRequest): void {
  if (!session.isCurrent() || !recommendationId || !itemId || !isSupabaseConfigured || !apiBase()) return;
  void fetchOwnedApi('/api/compass/outcomes', {
    owner: session, method: 'POST', body: { recommendationId, itemId, stage: 'saved' },
  }).catch(() => { /* The bookmark is already durable even when attribution fails. */ });
}
