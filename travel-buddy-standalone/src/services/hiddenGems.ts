/**
 * Hidden Gems — mobile service layer
 *
 * Typed fetch helpers for all Hidden Gems endpoints.
 * Pattern: same as tripCrewLocation.ts / passportStamps.ts.
 */
import type { MessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';
import { currentDiscoveryScope, isCurrentDiscoveryRequest, isCurrentDiscoveryScope } from './discoveryViewerScope.ts';
import { supabase } from '../lib/supabase.ts';
import { freshToken } from './apiToken.ts'; import { requestDeadline } from '../lib/requestDeadline.ts'; import { READ_ANSWER_MS } from '../lib/answerWithin.ts'; import { gemSubmissionKey, type GemSubmissionKeys } from '../lib/gems/submissionKey.ts';
import { normalizeGuideProfile, normalizeGemVisitOutcomes, type GemVisitOutcomes } from './hiddenGemsMappers.ts';
import type {
  GemState,
  GemConfidence,
  GemContributionType,
} from '../lib/gems/gemStateDisplay.ts'; import { tr } from '../i18n/index.ts';

const API_BASE = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

// Re-export the Phase-8 Hidden Gem Intelligence types so callers can pull the
// gem-state contract from the service layer alongside the rest of the gem API.
export type { GemState, GemConfidence, GemContributionType };

// ── Types ─────────────────────────────────────────────────────────────────────

export type GemCategory =
  | 'food' | 'drink' | 'nature' | 'culture' | 'adventure'
  | 'nightlife' | 'wellness' | 'local_secret' | 'market'
  | 'viewpoint' | 'transport' | 'other';

export type GemSensitivity =
  | 'public' | 'approximate' | 'reveal_after_save'
  | 'reveal_after_acceptance' | 'protected';

export type GemVerificationLevel =
  | 'unverified' | 'community' | 'guide' | 'gps_verified' | 'admin';

export type GemStatus = 'pending' | 'active' | 'hidden' | 'merged';

export interface HiddenGem {
  recommendationId?: string;
  id: string;
  name: string;
  category: GemCategory;
  city: string;
  country: string | null;
  neighborhood: string | null;
  description: string | null;
  /** May be null/approximate depending on sensitivity */
  lat: number | null;
  lng: number | null;
  coordsPrecision: 'exact' | 'approximate' | 'hidden';
  vibeTags: string[];
  priceRange: string | null;
  safetyNotes: string | null;
  bestTimeToGo: string | null;
  localEtiquette: string | null;
  layoverSafe: boolean;
  minimumLayoverMinutes: number | null;
  sensitivityLevel: GemSensitivity;
  verificationLevel: GemVerificationLevel;
  status: GemStatus;
  submittedBy: string | null;
  imageUrl: string | null;
  /** UUID of the linked canonical place (from the places table), if set. */
  canonicalPlaceId: string | null;
  saveCount: number;
  visitCount: number;
  createdAt: string;
  updatedAt: string;
  /**
   * §16 Hidden Gem Intelligence — the ten-state semantic status, derived at
   * read time by the Phase-8 backend. Optional: older payloads omit it, in
   * which case the client renders as it did before (degrade, never throws).
   */
  gemState: GemState | null;
  /**
   * §16 bounded evidence confidence ({ score 0..1, band }). A calm indicator,
   * NOT a popularity metric. Optional / degrade-safe like gemState.
   */
  gemConfidence: GemConfidence | null; /** §16.1 OUTCOME — verified visits linked to what visitors reported (floored). */ visitOutcomes?: GemVisitOutcomes | null; /** May the page offer what other people see: a card in a chat (canShare), a public stamp or vote (canReact)? Absent from an older server: yes. */ canShare?: boolean; canReact?: boolean;
}

export interface GuideProfile {
  userId: string;
  guideLevel: number;
  cityExpertise: string[];
  // `null` = the server did not report this figure. It must NOT be shown as a
  // zero: "0 gems / 0 helpful votes / 0% accuracy" is a damning, and false,
  // statement about a local guide's record. app/gems/guide.tsx already renders
  // an em dash for an unknown accuracy — every one of these uses that idiom.
  contributionCount: number | null;
  helpfulVotes: number | null;
  accuracyScore: number | null;
  status: string;
  bio: string | null;
  verifiedAt: string | null;
}

export interface GemVisitResult {
  ok: boolean;
  visitId: string | null;
  distanceM: number | null;
  withinRange: boolean;
  trustLevel: string;
  isSuspicious: boolean;
  verificationUpgraded: boolean;
  error?: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** A read without an answer ends as an error, so that its page can offer to try again. A change goes on waiting: it may have been made. */
async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  if ((options.method ?? 'GET') !== 'GET') return ask<T>(path, options);
  const limit = requestDeadline(READ_ANSWER_MS);
  try { return await limit.wait(() => ask<T>(path, { ...options, signal: limit.signal })); } finally { limit.dispose(); }
}

async function ask<T>(path: string, options: RequestInit): Promise<T> {
  const scope = currentDiscoveryScope();
  const token = await freshToken();
  if (!isCurrentDiscoveryRequest(scope, token)) throw new Error(tr('gems.gemAccessChangedPleaseRefresh'));
  const reading = (options.method ?? 'GET') === 'GET';
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    ...(reading ? { cache: 'no-store' as const } : {}),
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
  const json = await res.json();
  if (reading && !isCurrentDiscoveryScope(scope)) throw new Error(tr('gems.gemAccessChangedPleaseRefresh'));
  if (!res.ok) throw Object.assign(new Error((json as any).message ?? `HTTP ${res.status}`), { status: res.status, code: (json as any).error as string | undefined }); // status/code: TM-social PLAT-F37 (409 duplicate vs 403 vs outage)
  return json as T;
}

// ── Map raw snake_case to camelCase ───────────────────────────────────────────

function mapGem(r: any): HiddenGem {
  return {
    id:                    r.id,
    ...(typeof r.recommendationId === "string" ? { recommendationId: r.recommendationId } : {}),
    name:                  r.name,
    category:              r.category,
    city:                  r.city,
    country:               r.country ?? null,
    neighborhood:          r.neighborhood ?? null,
    description:           r.description ?? null,
    lat:                   r.lat ?? null,
    lng:                   r.lng ?? null,
    coordsPrecision:       r.coordsPrecision ?? 'hidden',
    vibeTags:              r.vibe_tags ?? r.vibeTags ?? [],
    priceRange:            r.price_range ?? r.priceRange ?? null,
    safetyNotes:           r.safety_notes ?? r.safetyNotes ?? null,
    bestTimeToGo:          r.best_time_to_go ?? r.bestTimeToGo ?? null,
    localEtiquette:        r.local_etiquette ?? r.localEtiquette ?? null,
    layoverSafe:           r.layover_safe ?? r.layoverSafe ?? false,
    minimumLayoverMinutes: r.minimum_layover_minutes ?? r.minimumLayoverMinutes ?? null,
    sensitivityLevel:      r.sensitivity_level ?? r.sensitivityLevel ?? 'public',
    verificationLevel:     r.verification_level ?? r.verificationLevel ?? 'unverified',
    status:                r.status ?? 'active',
    submittedBy:           r.submitted_by ?? r.submittedBy ?? null,
    imageUrl:              r.image_url ?? r.imageUrl ?? null,
    canonicalPlaceId:      r.canonical_place_id ?? r.canonicalPlaceId ?? null,
    saveCount:             r.save_count ?? r.saveCount ?? 0,
    visitCount:            r.visit_count ?? r.visitCount ?? 0,
    createdAt:             r.created_at ?? r.createdAt ?? '',
    updatedAt:             r.updated_at ?? r.updatedAt ?? '',
    // §16 Phase-8 projections. The backend attaches these camelCase on gem
    // detail + discovery-list responses; absent on older / non-enriched paths.
    gemState:              r.gemState ?? r.gem_state ?? null,
    gemConfidence:         normalizeGemConfidence(r.gemConfidence ?? r.gem_confidence), visitOutcomes: normalizeGemVisitOutcomes(r.visitOutcomes), ...(typeof r.canShare === 'boolean' ? { canShare: r.canShare } : {}), ...(typeof r.canReact === 'boolean' ? { canReact: r.canReact } : {}),
  };
}

/** Coerce a raw gemConfidence into { score, band } or null (degrade-safe). */
function normalizeGemConfidence(raw: any): GemConfidence | null {
  if (!raw || typeof raw !== 'object') return null;
  const score = typeof raw.score === 'number' ? raw.score : null;
  const band = typeof raw.band === 'string' ? raw.band : null;
  if (score == null && band == null) return null;
  return { score: score ?? 0, band: band ?? '' };
}

// ── API calls ─────────────────────────────────────────────────────────────────

export interface ListGemsOptions {
  city?: string;
  /** ISO-3166-1 alpha-2: opt-in country scope (destination guide). */
  countryCode?: string;
  neighborhood?: string;
  category?: GemCategory;
  layoverSafe?: boolean;
  availableMinutes?: number;
  verificationLevel?: string;
  tripId?: string;
  submittedBy?: string;
  limit?: number;
}

/** List / filter gems. */
export async function listGems(opts: ListGemsOptions = {}): Promise<HiddenGem[]> {
  const params = new URLSearchParams();
  if (opts.city)              params.set('city', opts.city);
  if (opts.countryCode)       params.set('countryCode', opts.countryCode);
  if (opts.neighborhood)      params.set('neighborhood', opts.neighborhood);
  if (opts.category)          params.set('category', opts.category);
  if (opts.layoverSafe)       params.set('layoverSafe', '1');
  if (opts.availableMinutes)  params.set('availableMinutes', String(opts.availableMinutes));
  if (opts.verificationLevel) params.set('verificationLevel', opts.verificationLevel);
  if (opts.tripId)            params.set('tripId', opts.tripId);
  if (opts.submittedBy)       params.set('submittedBy', opts.submittedBy);
  if (opts.limit)             params.set('limit', String(opts.limit));

  const qs = params.toString();
  const data = await apiFetch<{ gems: any[] }>(`/api/hidden-gems${qs ? `?${qs}` : ''}`);
  return (data.gems ?? []).map(mapGem);
}

/** Get a single gem by ID. */
export async function getGem(
  gemId: string,
  tripId?: string,
): Promise<{ gem: HiddenGem; savedByMe: boolean; guideProfile: GuideProfile | null }> {
  const qs = tripId ? `?tripId=${tripId}` : '';
  const data = await apiFetch<{ gem: any; savedByMe: boolean; guideProfile: any | null }>(
    `/api/hidden-gems/${gemId}${qs}`,
  );
  return {
    gem: mapGem(data.gem),
    savedByMe: data.savedByMe ?? false,
    // Normalised, not passed through: the route sends the raw snake_case row.
    guideProfile: normalizeGuideProfile(data.guideProfile),
  };
}

/** Submit a new gem. Pass the form's `keys` so that sending the same gem again returns the one already created. */
export async function submitGem(input: {
  name: string;
  category: GemCategory;
  city: string;
  country?: string;
  neighborhood?: string;
  description?: string;
  latitude?: number;
  longitude?: number;
  approxLatitude?: number;
  approxLongitude?: number;
  vibeTags?: string[];
  priceRange?: string;
  safetyNotes?: string;
  bestTimeToGo?: string;
  layoverSafe?: boolean;
  minimumLayoverMinutes?: number;
  sensitivityLevel?: GemSensitivity;
  /** Optional representative photo URL for the gem. */
  imageUrl?: string;
  // ── Dedicated "Add a Gem" creation flow fields ──────────────────────────────
  /** UUID of the verified canonical place (required for the dedicated gem flow). */
  canonicalPlaceId?: string;
  /**
   * Explicit attestation that the submitted media depicts the selected place.
   * Must be true when present; the server rejects false or omission alongside
   * canonicalPlaceId.
   */
  sourceConfirmation?: boolean;
  /** Visibility tier: 'public' | 'circle_only' | 'private'. */
  visibility?: string;
  /** Accessibility notes (wheelchair access, sensory-friendly, etc.). */
  accessibility?: string;
  /** Crowd level estimate: 'quiet' | 'moderate' | 'busy' | 'very_busy'. */
  crowdLevel?: string;
  /** UUID of the trip to attach this gem to at submission time (optional). */
  tripId?: string;
}, keys?: GemSubmissionKeys): Promise<HiddenGem> {
  const data = await apiFetch<{ gem: any }>('/api/hidden-gems', {
    method: 'POST', ...(keys ? { headers: { 'Idempotency-Key': gemSubmissionKey(keys, input) } } : {}),
    body: JSON.stringify(input),
  });
  return mapGem(data.gem);
}

/** Get gems for a trip's destination city. */
export async function getTripcityGems(tripId: string): Promise<HiddenGem[]> {
  const data = await apiFetch<{ gems: any[] }>(`/api/hidden-gems/trip-city/${tripId}`);
  return (data.gems ?? []).map(mapGem);
}

/** Get layover-safe gems. */
export async function getLayoverGems(
  availableMinutes: number,
  city?: string,
): Promise<HiddenGem[]> {
  const params = new URLSearchParams({ availableMinutes: String(availableMinutes) });
  if (city) params.set('city', city);
  const data = await apiFetch<{ gems: any[] }>(`/api/hidden-gems/layover-safe?${params}`);
  return (data.gems ?? []).map(mapGem);
}

/** Get caller's saved gems. */
export async function getSavedGems(): Promise<HiddenGem[]> {
  const data = await apiFetch<{ gems: any[] }>('/api/hidden-gems/saved');
  return (data.gems ?? []).map(mapGem);
}

/** Save a gem. */
export async function saveGem(gemId: string): Promise<{ alreadySaved: boolean }> {
  return apiFetch(`/api/hidden-gems/${gemId}/save`, { method: 'POST' });
}

/** Unsave a gem. */
export async function unsaveGem(gemId: string): Promise<{ removed: boolean }> {
  return apiFetch(`/api/hidden-gems/${gemId}/save`, { method: 'DELETE' });
}

/** GPS check-in (verify-visit). */
export async function verifyGemVisit(
  gemId: string,
  latitude: number,
  longitude: number,
  tripId?: string,
): Promise<GemVisitResult> {
  return apiFetch(`/api/hidden-gems/${gemId}/verify-visit`, {
    method: 'POST',
    body: JSON.stringify({ latitude, longitude, tripId }),
  });
}

/** Report a gem. */
export async function reportGem(
  gemId: string,
  reason: string,
  notes?: string,
  session?: MessagingOwnerRequest,
): Promise<{ ok: boolean; alreadyReported: boolean }> {
  const path = `/api/hidden-gems/${encodeURIComponent(gemId)}/report`;
  if (session) {
    const response = await fetchOwnedApi(path, { owner: session, method: 'POST', body: { reason, notes } });
    if (!response.ok) throw new Error(tr('gems.theGemReportCouldNotConfirmed'));
    const receipt = await response.json();
    return { ok: receipt?.ok === true && typeof receipt.alreadyReported === 'boolean', alreadyReported: receipt?.alreadyReported === true };
  }
  return apiFetch(path, {
    method: 'POST',
    body: JSON.stringify({ reason, notes }),
  });
}

/**
 * §16.3 — record a structured contribution about a gem (an OBSERVATION).
 *
 * Posts one of the nine contribution types to POST /hidden-gems/:id/contribute.
 * The backend guarantees a single contribution never flips the gem's canonical
 * state — it takes CONTRIBUTION_FLIP_THRESHOLD independent observations. The
 * response echoes the freshly-derived (community-derived, not flipped) gemState
 * + gemConfidence so the caller can update the display in place.
 */
export async function contributeToGem(
  gemId: string,
  contributionType: GemContributionType,
  notes?: string,
  /** The media item the contribution was made from (§45 Media → Contribution). */
  opts: { originMediaId?: string | null } = {},
): Promise<{
  ok: boolean;
  contributionId: string | null;
  alreadyObserved: boolean;
  gemState: GemState | null;
  gemConfidence: GemConfidence | null;
}> {
  const data = await apiFetch<{
    ok: boolean;
    contributionId: string | null;
    alreadyObserved: boolean;
    gemState: GemState | null;
    gemConfidence: any;
  }>(`/api/hidden-gems/${gemId}/contribute`, {
    method: 'POST',
    body: JSON.stringify(opts.originMediaId ? { contributionType, notes, originMediaId: opts.originMediaId } : { contributionType, notes }),
  });
  return {
    ok: data.ok ?? false,
    contributionId: data.contributionId ?? null,
    alreadyObserved: data.alreadyObserved ?? false,
    gemState: (data.gemState ?? null) as GemState | null,
    gemConfidence: normalizeGemConfidence(data.gemConfidence),
  };
}

/** Share a gem to a Telegraph thread. */
export async function shareGemToTelegraph(
  gemId: string,
  threadId: string,
): Promise<{ ok: boolean; card: any }> {
  return apiFetch(`/api/hidden-gems/${gemId}/share-telegraph`, {
    method: 'POST',
    body: JSON.stringify({ threadId }),
  });
}

/** Add a gem to a trip plan. */
export async function addGemToPlan(
  gemId: string,
  tripId: string,
): Promise<{ ok: boolean; planItemId: string }> {
  return apiFetch(`/api/hidden-gems/${gemId}/plan`, {
    method: 'POST',
    body: JSON.stringify({ tripId }),
  });
}

/** Apply to become a local guide. */
export async function applyForGuide(
  bio?: string,
  cityExpertise?: string[],
): Promise<{ ok: boolean; guide: GuideProfile }> {
  return apiFetch('/api/hidden-gems/guides/apply', {
    method: 'POST',
    body: JSON.stringify({ bio, cityExpertise }),
  });
}

// The mapping lives in hiddenGemsMappers.ts (react-native-free) so it can be
// unit-tested; re-exported here so existing importers are unaffected.
export { normalizeGuideProfile } from './hiddenGemsMappers.ts';

/** Get a guide's public profile. */
export async function getGuideProfile(userId: string): Promise<GuideProfile | null> {
  try {
    const data = await apiFetch<{ guide: any }>(`/api/hidden-gems/guides/${userId}`);
    return normalizeGuideProfile(data.guide);
  } catch (error) { // 404: no active guide, or the feature is off. Anything else was not found out.
    if ((error as { status?: number } | null)?.status === 404) return null; throw error;
  }
}

/** Update a gem (owner/guide edit). */
export async function updateGem(
  gemId: string,
  patch: {
    description?: string;
    safetyNotes?: string;
    bestTimeToGo?: string;
    localEtiquette?: string;
    vibeTags?: string[];
    priceRange?: string;
    sensitivityLevel?: GemSensitivity;
    layoverSafe?: boolean;
    minimumLayoverMinutes?: number;
  },
): Promise<HiddenGem> {
  const data = await apiFetch<{ gem: any }>(`/api/hidden-gems/${gemId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return mapGem(data.gem);
}

// ── Sensitivity display helpers ───────────────────────────────────────────────

export function sensitivityLabel(level: GemSensitivity): string {
  switch (level) {
    case 'public':               return tr('common.public');
    case 'approximate':          return tr('gems.approximateLocation');
    case 'reveal_after_save':    return tr('gems.saveToRevealLocation');
    case 'reveal_after_acceptance': return tr('gems.locationShownTripOnly');
    case 'protected':            return tr('gems.protected');
  }
}

export function verificationBadge(level: GemVerificationLevel): string {
  switch (level) {
    case 'unverified':  return tr('gems.unverified');
    case 'community':   return tr('gems.communityVerified');
    case 'guide':       return tr('gems.guideVerified');
    case 'gps_verified': return tr('gems.gpsVerified');
    case 'admin':       return tr('gems.official');
  }
}

// ── §16.1 OUTCOME (census-media §21) — pure helpers live in hiddenGemsMappers
// (no react-native), so node tests and the gem page share one definition.
export { normalizeGemVisitOutcomes, gemVisitOutcomeSentence, type GemVisitOutcomes } from './hiddenGemsMappers.ts';
