/**
 * Rent a Buddy — Admin API helpers
 *
 * Pattern mirrors trustAdmin.ts: fetch helpers that send the Supabase
 * Bearer token and hit /api/rent-a-buddy/admin/* endpoints.
 */
import {
  adminGet as sharedAdminGet,
  adminPost as sharedAdminPost,
  adminPatch as sharedAdminPatch,
  type AdminApiResult,
} from './adminApi.ts'; import { PROVIDER_ANSWER_MS } from '../lib/answerWithin.ts';
type Saved = { ok: boolean; error?: string; /** No answer came: it may have been made. */ uncertain?: boolean; /** Somebody else was first: the list has to be read again. */ conflict?: true; /** Saved, and something the administrator should know about it, as a sentence. Never an error code. */ note?: string };
// Rent a Buddy admin endpoints signal missing admin role with HTTP 403, which
// callers detect via the 'forbidden' sentinel error.
const FORBIDDEN = { treat403AsForbidden: true } as const, saved = (r: AdminApiResult<unknown>): Saved => (r.ok ? { ok: true, ...(typeof (r.data as any)?.message === 'string' && { note: (r.data as any).message }) } : { ok: false, error: r.error, ...(r.uncertain && { uncertain: true }), ...(r.conflict && { conflict: true }) });

function adminGet<T>(path: string): Promise<AdminApiResult<T>> {
  return sharedAdminGet<T>(path, FORBIDDEN);
}

function adminPost<T>(path: string, body?: Record<string, unknown>): Promise<AdminApiResult<T>> {
  return sharedAdminPost<T>(path, body, FORBIDDEN);
}

function adminPatch<T>(path: string, body: Record<string, unknown>): Promise<AdminApiResult<T>> {
  return sharedAdminPatch<T>(path, body, FORBIDDEN);
}

// ── Types ──────────────────────────────────────────────────────────────────────

