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
import { captureMessagingLogin, captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi, requestNotSent } from '../../../services/ownedApiRequest.ts';
import { telegraphIndexHeaders } from '../negotiation/clientCapabilities.ts';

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

export type KindsResult<T> = { ok: true; data: T } | { ok: false; error: string; message?: string };

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function call<T>(path: string, init?: {method?:string;body?:object}): Promise<KindsResult<T>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok:false, error:'unconfigured' };
  const owner = captureMessagingOwnerRequest();
  if (!owner) return { ok:false, error:'unauthenticated' };
  try {
    const res = await fetchOwnedApi(path, { ...init, owner, headers: !init?.method || init.method === 'GET' ? telegraphIndexHeaders() : {} });
    const body = await res.json();
    if (!res.ok) return { ok:false, error:String(body?.error ?? res.status), message:body?.message };
    return { ok:true, data:body as T };
  } catch(e) {
    return { ok:false, error:owner.isCurrent() ? 'network' : 'unauthenticated', message:e instanceof Error ? e.message : undefined };
  }
}

export async function sendTypedMessage(
  threadId: string,
  kind: SendableKind,
  payload: unknown,
): Promise<KindsResult<{ id: string; msgType: string; subtype: string | null }>> {
  const path = `/api/threads/${encodeURIComponent(threadId)}/typed-messages`;
  if (kind === 'SAFETY') return sendSafety(path, threadId, payload);
  return call(path, {
    method: 'POST',
    body: { kind, payload },
  });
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


async function sendSafety(path: string, threadId: string, payload: unknown): Promise<KindsResult<{id:string;msgType:string;subtype:string|null}>> {
  const unsent = {ok:false, error:'not_sent', message:'Your status was not sent. Check your sign-in and try again.'} as const;
  const uncertain = {ok:false, error:'unconfirmed', message:'We could not confirm your status. Check the conversation before sending again.'} as const;
  if (!isSupabaseConfigured || !apiBase()) return unsent;
  // The login alone: a failed token refresh in Discovery, or a block, must not refuse a call for help.
  const owner = captureMessagingLogin();
  if (!owner) return unsent;
  const end = Date.now() + 10000;
  // Keep the exact status across the one retry allowed before the write.
  const body = {kind:'SAFETY', payload:{...payload as Record<string,unknown>}};
  const subtype = body.payload.kind;
  if (typeof subtype !== 'string' || !subtype) return unsent;
  for (let attempt = 0; attempt < 2; attempt++) {
    const timeoutMs = end - Date.now();
    if (!owner.isCurrent() || timeoutMs <= 0) return unsent;
    try {
      const res = await fetchOwnedApi(path, {owner, timeoutMs, method:'POST', body});
      const receipt = await res.json();
      if (res.status === 503 && receipt?.error === 'degraded_unavailable' &&
          receipt.reason === 'sign_in_unchecked' && receipt.retryable === true) {
        if (attempt || end - Date.now() <= 500) return unsent;
        await new Promise(resolve => setTimeout(resolve, 500));
        continue;
      }
      if (res.status >= 500) return uncertain;
      if (!res.ok) return {ok:false, error:String(receipt?.error ?? res.status), message:receipt?.message};
      if (typeof receipt?.id !== 'string' || !receipt.id.trim() || receipt.msgType !== 'safety' ||
          receipt.kind !== 'SAFETY' || receipt.threadId !== threadId || receipt.senderId !== owner.ownerId ||
          receipt.subtype !== subtype || !owner.isCurrent()) return uncertain;
      return {ok:true, data:receipt};
    } catch (error) {
      return requestNotSent(error) ? unsent : uncertain;
    }
  }
  return unsent;
}
