/**
 * CB122 — an event shared from the message field, and the answer is lost.
 *
 * The message may be in the chat, so it is not called a failure, and the next try
 * carries the same id. The confirm, the share client and the request are the real
 * ones; only the network, the account and the dialog are synthetic.
 */
import { Alert } from 'react-native';
import { act, waitFor } from '@testing-library/react-native';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../../../services/__tests__/observedOwnerSessionFixture.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../../../services/discoveryViewerScope.ts';

// NOTE: intentionally exhaustive — exercise the real observer against a controlled SDK.
jest.mock('../../../../lib/supabase.ts', () => require('../../../../services/__tests__/observedAuthStub.ts'));
let mockToken = '';
jest.mock('../../../../services/apiToken.ts', () => ({ ...jest.requireActual('../../../../services/apiToken.ts'), freshToken: async () => mockToken }));

import { confirmShareObject, sharedObjectName } from '../confirmShareObject.ts';
import { newShareAttempts, type ShareAttempts } from '../../../../features/telegraph/sharing/shareAttempts.ts';

const EVENT = { objectType: 'EVENT' as const, objectId: 'ev-lantern' };
const LOOK = ['Not confirmed', 'We could not confirm it. Look in the chat before sending again.'];
const lost = () => { throw new TypeError('Network request failed'); };
const answer = (status: number, json: unknown) => () => ({ ok: status < 300, status, json: async () => json });
const stored = answer(201, { id: 'm1' });
const originalOrigin = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalFetch = global.fetch;
let answers: (() => unknown)[];
let bodies: Record<string, unknown>[];
let alert: jest.SpyInstance;
/** What the server says about the chat's encryption; null: it does not answer. It does not tell somebody who may not write there. */
let encrypted: boolean | null | 'may not write';
let asked: number;
/** Of the chat that is open. */
let attempts: ShareAttempts;

beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  mockToken = observedOwnerAccessToken('me', 's');
  setDiscoveryViewerFromSession('me'); seedObservedOwnerSession('me', 's');
  answers = []; bodies = []; attempts = newShareAttempts(); encrypted = false; asked = 0;
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    if (url === 'https://api.test/api/threads/chat/capabilities') {
      asked += 1;
      if (encrypted === null) return lost();
      if (encrypted === 'may not write') return answer(200, { capabilities: { canSendMessage: false }, degraded: false, conversation: { memberCount: null, isE2ee: null, degraded: false } })();
      return answer(200, { capabilities: {}, conversation: { memberCount: 2, isE2ee: encrypted, degraded: false } })();
    }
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

/** Everything that was said, without the question itself. */
const said = () => alert.mock.calls.filter(([title]) => title !== 'Share this event?').map((call) => call.slice(0, 2));
/** A tap on the chip; returns the Share button of its question. */
function tap(): () => void {
  confirmShareObject('chat', EVENT, 'Share Event: Lantern Festival', attempts);
  return alert.mock.calls.at(-1)![2].find((button: { text: string }) => button.text === 'Share').onPress;
}
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
async function share() { tap()(); await settle(); }

it('a lost answer is not called a failure, and the next try carries the same id', async () => {
  answers = [lost, stored];
  await share();
  expect(said()).toEqual([LOOK]);
  expect(JSON.stringify(said())).not.toMatch(/was not shared|try again/i);
  await share();
  expect(said()).toEqual([LOOK]);
  expect(bodies[0]).toEqual({ ...EVENT, caption: null, clientId: expect.stringMatching(/^[A-Za-z0-9._:-]{8,64}$/) });
  expect(bodies[1]).toEqual(bodies[0]);
});

it('one that had arrived after all is said to be there, not passed over in silence', async () => {
  answers = [lost, answer(200, { id: 'm1', idempotentReplay: true, createdAt: '2026-12-23T10:00:00Z' })];
  await share(); await share();
  expect(said()).toEqual([LOOK, ['Already in the chat', expect.stringContaining('nothing new was sent now')]]);
});

it('a share after a confirmed one is a new message', async () => {
  answers = [lost, stored, stored];
  await share(); await share(); await share();
  expect(bodies).toHaveLength(3);
  expect(bodies[1]!.clientId).toBe(bodies[0]!.clientId);
  expect(bodies[2]!.clientId).not.toBe(bodies[0]!.clientId);
});