export interface AdminApplication {
  id: string;
  userId: string;
  status: 'pending' | 'under_review' | 'approved' | 'rejected';
  city: string;
  country: string | null;
  categories: string[];
  languages: string[];
  motivation: string | null;
  displayName: string | null;
  bio: string | null;
  hourlyRateUsd: number | null;
  availability: Array<Record<string, unknown>>;
  zones: string[];
  socialLinks: Record<string, string>; /** By the date of birth on record or an identity check. The date itself is never sent. */ ageOnRecord?: 'adult' | 'under_18' | 'not_known' | 'not_checked';
  policyAccepted: boolean;
  reviewNotes: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminBuddy {
  id: string;
  userId: string;
  displayName: string | null;
  city: string;
  country: string | null;
  categories: string[];
  status: string;
  adminStatus: string;
  buddyLevel: string | null;
  featured: boolean;
  averageRating: number | null;
  reviewCount: number;
  completedBookings: number;
  verified: boolean;
  riskHold: boolean;
  createdAt: string;
}

export interface AdminBooking {
  id: string;
  buddyId: string;
  travelerId: string;
  city: string;
  category: string;
  bookingDate: string;
  status: string;
  paymentMode: string | null;
  totalUsd: number;
  cashBalanceUsd: number;
  cashBalanceConfirmedByBuddy: boolean | null;
  cashBalanceConfirmedByTraveler: boolean | null;
  safetyStatus: string | null; safetyStatusHidden?: true; // the administrator is on this booking, or that could not be checked
  telegraphThreadId: string | null;
  createdAt: string;
}

export interface AdminPolicyFlag {
  id: string;
  bookingId: string | null;
  flaggedUserId: string | null;
  reporterUserId: string | null;
  sourceType: string;
  category: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  matchedTextExcerpt: string | null;
  status: 'open' | 'reviewing' | 'escalated' | 'resolved' | 'dismissed'; offApp?: OffAppDetails;
  adminNotes: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface AdminAnalytics {
  bookingsByCity: Array<{ city: string; count: number }>;
  bookingsByCategory: Array<{ category: string; count: number }>;
  bookingsByStatus: Array<{ status: string; count: number }>;
  totalBookings: number;
  totalRevenue: number;
  openFlags: number;
  activeBuddies: number;
  pendingApplications: number;
}

// ── Applications ───────────────────────────────────────────────────────────────

export async function listAdminApplications(
  status?: string,
  page = 1,
): Promise<{ applications: AdminApplication[]; total: number }> {
  const qs = new URLSearchParams({ page: String(page) });
  if (status) qs.set('status', status);
  const res = await adminGet<{ applications: AdminApplication[]; total: number }>(
    `/api/rent-a-buddy/admin/applications?${qs}`,
  );
  if (!res.ok || !Array.isArray(res.data?.applications)) throw new Error(!res.ok && res.error === 'forbidden' ? 'forbidden' : 'unreadable'); // never an empty list
  return res.data;
}

export async function reviewApplication(
  appId: string,
  status: 'approved' | 'rejected' | 'under_review',
  reviewNotes?: string,
  approvedCategories?: string[], seenStatus?: string, seenUpdatedAt?: string, // the application on the screen: a decision about an old one is refused
): Promise<Saved> {
  const res = await adminPatch(`/api/rent-a-buddy/admin/applications/${appId}`, {
    status,
    reviewNotes: reviewNotes ?? null,
    ...(approvedCategories !== undefined ? { approvedCategories } : {}), ...(seenStatus && { seenStatus }), ...(seenUpdatedAt && { seenUpdatedAt }),
  });
  return saved(res);
}

// ── Buddies ────────────────────────────────────────────────────────────────────

export async function listAdminBuddies(
  params: { city?: string; status?: string; category?: string; level?: string; page?: number } = {},
): Promise<{ buddies: AdminBuddy[]; total: number }> {
  const qs = new URLSearchParams({ page: String(params.page ?? 1) });
  if (params.city) qs.set('city', params.city);
  if (params.status) qs.set('status', params.status);
  if (params.category) qs.set('category', params.category);
  if (params.level) qs.set('level', params.level);
  const res = await adminGet<{ buddies: AdminBuddy[]; total: number }>(
    `/api/rent-a-buddy/admin/buddies?${qs}`,
  );
  if (!res.ok || !Array.isArray(res.data?.buddies)) throw new Error(!res.ok && res.error === 'forbidden' ? 'forbidden' : 'unreadable'); // never an empty list
  return res.data;
}

// ── Bookings ───────────────────────────────────────────────────────────────────

/** A payment of a booking as support sees it before a refund. `paidAt` and `method` are null where the payment provider does not say. */
export interface AdminBookingPayment {
  paymentId: string;
  state: string;
  paidAt: string | null;
  startedAt: string;
  method: { kind: string; brand: string | null } | null;
  currency: string;
  amountMinor: number;
  /** Also what the provider refunded and has not reported yet: `refundNotReportedMinor` of it. */
  refundedMinor: number;
  refundNotReportedMinor: number;
  /** Entered by Finance as repaid another way. `confirmedOutsideMinor` of it is confirmed; `perhapsTwiceMinor` was entered for a refund that went through after all. An older server says neither. */
  paidOutsideMinor: number;
  confirmedOutsideMinor?: number;
  perhapsTwiceMinor?: number;
  /** What the traveller has by bank transfer of refunds that failed again. The server refuses a further refund that does not say the same figure. */
  alreadyHasMinor?: number;
  refundUnderWay: boolean;
  underWayMinor: number;
  /** Failed and undecided. `refundedElsewhereSinceMinor` was refunded on the booking's other payments since, perhaps in its place. `alreadyHasMinor` of it the traveller has by bank transfer. */
  failedRefunds: { refundId: string; amountMinor: number; failedAt: string; refundedElsewhereSinceMinor: number; alreadyHasMinor?: number }[];
  remainingMinor: number;
  inPayout: boolean;
}

export function listBookingPayments(bookingId: string): Promise<AdminApiResult<{ payments: AdminBookingPayment[]; choiceRequired: boolean; ownBooking: boolean }>> {
  return adminGet(`/api/admin/rent-a-buddy/bookings/${encodeURIComponent(bookingId)}/payments`);
}

/** Support's refund of one named payment. The same `requestKey` again is the same refund. */
export function refundBookingPayment(bookingId: string, r: { paymentId: string; amountMinor: number; seenRemainingMinor: number; seenFailedRefundIds: readonly string[]; alreadyHasMinor?: number; requestKey: string }): Promise<AdminApiResult<{ message?: string }>> {
  return sharedAdminPost(`/api/rent-a-buddy/bookings/${encodeURIComponent(bookingId)}/payment/refund`,
    { trigger: 'support_decision', paymentId: r.paymentId, amountMinor: r.amountMinor, seenRemainingMinor: r.seenRemainingMinor, seenFailedRefundIds: r.seenFailedRefundIds, alreadyHasMinor: r.alreadyHasMinor }, { requestKey: r.requestKey, limitMs: PROVIDER_ANSWER_MS });
}

/**
 * Does this answer say for certain whether the refund was made? A lost answer and an error of the server do not. The request
 * may also have been sent before (`repeated`): then only an answer about that request does, and not one that turned
 * the caller away: a conflict that the server settled, or the provider's final no.
 */
export function refundIsAnswered(r: AdminApiResult<unknown>, repeated: boolean): boolean {
  if (r.ok) return true;
  const no = r.refusal;
  if (!no || no.unresolved || no.code === 'refund_in_progress') return false;
  return no.status === 409 || (no.status === 422 && no.code === 'refund_failed') || (!repeated && no.status >= 400 && no.status < 500 && no.status !== 408);
}

export async function listAdminBookings(
  params: { status?: string; city?: string; category?: string; paymentMode?: string; dateFrom?: string; dateTo?: string; page?: number } = {},
): Promise<{ bookings: AdminBooking[]; total: number }> {
  const qs = new URLSearchParams({ page: String(params.page ?? 1) });
  if (params.status) qs.set('status', params.status);
  if (params.city) qs.set('city', params.city);
  if (params.category) qs.set('category', params.category);
  if (params.paymentMode) qs.set('paymentMode', params.paymentMode);
  if (params.dateFrom) qs.set('dateFrom', params.dateFrom);
  if (params.dateTo) qs.set('dateTo', params.dateTo);
  const res = await adminGet<{ bookings: AdminBooking[]; total: number }>(
    `/api/rent-a-buddy/admin/bookings?${qs}`,
  );
  if (!res.ok || !Array.isArray(res.data?.bookings)) throw new Error(!res.ok && res.error === 'forbidden' ? 'forbidden' : 'unreadable'); // never an empty list
  return res.data;
}

// ── Safety flags ───────────────────────────────────────────────────────────────

export async function listAdminFlags(
  status = 'open',
  page = 1,
): Promise<{ flags: AdminPolicyFlag[]; total: number }> {
  const res = await adminGet<{ flags: AdminPolicyFlag[]; total: number }>(
    `/api/rent-a-buddy/admin/safety/flags?status=${status}&page=${page}`,
  );
  if (!res.ok || !Array.isArray(res.data?.flags)) throw new Error(!res.ok && res.error === 'forbidden' ? 'forbidden' : 'unreadable'); // never an empty queue
  return res.data;
}

export async function confirmFlag(
  flagId: string,
  notes?: string,
): Promise<Saved> {
  const res = await adminPost(
    `/api/rent-a-buddy/admin/safety/flags/${flagId}/confirm`,
    { notes: notes ?? null },
  );
  return saved(res);
}

export async function dismissFlag(
  flagId: string,
  notes?: string,
): Promise<Saved> {
  const res = await adminPost(
    `/api/rent-a-buddy/admin/safety/flags/${flagId}/dismiss`,
    { notes: notes ?? null },
  );
  return saved(res);
}

export async function escalateFlag(
  flagId: string,
  notes?: string,
): Promise<Saved> {
  const res = await adminPost(
    `/api/rent-a-buddy/admin/safety/flags/${flagId}/escalate`,
    { notes: notes ?? null },
  );
  return saved(res);
}

export async function suspendApplication(appId: string): Promise<Saved> {
  const res = await adminPatch(`/api/rent-a-buddy/admin/applications/${appId}`, {
    adminStatus: 'suspended',
  });
  return saved(res);
}

export async function setBuddyLevel(buddyId: string, level: 'standard' | 'pro' | 'elite'): Promise<Saved> {
  const res = await adminPatch(`/api/rent-a-buddy/admin/buddies/${buddyId}/level`, { level });
  return saved(res);
}

export async function updateBuddyCategories(buddyId: string, categories: string[]): Promise<Saved> {
  const res = await adminPatch(`/api/rent-a-buddy/admin/buddies/${buddyId}/categories`, { categories });
  return saved(res);
}

// ── Compliance: support reports ────────────────────────────────────────────────

export interface AdminSupportReport {
  id: string;
  booking_id: string;
  reporter_id: string;
  category: string;
  details: string | null;
  status: 'open' | 'in_review' | 'resolved' | 'closed' | 'escalated';
  admin_notes: string | null;
  template_id: string | null;
  created_at: string; updated_at?: string;
}

export async function getAdminSupportReports(
  status?: string,
): Promise<AdminApiResult<AdminSupportReport[]>> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  const res = await adminGet<{ reports: AdminSupportReport[] }>(`/api/rent-a-buddy/admin/support/reports${qs}`);
  return res.ok ? { ok: true, data: res.data?.reports ?? [] } : res;
}

export async function updateSupportReport(
  reportId: string,
  updates: { status?: string; adminNotes?: string; /** The report's `updated_at` as it was on the screen. */ seenUpdatedAt?: string },
): Promise<Saved> {
  const res = await adminPatch(`/api/rent-a-buddy/admin/support/reports/${reportId}`, updates as Record<string, unknown>);
  return saved(res);
}

export async function getAdminResponseTemplates(): Promise<Array<{ id: string; category: string; title: string; body: string }>> {
  const res = await adminGet<{ templates: Array<{ id: string; category: string; title: string; body: string }> }>('/api/rent-a-buddy/admin/support/templates');
  return res.ok && res.data ? res.data.templates : [];
}

// ── Compliance: risk review ────────────────────────────────────────────────────

export interface AdminRiskBuddy {
  id: string;
  user_id: string;
  display_name: string | null;
  city: string;
  risk_review_status: 'normal' | 'watch' | 'limited' | 'under_review' | 'suspended';
  risk_review_note: string | null;
  nightlife_admin_approved: boolean;
}

export async function getAdminRiskReview(status?: string): Promise<AdminApiResult<AdminRiskBuddy[]>> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  const res = await adminGet<{ profiles: AdminRiskBuddy[] }>(`/api/rent-a-buddy/admin/risk-review${qs}`);
  return res.ok ? { ok: true, data: res.data?.profiles ?? [] } : res;
}

