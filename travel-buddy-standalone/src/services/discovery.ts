/** Discovery service — fetches place data from /api/discovery. Destination-scoped, category-filtered. Anonymous
 *  when signed out; sent WITH the viewer's token when signed in, and device-cached per viewer (VIEWER SCOPE, foot of file). */
// The token helper is required LAZILY in freshToken below: a static apiToken → lib/supabase → react-native edge would stop
// this module loading (and type-checking) under Node, where the route→client leg drives it (census-discovery §60, DC-33).
import { searchCityName } from '../lib/searchCityName.ts';
import type { DiscoveryEventPost } from '../types/discovery.ts';
import { openDiscoveryLease, currentDiscoveryScope, isCurrentDiscoveryRequest, viewerKeyForToken, isCurrentDiscoveryScope, isLeaseViewerCurrent, onDiscoveryScopeChange, VIEWER_CHANGED_ERROR, type DiscoveryLease, type DiscoveryScope } from './discoveryViewerScope.ts';
import { stampCandidateReceipt } from '../features/discovery/candidateProjection.ts';
import { placeLiveAnchorOf, liveCoordParam, type PlaceLiveAnchor } from '../features/discovery/placeLiveAnchor.ts';
import { requestDeadline } from '../lib/requestDeadline.ts'; import { beginVisiblePage, readFirstPage, readInBackground, visiblePagesSettled } from './discoveryRequests.ts';
import { stagingStartup } from '../lib/stagingWake.ts';
const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

function privateRead(token: string | null, signal?: AbortSignal): RequestInit & { cache: 'no-store' } {
  return {
    cache: 'no-store',
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    ...(signal ? { signal } : {}),
  };
}

async function freshToken(): Promise<string | null> {
  try {
    return await (_tokenSourceForTests ?? (require('./apiToken.ts') as { freshToken: () => Promise<string | null> }).freshToken)();  // lib/sentry.ts's deferred require()
  } catch {
    return null;
  }
}

// ── Refusals ──────────────────────────────────────────────────────────────────
//
// OWNER RULING, 2026-09-14, verbatim:
//
//   "Add upstream_unavailable for upstream dependency failures. Do not cache
//    rate limits or outages as 'this location does not exist.' Verify that
//    clients recognize refusal responses, preserve existing bookmarks on read
//    failures, and exclude failed responses from exposure accounting. A
//    distinguishable response body alone is insufficient if consumers still
//    treat it as successful empty data."
//
// The server (api-server/src/lib/discoveryRefusal.ts) answers an internal
// failure with the SAME 200 envelope a genuinely empty city gets, plus a
// `refusal` key naming what broke. Until this type existed, every function
// below cast the body to a type with no `refusal` member and returned the same
// value for both — so the server told the truth and the client discarded it.
// That is the last sentence of the ruling, and it is the reason this block is
// here rather than a comment saying the server handles it.
//
// A REFUSAL IS NOT AN ERROR FROM THE TRANSPORT'S POINT OF VIEW. The request
// succeeded; the ANSWER is "we did not look". Callers therefore keep `ok: true`
// where they had it and must branch on `refusal` — which is what makes the
// distinction reach the screen instead of being swallowed by a catch.

/**
 * `11` §9's six classes plus `upstream_unavailable`, the seventh the owner
 * added on 2026-09-14 for dependencies this product calls but does not operate
 * (Nominatim, Overpass). Kept as a union of literals rather than `string` so a
 * typo in a `switch` is a compile error, and widened with `(string & {})` so an
 * unknown class the server adds later degrades to "some refusal" instead of
 * failing to parse.
 */
export type DiscoveryRefusalClass =
  | 'validation'
  | 'authorization'
  | 'constraint_mismatch'
  | 'transient_db'
  | 'feature_disabled'
  | 'unsupported_surface'
  | 'upstream_unavailable';

export interface DiscoveryRefusal {
  class: DiscoveryRefusalClass | (string & {});
  code: string;
  route: string;
  /**
   * "nothing" — the collection in this body is empty BECAUSE of the failure.
   *             Nothing was served; nothing here is exposure.
   * "partial" — part of the collection is a real result and WAS served. Those
   *             items are genuine exposure and must not be discarded.
   */
  coverage: 'nothing' | 'partial';
  /** Which of the route's sources failed, when it has more than one. */
  failedSources?: string[];
}

/**
 * Read `refusal` off any Discovery envelope.
 *
 * Deliberately tolerant: an envelope with no refusal returns `undefined` (the
 * overwhelmingly common case and the one that must stay free), and a malformed
 * refusal is treated as no refusal rather than crashing a screen — a parser
 * that throws on the failure path turns a degraded surface into a blank one.
 */
export function parseRefusal(body: unknown): DiscoveryRefusal | undefined {
  const r = (body as { refusal?: unknown } | null | undefined)?.refusal;
  if (!r || typeof r !== 'object') return undefined;
  const o = r as Record<string, unknown>;
  if (typeof o.class !== 'string' || typeof o.code !== 'string') return undefined;
  return {
    class:    o.class,
    code:     o.code,
    route:    typeof o.route === 'string' ? o.route : '',
    coverage: o.coverage === 'partial' ? 'partial' : 'nothing',
    ...(Array.isArray(o.failedSources)
      ? { failedSources: o.failedSources.filter((x): x is string => typeof x === 'string') }
      : {}),
  };
}

/** True when the body carries NOTHING because it failed — not an empty result. */
export function refusedEverything(refusal?: DiscoveryRefusal): boolean {
  return refusal !== undefined && refusal.coverage === 'nothing';
}

/**
 * An envelope whose `refusal` is the PARSED one, or absent.
 *
 * The wire key is destructured away first, deliberately. Spreading the raw body
 * and then adding the parsed refusal on top looks equivalent and is not: when
 * the wire carries a malformed `refusal` (a string, a null, an object missing
 * `class`), `parseRefusal` correctly declines it and the raw value survives the
 * spread — so a consumer branching on `data.refusal` would treat garbage as a
 * refusal and hide real results behind a failure notice. Parsing has to REPLACE
 * the field, not sit beside it.
 */
function withParsedRefusal<T extends object>(body: unknown): T & { refusal?: DiscoveryRefusal } {
  const { refusal: _wire, ...rest } = (body ?? {}) as Record<string, unknown>;
  const refusal = parseRefusal(body);
  return { ...(rest as T), ...(refusal ? { refusal } : {}) };
}

export type DiscoveryCategory =
  | 'for_you'
  | 'places'
  | 'food'
  | 'nightlife'
  | 'activities'
  | 'events'
  | 'beaches'
  | 'transport';

export interface DiscoveryPlace {
  /** Source row ID when the map decorates the display ID. */
  recommendationItemId?: string;
  id: string;
  /** Bare public.places uuid for canonical rows — opens /place/<uuid> (living page + Quick Signal). */
  canonicalPlaceId?: string | null;
  name: string;
  category: string;
  type: string | null;
  description: string | null;
  distanceKm: number | null;
  lat: number | null;
  lng: number | null;
  tags: string[];
  address: string | null;
  /** Neighborhood label (when available from the provider). */
  neighborhood?: string | null;
  website: string | null;
  phone: string | null;
  openingHours: string | null;
  rating: number | null;
  isOpenNow: boolean | null;
  /** Community "Worth It" vote count — populated by the discovery listing API. */
  worthItCount?: number | null;
  /** Average community review rating — populated by the discovery listing API. */
  avgRating?: number | null;
  /** Number of community reviews — populated by the discovery listing API. */
  reviewCount?: number | null;
  /**
   * Primary cover image URL. Null / absent means no image is available;
   * UI falls back to category artwork via PlaceCategoryFallback.
   */
  headerImageUrl?: string | null;
  /**
   * How the header image was sourced. Drives the resolver priority ladder and
   * the "AI-generated representation" disclosure label in the UI.
   *   'ai_generated'  — image was produced by the AI visuals pipeline
   *   'provider'      — FSQ / OSM / other third-party photo
   *   'user_upload'   — uploaded directly by the place owner or a traveler
   *   'official'      — official venue photography
   *   'portava_media' — Portava curated media library
   */
  headerImageSource?: 'ai_generated' | 'provider' | 'user_upload' | 'official' | 'portava_media' | null;
  /** Data-source attribution text for the venue detail view. When present,
   *  replaces the default OSM attribution footer. */
  attribution?: string | null;
  /** Nine-category image source classification from the accuracy pipeline
   *  (mirrors ImageSourceType from api-server/src/lib/visuals/types.ts). */
  imageSourceType?: string | null;
  /** Image accuracy assessment from the verification pipeline. */
  accuracyStatus?: string | null;
  /** When true the UI must render a disclaimer alongside the image. */
  disclaimerRequired?: boolean | null;
  /** Disclaimer copy to show when disclaimerRequired is true. */
  disclaimerText?: string | null;
  /**
   * Wikidata entity id (`Q…`) when OSM carries one. Used to surface a
   * structured-data "More info" link in the detail sheet.
   */
  wikidataId?: string | null;
  /**
   * Server-built DiscoveryCandidate projection (Sensing §8): truth class,
   * confidence, freshness, the grounded why-now and `01` §11's reason labels.
   * Typed `unknown` on purpose: it is ADDITIVE and flag-gated (migration 2361,
   * seeded FALSE), and `getDiscoveryPlaces` casts rather than validates the body.
   * `features/discovery/candidateProjection.ts` parses it defensively and is the
   * only thing that should read it (`getDiscoveryPlaces` stamps `receivedAtMs`).
   */
  candidate?: unknown;
  /** DV-46: THIS viewer's exposure id (signed-in serves only). Echoed as `recommendation_id` on
   *  POST /rank-events/outcome, and never shown or cached across viewers (VIEWER SCOPE). */
  recommendationId?: string;
  /**
   * Raw OSM `image` tag value, kept only when it is an absolute http(s) URL.
   * Used as the lowest-priority header image candidate — only shown when no
   * headerImageUrl or FSQ photo is available. May be a Wikimedia page URL
   * rather than a direct image, so it is placed after all other candidates.
   */
  osmImageUrl?: string | null;
  /**
   * True when this card represents a hosted Compass event (an activity/idea
   * with a real start time and RSVP flow), not a resolved venue. Detail UI
   * must never show venue-only affordances (Directions/phone/hours/website)
   * for these unless real coordinates are present, and should frame it as
   * an event rather than a place.
   */
  isCompassEvent?: boolean;
}

