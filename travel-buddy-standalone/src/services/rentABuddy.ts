/**
 * Rent a Buddy — mobile service layer
 *
 * Typed fetch helpers for all Rent a Buddy API endpoints.
 * Pattern: same as tripCrewLocation.ts / hiddenGems.ts —
 * EXPO_PUBLIC_API_BASE_URL + Supabase Bearer token via authHeaders().
 */
import { bookingFailureCode, noReply } from './rentABuddyBookingErrors.ts'; import type { SafetyBookingKind } from './rentABuddySafetyBooking.ts';
import { captureMessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { freshToken } from './adminApi.ts';
import { cityCoordSpread } from '../lib/cityCoords.ts'; import { answerWithin, CHANGE_ANSWER_MS, PROVIDER_ANSWER_MS, READ_ANSWER_MS } from '../lib/answerWithin.ts'; import { lackedToken, signedInAccount } from './missingToken.ts';
import type { BuddyCancelledPayment, BuddyMoneyBack } from '../lib/buddyCancelledPayment.ts';

// Booking-refusal classification + copy. Defined in their own import-free module
// so they are unit-testable without pulling in react-native, and re-exported
// here because rentABuddy.ts is where every caller imports from.
export {
  BOOKING_UNAVAILABLE_CODES,
  isBookingUnavailable, needsAnotherPlace,
  bookingErrorCopy,
  bookingRefusalAction,
  classifyBookingRefusal,
  noReply,
} from './rentABuddyBookingErrors.ts';
export type { BookingRefusalAction, BookingRefusal } from './rentABuddyBookingErrors.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

export type BuddyStatus = 'pending' | 'active' | 'paused' | 'rejected' | 'suspended';
export type BookingStatus = | 'pending' | 'confirmed' | 'completed_pending_traveler_confirmation' | 'declined' | 'cancelled_by_traveler' | 'cancelled_by_buddy'
  | 'requested' | 'scheduled' | 'in_progress' | 'completed' | 'cancelled' | 'disputed'
  | 'expired' | 'no_show_pending';
export type ApplicationStatus = 'pending' | 'under_review' | 'approved' | 'rejected';

export type BuddyCategory =
  | 'arrival' | 'city' | 'nightlife' | 'language' | 'content' | 'food'
  | 'nature' | 'culture' | 'adventure' | 'shopping' | 'wellness' | 'other' | 'layover';

export interface BuddyProfile {
  id: string;
  userId: string;
  /** census-trust TV-2c — the server's current identity-verification badge (search listings), or null/absent. */
  identityBadge?: { tier: 'id' | 'id_selfie' } | null;
  displayName: string | null;
  tagline: string | null;
  bio: string | null;
  languages: string[];
  city: string;
  country: string | null;
  categories: BuddyCategory[];
  hourlyRateUsd: number | null;
  status: BuddyStatus;
  verified: boolean;
  verifiedAt: string | null;
  averageRating: number | null;
  reviewCount: number;
  responseTimeH: number | null;
  coverPhotoUrl: string | null;
  galleryUrls: string[];
  createdAt: string;
  updatedAt: string;
  availableNow?: boolean;
  buddyLevel?: string;
  /** Distance in km from the queried coordinates — set by search when lat/lng were sent.
   *  Measured to the buddy's approximate meetup base when pinned, else their city centre. */
  distanceKm?: number | null;
  /** Approximate (neighbourhood-level) meetup-base pin, when the buddy has set one. */
  meetupBaseLat?: number | null;
  meetupBaseLng?: number | null;
  /** Trust score (0–100) computed server-side. Null when not yet computed. */
  trustScore?: number | null;
  /** Human-readable trust tier label, e.g. "Trusted Traveler". */
  trustLabel?: string | null;
  /** Public factor breakdown — hints are always null for non-owners. */
  trustScoreBreakdown?: {
    factors: Array<{
      key: string;
      label: string;
      points: number;
      maxPoints: number;
      maxed: boolean;
      hint: null;
    }>;
  } | null;
}

export interface BuddyPackage {
  studioEdition?:number;studioContent?:Record<string,unknown>;
  id: string;
  buddyId: string;
  title: string;
  description: string | null;
  category: string;
  durationH: number;
  priceUsd: number;
  maxGroup: number;
  isActive: boolean;
  /** Included stops shown to travelers. */
  stops?: string[];
  /** Meetup instructions/rules shown after booking. */
  meetupRules?: string | null;
  /** Travellers see only an approved one. */
  adminReviewStatus?: 'pending' | 'approved' | 'disabled';
  createdAt: string;
  updatedAt: string;
}

export interface BuddyAddon {
  id: string;
  buddyId: string;
  title: string;
  description: string | null;
  priceUsd: number;
  isActive: boolean;
  createdAt: string;
}

export interface BuddyAvailability {
  id: string;
  buddyId: string;
  date: string;
  timeSlots: string[];
  isAvailable: boolean;
  notes: string | null;
}

export interface ReviewedSettlement {
  currency: 'USD';
  buddyId: string;
  serviceMinor: number;
  tipMinor: number;
  milestones: { id: string; label: string; amountMinor: number }[];
}

export interface BuddyBooking {
  settlementTerms?: ReviewedSettlement;
  paymentMode?: string;
  depositUsd?: number;
  meetingCardViewerId?:string;
  pilotFeedbackEligible?:boolean;experienceReceipt?:{edition:number;content:Record<string,unknown>};gapReceipt?:Record<string,unknown>;
  settlementHold?: boolean;
  /** For the payer of every cancelled booking. */
  cancelledPayment?: BuddyCancelledPayment;
  cancelTerms?: { basis: 'unavailable' } | { basis: 'none'; changeId: null; step: null } | { basis: 'full' | 'review'; changeId: string; step: number };
  /** Only when the Buddy cancelled and money that was taken is still here. */
  moneyBack?: BuddyMoneyBack;
  cashBalanceUsd?: number;
  cashBalanceConfirmedByBuddy?: boolean;
  cashBalanceConfirmedByTraveler?: boolean;
  quoteVersion?: number;
  generation?: number;
  buddyAccepted?: boolean;
  viewerIsTraveler?: boolean; /** Only for the traveller, in getBooking. Absent: it could not be read, or an older server. */ safeReturnCheckIn?: boolean; /** The reminder can still come, also a little after an early end. */ safeReturnToCome?: boolean;
  quoteRetired?: boolean; /** Only in getDashboardRequests: this Buddy's share by the server's fee, an estimate. null: it could not be worked out. Absent: an older server. */ earningsEstimateUsd?: number | null;
  quoteExpiresAt?:string; answerBy?: string | null; // server: when an answer stops being possible (deadline or service date); waiting requests only
  requestId?: string;
  meetingPlace?: string;
  timeZone?: string;
  startsAt?: string;
  totalMinor?: number;
  id: string;
  buddyId: string;
  travelerId: string;
  packageId: string | null;
  tripId: string | null;
  bookingDate: string;
  startTime: string | null;
  durationH: number;
  groupSize: number;
  city: string;
  category: string;
  notes: string | null;
  totalUsd: number;
  status: BookingStatus;
  cancelledAt: string | null;
  confirmedAt: string | null;
  completedAt: string | null; startedAt?: string | null; /** Only in getMyRequests, for a booking the Buddy accepted. */ travelerName?: string | null;
  createdAt: string;
  updatedAt: string;
  routePlan: Array<{ location: string; description?: string }>;
  telegraphThreadId: string | null;
  /** Post-completion reconnect flags — both true means the pair opted to stay connected. */
  stayConnectedTraveler?: boolean;
  stayConnectedBuddy?: boolean;
}

export interface BuddyReview {
  id: string;
  bookingId: string;
  reviewerId: string;
  buddyId: string;
  rating: number;
  body: string | null;
  photos: string[];
  isPublic: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BuddyApplication {
  id: string;
  userId: string;
  status: ApplicationStatus;
  city: string;
  country: string | null;
  categories: BuddyCategory[];
  languages: string[];
  motivation: string | null;
  /** Wizard-collected profile fields, surfaced for admin review (from rent_buddy_profiles). */
  displayName: string | null;
  bio: string | null;
  hourlyRateUsd: number | null;
  availability: Array<Record<string, unknown>>;
  zones: string[];
  socialLinks: Record<string, string>;
  reviewNotes: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type BuddySortBy =
  | 'best_match'
  | 'highest_rated'
  | 'available_soon'
  | 'price_low'
  | 'price_high'
  | 'response_time'
  | 'newest';

/**
 * Coordinates must be provided together or not at all — a half pair (only lat
 * or only lng) is a type error, so callers can't accidentally send one-sided
 * coordinates to the proximity-ranking endpoint.
 */
export type CoordPair =
  | {
      /** Latitude of the user's current location — enables proximity-based ranking on the server. */
      lat: number;
      /** Longitude of the user's current location — enables proximity-based ranking on the server. */
      lng: number;
    }
  | { lat?: never; lng?: never };

export type BuddySearchParams = {
  city: string;
  category?: BuddyCategory;
  date?: string;
  groupSize?: number;
  language?: string;
  maxBudgetUsd?: number;
  sortBy?: BuddySortBy;
  verifiedOnly?: boolean;
  minRating?: number;
  page?: number;
  perPage?: number; /** The page shows them although nobody asked for them: without those who do not want to be suggested, and what could not be read is an error. */ suggested?: true;
} & CoordPair;

export interface BuddySearchResult {
  buddies: BuddyProfile[];
  total: number;
  page: number;
  perPage: number;
}

export interface BuddyDashboardSummary {
  profile: BuddyProfile | null;
  upcomingBookings: number;
  pendingRequests: number;
  totalEarningsUsd: number | null; // after commission, refunds and disputes; null when it could not be totalled
  averageRating: number | null;
  reviewCount: number;
}

export interface BuddyEarnings {
  totalUsd: number;
  thisMonthUsd: number;
  completedBookings: number;
  breakdown: Array<{ month: string; totalUsd: number; bookingCount: number }>; bookings?: Array<{ bookingId: string; netUsd: number }>; // what the Buddy keeps from each
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

async function authHeaders(): Promise<Record<string, string>> {
  const token = await freshToken();
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

type ApiResult<T> = { ok: true; data: T; /** The server's clock when it answered (its Date header), where it can be read. */ serverMs?: number } | { ok: false; error: string; transportFailed?:boolean; httpStatus?:number; /** The server's `gate` field: which gate refused (see rentABuddyGates.ts). */ gate?: string; /** Safety exit only: is the person's own report stored? */ reportStored?: boolean };

/** For the panels that ask every few seconds: a request may stay open without an answer, and Stop must not wait for it. */
const ANSWER_LIMIT_MS = 10_000, NO_ANSWER = {ok:false as const,error:'network_error',transportFailed:true};

/** Every request ends. `read`: a POST that changes nothing. `limitMs`: more time, for a payment. With a signal, the caller has set the limit. */
async function apiFetch<T>(path: string, { read, limitMs, ...opts }: RequestInit & { read?: boolean; limitMs?: number } = {}): Promise<ApiResult<T>> {
  if (opts.signal) return sendOnce<T>(path, opts);
  const change = !read && !!opts.method && opts.method !== 'GET', r = await answerWithin<ApiResult<T>, ApiResult<T>>(limitMs ?? (change ? CHANGE_ANSWER_MS : READ_ANSWER_MS), signal => sendOnce<T>(path, { ...opts, signal }), NO_ANSWER);
  return change && !r.ok && noReply(r) && (r.transportFailed || r.error.startsWith('HTTP ')) ? { ...r, error: 'no_answer' } : r; // the server may have done it
}
async function sendOnce<T>(path: string, opts: RequestInit): Promise<ApiResult<T>> {
  try {
    const safety = opts.method === 'POST' && /^\/api\/rent-a-buddy\/(safety\/alert|bookings\/[^/]+\/safety\/(feel-unsafe|end-early|emergency-phrase))$/.test(path);
    const owner = safety ? captureMessagingOwnerRequest() : null;
    const account = signedInAccount(), headers = await authHeaders(); if (opts.signal?.aborted) return NO_ANSWER; // never send a late request
    if (owner && !owner.isCurrent()) return { ok: false, error: 'unauthenticated' };
    const send = () => fetch(`${apiBase()}${path}`, {
      ...opts,
      headers: { ...headers, ...(opts.headers as Record<string, string> | undefined) },
    });
    let res: Response;
    try { res = await send(); } catch (error) { return {ok:false,error:error instanceof Error?error.message:"network_error",transportFailed:true}; }
    if (!res.ok) {
      let body = await res.json().catch(() => ({}));
      // Only the sign-in gate can say for certain that nothing ran. A lost reply or any other 503 is never sent again from here.
      if (owner && headers.Authorization && res.status === 503 && body?.error === 'degraded_unavailable' && body.reason === 'sign_in_unchecked' && body.retryable === true) {
        await new Promise((done) => setTimeout(done, 500));
        if (!owner.isCurrent()) return { ok: false, error: 'unauthenticated' };
        if (opts.signal?.aborted) return NO_ANSWER;
        try { res = await send(); } catch (error) { return {ok:false,error:error instanceof Error?error.message:"network_error",transportFailed:true}; }
        if (res.ok) try { return { ok: true, data: await res.json() as T }; } catch { return { ok: false, error: 'network_error', transportFailed:true }; }
        body = await res.json().catch(() => ({}));
      }
      return { ok: false, ...(lackedToken(res.status, headers, account) ? {transportFailed:true} : {httpStatus:res.status}), error: bookingFailureCode(body, res.status), ...(typeof (body as any)?.gate === 'string' ? { gate: (body as any).gate as string } : {}), ...(typeof (body as any)?.reportStored === 'boolean' ? { reportStored: (body as any).reportStored as boolean } : {}) };
    }
    try { const data = await res.json() as T, serverMs = Date.parse(res.headers?.get?.('date') ?? ''); return { ok: true, data, ...(Number.isNaN(serverMs) ? {} : { serverMs }) }; }
    catch { return { ok: false, error: 'network_error', transportFailed:true }; } // accepted, but the reply was cut short
  } catch (err: any) {
    return { ok: false, error: err?.message ?? 'network_error' };
  }
}

// ── Search ────────────────────────────────────────────────────────────────────

export async function searchBuddies(params: BuddySearchParams): Promise<ApiResult<BuddySearchResult>> {
  return apiFetch<BuddySearchResult>('/api/rent-a-buddy/search', {
    method: 'POST', read: true,
    body: JSON.stringify(params),
  });
}

/**
 * The public list of Buddies, of one city or of all of them. A page that holds nobody although the total says so is an
 * end too: a Buddy may have been stopped, blocked or closed since the count.
 *
 * `available: 'now'` narrows it to those who are free. It is NOT the list of who may be offered to somebody: Buddies who
 * asked not to be recommended are only left out of `getAvailableNow`.
 */
export async function listBuddies(params: {
  city?: string; category?: BuddyCategory; available?: 'now'; page?: number; perPage?: number;
} = {}): Promise<ApiResult<BuddySearchResult & { totalPages?: number }>> {
  const qs = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) if (value != null && value !== '') qs.set(name, String(value));
  const query = qs.toString();
  return apiFetch(`/api/buddies${query ? `?${query}` : ''}`);
}

// ── Buddy profile ─────────────────────────────────────────────────────────────

export async function getBuddyProfile(buddyId: string, limitMs = READ_ANSWER_MS): Promise<ApiResult<{
  buddy: BuddyProfile | null;
  packages: BuddyPackage[];
  addons: BuddyAddon[];
  reviews: BuddyReview[];
  availability: BuddyAvailability[];
  savedByMe: boolean;
}>> {
  return apiFetch(`/api/rent-a-buddy/buddies/${buddyId}`, { limitMs });
}

export async function getBuddyProfileByUserId(userId: string): Promise<ApiResult<{
  buddy: BuddyProfile | null;
  packages: BuddyPackage[];
  addons: BuddyAddon[];
  reviews: BuddyReview[];
  availability: BuddyAvailability[];
  savedByMe: boolean;
}>> {
  return apiFetch(`/api/rent-a-buddy/by-user/${encodeURIComponent(userId)}`);
}

export async function getBuddyAvailability(
  buddyId: string,
  month?: string,
): Promise<ApiResult<{ availability: BuddyAvailability[] }>> {
  const qs = month ? `?month=${encodeURIComponent(month)}` : '';
  return apiFetch(`/api/rent-a-buddy/buddies/${buddyId}/availability${qs}`);
}

export type BuddyBlockedRange = {
  id: string;
  type: string;
  startDate: string; // ISO YYYY-MM-DD
  endDate: string;   // ISO YYYY-MM-DD (same as startDate for single-day blocks)
};

/** Upcoming blocked/vacation date ranges for a buddy (public). */
export async function getBuddyBlockedDates(
  buddyId: string,
): Promise<ApiResult<{ blocked: BuddyBlockedRange[] }>> {
  return apiFetch(`/api/rent-a-buddy/buddies/${buddyId}/blocked-dates`);
}

export async function getBuddyReviews(
  buddyId: string,
  page = 1,
): Promise<ApiResult<{ reviews: BuddyReview[]; total: number }>> {
  return apiFetch(`/api/rent-a-buddy/buddies/${buddyId}/reviews?page=${page}`);
}

// ── Bookings ──────────────────────────────────────────────────────────────────

export interface ExactAppointment {
  market: string;
  service: string;
  place_id: string;
  start: number;
  end: number;
  party: number;
  radius_m: number;
  currency: string;
  required: Record<string, number>;
  preferred: Record<string, number>;
  budget_minor: number | null;
  require_eta: boolean;
}
export interface PublishedAppointment {
  termsDigest: string;
  appointment: ExactAppointment;
  sourceVersion: number;
}
export type AppointmentSort = 'compatibility' | 'price_asc' | 'price_desc' | 'priority';
export interface ExactBuddyMatch {
  buddyId: string;
  displayName: string | null;
  scoreBp: number;
  quoteMinor: number | null;
  currency: string | null;
  timeZone: string;
  meetingPlace: string;
  arrivalKnown: boolean;
  features: Record<string, number>;
}
export function getPublishedAppointments(market: string, after = '') {
  return apiFetch<{ appointments: PublishedAppointment[]; next: string | null }>(
    `/api/rent-a-buddy/appointments?market=${encodeURIComponent(market)}${after ? '&after=' + after : ''}`,
  );
}
export function findExactBuddies(
  request: PublishedAppointment,
  sort: AppointmentSort,
  priorityKey?: string,
  offset = 0,
  snapshot?: string,
) {
  return apiFetch<{ results: ExactBuddyMatch[]; total: number; snapshot: string }>(
    '/api/rent-a-buddy/match',
    {
      method: 'POST', read: true,
      body: JSON.stringify({
        appointment: request.appointment,
        sourceVersion: request.sourceVersion,
        sort,
        priorityKey,
        offset,
        snapshot,
      }),
    },
  );
}
export interface LaterBuddyTime {
  request: PublishedAppointment;
  match: ExactBuddyMatch;
  validUntil: number;
}
export function getLaterBuddyTimes(buddyId: string, original: PublishedAppointment, after?: string) {
  return apiFetch<{ options: LaterBuddyTime[]; next: string | null }>('/api/rent-a-buddy/appointments/later-times', {
    method: 'POST', read: true, body: JSON.stringify({ buddyId, original: original.termsDigest, sourceVersion: original.sourceVersion, after }),
  });
}

export interface AppointmentOption {
  startsAt: string;
  termsDigest: string;
  sourceVersion: number;
  placeId: string;
  meetingPlace: string;
  required: Record<string, number>;
  preferred: Record<string, number>;
  budgetMinor: number | null;
  radiusM: number;
  requireEta: boolean;
}
export function checkoutAppointmentOptions(intent: {
  buddyId: string;
  market: string;
  service: string;
  meetingPlace: string;
  totalMinor: number;
  bookingDate: string;
  startTime: string;
  timeZone: string;
  fold?: 0 | 1;
  durationH: number;
  party: number;
}) {
  return apiFetch<{ options: AppointmentOption[] }>('/api/rent-a-buddy/appointment-options', {
    method: 'POST', read: true,
    body: JSON.stringify(intent),
  });
}

export async function createBooking(payload: {
  buddyId: string;
  packageId?: string;
  reviewedTotalMinor?: number;
  settlementTerms?: ReviewedSettlement;
  marketOffer?:{id:string;version:string};
  paymentMode?:string;
  lateRescue?: { offerId:string; revision:number };
  replaces?: { offerId:string; quoteVersion:number; generation:number };
  openKey?:string;
  appointmentProtocol?: 1;
  timeZone?: string;
  fold?: 0 | 1;
  termsDigest?: string;
  sourceVersion?: number;
  placeId?: string;
  tripId?: string;
  bookingDate: string;
  startTime?: string;
  durationH: number;
  groupSize: number;
  city: string;
  countryCode?: string;
  meetupLocation?: string;
  category: BuddyCategory;
  notes?: string;
  addonIds?: string[];
  acceptSafety?: boolean; layoverSessionId?: string; /** The traveller's "Safe Return check-in". */ safeReturnEnabled?: boolean;
}): Promise<ApiResult<{ booking: BuddyBooking | null; /** The choice above is kept. Absent: an older server, which keeps none. */ safeReturnStored?: boolean }>> {
  return apiFetch('/api/rent-a-buddy/bookings', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function listMyBookings(): Promise<ApiResult<{ bookings: BuddyBooking[] }>> {
  return apiFetch('/api/rent-a-buddy/bookings');
}

/** The traveller's own requests to Buddies, newest first, whatever became of them. */
export async function listMySentRequests(): Promise<ApiResult<{ requests: BuddyRequest[] }>> {
  return apiFetch('/api/rent-a-buddy/me/sent-requests', { cache: 'no-store' });
}

export async function getBooking(bookingId: string): Promise<ApiResult<{ booking: BuddyBooking | null }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}`);
}

export async function cancelBooking(
  bookingId: string,
  reason?: string,
  cancelTerms?: BuddyBooking['cancelTerms'],
): Promise<ApiResult<{ ok: boolean; payment?: BuddyCancelledPayment }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/cancel`, {
    method: 'POST', limitMs: PROVIDER_ANSWER_MS, // the server also asks the payment provider to stop open payments
    body: JSON.stringify({ cancellation_reason: reason?.trim() || undefined, cancelTerms }),
  });
}

// ── Reviews ───────────────────────────────────────────────────────────────────

export async function submitReview(
  bookingId: string,
  payload: {
    rating: number; body?: string; photos?: string[];
    /** Per-category star ratings keyed by category id. */
    categoryRatings?: Record<string, number>;
    /** Admin-only safety note — never shown publicly. */
    privateNote?: string;
    safetyScore?: number; communicationScore?: number; punctualityScore?: number;
  },
): Promise<ApiResult<{ review: BuddyReview | null }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/review`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ── Application ───────────────────────────────────────────────────────────────

export async function getMyApplication(): Promise<ApiResult<{ application: BuddyApplication | null }>> {
  return apiFetch('/api/rent-a-buddy/apply');
}

export async function submitApplication(payload: {
  city: string;
  country?: string;
  categories: BuddyCategory[];
  languages: string[];
  motivation?: string;
  socialLinks?: Record<string, string>;
  /** Wizard-collected profile fields persisted atomically on submission. */
  displayName?: string;
  bio?: string;
  hourlyRateUsd?: number;
  /** Weekly availability blocks, e.g. [{ day: 'monday', from: '09:00', to: '18:00' }] */
  availability?: Array<Record<string, unknown>>;
  /** Preferred meetup zone names or area slugs. */
  zones?: string[];
  /** Profile photo URLs uploaded during the application wizard (max 3). */
  photos?: string[];
}): Promise<ApiResult<{ application: BuddyApplication | null; message: string }>> {
  return apiFetch('/api/rent-a-buddy/apply', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// Submit an existing buddy profile for admin review.
// Unlike submitApplication() which creates a new application, this transitions an
// existing profile to pending_review status.  It preserves the full structured
// error body so the UI can render the specific missing fields and verification state.
export type ProfileSubmitResult =
  | { ok: true; status: string; message?: string }
  | { ok: false; error: 'incomplete_profile'; missing: string[]; message?: string }
  | { ok: false; error: 'verification_required'; verification_status: string; message?: string }
  | { ok: false; error: string; message?: string };

export async function submitProfileForReview(opts?: {
  acceptSafety?: boolean;
  acceptBoundaries?: boolean;
}): Promise<ProfileSubmitResult> {
  try {
    return await answerWithin(CHANGE_ANSWER_MS, async (signal): Promise<ProfileSubmitResult> => {
    const headers = await authHeaders(); if (signal.aborted) return { ok: false, error: 'no_answer' };
    const res = await fetch(`${apiBase()}/api/me/buddy-profile/submit`, {
      method: 'POST', signal,
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(opts ?? {}),
    });
    const body = await res.json().catch(() => (res.status === 502 || res.status === 504 ? { error: 'no_answer' } : {})) as Record<string, unknown>;
    if (!res.ok) {
      // Preserve full body so callers can read missing[], verification_status, etc.
      return { ok: false, ...body } as ProfileSubmitResult;
    }
    return { ok: true, ...body } as ProfileSubmitResult; }, { ok: false, error: 'no_answer' });
  } catch { return { ok: false, error: 'no_answer' }; }
}

// ── Saved ─────────────────────────────────────────────────────────────────────

export async function getMySavedBuddies(): Promise<ApiResult<{ saved: BuddyProfile[] }>> {
  return apiFetch('/api/rent-a-buddy/saved');
}

export async function saveBuddy(buddyId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/saved/${buddyId}`, { method: 'POST' });
}

export async function unsaveBuddy(buddyId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/saved/${buddyId}`, { method: 'DELETE' });
}

// ── Waitlist ──────────────────────────────────────────────────────────────────

export async function getMyWaitlist(): Promise<ApiResult<{ waitlist: Array<{ id: string; city: string; category: string | null; createdAt: string }> }>> {
  return apiFetch('/api/rent-a-buddy/waitlist');
}

export async function joinWaitlist(
  city: string,
  category?: string,
  coords?: CoordPair,
  extras?: { desiredDate?: string; desiredTime?: string; budgetUsd?: number; notes?: string },
): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch('/api/rent-a-buddy/waitlist', {
    method: 'POST',
    body: JSON.stringify({
      city, category,
      ...cityCoordSpread(coords),
      desiredDate: extras?.desiredDate || undefined,
      desiredTime: extras?.desiredTime || undefined,
      budgetUsd: typeof extras?.budgetUsd === 'number' && Number.isFinite(extras.budgetUsd) ? extras.budgetUsd : undefined,
      notes: extras?.notes || undefined,
    }),
  });
}

export async function leaveWaitlist(city: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/waitlist/${encodeURIComponent(city)}`, { method: 'DELETE' });
}