export async function updateRiskStatus(
  userId: string,
  status: 'normal' | 'watch' | 'limited' | 'under_review' | 'suspended',
  note?: string,
): Promise<Saved> {
  const res = await adminPost(`/api/rent-a-buddy/admin/users/${userId}/risk-status`, { status, note: note ?? null });
  return saved(res);
}

export async function approveNightlife(buddyId: string, approved: boolean, note?: string): Promise<Saved> {
  const res = await adminPost(`/api/rent-a-buddy/admin/buddies/${buddyId}/nightlife-approve`, { approved, note: note ?? null });
  return saved(res);
}

export async function updateUserVerification(
  userId: string,
  fields: { phoneVerified?: boolean; idVerified?: boolean; ageVerified?: boolean; dateOfBirth?: string | null; note?: string },
): Promise<Saved> {
  const res = await adminPatch(`/api/rent-a-buddy/admin/users/${userId}/verification`, fields as Record<string, unknown>);
  return saved(res);
}

// ── Compliance: launch controls ────────────────────────────────────────────────

export interface LaunchControl {
  id: string;
  country_code: string | null;
  city: string | null;
  category: string | null;
  enabled: boolean;
  waitlist_only: boolean;
  min_age: number;
  nightlife_min_age: number;
  require_id_verification: boolean;
  require_phone_verification: boolean;
  full_payment_required: boolean;
  min_deposit_pct: number;
  notes: string | null;
  updated_at: string;
}

