import { fetchOwnedApi, requestNotSent } from './ownedApiRequest.ts'; import { SIGN_IN_UNCHECKED, signInMissing, signInUncheckedCopy } from './signInMissing.ts'; import { whySignedOut } from './whySignedOut.ts';
/**
 * Messaging service — typed client over the API server.
 *
 * Covers:
 *   - Message settings (GET/PATCH)
 *   - Language settings (GET/PATCH)
 *   - Message permission (GET verdict)
 *   - Message requests (send, accept, decline, cancel, list incoming)
 *   - Threads (list, open group chat)
 *   - Messages (list paginated, send, retry translation)
 *
 * All writes go through the API server (service-role + JWT verification).
 * No private posts, trip data, live location, or GPS are accessible here.
 */
import { pendingMessage } from '../features/telegraph/outbox/pendingMessages.ts';
import { messageOutbox } from '../features/telegraph/outbox/runtime.ts';
import type { OutboxEntry } from '../features/telegraph/outbox/types.ts';
import { isSupabaseConfigured } from '../lib/supabase.ts';
import { safeHistoryRow, safeInboxRow } from '../features/telegraph/sharing/historyVisibility.ts'; import { forgetSavedThread } from '../features/telegraph/sharing/savedConversations.ts';
import { captureMessagingLogin, captureMessagingOwnerRequest, messagingOwnerToken, assertMessagingOwnerRequest, type MessagingOwnerRequest } from './messagingOwnerRequest.ts'; import { captureObservedOwnerSnapshot, currentAccountKey } from './observedOwnerSnapshot.ts';
import { telegraphIndexHeaders } from '../features/telegraph/negotiation/clientCapabilities.ts';
import { freshToken as freshApiToken, isCurrentSessionToken } from './apiToken.ts'; import { noteTelegraphRequest } from '../features/telegraph/connection/connectionMonitor.ts'; import { networkDurationMs } from '../features/telegraph/connection/bandwidthSignal.ts'; import { telegraphReadHeaders, type TelegraphReadSurface } from '../features/telegraph/negotiation/clientCapabilities.ts'; // §30A.15: every answer (or none) feeds the connection banner; §17.4: the network share · T431: the §30A.16 capability headers

export type MessageVerdict = 'allowed' | 'requires_request' | 'denied';

export type TranslationStatusValue = 'pending' | 'translated' | 'failed' | 'skipped';

export interface MessageSettings {
  message_privacy: 'everyone' | 'followers' | 'following' | 'friends' | 'trip_members' | 'no_one';
  allow_message_requests: boolean;
  allow_trip_member_messages: boolean;
  allow_circle_member_messages: boolean;
  updated_at: string | null;
}

export interface LanguageSettings {
  preferred_message_language: string;
  preferred_language: string | null;
  auto_translate_messages: boolean;
  show_original_messages: boolean;
  translation_updated_at: string | null;
}

export interface MessagePermissionResult {
  verdict: MessageVerdict;
  allowed: boolean;
  reason: string | null;
  relationship_context: {
    isFriend: boolean;
    senderFollowsRecipient: boolean;
    recipientFollowsSender: boolean;
    sharedTrip: boolean;
    sharedCircle: boolean;
  };
}

export interface MessageRequest {
  requestId: string;
  previewText: string | null; /** This person already accepted it, and it stopped before there was a conversation: accepting again finishes it, and declining ends it. */ acceptUnfinished?: boolean; /** Set by this phone: the person accepted it on another one since the list was read. */ acceptedElsewhere?: boolean;
  createdAt: string;
  /**
   * Telegraph §22 contextual origin — why this person is reaching out.
   *
   * `verified` means the SERVER established it (today only `trip`, and only
   * when both parties are accepted members). Everything else is the sender's
   * own assertion and must be rendered as one: see
   * src/features/telegraph/lib/requestOriginLabel.ts.
   *
   * null until migration 2813 is applied AND its flag is on, which is the state
   * of every deployment today.
   */
  origin?: {
    type: 'event' | 'trip' | 'nearby' | 'bump' | 'buddy' | 'profile';
    id: string | null;
    verified: boolean;
  } | null;
  sender: {
    id: string;
    handle: string;
    name: string;
    avatarUrl: string | null;
    city: string | null;
    language: string | null;
  } | null;
}

export interface ThreadOtherMember {
  id: string;
  handle: string;
  name: string;
  avatarUrl: string | null;
}

export interface ThreadSummary {
  id: string;
  threadType: 'direct' | 'trip' | 'circle' | 'group' | 'rent_buddy_booking';
  tripId: string | null;
  circleOwnerId: string | null;
  title: string | null;
  status: string;
  lastMessageAt: string | null;
  createdAt: string;
  mutedAt: string | null;
  archivedAt: string | null;
  otherMembers: ThreadOtherMember[];
  lastMessagePreview: {
    body: string;
    displayBody: string;
    senderId: string;
    createdAt: string;
    msgType?: string;
    subtype?: string | null; translated?: boolean; showOriginalAlongside?: boolean; // §18.2 T242: the server's display decision; absent on an older server
  } | null;
  unreadCount?: number;
  /**
   * Telegraph §19's second half: how many meetups in this thread are waiting on
   * an answer from the viewer (a pending RSVP, or a time poll they have not
   * voted in). Server: artifacts/api-server/src/domain/telegraph/policies/needsAction.ts.
   *
   * ABSENT IS NOT ZERO. The server OMITS this field when the inputs could not
   * be read, precisely so that "we do not know" cannot be rendered as "nothing
   * to do". Render the badge only on `> 0`; render nothing on `undefined`.
   */
  needsActionCount?: number;
  /** Which kinds of answer are outstanding. Empty when nothing is. */
  needsActionReasons?: Array<'rsvp_pending' | 'time_vote_pending'>;
  tripCity?: string | null;
  isAiLastMessage?: boolean;
  /**
   * True when the thread is end-to-end encrypted.
   *
   * Declared ahead of use, deliberately: E2EE threads cannot carry a plaintext
   * card payload — POST /api/threads/:id/messages rejects a `body` on a thread
   * with `is_e2ee = true` (artifacts/api-server/src/routes/messaging.ts:1616-1666).
   * A recipient picker that lists every thread will therefore offer an E2EE
   * thread happily and only fail *after* the user taps Send.
   *
   * `GET /api/me/threads` fills this in. An older server leaves it out, and
   * then it is NOT known: `undefined` must never be read as "not encrypted",
   * because the card would leave the phone in the clear. The senders outside
   * the open chat ask the server first (`chatIsEncrypted` in
   * features/telegraph/sharing/sendSharedCard.ts) and send nothing on no answer.
   */
  isE2ee?: boolean;
}

export interface GroupChatResult {
  threadId: string;
  threadType: 'trip' | 'circle';
  title: string | null;
  tripId: string | null;
  circleOwnerId: string | null;
}

export interface GroupThread {
  id: string;
  threadType: 'trip' | 'circle';
  tripId?: string | null;
  circleOwnerId?: string | null;
  title: string;
  status: string;
  lastMessageAt: string | null;
  createdAt: string | null;
  memberAccess: 'active' | 'removed';
}