// ── Buddy dashboard ───────────────────────────────────────────────────────────

export async function getBuddyDashboard(): Promise<ApiResult<BuddyDashboardSummary>> {
  return apiFetch('/api/rent-a-buddy/dashboard');
}

export async function getDashboardRequests(): Promise<ApiResult<{ requests: BuddyBooking[] }>> {
  return apiFetch('/api/rent-a-buddy/dashboard/requests');
}

export interface DashboardAvailabilitySettings {
  availableNow: boolean;
  minNoticeHours: number | null;
  bufferMinutes: number | null;
  maxBookingsPerDay: number | null;
  blockedFrom: string | null;
  blockedTo: string | null;
}

export async function getDashboardAvailability(): Promise<ApiResult<{
  availability: BuddyAvailability[];
  settings?: DashboardAvailabilitySettings | null;
}>> {
  return apiFetch('/api/rent-a-buddy/dashboard/availability');
}

export async function setDashboardAvailability(entries: Array<{
  date: string;
  timeSlots: string[];
  isAvailable: boolean;
  notes?: string;
}>): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch('/api/rent-a-buddy/dashboard/availability', {
    method: 'POST',
    body: JSON.stringify({ entries }),
  });
}

export async function updateOffer(patch: Partial<Pick<BuddyProfile,
  'displayName' | 'tagline' | 'bio' | 'languages' | 'categories' | 'hourlyRateUsd'
>>): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch('/api/rent-a-buddy/dashboard/offer', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function getDashboardPackages(): Promise<ApiResult<{ packages: BuddyPackage[] }>> {
  return apiFetch('/api/rent-a-buddy/dashboard/packages');
}

export async function createPackage(pkg: Omit<BuddyPackage, 'id' | 'buddyId' | 'isActive' | 'createdAt' | 'updatedAt'>): Promise<ApiResult<{ pkg: BuddyPackage | null }>> {
  return apiFetch('/api/rent-a-buddy/dashboard/packages', {
    method: 'POST',
    body: JSON.stringify(pkg),
  });
}

export async function updatePackage(packageId: string, patch: Partial<BuddyPackage>): Promise<ApiResult<{ ok: boolean; adminReviewStatus?: BuddyPackage['adminReviewStatus'] }>> {
  return apiFetch(`/api/rent-a-buddy/dashboard/packages/${packageId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deletePackage(packageId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/dashboard/packages/${packageId}`, { method: 'DELETE' });
}

export async function getDashboardAddons(): Promise<ApiResult<{ addons: BuddyAddon[] }>> {
  return apiFetch('/api/rent-a-buddy/dashboard/addons');
}

export async function createAddon(addon: Pick<BuddyAddon, 'title' | 'description' | 'priceUsd'>): Promise<ApiResult<{ addon: BuddyAddon | null }>> {
  return apiFetch('/api/rent-a-buddy/dashboard/addons', {
    method: 'POST',
    body: JSON.stringify(addon),
  });
}

export async function updateAddon(addonId: string, patch: Partial<BuddyAddon>): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/dashboard/addons/${addonId}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function deleteAddon(addonId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/dashboard/addons/${addonId}`, { method: 'DELETE' });
}

export async function getDashboardEarnings(): Promise<ApiResult<BuddyEarnings>> {
  return apiFetch('/api/rent-a-buddy/dashboard/earnings');
}

// ── Booking lifecycle — Buddy side ────────────────────────────────────────────

export interface RecoveryOption { buddyId:string; name:string; totalMinor:number; scoreBp:number }
export interface RecoveryOptions {
  currentOfferId: string;
  termsDigest?: string;
  quoteVersion?: number;
  generation?: number;
  mode?: 'preview' | 'review';
  options: RecoveryOption[];
}
export interface ServiceOccurrence {
  settlementTerms?: ReviewedSettlement;
  origin?:string; teamRole?:string; essential?:boolean; roleAccepted?:boolean;
  zone?: string;
  replaces?: string | null;
  id: string;
  role: 'date' | 'outgoing' | 'incoming';
  buddyId: string;
  buddy: string | null;
  service: string;
  date: string;
  start: string;
  end: string;
  place: string;
  price: number;
  status: string;
  quote: number;
  generation: number;
  ready: boolean;
  failed: boolean;
  mine: boolean;
  reason?: string;
  servedFrom: string | null;
  servedUntil: string | null;
  agreedMinor: number | null;
  financeHold: boolean;
}
export interface ServicePlan {
  id: string;
  kind: 'series' | 'handoff' | 'team';
  state: 'review' | 'reserved' | 'applied' | 'void';
  traveler: boolean;
  token: string;
  occurrences: ServiceOccurrence[];
  originalMinor?: number | null;
  outgoingMinor: number | null;
  outgoingAgreed: boolean;
  transferredAt: string | null;
  history?: { selected: string[]; totalMinor: number; recordedAt: string }[] | null;
  decision: { selected: string[]; totalMinor: number; currency: string; pendingSettlement?: string[] } | null;
}
export const bookingServicePlans = (id: string) =>
  apiFetch<ServicePlan[]>(`/api/rent-a-buddy/bookings/${id}/service-plans`);
export const createServicePlan = (
  kind: ServicePlan['kind'],
  anchor: string,
  others: string[],
  retainedMinor: number | null,
  roles?:Record<string,{name:string;essential:boolean}>,
) =>
  apiFetch<string>('/api/rent-a-buddy/service-plans', {
    method: 'POST',
    body: JSON.stringify({ kind, anchor, others, retainedMinor,roles }),
  });
export const decideServicePlan = (
  plan: ServicePlan,
  action: 'agreeOutgoing' | 'acceptRemainder' | 'confirm' | 'discard' | 'acceptTeamRole',
  keep?: string[],
  totalMinor?: number,
  partialConsent?:boolean, bookingId?:string,
) =>
  apiFetch<unknown>(`/api/rent-a-buddy/service-plans/${plan.id}/decisions`, {
    method: 'POST',
    body: JSON.stringify({ action, token: plan.token, keep, totalMinor,partialConsent,bookingId }),
  });

export interface LateRescue {
  pilot?: boolean;
  delayEta?: string | null;
  trigger?: string | null;
  arrivalBy?: string | null;
  outcome: 'unreported' | 'waiting' | 'closing' | 'closed' | 'replaced' | 'met';
  meetup?: {
    available: boolean;
    seconds?: number | null;
    totalMinor: number;
    expiresAt?: string | null;
    verifiedAt?: string | null;
  };
  withdrawn?: boolean;
  reason?: string;
  revision: number;
  generation: number;
  reportedAt?: string;
  openedAt?: string | null;
  eta?: string | null;
  cutoff?: string;
  finish?: string;
  originalDurationH?: number;
  successor?: string | null;
  cashReported?: boolean;
  financeState?:
    | 'released'
    | 'refunded'
    | 'reconcile'
    | 'requested'
    | 'cash_review'
    | 'payment_review'
    | null;
  options: Array<
    RecoveryOption & {
      start: number;
      end: number;
      reviewBy: number;
      termsDigest: string;
      meetingPlace: string;
      timeZone: string;
    }
  >;
}
export type CashRescueAlert = {offer:string;proof:string;service:string;market:string;meeting:string;party:number;start:string;end:string;expires:string;price:number;responded:boolean};
export function cashRescueAlerts(response?:{offer:string;proof:string;accept:boolean}) {
  return apiFetch<{alerts:CashRescueAlert[]}>('/api/rent-a-buddy/rescue-alerts',response?{method:'POST',body:JSON.stringify(response)}:undefined);
}
export function setCashRescueWait(id:string,generation:number,revision:number,minutes:number) {
  return answerWithin(ANSWER_LIMIT_MS, signal => apiFetch<{ok:true}>('/api/rent-a-buddy/bookings/'+id+'/late-rescue',{method:'POST',body:JSON.stringify({action:'wait',generation,revision,minutes}),signal}), NO_ANSWER);
}
export function getLateRescue(id: string) {
  return answerWithin(ANSWER_LIMIT_MS, signal => apiFetch<LateRescue>(`/api/rent-a-buddy/bookings/${id}/late-rescue`, {signal}), NO_ANSWER);
}
export function changeLateRescue(
  id: string,
  action: 'report' | 'close' | 'withdraw' | 'shorten' | 'elect',
  generation: number,
  revision: number,
  instant?: string | null,
) {
  return answerWithin(ANSWER_LIMIT_MS, signal => apiFetch<{ ok: true }>(`/api/rent-a-buddy/bookings/${id}/late-rescue`, {
    method: 'POST', signal,
    body: JSON.stringify({
      action,
      generation,
      revision,
      ...(action === 'shorten' ? { returnBy: instant } : { eta: instant }),
    }),
  }), NO_ANSWER);
}

async function rabDeviceRequest<T>(path:string,body:unknown,signal:AbortSignal):Promise<ApiResult<T>> {
  try {
    const {rabDeviceHeaders}=await import('./rabDevice.ts');
    return await apiFetch<T>(path,{method:'POST',headers:await rabDeviceHeaders(),body:JSON.stringify(body),signal});
  } catch {return {ok:false,error:'registered_device_required'};}
}
export function verifyRescueMeetup(id:string,generation:number,revision:number,seconds:number,totalMinor:number,code:string|null,prepare=false){
  return answerWithin(ANSWER_LIMIT_MS, signal => rabDeviceRequest<{code?:string;expiresAt?:string;verifiedAt?:string;error?:string;prepared?:boolean}>(
    `/api/rent-a-buddy/bookings/${id}/rescue-meetup`,{generation,revision,seconds,totalMinor,code,prepare},signal), NO_ANSWER);
}
export interface ApproachGrant {
  state:'off'|'closed'|'offered'|'current'|'stale'|'awaiting_position'|'new_device'|'stopped';
  grant?:string; expiresAt?:string; /** Until expiresAt, from a newer server. */ secondsRemaining?:number; validUntil?:string; measuredAt?:string; latitude?:number|null; longitude?:number|null; accuracy?:number|null; eta?:string|null;
}
export function approachAction(id:string,action:'offer'|'accept'|'publish'|'read'|'stop',data:Record<string,unknown>={}){
  const path=`/api/rent-a-buddy/bookings/${id}/approach`;
  return answerWithin(ANSWER_LIMIT_MS, signal => action==='stop'?apiFetch<ApproachGrant>(path,{method:'POST',body:JSON.stringify({action,data}),signal}):rabDeviceRequest<ApproachGrant>(path,{action,data},signal), NO_ANSWER);
}
export function getRecoveryOptions(offerId:string) {
  return apiFetch<RecoveryOptions>(`/api/rent-a-buddy/bookings/${offerId}/recovery`);
}

export function appointmentAction(
  booking: BuddyBooking,
  action: 'accept' | 'confirm' | 'withdraw' | 'release',
) {
  // One logical decision on one generation reuses its identity across retries and restarts.
  const actionKey = [booking.id, booking.buddyId, booking.quoteVersion, booking.generation, action].join('/');
  return apiFetch<{ receipt: { action: string; generation: number }; replayed: boolean }>(
    `/api/rent-a-buddy/bookings/${booking.id}/appointment-actions`,
    {
      method: 'POST',
      body: JSON.stringify({
        action,
        actionKey,
        buddyId: booking.buddyId,
        quoteVersion: booking.quoteVersion,
        generation: booking.generation,
      }),
    },
  );
}

export async function acceptBooking(bookingId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/accept`, { method: 'POST' });
}

