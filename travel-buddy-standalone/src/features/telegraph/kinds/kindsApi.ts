/**
 * Telegraph §6 API client — typed kinds, the content drawer, object-aware
 * search.
 *
 *   POST /api/threads/:id/typed-messages
 *   GET  /api/threads/:id/drawer?tab=…
 *   GET  /api/threads/:id/search?q=…&tab=…
 *   GET  /api/telegraph/message-kinds
 */
import { isSupabaseConfigured } from '../../../lib/supabase.ts';
import { captureMessagingLogin, captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts'; import { mayHaveRun } from '../../../services/mayHaveRun.ts'; import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts'; import { typedAttempt, type TypedAttempt } from './typedAttempts.ts';
import { fetchOwnedApi, requestNotSent } from '../../../services/ownedApiRequest.ts'; import { signInMissing } from '../../../services/signInMissing.ts';
import { telegraphIndexHeaders } from '../negotiation/clientCapabilities.ts'; import { tr, sentenceGap } from '../../../i18n/index.ts'; import { failureWords } from '../lib/failureWords.ts';

export const DRAWER_TABS = ['MEDIA', 'PLACES', 'PORTAVA', 'VOICE', 'GIFS', 'LINKS', 'FILES'] as const;
export type DrawerTab = (typeof DRAWER_TABS)[number];

/**
 * §6.2's kinds this client sends through `POST /threads/:id/typed-messages`.
 *
 * VOICE is deliberately absent and that is NOT "voice is missing": a voice note
 * owns an audio object in our storage and must write the media columns, so it
 * has its own route (`features/telegraph/voice/voiceApi.ts`). The server draws
 * the same distinction, in `services/telegraph/messageKinds.ts`.
 */
export const SENDABLE_KINDS = [
  'MEDIA_ALBUM',
  'GIF',
  'LOCATION',
  'ACTION',
  'ANNOUNCEMENT',
  'SAFETY',
  'MEMORY_NOTE',
] as const;
export type SendableKind = (typeof SENDABLE_KINDS)[number];

/**
 * Every kind carried as a stored envelope — the set `parseKindEnvelope` must
 * understand when it reads a row back out of the thread.
 *
 * LARGER than SENDABLE_KINDS, for the same reason the server's `ENVELOPE_KINDS`
 * is: asking "can I send this" when the question is "can I read this" made a
 * stored VOICE row parse as nothing and render as a blank bubble.
 */
export const ENVELOPE_KINDS = [...SENDABLE_KINDS, 'VOICE'] as const;
export type EnvelopeKind = (typeof ENVELOPE_KINDS)[number];

export interface DrawerItem {
  id: string;
  senderId: string;
  createdAt: string;
  tab: DrawerTab;
  msgType: string;
  subtype: string | null;
  previewUrl: string | null;
  title: string | null;
  links: string[];
}

export interface DrawerResponse {
  threadId: string;
  tab: DrawerTab | null;
  tabs: readonly DrawerTab[];
  counts: Record<DrawerTab, number>;
  items: DrawerItem[];
  indexOnly: boolean;
  scanned: number;
  truncated: boolean;
}

export interface SearchResult {
  id: string;
  senderId: string;
  createdAt: string;
  msgType: string;
  subtype: string | null;
  tab: DrawerTab | null;
  snippet: string;
}

export interface SearchResponse {
  threadId: string;
  query: string;
  tab: DrawerTab | null;
  results: SearchResult[];
  scanned: number;
}

export type KindsResult<T> = { ok: true; data: T } | { ok: false; error: string; message?: string; /** The server's own reason code, when it sent one. */ reason?: string; /** The message may be in the chat: its answer was lost, or says nothing about that. */ unconfirmed?: true };

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function call<T>(path: string, init?: {method?:string;body?:object;mayLeave?:()=>boolean}): Promise<KindsResult<T>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok:false, error:'unconfigured' };
  // A message ends with the login only: a mute or a block that completes meanwhile must not hide the server's answer to it.
  const isMessage = init?.method === 'POST', owner = isMessage ? captureMessagingLogin() : captureMessagingOwnerRequest(), lost = isMessage ? { unconfirmed: true as const } : {};
  if (!owner) return { ok:false, error:'unauthenticated' };
  try {
    const res = await fetchOwnedApi(path, { ...init, owner, headers: !init?.method || init.method === 'GET' ? telegraphIndexHeaders() : {} });
    if (!res.ok) {
      const body = await res.json().catch(() => null) as { error?: unknown; message?: string; reason?: unknown } | null;
      return { ok:false, error:String(body?.error ?? res.status), message:body?.message, ...(typeof body?.reason === 'string' ? { reason:body.reason } : {}), ...(mayHaveRun(res.status, body?.error) ? lost : {}) };
    }
    return { ok:true, data:(await res.json()) as T };
  } catch(e) {
    return { ok:false, error:owner.isCurrent() && !signInMissing(e) ? 'network' : 'unauthenticated', message: failureWords(e), ...(requestNotSent(e) ? {} : lost) };
  }
}

