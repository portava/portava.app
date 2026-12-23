/**
 * A reply to a Highlight whose answer was lost. The server may have written it,
 * so the person is told to look, and the next press carries the same id.
 *
 * The real reply, the real request with its deadline and the real tries; only
 * the network and the account are synthetic.
 */
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from './observedOwnerSessionFixture.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';

// NOTE: intentionally exhaustive — exercise the real observer against a controlled SDK.
jest.mock('../../lib/supabase.ts', () => require('./observedAuthStub.ts'));
let mockToken: string | null = '';
jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: async () => { if (mockToken === 'lost') throw new TypeError('Network request failed'); return mockToken; } }));

import { sendHighlightReply } from '../highlightReply.ts';

const HIGHLIGHT = '22222222-2222-4222-8222-222222222222';
const AUTHOR = 'author';
const LOOK = { state: 'unconfirmed', title: 'Not confirmed', message: 'We could not confirm it. Look in the chat before sending again.' };
const lost = () => { throw new TypeError('Network request failed'); };
const answer = (status: number, json: unknown) => () => ({ ok: status < 300, status, json: async () => json });
const stored = answer(200, { threadId: 'chat' });
const SENT = { state: 'sent', threadId: 'chat' };
const originalOrigin = process.env.EXPO_PUBLIC_API_BASE_URL;
const originalFetch = global.fetch;
let answers: (() => unknown)[];
let bodies: Record<string, unknown>[];
let run = 0;
/** The chat list; null is no answer. */
let chats: object[] | null;
let degraded: string[] | undefined;
let capabilities: unknown;
const chatWith = (id: string, over = {}) => ({ id: 'chat', threadType: 'direct', title: null, otherMembers: [{ id }], isE2ee: false, lastMessagePreview: { body: 'Hi', msgType: 'text' }, ...over });

function signIn(id: string) { mockToken = observedOwnerAccessToken(id, 's'); setDiscoveryViewerFromSession(id); seedObservedOwnerSession(id, 's'); }
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  signIn(`me-${++run}`); // the tries of one account live as long as the app
  answers = []; bodies = []; chats = []; degraded = undefined; capabilities = null;
  global.fetch = jest.fn(async (url: string, init: RequestInit) => {
    if (url === 'https://api.test/api/me/threads') return chats ? { ok: true, status: 200, json: async () => ({ threads: chats, degraded }) } : lost();
    if (url === 'https://api.test/api/threads/chat/capabilities') return capabilities ? { ok: true, status: 200, json: async () => capabilities } : lost();
    expect(url).toBe(`https://api.test/api/highlights/${HIGHLIGHT}/reply`);
    bodies.push(JSON.parse(String(init.body)));
    return answers.shift()!();
  }) as unknown as typeof fetch;
});
afterEach(() => {
  global.fetch = originalFetch; disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  if (originalOrigin === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = originalOrigin;
});
const send = (text = 'Where is this?') => sendHighlightReply(HIGHLIGHT, AUTHOR, text);

it('a lost answer is not called a failure; the same text keeps its id until it is confirmed', async () => {
  answers = [lost, stored, stored];
  expect(await send()).toEqual(LOOK);
  expect(await send()).toEqual(SENT);
  expect(await send()).toEqual(SENT);
  expect(bodies[0]).toEqual({ message: 'Where is this?', clientId: expect.stringMatching(/^[A-Za-z0-9._:-]{8,64}$/) });
  expect(bodies[1]).toEqual(bodies[0]);
  expect(bodies[2]!.clientId).not.toBe(bodies[0]!.clientId);
});

it('another text is another reply', async () => {
  answers = [lost, stored];
  await send(); await send('Which street?');
  expect(bodies[1]!.clientId).not.toBe(bodies[0]!.clientId);
});

it.each([['a gateway that gave up', answer(504, {})], ['a server that broke off', answer(500, { error: 'db_error', message: 'Failed to send reply' })], ['a timeout of the server', answer(408, {})],
  ['an answer that cannot be read', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('x'); } })], ['a yes that names no chat', answer(200, {})]])(
  '%s says nothing about the reply', async (_name, result) => {
    answers = [result];
    expect(await send()).toEqual(LOOK);
  });

it('a refused repetition does not turn the first, unknown try into a failure', async () => {
  answers = [lost, answer(429, { error: 'rate_limited', message: 'Slow down' })];
  await send();
  expect(await send()).toEqual(LOOK);
});