export async function declineBooking(bookingId: string, reason?: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/decline`, {
    method: 'POST',
    body: JSON.stringify({ decline_reason: reason ?? null }),
  });
}

export async function suggestChanges(bookingId: string, payload: {
  proposedDate?: string;
  proposedTime?: string;
  proposedDurationH?: number;
  /** Another meeting place. Only when it is another one: it is filed as a change of its own. */ proposedLocation?: string;
  message?: string;
}): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/suggest`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function startBooking(bookingId: string, payload?: {
  trustedCircleShared?: boolean;
  safeReturnEnabled?: boolean;
  emergencyContactCount?: number;
}): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/start`, {
    method: 'POST',
    body: JSON.stringify(payload ?? {}),
  });
}

export async function completeBooking(bookingId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/complete`, { method: 'POST' });
}

export async function optInStayConnected(bookingId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/stay-connected`, { method: 'POST' });
}

/** `seenDurationH`: the length that is on the screen. When the booking has another one by now, nothing is added. */ export async function addExtraTime(bookingId: string, hours: number, seenDurationH?: number): Promise<ApiResult<{ ok: boolean; newDurationH?: number }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/add-time`, {
    method: 'POST',
    body: JSON.stringify({ hours, seenDurationH }),
  });
}

export async function confirmCashBalance(
  bookingId: string,
  confirmed: boolean,
): Promise<ApiResult<{ ok: boolean; disputed: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/confirm-cash`, {
    method: 'POST',
    body: JSON.stringify({ confirmed }),
  });
}

export async function reportBooking(
  bookingId: string,
  payload: { reason?: string; details?: string },
): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/report`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function setRoutePlan(
  bookingId: string,
  stops: Array<{ name: string; notes?: string; eta?: string; lat?: number; lng?: number }>,
): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/route`, {
    method: 'POST',
    body: JSON.stringify({ stops }),
  });
}

export async function requestRouteChange(
  bookingId: string,
  payload: { newStops: Array<{ name: string; notes?: string; eta?: string }>; reason?: string },
): Promise<ApiResult<{ routeChangeRequest: any }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/route-change`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ── Buddy-initiated offers ─────────────────────────────────────────────────────

export interface BuddyOfferPayload {
  priceUsd: number;
  proposedDate: string;
  proposedTime?: string;
  meetupLocation?: string;
  includedServices: string[];
  message?: string;
  addonIds?: string[];
}

/**
 * Buddy sends a custom offer against an open traveller request.
 * Server: POST /api/rent-a-buddy/requests/:requestId/offers
 */
export async function createBuddyOffer(
  requestId: string,
  payload: BuddyOfferPayload,
): Promise<ApiResult<{ offer: BuddyOffer }>> {
  return submitOffer(requestId, buddyOfferBody(payload));
}
/** The same offer as the server takes it, also to look for it when the reply was lost. */
export function buddyOfferBody(payload: BuddyOfferPayload): Parameters<typeof submitOffer>[1] {
  return {
    proposedPriceUsd: payload.priceUsd,
    proposedStart: payload.proposedDate
      ? `${payload.proposedDate}T${payload.proposedTime ?? '00:00'}:00`
      : undefined,
    meetupLocation: payload.meetupLocation,
    includedServices: payload.includedServices,
    message: payload.message,
    addonsOffered: payload.addonIds,
  };
}

// ── Safety routes ─────────────────────────────────────────────────────────────

/** The traveller's "Safe Return check-in" of a booking: the choice of the checkout, changed later. */
export async function setSafeReturnCheckIn(
  bookingId: string,
  on: boolean,
): Promise<ApiResult<{ ok: boolean; safeReturnCheckIn: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/safety/safe-return`, {
    method: 'PUT', body: JSON.stringify({ on }),
  });
}

/** Every alert goes to one route, with the booking it is about. `guessed`: the app picked it and no person did, so the server may name the meeting of now instead. */ export async function feelUnsafe(bookingId: string | null, details?: string, guessed = false): Promise<ApiResult<SafetyAlertStored>> {
  const press = (path: string) => apiFetch<SafetyAlertStored>(path, { method: 'POST', limitMs: ANSWER_LIMIT_MS, body: JSON.stringify({ bookingId, details, guessed, tzOffsetMinutes: -new Date().getTimezoneOffset() }) }); // then the screen says to call for help
  const account = signedInAccount(), res = await press('/api/rent-a-buddy/safety/alert'), unknownRoute = !res.ok && res.httpStatus === 404 && res.error === 'HTTP 404'; // an older server: no route, so no error of its own
  return unknownRoute && bookingId && signedInAccount() === account ? press(`/api/rent-a-buddy/bookings/${bookingId}/safety/feel-unsafe`) : res;
}

export async function endBookingEarly(bookingId: string, reason?: string): Promise<ApiResult<{ ok: boolean }>> {
  const owner = captureMessagingOwnerRequest();
  const press = () => apiFetch<{ ok: boolean }>(`/api/rent-a-buddy/bookings/${bookingId}/safety/end-early`, { method: 'POST', body: JSON.stringify({ reason }), limitMs: READ_ANSWER_MS });
  let r = await press(); // "report_not_stored" or `reportStored: false`: the session is over, but the report is not with the safety team
  if (!r.ok && (r.error === 'report_not_stored' || r.reportStored === false) && owner) {
    await new Promise(resolve => setTimeout(resolve, 1500));
    if (owner.isCurrent()) {
      r = await press();
      // A failed report retry cannot undo the confirmed end of the session.
      if (!r.ok && r.reportStored === undefined && r.error !== 'report_not_stored') {
        return {ok:false, error:'exit_report_unconfirmed'};
      }
    }
  }
  return r.ok || r.reportStored === undefined ? r : r.reportStored ? { ok: true, data: { ok: true } } : { ok: false, error: 'report_not_stored' };
}

export type EmergencyPhraseOption = {
  id: string;
  label: string;
};

export async function triggerEmergencyPhrase(bookingId: string): Promise<ApiResult<{
  travelerOnly: boolean;
  prompt: string;
  options: EmergencyPhraseOption[];
}>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/safety/emergency-phrase`, {
    method: 'POST', limitMs: ANSWER_LIMIT_MS,
    body: JSON.stringify({}),
  });
}