export interface DiscoveryFilters {
  radiusKm: number;
  openNow: boolean;
  minRating: number | null;
  sortBy?: string | null;
  /**
   * The intent mode the user chose on the Discovery screen, sent as
   * `?intentMode=` on GET /discovery. Absent / null ⇒ NOT sent, so a request
   * with no selection is byte-identical to one sent before the selector existed.
   * See INTENT MODES below.
   */
  intentMode?: DiscoveryIntentMode | null;
}

// ── INTENT MODES (census-discovery §71, rows A05 / DV-42) ─────────────────────
//
// Sensing §8 (docs/specs/Portava_Sensing_World_Experience_Intelligence_Upgrade_Architecture_v1.txt:137):
// "Support intent modes using the same shared intelligence: Right Now, Tonight,
// Explore, Quiet, Social, High Energy, Nearby, Trip." The server declares the
// same eight ONCE (artifacts/api-server/src/lib/intentModes.ts INTENT_MODES) and
// parses `?intentMode=` on GET /discovery with `parseIntentMode`; the live rank
// that reads it is gated by `discovery_live_rank_enabled` (migration 2850,
// seeded FALSE). The client cannot import a server module, so the list is
// restated here, and artifacts/api-server/src/test/discoveryIntentModeSender.test.ts
// fails if the two ever differ in members, order or labels.
//
// The selection is per-session UI state held by the screen, never persisted:
// `04` §9 names "session intent" as a representation distinct from long-term
// preference, and no spec states a default or a persistence rule.

/** The eight, in the spec's own order. The server's `INTENT_MODES`, byte for byte. */
export const DISCOVERY_INTENT_MODES = [
  'right_now', 'tonight', 'explore', 'quiet', 'social', 'high_energy', 'nearby', 'trip',
] as const;
export type DiscoveryIntentMode = (typeof DISCOVERY_INTENT_MODES)[number];

/** The spec's mode names, verbatim (the server's `INTENT_MODE_LABELS`). Owner-overrulable copy. */
export const DISCOVERY_INTENT_MODE_LABELS: Readonly<Record<DiscoveryIntentMode, string>> = Object.freeze({
  right_now: 'Right Now',
  tonight: 'Tonight',
  explore: 'Explore',
  quiet: 'Quiet',
  social: 'Social',
  high_energy: 'High Energy',
  nearby: 'Nearby',
  trip: 'Trip',
});

/** The server capability the selector waits for. Unknown / unreadable ⇒ off (FeatureFlagsContext is fail-soft). */
export const DISCOVERY_LIVE_RANK_FLAG = 'discovery_live_rank_enabled';

/** One of the eight. Anything else — another surface's intent kind, a near-miss spelling — is never sent. */
export function isDiscoveryIntentMode(v: unknown): v is DiscoveryIntentMode {
  return typeof v === 'string' && (DISCOVERY_INTENT_MODES as readonly string[]).includes(v);
}

export interface DiscoveryResult {
  /** Scoped to one live list. Undefined on legacy pages, null on the last page. */
  pageWalk?: string | null;
  places: DiscoveryPlace[];
  total: number;
  destination: string;
  cached: boolean;
  /**
   * Present when the server refused. `places: []` beside a `coverage: "nothing"`
   * refusal is NOT a result — see the Refusals block at the top of this file.
   */
  refusal?: DiscoveryRefusal; /** census-discovery §79/§91 (A07): `liveSafety` is present only when a Live read this page owed FAILED, so its "open around now" claims were withheld. */ meta?: { liveSafety?: { readable: false; claimsWithheld: number } };
}

// ── Live venue status (Phase 8 live intelligence) ─────────────────────────────
//
// Confidence-labeled live open-now status from /api/places/live-status.
// available=false means the live source couldn't verify — callers must
// degrade honestly (no pill / "last known hours"), never invent a status.
// The place's own coordinates go with the name: they are how the server
// confirms a provider record IS this place (lead ruling D-67).

export interface PlaceLiveConfidence {
  sourceClass: 'verified_live' | 'community_reported' | 'historical' | 'ai_inference';
  label: string;
  checkedAt: string;
  dataNote?: string;
}

export interface PlaceLiveStatus {
  available: boolean;
  openNow: boolean | null;
  source?: string;
  checkedAt?: string;
  dataNote?: string;
  confidence: PlaceLiveConfidence;
}

/**
 * `anchor` is the place's OWN stored coordinates (lead ruling D-67). The
 * server labels a provider record "verified live" only when its name matches
 * AND it lies within 150 m of them; sent without them, it answers
 * `available: false` (can't verify) and asks no provider.
 */
