/**
 * CB82 and CB80 — a waiting message is sent by the open chat for as long as the
 * login lasts, whatever is muted, blocked or followed elsewhere, and never
 * under another login.
 *
 * The hook, the outbox, its storage, the messaging service and the owner
 * snapshots are the real ones. Only the auth SDK, the token and the network are
 * synthetic.
 */
import { AppState } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, observedOwnerSession, seedObservedOwnerSession } from '../../../../services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('../../../../lib/supabase.ts', () => require('../../../../services/__tests__/observedAuthStub.ts'));
let mockToken: string | null = null;
// NOTE: intentional stub — the SDK's token store. Null is a token that could not be renewed.
jest.mock('../../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../../services/apiToken.ts'), freshToken: async () => mockToken }));

import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../../services/discoveryViewerScope.ts';
import { sendMessage } from '../../../../services/messaging.ts';
import { sendSharedCard, sendSharedReference } from '../../sharing/sendSharedCard.ts';
import { messageOutbox } from '../runtime.ts';
import { useThreadOutbox } from '../useThreadOutbox.ts';

const CARD = { msgType: 'system', subtype: 'compass_card' } as const;
const ALICE = { ownerId: 'alice', sessionId: 'one', isCurrent: () => true };
const realFetch = global.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
let posts: { clientId: string; auth: string }[];
let answer: () => Promise<{ status: number; json: unknown }>;
const taken = async () => ({ status: 201, json: { id: 'server', threadId: 'chat', senderId: 'alice' } });
const offline = async () => { throw new TypeError('Network request failed'); };

function signIn(id: string, session: string) {
  mockToken = observedOwnerAccessToken(id, session);
  setDiscoveryViewerFromSession(id);
}
Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
beforeEach(async () => {
  jest.useFakeTimers();
  (messageOutbox as unknown as { now: () => number }).now = () => Date.now(); // it took the real clock when it was made
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  await AsyncStorage.clear();
  posts = []; answer = taken;
  signIn('alice', 'one'); seedObservedOwnerSession('alice', 'one');
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    posts.push({ clientId: JSON.parse(String(init.body)).clientId, auth: (init.headers as Record<string, string>).Authorization });
    const { status, json } = await answer();
    return { ok: status < 300, status, url, headers: { get: () => null }, json: async () => json };
  }) as never;
});
afterEach(async () => {
  await messageOutbox.clearOwner('alice');
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  global.fetch = realFetch;
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
  jest.useRealTimers();
});

const later = (ms = 30_000) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const share = () => sendSharedCard('chat', '{}', CARD, { chatOpen: true, encrypted: false });
async function openChat() {
  const calls = { recovered: jest.fn(), replayed: jest.fn(), failed: jest.fn(), removed: jest.fn() };
  const view = await renderHook(() => useThreadOutbox('chat', 'alice', calls.recovered, calls.replayed, calls.failed, calls.removed));
  await later(0);
  return { ...calls, view };
}

it.each([
  ['nothing else happened (control)', () => undefined],
  ['somebody was muted, blocked or followed elsewhere', () => invalidateDiscoveryCaches()],
])('the open chat shows a waiting card and sends it once: %s', async (_name, elsewhere) => {
  const chat = await openChat();
  elsewhere();
  answer = offline;
  expect((await share()).state).toBe('waiting');
  await later();
  expect(chat.recovered.mock.calls.at(-1)![0]).toEqual([expect.objectContaining({ subtype: 'compass_card', deliveryStatus: 'failed' })]);
  answer = taken; posts = [];
  await later(300_000);
  expect(posts).toHaveLength(1);
  expect(chat.replayed).toHaveBeenCalledTimes(1);
  expect(await messageOutbox.pending(ALICE)).toEqual([]);
  await chat.view.unmount();
});

it('a token that could not be renewed: the card is called waiting, and the open chat sends it once', async () => {
  const chat = await openChat();
  const token = mockToken; mockToken = null;
  expect(await share()).toMatchObject({ state: 'waiting', message: expect.stringContaining("You don't need to share it again.") });
  await later();
  expect(posts).toEqual([]);
  mockToken = token;
  await later();
  expect(posts).toHaveLength(1);
  await chat.view.unmount();
});