// ── My Buddy profile ──────────────────────────────────────────────────────────

export async function getMyBuddyProfile(): Promise<ApiResult<{ profile: BuddyProfile | null }>> {
  return apiFetch('/api/rent-a-buddy/me/profile');
}

export async function updateMyBuddyProfile(patch: Partial<BuddyProfile>): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch('/api/rent-a-buddy/me/profile', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function getMyRequests(): Promise<ApiResult<{ requests: BuddyBooking[] }>> {
  return apiFetch('/api/rent-a-buddy/me/requests?old=1'); // with old sessions that were never closed: the rule of rentABuddySafetyBooking.ts knows them
}

// ── Availability settings ──────────────────────────────────────────────────────

export interface AvailabilitySettings {
  availableNow?: boolean;
  minNoticeHours?: number;
  bufferMinutes?: number;
  maxBookingsPerDay?: number;
  /** ISO date (YYYY-MM-DD). Send '' to clear the blocked range. */
  blockedFrom?: string;
  /** ISO date (YYYY-MM-DD). Send '' to clear the blocked range. */
  blockedTo?: string;
}

export async function setAvailabilitySettings(settings: AvailabilitySettings): Promise<ApiResult<{ ok: boolean; /** The switch as it is now, also when it was not sent. An older server does not say it. */ availableNow?: boolean }>> {
  return apiFetch('/api/rent-a-buddy/dashboard/availability/settings', {
    method: 'PATCH',
    body: JSON.stringify(settings),
  });
}

/**
 * Get or create a Telegraph thread for a rent-a-buddy booking.
 * Returns the thread ID to navigate to messages/[id].tsx with
 * threadType='rent_buddy_booking' and contextId=bookingId.
 */
export async function getOrCreateBookingThread(bookingId: string): Promise<ApiResult<{
  threadId: string;
  bookingId: string;
  isNew: boolean;
}>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/thread`, { method: 'POST' });
}

// ── Marketplace — Types ───────────────────────────────────────────────────────

export type OfferStatus = 'pending' | 'accepted' | 'declined' | 'expired' | 'withdrawn';
export type RequestStatus = 'open' | 'matched' | 'expired' | 'cancelled' | 'closed';
export type WaitlistStatus = 'active' | 'matched' | 'expired' | 'cancelled';

export interface MatchPreferences {
  need?: string | null;
  vibe?: string | null;
  energy?: string | null;
  language?: string | null;
  budgetMinUsd?: number | null;
  budgetMaxUsd?: number | null;
  bookingLength?: string | null;
  safetyPrefs?: Record<string, boolean>;
  groupSize?: number;
  femaleOnly?: boolean;
  publicOnly?: boolean;
  rawAnswers?: Record<string, string>;
}

export interface BuddyOffer {
  gapPlan?:Record<string,unknown>;
  id: string;
  requestId: string;
  buddyProfileId: string;
  buddyUserId: string;
  proposedPriceUsd: number;
  depositAmountUsd: number;
  cashBalanceUsd: number;
  proposedStart: string | null;
  proposedEnd: string | null;
  meetupLocation: string | null;
  message: string | null;
  includedServices: string[];
  addonsOffered: unknown[];
  paymentMode: string;
  expiresAt: string;
  status: OfferStatus;
  acceptedBookingId: string | null;
  createdAt: string;
  buddy?: BuddyProfile | null;
}

export interface BuddyRequest {
  gap?:{shared:Record<string,any>;opens_at:string;return_by:string};
  id: string;
  travelerId: string;
  city: string;
  lat: number | null;
  lng: number | null;
  category: string;
  desiredDate: string | null;
  desiredTime: string | null;
  durationMinutes: number;
  groupSize: number;
  budgetMinUsd: number | null;
  budgetMaxUsd: number | null;
  languageNeeded: string | null;
  energyType: string | null;
  paymentModePref: string | null;
  notes: string | null;
  status: RequestStatus;
  expiresAt: string;
  createdAt: string;
}

export interface SavedBuddyEntry {
  buddyId: string;
  notes: string | null;
  savedAt: string;
  updatedAt: string;
  buddy: BuddyProfile | null;
}

export interface WaitlistEntry {
  id: string;
  city: string;
  category: string | null;
  language: string | null;
  budgetMaxUsd: number | null;
  desiredDate: string | null;
  desiredTime: string | null;
  notes: string | null;
  groupSize: number;
  status: WaitlistStatus;
  expiresAt: string | null;
  createdAt: string;
}

export interface EarningsSummary {
  isEstimated: boolean;
  warning: string;
  today: { bookingCount: number; bookings: BuddyBooking[] };
  upcoming: { bookingCount: number; bookings: BuddyBooking[] };
  completed: {
    count: number; totalUsd: number;
    /** What the completed bookings say WOULD be charged in app. */
    depositScheduled: number;
    /**
     * Credited to the Buddy for bookings paid in app, after commission, refunds
     * and lost disputes, from the payment journal. 0 until a booking is paid in app.
     */
    depositCollected: number;
    cashBalanceDue: number; cashBalanceConfirmed: number; inAppAmountCollected: number;
  };
  /** Credited and not yet paid out. Negative when a lost dispute took back more. */
  awaitingPayoutUsd?: number;
  tips: { total: number; count: number };
  estimatedPlatformFeeUsd: number;
  estimatedBuddyEarningsUsd: number;
  statusBreakdown: { completed: number; disputed: number; cancelled: number };
  trustScore: number | null;
  trustLevel: string | null;
  profileViews: number;
  searchAppearances: number;
  repeatClientCount: number;
  cityRanking: number | null;
  averageRating: number | null;
  reviewCount: number;
}

export interface LedgerEntry {
  id: string;
  bookingId: string;
  pricingType: string | null;
  totalBookingUsd: number;
  addonsUsd: number;
  tipUsd: number;
  /** The rate this row was priced at, in basis points. 1000 == 10 %. */
  platformFeeBasisPoints: number | null;
  /** Derived from the basis points for display. null when the row records no rate. */
  platformFeePercent: number | null;
  platformFeeAmount: number;
  travelerServiceFeeAmount: number;
  buddyGrossAmount: number;
  buddyNetEstimatedAmount: number;
  depositAmount: number;
  inAppAmountCollected: number;
  cashBalanceDue: number;
  cashBalanceConfirmed: boolean;
  /** false once the booking was paid in app: the amount is then the credited one. */
  isEstimated: boolean;
  warning?: string;
  createdAt: string;
}

export interface DiscoverySection {
  key: string;
  title: string;
  buddies: BuddyProfile[];
  isCtaSection?: boolean;
}

export interface PricingSuggestion {
  label: string;
  minUsd: number;
  maxUsd: number;
  pricingType: string;
}

export interface MarketplacePackage extends BuddyPackage {
  city: string | null;
  depositRequired: boolean;
  depositPercent: number;
  paymentModesAllowed: string[];
  includedStops: unknown[];
  includedServices: string[];
  adminReviewStatus: 'pending' | 'approved' | 'disabled';
}

// ── Marketplace — Match ───────────────────────────────────────────────────────

export async function saveMatchPreferences(prefs: MatchPreferences): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch('/api/rent-a-buddy/match/preferences', {
    method: 'POST',
    body: JSON.stringify(prefs),
  });
}

export async function runMatch(city: string, preferences?: MatchPreferences, limit = 20): Promise<ApiResult<{
  results: Array<BuddyProfile & { compatibilityScore: number; scoreBreakdown: Record<string, number> }>;
  total: number;
}>> {
  return apiFetch('/api/rent-a-buddy/match', {
    method: 'POST', read: true,
    body: JSON.stringify({ city, preferences, limit }),
  });
}

// ── Marketplace — Discovery ───────────────────────────────────────────────────

export async function getDiscoverySections(city?: string): Promise<ApiResult<{
  sections: DiscoverySection[];
  city: string | null;
}>> {
  const qs = city ? `?city=${encodeURIComponent(city)}` : '';
  return apiFetch(`/api/rent-a-buddy/sections${qs}`);
}

export async function getAvailableNow(city?: string): Promise<ApiResult<{ buddies: BuddyProfile[] }>> {
  const qs = city ? `?city=${encodeURIComponent(city)}` : '';
  return apiFetch(`/api/rent-a-buddy/available-now${qs}`);
}

export async function getTopInCity(city: string): Promise<ApiResult<{ buddies: BuddyProfile[] }>> {
  return apiFetch(`/api/rent-a-buddy/cities/${encodeURIComponent(city)}/top`);
}

// ── Marketplace — Availability Settings ──────────────────────────────────────

export interface FullAvailabilitySettings {
  weeklyBlocks?: unknown[];
  oneTimeBlocks?: unknown[];
  vacationDates?: unknown[];
  minNoticeHours?: number | null; // null: no answer
  bufferMinutes?: number | null;
  maxBookingsPerDay?: number | null;
  nightlifeAvailable?: boolean;
  arrivalAvailable?: boolean;
  groupAvailable?: boolean;
  customAvailable?: boolean;
}

export async function getAvailabilitySettings(): Promise<ApiResult<{ settings: FullAvailabilitySettings | null }>> {
  return apiFetch('/api/rent-a-buddy/me/availability-settings');
}

export async function updateAvailabilitySettings(settings: FullAvailabilitySettings): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch('/api/rent-a-buddy/me/availability-settings', {
    method: 'PATCH',
    body: JSON.stringify(settings),
  });
}

export async function setAvailableNow(durationMinutes = 60): Promise<ApiResult<{ ok: boolean; availableUntil: string }>> {
  return apiFetch('/api/rent-a-buddy/me/available-now', {
    method: 'POST',
    body: JSON.stringify({ durationMinutes }),
  });
}

export async function clearAvailableNow(): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch('/api/rent-a-buddy/me/available-now', { method: 'DELETE' });
}

// ── Marketplace — Requests & Offers ──────────────────────────────────────────

export async function createRequest(payload: {
  city: string; lat?: number; lng?: number; category: string; desiredDate?: string; desiredTime?: string;
  durationMinutes?: number; groupSize?: number; budgetMinUsd?: number; budgetMaxUsd?: number;
  languageNeeded?: string; energyType?: string; safetyPrefs?: Record<string, boolean>;
  paymentModePref?: string; notes?: string;
}): Promise<ApiResult<{ request: BuddyRequest }>> {
  return apiFetch('/api/rent-a-buddy/requests', { method: 'POST', body: JSON.stringify(payload) });
}

export async function getRequest(requestId: string): Promise<ApiResult<{ request: BuddyRequest }>> {
  return apiFetch(`/api/rent-a-buddy/requests/${requestId}`);
}

export async function getMatchingRequests(): Promise<ApiResult<{ requests: BuddyRequest[] }>> {
  return apiFetch('/api/rent-a-buddy/me/matching-requests');
}

export async function getRequestOffers(requestId: string): Promise<ApiResult<{ offers: BuddyOffer[]; unavailable?: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/requests/${requestId}/offers`);
}