it.each(['while the first is on its way', 'after the first has arrived'])('two quick taps make one message; the second question is answered %s', async (when) => {
  let finish!: () => void;
  answers = [() => new Promise((resolve) => { finish = () => resolve(stored()); }), stored];
  const [first, second] = [tap(), tap()];
  first();
  await waitFor(() => expect(finish).toBeDefined());
  if (when === 'while the first is on its way') second();
  await act(async () => { finish(); });
  await settle();
  if (when !== 'while the first is on its way') second();
  await settle();
  expect(bodies).toHaveLength(1);
  expect(said()).toEqual([]);
});

it('a mute that completes meanwhile does not make a stored share look like a failed one', async () => {
  let finish!: () => void;
  answers = [() => new Promise((resolve) => { finish = () => resolve(stored()); })];
  tap()();
  await waitFor(() => expect(finish).toBeDefined());
  await act(async () => { invalidateDiscoveryCaches(); finish(); });
  await settle();
  expect(said()).toEqual([]);
});

it('somebody who signs in meanwhile is told nothing', async () => {
  let fail!: () => void;
  answers = [() => new Promise((_resolve, reject) => { fail = () => reject(new TypeError('Network request failed')); })];
  tap()();
  await waitFor(() => expect(fail).toBeDefined());
  await act(async () => { setDiscoveryViewerFromSession('other'); seedObservedOwnerSession('other', 't'); fail(); });
  await settle();
  expect(said()).toEqual([]);
});

it.each([
  ['with the reason of the server', answer(403, { error: 'forbidden', message: 'You cannot share this object' }), ['Could not send', 'You cannot share this object']],
  ['that was made before anything was written', answer(503, { error: 'degraded_unavailable' }), ['Could not send', 'Something went wrong. Please try again.']],
])('CONTROL: a definite refusal %s is one', async (_name, result, words) => {
  answers = [result];
  await share();
  expect(said()).toEqual([words]);
});

it.each([
  [true, ["Couldn't share", "This chat is encrypted, and this can't be shared there yet. Nothing was sent."]],
  [null, ['Could not send', 'We could not check whether this chat is encrypted, so nothing was sent. Please try again.']],
  ['may not write', ['Could not send', "You can't send messages in this chat, so nothing was sent."]],
] as const)('asks first whether the chat is encrypted (%s), and tells the server nothing of the event', async (state, words) => {
  encrypted = state;
  await share();
  expect(asked).toBe(1);
  expect(bodies).toEqual([]);
  expect(said()).toEqual([words]);
  encrypted = false; answers = [stored];
  await share();
  expect(bodies).toHaveLength(1);
});

it('a chat that the server refuses as encrypted gets the same words, not the ones of the server', async () => {
  answers = [answer(422, { error: 'e2ee_thread', message: 'This conversation is end-to-end encrypted; structured messages cannot be sent into it yet' })];
  await share();
  expect(said()).toEqual([["Couldn't share", "This chat is encrypted, and this can't be shared there yet. Nothing was sent."]]);
});

const other = () => { setDiscoveryViewerFromSession('other'); seedObservedOwnerSession('other', 't'); mockToken = observedOwnerAccessToken('other', 't'); };

it('a question that somebody else answers after signing in sends nothing', async () => {
  answers = [stored];
  const yes = tap();
  other();
  yes();
  await settle();
  expect(asked).toBe(0);
  expect(bodies).toEqual([]);
  expect(said()).toEqual([]);
});

it('nor is it sent in the name of somebody who signs in while the chat is being checked', async () => {
  answers = [stored];
  tap()();
  other();
  await settle();
  expect(asked).toBe(1);
  expect(bodies).toEqual([]);
  expect(said()).toEqual([]);
});

it('a share that was unsent meanwhile is not called shared, and the next one is a new message', async () => {
  answers = [lost, answer(200, { id: 'm1', deleted: true, idempotentReplay: true }), stored];
  await share(); await share();
  expect(said()).toEqual([LOOK, ['Not shared', 'This was shared here before and then removed from the chat, so nothing was sent now. To send it as a new message, share it again.']]);
  await share();
  expect(said()).toHaveLength(2);
  expect(bodies[1]!.clientId).toBe(bodies[0]!.clientId);
  expect(bodies[2]!.clientId).not.toBe(bodies[0]!.clientId);
});

it('asks about the event by its own name, without the prefix of any language', () => {
  expect(['Share Event: Dinner 7:30', '이벤트 공유: Dinner 7:30', '分享活动：Dinner 7:30'].map(sharedObjectName)).toEqual(['Dinner 7:30', 'Dinner 7:30', 'Dinner 7:30']);
});
