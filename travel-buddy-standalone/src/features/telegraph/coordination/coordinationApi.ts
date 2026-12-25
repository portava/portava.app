/**
 * Telegraph §8 + §9 API client.
 *
 *   GET  /api/threads/:id/coordination   the live coordination view
 *   POST /api/threads/:id/coordination   a quick state, decision, vote,
 *                                        rendezvous, commitment or action
 *
 * §9.1's rule travels with the data: `quickStates[].provenance` is always
 * `USER_DECLARED`, and `state` is DERIVED — the response says so in
 * `stateProvenance`. The panel renders them in separate places for that
 * reason, and this module keeps them separate in the types.
 */
import { isSupabaseConfigured } from '../../../lib/supabase.ts';
import { freshToken } from '../../../services/apiToken.ts'; import { withCoordinationSchema } from '../negotiation/clientCapabilities.ts'; import { sendSafety } from '../kinds/kindsApi.ts'; import { typedAttempt, type TypedAttempt } from '../kinds/typedAttempts.ts'; import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts'; import { failureWords } from '../lib/failureWords.ts'; import { tr } from '../../../i18n/index.ts'; // census-telegraph T431: `schema` only for a kind whose id the client knows

export const QUICK_STATES = [
  'ON_MY_WAY',
  'ARRIVED',
  'RUNNING_LATE',
  'CANT_MAKE_IT',
  'START_WITHOUT_ME',
  'HEADING_BACK',
  'NEED_HELP',
] as const;
export type QuickState = (typeof QUICK_STATES)[number];

export type CoordinationState =
  | 'PREPARING'
  | 'ASSEMBLING'
  | 'ACTIVE'
  | 'RETURNING'
  | 'COMPLETE'
  | 'DISRUPTED'
  | 'CANCELLED';

export interface QuickStateRow {
  userId: string;
  state: QuickState;
  at: string;
  approximateLabel: string | null;
  note: string | null;
  provenance: 'USER_DECLARED';
}

export interface ConversationDecisionView {
  decisionId: string;
  askedBy: string;
  question: string;
  options: Array<{ id: string; label: string }>;
  resolutionRule: string;
  deadlineAt: string | null;
  votes: Array<{ userId: string; optionId: string; at: string; late: boolean }>;
  tally: Record<string, number>;
  resolved: boolean;
  result: string | null;
  reason: string;
}

export interface ConversationCommitmentView {
  commitmentId: string;
  askedBy: string;
  what: string;
  byWhen: string | null;
  agreedBy: Array<{ userId: string; at: string }>;
  declinedBy: Array<{ userId: string; at: string }>;
  completedBy: string | null;
  completedAt: string | null;
  overdue: boolean;
}

export interface ThreadCoordinationView {
  threadId: string;
  generatedAt: string;
  plan: { objectId: string; title: string; startsAt: string | null; endsAt: string | null; leaveByAt: string | null } | null;
  state: CoordinationState | null;
  coordinating: boolean;
  legalNext: CoordinationState[];
  quickStates: QuickStateRow[];
  arrivedCount: number;
  onMyWayCount: number; /** FALSE when the plans could not be read, so `plan: null` is not "no plan". Absent on an older server. */ planKnown?: boolean;
  decisions: ConversationDecisionView[];
  commitments: ConversationCommitmentView[];
  rendezvous: Array<{ messageId: string; setBy: string; at: string; payload: any }>;
  /**
   * §9's per-state cells (server `services/telegraph/coordinationStages.ts`).
   * Optional because an older server does not send them; absent is drawn as
   * nothing, never as "there is no next step".
   */
  nextStep?: NextStepView | null;
  sharedRides?: SharedRideView[];
  closeout?: CloseoutView | null;
}

/** §9 Active — the one next step, DERIVED from the thread (never a declaration). */
export interface NextStepView {
  kind: string;
  label: string;
  at: string | null;
  sourceMessageId: string | null;
  provenance: 'DERIVED_FROM_THREAD';
}

/** §9 Returning — a shared ride: a SPLIT_RIDE proposal and who answered it. */
export interface SharedRideView {
  proposalId: string;
  proposedBy: string;
  proposedAt: string;
  title: string;
  detail: string | null;
  riders: string[];
  declined: string[];
  /** False when the server could not re-check the riders against the roster. */
  rosterChecked: boolean;
}

/** §9 Complete — the closeout offered for a short window after a plan completes. */
export interface CloseoutView {
  planObjectId: string;
  title: string;
  endedAt: string;
  offeredUntil: string;
  arrivedCount: number;
  options: Array<'CREATE_RECAP' | 'SAVE_TO_MEMORY' | 'DONE'>;
}

export interface CoordinationResponse {
  coordination: ThreadCoordinationView;
  stateProvenance: 'DERIVED_FROM_PLAN_TIMELINE';
  scanned: number;
}