export async function getLaunchControls(): Promise<AdminApiResult<LaunchControl[]>> {
  const res = await adminGet<{ controls: LaunchControl[] }>('/api/rent-a-buddy/admin/launch-controls');
  return res.ok ? { ok: true, data: res.data?.controls ?? [] } : res;
}

export async function createLaunchControl(
  data: LaunchControlInput,
): Promise<Saved & { control?: LaunchControl }> {
  const res = await adminPost<{ control: LaunchControl }>('/api/rent-a-buddy/admin/launch-controls', { ...data });
  return res.ok ? { ...saved(res), control: res.data?.control } : saved(res);
}

export async function updateLaunchControl(
  controlId: string,
  data: Partial<LaunchControlInput>,
): Promise<Saved> {
  const res = await adminPatch(`/api/rent-a-buddy/admin/launch-controls/${controlId}`, { ...data });
  return saved(res);
}

// ── Analytics ──────────────────────────────────────────────────────────────────

export async function fetchAdminAnalytics(
  days = 30,
): Promise<AdminAnalytics | null> {
  const res = await adminGet<AdminAnalytics>(
    `/api/rent-a-buddy/admin/analytics?days=${days}`,
  );
  if (!res.ok && res.error === 'forbidden') throw new Error('forbidden');
  return res.ok && res.data ? res.data : null;
}