export async function getPlaceLiveStatus(
  name: string,
  anchor: PlaceLiveAnchor | null,
): Promise<PlaceLiveStatus | null> {
  const base = apiBase();
  const token = base && name.trim() ? await freshToken() : null; // lead follow-up F5: the route requires a signed-in user — signed out, there is no pill
  if (!base || !name.trim() || !token) return null;
  const at = placeLiveAnchorOf(anchor); const params = new URLSearchParams({ name: name.trim() });
  if (at) {
    params.set('lat', liveCoordParam(at.lat));
    params.set('lng', liveCoordParam(at.lng));
  }
  try {
    const res = await fetch(`${base}/api/places/live-status?${params}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return null;
    const body = (await res.json()) as { liveStatus?: PlaceLiveStatus } | null;  // typed: under Node's lib `json()` is `unknown`
    return (body?.liveStatus as PlaceLiveStatus | undefined) ?? null;
  } catch {
    return null;
  }
}

// ── Cached live-status for list cards ─────────────────────────────────────────
//
// Explore/Discover cards fetch live status lazily as they mount. To avoid a
// request storm while scrolling:
//  - results (including "unavailable") are cached in-memory for 10 minutes,
//    mirroring the server-side cache TTL;
//  - failed lookups (network error → null) are cached for 60 s so a flaky
//    connection doesn't retry on every re-mount;
//  - identical concurrent lookups share one in-flight promise;
//  - at most 3 lookups run concurrently — the rest queue.

const LIVE_STATUS_TTL_MS = 10 * 60 * 1_000;
const LIVE_STATUS_FAIL_TTL_MS = 60 * 1_000;
const LIVE_STATUS_MAX_CONCURRENT = 3;

const _liveStatusCache = new Map<string, { value: PlaceLiveStatus | null; at: number }>();
const _liveStatusInFlight = new Map<string, Promise<PlaceLiveStatus | null>>();
let _liveStatusActive = 0;
const _liveStatusQueue: (() => void)[] = [];

/** Same name at two different places is two entries (D-67): the key carries the anchor. */
function _liveStatusKey(name: string, anchor: PlaceLiveAnchor | null): string {
  const at = placeLiveAnchorOf(anchor);
  return `${name.trim().toLowerCase()}|${at ? `${at.lat},${at.lng}` : '-'}`;
}

function _acquireLiveStatusSlot(): Promise<void> {
  if (_liveStatusActive < LIVE_STATUS_MAX_CONCURRENT) {
    _liveStatusActive++;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    _liveStatusQueue.push(() => { _liveStatusActive++; resolve(); });
  });
}

function _releaseLiveStatusSlot(): void {
  _liveStatusActive--;
  const next = _liveStatusQueue.shift();
  if (next) next();
}

/**
 * Deduped, cached, concurrency-limited variant of getPlaceLiveStatus for
 * list surfaces (Explore cards). Never invents a status — a null return or
 * `available: false` means the caller should render nothing.
 */
export async function getPlaceLiveStatusCached(
  name: string,
  anchor: PlaceLiveAnchor | null,
): Promise<PlaceLiveStatus | null> {
  if (!name.trim()) return null;
  const key = _liveStatusKey(name, anchor);

  const cached = _liveStatusCache.get(key);
  if (cached) {
    const ttl = cached.value ? LIVE_STATUS_TTL_MS : LIVE_STATUS_FAIL_TTL_MS;
    if (Date.now() - cached.at < ttl) return cached.value;
    _liveStatusCache.delete(key);
  }

  const inFlight = _liveStatusInFlight.get(key);
  if (inFlight) return inFlight;

  const promise = (async () => {
    await _acquireLiveStatusSlot();
    try {
      const value = await getPlaceLiveStatus(name, anchor);
      _liveStatusCache.set(key, { value, at: Date.now() });
      return value;
    } finally {
      _releaseLiveStatusSlot();
      _liveStatusInFlight.delete(key);
    }
  })();
  _liveStatusInFlight.set(key, promise);
  return promise;
}

// ── Community discovery ────────────────────────────────────────────────────────

export interface CommunityPlaceItem {
  recommendationId?: string;
  id: string;
  city: string;
  name: string;
  placeType: 'hidden_gem' | 'traveler_pick';
  category: string;
  neighborhood: string | null;
  blurb: string | null;
  imageUrl: string | null;
  /**
   * The submitter's byline, as `routes/discovery.ts` emits it from ONE
   * `nameAllowed` decision (self-exemption first, then the opt-in).
   *
   *   displayName  CANONICAL (C19). The real name iff the server authorised
   *                it, else null. Never a handle. Optional on this type only
   *                because a pre-rollout server may omit it; absent is read as
   *                "withheld" by `features/discovery/communityByline.ts`.
   *   name         Legacy presentation while the canonical-byline flag is off;
   *                with the flag on, null when withheld. Never a fallback for
   *                displayName, regardless of the flag state.
   */
  submittedBy: {
    id: string;
    name: string | null;
    displayName?: string | null;
    avatarUrl: string | null;
    handle: string | null;
  } | null;
  savedCount: number;
  tag: string | null;
  note: string | null;
  rating: number | null;
  source: string;
  status: string;
  verified: boolean;
  createdAt: string;
  lat: number | null;
  lng: number | null;
  /** Community "Worth It" vote count — populated by the listing API. */
  worthItCount?: number | null;
  /** Average community review rating — populated by the listing API. */
  avgRating?: number | null;
  /** Number of community reviews — populated by the listing API. */
  reviewCount?: number | null;
}

export interface CommunityDiscoveryResult {
  items: CommunityPlaceItem[];
  city: string;
  total: number;
  /** Present when the server refused; `items: []` beside it is not "no gems here". */
  refusal?: DiscoveryRefusal;
}

export async function getCommunityPlaces(
  city: string,
  type: 'hidden_gem' | 'traveler_pick' | 'all' = 'all',
  limit = 20,
  sortBy?: string | null,
): Promise<{ ok: true; data: CommunityDiscoveryResult; scope?: DiscoveryScope; cacheable?: boolean } | { ok: false; error: string }> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'API not configured' };

  const params = new URLSearchParams({ city, type, limit: String(limit) });
  if (sortBy) params.set('sortBy', sortBy);
  const requested = currentDiscoveryScope();
  const deadline = requestDeadline(DISCOVERY_FEED_TIMEOUT_MS);
  try {
    const token = await deadline.wait(freshToken);
    if (!canOpenDiscoveryLease(requested, token)) return { ok: false, error: VIEWER_CHANGED_ERROR };
    const lease = openDiscoveryLease(token);  // bylines, blocks and mutes are per viewer — VIEWER SCOPE, foot of file
    const init: RequestInit & { cache: 'no-store' } = { ...lease.init, cache: 'no-store', signal: deadline.signal };
    const res = await deadline.wait(() => fetch(`${base}/api/discovery/community?${params}`, init));
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const cacheable = !(res.headers?.get('Cache-Control') ?? '').split(',').some((directive) =>
      ['no-store', 'no-cache'].includes(directive.split('=')[0].trim().toLowerCase()),
    );
    return communityForLease(lease, withParsedRefusal<CommunityDiscoveryResult>(await deadline.wait(() => res.json())), cacheable);
  } catch {
    return { ok: false, error: deadline.signal.aborted ? 'Places took too long to load. Try again.' : 'Network error. Check your connection.' };
  } finally { deadline.dispose(); }
}

export interface SubmitPlacePayload {
  city: string;
  name: string;
  place_type: 'hidden_gem' | 'traveler_pick';
  category?: string;
  neighborhood?: string;
  blurb?: string;
  tag?: string;
  note?: string;
  rating?: number | null;
  /** Optional coordinates — when present, the place appears as a pin on the For You map. */
  lat?: number | null;
  lng?: number | null;
  /** Optional photos attached to the place submission (up to 3 CDN URLs). */
  photos?: string[];
}

export interface SubmitPlaceResult {
  ok: true;
  place: { id: string; name: string; city: string; place_type: string; status: string; created_at: string };
  /** True when the server successfully geocoded the place name and stored coordinates. */
  geocoded?: boolean;
}

export async function submitCommunityPlace(
  payload: SubmitPlacePayload,
): Promise<SubmitPlaceResult | { ok: false; error: string }> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'API not configured' };

  const token = await freshToken();
  if (!token) return { ok: false, error: 'Not signed in' };

  try {
    const res = await fetch(`${base}/api/discovery/community`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as unknown;
    const obj = data as Record<string, unknown>;
    if (!res.ok || !obj.ok) {
      return { ok: false, error: (obj.message as string) ?? `HTTP ${res.status}` };
    }
    return obj as unknown as SubmitPlaceResult;
  } catch {
    return { ok: false, error: 'Network error. Check your connection.' };
  }
}

export async function saveCommunityPlace(
  placeId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'API not configured' };

  const scope = currentDiscoveryScope();
  const token = await freshToken();
  if (!isCurrentDiscoveryRequest(scope, token)) return { ok: false, error: VIEWER_CHANGED_ERROR };
  if (!token) return { ok: false, error: 'Not signed in' };

  try {
    const res = await fetch(`${base}/api/discovery/community/${placeId}/save`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const body = await res.json().catch(() => null);
    if (!isCurrentDiscoveryRequest(scope, token)) return { ok: false, error: VIEWER_CHANGED_ERROR };
    if (typeof body !== 'object' || body === null || !('ok' in body) || body.ok !== true || !('placeId' in body) || body.placeId !== placeId) return { ok: false, error: 'This place could not be saved. Try again.' };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Check your connection.' };
  }
}

/**
 * The current user's saved community-place ids, or a REFUSAL.
 *
 * WHY THIS RETURNS A RESULT AND NOT `string[]`
 * ===========================================
 * Owner ruling, 2026-09-14: "preserve existing bookmarks on read failures".
 *
 * This function used to answer `[]` for all four of:
 *   • you have saved nothing
 *   • the save table could not be read (the server says so, in `refusal`)
 *   • the request failed in transport
 *   • you are signed out
 * The caller pre-populates the filled-bookmark state from the return value, so
 * every one of those became the same thing on screen: EVERY BOOKMARK YOU OWN,
 * GONE. Not an error banner, not a spinner — a silent, confident claim that you
 * had never saved anything, made at the exact moment the server had just said
 * it did not know.
 *
 * `[]` was described in the old comment as "fail-open so a network hiccup
 * doesn't break the Discovery screen", and that reasoning is the trap: the
 * screen did not break, which is precisely why nobody noticed it was lying.
 * Fail-open is right for a FILTER (show more than you should); it is wrong for
 * an INVENTORY, where the open direction is "you own nothing".
 *
 * The caller's obligation is now in the type: it cannot reach the ids without
 * first passing through `ok`, so "treat the refusal as successful empty data"
 * is no longer expressible.
 */
export type SavedPlaceIdsResult =
  | { ok: true;  ids: string[] }
  | { ok: false; reason: 'refused' | 'unavailable' | 'signed_out'; refusal?: DiscoveryRefusal };

export async function getSavedPlaceIds(): Promise<SavedPlaceIdsResult> {
  const base = apiBase();
  if (!base) return { ok: false, reason: 'unavailable' };

  const scope = currentDiscoveryScope();
  const token = await freshToken();
  if (!isCurrentDiscoveryRequest(scope, token)) return { ok: false, reason: 'unavailable' };
  // Signed out is NOT a failure and NOT an empty save set: there is no user
  // whose bookmarks these would be. Named separately so the caller can stay
  // silent rather than report a problem that does not exist.
  if (!token) return { ok: false, reason: 'signed_out' };

  try {
    const res = await fetch(`${base}/api/discovery/community/saved-ids`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return { ok: false, reason: 'unavailable' };
    const body = (await res.json()) as { ids?: string[] };
    if (!isCurrentDiscoveryRequest(scope, token)) return { ok: false, reason: 'unavailable' };
    const refusal = parseRefusal(body);
    // `coverage: "nothing"` means the server did not read the save set. The
    // `ids: []` beside it is padding for old clients, not an answer.
    if (refusedEverything(refusal)) return { ok: false, reason: 'refused', refusal };
    return { ok: true, ids: Array.isArray(body.ids) ? body.ids : [] };
  } catch {
    return { ok: false, reason: 'unavailable' };
  }
}

export type PlaceReportReason = 'spam' | 'offensive' | 'inaccurate' | 'unsafe' | 'duplicate' | 'other';

export async function reportCommunityPlace(
  placeId: string,
  reason: PlaceReportReason,
  notes?: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'API not configured' };

  const token = await freshToken();
  if (!token) return { ok: false, error: 'Not signed in' };

  try {
    const res = await fetch(`${base}/api/discovery/community/${placeId}/report`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason, notes }),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Check your connection.' };
  }
}

// ── OSM places (existing) ─────────────────────────────────────────────────────

export type DiscoveryContextMode =
  | 'near_me'
  | 'in_city'
  | 'going_soon'
  | 'around_crew'
  | 'safe_nearby';

export type DiscoveryAgeFilter =
  | 'any'
  | 'open_to_me'
  | '18_plus'
  | '21_plus'
  | 'under_30'
  | '30_plus'
  | 'custom';

// ── Client-side stale-while-revalidate cache for discovery results ─────────────
// Keyed by destination:category:radiusKm:page (plus :intent=<mode> only when one is chosen); each entry carries the VIEWER + epoch it was written in
// and is readable only in that scope (VIEWER SCOPE, foot of file). Serves previously-fetched data instantly
// when the user returns to the Explore tab, then lets the caller decide whether to refresh in the background.
const _CLIENT_CACHE = new Map<string, { data: DiscoveryResult; at: number; scope: DiscoveryScope }>();
const CLIENT_CACHE_TTL = 4 * 60 * 1_000; // 4 minutes

type PageOptions = {
  sortBy?: string | null; openNow?: boolean; minRating?: number | null;
  contextMode?: DiscoveryContextMode | null; ageFilter?: DiscoveryAgeFilter | null;
  customMinAge?: number | null; customMaxAge?: number | null;
  lat?: number | null; lng?: number | null; userLat?: number | null; userLng?: number | null;
};

function _discoveryCacheKey(dest: string, cat: string, radiusKm: number, page: number, intentMode?: DiscoveryIntentMode | null, options: PageOptions = {}): string {
  const age = options.ageFilter === 'any' ? null : options.ageFilter;
  return JSON.stringify([2, dest.toLowerCase().trim(), cat, radiusKm, page, isDiscoveryIntentMode(intentMode) ? intentMode : null,
    options.sortBy || null, !!options.openNow, options.minRating, options.contextMode, age,
    age === 'custom' ? options.customMinAge : null, age === 'custom' ? options.customMaxAge : null,
    options.lat, options.lng, options.userLat, options.userLng]);
}

/** Test seam: drop every client-cached result. Carries no production caller. */
export function _resetDiscoveryClientCache(): void {
  _CLIENT_CACHE.clear();
}

/**
 * Synchronous cache read — returns a fresh descriptive page for this query or `null` when there is no cached entry.  Use this to paint content
 * immediately before firing a fresh network request. `anyAge`: also a page past its four minutes, for who reads again in the background.
 */
export function getCachedDiscoveryPlaces(
  destination: string,
  category: DiscoveryCategory,
  radiusKm: number,
  page = 1,
  intentMode?: DiscoveryIntentMode | null,
  options?: PageOptions, anyAge = false,
): DiscoveryResult | null {
  return _liveCacheEntry(_discoveryCacheKey(destination, category, radiusKm, page, intentMode, options), anyAge)?.data ?? null;
}

/**
 * Returns true when a cached entry exists AND is still within the TTL window.
 */
export function isDiscoveryCacheFresh(
  destination: string,
  category: DiscoveryCategory,
  radiusKm: number,
  page = 1,
  intentMode?: DiscoveryIntentMode | null,
  options?: PageOptions,
): boolean {
  const e = _liveCacheEntry(_discoveryCacheKey(destination, category, radiusKm, page, intentMode, options));
  return !!e && Date.now() - e.at < CLIENT_CACHE_TTL;
}

export async function getDiscoveryPlaces(
  destination: string,
  category: DiscoveryCategory,
  filters: DiscoveryFilters,
  page = 1,
  contextMode?: DiscoveryContextMode | null,
  ageFilter?: DiscoveryAgeFilter | null,
  customMinAge?: number | null,
  customMaxAge?: number | null,
  lat?: number | null,
  lng?: number | null,
  /** User's actual GPS position — used by the backend only to recompute distances
   *  for nearest sort. Never used as the Overpass query centre or for geocoding. */
  userLat?: number | null,
  userLng?: number | null,
  /**
   * When true and page === 1, fires a fire-and-forget Compass search signal so
   * category_weights reflect the user's explicit browsing intent.
   *
   * Must be false (default) for background/count callers such as
   * getDiscoveryCategoryCounts — those enumerate all categories and would
   * corrupt personalization weights with non-intent traffic.
   */
  emitSignal = false,
  walk?: string,
  /** `signal` stops the read. `onScreen` says the traveller is looking at this list, so it goes before the badges. */
  request?: { signal?: AbortSignal; onScreen?: boolean },
): Promise<{ ok: true; data: DiscoveryResult } | { ok: false; error: string; restart?: boolean }> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'API not configured' };

  const params = new URLSearchParams({
    destination: searchCityName(destination),
    category,
    radiusKm: String(filters.radiusKm),
    page: String(page),
    ...(filters.openNow ? { openNow: '1' } : {}),
    ...(filters.minRating != null ? { minRating: String(filters.minRating) } : {}),
    ...(filters.sortBy ? { sortBy: filters.sortBy } : {}),
    ...(contextMode ? { context: contextMode } : {}),
    ...(ageFilter && ageFilter !== 'any' ? { ageFilter } : {}),
    ...(ageFilter === 'custom' && customMinAge != null ? { customMinAge: String(customMinAge) } : {}),
    ...(ageFilter === 'custom' && customMaxAge != null ? { customMaxAge: String(customMaxAge) } : {}),
    ...(lat != null ? { lat: searchCentre(lat) } : {}),
    ...(lng != null ? { lng: searchCentre(lng) } : {}),
    ...(userLat != null ? { userLat: String(userLat) } : {}),
    ...(userLng != null ? { userLng: String(userLng) } : {}),
    // Last, and only when chosen: with no selection the URL is the one sent before modes existed.
    ...(isDiscoveryIntentMode(filters.intentMode) ? { intentMode: filters.intentMode } : {}),
  });
  if (walk) params.set('walk', walk);
  const requested = currentDiscoveryScope();
  const foreground = page === 1 && request?.onScreen;
  const endVisiblePage = request?.onScreen ? beginVisiblePage() : undefined;
  const startup = stagingStartup(request?.signal);
  if (startup) await startup;
  const deadline = requestDeadline(DISCOVERY_FEED_TIMEOUT_MS, request?.signal);
  try {
    const token = await deadline.wait(freshToken);
    if (!canOpenDiscoveryLease(requested, token)) return { ok: false, error: VIEWER_CHANGED_ERROR };
    if (walk && (!isCurrentDiscoveryScope(requested) ||
        (requested.viewer !== undefined && viewerKeyForToken(token) !== requested.viewer))) {
      return { ok: false, error: VIEWER_CHANGED_ERROR };
    }
    const lease = openDiscoveryLease(token);  // the viewer this page is fetched AS — VIEWER SCOPE, foot of file
    const restart = () => {
      if (isCurrentDiscoveryScope(lease.scope)) {
        _CLIENT_CACHE.delete(_discoveryCacheKey(destination, category, filters.radiusKm, 1, filters.intentMode,
          { ...filters, contextMode, ageFilter, customMinAge, customMaxAge, lat, lng, userLat, userLng }));
      }
      return { ok: false as const, restart: true, error: 'Available places changed. Refresh to see the latest list.' };
    };
    const read = async (budget: typeof deadline) => {
      const init: RequestInit & { cache: 'no-store' } = { ...lease.init, cache: 'no-store', signal: budget.signal };
      const res = await budget.wait(() => fetch(`${base}/api/discovery?${params}`, init));
      const body: unknown = res.ok ? await budget.wait(() => res.json()) : undefined;
      return { res, body };
    };
    const { res, body } = foreground
      ? await readFirstPage(deadline, read, ({ res, body }) => {
          if (!res.ok) return [502, 503, 504].includes(res.status);
          const places = (body as { places?: unknown } | null)?.places;
          return Array.isArray(places) && !places.length && parseRefusal(body)?.code === 'overpass_unavailable';
        }, () => isCurrentDiscoveryScope(lease.scope))
      : await read(deadline);
    if (walk && page > 1 && res.status === 409) return restart();
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = stampCandidateReceipt(withParsedRefusal<DiscoveryResult>(body), Date.now());  // DSV2-04: why-now expiry runs on THIS device's clock
    const refusal = data.refusal;
    // A page fetched AS one viewer is never handed to another: the account switched mid-flight.
    if (!isLeaseViewerCurrent(lease) || (walk && !isCurrentDiscoveryScope(lease.scope))) return { ok: false, error: VIEWER_CHANGED_ERROR };
    // A rolling upgrade may send page two to an older server. Never splice
    // an offset-only answer into an already protected list.
    if (walk && !refusedEverything(refusal)) {
      if (data.pageWalk === undefined && page > 1) return restart();
      if (data.pageWalk != null && (typeof data.pageWalk !== 'string' ||
          !/^[A-Za-z0-9_-]{1,1500}$/.test(data.pageWalk))) return restart();
    }
    // Populate client cache so the next mount of the same tab is instant — UNLESS the server
    // refused (this 4-minute SWR store paints straight onto the screen, so a refused body would
    // replay the outage from the DEVICE after it ended, with no network call left to notice the
    // recovery; a `coverage: "partial"` body IS cached, its items are real) or the scope moved
    // while this was in flight (a block or dismissal the page may predate).
    const key = _discoveryCacheKey(destination, category, filters.radiusKm, page, filters.intentMode,
      { ...filters, contextMode, ageFilter, customMinAge, customMaxAge, lat, lng, userLat, userLng });
    // `Cache-Control` is not asked: every signed-in answer and every walk says no-store, to caches on the way, and this one is the
    // viewer's own memory. Without the first page of a walk, opening a category took its places out of the sections of For You.
    if (isCurrentDiscoveryScope(lease.scope)) _CLIENT_CACHE.delete(key);
    if ((!walk || page === 1) && !filters.openNow && !refusedEverything(refusal) && isCurrentDiscoveryScope(lease.scope)) {
      if (_CLIENT_CACHE.size >= 64) _CLIENT_CACHE.delete(_CLIENT_CACHE.keys().next().value!);
      const descriptive = { ...data, places: data.places.map(place => ({
        ...place, isOpenNow: null, rating: null, avgRating: null,
        worthItCount: null, reviewCount: null,
      })) };
      delete descriptive.pageWalk;
      _CLIENT_CACHE.set(key, { data: descriptive, at: Date.now(), scope: lease.scope });
    }
    // Signal search intent to Compass so category_weights reflect browsing.
    // Only fires when the caller opts in (emitSignal=true) AND this is page 1
    // (explicit category selection, not pagination). Background callers such as
    // getDiscoveryCategoryCounts must NOT pass emitSignal=true — they enumerate
    // all categories and would corrupt personalization weights with non-intent traffic.
    // 'for_you' is a personalised feed, not a category intent — never signal.
    if (emitSignal && page === 1 && category !== 'for_you') {
      postSearchSignal(destination, { city: destination, category });
    }
    return { ok: true, data };
  } catch {
    return { ok: false, error: deadline.signal.aborted ? 'Places took too long to load. Try again.' : 'Network error. Check your connection.' };
  } finally { deadline.dispose(); endVisiblePage?.(); }
}

/**
 * Fetch total result counts for every countable Discovery category, after the page on screen and two at a time.
 * Match tab filters and the selected destination centre. Personal coordinates
 * used only for nearest sorting are not needed for counts.
 * Skips `for_you` — the personalised feed has no stable total count.
 * Individual failures are silently dropped; only successful responses contribute
 * to the returned map.
 */
const COUNTABLE_CATEGORIES: DiscoveryCategory[] = [
  'places', 'food', 'nightlife', 'activities', 'events', 'beaches', 'transport',
];
/** Matches the default filters in DiscoveryCategoryTab so initial counts align with tab content. */
const DEFAULT_COUNT_FILTERS: DiscoveryFilters = { radiusKm: 10, openNow: false, minRating: null };

export async function getDiscoveryCategoryCounts(
  destination: string,
  filters: DiscoveryFilters = DEFAULT_COUNT_FILTERS,
  contextMode?: DiscoveryContextMode | null,
  ageFilter?: DiscoveryAgeFilter | null,
  customMinAge?: number | null,
  customMaxAge?: number | null,
  lat?: number | null, lng?: number | null, signal?: AbortSignal,
  /** Called with the row so far after each category that was counted. The answer at the end stays the one that holds. */
  onCount?: (some: Partial<Record<DiscoveryCategory, number>>) => void, /** Called for a category whose page was refused, partial or not answered. The batch reads no page, so it names none. */ onShort?: (category: DiscoveryCategory) => void,
): Promise<Partial<Record<DiscoveryCategory, number>>> {
  // The batch endpoint applies neither choices nor the layover gate. Keep
  // signed-in viewers on the same path as their tabs, even without filters.
  const viewer = currentDiscoveryScope().viewer;
  if (contextMode === 'in_city' && (!ageFilter || ageFilter === 'any') &&
      !filters.openNow && filters.minRating == null && !filters.sortBy && !filters.intentMode &&
      (viewer === undefined || viewer === viewerKeyForToken(null))) {
    await visiblePagesSettled(); // one request here, but the server makes it a search for each category
    const batch: DiscoveryCountsResult | undefined = signal?.aborted ? { counts: {} } : await readCategoryBatch(destination, filters.radiusKm, lat, lng, true, signal);
    if (batch) {
      const counts: Partial<Record<DiscoveryCategory, number>> = {};
      if (refusedEverything(batch.refusal)) return counts;
      for (const category of COUNTABLE_CATEGORIES) {
        const count = batch.counts[category];
        if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 &&
            !batch.refusal?.failedSources?.includes(category)) counts[category] = count;
      }
      return counts;
    }
  }
  const counts: Partial<Record<DiscoveryCategory, number>> = {};
  // The badges are no longer read in one moment, so one row must not mix the counts of two accounts.
  let countedFor = currentDiscoveryScope().viewer;
  const wanted = () => {
    countedFor ??= currentDiscoveryScope().viewer; // the first token of a cold start names the viewer
    return !signal?.aborted && currentDiscoveryScope().viewer === countedFor;
  };
  await readInBackground(COUNTABLE_CATEGORIES, wanted, async (category) => {
    const result = await getDiscoveryPlaces(destination, category, filters, 1, contextMode, ageFilter,
      customMinAge, customMaxAge, lat, lng, undefined, undefined, false, undefined, { signal });
    if ((!result.ok || result.data.refusal) && wanted()) onShort?.(category); if (!result.ok) return;
    // `ok: true` IS NOT "the server counted". A refusal arrives as `ok: true`
    // with a `refusal` on the body and `total: 0`, so testing `ok` alone let a
    // category the server never read contribute a real-looking ZERO — and the
    // badge row then said "0" about a category nobody counted. That is not the
    // "silently dropped failure" this function's own docstring promises; it is a
    // fabricated number, the exact thing getDiscoveryCountsResult's type comment
    // warns about for the batch sibling.
    //
    // An ABSENT key is the only honest value here for "not counted". A `coverage: "partial"` total above 0
    // counted real rows and is reported. A partial 0 is no evidence of absence (D-W10-S1-2), so it is "not
    // counted" too. The batch needs no such test: its server leaves out each category with a failed source.
    const { refusal, total } = result.data;
    if (!refusedEverything(refusal) && Number.isSafeInteger(total) && (total > 0 || (total === 0 && !refusal))) {
      counts[category] = total;
      if (wanted()) onCount?.({ ...counts });
    }
  });
  return wanted() ? counts : {};
}

/**
 * Batch counts endpoint — fetches all 7 category counts in ONE HTTP request.
 *
 * The server geocodes the destination once (with its own dedup cache) and fans
 * out to all categories server-side, returning `{ counts: Record<cat, N> }`.
 * Use this as the default; fall back to `getDiscoveryCategoryCounts` only when
 * age-filter or other per-request personalisation is needed.
 */
export interface DiscoveryCountsResult {
  counts: Partial<Record<DiscoveryCategory, number>>;
  /**
   * Present when the server refused. With `coverage: "nothing"` the empty
   * `counts` is not "this city has none of anything" — it is "we could not
   * count", and a badge row rendered from it as zeros is a fabricated number.
   * With `coverage: "partial"` the keys that ARE present are real and
   * `failedSources` names the ones that are absent because they failed.
   */
  refusal?: DiscoveryRefusal;
}

export async function getDiscoveryCategoryCountsBatch(
  destination: string,
  radiusKm = 10,
  lat?: number | null,
  lng?: number | null,
): Promise<DiscoveryCountsResult> {
  return (await readCategoryBatch(destination, radiusKm, lat, lng, false)) ?? { counts: {} };
}

async function readCategoryBatch(
  destination: string, radiusKm: number, lat: number | null | undefined,
  lng: number | null | undefined, guestOnly: boolean, signal?: AbortSignal,
): Promise<DiscoveryCountsResult | undefined> {
  const base = apiBase();
  if (!base) return { counts: {} };
  const params = new URLSearchParams({ destination: searchCityName(destination), radiusKm: String(radiusKm) });
  if (lat != null) params.set('lat', searchCentre(lat));
  if (lng != null) params.set('lng', searchCentre(lng));
  const deadline = requestDeadline(DISCOVERY_FEED_TIMEOUT_MS, signal);
  try {
    const requested = currentDiscoveryScope();
    const token = await deadline.wait(freshToken);
    if (!canOpenDiscoveryLease(requested, token)) return { counts: {} };
    if (guestOnly && token) return undefined;
    const lease = openDiscoveryLease(token);
    const res = await deadline.wait(() => fetch(`${base}/api/discovery/counts?${params}`, { ...lease.init, signal: deadline.signal }));
    if (!res.ok) return { counts: {} };
    const body = (await deadline.wait(() => res.json())) as { counts?: Record<string, number> };
    if (!isCurrentDiscoveryScope(lease.scope)) return { counts: {} };
    const refusal = parseRefusal(body);
    return {
      counts: (body.counts ?? {}) as Partial<Record<DiscoveryCategory, number>>,
      ...(refusal ? { refusal } : {}),
    };
  } catch {
    return { counts: {} };
  } finally { deadline.dispose(); }
}

// ── Unified discovery feed (serve point 7) ─────────────────────────────────────
//
// GET /api/discovery/feed — the server-side "unified feed" that merges OSM +
// discovery_places rows with the viewer's "Live from events" posts and returns
// one envelope. Unlike getDiscoveryPlaces (GET /discovery) this call is SENT
// WITH the auth token: the endpoint only resolves a viewer, fetches event posts,
// and writes its serve-point-7 rank_events impressions when a Bearer token is
// present (discovery.ts). It returns `sessionId` — the served rank context a
// caller threads back on POST /rank-events/outcome so a 'discovery' outcome
// upgrades the exact impression this load wrote.

export interface DiscoveryFeedResult {
  places: DiscoveryPlace[];
  posts: DiscoveryEventPost[];
  nextCursor: string | null;
  total: number;
  destination: string | null;
  sourceSummary: { seededDbCount: number; osmCount: number; userCreatedCount: number };
  /**
   * Per-load session id from the server; thread it into rank-outcome reporting.
   *
   * NULL ON A `coverage: "nothing"` REFUSAL, deliberately. This id is the served
   * rank context: an outcome posted against it upgrades the impression row THIS
   * load wrote. A refused load wrote none — the server's `logServeUnlessRefused`
   * suppressed it — so keeping the id would let the client report an outcome
   * with no impression behind it, moving the numerator of the exposure funnel
   * while the denominator stayed still. That is the second half of D11, on the
   * client.
   */
  sessionId: string | null;
  /** Present when the server refused; see the Refusals block at the top. */
  refusal?: DiscoveryRefusal;
}

export interface DiscoveryFeedOptions {
  destination?: string | null;
  lat?: number | null;
  lng?: number | null;
  radiusKm?: number;
  /** Categories to fan out across; defaults to the server's for_you feed. */
  categories?: string[];
  limit?: number;
  cursor?: string | null;
  /** Set false to fetch only the event-posts side of the feed (no places). */
  includePlaces?: boolean;
  /** Set false to skip the events section. */
  includeEvents?: boolean;
}

export async function getDiscoveryFeed(
  opts: DiscoveryFeedOptions,
): Promise<{ ok: true; data: DiscoveryFeedResult } | { ok: false; error: string }> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'API not configured' };

  const { destination, lat, lng, radiusKm, categories, limit, cursor, includePlaces, includeEvents } = opts;
  if (!destination && (lat == null || lng == null)) {
    return { ok: false, error: 'city or lat+lng is required' };
  }

  const params = new URLSearchParams();
  if (destination) params.set('city', searchCityName(destination));
  if (lat != null) params.set('lat', String(lat));
  if (lng != null) params.set('lng', String(lng));
  if (radiusKm != null) params.set('radiusKm', String(radiusKm));
  if (categories && categories.length > 0) params.set('categories', categories.join(','));
  if (limit != null) params.set('limit', String(limit));
  if (cursor) params.set('cursor', cursor);
  if (includePlaces === false) params.set('includePlaces', '0');
  if (includeEvents === false) params.set('includeEvents', '0');

  // The token is optional server-side, but event posts and the serve-point-7
  // impression only exist when a viewer resolves — so send it whenever signed in.
  const scope = currentDiscoveryScope();
  const token = await freshToken();

  if (!isCurrentDiscoveryRequest(scope, token)) return { ok: false, error: VIEWER_CHANGED_ERROR };
  const feedBudget = new AbortController(); const feedTimer = setTimeout(() => feedBudget.abort(), DISCOVERY_FEED_TIMEOUT_MS); try {  // census-discovery §94.10 (D-W11X2-12): a hung request is bounded, and answers the transport-failure shape
    const res = await fetch(`${base}/api/discovery/feed?${params}`, privateRead(token, feedBudget.signal));
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const body = (await res.json()) as Partial<DiscoveryFeedResult>;
    if (!isCurrentDiscoveryScope(scope)) return { ok: false, error: VIEWER_CHANGED_ERROR };
    const refusal = parseRefusal(body);
    return {
      ok: true,
      data: {
        places:        Array.isArray(body.places) ? body.places : [],
        posts:         Array.isArray(body.posts) ? body.posts : [],
        nextCursor:    body.nextCursor ?? null,
        total:         typeof body.total === 'number' ? body.total : 0,
        destination:   body.destination ?? destination ?? null,
        sourceSummary: body.sourceSummary ?? { seededDbCount: 0, osmCount: 0, userCreatedCount: 0 },
        // See the field's doc comment: a refused load has no served rank context.
        // `partial` keeps its id — those items really were served and really are
        // exposure, and dropping them would under-count in the other direction.
        sessionId:     refusedEverything(refusal) ? null : (body.sessionId ?? null),
        ...(refusal ? { refusal } : {}),
      },
    };
  } catch (err) {
    return { ok: false, error: (err as { name?: unknown } | null)?.name === 'AbortError' ? 'timeout' : 'Network error. Check your connection.' };
  } finally { clearTimeout(feedTimer); }
}

// ── "Already know it" discovery feedback ────────────────────────────────────────
//
// POST /api/discovery/already-known — records an already_known memory-feedback
// signal for a Discovery-served place (the backend bridges the served id to the
// canonical discovery_places.id and dedupes). Ownership is enforced server-side
// from the auth token. Idempotent; a 201 or a repeat both count as recorded.

export async function recordAlreadyKnown(
  placeId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'API not configured' };
  if (!placeId) return { ok: false, error: 'placeId is required' };

  const token = await freshToken();
  if (!token) return { ok: false, error: 'Not signed in' };

  try {
    const res = await fetch(`${base}/api/discovery/already-known`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ placeId }),
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true };
  } catch {
    return { ok: false, error: 'Network error. Check your connection.' };
  }
}

// ── Compass search-signal helper ──────────────────────────────────────────────
//
// Fire-and-forget: posts the search intent to the Compass signal endpoint so
// category_weights in compass_user_preferences are nudged for the For You feed.
// Never throws, never delays the search response.

export function postSearchSignal(
  query: string,
  opts?: { city?: string | null; category?: string | null },
): void {
  const base = apiBase();
  if (!base) return;
  const accountScope = currentDiscoveryScope();
  freshToken()
    .then((token) => {
      if (!token || !isCurrentDiscoveryScope(accountScope) || viewerKeyForToken(token) !== accountScope.viewer) return;
      return fetch(`${base}/api/compass/signals/search`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          query,
          city: opts?.city ?? null,
          category: opts?.category ?? null,
        }),
      });
    })
    .catch(() => {
      // best-effort — signal failures must never surface to the user
    });
}

// ── Unified search ────────────────────────────────────────────────────────────

export interface UnifiedSearchResult {
  recommendationId?:string;
  id: string;
  type: string;
  title: string;
  subtitle: string | null;
  avatarUrl: string | null;
  imageUrl: string | null;
  fallbackInitials: string | null;
  locationPreview: string | null;
  matchedReason: string | null;
  actionState: Record<string, boolean | string | number> | null;
  privacyState: { isPrivate?: boolean; isPublic?: boolean } | null;
  accessState: { canAccess: boolean } | null;
  destinationRoute: string | null;
  metadata: Record<string, unknown> | null;
  createdAt: string | null;
  startsAt: string | null;
  /** True when this result's subject holds a verified traveler status. */
  verified?: boolean;
}

export interface UnifiedSearchResponse {
  results: UnifiedSearchResult[];
  nextCursor: string | null;
  hasMore: boolean;
  query: string;
  type: string;
  timeLabel: string | null;
  /**
   * Present when the server refused. `results: []` with a `coverage: "nothing"`
   * refusal is "we could not search", not "nothing matched" — and the two must
   * not share a "No results for …" screen.
   */
  refusal?: DiscoveryRefusal;
}

/**
 * Search across all content types via /api/discovery/search.
 * Requires authentication — returns `{ ok: false }` when not signed in.
 * Pass `cursor` from the previous response to load the next page.
 *
 * @param opts.lat  User latitude (only when location permission already granted)
 * @param opts.lng  User longitude (only when location permission already granted)
 * @param opts.tz   IANA timezone string for time-intent parsing ("tonight" etc.)
 */
export async function searchUnified(
  query: string,
  type = 'all',
  cursor?: string | null,
  opts?: {
    lat?: number;
    lng?: number;
    tz?: string;
    city?: string;
    /** Intent params forwarded from parseSearchIntent() — sent as URL query params */
    intentParams?: Record<string, string>;
  },
): Promise<{ ok: true; data: UnifiedSearchResponse } | { ok: false; error: string }> {
  const base = apiBase();
  if (!base) return { ok: false, error: 'API not configured' };

  const scope = currentDiscoveryScope();
  const token = await freshToken();
  if (!token || !isCurrentDiscoveryRequest(scope, token)) return { ok: false, error: 'Not signed in' };

  const params = new URLSearchParams({ q: query, type });
  if (cursor)        params.set('cursor', cursor);
  if (opts?.lat != null) params.set('lat',  String(opts.lat));
  if (opts?.lng != null) params.set('lng',  String(opts.lng));
  if (opts?.tz)          params.set('tz',   opts.tz);
  if (opts?.city)        params.set('city', searchCityName(opts.city));
  if (opts?.intentParams) {
    for (const [k, v] of Object.entries(opts.intentParams)) {
      if (v) params.set(k, v);
    }
  }

  try {
    const res = await fetch(`${base}/api/discovery/search?${params}`, privateRead(token));
    if (!res.ok) {
      const body = await res.json().catch(() => ({})) as Record<string, unknown>;
      if (!isCurrentDiscoveryScope(scope)) return { ok: false, error: VIEWER_CHANGED_ERROR };
      return { ok: false, error: (body.message as string) ?? `HTTP ${res.status}` };
    }
    const data = withParsedRefusal<UnifiedSearchResponse>(await res.json());
    if (!isCurrentDiscoveryScope(scope)) return { ok: false, error: VIEWER_CHANGED_ERROR };
    // Signal search intent to Compass for For You feed personalisation.
    //
    // STILL SENT ON A REFUSAL, deliberately. This signal records that the USER
    // SEARCHED — it carries the query and the city, never the results — and the
    // user really did search, whatever the server then failed to do. Suppressing
    // it here would throw away a real intent signal precisely during an outage,
    // and it is not what the ruling's "exclude failed responses from exposure
    // accounting" asks for: that sentence is about the impression denominator
    // (rank_events → content_distribution_stats.eligible_impressions), which
    // this endpoint does not touch. A genuinely empty search signals too, so
    // "produced nothing" was never the criterion here.
    postSearchSignal(query, { city: opts?.city ?? null });
    return { ok: true, data };
  } catch {
    return { ok: false, error: 'Network error. Check your connection.' };
  }
}

// ── Live search suggestions (typeahead) ────────────────────────────────────────

export interface SuggestGroup {
  type: string;
  label: string;
  items: UnifiedSearchResult[];
}

/**
 * Grouped typeahead suggestions for the global search bar.
 * Lighter than searchUnified — small per-type limits, single round trip,
 * same backend privacy filtering. Supports AbortSignal so the caller can
 * cancel superseded keystrokes. A read that failed on the way is told like one the server refused: nothing was read.
 */
export async function getSearchSuggestions(
  query: string,
  opts?: { lat?: number; lng?: number; city?: string },
  signal?: AbortSignal,
): Promise<
  | { ok: true; groups: SuggestGroup[]; refusal?: DiscoveryRefusal }
  | { ok: false; aborted: boolean; error: string }
> {
  const base = apiBase();
  if (!base) return suggestionsUnread('api_not_configured');
  const scope = currentDiscoveryScope();
  const token = await freshToken(); if (!token) return suggestionsUnread('no_token'); // also when the login could not be renewed without a network
  if (!isCurrentDiscoveryRequest(scope, token)) return { ok: false, aborted: false, error: 'Not signed in' };

  const params = new URLSearchParams({ q: query });
  if (opts?.lat != null) params.set('lat', String(opts.lat));
  if (opts?.lng != null) params.set('lng', String(opts.lng));
  if (opts?.city) params.set('city', searchCityName(opts.city));

  try {
    const res = await fetch(`${base}/api/discovery/suggest?${params}`, privateRead(token, signal));
    if (!res.ok) return suggestionsUnread(`http_${res.status}`);
    const body = (await res.json()) as { groups?: SuggestGroup[] };
    if (!isCurrentDiscoveryScope(scope)) return { ok: false, aborted: true, error: VIEWER_CHANGED_ERROR };
    // /discovery/suggest is the route with THREE distinct empty answers (a
    // too-short query is `validation`, an unreadable visibility state is
    // `transient_db`, a query that matches nothing carries no refusal at all).
    // They arrive as the same `groups: []`, so the refusal is the only thing
    // that tells them apart.
    const refusal = parseRefusal(body);
    return {
      ok: true,
      groups: Array.isArray(body.groups) ? body.groups : [],
      ...(refusal ? { refusal } : {}),
    };
  } catch (e) {
    const aborted = e instanceof Error && e.name === 'AbortError';
    return aborted ? { ok: false, aborted, error: 'Network error' } : suggestionsUnread('network');
  }
}
function suggestionsUnread(code: string): { ok: true; groups: SuggestGroup[]; refusal: DiscoveryRefusal } {
  return { ok: true, groups: [], refusal: { class: 'upstream_unavailable', code, route: 'GET /discovery/suggest', coverage: 'nothing' } };
}

// ── Search history ─────────────────────────────────────────────────────────────

export interface SearchHistoryEntry {
  id: string;
  query: string;
  search_type: string;
  searched_at: string;
}

/**
 * Fetch the current user's recent search history (up to `limit` entries).
 * Returns null when it could not be read: an empty list says that nothing was ever searched, or that it was deleted.
 */
export async function getSearchHistory(limit = 20): Promise<SearchHistoryEntry[] | null> {
  const base = apiBase();
  if (!base) return null;
  const scope = currentDiscoveryScope();
  const token = await freshToken();
  if (!token || !isCurrentDiscoveryRequest(scope, token)) return null;
  try {
    const res = await fetch(`${base}/api/me/search-history?limit=${limit}`, privateRead(token));
    if (!res.ok) return null;
    const data = (await res.json()) as { history?: SearchHistoryEntry[] };
    if (!isCurrentDiscoveryScope(scope)) return null;
    return Array.isArray(data.history) ? data.history : null;
  } catch {
    return null;
  }
}

/**
 * Save a search term to the user's history.
 * Returns the server-assigned UUID for the saved row so the UI can
 * replace its optimistic synthetic id before allowing per-item delete.
 * Returns null on error (save is non-fatal; deletion will fall back to ?q=).
 */
export async function saveSearchHistory(query: string, searchType = 'all'): Promise<string | null> {
  const base = apiBase();
  if (!base) return null;
  const scope = currentDiscoveryScope();
  const token = await freshToken();
  if (!token || !isCurrentDiscoveryRequest(scope, token)) return null;
  try {
    const res = await fetch(`${base}/api/me/search-history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ query, search_type: searchType }),
    });
    if (!res.ok) return null;
    const json = await res.json() as { ok: boolean; id?: string | null };
    return isCurrentDiscoveryScope(scope) ? json.id ?? null : null;
  } catch {
    return null;
  }
}

