/**
 * Admin Reports — API service layer.
 * Session-bound reads and decisions for both report queues.
 * Requires an authenticated admin user.
 */
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts';
import { z } from 'zod';
import { captureMessagingOwnerRequest, messagingOwnerToken, type MessagingOwnerRequest } from './messagingOwnerRequest.ts';

const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

export interface ContentReport {
  id: string;
  reporter_id: string;
  target_type: string;
  target_id: string;
  reason_code: string;
  reason_detail: string | null;
  severity: string;
  status: string;
  created_at: string;
}

export interface AdminReportsResult {
  reports: ContentReport[];
  total: number;
}

const ALL_STATUSES = ['open', 'in_review', 'resolved', 'dismissed'] as const;

const snapshotState = z.enum(['ok', 'not_found', 'unsupported', 'unavailable']);
const displayFacts = z.object({
  category: z.string(), subject_type: z.string(), subject_id: z.string().nullable(), details: z.string().nullish(), photos: z.number().int().nonnegative().optional(),
  subject_snapshot: z.object({ state: snapshotState }),
  captured_content: z.union([
    z.object({ state: z.enum(['none', 'unavailable', 'not_deployed']) }),
    z.object({ state: z.literal('captured'), capture: z.object({ capture_state: snapshotState, snapshot: z.object({}) }) }),
  ]).optional(),
});
const legacyFacts = z.object({
  reason_code: z.string(), target_type: z.string(), target_id: z.string().nullable(),
  reporter_id: z.string().nullable(), severity: z.string(), reason_detail: z.string().nullish(),
});
const queuePage = z.object({
  page: z.number().int().positive(), total: z.number().int().nonnegative(),
  reports: z.array(z.object({ id: z.string().min(1), status: z.string(), created_at: z.string() }).passthrough()),
  snapshotsUnavailableFor: z.array(z.string()).optional(), capturedContentUnavailable: z.boolean().optional(),
  view: z.string().optional(),
});

async function readPage<T>(path: string, page: number, limit: number, statuses: readonly string[],
  context: OwnedApiContext, facts: typeof displayFacts | typeof legacyFacts, allView = false): Promise<T> {
  const response = await fetchOwnedApi(path, context);
  if (!response.ok) throw new Error('Unable to load reports. Check your access and retry.');
  const body: unknown = await response.json().catch(() => null);
  const parsed = queuePage.safeParse(body);
  // Older servers ignore view=all and silently return only open reports.
  if (!parsed.success || parsed.data.page !== page || !Number.isSafeInteger(parsed.data.total)
    || (allView && parsed.data.view !== 'all')
    || parsed.data.reports.length !== Math.min(limit, Math.max(0, parsed.data.total - (page - 1) * limit))
    || parsed.data.reports.some(row => !statuses.includes(row.status) || !facts.safeParse(row).success)
    || new Set(parsed.data.reports.map(row => row.id)).size !== parsed.data.reports.length) {
    throw new Error('The report page was incomplete. Reload before reviewing.');
  }
  return body as T;
}

export async function fetchAdminReports(opts: {
  page?: number;
  limit?: number;
  status?: string;
} = {}, context: OwnedApiContext = {}): Promise<AdminReportsResult> {
  const { page = 1, limit = 50, status = 'open' } = opts;
  const params = new URLSearchParams({ page: String(page), limit: String(limit) });
  params.set(status === 'all' ? 'view' : 'status', status);
  return readPage(`/api/admin/reports?${params}`, page, limit, ALL_STATUSES, context, legacyFacts, status === 'all');
}

export interface ResolvedReport {
  id: string;
  status: string;
  reviewedAt?: string | null;
  reviewed_at?: string | null;
}

const skippedAudits = ['skipped_no_owner', 'skipped_owner_lookup_failed'] as const;

async function submitDecision<S extends string>(id: string, expected: S, path: string, body: object,
  context: OwnedApiContext, legacy = false) {
  if (!removalId.safeParse(id).success) throw new Error('Invalid report identifier.');
  const response = await fetchOwnedApi(path, { ...context, method: 'POST', body });
  if (response.status !== 200 || !response.ok) {
    const message = response.status === 409
      ? 'This report changed while you were reviewing it. Refresh the queue.'
      : 'The decision could not be confirmed. Reload before reviewing.';
    throw new ModerationReviewError(message, response.status);
  }
  const receipt = z.object({
    report: z.object({ id: z.literal(id), status: z.literal(expected) }).passthrough(),
    audit: expected === 'reviewing' ? z.null() :
      legacy ? z.enum(['recorded', ...skippedAudits]) : z.literal('recorded'),
  }).safeParse(await response.json());
  if (!receipt.success) throw new Error('The report decision receipt did not match.');
  return receipt.data;
}