// ── Testing-mode wiring (lane tm-rab, WP-01) ───────────────────────────────────
//
// Appended at the foot so the file stays line-neutral for docs/admin/moderation-coverage.md,
// which cites it by line.

/**
 * The launch-control fields exactly as POST/PATCH /admin/launch-controls read
 * them (camelCase; the route destructures these names). `createLaunchControl`
 * used to take `Partial<LaunchControl>` — the snake_case ROW shape — which the
 * route never reads, so every field fell back to the route's defaults.
 * `country_code` / `city` / `category` form the control's key and are set only
 * on create; PATCH accepts the policy fields.
 */
export interface LaunchControlInput {
  countryCode?: string | null;
  city?: string | null;
  category?: string | null;
  enabled?: boolean;
  waitlistOnly?: boolean;
  minAge?: number;
  nightlifeMinAge?: number;
  requireIdVerification?: boolean;
  requirePhoneVerification?: boolean;
  notes?: string | null;
}

// ── Review moderation (PLAT-F49) ───────────────────────────────────────────────

export type ReviewModerationStatus = 'pending_moderation' | 'approved' | 'rejected' | 'auto_approved';

/** A rent_buddy_reviews row as GET /admin/reviews returns it (raw columns). */
export interface AdminReview {
  id: string;
  booking_id: string;
  reviewer_id: string;
  reviewee_id: string;
  role: 'traveler' | 'buddy' | string;
  rating: number;
  body: string | null;
  safety_score: number | null;
  communication_score: number | null;
  punctuality_score: number | null;
  moderation_status: ReviewModerationStatus | string;
  releasePolicy?: {version: string} | null;
  is_public: boolean; private_notes?: Array<{ note: string; created_at: string }>; about_you?: true; // about_you: whether there is a note is not said. private_notes: "Admin-only" on the review screen; nobody else is sent them
  created_at: string;
}

export async function listAdminReviews(
  moderationStatus: ReviewModerationStatus = 'pending_moderation',
): Promise<AdminApiResult<{ reviews: AdminReview[]; total: number }>> {
  const res = await adminGet<{ reviews: AdminReview[]; total: number }>(
    `/api/rent-a-buddy/admin/reviews?moderationStatus=${encodeURIComponent(moderationStatus)}`,
  );
  return res.ok ? { ok: true, data: { reviews: res.data?.reviews ?? [], total: res.data?.total ?? 0 } } : res;
}

export function holdServiceReview(reviewId: string, basis: 'attendance' | 'delivered_segment' | 'eligibility', reason: string) {
  return adminPost<string>(`/api/rent-a-buddy/admin/reviews/${reviewId}/eligibility-hold`, {basis, reason});
}

/** `seenStatus`: the state the review had on the screen. */
export async function approveReview(reviewId: string, seenStatus?: string): Promise<Saved> {
  const res = await adminPost(`/api/rent-a-buddy/admin/reviews/${reviewId}/approve`, seenStatus ? { seenStatus } : {});
  return saved(res);
}