export async function submitOffer(requestId: string, payload: {
  proposedPriceUsd: number; depositAmountUsd?: number; cashBalanceDue?: number;
  gapPlan?:Record<string,unknown>;proposedStart?: string; proposedEnd?: string; meetupLocation?: string; message?: string;
  includedServices?: string[]; addonsOffered?: unknown[]; paymentMode?: string; expiresInHours?: number;
}): Promise<ApiResult<{ offer: BuddyOffer }>> {
  return apiFetch(`/api/rent-a-buddy/requests/${requestId}/offers`, { method: 'POST', body: JSON.stringify(payload) });
}

export async function getMyOffers(): Promise<ApiResult<{ offers: BuddyOffer[] }>> {
  return apiFetch('/api/rent-a-buddy/me/offers');
}

export interface MarketCheckout {
 previousOuting?:Record<string,unknown>;
  version:string; zone:string|null;
  terms:{offer:string;buddy:string;city:string;category:string;totalMinor:number;party:number|null;
    desiredDate:string|null;desiredTime:string|null;durationMinutes:number|null;startsAt:string|null;endsAt:string|null;
    gap?:{tripId:string;returnBy:string;brief:Record<string,unknown>;plan:Record<string,unknown>};meetingPlace:string|null;includedServices:string[];addonsOffered:unknown[];message:string|null;paymentMode:string};
}
export async function acceptOffer(offerId: string): Promise<ApiResult<MarketCheckout>> {
  return apiFetch(`/api/rent-a-buddy/offers/${offerId}/accept`, { method: 'POST',body:JSON.stringify({appointmentProtocol:1}),read:true }); // answers with the terms and writes nothing
}

export async function declineOffer(offerId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/offers/${offerId}/decline`, { method: 'POST' });
}

export async function withdrawOffer(offerId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/offers/${offerId}/withdraw`, { method: 'POST' });
}

// ── Marketplace — Enhanced Packages ──────────────────────────────────────────

export async function createPackageV2(payload: {
  title: string; description?: string; category: string; city?: string; durationH?: number;
  priceUsd: number; maxGroup?: number; depositRequired?: boolean; depositPercent?: number;
  paymentModesAllowed?: string[]; includedStops?: unknown[]; includedServices?: string[];
  addonIds?: string[]; isActive?: boolean;
}): Promise<ApiResult<{ pkg: MarketplacePackage; requiresAdminReview: boolean }>> {
  return apiFetch('/api/rent-a-buddy/me/packages/v2', { method: 'POST', body: JSON.stringify(payload) });
}

export async function updatePackageV2(packageId: string, patch: Partial<{
  title: string; description: string; priceUsd: number; maxGroup: number; isActive: boolean;
  depositRequired: boolean; depositPercent: number; paymentModesAllowed: string[];
  includedStops: unknown[]; includedServices: string[]; addonIds: string[];
}>): Promise<ApiResult<{ pkg: MarketplacePackage }>> {
  return apiFetch(`/api/rent-a-buddy/me/packages/v2/${packageId}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export async function getBuddyPackages(buddyId: string): Promise<ApiResult<{ packages: MarketplacePackage[] }>> {
  return apiFetch(`/api/rent-a-buddy/buddies/${buddyId}/packages`);
}

export async function getPackage(packageId: string): Promise<ApiResult<{ pkg: MarketplacePackage & { stops: unknown[] } }>> {
  return apiFetch(`/api/rent-a-buddy/packages/${packageId}`);
}

export async function bookPackage(packageId: string, payload: {
  groupSize?: number; bookingDate?: string; notes?: string; paymentMode?: string; /** The same for every try of one booking: it is made once. */ operationId?: string;
}): Promise<ApiResult<{ bookingId: string; booking: BuddyBooking }>> {
  return apiFetch(`/api/rent-a-buddy/packages/${packageId}/book`, { method: 'POST', body: JSON.stringify(payload) });
}

// ── Marketplace — Add-ons & Tips ──────────────────────────────────────────────

export async function getBuddyAddons(buddyId: string): Promise<ApiResult<{ addons: BuddyAddon[] }>> {
  return apiFetch(`/api/rent-a-buddy/buddies/${buddyId}/addons`);
}

export async function createMarketplaceAddon(payload: {
  title: string; description?: string; priceUsd: number; category?: string; requiresAdminApproval?: boolean;
}): Promise<ApiResult<{ addon: BuddyAddon }>> {
  return apiFetch('/api/rent-a-buddy/me/addons', { method: 'POST', body: JSON.stringify(payload) });
}

export async function updateMarketplaceAddon(addonId: string, patch: Partial<{ title: string; description: string; priceUsd: number; isActive: boolean }>): Promise<ApiResult<{ addon: BuddyAddon }>> {
  return apiFetch(`/api/rent-a-buddy/me/addons/${addonId}`, { method: 'PATCH', body: JSON.stringify(patch) });
}

export async function attachAddonsToBooking(bookingId: string, addonIds: string[]): Promise<ApiResult<{
  ok: boolean; newTotal: number; depositUsd: number; cashBalanceDue: number; addonsAdded: number;
}>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/addons`, { method: 'POST', body: JSON.stringify({ addonIds }) });
}

/** `operationId`: the same for every try of one tip, so that it is added once. */ export async function leaveTip(bookingId: string, amountUsd: number, note?: string, operationId?: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/tip`, { method: 'POST', body: JSON.stringify({ amountUsd, note, operationId }) });
}

// ── Marketplace — Saved & Waitlist ────────────────────────────────────────────

export async function saveBuddyWithNotes(buddyId: string, notes?: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/buddies/${buddyId}/save`, { method: 'POST', body: JSON.stringify({ notes }) });
}

export async function unsaveBuddyById(buddyId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/buddies/${buddyId}/save`, { method: 'DELETE' });
}

export async function getSavedBuddies(): Promise<ApiResult<{ saved: SavedBuddyEntry[] }>> {
  return apiFetch('/api/rent-a-buddy/me/saved-buddies');
}

export async function bookAgain(buddyId: string, payload?: { category?: string; durationH?: number; bookingDate?: string; notes?: string }): Promise<ApiResult<{ suggestion: unknown; message: string }>> {
  return apiFetch(`/api/rent-a-buddy/buddies/${buddyId}/book-again`, { method: 'POST', body: JSON.stringify(payload ?? {}) });
}

export async function joinWaitlistV2(payload: {
  city: string; category?: string; language?: string; budgetMaxUsd?: number;
  desiredDate?: string; desiredTime?: string; notes?: string; groupSize?: number; expiryDays?: number;
} & ({ lat: number; lng: number } | { lat?: never; lng?: never })): Promise<ApiResult<{ entry: WaitlistEntry }>> {
  return apiFetch('/api/rent-a-buddy/waitlist/v2', { method: 'POST', body: JSON.stringify(payload) });
}

export async function getWaitlistV2(): Promise<ApiResult<{ waitlist: WaitlistEntry[] }>> {
  return apiFetch('/api/rent-a-buddy/me/waitlist/v2');
}

export async function leaveWaitlistById(waitlistId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/waitlist/${waitlistId}`, { method: 'DELETE' });
}

// ── Marketplace — Pricing ─────────────────────────────────────────────────────

export async function getPricingSuggestion(params: {
  city: string; category: string; durationMinutes?: number; buddyLevel?: string; groupSize?: number; pricingType?: string;
}): Promise<ApiResult<PricingSuggestion>> {
  const qs = new URLSearchParams({
    city: params.city,
    category: params.category,
    durationMinutes: String(params.durationMinutes ?? 120),
    buddyLevel: params.buddyLevel ?? 'new',
    groupSize: String(params.groupSize ?? 1),
    pricingType: params.pricingType ?? 'hourly',
  }).toString();
  return apiFetch(`/api/rent-a-buddy/pricing/suggestion?${qs}`);
}

// ── Marketplace — Earnings ────────────────────────────────────────────────────

export async function getEarningsSummary(): Promise<ApiResult<EarningsSummary>> {
  return apiFetch('/api/rent-a-buddy/me/earnings/summary');
}

export async function getEarningsLedger(limit = 50, offset = 0): Promise<ApiResult<{ ledger: LedgerEntry[]; total: number }>> {
  return apiFetch(`/api/rent-a-buddy/me/earnings/ledger?limit=${limit}&offset=${offset}`);
}

// ── Compliance & Launch Hardening ─────────────────────────────────────────────

export interface EligibilityResult {
  eligible: boolean;
  reasons: string[];
  age: number | null;
  ageOk: boolean;
  phoneVerified: boolean;
  idVerified: boolean;
  riskStatus: string;
  disclaimers: { main: string; adultService: string; emergency: string };
}

export async function getMyEligibility(category?: string): Promise<ApiResult<EligibilityResult>> {
  const qs = category ? `?category=${encodeURIComponent(category)}` : '';
  return apiFetch(`/api/rent-a-buddy/me/eligibility${qs}`);
}

export interface LocationAvailability {
  available: boolean;
  waitlistOnly: boolean;
  reason?: string;
  minAge?: number;
  nightlifeMinAge?: number;
  requireIdVerification?: boolean;
  requirePhoneVerification?: boolean;
  fullPaymentRequired?: boolean;
  disclaimers?: { main: string; emergency: string };
}