export function resolveReport(id: string, action: string, notes?: string | null, context: OwnedApiContext = {}) {
  return submitDecision(id, 'resolved', `/api/admin/reports/${id}/resolve`, { action, notes: notes ?? null }, context, true);
}

export function dismissReport(id: string, notes?: string | null, context: OwnedApiContext = {}) {
  return submitDecision(id, 'dismissed', `/api/admin/reports/${id}/dismiss`, { notes: notes ?? null }, context, true);
}

// ── The moderation_reports queue (what the in-app Report button writes) ─────
//
// The screen above reads the LEGACY `reports` table (GET /api/admin/reports).
// The in-app report flow (src/services/moderation.ts) writes `moderation_reports`,
// which only GET /api/admin/moderation/reports lists and only
// POST /api/admin/moderation/reports/:id/review acts on. Until these two
// functions, no client read that queue at all (census-trust TV-4a; verifier
// finding 10, 2026-10-06).

export type ModerationReportStatus = 'open' | 'reviewing' | 'actioned' | 'dismissed';
export type ModerationReviewDecision = 'reviewing' | 'actioned' | 'dismissed';

/** lib/moderationReportSnapshots.ts on the server: a failed read is never "missing content". */
export type ModerationSubjectSnapshot =
  | { state: 'ok'; [k: string]: unknown }
  | { state: 'not_found' }
  | { state: 'unavailable' }
  | { state: 'unsupported' };

/**
 * lib/moderationReportSnapshots.ts loadCapturedReportContent on the server (lead
 * ruling Q-L23 / D-38a): the content as it was when the report was filed, for
 * moderators only. `unavailable` is a failed read, `not_deployed` means the
 * capture table does not exist on that database — neither is "nothing captured".
 */
export type ModerationCapturedContent =
  | { state: 'captured'; capture: { capture_state: ModerationSubjectSnapshot['state']; snapshot: Record<string, unknown>; captured_at: string } }
  | { state: 'none' }
  | { state: 'unavailable' }
  | { state: 'not_deployed' };

export interface ModerationReport {
  id: string;
  reporter_id: string | null;
  subject_type: string;
  subject_id: string;
  subject_user_id: string | null;
  category: string;
  details: string | null;
  status: ModerationReportStatus;
  created_at: string;
  resolved_at: string | null;
  subject_snapshot: ModerationSubjectSnapshot;
  /** Absent on a server without the capture build. */
  captured_content?: ModerationCapturedContent; /** How many photos the reporter attached. Absent on an older server. */ photos?: number;
}

export interface ModerationReportsResult {
  reports: ModerationReport[];
  total: number;
  page: number;
  /** Subject types whose snapshot read FAILED on this page — the page is not complete. */
  snapshotsUnavailableFor?: string[];
  /** The captures could not be read on this page. */
  capturedContentUnavailable?: boolean;
}

/** GET /api/admin/moderation/reports */
export async function fetchModerationReports(opts: {
  page?: number;
  limit?: number;
  status?: ModerationReportStatus | 'all';
  category?: string;
} = {}, context: OwnedApiContext = {}): Promise<ModerationReportsResult> {
  const { page = 1, limit = 30, status = 'open', category = 'all' } = opts;
  const params = new URLSearchParams({ page: String(page), limit: String(limit), status, category });
  return readPage(`/api/admin/moderation/reports?${params}`, page, limit, ['open', 'reviewing', 'actioned', 'dismissed'], context, displayFacts);
}

/** Why a review was not applied, as the server says it. */
export class ModerationReviewError extends Error {
  constructor(
    message: string,
    /** 409: someone else moved it first, or the move is not allowed from its status. 503: try again. */
    readonly status: number,
  ) {
    super(message);
    this.name = 'ModerationReviewError';
  }
}