/** Another timed location of the same person that still runs in the chat. */
export interface RunningShare { id: string; label: string; expiresAt: string }

export interface SentTyped {
  id: string; msgType: string; subtype: string | null;
  /** For a timed location: the person's others that still run here. Null: the server could not read them. */
  otherShares?: RunningShare[] | null; /** The same try had arrived before, at `createdAt`; nothing was sent now. */ idempotentReplay?: boolean; createdAt?: string;
}

/**
 * The same words again after a lost answer carry the same `clientId`, and the
 * server answers them with the first message (`typedAttempts.ts`). A timed
 * location whose first message has ended, or ends too early, is refused instead
 * ('share_over') and goes out once more by itself, as a new message. Once `cancelled`
 * says yes, nothing leaves the phone any more; what has left is still answered.
 */
export async function sendTypedMessage(
  threadId: string,
  kind: SendableKind,
  payload: unknown,
  cancelled: () => boolean = () => false, asNew = false,
): Promise<KindsResult<SentTyped>> {
  const account = currentAccountKey(), tried = typedAttempt(account, threadId, kind, payload);
  if (kind !== 'SAFETY') return sendTry(account, tried, threadId, kind, payload, cancelled, asNew);
  const first = onTheWay.get(tried.attempt);
  if (first) return first;
  const answer = sendTry(account, tried, threadId, kind, payload, cancelled, asNew).finally(() => { onTheWay.delete(tried.attempt); });
  onTheWay.set(tried.attempt, answer);
  return answer;
}

/**
 * The statuses whose answer is still waited for. Who leaves the chat, comes back and
 * presses the same again hears of the first one: a refusal of a second request would
 * say "not sent" while the first can still arrive.
 */
const onTheWay = new WeakMap<TypedAttempt, Promise<KindsResult<SentTyped>>>();

async function sendTry(
  account: string | undefined, { attempt, payload: said, end, confirmed }: ReturnType<typeof typedAttempt>,
  threadId: string, kind: SendableKind, payload: unknown, cancelled: () => boolean, asNew: boolean,
): Promise<KindsResult<SentTyped>> {
  attempt.cancelled = cancelled;
  const path = `/api/threads/${encodeURIComponent(threadId)}/typed-messages`, mayLeave = () => !cancelled();
  const sent = kind === 'SAFETY' ? await sendSafety(path, threadId, said, attempt.clientId, mayLeave) : await call<SentTyped & { deleted?: boolean }>(path, {
    method: 'POST',
    body: { kind, payload: said, clientId: attempt.clientId }, mayLeave,
  }); if (attempt.cancelled === cancelled) delete attempt.cancelled; // answered
  if (sent.ok) {
    if (sent.data.deleted) end(); else confirmed();
    return sent.data.deleted ? { ok: false, error: 'removed', message: tr('telegraph.thisSentHereBeforeThenRemovedFrom') } : sent;
  }
  if (sent.reason === 'share_over' && !asNew && currentAccountKey() === account) {
    end();
    const again = await sendTypedMessage(threadId, kind, payload, cancelled, true);
    return again.ok ? again : { ...again, unconfirmed: true }; // the first one is in the chat, so "not sent" alone would be wrong
  }
  // A refused repetition says nothing about the try before it, whose answer was lost.
  if (sent.unconfirmed) attempt.unconfirmed = true;
  if (attempt.unconfirmed) return { ...sent, ...(kind === 'SAFETY' ? SAFETY_UNCERTAIN : {}), unconfirmed: true };
  end();
  return sent;
}

export async function fetchDrawer(
  threadId: string,
  tab?: DrawerTab | null,
): Promise<KindsResult<DrawerResponse>> {
  const q = tab ? `?tab=${encodeURIComponent(tab)}` : '';
  return call<DrawerResponse>(`/api/threads/${encodeURIComponent(threadId)}/drawer${q}`);
}