export async function rejectReview(reviewId: string, reason?: string, seenStatus?: string): Promise<Saved> {
  const res = await adminPost(`/api/rent-a-buddy/admin/reviews/${reviewId}/reject`, { reason: reason ?? null, ...(seenStatus && { seenStatus }) });
  return saved(res);
}

// ── Safety alerts (api-server routes/rentABuddySafetyAlerts.ts) ───────────────

export type SafetyAlertStatus = 'open' | 'reviewing' | 'resolved';
export interface SafetyAlertPerson { id: string; name: string | null; handle: string | null; role: 'traveler' | 'buddy' | null }
export interface SafetyAlertStep { action: string; by: string | null; by_me: boolean; note: string | null; at: string }
/** An alert on a booking of the administrator is not among them, and not in any count: the server leaves it out. */
export interface SafetyAlert {
  id: string;
  event_status: SafetyAlertStatus;
  created_at: string;
  booking_id: string | null;
  event_type: string;
  metadata: Record<string, unknown> | null;
  reporter: SafetyAlertPerson | null;
  other_person: SafetyAlertPerson | null;
  booking: {
    id: string; city: string | null; category: string | null; status: string; zone: string | null;
    booking_date: string | null; start_time: string | null; duration_h: number | null;
  } | null;
  history: SafetyAlertStep[];
  /** The other bookings the alert may be about, or that the app had named. Missing from an older server. */
  noted?: Array<{ booking_id: string; booking_date: string | null; start_time: string | null; person: SafetyAlertPerson | null }>;
  /** Taken more than an hour ago and not closed. */
  held_long: boolean;
}

/** An answer without the list is a failed read, never an empty queue. */
export async function listSafetyAlerts(
  status: SafetyAlertStatus, after?: string,
): Promise<AdminApiResult<{ events: SafetyAlert[]; total: number; next: string | null }>> {
  const res = await adminGet<{ events: SafetyAlert[]; total: number; next: string | null }>(
    `/api/rent-a-buddy/admin/safety/events?status=${status}${after ? `&after=${encodeURIComponent(after)}` : ''}`);
  return res.ok && !Array.isArray(res.data?.events) ? { ok: false, error: 'The server gave no list.' } : res;
}

export interface SafetyAlertCounts { open: number; urgent: number; reviewing: number; held_long: number }
export async function countSafetyAlerts(): Promise<AdminApiResult<SafetyAlertCounts>> {
  const res = await adminGet<SafetyAlertCounts>('/api/rent-a-buddy/admin/safety/events/count');
  return res.ok && ![res.data?.open, res.data?.urgent, res.data?.reviewing, res.data?.held_long].every((n) => typeof n === 'number') ? { ok: false, error: 'The server gave no number.' } : res;
}

export function actOnSafetyAlert(id: string, action: 'take' | 'release' | 'resolve' | 'reopen', note?: string) {
  return adminPatch<{ ok: true; event_status: SafetyAlertStatus }>(
    `/api/rent-a-buddy/admin/safety/events/${id}`, { action, ...(note ? { note } : {}) });
}

/** With a flag of category `off_app_solicitation`: the Buddy and their messages. Null is "could not be read", never none. */
export interface OffAppDetails {
  buddy: { id: string; name: string | null; city: string | null; status: string; adminStatus: string } | null;
  count: number | null;
  messages: Array<{ bookingId: string; excerpt: string | null; at: string }> | null;
}

export async function suspendBuddy(buddyId: string, reason?: string): Promise<Saved> {
  const res = await adminPost(`/api/rent-a-buddy/admin/buddies/${buddyId}/suspend`, { reason: reason ?? null });
  return saved(res);
}

/** What staff read about the age of an applicant. `warn`: it is shown again where they approve. Null: this server does not say. */
export function applicantAge(app: Pick<AdminApplication, 'ageOnRecord'> | null | undefined): { text: string; warn: boolean } | null {
  switch (app?.ageOnRecord) {
    case 'adult': return { text: '18 or over', warn: false };
    case 'under_18': return { text: "Under 18 by what is on record. This person can't be approved.", warn: true };
    case 'not_known': return { text: 'Date of birth not known', warn: true };
    case 'not_checked': return { text: 'The age could not be checked just now', warn: true };
    default: return null;
  }
}