export async function checkLocationAvailability(params: {
  country?: string; city?: string; category?: string;
}): Promise<ApiResult<LocationAvailability>> {
  const qs = new URLSearchParams(
    Object.fromEntries(Object.entries(params).filter(([, v]) => v != null)) as Record<string, string>,
  ).toString();
  return apiFetch(`/api/rent-a-buddy/availability/location${qs ? '?' + qs : ''}`);
}

export interface LaunchStatus {
  enabled: boolean;
  categories: Record<string, { enabled: boolean; waitlistOnly: boolean; minAge: number }>;
}

export async function getRentABuddyFeatureStatus(): Promise<ApiResult<LaunchStatus>> {
  return apiFetch('/api/rent-a-buddy/launch-status');
}

// ── Tag consent ───────────────────────────────────────────────────────────────

export interface TagConsent {
  id: string;
  bookingId: string;
  requesterId: string;
  targetId: string;
  postId: string | null;
  consentStatus: 'pending' | 'approved' | 'declined' | 'removed' | 'auto_removed';
  declineReason: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export async function requestTagConsent(
  bookingId: string,
  targetUserId: string,
  postId?: string,
): Promise<ApiResult<{ consent: TagConsent; ok: boolean; alreadyExists?: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/tag-consent`, {
    method: 'POST',
    body: JSON.stringify({ targetUserId, postId }),
  });
}

export async function approveTagConsent(consentId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/tag-consents/${consentId}/approve`, { method: 'POST' });
}

export async function declineTagConsent(consentId: string, reason?: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/tag-consents/${consentId}/decline`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function removeTagConsent(consentId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/tag-consents/${consentId}`, { method: 'DELETE' });
}

// ── Support reports ───────────────────────────────────────────────────────────

export type SupportCategory =
  | 'buddy_no_show' | 'traveler_no_show' | 'cash_dispute' | 'harassment'
  | 'adult_service_violation' | 'off_app_payment' | 'route_changed'
  | 'venue_scam' | 'refund_request' | 'fake_profile' | 'emergency' | 'other';

export interface SupportReport {
  id: string;
  bookingId: string;
  reporterId: string;
  category: SupportCategory;
  details: string | null;
  status: 'open' | 'in_review' | 'resolved' | 'closed';
  adminNotes: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export async function fileSupportReport(
  bookingId: string,
  category: SupportCategory,
  details?: string,
): Promise<ApiResult<{ report: SupportReport; templateResponse: { title: string; body: string } | null; ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/support/report`, {
    method: 'POST',
    body: JSON.stringify({ category, details }),
  });
}

// ── Training checklist ────────────────────────────────────────────────────────

export interface TrainingItem {
  key: string;
  label: string;
  completed: boolean;
}

export async function getTrainingChecklist(): Promise<ApiResult<{ checklist: TrainingItem[]; allComplete: boolean }>> {
  return apiFetch('/api/rent-a-buddy/me/training-checklist');
}

export async function completeTrainingItem(itemKey: string): Promise<ApiResult<{ ok: boolean; completedCount: number; allComplete: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/me/training-checklist/${itemKey}`, { method: 'POST' });
}

// ── Posting defaults ──────────────────────────────────────────────────────────

export interface PostingDefaults {
  hasActiveRentABuddyBooking: boolean;
  defaultDelayPost: boolean;
  defaultLocationGranularity: 'exact' | 'neighborhood' | 'city';
  suppressExactCoordinates: boolean;
  safetyNote: string | null;
}

export async function getPostingDefaults(): Promise<ApiResult<PostingDefaults>> {
  return apiFetch('/api/rent-a-buddy/me/posting-defaults');
}

// ── Earnings enhanced summary ─────────────────────────────────────────────────

export interface EarningsBreakdownSummary {
  /** Collected in app. Always 0; see EarningsSummary.completed above. */
  totalInAppUsd: number;
  /** What the bookings say WOULD be charged in app — the former totalInAppUsd. */
  totalInAppScheduledUsd: number;
  totalCashConfirmedUsd: number;
  totalPlatformFeesUsd: number;
  totalDisputedUsd: number;
  totalPendingUsd: number;
  /** Estimate of what the buddy is OWED. Unchanged by the collected zero. */
  totalNetUsd: number;
  yearlyNetUsd: number;
  monthlyBreakdown: Array<{
    month: string;
    totalUsd: number;
    bookingCount: number;
    /** Credited that month for bookings paid in app. */
    inApp: number;
    inAppScheduled: number;
    cash: number;
    fees: number;
  }>;
  taxNote: string;
  /** The commission in basis points. 1000 == 10 %. The rate of record. */
  platformFeeBasisPoints: number;
  /** Derived from the basis points for display only. */
  platformFeePct: number;
  isEstimated: boolean;
  warning: string;
}

export async function getEarningsBreakdownSummary(): Promise<ApiResult<EarningsBreakdownSummary>> {
  return apiFetch('/api/rent-a-buddy/dashboard/earnings/summary');
}

// ── Rollout & launch status ───────────────────────────────────────────────────

export type CityRolloutStatus =
  | 'disabled'
  | 'waitlist_only'
  | 'buddy_applications_open'
  | 'internal_testing'
  | 'beta_testing'
  | 'public_mvp'
  | 'paused'
  | 'suspended';

export interface LaunchStatusResponse {
  city: string;
  status: CityRolloutStatus;
  message: string;
  available: boolean;
  /** Real "someone is online right now in this city" count — the single
   * source of truth shared with /rent-a-buddy/available-now. `available`
   * above only means the city rollout status is public_mvp; it does NOT
   * mean anyone is actually available. Any surface claiming "buddies
   * available in X" must check this field, not `available` alone. */
  availableNowCount: number;
  betaAvailable: boolean;
  waitlistOpen: boolean;
  applicationsOpen: boolean;
  targetLaunchDate: string | null;
  /** The public_mvp city with the highest real availability when this city
   * is live but has zero buddies online right now. null when no other live
   * city has anyone available either. Never implies these buddies are local
   * to the viewer's city — the UI must label them with this city name. */
  suggestedCity?: string | null;
  /** Available-now count in suggestedCity at query time. */
  suggestedCityAvailableCount?: number;
}

export interface CityLaunchItem {
  city: string;
  country: string | null;
  status: CityRolloutStatus;
  targetLaunchDate: string | null;
  message: string;
}

/** GET /api/rent-buddy/launch-status?city=<city> */
export async function getLaunchStatus(city: string): Promise<ApiResult<LaunchStatusResponse>> {
  const q = encodeURIComponent(city);
  return apiFetch(`/api/rent-buddy/launch-status?city=${q}`);
}

/** GET /api/rent-buddy/launch-status — all cities */
export async function getAllLaunchStatuses(): Promise<ApiResult<{ cities: CityLaunchItem[] }>> {
  return apiFetch('/api/rent-buddy/launch-status');
}

export interface BetaAccessEntry {
  id: string;
  city: string;
  accessType: string;
  status: 'active' | 'revoked';
  createdAt: string;
}

/** GET /api/rent-buddy/me/beta-status */
export async function getMyBetaStatus(city?: string): Promise<ApiResult<{ hasBetaAccess: boolean; access: BetaAccessEntry[] }>> {
  const q = city ? `?city=${encodeURIComponent(city)}` : '';
  return apiFetch(`/api/rent-buddy/me/beta-status${q}`);
}

// ── Admin rollout endpoints ───────────────────────────────────────────────────

export interface AdminCityRollout {
  id: string;
  city: string;
  country: string | null;
  status: CityRolloutStatus;
  statusChangedAt: string | null;
  statusChangedBy: string | null;
  targetLaunchDate: string | null;
  buddyCap: number | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}

export async function adminGetCities(): Promise<ApiResult<{ cities: AdminCityRollout[] }>> {
  return apiFetch('/api/admin/rent-buddy/rollout/cities');
}

export async function adminCreateCity(payload: {
  city: string;
  country?: string;
  status?: CityRolloutStatus;
  targetLaunchDate?: string;
  buddyCap?: number;
  notes?: string;
}): Promise<ApiResult<{ city: AdminCityRollout }>> {
  return apiFetch('/api/admin/rent-buddy/rollout/cities', { method: 'POST', body: JSON.stringify(payload) });
}

export async function adminAdvanceCityStatus(cityId: string, overrideReason?: string): Promise<ApiResult<{ ok: boolean; fromStatus: CityRolloutStatus; toStatus: CityRolloutStatus }>> {
  return apiFetch(`/api/admin/rent-buddy/rollout/cities/${cityId}/advance-status`, {
    method: 'POST',
    body: JSON.stringify(overrideReason ? { overrideReason } : {}),
  });
}

export async function adminPauseCity(cityId: string, reason?: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/admin/rent-buddy/rollout/cities/${cityId}/pause`, { method: 'POST', body: JSON.stringify({ reason }) });
}

export async function adminResumeCity(cityId: string, resumeStatus?: CityRolloutStatus): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/admin/rent-buddy/rollout/cities/${cityId}/resume`, { method: 'POST', body: JSON.stringify({ resumeStatus }) });
}

export async function adminGetCityMetrics(cityId: string): Promise<ApiResult<any>> {
  return apiFetch(`/api/admin/rent-buddy/rollout/cities/${cityId}/metrics`);
}

export interface BetaAccessRecord {
  id: string;
  userId: string;
  city: string;
  accessType: string;
  status: 'active' | 'revoked';
  invitedBy: string | null;
  notes: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export async function adminGetBetaAccess(filters?: { city?: string; status?: string }): Promise<ApiResult<{ betaAccess: BetaAccessRecord[] }>> {
  const q = new URLSearchParams();
  if (filters?.city)   q.set('city', filters.city);
  if (filters?.status) q.set('status', filters.status);
  const qs = q.toString();
  return apiFetch(`/api/admin/rent-buddy/beta-access${qs ? `?${qs}` : ''}`);
}

export async function adminGrantBetaAccess(payload: {
  userId: string;
  city: string;
  accessType?: string;
  notes?: string;
}): Promise<ApiResult<{ betaAccess: BetaAccessRecord }>> {
  return apiFetch('/api/admin/rent-buddy/beta-access', { method: 'POST', body: JSON.stringify(payload) });
}

export async function adminRevokeBetaAccess(betaId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/admin/rent-buddy/beta-access/${betaId}/revoke`, { method: 'POST', body: '{}' });
}

export interface LaunchChecklist {
  id: string;
  cityRolloutId: string;
  checklistStatus: 'pending' | 'in_progress' | 'passed' | 'failed';
  policyScanPassed: boolean;
  safetyFlowPassed: boolean;
  bookingFlowPassed: boolean;
  telegraphPassed: boolean;
  trustScorePassed: boolean;
  paymentFlowPassed: boolean;
  moderationPassed: boolean;
  waitlistFlowPassed: boolean;
  buddyApplicationPassed: boolean;
  testedByAdminId: string | null;
  testedAt: string | null;
  notes: string | null;
}

export async function adminGetQAChecklists(cityRolloutId?: string): Promise<ApiResult<{ checklists: LaunchChecklist[] }>> {
  const q = cityRolloutId ? `?cityRolloutId=${cityRolloutId}` : '';
  return apiFetch(`/api/admin/rent-buddy/qa/checklists${q}`);
}

export async function adminMarkChecklistPassed(checklistId: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/admin/rent-buddy/qa/checklists/${checklistId}/mark-passed`, { method: 'POST', body: '{}' });
}

