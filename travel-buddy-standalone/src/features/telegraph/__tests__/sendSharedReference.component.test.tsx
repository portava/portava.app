/**
 * CB89 — a post shared as a reference, and the answer is lost.
 *
 * The request may have been carried out, so the person is told to look and not
 * to send it again, and a second press carries the same id. The sheet, the share
 * client and the request with its deadline are the real ones; only the network
 * and the account are synthetic.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../../services/__tests__/observedOwnerSessionFixture.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../services/discoveryViewerScope.ts';

// NOTE: intentionally exhaustive — exercise the real observer against a controlled SDK.
jest.mock('../../../lib/supabase.ts', () => require('../../../services/__tests__/observedAuthStub.ts'));
let mockToken = '';
jest.mock('../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../services/apiToken.ts'), freshToken: async () => mockToken }));
// NOTE: the native safe-area provider is unavailable in the test renderer.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stub — its own suite covers saving a post.
jest.mock('../../../components/PostSaveDestinationPanel.tsx', () => ({ PostSaveDestinationPanel: () => null }));
// NOTE: intentional stub — the post may be shared; only sending it is tested.
jest.mock('../../../services/posts.ts', () => ({ capturePostShare: () => ({ check: async () => true, isCurrent: () => true }) }));
// NOTE: intentional stub — only the chat list matters here; no message goes through the outbox.
jest.mock('../../../services/messaging.ts', () => ({
  getMyThreads: async () => ({ ok: true, data: { threads: [{ id: 'chat', title: 'Cebu crew', threadType: 'group', otherMembers: [], unreadCount: 0, isE2ee: false }] } }),
  sendMessage: jest.fn(), openDirectThread: jest.fn(), cancelPendingMessage: jest.fn(),
}));
// NOTE: intentional stub — no traveler search in this test.
jest.mock('../../../services/follows.ts', () => ({ searchUsers: jest.fn() }));

import { ShareSheet } from '../../../components/ShareSheet.tsx';

const POST = '00000000-0000-4000-8000-000000000001';
const LOOK = ['Not confirmed', 'We could not confirm it. Look in the chat before sending again.'];
const lost = () => { throw new TypeError('Network request failed'); };
const answer = (status: number, json: unknown) => () => ({ ok: status < 300, status, json: async () => json });
const stored = answer(201, { id: 'm1' });
const originalOrigin = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalFetch = global.fetch;
let answers: (() => unknown)[];
let bodies: Record<string, unknown>[];
let alert: jest.SpyInstance;

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  mockToken = observedOwnerAccessToken('me', 's');
  setDiscoveryViewerFromSession('me'); seedObservedOwnerSession('me', 's');
  answers = []; bodies = [];
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe('https://api.test/api/threads/chat/share');
    bodies.push(JSON.parse(String(init.body)));
    return answers.shift()!();
  }) as unknown as typeof fetch;
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});
afterEach(() => {
  alert.mockRestore(); global.fetch = originalFetch;
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  if (originalOrigin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = originalOrigin;
});

const onClose = jest.fn();
const said = () => alert.mock.calls.map((call) => call.slice(0, 2));
async function open() {
  onClose.mockReset();
  await render(<ShareSheet visible postId={POST} telegraphObject={{ objectType: 'POST', objectId: POST }} onClose={onClose} />);
  await fireEvent.press(screen.getByText('Send in a chat'));
  await fireEvent.press(await screen.findByText('Cebu crew'));
}
async function send(times: number) {
  await fireEvent.press(screen.getByText('Send'));
  await waitFor(() => expect(alert).toHaveBeenCalledTimes(times));
}

it('a lost answer is not called a failure, and a second press carries the same id', async () => {
  answers = [lost, stored];
  await open();
  await send(1);
  expect(said()).toEqual([LOOK]);
  expect(onClose).not.toHaveBeenCalled();
  await send(2);
  expect(said()[1]![0]).toBe('Sent!');
  expect(bodies[0]).toEqual({ objectType: 'POST', objectId: POST, caption: null, clientId: expect.stringMatching(/^[A-Za-z0-9._:-]{8,64}$/) });
  expect(bodies[1]).toEqual(bodies[0]);
});

it('the id also survives a mute elsewhere, which only makes Discovery read again', async () => {
  let fail!: () => void;
  answers = [() => new Promise((_resolve, reject) => { fail = () => reject(new TypeError('Network request failed')); }), stored];
  await open();
  void fireEvent.press(screen.getByText('Send'));
  await waitFor(() => expect(bodies).toHaveLength(1));
  await act(async () => { invalidateDiscoveryCaches(); });
  await act(async () => { fail(); });
  await waitFor(() => expect(said()).toEqual([LOOK]));
  await send(2);
  expect(bodies[1]!.clientId).toBe(bodies[0]!.clientId);
});

it.each([['a gateway that gave up', answer(504, {})], ['a server that broke off', answer(500, { error: 'db_error' })], ['an answer that cannot be read', () => ({ ok: true, status: 201, json: async () => { throw new SyntaxError('x'); } })]])(
  '%s says nothing about the message', async (_name, result) => {
    answers = [result];
    await open();
    await send(1);
    expect(said()).toEqual([LOOK]);
  });

it('a refused repetition does not turn the first, unknown try into a failure', async () => {
  answers = [lost, answer(429, { error: 'rate_limited' })];
  await open();
  await send(1); await send(2);
  expect(said()).toEqual([LOOK, LOOK]);
});

it.each([
  ['with the reason of the server', answer(403, { error: 'forbidden', message: 'You cannot share this object' }), ['Could not send', 'You cannot share this object']],
  ['while messaging is switched off, which another try does not change', answer(404, { error: 'feature_disabled', message: 'Messaging is temporarily disabled' }), ['Could not send', 'Messaging is temporarily disabled']],
  ['that was made before anything was written', answer(503, { error: 'degraded_unavailable' }), ['Could not send', 'Something went wrong. Please try again.']],
])('CONTROL: a definite refusal %s is one', async (_name, result, words) => {
  answers = [result];
  await open();
  await send(1);
  expect(said()).toEqual([words]);
});

it('CONTROL: another note, and another opening of the sheet, are another share', async () => {
  answers = [lost, stored, stored];
  await open();
  await send(1);
  await fireEvent.changeText(screen.getByPlaceholderText('Add a note (optional)…'), 'Tonight?');
  await send(2);
  await screen.unmount();
  await open();
  await send(3);
  expect(new Set(bodies.map((body) => body.clientId)).size).toBe(3);
});

it('a share that was unsent before its repetition arrived is not called sent', async () => {
  answers = [lost, answer(200, { id: 'm1', deleted: true, idempotentReplay: true }), stored];
  await open();
  await send(1); await send(2);
  expect(said()[1]).toEqual(['Not shared', 'This was shared here before and then removed from the chat, so nothing was sent now. To send it as a new message, share it again.']);
  expect(onClose).not.toHaveBeenCalled();
  await send(3);
  expect(said()[2]![0]).toBe('Sent!');
  expect(bodies[1]!.clientId).toBe(bodies[0]!.clientId);
  expect(bodies[2]!.clientId).not.toBe(bodies[0]!.clientId);
});