/** POST /api/admin/moderation/reports/:id/review — the server writes the audit row; the note never reaches the reporter. */
export function reviewModerationReport(
  id: string,
  decision: ModerationReviewDecision,
  note?: string | null,
  context: OwnedApiContext = {},
) {
  return submitDecision(id, decision, `/api/admin/moderation/reports/${id}/review`,
    note?.trim() ? { decision, note: note.trim() } : { decision }, context);
}

const removalId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i).transform(value => value.toLowerCase());
const removalToken = z.string().regex(/^[0-9a-f]{64}$/);
const removalContextSchema = z.object({
  contractVersion: z.literal(1), reviewId: removalId, reportId: removalId, reportStatus: z.enum(['open', 'reviewing']),
  reviewToken: removalToken, reportToken: removalToken,
  review: z.object({ rating: z.number().int().min(1).max(5), body: z.string().nullable(), state: z.enum(['published', 'hidden']),
    entityType: z.enum(['trip', 'rent_buddy_booking', 'place']), entityId: removalId }),
});
const removalIntentSchema = z.object({
  operationId: removalId, reviewId: removalId, reportId: removalId, reviewToken: removalToken, reportToken: removalToken,
  reason: z.string().trim().refine(value => Array.from(value).length > 0 && Array.from(value).length <= 1000),
}).strict();
const removalReceiptSchema = z.object({
  ok: z.literal(true), contractVersion: z.literal(1), operationId: removalId, reviewId: removalId, reportId: removalId,
  auditId: removalId, stateAtCommit: z.literal('removed'), replayed: z.boolean(),
  committedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/).refine(value => Number.isFinite(Date.parse(value))),
});

export type ReportedReviewRemovalContext = z.infer<typeof removalContextSchema>;
export type ReportedReviewRemovalIntent = Readonly<z.infer<typeof removalIntentSchema>>;
export function newReportedReviewOperationId(): string {
  const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (crypto?.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
    const random = Math.floor(Math.random() * 16);
    return (character === 'x' ? random : (random & 3) | 8).toString(16);
  });
}

export interface ReportedReviewRequest {
  readonly owner: MessagingOwnerRequest;
  readonly reviewId: string;
  readonly reportId: string;
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}

export class ReportedReviewRemovalError extends Error {
  constructor(readonly status: number) {
    super(status === 409 ? 'The review or report changed. Reload its context before confirming a new removal.'
      : status === 400 ? 'A reason of 1 to 1000 characters and a valid confirmation are required.'
      : status === 401 || status === 403 ? 'The current account cannot remove this review.'
      : status === 404 ? 'This review or report is no longer available.'
      : 'Audited removal is unavailable. A sent request may have committed; retry the same operation to recover its result.');
    this.name = 'ReportedReviewRemovalError';
  }
}

function assertRemovalCurrent(request: ReportedReviewRequest): void {
  if (request.signal.aborted || !request.isCurrent() || !request.owner.isCurrent()) throw new ReportedReviewRemovalError(401);
}

async function removalFetch(request: ReportedReviewRequest, suffix: string, init: RequestInit = {}): Promise<unknown> {
  assertRemovalCurrent(request);
  const tokenOwner = captureMessagingOwnerRequest();
  if (!tokenOwner || tokenOwner.ownerId !== request.owner.ownerId || tokenOwner.sessionId !== request.owner.sessionId) {
    tokenOwner?.invalidate();
    throw new ReportedReviewRemovalError(503);
  }
  const controller = new AbortController();
  let abort!: () => void;
  const interrupted = new Promise<never>((_resolve, reject) => {
    abort = () => {
      controller.abort();
      reject(new ReportedReviewRemovalError(503));
    };
  });
  const assertActive = () => {
    assertRemovalCurrent(request);
    if (controller.signal.aborted) throw new ReportedReviewRemovalError(503);
  };
  request.signal.addEventListener('abort', abort);
  const timer = setTimeout(abort, 7000);
  try {
    const token = await Promise.race([messagingOwnerToken(tokenOwner), interrupted]);
    assertActive();
    if (!token) throw new ReportedReviewRemovalError(503);
    const response = await Promise.race([fetch(`${apiBase()}/api/reviews/${request.reviewId}/${suffix}`, {
      ...init, signal: controller.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...((init.headers as Record<string, string>) ?? {}) },
    }), interrupted]);
    assertActive();
    if (!response.ok) throw new ReportedReviewRemovalError(response.status);
    const data: unknown = await Promise.race([response.json(), interrupted]);
    assertActive();
    return data;
  } catch (error) {
    if (error instanceof ReportedReviewRemovalError) throw error;
    throw new ReportedReviewRemovalError(503);
  } finally {
    tokenOwner.invalidate();
    clearTimeout(timer);
    request.signal.removeEventListener('abort', abort);
  }
}