export interface Message {
  id: string;
  /** Telegraph §17.1 per-conversation sequence (T233); present only when the server's resume capability is on. */
  sequence?: number | null;
  deliveryAcknowledgementRequired?: boolean;
  threadId: string;
  senderId: string;
  senderHandle: string | null;
  senderName: string | null;
  senderAvatarUrl: string | null;
  body: string | null;
  deleted: boolean;
  createdAt: string;
  editedAt: string | null;
  displayBody: string | null;
  originalBody: string | null;
  originalLanguage: string | null;
  translated: boolean;
  translationStatus: TranslationStatusValue | null;
  translationLabel: string | null;
  canShowOriginal: boolean; /** §18.2 T242: the server's show-both decision and the reading it came from; absent from older servers. */ showOriginalAlongside?: boolean; translationConfidence?: 'high' | 'low' | null;
  msgType: string;
  subtype: string | null; /** census-telegraph T448: the server's truth for a legacy shared card — live projection, or unavailable/withheld with nothing from the source. Absent on older servers. */ card?: import('../features/telegraph/sharing/shareApi.ts').SharedCardTruth | null;
  /** Opaque MLS ciphertext for E2EE threads. Null on plaintext threads. */
  ciphertext?: string | null;
  /**
   * True when this device holds ciphertext it could not decrypt. The UI must
   * show something for these — dropping them makes a conversation look like
   * nothing was said.
   */
  e2eeFailed?: boolean;
  /** Client-generated id for optimistic-send correlation (set locally; echoed by the server). */
  clientId?: string | null;
  /** Device-local retry metadata, never authoritative server state. */
  pendingIsE2ee?: boolean;
  pendingRetryAt?: number;
  /** Local delivery state for optimistic UI. Absent for messages loaded from the server. */
  deliveryStatus?: 'sending' | 'sent' | 'failed'; /** Why the server refused it, when it said (set with `failed`). */ sendFailure?: import('../features/telegraph/lifecycle/readState.ts').SendFailure | null;
  /** Saved @mention annotations — whitelist for RichText rendering. */
  tags?: Array<{ type: 'user'; id: string; matchToken: string; startChar: number; endChar: number; isBlocked?: boolean; isDeleted?: boolean }>;
  /** Saved #hashtag annotations — whitelist for RichText rendering. */
  hashtagUsages?: Array<{ slug: string; hashtagId: string; startChar: number; endChar: number; isBlocked?: boolean }>;
  /** Reply threading — populated after migration 0057_reply_to_messages.sql is applied. */
  replyToId?: string | null;
  replyToBody?: string | null;
  replyToSenderName?: string | null;
  /** Media fields — null for text-only messages (migration 0152_messages_media.sql). */
  mediaUrl?: string | null;
  mediaType?: 'image' | 'video' | null;
  mediaThumbnailUrl?: string | null;
  mediaDurationSeconds?: number | null;
  /** Local-only upload state for optimistic media messages. */
  uploadState?: 'uploading' | 'failed' | null;
  /** 0–1 upload progress fraction (local only). */
  uploadProgress?: number;
  /**
   * Telegraph §22 travel scam signals, computed server-side for the RECIPIENT
   * and absent on the caller's own messages and on clean ones. The client
   * RENDERS this; it never computes it — the detector must not be tunable by
   * the person it watches.
   */
  safetySignals?: import('../features/telegraph/types/index.ts').MessageSafetySignals | null;
  /**
   * Telegraph §22 "stranger media ... until accepted". The server decides
   * (`domain/telegraph/policies/senderConnectedness.ts`) and fails CLOSED
   * there: an unreadable relationship table reports every sender as
   * unconnected.
   *
   * ABSENT vs FALSE, and why they are not the same here. `false` is a server
   * that looked and says "you have not connected with this person" — shield.
   * `undefined` is a server that does not implement the control at all (an
   * older deployment than this client), and shielding every photo in every
   * thread because the server is old would be a worse failure than not
   * shielding: the control would look broken rather than absent. So call sites
   * shield on an explicit `false` and the ceiling is recorded rather than
   * hidden — on a server without this field the control is OFF.
   */
  senderConnected?: boolean;
  /** True when the relationship could not be established at all. */
  senderConnectednessDegraded?: boolean;
}

export type MsgErrorKind =
  | 'cancelled'
  | 'unauthenticated'
  | 'forbidden'
  | 'not_found'
  | 'invalid_payload'
  | 'db_error'
  | 'network_unreachable'
  | 'config_error' | 'rate_limited' | 'sign_in_unchecked'; // the last: no token could be had, nothing was asked (signInMissing.ts)

import {
  buildOutgoingPayload,
  establishE2ee,
  decryptIncoming,
  joinFromWelcomeIfNeeded,
  E2EE_WELCOME_SUBTYPE,
  type CryptoPort,
} from '../lib/e2ee/threadCrypto.ts';
import { realCryptoPort } from '../lib/e2ee/realPort.ts'; import { isFinalRefusal } from './finalRefusal.ts'; import { mayHaveRun } from './mayHaveRun.ts'; import { CHANGE_ANSWER_MS, READ_ANSWER_MS, answerWithin } from '../lib/answerWithin.ts'; import { UNCONFIRMED_CHANGE } from '../lib/errorCopy.ts'; import { parseRetryAfterSeconds } from '../features/telegraph/lifecycle/readState.ts';

export interface MsgResult<T> {
  ok: boolean;
  data: T | null;
  errorKind?: MsgErrorKind;
  retryable?: boolean;
  message?: string; /** The server's own reason code, when it sent one. */ reason?: string; /** The server said no for good, whatever its code: `message` is its reason. */ refused?: true; /** Seconds the server asked the client to wait (HTTP 429 `Retry-After`); null when it gave none. */ retryAfterSeconds?: number | null; /** The request left the phone and nobody knows whether it was carried out. */ unconfirmed?: true; /** Set by the outbox: the message is still stored here and goes out later. */ held?: boolean;
}

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function freshToken(): Promise<string | null> {
  return freshApiToken();
}

function mapApiError<T>(status: number, body: any, retryAfter?: string | null): MsgResult<T> {
  const code = (body?.error as MsgErrorKind) ?? 'db_error';
  const known: MsgErrorKind[] = ['unauthenticated', 'forbidden', 'not_found', 'invalid_payload', 'db_error', 'rate_limited'];
  return {
    ok: false,
    data: null,
    errorKind: known.includes(code) ? code : 'db_error',
    retryable: status >= 500 || status === 429,
    message: body?.message ?? `API ${status}`, ...(isFinalRefusal(status, body) ? { refused: true as const } : {}), ...(typeof body?.reason === 'string' ? { reason: body.reason } : {}), ...(code === 'rate_limited' ? { retryAfterSeconds: parseRetryAfterSeconds(retryAfter) } : {}),
  };
}

function isNetworkError(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  return e.message.includes('Network request failed') || e.message.includes('fetch');
}

export interface LanguageSettingsScope { userId: string; isCurrent: () => boolean }

async function matchesLanguageScope(scope: LanguageSettingsScope, token: string): Promise<boolean> {
  if (!scope.isCurrent()) return false;
  // Owner binding is apiToken.ts's job (the one sanctioned token-reading site,
  // see getSession.bypassGuard.test.ts); it fails closed on any read error.
  const bound = await isCurrentSessionToken(scope.userId, token);
  return scope.isCurrent() && bound;
}

async function apiGet<T>(path: string, owner?: MessagingOwnerRequest, scope?: LanguageSettingsScope, extraHeaders?: Record<string, string>, signal?: AbortSignal): Promise<MsgResult<T>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: true, data: null };
  const token = owner ? await messagingOwnerToken(owner, { keepWithoutToken: true }) : await freshToken();
  if (!token || (owner && !owner.isCurrent())) return noSignIn(owner, 'loaded', !token);
  if (scope && (!await matchesLanguageScope(scope, token) || !scope.isCurrent())) return { ok: false, data: null, errorKind: 'unauthenticated' }; if (signal?.aborted) return { ok: false, data: null, errorKind: 'cancelled' };
  try {
    const startedAt = Date.now(); const login = owner && captureObservedOwnerSnapshot({ loginOnly: true }); const res = await fetch(`${apiBase()}${path}`, { // §17.4: timed for the bandwidth signal
      ...(signal ? { signal } : {}), headers: { Authorization: `Bearer ${token}`, ...(extraHeaders ?? {}) }, // census-telegraph T431: the §30A.16 capability headers, on the reads that negotiate
    }); const saysNo = () => (res.status === 403 || res.status === 404) && login?.isCurrent() === true; // the server's no to this very login counts, also when Discovery has moved on since. Not a 401: without a token that only says the token ran out
    if (owner && !owner.isCurrent() && !saysNo()) return noSignIn(owner, 'loaded');
    noteTelegraphRequest(res.status >= 500 ? 'server' : 'ok', networkDurationMs(Date.now() - startedAt, res.headers?.get?.('server-timing') ?? null));
    if (!res.ok) {
      const result = mapApiError<T>(res.status, await res.json().catch(() => ({})), res.headers?.get?.('Retry-After') ?? null);
      if (owner && !owner.isCurrent() && !saysNo()) return noSignIn(owner, 'loaded');
      return result;
    }
    const data = await res.json();
    if (owner && !owner.isCurrent()) return noSignIn(owner, 'loaded');
    return { ok: true, data };
  } catch (e) {
    if (owner && !owner.isCurrent()) return noSignIn(owner, 'loaded');
    const noAnswer = isNetworkError(e) || signal?.aborted === true; noteTelegraphRequest(noAnswer ? 'network' : 'server'); if (noAnswer) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : 'Unknown' };
  }
}