it('a mute elsewhere, which only makes Discovery read again, does not make a second reply', async () => {
  let finish!: () => void;
  answers = [() => new Promise((resolve) => { finish = () => resolve(stored()); }), stored];
  const first = send();
  while (!finish) await new Promise((resolve) => setTimeout(resolve, 0));
  invalidateDiscoveryCaches(); finish();
  expect(await first).toEqual(LOOK);
  expect(await send()).toEqual(SENT);
  expect(bodies[1]!.clientId).toBe(bodies[0]!.clientId);
});

it('a reply that was unsent since is not called sent, and the next one is new', async () => {
  answers = [lost, answer(200, { threadId: 'chat', idempotentReplay: true, deleted: true }), stored];
  await send();
  expect(await send()).toMatchObject({ state: 'failed', title: 'Not sent', message: expect.stringMatching(/removed it from the chat/) });
  expect(await send()).toEqual(SENT);
  expect(bodies[2]!.clientId).not.toBe(bodies[1]!.clientId);
});

it('two presses at once make one request', async () => {
  answers = [stored];
  const [first, second] = await Promise.all([send(), send()]);
  expect([first, second]).toEqual([SENT, { state: 'ended' }]);
  expect(bodies).toHaveLength(1);
});

it('somebody who signs in meanwhile is told nothing', async () => {
  let fail!: () => void;
  answers = [() => new Promise((_resolve, reject) => { fail = () => reject(new TypeError('Network request failed')); })];
  const first = send();
  while (!fail) await new Promise((resolve) => setTimeout(resolve, 0));
  signIn('other'); fail();
  expect(await first).toEqual({ state: 'ended' });
});

it.each([
  ['with the reason of the server', answer(403, { error: 'forbidden', message: 'You cannot send messages to this user' }), 'You cannot send messages to this user'],
  ['that was made before anything was written', answer(503, { error: 'degraded_unavailable', message: 'We could not check.' }), 'We could not check.'],
])('CONTROL: a definite refusal %s is one', async (_name, result, message) => {
  answers = [result];
  expect(await send()).toEqual({ state: 'failed', title: 'Could not send reply', message });
});

it.each([null, 'lost'])('CONTROL: a reply that never left the phone is a failure (login %s)', async (token) => {
  mockToken = token;
  expect(await send()).toMatchObject({ state: 'failed' });
  expect(bodies).toEqual([]);
});

const facts = (isE2ee: boolean | null) => ({ capabilities: {}, conversation: { isE2ee } });
it('the author’s chat is encrypted: the words stay on the phone', async () => {
  chats = [chatWith('somebody', { id: 'other' }), chatWith(AUTHOR, { isE2ee: true })];
  expect(await send()).toEqual({ state: 'refused', title: "Couldn't share", message: "This chat is encrypted, and this can't be shared there yet. Nothing was sent." });
  expect(bodies).toEqual([]);
});

it.each([
  ['the list has no answer', () => { chats = null; }],
  ['the list could not be read in full', () => { degraded = ['blocks']; }],
  ['an older server names no encryption, and the chat gives no answer', () => { chats = [chatWith(AUTHOR, { isE2ee: undefined })]; }],
  ['a chat without a message may just be turning encrypted', () => { chats = [chatWith(AUTHOR, { lastMessagePreview: null })]; capabilities = facts(true); }],
])('%s: nothing is sent', async (_name, arrange) => {
  arrange();
  expect(await send()).toMatchObject({ message: expect.stringMatching(/othing was sent/) });
  expect(bodies).toEqual([]);
});

it.each([
  ['an ordinary chat', () => { chats = [chatWith(AUTHOR)]; }],
  ['an older server, and the chat says it is not encrypted', () => { chats = [chatWith(AUTHOR, { isE2ee: undefined })]; capabilities = facts(false); }],
  ['an encrypted chat with somebody else', () => { chats = [chatWith('somebody', { isE2ee: true })]; }],
])('CONTROL: %s takes the reply', async (_name, arrange) => {
  arrange(); answers = [stored];
  expect(await send()).toEqual(SENT);
  expect(bodies).toHaveLength(1);
});

it('a first try without an answer stays unknown when the next one cannot be checked', async () => {
  answers = [lost];
  await send();
  chats = null;
  expect(await send()).toEqual(LOOK);
  expect(bodies).toHaveLength(1);
});