export async function fetchReportedReviewRemovalContext(request: ReportedReviewRequest): Promise<ReportedReviewRemovalContext> {
  if (!removalId.safeParse(request.reviewId).success || !removalId.safeParse(request.reportId).success) throw new ReportedReviewRemovalError(400);
  const result = removalContextSchema.safeParse(await removalFetch(request, `reported-removal-context?report_id=${request.reportId}`));
  if (!result.success || result.data.reviewId !== request.reviewId || result.data.reportId !== request.reportId) throw new ReportedReviewRemovalError(503);
  return result.data;
}

export async function removeReportedReview(request: ReportedReviewRequest, intent: ReportedReviewRemovalIntent) {
  const input = removalIntentSchema.safeParse(intent);
  if (!input.success || input.data.reviewId !== request.reviewId || input.data.reportId !== request.reportId) throw new ReportedReviewRemovalError(400);
  const result = removalReceiptSchema.safeParse(await removalFetch(request, 'reported-removal', {
    method: 'POST', headers: { 'Idempotency-Key': input.data.operationId },
    body: JSON.stringify({ report_id: input.data.reportId, reason: input.data.reason,
      expected_review_token: input.data.reviewToken, expected_report_token: input.data.reportToken }),
  }));
  if (!result.success || result.data.reviewId !== intent.reviewId || result.data.reportId !== intent.reportId || result.data.operationId !== intent.operationId) {
    throw new ReportedReviewRemovalError(503);
  }
  return result.data;
}

/** lib/reportPhotos.ts on the server. `not_opened`: not a file that the reporter, or the author of the review, uploaded. */
export const openedPhoto = z.discriminatedUnion('state', [
  z.object({ state: z.literal('ok'), url: z.string().regex(/^https:\/\//i) }),
  z.object({ state: z.enum(['gone', 'unavailable', 'not_opened']) }),
]);
const reportPhotos = z.object({ photos: z.array(openedPhoto) });
export type ReportPhoto = z.infer<typeof openedPhoto>;

/** lib/reportedContentMedia.ts on the server. `hidden`: the page keeps it from others. `words`: what stands beside it there. */
const ofPage = z.discriminatedUnion('state', [
  z.object({ state: z.literal('ok'), url: z.string().regex(/^https:\/\//i), words: z.string().nullish() }),
  z.object({ state: z.enum(['gone', 'unavailable', 'not_opened', 'hidden']), words: z.string().nullish() }),
]);
/** What the page of a story, highlight, memory or shared moment shows: the photos, then the videos. An older server sends photos only. */
export const openedPage = z.object({ photos: z.array(ofPage), videos: z.array(ofPage).default([]), more: z.boolean().default(false) })
  .transform(({ photos, videos, more }) => ({
    media: [...photos.map((one) => ({ ...one, video: false })), ...videos.map((one) => ({ ...one, video: true }))], more,
  }));
export type OpenedPage = z.infer<typeof openedPage>;

/** GET /api/admin/moderation/reports/:id/photos — each address lives for a minute, and every call is noted. */
export const fetchReportPhotos = async (id: string, context: OwnedApiContext = {}) => reportPhotos.parse(await open(id, 'photos', context)).photos;

/** GET /api/admin/moderation/reports/:id/review-photos — the same for the photos of the review that was reported. */
export const fetchReportedReviewPhotos = async (id: string, context: OwnedApiContext = {}) => reportPhotos.parse(await open(id, 'review-photos', context)).photos;

/** GET /api/admin/moderation/reports/:id/content-photos — the same for what has a page of its own. A video stays open for ten minutes. */
export const fetchReportedContentMedia = async (id: string, context: OwnedApiContext = {}) => openedPage.parse(await open(id, 'content-photos', context));

async function open(id: string, which: 'photos' | 'review-photos' | 'content-photos', context: OwnedApiContext): Promise<unknown> {
  const response = await fetchOwnedApi(`/api/admin/moderation/reports/${encodeURIComponent(id)}/${which}`, context);
  if (!response.ok) throw new Error('Unable to load the photos of this report.');
  return response.json();
}