it('a token that is missing for minutes makes no message wait longer: the next look after it returns sends it', async () => {
  const chat = await openChat();
  const token = mockToken; mockToken = null;
  expect((await share()).state).toBe('waiting');
  for (let look = 0; look < 30; look++) await later(10_000);
  expect(posts).toEqual([]);
  expect(await messageOutbox.pending(ALICE)).toEqual([expect.objectContaining({ state: 'retryable', attempts: 0, nextAttemptAt: 0 })]);
  mockToken = token;
  await later(10_000);
  expect(posts).toHaveLength(1);
  expect(await messageOutbox.pending(ALICE)).toEqual([]);
  await chat.view.unmount();
});

it('a message that could not leave the phone can be sent again by hand at once', async () => {
  const token = mockToken; mockToken = null;
  const send = () => sendMessage('chat', 'Hello', { clientId: 'by-hand' });
  for (let press = 0; press < 8; press++) expect(await send()).toMatchObject({ ok: false, errorKind: 'network_unreachable', retryable: true });
  mockToken = token;
  expect((await send()).ok).toBe(true);
  expect(posts.map(post => post.clientId)).toEqual(['by-hand']);
});

it('a request that left without a reply still waits before the next try', async () => {
  answer = offline;
  const send = () => sendMessage('chat', 'Hello', { clientId: 'by-hand' });
  expect(await send()).toMatchObject({ ok: false, errorKind: 'network_unreachable' });
  expect(await send()).toMatchObject({ ok: false, errorKind: 'rate_limited' });
  expect(posts).toHaveLength(1);
});

it('a mute that completes while the card is on its way does not hide the answer', async () => {
  answer = async () => { invalidateDiscoveryCaches(); return taken(); };
  expect(await share()).toEqual({ state: 'sent' });
  const chat = await openChat();
  await later(300_000);
  expect(posts).toHaveLength(1);
  await chat.view.unmount();
});

it('a mute that completes while a post reference is on its way does not turn it into "try again"', async () => {
  answer = async () => { invalidateDiscoveryCaches(); return taken(); };
  expect(await sendSharedReference('chat', { objectType: 'POST', objectId: 'post' }, null)).toEqual({ state: 'sent' });
  expect(posts).toHaveLength(1);
});

it('somebody who was blocked is not written to: the server refuses, and the card is not sent again by itself', async () => {
  const chat = await openChat();
  answer = offline; await share();
  invalidateDiscoveryCaches(); posts = [];
  answer = async () => ({ status: 403, json: { error: 'forbidden', message: 'You cannot message this user' } });
  await later(600_000);
  expect(posts).toHaveLength(1);
  answer = taken; // unblocked again: only the person may send it now
  await later(600_000);
  expect(posts).toHaveLength(1);
  expect(await messageOutbox.pending(ALICE)).toEqual([expect.objectContaining({ state: 'blocked' })]);
  await chat.view.unmount();
});

it.each([
  ['signed out', () => { emitObservedAuthEvent('SIGNED_OUT', null); mockToken = null; setDiscoveryViewerFromSession(null); }],
  ['another person signed in', () => { signIn('bob', 'two'); emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('bob', 'two')); }],
  ['the same person signed in anew', () => { signIn('alice', 'two'); emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('alice', 'two')); }],
])('nothing of an ended login is sent or shown, although the chat is still mounted: %s', async (_name, change) => {
  const chat = await openChat();
  answer = offline; await share();
  answer = taken; posts = []; chat.recovered.mockClear();
  change();
  await later(600_000);
  expect(posts).toEqual([]);
  expect(chat.recovered.mock.calls.flatMap(([held]) => held)).toEqual([]);
  await chat.view.unmount();
});

it('the account changes while a card is on its way: the next person is told nothing', async () => {
  answer = async () => { signIn('bob', 'two'); emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('bob', 'two')); return { status: 400, json: { error: 'invalid_payload', reason: 'card_source_required' } }; };
  expect(await share()).toEqual({ state: 'ended' });
});

it('a chat still mounted for one account leaves what the next person has waiting in the same chat alone', async () => {
  const chat = await openChat();
  signIn('bob', 'two'); emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('bob', 'two'));
  answer = offline;
  expect((await share()).state).toBe('waiting');
  answer = taken; posts = []; chat.recovered.mockClear();
  await later(600_000);
  expect(posts).toEqual([]);
  expect(chat.recovered).not.toHaveBeenCalled();
  await chat.view.unmount();
  await messageOutbox.clearOwner('bob');
});