export async function adminMarkChecklistFailed(checklistId: string, reason?: string): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/admin/rent-buddy/qa/checklists/${checklistId}/mark-failed`, { method: 'POST', body: JSON.stringify({ reason }) });
}

export interface GlobalControls {
  id: 1;
  all_bookings_paused: boolean;
  applications_paused: boolean;
  cash_balance_paused: boolean;
  nightlife_paused: boolean;
  force_full_in_app: boolean;
  force_public_meetup: boolean;
  force_delayed_posting: boolean;
}

export async function adminGetGlobalControls(): Promise<ApiResult<{ controls: GlobalControls }>> {
  return apiFetch('/api/admin/rent-buddy/global-controls');
}

export async function adminUpdateGlobalControls(patch: Partial<Omit<GlobalControls, 'id'>>): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch('/api/admin/rent-buddy/global-controls', { method: 'PATCH', body: JSON.stringify(patch) });
}

/**
 * Checks whether Rent-a-Buddy is available in a given city using the server-side
 * rollout table. Returns { available: boolean, code?: string }.
 * Does NOT require authentication — safe to call from unauthenticated contexts.
 */
export async function checkCityAvailable(
  city: string,
): Promise<{ available: boolean; code?: string }> {
  try {
    const res = await apiFetch<{ available: boolean; code?: string; status?: string }>(
      `/api/rent-a-buddy/cities/${encodeURIComponent(city)}/available`,
    );
    if (!res.ok || res.data == null) return { available: false, code: 'service_unavailable' };
    return { available: res.data.available, code: res.data.code };
  } catch {
    return { available: false, code: 'service_unavailable' };
  }
}

export async function adminGetAuditLog(filters?: {
  cityRolloutId?: string;
  adminId?: string;
  action?: string;
  page?: number;
  perPage?: number;
}): Promise<ApiResult<{ logs: any[]; total: number; page: number; perPage: number }>> {
  const q = new URLSearchParams();
  if (filters?.cityRolloutId) q.set('cityRolloutId', filters.cityRolloutId);
  if (filters?.adminId)       q.set('adminId', filters.adminId);
  if (filters?.action)        q.set('action', filters.action);
  if (filters?.page)          q.set('page', String(filters.page));
  if (filters?.perPage)       q.set('perPage', String(filters.perPage));
  const qs = q.toString();
  return apiFetch(`/api/admin/rent-buddy/audit-log${qs ? `?${qs}` : ''}`);
}

// ── Profile checklist ──────────────────────────────────────────────────────────

export type ChecklistItem = {
  key: string;
  label: string;
  done: boolean;
  verificationRequired?: boolean;
};

export type ProfileChecklist = {
  checklist: ChecklistItem[];
  allComplete: boolean;
};

export async function getProfileChecklist(): Promise<ApiResult<ProfileChecklist>> {
  return apiFetch('/api/me/buddy-profile/checklist');
}

// ── Booking lifecycle helpers ──────────────────────────────────────────────────

export type DisputeReason =
  | 'cash_balance_disagreement'
  | 'no_show'
  | 'harassment'
  | 'policy_violation'
  | 'route_violation'
  | 'other';

export type BookingEvent = {
  id: string;
  event: string;
  from_status: string | null;
  to_status: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
};

export async function openDispute(
  bookingId: string,
  reason: DisputeReason,
): Promise<ApiResult<{ ok: boolean; disputeId: string | null }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/dispute`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function reportNoShow(
  bookingId: string,
  note?: string,
): Promise<ApiResult<{ ok: boolean; disputeId: string | null; gracePeriodExpiresAt?: string }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/no-show`, {
    method: 'POST',
    body: JSON.stringify({ note }),
  });
}

export async function travelerConfirmComplete(
  bookingId: string,
): Promise<ApiResult<{ ok: boolean }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/traveler-confirm`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export async function getBookingEvents(
  bookingId: string,
): Promise<ApiResult<{ events: BookingEvent[] }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/events`);
}

/** The check-in types POST /rent-a-buddy/bookings/:id/check-in accepts (its VALID_CHECKIN_TYPES). */
export type CheckInStatus =
  | 'arrival' | 'comfort_30min'
  | 'check_ok'
  | 'uncomfortable' | 'end_early'
  | 'contact_support' | 'start_safe_return'
  | 'emergency_phrase';

export async function submitCheckIn(
  bookingId: string,
  checkinType: CheckInStatus,
  response?: string,
): Promise<ApiResult<{ checkin: { id: string } | null }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/check-in`, {
    method: 'POST',
    body: JSON.stringify({ checkinType, response: response ?? null }),
  });
}

export async function getOpenDispute(
  bookingId: string,
): Promise<ApiResult<{ dispute: Record<string, unknown> | null }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/dispute`);
}

export async function rebookBooking(
  originalBookingId: string,
  payload: {
    bookingDate: string;
    startTime?: string;
    durationH?: number;
    groupSize?: number;
  },
): Promise<ApiResult<{ bookingId: string; booking: Record<string, unknown> }>> {
  return apiFetch(`/api/buddy-bookings/${originalBookingId}/rebook`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

// ── Testing-mode wiring (lane tm-rab, WP-01) ──────────────────────────────────
//
// Appended at the foot so the file stays line-neutral for the docs that cite it
// by line (docs/security/rent-a-buddy-booking-paths.md).

/** A suggested change to a booking (buddy_booking_change_requests), as GET …/change-requests returns it. */
export interface BookingChangeRequest {
  id: string;
  changeField: string;
  currentValue: Record<string, unknown>;
  proposedValue: Record<string, unknown>;
  reason: string | null;
  /** `pending` only while it can be answered: past `expiresAt` the server says `expired`. */
  status: string;
  /** Not sent by an older server. */
  expiresAt?: string | null;
  /** True when the viewer raised it — they wait; the other party answers. */
  requestedByMe: boolean;
  responseNote: string | null;
  respondedAt: string | null;
  createdAt: string;
}

/** The suggestions raised on a booking (PLAT-F43 "suggest another time"). Party-only on the server. */
export async function getBookingChangeRequests(
  bookingId: string,
): Promise<ApiResult<{ bookingStatus: string; changeRequests: BookingChangeRequest[] }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/change-requests`, { cache: 'no-store' });
}

/** Accept or decline the other party's suggestion. Accepting applies it to the booking server-side. */
export async function respondToChangeRequest(
  bookingId: string,
  changeRequestId: string,
  decision: 'accept' | 'decline',
  responseNote?: string,
): Promise<ApiResult<{ ok: boolean; decision: string; changeRequestId: string }>> {
  return apiFetch(`/api/rent-a-buddy/bookings/${bookingId}/respond-change-request`, {
    method: 'POST',
    body: JSON.stringify({ changeRequestId, decision, ...(responseNote ? { responseNote } : {}) }),
  });
}

/**
 * The statuses in which a buddy has a session to run: accepted and upcoming,
 * under way, and completed-awaiting-the-traveller. `confirmed` is legacy-only
 * on the server (never written now) but existing rows may carry it.
 */
export const BUDDY_SESSION_STATUSES = [
  'scheduled', 'confirmed', 'in_progress', 'completed_pending_traveler_confirmation',
] as const;

function mapBuddyBookingRow(r: Record<string, any>): BuddyBooking {
  return {
    id: r.id,
    buddyId: r.buddy_id,
    travelerId: r.traveler_id,
    packageId: r.package_id ?? null,
    tripId: r.trip_id ?? null,
    bookingDate: r.booking_date,
    startTime: r.start_time ?? null,
    durationH: Number(r.duration_h ?? 0),
    groupSize: Number(r.group_size ?? 1),
    city: r.city, meetingPlace: r.meeting_place ?? undefined,
    category: r.category,
    notes: r.notes ?? null,
    totalUsd: Number(r.total_usd ?? 0),
    status: r.status,
    cancelledAt: r.cancelled_at ?? null,
    confirmedAt: r.confirmed_at ?? null,
    completedAt: r.completed_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    routePlan: Array.isArray(r.route_plan) ? r.route_plan : [],
    telegraphThreadId: r.telegraph_thread_id ?? null,
  };
}

/**
 * The buddy's own sessions to run (buddy side of PLAT-F45). Before this, an
 * accepted booking vanished from every buddy screen — the requests list shows
 * only bookings awaiting a response — so there was nowhere to press Start.
 *
 * One read per status against GET /api/me/buddy-requests (which filters by
 * status and pages at 50). If ANY of the reads fails the whole list fails: a
 * partial list shown as complete would hide a session the buddy has to run.
 */
export async function listMyBuddySessions(): Promise<ApiResult<BuddyBooking[]>> {
  const results = await Promise.all(
    BUDDY_SESSION_STATUSES.map((status) =>
      apiFetch<{ requests: Array<Record<string, any>> }>(
        `/api/me/buddy-requests?status=${encodeURIComponent(status)}&limit=50`,
      ),
    ),
  );
  const out: BuddyBooking[] = [];
  for (const r of results) {
    if (!r.ok) return r;
    for (const row of r.data.requests ?? []) out.push(mapBuddyBookingRow(row));
  }
  out.sort((a, b) =>
    `${a.bookingDate} ${a.startTime ?? ''}`.localeCompare(`${b.bookingDate} ${b.startTime ?? ''}`));
  return { ok: true, data: out };
}

export function appointmentCriteria() {
  return apiFetch<{criteria:Array<{key:string;label:string}>}>('/api/rent-a-buddy/appointment-criteria');
}
export function requestAppointmentInventory(intent:{
  appointment:Omit<ExactAppointment,'start'|'end'>; bookingDate:string; startTime:string;
  timeZone:string; fold?:0|1; durationSeconds:number; meetingPlace:string; flexible?:{minutes:number;stepMinutes:number};
}) {
  return apiFetch<{termsDigest:string; occurrences?:string[]}>('/api/rent-a-buddy/appointment-requests',{method:'POST',body:JSON.stringify(intent)});
}

export interface ServiceReviewReceipt {
  id:string; authored:boolean; rating:number; body:string|null; appeal_state:'pending'|'removed'|'upheld'|null;
}
export const getReviewRight=(id:string)=>apiFetch<{eligible:boolean;reviews:ServiceReviewReceipt[]}>(`/api/rent-a-buddy/bookings/${id}/review-right`);
export const appealServiceReview=(id:string,reason:string)=>apiFetch<{id:string}>(`/api/rent-a-buddy/reviews/${id}/appeal`,{method:'POST',body:JSON.stringify({reason})});

export interface SegmentStatement {nextUpdate?:string|null;confirmedCorrectionCount?:number;currentCardNetMinor?:number;currentPaymentState?:string;state:string; currency:string; originalMinor:number; dueMinor:number|null; cardNetMinor:number; cashNetMinor:number; refundDueMinor:number|null}
export interface CashReport {revision:number;amountMinor:number;currency:string;direction:'to_buddy'|'to_traveler'}
export interface CashTransfer {transferId:string;mine:CashReport|null}
export const readSegmentSettlement=(id:string)=>apiFetch<{statement:SegmentStatement|null;transfers:CashTransfer[]}>(`/api/rent-a-buddy/bookings/${id}/segment-settlement`);
export const reportSegmentCash=(booking:string,transferId:string,report:CashReport)=>apiFetch<null>(`/api/rent-a-buddy/bookings/${booking}/cash-reports`,{method:'POST',body:JSON.stringify({...report,transferId})});
export interface ReviewAppealCase {id:string; review_id:string; reason:string; hold_basis?:string|null; opened_at:string}
export interface SegmentCase {id:string; /** Neither person of the booking knows of this hold. */ internal_hold?:boolean; booking_date:string; reviewed_total_minor:number; rab_served_segments:{agreed_minor:number|null;currency:string;began_at:string;ended_at:string}}
export const listServiceAppeals=()=>apiFetch<ReviewAppealCase[]>('/api/rent-a-buddy/admin/review-appeals');
export const decideServiceAppeal=(id:string,uphold:boolean,reason:string)=>apiFetch<null>(`/api/rent-a-buddy/admin/review-appeals/${id}`,{method:'POST',body:JSON.stringify({uphold,reason})});
export const listSegmentCases=()=>apiFetch<SegmentCase[]>('/api/rent-a-buddy/admin/segment-settlements'); /** Can anybody else decide the cases that are never listed for this administrator, those of their own bookings? */ export const readSegmentCaseReaders=()=>apiFetch<{otherAdministrator:boolean}>('/api/rent-a-buddy/admin/segment-settlements/readers');
export type SegmentCorrection = { paymentId:string; deliveredMilestones:string[]; taxCreditMinor:number; taxReference:string|null };
export const decideSegmentCase=(id:string,dueMinor:number,reference:string,correction?:SegmentCorrection)=>apiFetch<SegmentStatement>(`/api/rent-a-buddy/admin/segment-settlements/${id}`,{method:'POST',body:JSON.stringify({dueMinor,reference,correction}),limitMs:PROVIDER_ANSWER_MS});

export type PayoutDisposition = 'unresolved' | 'platform_funded' | 'provider_responsibility';
export type PayoutDecision = { paymentId: string; payoutId: string; revision: number; disposition: PayoutDisposition; reference: string };
export const recordPayoutDecision = (bookingId: string, decision: PayoutDecision) =>
  apiFetch<number>(`/api/rent-a-buddy/admin/segment-settlements/${bookingId}/payout-responsibility`, {method: 'POST', body: JSON.stringify(decision)});
export interface PaymentCaseEvidence {
  acceptedTerms?: ReviewedSettlement | null;
  reviewedCorrection?: (SegmentCorrection & {dueMinor:number; reference:string}) | null;
  taxReceipts?: {paymentId:string; taxMinor:number; references:string[]}[];
  payoutDecisions?: PayoutDecision[];
  allocation?: {state: 'finance_review'; reason: string} | {state: 'calculated'; currency: string; basis: string;
    deliveredServiceMinor: number; undeliveredServiceMinor: number; commissionMinor: number; serviceEarningsMinor: number;
    tipDesignatedMinor: number; tipRecipient: string; commissionCreditMinor?: number; taxCreditMinor?: number};
  followup?:{owner:string;nextUpdate:string};corrections?:string[];
  payments:Array<{paymentId:string;attempt:number;state:string;currency:string;capturedMinor:number;refundedMinor:number;payoutId:string|null;payoutState:string|null;refunds:Array<{id:string;state:string;amountMinor:number}>}>;
  ledger:Array<{id:string;kind:string;amountMinor:number;currency:string}>;
}
export const getPaymentCaseEvidence=(id:string)=>apiFetch<PaymentCaseEvidence>(`/api/rent-a-buddy/admin/segment-settlements/${id}/evidence`);

