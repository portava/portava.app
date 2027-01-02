/**
 * usePassportProjection: a Passport that somebody is reading, and a connection that breaks for a moment.
 *
 * The rule stays: a read that failed takes the Passport's preview away. It is never kept because nobody could be asked.
 * What was wrong is that a lost connection counted as failed in the same instant, while a slow one had ten seconds. Since
 * the open page asks every 25 seconds, two seconds in a lift closed the memory somebody was looking at.
 */
import { act, renderHook } from '@testing-library/react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

// NOTE: intentionally exhaustive — simulated SDK events drive the real session observer.
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../services/apiToken.ts', () => ({
  ...jest.requireActual('../../services/apiToken.ts'),
  freshToken: jest.fn(async () => require('../../services/__tests__/observedOwnerSessionFixture.ts').observedOwnerAccessToken(mockActor, mockSession)),
}));

import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { bumpSocialVersion } from '../useSocialVersion.ts';
import { usePassportProjection } from '../usePassportProjection.ts';
import { useProjectionKeptFresh } from '../useProjectionKeptFresh.ts';
import { __clearMemoryCache, projectionStorageKey } from '../passportProjectionCache.ts';

const mai = '11111111-1111-4111-8111-111111111111';
const someone = '22222222-2222-4222-8222-222222222222';
const me = '33333333-3333-4333-8333-333333333333';
let mockActor = me;
let mockSession = 'initial';

const answer = (over: object = {}, id = mai) => ({ ok: true, status: 200, json: async () => ({ projection: {
  userId: id, identity: { userId: id, handle: 'mai', name: 'Mai Sample' }, viewerContext: id === me ? 'self' : 'following',
  memories: [{ id: 'm1', title: 'Lanterns' }], upcomingPlans: [{ tripId: 't1', title: 'Hoi An' }],
  travelerState: { state: 'traveling', label: 'Traveling', city: 'Hoi An' },
  capabilities: { actions: { can_follow: true, can_message: true } }, sharedContext: null, ...over,
} }) });
const refusal = (status: number) => ({ ok: false, status, json: async () => ({}) });
const lost = () => { throw new TypeError('Network request failed'); };

let respond: () => unknown;
let asked = 0;
/** The login that each question went out with. */
let asWhom: string[] = [];
const realFetch = global.fetch, base = process.env.EXPO_PUBLIC_API_BASE_URL;
const seconds = (n: number) => act(async () => { await jest.advanceTimersByTimeAsync(n * 1000); });

beforeEach(async () => {
  mockActor = me; mockSession = 'initial'; asked = 0; asWhom = []; respond = () => answer();
  __clearMemoryCache();
  await AsyncStorage.clear();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession(me);
  seedObservedOwnerSession(me, 'initial');
  global.fetch = jest.fn(async (_url: string, init: { headers: { Authorization: string } }) => {
    asked += 1;
    asWhom.push(JSON.parse(atob(init.headers.Authorization.split('.')[1]!)).session_id);
    return respond();
  }) as unknown as typeof fetch;
  jest.useFakeTimers();
});
afterEach(async () => {
  await require('@testing-library/react-native').cleanup();
  jest.useRealTimers();
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  global.fetch = realFetch;
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
});

async function open({ id = mai, kept = false } = {}) {
  const hook = await renderHook(() => {
    const projection = usePassportProjection(id);
    useProjectionKeptFresh(projection, kept);
    return projection;
  });
  await seconds(0);
  return hook;
}
type Hook = Awaited<ReturnType<typeof open>>;
const reload = (hook: Hook) => act(async () => { hook.result.current.reload(); await jest.advanceTimersByTimeAsync(0); });
const seen = (hook: Hook) => ({ memories: hook.result.current.data?.memories.length ?? null, plans: hook.result.current.data?.upcomingPlans.length ?? null });
const ALL = { memories: 1, plans: 1 }, NOTHING = { memories: null, plans: null };

it('a short loss of signal takes nothing off a Passport that is open', async () => {
  const hook = await open({ kept: true });
  await seconds(24);
  respond = lost; // from the 24th to the 31st second
  const during: object[] = [];
  for (let i = 0; i < 7; i += 1) { await seconds(1); during.push(seen(hook)); }
  expect(new Set(during.map(one => JSON.stringify(one)))).toEqual(new Set([JSON.stringify(ALL)]));
  // The buttons and the place end with their half minute, connection or not.
  expect(hook.result.current.data?.actions.can_message).toBe(false);
  expect(hook.result.current.data?.travelerState).toBeNull();
  respond = () => answer();
  await seconds(4);
  expect(seen(hook)).toEqual(ALL);
  expect(hook.result.current.data?.actions.can_message).toBe(true);
  expect(hook.result.current.error).toBeNull();
});

it('without a connection everything goes after the ten seconds that one question may take, also from memory', async () => {
  const hook = await open();
  respond = lost;
  await reload(hook);
  await seconds(8);
  expect(seen(hook)).toEqual(ALL);
  await seconds(2);
  expect(seen(hook)).toEqual(NOTHING);
  expect(hook.result.current).toMatchObject({ loading: false, error: 'Could not verify this Passport. Try again.' });
  expect(asked).toBe(1 + 4);
  await seconds(60);
  expect(asked).toBe(1 + 4);

  await hook.unmount();
  respond = () => new Promise(() => {});
  expect(seen(await open())).toEqual(NOTHING);
});

