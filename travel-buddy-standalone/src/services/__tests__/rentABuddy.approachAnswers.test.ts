/**
 * What the approach panel gets for a request without an answer: a 401 to a request that had no token to send (while the
 * same account is signed in), and a request that stays open. After signing out, the 401 is a refusal.
 *
 * Run: node --import tsx/esm --test src/services/__tests__/rentABuddy.approachAnswers.test.ts
 */
import { registerHooks } from 'node:module';
import { afterEach, before, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { isTemporaryFailure } from '../../lib/refreshFailure.ts';
import { setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import * as bookingErrors from '../rentABuddyBookingErrors.ts';

const session = { listener: null as null | ((event: string, session: unknown) => void), token: null as string | null };
(globalThis as Record<string, unknown>).__approachSession = session;
/** The two modules that need a phone: the sign-in client, and the key store behind the device headers. */
// File-backed ESM works when Node loads a dependency through require()
// as well as when it uses import(). A data URL may be read as a filename.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.endsWith('/lib/supabase.ts') || specifier.endsWith('/rabDevice.ts')) {
      return { url: new URL('./fixtures/approachPhone.mjs', import.meta.url).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
let approachAction: typeof import('../rentABuddy.ts').approachAction;
let delay: typeof import('../rentABuddy.ts');
let owner: typeof import('../messagingOwnerRequest.ts');
before(async () => { ({ approachAction } = delay = await import('../rentABuddy.ts')); owner = await import('../messagingOwnerRequest.ts'); });

const jwt = `e30.${btoa(JSON.stringify({ sub: 'me', session_id: 's' }))}.x`;
const realFetch = globalThis.fetch;
const signOut = () => { session.listener!('SIGNED_OUT', null); setDiscoveryViewerFromSession(null); };
beforeEach(() => {
  session.token = null;
  setDiscoveryViewerFromSession('me');
  owner.disposeMessagingOwnerObserver(); owner.initializeMessagingOwnerObserver();
  session.listener!('SIGNED_IN', { access_token: jwt, user: { id: 'me' } });
});
afterEach(() => { globalThis.fetch = realFetch; });
const answer401 = (meanwhile = () => {}) => { globalThis.fetch = (async () => { meanwhile(); return { ok: false, status: 401, json: async () => ({ error: 'unauthenticated' }) }; }) as never; };
const temporary = async (action: 'read' | 'publish') => isTemporaryFailure(await approachAction('b', action));

it('no token for a moment is no answer; a 401 to a token that was sent is a refusal', async () => {
  answer401();
  assert.deepEqual([await temporary('read'), await temporary('publish')], [true, true]);
  session.token = jwt;
  assert.deepEqual([await temporary('read'), await temporary('publish')], [false, false]);
});

it('signed out before the request, or while it is on its way: a refusal', async () => {
  answer401(signOut);
  assert.equal(await temporary('read'), false);
  answer401();
  assert.deepEqual([await temporary('read'), await temporary('publish')], [false, false]);
});

it('a request that stays open ends as no answer, Stop as well', async () => {
  session.token = jwt;
  const signals: AbortSignal[] = [];
  globalThis.fetch = ((_url: string, init: RequestInit) => { signals.push(init.signal!); return new Promise(() => {}); }) as never;
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const open = [approachAction('b', 'read'), approachAction('b', 'publish'), approachAction('b', 'stop')];
    for (let i = 0; i < 100 && signals.length < 3; i += 1) await new Promise((yes) => setImmediate(yes));
    assert.equal(signals.length, 3);
    mock.timers.tick(10_000);
    assert.deepEqual((await Promise.all(open)).map(isTemporaryFailure), [true, true, true]);
    assert.ok(signals.every((signal) => signal.aborted));
  } finally { mock.timers.reset(); }
});

it('Stop says whether the connection failed or the server refused', async () => {
  session.token = jwt;
  const stop = async () => isTemporaryFailure(await approachAction('b', 'stop'));
  globalThis.fetch = (async () => { throw new TypeError('Network request failed'); }) as never;
  assert.equal(await stop(), true);
  for (const [status, temporary] of [[503, true], [403, false]] as const) {
    globalThis.fetch = (async () => ({ ok: false, status, json: async () => ({}) })) as never;
    assert.equal(await stop(), temporary, String(status));
  }
});

/** Everything the delay panel can send. */
const delayActions = () => [
  delay.changeLateRescue('b', 'close', 1, 2), delay.changeLateRescue('b', 'report', 1, 2, null), delay.setCashRescueWait('b', 1, 2, 5),
  delay.verifyRescueMeetup('b', 1, 2, 60, 100, null), delay.verifyRescueMeetup('b', 1, 2, 1, 100, null, true),
];

it('an action of the delay panel that stays open ends as no answer, and is sent once', async () => {
  session.token = jwt;
  const signals: AbortSignal[] = [];
  globalThis.fetch = ((_url: string, init: RequestInit) => { signals.push(init.signal!); return new Promise(() => {}); }) as never;
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const open = delayActions();
    for (let i = 0; i < 100 && signals.length < open.length; i += 1) await new Promise((yes) => setImmediate(yes));
    mock.timers.tick(10_000);
    const ended: unknown[] = [];
    for (const one of open) void one.then((r) => ended.push(bookingErrors.noReply(r)));
    for (let i = 0; i < 100 && ended.length < open.length; i += 1) await new Promise((yes) => setImmediate(yes));
    assert.deepEqual(ended, open.map(() => true));
    assert.equal(signals.length, open.length);
    assert.ok(signals.every((signal) => signal.aborted));
  } finally { mock.timers.reset(); }
});

it('a refusal of a delay action is a refusal, a broken connection is no answer', async () => {
  session.token = jwt;
  globalThis.fetch = (async () => ({ ok: false, status: 409, json: async () => ({ error: 'rescue_changed' }) })) as never;
  assert.deepEqual((await Promise.all(delayActions())).map((r) => !r.ok && [r.error, bookingErrors.noReply(r)]), delayActions().map(() => ['rescue_changed', false]));
  globalThis.fetch = (async () => { throw new TypeError('Network request failed'); }) as never;
  assert.ok((await Promise.all(delayActions())).every((r) => bookingErrors.noReply(r)));
});