/** `leave`: asked in the same step as fetch, so what was ended or cancelled before, also while the token was renewed, never leaves the phone ('cancelled', without `unconfirmed`). */ async function apiPost<T>(path: string, body?: unknown, owner?: MessagingOwnerRequest, method: 'POST' | 'PUT' | 'DELETE' = 'POST', leave?: { signal: AbortSignal; mayLeave: () => boolean }, headers?: Record<string, string>): Promise<MsgResult<T>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const token = owner ? await messagingOwnerToken(owner, { keepWithoutToken: true }) : await freshToken();
  if (!token || (owner && !owner.isCurrent())) return noSignIn(owner, 'changed', !token); if (leave && (leave.signal.aborted || !leave.mayLeave())) return { ok: false, data: null, errorKind: 'cancelled' };
  try {
    const res = await fetch(`${apiBase()}${path}`, {
      method,
      headers: { ...headers, 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body !== undefined ? JSON.stringify(body) : undefined, ...(leave ? { signal: leave.signal } : {}),
    });
    if (owner && !owner.isCurrent()) return noSignIn(owner);
    noteTelegraphRequest(res.status >= 500 ? 'server' : 'ok');
    if (!res.ok) {
      const refusal = await res.json().catch(() => ({})); const result: MsgResult<T> = { ...mapApiError<T>(res.status, refusal, res.headers?.get?.('Retry-After') ?? null), ...(mayHaveRun(res.status, refusal?.error) ? { unconfirmed: true as const } : {}) };
      if (owner && !owner.isCurrent()) return noSignIn(owner);
      return result;
    }
    const data = await res.json();
    if (owner && !owner.isCurrent()) return noSignIn(owner);
    return { ok: true, data };
  } catch (e) {
    if (owner && !owner.isCurrent()) return noSignIn(owner);
    const noAnswer = isNetworkError(e) || leave?.signal.aborted === true; noteTelegraphRequest(noAnswer ? 'network' : 'server'); if (noAnswer) return { ok: false, data: null, errorKind: 'network_unreachable', unconfirmed: true };
    return { ok: false, data: null, errorKind: 'db_error', unconfirmed: true, message: e instanceof Error ? e.message : 'Unknown' };
  }
}

