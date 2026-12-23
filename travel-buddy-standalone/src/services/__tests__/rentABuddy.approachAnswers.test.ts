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

const session = { listener: null as null | ((event: string, session: unknown) => void), token: null as string | null };
(globalThis as Record<string, unknown>).__approachSession = session;
/** The two modules that need a phone: the sign-in client, and the key store behind the device headers. */
const stubs: Record<string, string> = {
  'lib/supabase.ts': `const s = globalThis.__approachSession;
    export const isSupabaseConfigured = true; export const authedClient = () => null;
    export const supabase = { auth: {
      onAuthStateChange(l) { s.listener = l; return { data: { subscription: { unsubscribe() {} } } }; },
      getSession: async () => ({ data: { session: null } }),
      refreshSession: async () => ({ data: { session: s.token ? { access_token: s.token } : null } }),
    } };`,
  'rabDevice.ts': 'export const rabDeviceHeaders = async () => ({});',
};
registerHooks({
  resolve(specifier, context, next) {
    const name = Object.keys(stubs).find((file) => specifier.endsWith(`/${file}`));
    return name ? { url: `data:text/javascript,${encodeURIComponent(stubs[name]!)}`, shortCircuit: true } : next(specifier, context);
  },
});
let approachAction: typeof import('../rentABuddy.ts').approachAction;
let owner: typeof import('../messagingOwnerRequest.ts');
before(async () => { ({ approachAction } = await import('../rentABuddy.ts')); owner = await import('../messagingOwnerRequest.ts'); });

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