export function rabProduct<T>(path:string,body?:unknown):Promise<ApiResult<{data:T}>>{
  return apiFetch('/api/rent-a-buddy/products/'+path,body===undefined?undefined:{method:'POST',body:JSON.stringify(body)});
}

export const updateFinanceFollowup=(id:string,body:{nextUpdate:string}|{transactionId:string})=>apiFetch('/api/rent-a-buddy/admin/segment-settlements/'+id+'/followup',{method:'POST',body:JSON.stringify(body)});

export type AgendaStop = { name: string; notes?: string; eta?: string };
export interface SessionAgenda {
  revision: number;
  generation: number;
  stops: AgendaStop[];
  canApprove: boolean;
  proposals: Array<{ id: string; stops: AgendaStop[] }>;
}
type AgendaCommand =
  | { action: 'read' }
  | { action: 'propose'; revision: number; generation: number; stops: AgendaStop[] }
  | { action: 'approve' | 'decline'; revision: number; generation: number; changeId: string };
export function sessionAgenda(id: string, command: AgendaCommand) {
  return apiFetch<SessionAgenda>(`/api/rent-a-buddy/bookings/${id}/agenda`, {
    method: 'POST', read: command.action === 'read',
    body: JSON.stringify(command),
  });
}

export interface SlotWatch {
  id: string;
  buddy_id: string;
  digest: string;
  starts_at: string;
  notified_at: string | null;
}
export function listSlotAlerts(after?: string) {
  return apiFetch<{ watches: SlotWatch[]; next: string | null }>(
    '/api/rent-a-buddy/appointments/slot-alerts' + (after ? '?after=' + encodeURIComponent(after) : ''),
  );
}
export function changeSlotAlert(
  action: 'watch' | 'cancel' | 'status',
  buddyId: string,
  digest: string,
  sourceVersion?: number,
) {
  return apiFetch<{ watchId: string | null }>('/api/rent-a-buddy/appointments/slot-alert', {
    method: 'POST', read: action === 'status',
    body: JSON.stringify({ action, buddyId, digest, sourceVersion }),
  });
}
export function openSlotAlert(id: string) {
  return apiFetch<LaterBuddyTime>('/api/rent-a-buddy/appointments/slot-alert/' + encodeURIComponent(id));
}

// ── Refund requests ──────────────────────────────────────────────────────────

export type RefundReason = 'cancelled' | 'no_show' | 'not_as_agreed' | 'wrong_charge' | 'other';
/** What the server knows about a booking's payment and about the traveller's last refund request on it. */
export interface RefundRequestView {
  payment: BuddyCancelledPayment;
  /** Only when the Buddy cancelled and money that was taken is still here. */
  moneyBack?: BuddyMoneyBack;
  bookingCancelled: boolean;
  /** `waiting` for the payment provider, with `support`, or `finished`. */
  request: { id: string; createdAt: string; details: string | null; progress: 'waiting' | 'support' | 'finished' } | null;
  mayAsk: boolean;
  windowHours: number;
  /** In the answer to a request that was sent: whether what was written is in the request that is shown. */
  received?: boolean;
}
const refundRequestPath = (bookingId: string) => `/api/rent-a-buddy/bookings/${encodeURIComponent(bookingId)}/refund-request`;
export function getRefundRequest(bookingId: string) {
  return apiFetch<RefundRequestView>(refundRequestPath(bookingId));
}
/** `after` is the finished request on the screen, or null. Sending the same thing again is the same request. */
export function submitRefundRequest(bookingId: string, body: { reason: RefundReason; details: string; after: string | null }) {
  return apiFetch<RefundRequestView>(refundRequestPath(bookingId), { method: 'POST', body: JSON.stringify(body), limitMs: PROVIDER_ANSWER_MS });
}

/**
 * What was sent and got no reply, looked for on the server: its id, null where the server has none, undefined where that
 * could not be read. `like` is one that may be it or an earlier one: nobody may call that sent.
 */
export type SentFound = string | null | undefined | { like: string };
/** The difference between the clocks of the API and the database, and the part of a second that a Date header leaves out. */
const CLOCK_SLACK_MS = 2_000;
/** Whether a row was made after `sentAt` on this phone, or undefined. By the server's clock: that of a phone can be wrong. */
const madeSince = (sentAt: number, r: { serverMs?: number }, createdAt?: string | null) => { const made = Date.parse(createdAt ?? '');
  return r.serverMs === undefined || Number.isNaN(made) ? undefined : made >= r.serverMs - (Date.now() - sentAt) - CLOCK_SLACK_MS; };
/** Only a row that is new and equal was sent, whatever became of it since. An equal one that is over counts for nothing only if it is surely older. */
function sentAmong<T extends { id: string; createdAt?: string | null }>(rows: T[], r: { serverMs?: number }, sentAt: number, open: (row: T) => boolean, equal: (row: T) => boolean): SentFound {
  const since = (row: T) => madeSince(sentAt, r, row.createdAt), sure = rows.find((row) => equal(row) && since(row));
  if (sure) return sure.id;
  const like = rows.find((row) => since(row) || (equal(row) && (open(row) || since(row) === undefined)));
  return like ? { like: like.id } : null;
}
/** Nothing sent is stored as null. */
const alike = (sent: unknown, stored: unknown) => String(sent ?? '') === String(stored ?? '');
const nearly = (sent?: number | null, stored?: number | null) => (sent == null || stored == null ? sent == stored : Math.abs(sent - Number(stored)) < 0.001);
/** The server reads a time without an offset as UTC. */
const instant = (v?: string | null) => (v ? Date.parse(/([zZ]|[+-]\d\d:?\d\d)$/.test(v) ? v : `${v}Z`) : null);

/** A booking request whose reply was lost, for the requests that the server would file twice. What is not given is not compared. */
export async function findSentBooking(sent: {
  buddyId: string; bookingDate: string; startTime?: string | null; durationH?: number; groupSize?: number; category?: string; packageId?: string | null; tripId?: string | null; notes?: string | null;
}, sentAt: number): Promise<SentFound> {
  const r = await apiFetch<{ bookings: BuddyBooking[] }>('/api/rent-a-buddy/bookings', { cache: 'no-store' });
  if (!r.ok || !Array.isArray(r.data?.bookings)) return undefined;
  const open = (b: BuddyBooking) => !['declined', 'expired', 'cancelled', 'cancelled_by_buddy', 'cancelled_by_traveler'].includes(b.status);
  const same = r.data.bookings.filter((b) => b.buddyId === sent.buddyId && String(b.bookingDate).slice(0, 10) === sent.bookingDate);
  return sentAmong(same, r, sentAt, open, (b) => String(b.startTime ?? '').slice(0, 5) === (sent.startTime ?? '').slice(0, 5)
    && (['durationH', 'groupSize', 'category', 'packageId', 'tripId', 'notes'] as const).every((k) => sent[k] === undefined || alike(sent[k], b[k])));
}

/** The same for a request to Buddies. An older server has no such list: then it could not be read. */
export async function findSentRequest(sent: Parameters<typeof createRequest>[0], sentAt: number): Promise<SentFound> {
  const r = await apiFetch<{ requests: BuddyRequest[] }>('/api/rent-a-buddy/me/sent-requests', { cache: 'no-store' });
  if (!r.ok || !Array.isArray(r.data?.requests)) return undefined;
  return sentAmong(r.data.requests.filter((q) => q.city === sent.city && q.category === sent.category), r, sentAt, (q) => q.status === 'open' && !(Date.parse(q.expiresAt ?? '') <= (r.serverMs ?? Date.now())), (q) => alike(sent.durationMinutes ?? 120, q.durationMinutes)
    && alike(sent.groupSize ?? 1, q.groupSize) && nearly(sent.lat, q.lat) && nearly(sent.lng, q.lng)
    && alike(sent.budgetMinUsd || null, q.budgetMinUsd || null) && alike(sent.budgetMaxUsd || null, q.budgetMaxUsd || null) // the server gives 0 back as null
    && alike(sent.languageNeeded, q.languageNeeded) && alike(sent.notes, q.notes) && alike(sent.desiredDate, q.desiredDate) && alike(sent.energyType, q.energyType));
}

/** The same for a Buddy's offer: the server takes several on one request. */
export async function findSentOffer(requestId: string, sent: Parameters<typeof submitOffer>[1], sentAt: number): Promise<SentFound> {
  const r = await apiFetch<{ offers: BuddyOffer[] }>('/api/rent-a-buddy/me/offers', { cache: 'no-store' });
  if (!r.ok || !Array.isArray(r.data?.offers)) return undefined;
  return sentAmong(r.data.offers.filter((o) => o.requestId === requestId), r, sentAt, (o) => o.status === 'pending', (o) => nearly(sent.proposedPriceUsd, o.proposedPriceUsd)
    && nearly(sent.depositAmountUsd ?? 0, o.depositAmountUsd ?? 0) && nearly(sent.cashBalanceDue ?? 0, o.cashBalanceUsd ?? 0)
    && Object.is(instant(sent.proposedStart), instant(o.proposedStart)) && Object.is(instant(sent.proposedEnd), instant(o.proposedEnd))
    && alike(sent.meetupLocation, o.meetupLocation) && alike(sent.message, o.message) && alike(sent.paymentMode ?? 'full_in_app', o.paymentMode ?? 'full_in_app')
    && JSON.stringify(sent.includedServices ?? []) === JSON.stringify(o.includedServices ?? []));
}

/** The same for suggested changes, in the suggestions that were read. The server files one row for every changed field. */
export function sentSuggestion(r: { data: { changeRequests: BookingChangeRequest[] }; serverMs?: number }, sent: Parameters<typeof suggestChanges>[1], sentAt: number): SentFound {
  const mine = r.data.changeRequests.filter((c) => c.requestedByMe), since = (c: BookingChangeRequest) => madeSince(sentAt, r, c.createdAt);
  const wanted: Array<[string, unknown]> = [];
  if (sent.proposedDate) wanted.push(['date', sent.proposedDate]);
  if (sent.proposedTime) wanted.push(['start_time', sent.proposedTime.slice(0, 5)]);
  if (sent.proposedDurationH !== undefined) wanted.push(['duration_h', sent.proposedDurationH]); if (sent.proposedLocation) wanted.push(['meeting_place', sent.proposedLocation.trim().replace(/\s+/g, ' ')]);
  const equal = wanted.map(([field, value]) => mine.filter((c) => c.changeField === field && alike(sent.message, c.reason)
    && alike(value, field === 'start_time' ? String(c.proposedValue?.[field] ?? '').slice(0, 5) : c.proposedValue?.[field])));
  if (wanted.length > 0 && equal.every((rows) => rows.some(since))) return equal[0]!.find(since)!.id;
  const maybe = equal.map((rows) => rows.find((c) => c.status === 'pending' || since(c) !== false)); // an answered one that is surely older is not it
  const like = wanted.length > 0 && maybe.every(Boolean) ? maybe[0] : mine.find(since);
  return like ? { like: like.id } : null;
}

/** A booking as the server saw it when the alert was stored. `kind`: its place in the rule of rentABuddySafetyBooking.ts, or null. */
export interface AlertBooking { bookingId: string; kind: SafetyBookingKind | null; status: string; date: string; startTime: string | null; endedAt: string | null; person: string | null }
/** The booking an alert names (`bookingId` null: none), whether that is certain, and the others that are plausible. `unread`: the server could not read the bookings and looks again. */
export type AlertAbout = (AlertBooking | { bookingId: null }) & { certain: boolean; unread?: boolean; others: AlertBooking[] };
/** An alert the safety team has. An older server says nothing about the booking. */
export interface SafetyAlertStored { ok: boolean; about?: AlertAbout }

/**
 * The bookings of the person as a Buddy, in these statuses, all of them. Not listMyBookings: those are the bookings the
 * person made as a traveller. A page that could not be read fails the list, because a part of it would look like all of it.
 */
export async function listMyBuddyBookings(statuses: readonly BookingStatus[]): Promise<ApiResult<{ bookings: BuddyBooking[] }>> {
  const lists = await Promise.all(statuses.map(async (status): Promise<ApiResult<BuddyBooking[]>> => {
    const all = new Map<string, BuddyBooking>();
    for (let page = 1; ; page += 1) {
      const r = await apiFetch<{ requests: Array<Record<string, any>> }>(`/api/me/buddy-requests?status=${encodeURIComponent(status)}&limit=50&page=${page}`);
      if (!r.ok) return r;
      if (!Array.isArray(r.data?.requests)) return { ok: false, error: 'no_list' };
      for (const row of r.data.requests) all.set(row.id, mapBuddyBookingRow(row));
      if (r.data.requests.length < 50) return { ok: true, data: [...all.values()] };
    }
  }));
  const failed = lists.find((r) => !r.ok);
  if (failed && !failed.ok) return failed;
  return { ok: true, data: { bookings: lists.flatMap((r) => (r.ok ? r.data : [])) } };
}