it('a question that waits is not given more than its ten seconds', async () => {
  const hook = await open();
  respond = () => new Promise(() => {});
  await reload(hook);
  await seconds(9);
  expect(seen(hook)).toEqual(ALL);
  await seconds(1.1);
  expect(seen(hook)).toEqual(NOTHING);
  expect(asked).toBe(2);
});

it('nor is a later question: lost first, then silent, ends at the same moment', async () => {
  const hook = await open();
  respond = lost;
  await reload(hook);
  respond = () => new Promise(() => {});
  await seconds(9);
  expect(seen(hook)).toEqual(ALL);
  await seconds(1.1);
  expect(seen(hook)).toEqual(NOTHING);
});

// The account gate answers 503 when it cannot read the account: that is a refusal, not a bad connection.
it.each([401, 403, 404, 429, 500, 503])('an answer of %d takes everything at once, and is not asked again', async status => {
  const hook = await open();
  respond = () => refusal(status);
  await reload(hook);
  expect(seen(hook)).toEqual(NOTHING);
  // Only a no about this login or this Passport takes the rest of the page as well (app/passport/[username]).
  expect(hook.result.current.refused).toBe(({ 401: 'login', 403: 'login', 404: 'gone' } as Record<number, string>)[status] ?? null);
  await seconds(20);
  expect(asked).toBe(2);
});

it('what was refused is one no: it is not repeated while it is asked again, and an answer ends it', async () => {
  const hook = await open();
  expect(hook.result.current.refused).toBeNull();
  respond = () => refusal(403);
  await reload(hook);
  expect(hook.result.current.refused).toBe('login');
  respond = () => new Promise(() => {});
  await reload(hook);
  expect(hook.result.current).toMatchObject({ refused: null, loading: true, data: null });
  await seconds(10.1);
  expect(hook.result.current).toMatchObject({ refused: null, data: null, error: 'Could not verify this Passport. Try again.' });
  respond = () => answer();
  await reload(hook);
  expect(hook.result.current.refused).toBeNull();
  expect(seen(hook)).toEqual(ALL);
});

it.each([
  ['a block', () => answer({ restricted: { reason: 'blocked' } }), 'blocked'],
  ['a Passport that is private now', () => answer({ restricted: { reason: 'private' } }), 'private'],
  // The server takes the identity off a card that is closed because the account is gone.
  ['an account that is gone', () => answer({ restricted: { reason: 'account_unavailable' }, identity: null }), 'gone'],
  ['another person', () => answer({}, someone), null],
  ['words that cannot be read', () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } }), null],
])('%s takes everything at once', async (_name, reply, refused) => {
  const hook = await open();
  respond = reply;
  await reload(hook);
  expect(seen(hook)).toEqual(NOTHING);
  expect(hook.result.current.error).toBeTruthy();
  expect(hook.result.current.refused).toBe(refused);
});

it('a refusal that comes when the connection is back takes everything at once', async () => {
  const hook = await open();
  respond = lost;
  await reload(hook);
  expect(seen(hook)).toEqual(ALL);
  respond = () => refusal(403);
  await seconds(1.6);
  expect(seen(hook)).toEqual(NOTHING);
  await seconds(20);
  expect(asked).toBe(1 + 2);
});

it.each(['another account', 'signed out', 'unfollowed'])('%s while it waits: nothing stays, and the old question is not put again', async kind => {
  const hook = await open();
  respond = lost;
  await reload(hook);
  expect(seen(hook)).toEqual(ALL);
  respond = () => new Promise(() => {});
  await act(async () => {
    if (kind === 'unfollowed') bumpSocialVersion();
    else {
      if (kind === 'another account') { mockActor = someone; mockSession = 'other'; }
      setDiscoveryViewerFromSession(kind === 'signed out' ? null : mockActor);
      emitObservedAuthEvent(kind === 'signed out' ? 'SIGNED_OUT' : 'SIGNED_IN', kind === 'signed out' ? null : observedOwnerSession(mockActor, mockSession));
    }
  });
  expect(seen(hook)).toEqual(NOTHING);
  const before = asWhom.length;
  await seconds(9);
  expect(seen(hook)).toEqual(NOTHING);
  // Another login asks for itself. Nothing is asked for the one that is gone, and nothing twice for one that stayed.
  expect(asWhom.slice(before)).toEqual(asWhom.slice(before).filter(session => session === 'other' && kind === 'another account'));
});

it('with nothing on the page it says so at once', async () => {
  respond = lost;
  const hook = await open();
  expect(hook.result.current).toMatchObject({ data: null, loading: false, error: 'Could not verify this Passport. Try again.' });
  await seconds(20);
  expect(asked).toBe(1);
});

it('a page that was left asks nothing more', async () => {
  const hook = await open();
  respond = lost;
  await reload(hook);
  await hook.unmount();
  await seconds(20);
  expect(asked).toBe(2);
});

it('the own Passport from the copy on the phone: the same ten seconds, then the copy goes too', async () => {
  respond = () => answer({}, me);
  await (await open({ id: me })).unmount();
  __clearMemoryCache(); // the app was ended
  expect(await AsyncStorage.getItem(projectionStorageKey(me))).toBeTruthy();
  let first = true;
  respond = () => (first ? (first = false, new Promise((_, no) => { setTimeout(() => no(new TypeError('Network request failed')), 500); })) : lost());
  const hook = await open({ id: me });
  await seconds(8);
  expect(seen(hook)).toEqual(ALL);
  expect(await AsyncStorage.getItem(projectionStorageKey(me))).toBeTruthy();
  await seconds(3);
  expect(seen(hook)).toEqual(NOTHING);
  expect(await AsyncStorage.getItem(projectionStorageKey(me))).toBeNull();
});