// ── Wikidata enrichment ───────────────────────────────────────────────────────

export interface WikidataEnrichment {
  /** English short description from Wikidata. */
  description: string | null;
  /** English Wikipedia article URL, when available. */
  wikipediaUrl: string | null;
  /** Wikimedia Commons image URL (via Special:FilePath), when available. */
  commonsImageUrl: string | null;
}

/**
 * Fetch structured enrichment for a Wikidata entity (Qnnn).
 * No auth required. Returns null on any network/parse failure.
 */
export async function getWikidataEnrichment(wikidataId: string): Promise<WikidataEnrichment | null> {
  const base = apiBase();
  if (!base) return null;
  try {
    const res = await fetch(`${base}/api/discovery/wikidata/${encodeURIComponent(wikidataId)}`);
    if (!res.ok) return null;
    return (await res.json()) as WikidataEnrichment;
  } catch {
    return null;
  }
}

/**
 * Clear the current user's search history.
 * Pass `id` (UUID) to remove a single entry by its row id; omit to clear all. False: not deleted, or no answer.
 */
export async function clearSearchHistory(id?: string): Promise<boolean> {
  const base = apiBase();
  if (!base) return false;
  const scope = currentDiscoveryScope();
  const token = await freshToken();
  if (!token || !isCurrentDiscoveryRequest(scope, token)) return false;
  try {
    const url = id
      ? `${base}/api/me/search-history?id=${encodeURIComponent(id)}`
      : `${base}/api/me/search-history`;
    const res = await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ── VIEWER SCOPE ───────────────────────────────────────────────────────────────
//
// GET /api/discovery, /community and /counts are sent WITH the viewer's token
// when signed in (and with no Authorization header at all when signed out, which
// those routes support). Until 2026-09-27 they were sent with none, so every
// production serve was anonymous: the viewer's blocks (both directions), mutes,
// "Not interested" dismissals, age bounds and Layover gating never applied, no
// per-viewer ranking ran, and no serve telemetry was written for anybody.
//
// Sending the token makes the answer per viewer IN CONTENT, which is why the two
// device caches that hold these answers — `_CLIENT_CACHE` above and the
// community hook's module cache — are scoped by `./discoveryViewerScope.ts`:
// every entry carries the viewer + epoch it was written in and is readable only
// in that scope; both caches are cleared on a viewer change and on a block /
// mute / dismissal; and neither is written from a response whose scope moved
// while it was in flight. The rules, and why each one is there, are in that
// module's header.

// Every scope change empties the page cache: a previous viewer's pages must not
// sit in memory, and pages that predate a block or dismissal must not be painted.
onDiscoveryScopeChange(() => _CLIENT_CACHE.clear());

/** Test seam: how many pages the device holds — a previous viewer's must not even sit in memory. */
export function _discoveryClientCacheSizeForTests(): number {
  return _CLIENT_CACHE.size;
}

/** A cached page, only if it was written in the CURRENT scope; anything else is dropped on sight. An old one is held back unless `anyAge`. */
function _liveCacheEntry(key: string, anyAge = false): { data: DiscoveryResult; at: number; scope: DiscoveryScope } | undefined {
  const entry = _CLIENT_CACHE.get(key);
  if (!entry) return undefined;
  if (isCurrentDiscoveryScope(entry.scope)) return anyAge || Date.now() - entry.at < CLIENT_CACHE_TTL ? entry : undefined;
  _CLIENT_CACHE.delete(key);
  return undefined;
}

/**
 * The community answer for the lease it was fetched under. Bylines, blocks and
 * mutes are all per viewer. An answer predating a viewer or permission-scope
 * change is discarded, not merely excluded from the cache: it may carry a
 * previously authorised name. The HTTP cache policy also binds the hook cache.
 */
function communityForLease(
  lease: DiscoveryLease,
  data: CommunityDiscoveryResult,
  cacheable: boolean,
): { ok: true; data: CommunityDiscoveryResult; scope: DiscoveryScope; cacheable: boolean } | { ok: false; error: string } {
  if (!isLeaseViewerCurrent(lease)) return { ok: false, error: VIEWER_CHANGED_ERROR };
  if (!isCurrentDiscoveryScope(lease.scope)) return { ok: false, error: 'Discovery permissions changed while this loaded.' };
  return { ok: true, data, scope: lease.scope, cacheable };
}

// ── TOKEN SOURCE (test seam) ──────────────────────────────────────────────────
//
// `freshToken` above resolves the viewer's token through `services/apiToken.ts`,
// imported lazily so this module has no static path to React Native. The ONE
// override is this seam, and it exists for the route→client leg
// (artifacts/api-server/src/test/discoveryClientRouteE2E.test.ts, census-discovery
// §60): that suite runs the real Discovery router in-process and drives THIS
// module against it under Node, where apiToken cannot load. It replaces where the
// token comes from and nothing else — the lease, the header, the parse, the
// projection and both caches are the production code. No production caller.
let _tokenSourceForTests: (() => Promise<string | null>) | null = null;

/** Test seam: resolve the viewer's token from `source` instead of apiToken; `null` restores apiToken. */
export function _setDiscoveryTokenSourceForTests(source: (() => Promise<string | null>) | null): void {
  _tokenSourceForTests = source;
}

/**
 * census-discovery §94.10 (register D-W11X2-12): how long `getDiscoveryFeed`
 * waits before answering the transport-failure shape. The Compass section
 * budget (services/compass.ts COMPASS_SECTION_TIMEOUT_MS): the feed's only
 * caller is the For You tab's supplementary "Live from events" strip, which
 * sits in the same place a Compass section does and should give up on the same
 * clock. Declared at the foot so no cited line above moves; read only at call time.
 */
export const DISCOVERY_FEED_TIMEOUT_MS = 15_000;

// A fresh first-page token can establish the viewer when auth events were missed.
// A token requested before an intervening change cannot undo that change.
// Concurrent cold reads may all resolve the same previously unknown viewer.
function canOpenDiscoveryLease(requested: DiscoveryScope, token: string | null): boolean {
  if (isCurrentDiscoveryScope(requested)) return true;
  const active = currentDiscoveryScope();
  return requested.viewer === undefined && active.epoch === requested.epoch + 1
    && active.viewer === viewerKeyForToken(token);
}

/** The centre may be where the phone is. The server rounds it to about 1 km before it uses it, so no more is sent.
 *  The traveler's own position for Nearest is not rounded there: it orders the list and gives the distances. */
function searchCentre(at: number): string {
  return String(Math.round(at * 100) / 100);
}

/** Places that were withdrawn while they were on the screen (useGivenPlaceRecheck). A page kept in memory must not paint them again. */
export function forgetWithdrawnPlaces(ids: ReadonlySet<string>): void {
  for (const entry of _CLIENT_CACHE.values()) {
    const places = entry.data.places.filter((place) => !ids.has(place.id.replace(/^db\//, '')));
    const gone = entry.data.places.length - places.length;
    if (gone > 0) entry.data = { ...entry.data, places, total: Math.max(0, entry.data.total - gone) };
  }
}