export type CoordinationResult<T> = { ok: true; data: T } | { ok: false; error: string; message?: string; /** It may be in the chat: its answer was lost, or says nothing about that. */ unconfirmed?: true };

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function call<T>(path: string, init?: RequestInit): Promise<CoordinationResult<T>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'unconfigured' };
  const token = await freshToken();
  if (!token) return { ok: false, error: 'unauthenticated' };
  try {
    const res = await fetch(`${apiBase()}${path}`, {
      ...init,
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        Authorization: `Bearer ${token}`,
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}) as any);
      return { ok: false, error: String(body?.error ?? res.status), message: body?.message };
    }
    return { ok: true, data: (await res.json()) as T };
  } catch (e) {
    return { ok: false, error: 'network', message: failureWords(e) };
  }
}

export async function fetchCoordination(threadId: string): Promise<CoordinationResult<CoordinationResponse>> {
  return call<CoordinationResponse>(`/api/threads/${threadId}/coordination`);
}

/** `idempotentReplay`: this very try had arrived before, at `createdAt`, and nothing was sent now. */
export type SentState = { id: string; idempotentReplay?: boolean; createdAt?: string };

// Goes the careful way of a safety status, because one of the states is a call
// for help: see `sendState` below.
export async function postQuickState(
  threadId: string,
  state: QuickState,
  extra?: { approximateLabel?: string | null; note?: string | null; objectId?: string | null },
): Promise<CoordinationResult<SentState>> {
  return sendState(threadId, state, { state, ...(extra ?? {}) });
}

export async function postVote(
  threadId: string,
  decisionId: string,
  optionId: string,
): Promise<CoordinationResult<{ id: string }>> {
  return call(`/api/threads/${threadId}/coordination`, {
    method: 'POST',
    body: JSON.stringify(withCoordinationSchema({ kind: 'VOTE', payload: { decisionId, optionId } })),
  });
}

export async function postCoordinationKind(
  threadId: string,
  kind: string,
  payload: unknown,
): Promise<CoordinationResult<{ id: string }>> {
  return call(`/api/threads/${threadId}/coordination`, {
    method: 'POST',
    body: JSON.stringify(withCoordinationSchema({ kind, payload })),
  });
}

// ── §19 acknowledgement ──────────────────────────────────────────────────────

export interface AnnouncementAcknowledgementView {
  messageId: string;
  announcedBy: string;
  createdAt: string;
  title: string;
  requiresAcknowledgement: boolean;
  acknowledgedBy: Array<{ userId: string; at: string; note: string | null }>;
  /** Null when the roster could not be read — never an empty list in that case. */
  outstanding: string[] | null;
  complete: boolean | null;
}

export interface AnnouncementsResponse {
  threadId: string;
  announcements: AnnouncementAcknowledgementView[];
  derivedFrom: 'ACKNOWLEDGEMENT_MESSAGES_ONLY';
  rosterKnown: boolean;
  scanned: number;
}

export async function fetchAnnouncements(
  threadId: string,
): Promise<CoordinationResult<AnnouncementsResponse>> {
  return call<AnnouncementsResponse>(`/api/threads/${threadId}/announcements`);
}

/**
 * §19's acknowledgement — the write behind the ANNOUNCEMENT card's "Got it".
 *
 * Before this existed the button called an `onAcknowledge` prop that no caller
 * passed, so pressing it did nothing on the only surface that mounts the
 * renderer. `app/messages/[id].tsx` now passes one, and
 * `src/features/telegraph/__tests__/kinds.component.test.tsx` asserts that it
 * still does.
 */
export async function acknowledgeAnnouncement(
  threadId: string,
  announcementMessageId: string,
  note?: string | null,
): Promise<CoordinationResult<{ id: string }>> {
  return call(`/api/threads/${threadId}/coordination`, {
    method: 'POST',
    body: JSON.stringify(withCoordinationSchema({
      kind: 'ACKNOWLEDGEMENT',
      payload: { announcementMessageId, ...(note ? { note } : {}) },
    })),
  });
}

/** §9's per-state affordances, as data — §9's table, one row each. */
export const STATE_AFFORDANCES: Readonly<Record<CoordinationState, readonly QuickState[]>> = {
  PREPARING: ['CANT_MAKE_IT', 'RUNNING_LATE'],
  ASSEMBLING: ['ON_MY_WAY', 'RUNNING_LATE', 'ARRIVED', 'CANT_MAKE_IT', 'START_WITHOUT_ME'],
  ACTIVE: ['ARRIVED', 'NEED_HELP', 'HEADING_BACK'],
  RETURNING: ['HEADING_BACK', 'NEED_HELP'],
  COMPLETE: [],
  DISRUPTED: ['RUNNING_LATE', 'CANT_MAKE_IT', 'NEED_HELP'],
  CANCELLED: [],
};