/** Without a `signal` of the caller the change has its own limit (patchInTime). `left` is told in the same step as fetch. */ async function apiPatch<T>(path: string, body: unknown, scope?: LanguageSettingsScope, signal?: AbortSignal, left?: () => void): Promise<MsgResult<T>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' }; if (!signal) return patchInTime<T>(path, body, scope);
  const asker = currentAccountKey(), token = await freshToken();
  if (!token) return noSignIn(undefined, 'changed', true); if (asker !== undefined && currentAccountKey() !== asker) return { ok: false, data: null, errorKind: 'unauthenticated' }; if (scope && (!await matchesLanguageScope(scope, token) || !scope.isCurrent())) return { ok: false, data: null, errorKind: 'unauthenticated' }; if (signal.aborted) return { ok: false, data: null, errorKind: 'cancelled' };
  try {
    left?.(); const res = await fetch(`${apiBase()}${path}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body), signal,
    });
    noteTelegraphRequest(res.status >= 500 ? 'server' : 'ok'); if (!res.ok) { const refusal = await res.json().catch(() => ({})); return { ...mapApiError<T>(res.status, refusal), ...(mayHaveRun(res.status, refusal?.error) ? PERHAPS_CHANGED : {}) }; }
    return { ok: true, data: await res.json() };
  } catch (e) { // it left the phone, so nobody knows whether the change was made
    const noAnswer = isNetworkError(e) || signal.aborted; noteTelegraphRequest(noAnswer ? 'network' : 'server');
    return { ok: false, data: null, errorKind: noAnswer ? 'network_unreachable' : 'db_error', ...PERHAPS_CHANGED };
  }
}

// ── Message settings ──────────────────────────────────────────────────────────

export async function getMyMessageSettings(): Promise<MsgResult<MessageSettings>> {
  return apiGet('/api/me/message-settings');
}

export async function updateMyMessageSettings(
  patch: Partial<Omit<MessageSettings, 'updated_at'>>,
): Promise<MsgResult<MessageSettings>> {
  return apiPatch('/api/me/message-settings', patch);
}

// ── Language settings ─────────────────────────────────────────────────────────

// One request after the other per account, each with its limit: one without an answer must not hold up those behind it.
type LanguageAnswer = MsgResult<LanguageSettings>; const OTHER_LOGIN: LanguageAnswer = { ok: false, data: null, errorKind: 'unauthenticated' }; const languageQueues = new Map<string, Promise<void>>();
/** The one read per account that waits for its turn. Whoever asks again joins it and moves it behind the changes made before. */
const waitingLanguageReads = new Map<string, { askers: LanguageSettingsScope[]; answer: Promise<LanguageAnswer>; settle: (answer: Promise<LanguageAnswer>) => void }>();
function queueLanguageRequest(scope: LanguageSettingsScope, ask: () => Promise<LanguageAnswer> | null, settle: (answer: Promise<LanguageAnswer>) => void): void {
  const turn = (languageQueues.get(scope.userId) ?? Promise.resolve()).then(async () => { const answer = ask(); if (answer) { settle(answer); await answer; } }).catch(() => {});
  languageQueues.set(scope.userId, turn); void turn.then(() => { if (languageQueues.get(scope.userId) === turn) languageQueues.delete(scope.userId); });
}
export async function getMyLanguageSettings(scope?: LanguageSettingsScope): Promise<LanguageAnswer> {
  const ask = (asker?: LanguageSettingsScope) => answerWithin<LanguageAnswer, LanguageAnswer>(READ_ANSWER_MS, signal => apiGet('/api/me/language-settings', undefined, asker, undefined, signal), { ok: false, data: null, errorKind: 'network_unreachable' });
  if (!scope) return ask();
  let settle!: (answer: Promise<LanguageAnswer>) => void;
  const read = waitingLanguageReads.get(scope.userId) ?? { askers: [], answer: new Promise<LanguageAnswer>(resolve => { settle = resolve; }), settle };
  const askers = read.askers = [...read.askers, scope], isCurrent = () => askers.some(asker => asker.isCurrent());
  waitingLanguageReads.set(scope.userId, read);
  queueLanguageRequest(scope, () => { if (read.askers !== askers) return null; waitingLanguageReads.delete(scope.userId); return isCurrent() ? ask({ userId: scope.userId, isCurrent }) : Promise.resolve(OTHER_LOGIN); }, read.settle);
  return read.answer.then(answer => (scope.isCurrent() ? answer : OTHER_LOGIN));
}
export async function updateMyLanguageSettings(patch: Partial<Omit<LanguageSettings, 'translation_updated_at'>>, scope?: LanguageSettingsScope): Promise<LanguageAnswer> {
  const late: LanguageAnswer = { ok: false, data: null, errorKind: 'network_unreachable', unconfirmed: true, message: UNCONFIRMED_CHANGE };
  const ask = () => answerWithin<LanguageAnswer, LanguageAnswer>(CHANGE_ANSWER_MS, signal => apiPatch('/api/me/language-settings', patch, scope, signal), late);
  if (!scope) return ask();
  return new Promise<LanguageAnswer>(resolve => queueLanguageRequest(scope, () => (scope.isCurrent() ? ask() : Promise.resolve(OTHER_LOGIN)), resolve)).then(answer => (scope.isCurrent() ? answer : OTHER_LOGIN));
}

// ── Permission check ──────────────────────────────────────────────────────────

export async function getMessagePermission(
  userId: string,
): Promise<MsgResult<MessagePermissionResult>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return noSignIn(null, 'loaded');
  return apiGet(`/api/users/${encodeURIComponent(userId)}/message-permission`, owner);
}

// ── Message requests ──────────────────────────────────────────────────────────

export async function sendMessageRequest(
  userId: string,
  previewText?: string,
): Promise<MsgResult<{ requestId: string; status: string }>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return noSignIn(null, 'sent');
  return apiPost(`/api/users/${encodeURIComponent(userId)}/message-request`, previewText ? { previewText } : undefined, owner);
}

export async function getIncomingMessageRequests(): Promise<MsgResult<{ requests: MessageRequest[] }>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return noSignIn(null, 'loaded');
  return apiGet('/api/me/message-requests', owner);
}

export async function getOutgoingRequestStatus(
  userId: string,
): Promise<MsgResult<{ pending: boolean; requestId: string | null }>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return noSignIn(null, 'loaded');
  return deadlineRequest(`/api/users/${encodeURIComponent(userId)}/outgoing-request`, owner, 'GET');
}

type RequestReceipt = { requestId: string; status: string };
async function respondToRequest<T extends RequestReceipt>(id: string, action: 'accept' | 'decline' | 'cancel'): Promise<MsgResult<T>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return noSignIn(null, 'changed');
  const path = `/api/message-requests/${encodeURIComponent(id)}/${action}`;
  return action === 'cancel' ? deadlineRequest(path, owner, 'POST') : apiPost(path, undefined, owner);
}

export function acceptMessageRequest(requestId: string) {
  return respondToRequest<RequestReceipt & { threadId: string; /** it had been accepted before, on this phone or another one */ alreadyAccepted?: boolean }>(requestId, 'accept');
}

export function declineMessageRequest(requestId: string) {
  return respondToRequest<RequestReceipt>(requestId, 'decline');
}

export function cancelMessageRequest(requestId: string) {
  return respondToRequest<RequestReceipt>(requestId, 'cancel');
}

// ── Threads ───────────────────────────────────────────────────────────────────

export async function getMyThreads(owner?: MessagingOwnerRequest): Promise<MsgResult<{ threads: ThreadSummary[]; /** names what the server could not check: conversations are missing in `threads` */ degraded?: string[] }>> {
  const reader = owner ?? captureMessagingOwnerRequest();
  if (!reader?.isCurrent()) return noSignIn(reader, 'loaded');
  const result = await apiGet<{ threads: ThreadSummary[]; degraded?: string[] }>('/api/me/threads', reader, undefined, telegraphIndexHeaders());
  if (result.ok && !reader.isCurrent()) return noSignIn(reader, 'loaded');
  if (!result.ok || !result.data?.threads) return result;
  return { ...result, data: { ...result.data, threads: result.data.threads.map(safeInboxRow) } };
}

export async function getUnreadCounts(owner = captureMessagingOwnerRequest(), signal?: AbortSignal): Promise<MsgResult<{ messages: number; notifications: number; meetups: number; newHighlights: number; /** buckets the server could NOT count — their numbers are placeholders */ degraded?: Array<'messages' | 'notifications' | 'meetups' | 'newHighlights'> }>> {
  return owner ? deadlineRequest('/api/me/unread-counts', owner, 'GET', { signal, rejectDenied: true }) : noSignIn(null, 'loaded');
}

export async function markNotificationsRead(owner?: MessagingOwnerRequest): Promise<MsgResult<{ ok: boolean; viewedAt: string }>> {
  return apiPost('/api/me/messaging/inbox-viewed', undefined, owner);
}

export async function markHighlightsViewed(): Promise<MsgResult<{ ok: boolean; viewedAt: string }>> {
  return apiPost('/api/me/highlights/mark-viewed');
}

export async function markThreadRead(
  threadId: string,
): Promise<MsgResult<{ ok: boolean; threadId: string; lastReadAt: string }>> {
  return apiPost(`/api/threads/${threadId}/read`);
}

// ── Group chat ────────────────────────────────────────────────────────────────

/**
 * Get (or create) the group chat thread for a trip.
 * The caller must be an accepted trip member (owner or member role).
 */
export async function openTripChat(
  tripId: string,
): Promise<MsgResult<GroupChatResult>> {
  return apiGet(`/api/trips/${tripId}/chat`, undefined, undefined, telegraphReadHeaders('group_chat'));
}

export async function openCircleChat(
  circleOwnerId: string,
): Promise<MsgResult<GroupChatResult>> {
  return apiGet(`/api/circles/${circleOwnerId}/chat`, undefined, undefined, telegraphReadHeaders('group_chat'));
}

export async function getTripChat(
  tripId: string,
): Promise<MsgResult<{ thread: GroupThread; messages: Message[] }>> {
  return apiGet(`/api/trips/${tripId}/chat`, undefined, undefined, telegraphReadHeaders('group_chat'));
}

export async function getCircleChat(
  circleOwnerId: string,
): Promise<MsgResult<{ thread: GroupThread; messages: Message[] }>> {
  return apiGet(`/api/circles/${circleOwnerId}/chat`, undefined, undefined, telegraphReadHeaders('group_chat'));
}

export async function syncTripChat(
  tripId: string,
): Promise<MsgResult<{ status: string; threadId: string }>> {
  return apiPost(`/api/trips/${tripId}/chat/sync`);
}

export async function syncCircleChat(
  circleOwnerId: string,
): Promise<MsgResult<{ status: string; threadId: string }>> {
  return apiPost(`/api/circles/${circleOwnerId}/chat/sync`);
}


// ── Messages ──────────────────────────────────────────────────────────────────

export async function getThreadMessages(
  threadId: string,
  before?: string, surface: TelegraphReadSurface = 'conversation', beforeSequence?: number | null, // T431: the screen that draws this page decides what the client can render
): Promise<MsgResult<{ messages: Message[]; historyRevision?: string; threadId: string }>> {
  // T233: `withSequence=1` asks the server to label each message with its conversation sequence (the resume
  // cursor). A server without the capability ignores it and answers exactly as before.
  const owner = captureMessagingOwnerRequest();
  if (!owner?.isCurrent()) return noSignIn(owner, 'loaded');
  const qs = (before ? `?before=${encodeURIComponent(before)}&withSequence=1` : '?withSequence=1') + (Number.isSafeInteger(beforeSequence) && beforeSequence! >= 0 ? `&beforeSequence=${beforeSequence}` : '');
  const res = await apiGet<{ messages: Message[]; historyRevision?: string; threadId: string }>(
    `/api/threads/${encodeURIComponent(threadId)}/messages${qs}`, owner, undefined, telegraphReadHeaders(surface),
  );
  if (!res.ok || !res.data?.messages) return res;

  try {
    return { ...res, data: { ...res.data, messages: await hydrateMessages(threadId, res.data.messages, owner) } };
  } catch (error) {
    if (!owner.isCurrent()) return noSignIn(owner, 'loaded');
    throw error;
  }
}

/**
 * Telegraph §17.2 reconnect resume (census-telegraph T233): the messages after
 * the device's last acknowledged sequence, oldest first, with the server's
 * `resume` block (absent when the server does not have the capability on).
 */
export async function resumeThreadMessages(
  threadId: string,
  afterSequence: number,
): Promise<MsgResult<{ messages: Message[]; historyRevision?: string; threadId: string; resume?: { afterSequence: number; nextSequence: number; hasMore: boolean } }>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner?.isCurrent()) return noSignIn(owner, 'loaded');
  const res = await apiGet<{ messages: Message[]; historyRevision?: string; threadId: string; resume?: { afterSequence: number; nextSequence: number; hasMore: boolean } }>(
    `/api/threads/${encodeURIComponent(threadId)}/messages?afterSequence=${encodeURIComponent(String(afterSequence))}`, owner, undefined, telegraphReadHeaders('conversation'), // resume is the conversation screen's (useMessaging)
  );
  if (!res.ok || !res.data?.messages) return res;
  try {
    return { ...res, data: { ...res.data, messages: await hydrateMessages(threadId, res.data.messages, owner) } };
  } catch (error) {
    if (!owner.isCurrent()) return noSignIn(owner, 'loaded');
    throw error;
  }
}

/**
 * Turn what the server returned into what the UI renders.
 *
 * Joining from the Welcome comes FIRST: on the recipient's very first fetch the
 * group does not exist yet, and decrypting before joining would mark every
 * message unreadable. Both steps are no-ops on plaintext threads, so the
 * non-E2EE path is unchanged.
 *
 * A message this device cannot read is returned with `e2eeFailed: true` and a
 * null body rather than dropped. A silent gap in a conversation reads as
 * "nothing was said", which is a worse lie than "this message could not be
 * decrypted".
 */
async function hydrateMessages(threadId: string, messages: Message[], owner: MessagingOwnerRequest): Promise<Message[]> {
  assertMessagingOwnerRequest(owner);
  const port = ownerCryptoPort(owner);
  messages = messages.map(safeHistoryRow);
  for (const message of messages) if (message.deleted && port.isNative()) {
    try { await port.reconcileMessage?.(threadId, message.id, message.ciphertext ?? null, true); }
    catch { assertMessagingOwnerRequest(owner); }
  }
  const anyCiphertext = messages.some((m) => !!(m as { ciphertext?: string | null }).ciphertext);
  const anyWelcome = messages.some(
    (m) => m.msgType === 'system' && m.subtype === E2EE_WELCOME_SUBTYPE,
  );
  if (!anyCiphertext && !anyWelcome) return messages;

  try { await joinFromWelcomeIfNeeded(port, threadId, messages as never); }
  catch { assertMessagingOwnerRequest(owner); /* Missing native storage/keys must show unreadable rows, never protocol bytes. */ }

  const out: Message[] = [];
  for (const m of messages) {
    // The Welcome is protocol plumbing. Users should not see a wall of base64.
    if (m.msgType === 'system' && m.subtype === E2EE_WELCOME_SUBTYPE) continue;

    assertMessagingOwnerRequest(owner);
    if (m.deleted) { out.push({ ...m, body: '', displayBody: '', originalBody: '', e2eeFailed: false }); continue; }
    const cipher = (m as { ciphertext?: string | null }).ciphertext;
    if (!cipher) { out.push(m); continue; }

    try { if (port.isNative()) await port.reconcileMessage?.(threadId, m.id, cipher, false); }
    catch {
      assertMessagingOwnerRequest(owner);
      out.push({ ...m, body: '', displayBody: '', originalBody: '', e2eeFailed: true }); continue;
    }
    const d = await decryptIncoming(port, threadId, {
      id: m.id,
      body: m.body ?? null,
      ciphertext: cipher,
      msgType: m.msgType ?? null,
      subtype: m.subtype ?? null,
    });
    assertMessagingOwnerRequest(owner);
    out.push({ ...m, body: d.body ?? '', displayBody: d.body ?? '', originalBody: d.body ?? '', e2eeFailed: d.failed } as Message);
  }
  return out;
}

function ownerCryptoPort(owner: MessagingOwnerRequest): CryptoPort {
  const assertCurrent = () => assertMessagingOwnerRequest(owner);
  const guarded = async <Result>(operation: () => Promise<Result>): Promise<Result> => {
    assertCurrent();
    const result = await operation();
    assertCurrent();
    return result;
  };
  return {
    ...realCryptoPort,
    isNative: () => { assertCurrent(); return realCryptoPort.isNative(); },
    reconcileMessage: (threadId, messageId, ciphertext, deleted) => guarded(() => realCryptoPort.reconcileMessage(threadId, messageId, ciphertext, deleted, owner)),
    hasGroupSession: (threadId) => guarded(() => realCryptoPort.hasGroupSession(threadId, owner)),
    encryptForThread: (threadId, body) => guarded(() => realCryptoPort.encryptForThread(threadId, body, assertCurrent, owner)),
    initGroupAsInitiator: (threadId, userId, keyPackage) => guarded(() => realCryptoPort.initGroupAsInitiator(threadId, userId, keyPackage, assertCurrent, owner)),
    decryptFromThread: (threadId, ciphertext) => guarded(() => realCryptoPort.decryptFromThread(threadId, ciphertext, assertCurrent, owner)),
    initGroupAsRecipient: (threadId, welcome, pending) => guarded(() => realCryptoPort.initGroupAsRecipient(threadId, welcome, pending, assertCurrent, owner)),
    getDeviceSigningKeys: () => guarded(() => realCryptoPort.getDeviceSigningKeys(owner)),
    getPendingKeyPackageState: () => guarded(() => realCryptoPort.getPendingKeyPackageState(owner)),
    getPendingKeyPackageStates: () => guarded(() => realCryptoPort.getPendingKeyPackageStates(owner)),
    setPendingKeyPackageState: (state) => guarded(() => realCryptoPort.setPendingKeyPackageState(state, owner)),
    clearPendingKeyPackageState: (usedState) => guarded(() => realCryptoPort.clearPendingKeyPackageState(usedState, owner)),
  };
}

export async function sendMessage(
  threadId: string,
  body: string,
  opts?: {
    msgType?: string;
    subtype?: string;
    clientId?: string;
    replyToId?: string;
    /**
     * True for threads with `is_e2ee`. When set, the body is encrypted and the
     * request carries `ciphertext` with NO `body`.
     *
     * If encryption cannot happen this THROWS E2eeSendBlockedError rather than
     * posting plaintext. That is deliberate and is the whole contract: a
     * message that quietly goes out in the clear on a thread the user has been
     * shown a lock on is worse than a visible failure. Callers must surface the
     * error; they must not catch it and retry without the flag.
     */
    isE2ee?: boolean;
  },
  request?: MessagingOwnerRequest,
): Promise<MsgResult<Message>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const owner = request ?? captureMessagingOwnerRequest();
  if (!owner?.isCurrent()) return noSignIn(owner, 'sent');
  const { isE2ee, ...rest } = opts ?? {};
  if (isE2ee && !ownerCryptoPort(owner).isNative()) await buildOutgoingPayload(ownerCryptoPort(owner), threadId, body, true);
  const clientId = rest.clientId ?? `c_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  let result;
  try { result = await messageOutbox.submit(owner, {
    clientId, threadId,
    display: { body, msgType: rest.msgType ?? 'text', subtype: rest.subtype ?? null, replyToId: rest.replyToId ?? null, isE2ee: isE2ee === true },
  }, async () => {
    // Encryption runs once, before the durable write. Every retry reuses these
    // exact bytes and this idempotency key, including after an app restart.
    const payload = await buildOutgoingPayload(ownerCryptoPort(owner), threadId, body, isE2ee === true);
    assertMessagingOwnerRequest(owner);
    return { ...payload, ...rest, clientId, idempotencyKey: clientId };
  }, (entry, signal) => postOutboxEntry(entry, owner, signal)); }
  catch (error) { if (!owner.isCurrent()) return { ok: false, data: null, errorKind: 'unauthenticated' }; throw error; }
  return result as MsgResult<Message>;

}

/**
 * Consume one of a peer's published MLS KeyPackages. One-shot: the server
 * deletes it. A `no_key_package` error means the peer has no device keys
 * registered, or their pool is empty — both are visible negotiation failures,
 * never a reason to fall back to plaintext.
 */
export async function consumePeerKeyPackage(
  userId: string,
  owner?: MessagingOwnerRequest,
): Promise<MsgResult<{ keyPackageB64: string; deviceId: string }>> {
  return apiGet(`/api/users/${encodeURIComponent(userId)}/key-packages/consume`, owner);
}

/**
 * Publish KeyPackages to this device's pool so others can start E2EE threads.
 */
export async function publishKeyPackages(
  deviceId: string,
  keyPackages: string[],
): Promise<MsgResult<{ ok: boolean }>> {
  return apiPost(`/api/me/devices/${encodeURIComponent(deviceId)}/key-packages`, { keyPackages });
}

/**
 * Mark a 1:1 thread end-to-end encrypted.
 *
 * The server refuses unless the Welcome is already in the thread, so calling
 * this too early fails loudly instead of stranding a thread nobody can read.
 */
export async function markThreadE2ee(threadId: string, owner?: MessagingOwnerRequest): Promise<MsgResult<{ ok: boolean }>> {
  return apiPost(`/api/threads/${threadId}/e2ee`, {}, owner);
}

export async function saveMessage(
  threadId: string,
  messageId: string,
): Promise<MsgResult<{ ok: boolean; savedAt: string }>> {
  return apiPost<{ ok: boolean; savedAt: string; reason?: string }>(`/api/threads/${threadId}/messages/${messageId}/save`, {}).then(saveOutcome);
}

/**
 * Relay a transient typing indicator to the other thread members. Best-effort —
 * a failed call is silently ignored (typing is non-critical presence).
 */
export async function sendTyping(
  threadId: string,
  typing: boolean,
  viewerId?: string | null,
): Promise<void> {
  const owner = captureMessagingOwnerRequest();
  if (!owner || (viewerId !== undefined && owner.ownerId !== viewerId)) return;
  await fetchOwnedApi(`/api/threads/${encodeURIComponent(threadId)}/typing`, { owner, method: 'POST', body: { typing } }).catch(() => undefined);
}

export async function muteThread(
  threadId: string,
  muted: boolean,
): Promise<MsgResult<{ ok: boolean; muted: boolean }>> {
  return apiPatch(`/api/threads/${threadId}/mute`, { muted });
}

export async function leaveThread(
  threadId: string,
): Promise<MsgResult<{ ok: boolean }>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return noSignIn(null, 'changed');
  const result = await apiPost<{ ok: boolean }>(`/api/threads/${encodeURIComponent(threadId)}/leave`, undefined, owner);
  if (result.ok && result.data?.ok !== true) return { ok: false, data: null, errorKind: 'db_error', unconfirmed: true };
  if (result.ok) await forgetSavedThread(owner.ownerId, threadId); return result; // also "delete for me": nothing of it stays readable offline
}

