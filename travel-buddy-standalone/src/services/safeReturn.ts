/**
 * Safe Return mobile service layer.
 * All network calls go through EXPO_PUBLIC_API_BASE_URL (the API server proxy).
 * Auth token comes from the shared refresh-first helper — same pattern as trips.ts.
 */
import { submitReviewedShare, forgetShareStarts } from './safeReturnShareReceipt.ts';
import { fetchOwnedApi, type OwnedApiContext } from './ownedApiRequest.ts'; import { isSharedArea, type SharedArea } from '../lib/liveShareRecipient.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { supabase } from '../lib/supabase.ts';
import { freshToken as freshApiToken } from './apiToken.ts';
import { tellTimerAnswer } from '../components/safeReturn/timerAnswers.ts';

const API_BASE = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

async function authHeader(): Promise<string | null> {
  try {
    return freshApiToken();
  } catch {
    return null;
  }
}

async function apiFetch(path: string, opts: RequestInit = {}): Promise<any> {
  const token = await authHeader();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(opts.headers as Record<string, string> ?? {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  try {
    const res = await fetch(`${API_BASE}${path}`, { ...opts, headers });
    return res.json();
  } catch {
    return { error: 'network_error' };
  }
}

/**
 * GET helper for READS, as opposed to the mutations above.
 *
 * Resolves `null` when the value COULD NOT BE READ — no auth token, a non-2xx
 * response, or a network failure. `apiFetch` cannot express that: it hands back
 * an ordinary object on every path, so `data?.contacts ?? []` turned an outage
 * into the confident statement "you have no one on your alert list" on a
 * personal-safety surface. Callers must render an explicit "couldn't load"
 * state for `null` and must never substitute an empty list.
 */
async function apiRead<T>(path: string, context?: OwnedApiContext): Promise<T | null> {
  if (context) {
    try {
      const result = await fetchOwnedApi(path, context);
      return result.ok ? await result.json() as T : null;
    } catch { return null; }
  }
  const token = await authHeader();
  if (!token) return null;
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

// ── Types ─────────────────────────────────────────────────────────────────────

export interface SafeReturnSessionEvents {
  alertsSent: number;
  missedCount: number;
  liveShareStarted: number;
  liveShareStopped: number;
}

export interface SafeReturnSession {
  id: string;
  status: 'pending' | 'active' | 'safe' | 'missed' | 'cancelled';
  escalationLevel: number;
  timerStartAt: string | null;
  timerEndAt: string | null;
  trustedCircleEnabled: boolean;
  liveShareEnabled: boolean;
  notifyHostEnabled: boolean;
  notifyTripCrewEnabled: boolean;
  planItemId: string | null;
  tripId: string | null;
  triggerReason: string | null;
  emergencyNote: string | null;
  closedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Per-session event counts, included in history responses. */
  events?: SafeReturnSessionEvents | null;
  /**
   * The layover this timer belongs to, null for none. Only the owner's own reading of the open timer says it; the
   * answers to a start, an extension or an end do not. Absent, or `layoverUnread`: not known.
   */
  layover?: { id: string; live: boolean } | null;
  layoverUnread?: true;
}

export interface SafeReturnContactInput {
  contactUserId?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  contactMethod: 'in_app' | 'sms' | 'email';
  canReceiveLiveLocation?: boolean;
}

export interface TrustedContact {
  userId: string;
  displayName: string | null;
  handle: string | null;
  avatarUrl: string | null;
}

export interface SuggestionResult {
  suggest: boolean;
  reasons: string[];
  reasonText: string | null;
  confidence: 'low' | 'medium' | 'high';
  featureEnabled?: boolean;
}

// ── API calls ─────────────────────────────────────────────────────────────────

export async function getSuggestion(planItemId: string): Promise<SuggestionResult | null> {
  const data = await apiFetch(`/api/me/safe-return/suggest/${planItemId}`);
  if (data?.error) return null;
  return data as SuggestionResult;
}

// Bind both steps to the viewer who reviewed these contacts and permissions.
type SetupResult = { ok: boolean; session?: SafeReturnSession; error?: string; warnings?: string[]; message?: string };

async function setupRequest(path: string, context: OwnedApiContext, body?: object): Promise<SetupResult> {
  try {
    const response = await fetchOwnedApi(path, { ...context, method:'POST', body });
    const data = await response.json();
    if (!response.ok) return {ok:false, error:response.status === 409 ? 'conflict' : 'unconfirmed'};
    if (data?.ok === true && typeof data.session?.id === 'string' && data.session.id.trim()) return data;
  } catch { /* Never repeat a create or start whose response was lost. */ }
  return {ok:false, error:'unconfirmed'};
}

export async function createSession(opts: {
  timerMinutes?: number | null; layoverSessionId?: string;
  escalationLevel?: 0 | 1 | 2 | 3;
  trustedCircleEnabled?: boolean;
  liveShareEnabled?: boolean;
  notifyHostEnabled?: boolean;
  notifyTripCrewEnabled?: boolean;
  emergencyNote?: string | null;
  planItemId?: string | null;
  tripId?: string | null;
  contacts?: SafeReturnContactInput[];
}, context: OwnedApiContext = {}): Promise<SetupResult> {
  const result = await setupRequest('/api/me/safe-return/sessions', context, opts);
  return result.ok && result.session?.status !== 'pending' ? {ok:false, error:'unconfirmed'} : result;
}

export async function startSession(sessionId: string, context: OwnedApiContext = {}, review?: PendingTimerReview): Promise<SetupResult> {
  const body = review ? { reviewedSetup: setupFields(review) } : undefined;
  const result = await setupRequest(`/api/me/safe-return/sessions/${encodeURIComponent(sessionId)}/start`, context, body);
  if (!result.ok) return result;
  return result.ok && result.session?.id === sessionId && result.session.status === 'active'
    ? result : {ok:false, error:'unconfirmed'};
}

export async function getActiveSession(context?: OwnedApiContext): Promise<{ session: SafeReturnSession | null; featureEnabled?: boolean; unavailable?: true }> { // unavailable: the read FAILED (503 degraded_unavailable, network) — callers keep what they last knew
  const data = await apiRead<{ session?: SafeReturnSession | null; featureEnabled?: boolean }>('/api/me/safe-return/sessions/active', context); // was apiFetch, which handed a 503 body back as `{ session: null }`:
  if (!data || (data.session !== null && !openTimer(data.session))) return { session: null, unavailable: true };
  return { session: withCheckedLayover(data.session), featureEnabled: data.featureEnabled };
}

/** A layover that is not what the server promises counts as one that could not be read, never as "none". */
function withCheckedLayover(session: SafeReturnSession | null): SafeReturnSession | null {
  if (!session || session.layover == null) return session;
  const { id, live } = session.layover as { id?: unknown; live?: unknown };
  if (typeof id === 'string' && id.trim() && typeof live === 'boolean') return session;
  const { layover: _unclear, ...rest } = session;
  return { ...rest, layoverUnread: true };
}

type TimerReview = OwnedApiContext & {
  owner: MessagingOwnerRequest;
  reviewedTimer?: { status: 'active' | 'pending'; endsAt: string };
};

async function changeTimer(sessionId: string, action: 'extend' | 'confirm', minutes?: number, review?: TimerReview):
  Promise<{ ok: boolean; session?: SafeReturnSession; error?: string; /** Why the server refused, when it said so. Nothing was changed then. */ reason?: string }> {
  const owner = review?.owner ?? captureMessagingOwnerRequest();
  const failed = {ok:false, error:'timer_unconfirmed'};
  if (!owner) return failed;
  const { reviewedTimer, ...context } = review ?? {owner};
  const current = () => owner.isCurrent() && !context.signal?.aborted && context.isCurrent?.() !== false;
  const path = `/api/me/safe-return/sessions/${encodeURIComponent(sessionId)}/${action}`;
  const body = minutes == null && !reviewedTimer ? undefined : {
    ...(minutes == null ? {} : {minutes}), ...(reviewedTimer && {reviewedTimer}),
  };
  try {
    for (let attempt = 0; attempt < 2 && current(); attempt++) {
      const response = await fetchOwnedApi(path, { ...context, owner, method: 'POST', body });
      const result = await response.json();
      if (!current()) return failed;
      // Only this sign-in response proves that the timer write never ran.
      if (attempt === 0 && response.status === 503 && result?.error === 'degraded_unavailable' &&
          result.reason === 'sign_in_unchecked' && result.retryable === true) {
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }
      if ((response.status === 403 || response.status === 503) && typeof result?.reason === 'string') return { ...failed, reason: result.reason };
      const saved = result?.session;
      if (!response.ok || result?.ok !== true || saved?.id !== sessionId) return failed;
      const confirmed = action === 'confirm'
        ? saved.status === 'safe' && Number.isFinite(Date.parse(saved.closedAt))
        : saved.status === 'active' && Number.isFinite(Date.parse(saved.timerEndAt)) &&
          (reviewedTimer ? Date.parse(saved.timerEndAt) === Date.parse(reviewedTimer.endsAt) + minutes! * 60000
            : Date.parse(saved.timerEndAt) > Date.now());
      if (!confirmed) return failed;
      if (action === 'confirm') void forgetShareStarts(owner.ownerId, sessionId);
      tellTimerAnswer(owner, action === 'confirm' ? { kind: 'closed', timerId: sessionId } : { kind: 'open', session: saved });
      return { ok: true, session: saved };
    }
  } catch { /* The write may have succeeded. Do not send it again. */ }
  return failed;
}

export async function extendTimer(sessionId: string, minutes: number, review?: TimerReview) {
  return changeTimer(sessionId, 'extend', minutes, review);
}

export async function confirmSafe(sessionId: string, review?: TimerReview) {
  return changeTimer(sessionId, 'confirm', undefined, review);
}

export async function cancelSession(sessionId: string, context?: OwnedApiContext, reviewedStatus?: 'pending'): Promise<{ ok: boolean; error?: string; session?: SafeReturnSession }> {
  if (!context) return apiFetch(`/api/me/safe-return/sessions/${sessionId}/cancel`, { method: 'POST' });
  // Bound to the account that asked: a reply that arrives after a sign-out or
  // account switch is discarded (fetchOwnedApi throws), never applied to the
  // new account's timer. Only the server's receipt for THIS timer counts.
  try {
    const response = await fetchOwnedApi(`/api/me/safe-return/sessions/${encodeURIComponent(sessionId)}/cancel`, { ...context, method: 'POST', body: reviewedStatus ? { reviewedStatus } : undefined });
    const data = await response.json();
    if (response.ok && data?.ok === true && data.session?.id === sessionId && data.session.status === 'cancelled') { if (context.owner) { void forgetShareStarts(context.owner.ownerId, sessionId); tellTimerAnswer(context.owner, { kind: 'closed', timerId: sessionId }); }
      return { ok: true, session: data.session };
    }
    return { ok: false, error: response.status === 404 ? 'not_open' : 'unconfirmed' };
  } catch {
    return { ok: false, error: 'unconfirmed' };
  }
}

export async function startLiveShare(
  sessionId: string,
  { receipt, ...opts }: { recipientContactId: string; reviewedRecipientUserId?: string | null; durationMinutes?: number; receipt?: boolean },
  context?: OwnedApiContext,
): Promise<{ ok: boolean; share?: { id: string; expiresAt: string | null }; error?: string; recipientNotified?: boolean | null; recipientNoticeReason?: string; replayed?: boolean }> {
  // The normal way, where the server offers it with the contact (SessionContact.shareReceipts). An older server gets the plain start.
  if (receipt) return submitReviewedShare(sessionId, opts, context ?? {});

  if (context) {
    try {
      const result = await fetchOwnedApi(`/api/me/safe-return/sessions/${encodeURIComponent(sessionId)}/live-share/start`, {
        ...context, method:'POST', body:opts,
      });
      const data = await result.json();
      if (result.status === 409 && data?.error === 'conflict') return {ok:false,error:'recipient_changed'};
      const matchesReview = opts.reviewedRecipientUserId === undefined ||
        (data?.share?.sessionId === sessionId && data.share.recipientContactId === opts.recipientContactId &&
         data.share.recipientUserId === opts.reviewedRecipientUserId);
      if (matchesReview && result.ok && data?.ok === true && data.share?.status === 'active' &&
          typeof data.share.id === 'string' && data.share.id.trim() &&
          typeof data.share.expiresAt === 'string' &&
          Number.isFinite(Date.parse(data.share.expiresAt))) return data;
    } catch { /* A lost acknowledgement is reconciled by reading, never replayed. */ }
    return {ok:false,error:'start_unconfirmed'};
  }
  return apiFetch(`/api/me/safe-return/sessions/${sessionId}/live-share/start`, {
    method: 'POST',
    body: JSON.stringify(opts),
  });
}

export interface SessionContact {
  id: string;
  contactUserId: string | null;
  contactName: string | null;
  canReceiveLiveLocation: boolean; /** The server answers a start with a receipt (startLiveShare). An older one does not say so. */ shareReceipts?: true;
}

/**
 * Contacts attached to a running Safe Return session.
 *
 * `null` = we could not find out. Callers must not show it as "no one will be
 * alerted" — during an active session that is the difference between a working
 * safety net and a user who believes they have none.
 */
export async function getSessionContacts(sessionId: string, context?: OwnedApiContext): Promise<SessionContact[] | null> {
  const data = await apiRead<{ contacts?: SessionContact[]; shareReceipts?: unknown }>(
    `/api/me/safe-return/sessions/${encodeURIComponent(sessionId)}/contacts`, context,
  );
  if (!Array.isArray(data?.contacts) || !data.contacts.every(c =>
    typeof c?.id === 'string' && !!c.id.trim() && typeof c.canReceiveLiveLocation === 'boolean' &&
    (c.contactUserId === null || (typeof c.contactUserId === 'string' && !!c.contactUserId.trim())) &&
    (c.contactName == null || typeof c.contactName === 'string'))) return null;
  return data.shareReceipts === true ? data.contacts.map(c => ({ ...c, shareReceipts: true })) : data.contacts;
}

// ── Interrupted setup recovery ────────────────────────────────────────────────
//
// Creating and starting a timer are two requests with two receipts. If the app
// closes or a reply is lost between them, the timer exists but is PENDING:
// nothing is monitored and nobody is alerted. On reopening, the authoritative
// record decides what the traveler sees. A pending timer is never started,
// extended, replaced or re-sent without an explicit, freshly reviewed action.

/** What the server's record says about the traveler's open timer. */
export type TimerRecoveryRead =
  | { kind: 'none' }
  /** active or missed: the existing receipt. */
  | { kind: 'running'; session: SafeReturnSession }
  /** Monitoring has not started. `contacts: null` = the review is incomplete. */
  | { kind: 'pending'; session: SafeReturnSession; contacts: SessionContact[] | null }
  /** Could not find out (offline, failed read, account changed). Never "none". */
  | { kind: 'unresolved' };

type OwnerBoundContext = OwnedApiContext & { owner: MessagingOwnerRequest };

const stillCurrent = (context: OwnerBoundContext) => context.owner.isCurrent() && context.isCurrent?.() !== false;

function openTimer(value: unknown): value is SafeReturnSession {
  const row = value as Partial<SafeReturnSession> | null;
  return typeof row?.id === 'string' && !!row.id.trim() && ['pending', 'active', 'missed'].includes(row.status ?? '')
    && (row.timerEndAt === null || typeof row.timerEndAt === 'string' && Number.isFinite(Date.parse(row.timerEndAt)));
}

export async function readTimerRecovery(context: OwnerBoundContext): Promise<TimerRecoveryRead> {
  const read = await getActiveSession(context);
  if (!stillCurrent(context) || read.unavailable) return { kind: 'unresolved' };
  if (!read.session) return { kind: 'none' };
  if (!openTimer(read.session)) return { kind: 'unresolved' };
  if (read.session.status !== 'pending') return { kind: 'running', session: read.session };
  const row = read.session;
  if (![row.trustedCircleEnabled, row.liveShareEnabled, row.notifyHostEnabled, row.notifyTripCrewEnabled]
      .every(value => typeof value === 'boolean') || !Number.isInteger(row.escalationLevel) ||
      ![row.planItemId, row.tripId].every(id => id === null || typeof id === 'string' && !!id.trim()) ||
      !Number.isFinite(Date.parse(row.updatedAt))) return { kind: 'unresolved' };
  const contacts = await getSessionContacts(read.session.id, context);
  if (!stillCurrent(context)) return { kind: 'unresolved' };
  return { kind: 'pending', session: read.session, contacts };
}

/** Everything the traveler reviews before starting: end time, source, permissions and contacts. */
export interface PendingTimerReview { session: SafeReturnSession; contacts: SessionContact[] }

// No contact names, addresses or emergency text go back over the wire.
function setupFields({ session, contacts }: PendingTimerReview) {
  const { updatedAt, timerEndAt, tripId, planItemId, escalationLevel, trustedCircleEnabled,
    liveShareEnabled, notifyHostEnabled, notifyTripCrewEnabled } = session;
  return { updatedAt, timerEndAt, tripId, planItemId, escalationLevel, trustedCircleEnabled,
    liveShareEnabled, notifyHostEnabled, notifyTripCrewEnabled,
    contacts: contacts.map(({ id, canReceiveLiveLocation }) => ({ id, canReceiveLiveLocation }))
      .sort((a, b) => a.id.localeCompare(b.id)) };
}

function reviewKey(review: PendingTimerReview): string {
  const recipients = review.contacts.map(c => [c.id, c.contactUserId, c.contactName])
    .sort((a, b) => a[0]!.localeCompare(b[0]!));
  return JSON.stringify([review.session.id, setupFields(review), recipients]);
}

/** The reviewed deadline is kept; the airport rules may only tighten it. */
function keepsReviewedDeadline(saved: SafeReturnSession, reviewed: SafeReturnSession): boolean {
  if (reviewed.timerEndAt === null) return saved.timerEndAt === null;
  return typeof saved.timerEndAt === 'string' && Date.parse(saved.timerEndAt) <= Date.parse(reviewed.timerEndAt);
}

export type ResumeOutcome =
  | { kind: 'started'; session: SafeReturnSession }
  /** The record is not what was reviewed (changed, replaced, closed or running): show it again. */
  | { kind: 'review'; read: TimerRecoveryRead }
  /** The reviewed end has passed: it is never started from here (it would be missed at once). */
  | { kind: 'expired' }
  | { kind: 'unresolved' };

/**
 * Start monitoring for the SAME pending timer the traveler just reviewed.
 * Re-reads first: if anything differs from the review, nothing is started.
 * A lost reply is settled by reading, never by sending the start again.
 */
export async function resumePendingTimer(review: PendingTimerReview, context: OwnerBoundContext): Promise<ResumeOutcome> {
  const reviewed = review.session;
  if (!stillCurrent(context)) return { kind: 'unresolved' };
  if (reviewed.timerEndAt !== null && Date.parse(reviewed.timerEndAt) <= Date.now()) return { kind: 'expired' };
  const before = await readTimerRecovery(context);
  if (before.kind === 'unresolved') return before;
  if (before.kind !== 'pending' || before.contacts === null
      || reviewKey({ session: before.session, contacts: before.contacts }) !== reviewKey(review)) return { kind: 'review', read: before };
  const inTime = () => reviewed.timerEndAt === null || Date.parse(reviewed.timerEndAt) > Date.now();
  if (!inTime()) return { kind: 'expired' };
  const started = await startSession(reviewed.id, { ...context, isCurrent: () => stillCurrent(context) && inTime() }, review);
  if (!stillCurrent(context)) return { kind: 'unresolved' };
  if (started.ok && started.session && keepsReviewedDeadline(started.session, reviewed)) return { kind: 'started', session: started.session };
  const after = await readTimerRecovery(context);
  if (after.kind === 'running' && after.session.id === reviewed.id && after.session.status === 'active'
      && keepsReviewedDeadline(after.session, reviewed)) return { kind: 'started', session: after.session };
  if (after.kind === 'pending' && after.session.id === reviewed.id) {
    if (!inTime()) return { kind: 'expired' };
    if (started.error === 'conflict') return { kind: 'review', read: { ...after, contacts: null } };
    return { kind: 'unresolved' };
  }
  return after.kind === 'unresolved' ? after : { kind: 'review', read: after };
}

export async function stopLiveShare(sessionId: string, shareId: string, context?: OwnedApiContext): Promise<{ ok: boolean; error?: string }> {
  const failed = {ok:false, error:'stop_unconfirmed'};
  if (!sessionId || !shareId) return failed;
  try {
    const res = await fetchOwnedApi(`/api/me/safe-return/sessions/${encodeURIComponent(sessionId)}/live-share/stop`, {
      ...context, method: 'POST', body: {shareId},
    });
    if (!res.ok) return failed;
    const data = await res.json();
    return data?.ok === true && data.share?.id === shareId && data.share.status === 'stopped'
      ? {ok:true} : failed;
  } catch { return failed; }
}

type HistoryRead = {
  sessions: SafeReturnSession[];
  featureEnabled?: boolean;
  unavailable?: true;
  /** Retire prior rows on loss of authority or an invalid response. */
  discard?: true;
};

function validHistorySession(value: unknown): value is SafeReturnSession {
  if (!value || typeof value !== 'object') return false;
  const row = value as Partial<SafeReturnSession>;
  if (typeof row.id !== 'string' || !row.id.trim() || typeof row.createdAt !== 'string'
      || !Number.isFinite(Date.parse(row.createdAt))
      || !['safe', 'pending', 'missed', 'active', 'cancelled'].includes(row.status ?? '')
      || !Number.isSafeInteger(row.escalationLevel)
      || (row.triggerReason != null && typeof row.triggerReason !== 'string')
      || (row.emergencyNote != null && typeof row.emergencyNote !== 'string')) return false;
  const events = row.events;
  return events == null || [events.alertsSent, events.missedCount, events.liveShareStarted, events.liveShareStopped]
    .every(count => Number.isSafeInteger(count) && count >= 0);
}

export async function getHistory(limit = 20, viewerId?: string, signal?: AbortSignal): Promise<HistoryRead> {
  const refused: HistoryRead = { sessions: [], unavailable: true, discard: true };
  const owner = captureMessagingOwnerRequest();
  if (!owner || (viewerId != null && owner.ownerId !== viewerId)) return refused;
  const count = Number.isSafeInteger(limit) ? Math.max(1, Math.min(50, limit)) : 20;
  try {
    const response = await fetchOwnedApi(`/api/me/safe-return/history?limit=${count}`, { owner, signal });
    if (!response.ok) return response.status >= 500 ? { sessions: [], unavailable: true } : refused;
    const data = await response.json();
    const rows: unknown = data?.sessions;
    if (!owner.isCurrent() || !Array.isArray(rows) || rows.length > count
        || !rows.every(validHistorySession) || new Set(rows.map(row => row.id)).size !== rows.length
        || (data.featureEnabled !== undefined && typeof data.featureEnabled !== 'boolean')
        || (data.featureEnabled === false && rows.length > 0)) return refused;
    return {
      sessions: data.eventsUnavailable === true ? rows.map(row => ({ ...row, events: null })) : rows,
      featureEnabled: data.featureEnabled,
    };
  } catch {
    return refused;
  }
}

/**
 * The people who can be alerted if a Safe Return timer runs out.
 *
 * `null` = we could not find out — NOT "you have no contacts saved".
 */
export async function getTrustedContacts(context?: OwnedApiContext): Promise<TrustedContact[] | null> {
  const data = await apiRead<{ contacts?: TrustedContact[] }>(
    '/api/me/safe-return/trusted-contacts', context,
  );
  return Array.isArray(data?.contacts) ? data.contacts : null;
}

// A sender can have multiple open shares for one contact. Only the server's
// per-share identifiers can be used to withdraw them individually.
export interface SenderShare {
  id: string;
  recipientName: string | null;
  startedAt: string;
  expiresAt: string | null;
}
export interface SenderPage {
  shares: SenderShare[];
  next: string | null;
  /** What the people in this list are shown now. An older server does not say. */
  seen?: SharedArea;
}

function validSenderShare(row: SenderShare): boolean {
  return typeof row?.id === 'string' && !!row.id.trim() &&
    (row.recipientName === null || typeof row.recipientName === 'string') &&
    typeof row.startedAt === 'string' && Number.isFinite(Date.parse(row.startedAt)) &&
    (row.expiresAt === null || typeof row.expiresAt === 'string' && Number.isFinite(Date.parse(row.expiresAt)));
}

export async function getSenderShares(sessionId: string, context: OwnedApiContext, after?: string): Promise<SenderPage | null> {
  const path = `/api/me/safe-return/sessions/${encodeURIComponent(sessionId)}/live-shares`;
  const page = await apiRead<SenderPage & {sessionId:string}>(
    path + (after ? '?after=' + encodeURIComponent(after) : ''), context,
  );
  if (!page || page.sessionId !== sessionId || !Array.isArray(page.shares) || page.shares.length > 20 ||
      !page.shares.every(validSenderShare)) return null;
  let cursor = after ?? '';
  for (const row of page.shares) {
    if (row.id <= cursor) return null;
    cursor = row.id;
  }
  if (page.next !== null && (typeof page.next !== 'string' || page.next <= (after ?? '') || page.next < cursor)) return null;
  return { shares: page.shares, next: page.next, ...(isSharedArea(page.seen) && { seen: page.seen }) };
}