export function quickStateLabel(state: QuickState): string {
  switch (state) {
    case 'ON_MY_WAY':
      return tr('telegraph.onMyWay');
    case 'ARRIVED':
      return tr('telegraph.arrived');
    case 'RUNNING_LATE':
      return tr('telegraph.runningLate');
    case 'CANT_MAKE_IT':
      return tr('telegraph.cantMakeIt');
    case 'START_WITHOUT_ME':
      return tr('telegraph.startWithoutMe');
    case 'HEADING_BACK':
      return tr('telegraph.headingBack');
    case 'NEED_HELP':
      return tr('telegraph.needHelp');
    default:
      return state;
  }
}

export function coordinationStateLabel(state: CoordinationState | null): string {
  switch (state) {
    case 'PREPARING':
      return tr('telegraph.preparing');
    case 'ASSEMBLING':
      return tr('telegraph.assembling');
    case 'ACTIVE':
      return tr('telegraph.happeningNow');
    case 'RETURNING':
      return tr('telegraph.headingBack');
    case 'COMPLETE':
      return tr('telegraph.complete');
    case 'DISRUPTED':
      return tr('telegraph.disrupted');
    case 'CANCELLED':
      return tr('telegraph.cancelled2');
    default:
      return '';
  }
}

// ── §9 Returning — shared transport ──────────────────────────────────────────

/**
 * Propose a shared ride back: a §8.1 `SPLIT_RIDE` action proposal. It is a
 * PROPOSAL (§8.2) — it books nothing and charges nothing; people answer it.
 *
 * `idempotencyKey` is required by the server (census T107): a retry with the
 * SAME key returns the ride it already created rather than proposing a second
 * one, so the caller keeps one key per intended ride until it succeeds.
 */
export async function proposeSharedRide(
  threadId: string,
  title: string,
  idempotencyKey: string,
): Promise<CoordinationResult<{ id: string }>> {
  return postCoordinationKind(threadId, 'ACTION_PROPOSAL', {
    action: 'SPLIT_RIDE',
    title,
    requiresConfirmation: true,
    idempotencyKey,
  });
}

/** A fresh key for one intended ride proposal. */
export function newRideProposalKey(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === 'function') return `ride-${c.randomUUID()}`;
  return `ride-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e12).toString(36)}`;
}

/** Answer an action proposal (a shared ride included): CONFIRMED joins, DECLINED drops out. */
export async function respondToAction(
  threadId: string,
  actionMessageId: string,
  response: 'CONFIRMED' | 'DECLINED',
): Promise<CoordinationResult<{ id: string }>> {
  return postCoordinationKind(threadId, 'ACTION_RESPONSE', { actionMessageId, response });
}

/** The answers still waited for: whoever closes the chat, opens it and presses the same again meanwhile gets the first one. */
const onTheWay = new WeakMap<TypedAttempt, Promise<CoordinationResult<SentState>>>();

/**
 * One quick state: bound to the login that pressed, ten seconds at most, and either sent, not
 * sent (`message` says so, with the reason) or `unconfirmed`. The same state again after an
 * unclear answer carries the same `clientId`, and the server answers it with the first message.
 * A call for help keeps its own try, until another status of the person is confirmed in the chat: then it is a new call.
 */
function sendState(threadId: string, state: QuickState, payload: { state: QuickState }): Promise<CoordinationResult<SentState>> {
  const help = state === 'NEED_HELP', said = help ? tr('telegraph.yourRequestForHelp') : tr('telegraph.quotedStatus', { status: quickStateLabel(state) });
  const { attempt, end, confirmed } = typedAttempt(currentAccountKey(), `${threadId} ${help ? 'help' : 'state'}`, 'SAFETY', payload); // i18n-ignore: the name of the try, shown nowhere
  const waiting = onTheWay.get(attempt);
  if (waiting) return waiting;
  const { schema } = withCoordinationSchema({ kind: 'COORDINATION', payload });
  const answer = (async (): Promise<CoordinationResult<SentState>> => {
    const sent = await sendSafety(`/api/threads/${encodeURIComponent(threadId)}/coordination`, threadId, payload, attempt.clientId, () => true,
      { kind: 'COORDINATION', subtype: state.toLowerCase(), schema, said });
    if (sent.ok) {
      if (sent.data.deleted) end(); else confirmed();
      return sent.data.deleted ? { ok: false, error: 'removed', message: tr('telegraph.wasSentHereBeforeThenRemovedFrom', { said }) } : sent;
    }
    // A refused repetition says nothing about the try before it, whose answer was lost.
    if (sent.unconfirmed) attempt.unconfirmed = true;
    if (attempt.unconfirmed) return { ok: false, error: 'unconfirmed', unconfirmed: true };
    end();
    return sent;
  })().finally(() => { onTheWay.delete(attempt); });
  onTheWay.set(attempt, answer);
  return answer;
}