export async function sendDiscoveryCard(
  threadId: string,
  payload: {
    sourceId: string;
    sourceType: string;
    title: string;
    category: string;
    city: string;
    blurb?: string;
    imageUrl?: string;
    priceLevel?: string;
    caption?: string;
  },
): Promise<MsgResult<Message>> {
  return sendMessage(threadId, JSON.stringify(payload), { msgType: 'system', subtype: 'discovery_card' });
}

export async function retryTranslation(
  messageId: string,
  viewerId: string,
): Promise<MsgResult<{ status: string; messageId: string }>> {
  const owner = captureMessagingOwnerRequest(); if (!owner) return noSignIn(null, 'changed');
  if (!owner.isCurrent() || owner.ownerId !== viewerId) {
    return { ok: false, data: null, errorKind: 'unauthenticated' };
  }
  return apiPost(`/api/messages/${encodeURIComponent(messageId)}/translate/retry`, undefined, owner);
}

export async function editMessage(
  messageId: string,
  body: string,
): Promise<MsgResult<{ id: string; threadId: string; body: string; editedAt: string }>> {
  return apiPatch(`/api/messages/${messageId}`, { body });
}

export async function reportThread(
  threadId: string,
  reason: string,
): Promise<MsgResult<{ ok: boolean }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const token = await freshToken();
  if (!token) return noSignIn(undefined, 'sent', true);
  try {
    const res = await fetch(`${apiBase()}/api/threads/${threadId}/report`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
    if (!res.ok) return mapApiError(res.status, await res.json().catch(() => ({})));
    return { ok: true, data: await res.json() };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : 'Unknown' };
  }
}