export async function searchThread(
  threadId: string,
  query: string,
  tab?: DrawerTab | null,
): Promise<KindsResult<SearchResponse>> {
  const params = new URLSearchParams({ q: query });
  if (tab) params.set('tab', tab);
  return call<SearchResponse>(`/api/threads/${encodeURIComponent(threadId)}/search?${params.toString()}`);
}

/**
 * The stored envelope for a typed kind — the client mirror of
 * `artifacts/api-server/src/services/telegraph/messageKinds.ts`.
 */
export interface KindEnvelope {
  kind: EnvelopeKind;
  envelopeVersion: '1';
  payload: any;
}

export function parseKindEnvelope(
  msgType: string | null | undefined,
  body: string | null | undefined,
): KindEnvelope | null {
  if (typeof msgType !== 'string' || typeof body !== 'string' || body.length === 0) return null;
  const kind = msgType.toUpperCase() as EnvelopeKind;
  if (!(ENVELOPE_KINDS as readonly string[]).includes(kind)) return null;
  let parsed: any;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!parsed || parsed.kind !== kind || parsed.envelopeVersion !== '1') return null;
  return { kind, envelopeVersion: '1', payload: parsed.payload };
}


/** Both marks: `error` for the safety bar, `unconfirmed` as every other typed message says it. */
const SAFETY_UNCERTAIN = {ok:false, error:'unconfirmed', unconfirmed:true, message:tr('telegraph.weCouldNotConfirmStatusCheckConversation')} as const;

/** What is sent, and to which door: a SAFETY message, or a quick state of the coordination panel. `said` begins the sentence "… was not sent". */
export interface CarefulSend { kind: 'SAFETY' | 'COORDINATION'; subtype: unknown; schema?: string; said: string }

/** A repetition carries the same `clientId`, so a second press after a lost answer is not a second call for help. */
export async function sendSafety(path: string, threadId: string, payload: unknown, clientId: string, mayLeave: () => boolean,
  {kind, subtype, schema, said}: CarefulSend = {kind:'SAFETY', subtype:(payload as {kind?: unknown} | null)?.kind, said:tr('telegraph.yourStatus')}): Promise<KindsResult<SentTyped & { deleted?: boolean }>> {
  const unsent = {ok:false, error:'not_sent', message:tr('telegraph.wasNotSentCheckSignTryAgain', { said })} as const;
  const uncertain = SAFETY_UNCERTAIN;
  if (!isSupabaseConfigured || !apiBase()) return unsent;
  // The login alone: a failed token refresh in Discovery, or a block, must not refuse a call for help.
  const owner = captureMessagingLogin();
  if (!owner) return unsent;
  const end = Date.now() + 10000;
  // Keep the exact status across the one retry allowed before the write.
  const body = {kind, payload:{...payload as Record<string,unknown>}, ...(schema ? {schema} : {}), clientId};
  if (typeof subtype !== 'string' || !subtype) return unsent;
  for (let attempt = 0; attempt < 2; attempt++) {
    const timeoutMs = end - Date.now();
    if (!owner.isCurrent() || timeoutMs <= 0) return unsent;
    try {
      const res = await fetchOwnedApi(path, {owner, timeoutMs, method:'POST', body, mayLeave});
      // A refusal counts by its status, also when its words cannot be read.
      const receipt = await res.json().catch((error: unknown) => { if (res.ok) throw error; return null; });
      if (res.status === 503 && receipt?.error === 'degraded_unavailable' &&
          receipt.reason === 'sign_in_unchecked' && receipt.retryable === true) {
        if (attempt || end - Date.now() <= 500) return unsent;
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }
      if (mayHaveRun(res.status, receipt?.error)) return uncertain;
      if (!res.ok) return {ok:false, error:String(receipt?.error ?? res.status), message:tr('telegraph.wasNotSent', { said, value: typeof receipt?.message === 'string' ? `${sentenceGap()}${receipt.message}` : '' })};
      if (typeof receipt?.id !== 'string' || !receipt.id.trim() || receipt.msgType !== kind.toLowerCase() ||
          receipt.kind !== kind || receipt.threadId !== threadId || receipt.senderId !== owner.ownerId ||
          receipt.subtype !== subtype || !owner.isCurrent()) return uncertain;
      return {ok:true, data:receipt};
    } catch (error) {
      return requestNotSent(error) ? unsent : uncertain;
    }
  }
  return unsent;
}