export async function reportMessage(
  messageId: string,
  reason: string, reasonCode?: MessageReportReasonCode,
): Promise<MsgResult<{ ok: boolean }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const token = await freshToken();
  if (!token) return noSignIn(undefined, 'sent', true);
  try {
    const res = await fetch(`${apiBase()}/api/messages/${messageId}/report`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(reasonCode ? { reason, reason_code: reasonCode } : { reason }),
    });
    if (!res.ok) return mapApiError(res.status, await res.json().catch(() => ({})));
    return { ok: true, data: await res.json() };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : 'Unknown' };
  }
}

/**
 * Get (or create) a direct Telegraph thread with another user.
 * Uses POST /api/users/:userId/open-thread — permission-engine gated.
 * Returns { threadId, created } on success.
 */
export async function openDirectThread(
  userId: string, asked: MessagingOwnerRequest | null = captureMessagingOwnerRequest(), // whose wish this is; a caller that outlives a mute passes its login
): Promise<MsgResult<{ threadId: string; created: boolean }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const owner = captureMessagingLogin(); // from here on a mute elsewhere ends nothing: a chat the server just made would stay unencrypted for good
  if (!owner || !asked) return noSignIn(owner, 'changed');
  const token = await messagingOwnerToken(owner, { keepWithoutToken: true });
  if (!token || !owner.isCurrent() || !asked.isCurrent()) return noSignIn(owner, 'changed', !token);
  try {
    const res = await fetch(`${apiBase()}/api/users/${encodeURIComponent(userId)}/open-thread`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    });
    if (!owner.isCurrent()) return { ok: false, data: null, errorKind: 'unauthenticated' };
    const body = await res.json().catch(() => ({}));
    if (!owner.isCurrent()) return { ok: false, data: null, errorKind: 'unauthenticated' };
    if (!res.ok) return mapApiError(res.status, body);

    // E2EE negotiation lives HERE rather than at each screen, because
    // openDirectThread is the one funnel every 1:1 entry point goes through —
    // ShareSheet, DiscoveryShareSheet, MapEntityPreviewCard, CircleMemberRow and
    // anything added later. Putting it at call sites means the next one forgets.
    //
    // Gated on `created`: NEW threads only. Existing threads are never migrated,
    // and that is enforced by the flag the server already returns rather than by
    // anyone remembering the rule.
    //
    // Awaited, not fire-and-forget: if it returned first, a user could send a
    // plaintext message into a thread that was about to become encrypted.
    // Negotiation failure leaves the thread plaintext and perfectly usable.
    if (body?.created === true && typeof body?.threadId === 'string') {
      try {
        await negotiateE2eeForNewThread(body.threadId, userId, owner);
      } catch {
        // Never block opening a conversation on encryption setup.
      }
    }

    if (!owner.isCurrent()) return { ok: false, data: null, errorKind: 'unauthenticated' };
    return { ok: true, data: body };
  } catch (e) {
    if (!owner.isCurrent()) return { ok: false, data: null, errorKind: 'unauthenticated' };
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : 'Unknown' };
  }
}

/**
 * Run MLS negotiation for a freshly created 1:1 thread.
 *
 * Deps are constructed here, where the network functions live, so
 * lib/e2ee/threadCrypto.ts stays import-free and testable and there is no
 * messaging <-> e2ee import cycle.
 */
async function negotiateE2eeForNewThread(threadId: string, peerUserId: string, owner: MessagingOwnerRequest): Promise<void> {
  assertMessagingOwnerRequest(owner);
  await establishE2ee(ownerCryptoPort(owner), threadId, owner.ownerId, peerUserId, {
    consumeKeyPackage: async (peer) => {
      const r = await consumePeerKeyPackage(peer, owner);
      return r.ok && r.data?.keyPackageB64 ? r.data.keyPackageB64 : null;
    },
    // Plaintext system message, sent while the thread is still plaintext —
    // the server would reject it after is_e2ee is set, which is why the order
    // is what it is.
    sendWelcome: async (tid, welcomeB64) => {
      const r = await sendMessage(tid, welcomeB64, {
        msgType: 'system',
        subtype: E2EE_WELCOME_SUBTYPE,
      }, owner);
      return r.ok;
    },
    markThreadE2ee: async (tid) => (await markThreadE2ee(tid, owner)).ok,
  });
}

// ── Media messages ────────────────────────────────────────────────────────────

/**
 * Create a media message in a thread.
 * The caller must first upload the media via uploadMedia() and pass back the result URL.
 * This route creates the message row with the media fields.
 */
export async function sendMediaMessage(
  threadId: string,
  opts: {
    mediaUrl: string;
    mediaType: 'image' | 'video';
    thumbnailUrl?: string | null;
    durationSeconds?: number | null;
    body?: string;
    /** The same for every try of one chosen file: the server answers a repetition with the first message. */ clientId?: string;
  }, /** Asked right before the request leaves the phone. */ mayLeave: () => boolean = () => true,
): Promise<MsgResult<Message>> { let left = false; const sent = await answerWithin<MsgResult<Message>, null>(CHANGE_ANSWER_MS, (signal) => apiPost(`/api/threads/${threadId}/media`, opts, undefined, 'POST', { signal, mayLeave: () => mayLeave() && (left = true) }), null);
  return sent ?? { ok: false, data: null, errorKind: 'network_unreachable', ...(left ? { unconfirmed: true as const } : {}) }; // the time is up: what left may still arrive, and what did not leave never will
}

export async function deleteMessage(
  messageId: string,
): Promise<MsgResult<{ id: string; deleted: boolean }>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, errorKind: 'config_error' };
  const token = await freshToken();
  if (!token) return noSignIn(undefined, 'changed', true);
  try {
    const res = await fetch(`${apiBase()}/api/messages/${messageId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return mapApiError(res.status, await res.json().catch(() => ({})));
    return { ok: true, data: await res.json() };
  } catch (e) {
    if (isNetworkError(e)) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : 'Unknown' };
  }
}

// ── WP-08 (lane tm-telegraph): saved messages, the canonical edit route, edit
// history ──────────────────────────────────────────────────────────────────────
//
// These four calls do NOT go through apiGet/apiPatch above, for one reason:
// apiGet answers `{ ok: true, data: null }` on an unconfigured build, and a
// screen that reads that as "you have no saved messages" or "this message was
// never edited" is showing a failed read as an empty one (DV-83). Here every
// non-success is `ok: false` and carries the server's own error `code`, so a
// caller can tell a retryable `degraded_unavailable` from a refusal.

export interface SavedMessageItem {
  messageId: string;
  threadId: string;
  senderId: string | null;
  /** Null for an end-to-end encrypted message: the server never held its text. */
  body: string | null;
  createdAt: string;
  savedAt: string;
  msgType: string;
  subtype: string | null;
  mediaUrl: string | null;
  mediaType: string | null;
  mediaThumbnailUrl: string | null;
}

export interface MessageEditVersion {
  version: number;
  previousBody: string | null;
  editorId: string | null;
  editedAt: string | null;
}

export interface MessageEditHistory {
  messageId: string;
  threadId: string;
  senderId: string | null;
  currentBody: string | null;
  editedAt: string | null;
  /** Newest first. Version N is the body the message had BEFORE edit N. */
  versions: MessageEditVersion[];
}

export interface ThreadMessageEdit {
  id: string;
  threadId: string;
  body: string;
  editedAt: string;
  /** `recorded: false` means the edit landed but no earlier version was kept. */
  versionHistory?: { recorded: boolean; version: number | null; reason?: string };
}

export interface TelegraphCallResult<T> {
  ok: boolean;
  data: T | null;
  /** The server's error code (`forbidden`, `not_found`, `degraded_unavailable`, `e2ee_thread`, …) or a client-side one. */
  code?: string;
  message?: string;
}

async function telegraphCall<T>(method: 'GET' | 'PATCH' | 'DELETE', path: string, body?: object): Promise<TelegraphCallResult<T>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, data: null, code: 'config_error' };
  const owner = captureMessagingOwnerRequest();
  if (!owner) return unsignedCall(null, method);
  try {
    const res = await fetchOwnedApi(path, {owner,method,body,headers:method === 'GET' ? telegraphIndexHeaders() : {}});
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      return {
        ok: false,
        data: null,
        code: typeof json?.error === 'string' ? json.error : `http_${res.status}`,
        message: typeof json?.message === 'string' ? json.message : undefined,
      };
    }
    if (json === null) return { ok: false, data: null, code: 'bad_response' };
    return { ok: true, data: json as T };
  } catch (e) {
    if (!owner.isCurrent() || signInMissing(e)) return unsignedCall(owner, method, e); return { ok: false, data: null, code: isNetworkError(e) ? 'network_unreachable' : 'db_error' };
  }
}

/** GET /api/me/saved-messages — every item re-authorized by the server at read time. */
export async function getSavedMessages(limit = 100): Promise<TelegraphCallResult<{ saved: SavedMessageItem[]; /** some saves could not be checked and are missing */ incomplete?: true }>> {
  const r = await telegraphCall<{ saved?: SavedMessageItem[]; degraded?: string[] }>('GET', `/api/me/saved-messages?limit=${limit}`);
  if (!r.ok || !r.data) return { ...r, data: null };
  if (!Array.isArray(r.data.saved)) return { ok: false, data: null, code: 'bad_response' };
  return { ok: true, data: { saved: r.data.saved, ...(r.data.degraded?.length ? { incomplete: true as const } : {}) } };
}

/** DELETE /api/me/saved-messages/:messageId — idempotent: `not_saved` is success. */
export async function unsaveSavedMessage(messageId: string): Promise<TelegraphCallResult<{ status: 'unsaved' | 'not_saved' }>> {
  return telegraphCall('DELETE', `/api/me/saved-messages/${encodeURIComponent(messageId)}`);
}

/**
 * PATCH /api/threads/:threadId/messages/:messageId — THE canonical edit route.
 * It records the previous body in `message_edits` before overwriting, publishes
 * `message.updated`, re-checks active membership, and refuses on an end-to-end
 * encrypted thread. `PATCH /api/messages/:id` (groupChat.ts) does none of the
 * history half and is no longer called by this client.
 */
export async function editThreadMessage(threadId: string, messageId: string, body: string): Promise<TelegraphCallResult<ThreadMessageEdit>> {
  return telegraphCall('PATCH', `/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}`, { body });
}

/** GET /api/threads/:threadId/messages/:messageId/edits — re-authorized at read time; 503 is NOT "never edited". */
export async function getMessageEditHistory(threadId: string, messageId: string): Promise<TelegraphCallResult<MessageEditHistory>> {
  const r = await telegraphCall<MessageEditHistory>('GET', `/api/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/edits`);
  if (r.ok && r.data && !Array.isArray(r.data.versions)) return { ok: false, data: null, code: 'bad_response' };
  return r;
}

// ── WP-08 (lane tm-telegraph): report reasons, and an honest save ─────────────

/**
 * The server's report vocabulary (artifacts/api-server/src/lib/reportReasons.ts
 * REPORT_REASON_CODES). `POST /api/messages/:id/report` refuses anything else,
 * and computes severity from it — harassment, hate speech and violence queue
 * first.
 */
export type MessageReportReasonCode =
  | 'harassment' | 'spam' | 'hate_speech' | 'violence'
  | 'impersonation' | 'nudity' | 'misinformation' | 'other';

export const MESSAGE_REPORT_REASONS: ReadonlyArray<{ code: MessageReportReasonCode; label: string }> = [
  { code: 'harassment', label: 'Harassment or bullying' },
  { code: 'spam', label: 'Spam or scam' },
  { code: 'hate_speech', label: 'Hate speech' },
  { code: 'violence', label: 'Violence or threats' },
  { code: 'impersonation', label: 'Impersonation' },
  { code: 'nudity', label: 'Nudity or sexual content' },
  { code: 'misinformation', label: 'Misinformation' },
  { code: 'other', label: 'Something else' },
];

/**
 * The save route answers HTTP 200 `{ ok: false, reason: 'unavailable' }` when
 * the write itself failed (routes/messaging.ts, the `saved_messages` upsert
 * branch). `apiPost` only looks at the status, so that answer used to reach the
 * screen as `ok: true` and the person was told "Saved" about a save that did
 * not happen. A body that says it failed is a failure.
 */
function saveOutcome(r: MsgResult<{ ok: boolean; savedAt: string; reason?: string }>): MsgResult<{ ok: boolean; savedAt: string }> {
  if (r.ok && r.data && r.data.ok === false) {
    return { ok: false, data: null, errorKind: 'db_error', message: 'Saving is unavailable right now. Nothing was saved. Please try again later.' };
  }
  return r;
}

// Conversation management always binds both the request and its answer to the
// session that opened the flow. Server gates are authoritative for every action.
export interface ThreadControls {
  slowModeSeconds: number;
  postingPolicy: 'everyone' | 'hosts_only';
  mediaPolicy: 'everyone' | 'hosts_only';
  linkPolicy: 'everyone' | 'hosts_only';
}
export interface ThreadControlState {
  threadId: string;
  controls: ThreadControls;
  isHost: boolean;
  mutedUntil: string | null;
}
export type MessageContentCapability = 'ALLOW' | 'NO_FORWARD' | 'SOURCE_POLICY' | 'EXPIRES_WITH_SOURCE';
export type CarryForwardSelection = { kind: 'PLAN' | 'PLACE'; objectId: string };
const threadPath = (id: string) => `/api/threads/${encodeURIComponent(id)}`;

export function getThreadControls(threadId: string, owner: MessagingOwnerRequest): Promise<MsgResult<ThreadControlState>> {
  return apiGet(`${threadPath(threadId)}/controls`, owner);
}
export function updateThreadControls(threadId: string, controls: Partial<ThreadControls>, owner: MessagingOwnerRequest): Promise<MsgResult<{ controls: ThreadControls }>> {
  return apiPost(`${threadPath(threadId)}/controls`, controls, owner, 'PUT');
}
export function formConversationGroup(threadId: string, { requestId, ...input }: { userIds: string[]; title?: string; carryForward?: CarryForwardSelection[]; /** the same for every try of one form: it makes one group. Sent as a header, because an older server refuses an unknown field and passes over a header */ requestId?: string }, owner: MessagingOwnerRequest): Promise<MsgResult<{ threadId: string; threadType: 'group'; historyFrom: 'formation'; memberUserIds: string[] }>> {
  return apiPost(`${threadPath(threadId)}/add-people`, input, owner, 'POST', undefined, requestId ? { 'Idempotency-Key': requestId } : undefined);
}
export function forwardThreadMessage(targetThreadId: string, sourceMessageId: string, owner: MessagingOwnerRequest, requestId?: string): Promise<MsgResult<{ id: string; threadId: string }>> {
  return apiPost(`${threadPath(targetThreadId)}/forward`, { sourceMessageId, ...(requestId ? { requestId } : {}) }, owner);
}
export function updateMessageContentCapability(threadId: string, messageId: string, capability: MessageContentCapability, owner: MessagingOwnerRequest): Promise<MsgResult<{ messageId: string; capability: MessageContentCapability }>> {
  return apiPost(`${threadPath(threadId)}/messages/${encodeURIComponent(messageId)}/content-capability`, { capability }, owner, 'PUT');
}
export function moderateThreadMember(threadId: string, userId: string, action: 'mute' | 'unmute' | 'remove', owner: MessagingOwnerRequest, minutes?: number): Promise<MsgResult<{ userId: string; mutedUntil?: string | null; removedAt?: string }>> {
  const verb = action === 'unmute' ? 'mute' : action;
  return apiPost(`${threadPath(threadId)}/moderation/${encodeURIComponent(userId)}/${verb}`, action === 'mute' ? { minutes: minutes ?? null } : undefined, owner, action === 'unmute' ? 'DELETE' : 'POST');
}


export async function postOutboxEntry(entry: OutboxEntry, owner: MessagingOwnerRequest, signal?: AbortSignal): Promise<MsgResult<Message> & { notSent?: true }> {
  try { const { replyToBody: _quote, replyToSenderName: _quoted, ...body } = entry.payload; // what a reply quotes is drawn on this phone alone: an encrypted chat's words must not go along. Taken out here, so entries stored by an older app are covered too
    const response = await fetchOwnedApi(`/api/threads/${encodeURIComponent(entry.threadId)}/messages`, { owner, signal, method: 'POST', body });
    const data = await response.json();
    if (!owner.isCurrent()) return { ok: false, data: null, errorKind: 'unauthenticated' };
    return response.ok ? { ok: true, data } : mapApiError(response.status, data, response.headers?.get('Retry-After') ?? null);
  } catch (error) {
    if (!owner.isCurrent()) return { ok: false, data: null, errorKind: 'unauthenticated' };
    if (signal?.aborted) return { ok: false, data: null, errorKind: 'cancelled', retryable: false };
    return { ok: false, data: null, errorKind: 'network_unreachable', retryable: true, ...(requestNotSent(error) ? { notSent: true as const } : {}), message: 'Connection interrupted. The message is saved on this device.' };
  }
}
export async function cancelPendingMessage(clientId: string): Promise<void> {
  const owner = captureMessagingOwnerRequest();
  if (!owner) throw new Error('Sign in again to manage pending messages.');
  await messageOutbox.cancel(owner, clientId);
}
export async function replayPendingThreadMessages(threadId?: string): Promise<void> {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return;
  await messageOutbox.replay(owner, (entry, signal) => postOutboxEntry(entry, owner, signal), threadId);
}
export async function getPendingThreadMessages(threadId: string): Promise<Message[]> {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return [];
  return (await messageOutbox.pending(owner, threadId)).map(pendingMessage);
}

// A timed-out cancel has an unknown outcome. The control reconciles by
// reading status and never sends another write without a fresh confirmation.
async function deadlineRequest<T>(path: string, owner: MessagingOwnerRequest, method: 'GET' | 'POST',
  options?: { signal?: AbortSignal; rejectDenied?: boolean }): Promise<MsgResult<T>> {
  if (!isSupabaseConfigured || !apiBase()) {
    return method === 'GET' ? { ok: true, data: null } : { ok: false, data: null, errorKind: 'config_error' };
  }
  const read = method === 'GET' ? 'loaded' as const : undefined;
  try {
    const res = await fetchOwnedApi(path, {
      owner, method, signal: options?.signal, ...(method === 'POST' ? { headers: { 'Content-Type': 'application/json' } } : {}),
    });
    if (!owner.isCurrent()) return noSignIn(owner, read);
    // A denial still retires private badges if the response body is empty or malformed.
    let result: MsgResult<T>;
    if (options?.rejectDenied && (res.status === 401 || res.status === 403)) {
      result = { ok: false, data: null, errorKind: res.status === 401 ? 'unauthenticated' : 'forbidden' };
    } else if (res.ok) {
      result = { ok: true, data: await res.json() as T };
    } else {
      result = mapApiError<T>(res.status, await res.json().catch(() => ({})), res.headers?.get?.('Retry-After') ?? null);
    }
    if (!owner.isCurrent()) return noSignIn(owner, read);

    // A stalled success body is a single failed operation. Publish one sample
    // only after decoding, using the original dispatch-to-headers duration.
    const outcome = res.status >= 500 ? 'server' : 'ok';
    if (method === 'GET' && typeof res.timeToHeadersMs === 'number') {
      noteTelegraphRequest(outcome, networkDurationMs(res.timeToHeadersMs, res.headers?.get?.('server-timing') ?? null));
    } else {
      noteTelegraphRequest(outcome);
    }
    return result;
  } catch (e) {
    if (options?.signal?.aborted) return { ok: false, data: null, errorKind: 'cancelled' };
    if (!owner.isCurrent() || signInMissing(e)) return noSignIn(owner, read ?? (requestNotSent(e) ? 'changed' : undefined), signInMissing(e));
    const offline = isNetworkError(e);
    noteTelegraphRequest(offline ? 'network' : 'server');
    if (offline) return { ok: false, data: null, errorKind: 'network_unreachable' };
    return { ok: false, data: null, errorKind: 'db_error', message: e instanceof Error ? e.message : 'Unknown' };
  }
}

/** The result of a request without a usable login. `nothing` completes the sentence for the person; leave it out once the request may have left. */
async function noSignIn<T>(asked: MessagingOwnerRequest | null | undefined, nothing?: 'loaded' | 'changed' | 'sent', noToken = false): Promise<MsgResult<T>> {
  const errorKind = await whySignedOut(asked, noToken);
  return { ok: false, data: null, errorKind, ...(errorKind === SIGN_IN_UNCHECKED && nothing ? { message: signInUncheckedCopy(nothing) } : {}) };
}

/** The same for telegraphCall. */
async function unsignedCall<T>(asked: MessagingOwnerRequest | null, method: 'GET' | 'PATCH' | 'DELETE', error?: unknown): Promise<TelegraphCallResult<T>> {
  const nothing = method === 'GET' ? 'loaded' : !error || requestNotSent(error) ? 'changed' : undefined;
  const { errorKind, message } = await noSignIn<T>(asked, nothing, signInMissing(error));
  return { ok: false, data: null, code: errorKind, ...(message ? { message } : {}) };
}

/** An open realtime connection does not prove the viewer still has a seat. No message hydration here. */
export async function checkThreadAccess(threadId: string): Promise<MsgResult<unknown>> {
  const owner = captureMessagingOwnerRequest();
  if (!owner?.isCurrent()) return noSignIn(owner, 'loaded');
  return apiGet<unknown>(threadPath(threadId) + '/messages?accessOnly=1', owner);
}

/** What a change gets that left the phone and whose fate nobody knows: the mark, and the words for the person. */
const PERHAPS_CHANGED = { unconfirmed: true as const, message: UNCONFIRMED_CHANGE };
/** As long as fetchOwnedApi waits, for the sign-in, the request and its answer together. */
const PATCH_ANSWER_MS = 10_000;

/** A change whose caller sets no limit. What has not left the phone when the time is up never leaves, and nothing was changed. */
async function patchInTime<T>(path: string, body: unknown, scope?: LanguageSettingsScope): Promise<MsgResult<T>> {
  let left = false;
  const answer = await answerWithin<MsgResult<T>, null>(PATCH_ANSWER_MS, (signal) => apiPatch<T>(path, body, scope, signal, () => { left = true; }), null);
  return answer ?? (left ? { ok: false, data: null, errorKind: 'network_unreachable', ...PERHAPS_CHANGED } : { ok: false, data: null, errorKind: SIGN_IN_UNCHECKED, message: signInUncheckedCopy('changed') });
}
