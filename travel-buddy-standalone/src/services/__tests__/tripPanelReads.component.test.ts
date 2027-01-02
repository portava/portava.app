// NOTE: the observed auth fixture supplies session events. Exercise real request ownership and panel validation.
jest.mock('../../lib/supabase.ts', () => require('./observedAuthStub.ts'));
import { fetchTripStructure } from '../../features/trips/planning/tripDecisions.ts';
import { fetchTripMapProjection, PROJECTION_LAYERS } from '../../features/trips/map/tripMapProjection.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { _resetTestSupabase, _setTestSupabase } from '../apiToken.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from './observedOwnerSessionFixture.ts';

const previous = { fetch: global.fetch, base: process.env.EXPO_PUBLIC_API_BASE_URL };
const api = jest.fn();
const sdk = jest.fn();
const structure = (tripId: string) => ({ tripId, stages: [], legs: [], commitments: [] });
const projection = (tripId: string) => ({
  tripId, generatedAt: new Date().toISOString(), projectionSchemaVersion: 1, freshness: 'live',
  ...Object.fromEntries(PROJECTION_LAYERS.map(key => [key, { status: 'ok', points: [] }])),
});
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
function gate<T>() {
  let release!: (value: T) => void;
  const promise = new Promise<T>(resolve => { release = resolve; });
  return { promise, release };
}
function login(user = 'one', session = 'first') {
  setDiscoveryViewerFromSession(user);
  seedObservedOwnerSession(user, session);
  const access_token = observedOwnerAccessToken(user, session);
  sdk.mockResolvedValue({ data: { session: { access_token, expires_at: Math.floor(Date.now() / 1000) + 3600 } } });
}

beforeEach(() => {
  global.fetch = api;
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  api.mockReset().mockImplementation(async (url: string) => {
    const [, , , id, panel] = new URL(url).pathname.split('/');
    return ok(panel === 'structure' ? structure(id) : projection(id));
  });
  sdk.mockReset();
  _setTestSupabase({ auth: { getSession: sdk } } as any);
  login();
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  _resetTestSupabase();
  global.fetch = previous.fetch;
  if (previous.base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = previous.base;
});

it('shares a single mount across four structure and two map readers, separating endpoints and trips', async () => {
  const result = await Promise.all([
    ...Array.from({ length: 4 }, () => fetchTripStructure('visit')),
    fetchTripMapProjection('visit'), fetchTripMapProjection('visit'), fetchTripStructure('other'),
  ]);
  expect(result.map(r => r.state)).toEqual(Array(7).fill('ok'));
  expect(result[6]).toMatchObject({ structure: { tripId: 'other' } });
  expect(api).toHaveBeenCalledTimes(3);
  for (const [, options] of api.mock.calls) expect(options).toMatchObject({ cache: 'no-store' });
  await fetchTripStructure('visit');
  expect(api).toHaveBeenCalledTimes(4);
});

it('starts a fresh read on a later refresh even while the previous response is pending', async () => {
  const pending = gate<unknown>();
  const started = gate<void>();
  api.mockResolvedValueOnce({ ok: true, status: 200, json: () => { started.release(); return pending.promise; } });
  const prior = fetchTripStructure('visit');
  await Promise.race([started.promise, prior.then(() => { throw new Error('No initial structure read'); })]);
  const next = await fetchTripStructure('visit');
  expect(next).toMatchObject({ state: 'ok', structure: { tripId: 'visit' } });
  expect(api).toHaveBeenCalledTimes(2);
  pending.release(structure('visit'));
  await prior;
});

it.each(['account', 'session', 'revocation', 'logout'])('withholds delayed private results after %s', async event => {
  const pending = gate<unknown>();
  const started = gate<void>();
  api.mockResolvedValue({ ok: true, status: 200, json: () => { started.release(); return pending.promise; } });
  const prior = [fetchTripStructure('visit'), fetchTripStructure('visit')];
  await Promise.race([started.promise, Promise.all(prior).then(() => { throw new Error('No shared structure read'); })]);
  if (event === 'account') login('two', 'other');
  if (event === 'session') login('one', 'second');
  if (event === 'revocation') invalidateDiscoveryCaches();
  if (event === 'logout') setDiscoveryViewerFromSession(null);
  pending.release(structure('visit'));
  for (const r of await Promise.all(prior)) expect(r).not.toHaveProperty('structure');
  expect(api).toHaveBeenCalledTimes(1);
  const next = await fetchTripStructure('visit');
  expect(next.state).toBe(event === 'logout' ? 'off' : 'ok');
  expect(api).toHaveBeenCalledTimes(event === 'logout' ? 1 : 2);
});

it('preserves unavailable, disabled and stale projection decisions and retries without a saved refusal', async () => {
  api.mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({}) });
  expect((await Promise.all([fetchTripStructure('visit'), fetchTripStructure('visit')])).map(r => r.state))
    .toEqual(['unavailable', 'unavailable']);
  expect(api).toHaveBeenCalledTimes(1);
  api.mockResolvedValueOnce({ ok: false, status: 404, json: async () => ({ error: 'feature_disabled' }) });
  expect((await fetchTripStructure('visit')).state).toBe('off');
  api.mockResolvedValueOnce(ok({ ...projection('visit'), freshness: 'stale' }));
  expect(await fetchTripMapProjection('visit')).toMatchObject({ state: 'unavailable', detail: 'TRIP_PROJECTION_STALE' });
  api.mockResolvedValueOnce(ok(structure('another')));
  expect((await fetchTripStructure('visit')).state).toBe('unavailable');
  api.mockResolvedValueOnce(ok(projection('another')));
  expect((await fetchTripMapProjection('visit')).state).toBe('unavailable');
  expect((await fetchTripMapProjection('visit')).state).toBe('ok');
});

it.each(['account', 'session', 'revocation', 'origin'])('separates simultaneous readers on a change of %s', async change => {
  const first = fetchTripMapProjection('visit');
  if (change === 'account') login('two', 'second');
  if (change === 'session') login('one', 'second');
  if (change === 'revocation') invalidateDiscoveryCaches();
  if (change === 'origin') process.env.EXPO_PUBLIC_API_BASE_URL = 'https://other.test';
  const next = await Promise.all([fetchTripMapProjection('visit'), fetchTripMapProjection('visit')]);
  expect(await first).toEqual({ state: 'off' });
  expect(next.map(r => r.state)).toEqual(['ok', 'ok']);
  expect(api).toHaveBeenCalledTimes(1);
  expect(api.mock.calls[0][0]).toBe(process.env.EXPO_PUBLIC_API_BASE_URL + '/api/trips/visit/map-projection');
});

it('refuses unknown map versions, missing layers and missing commitments without retaining them', async () => {
  api.mockResolvedValueOnce(ok({ ...projection('visit'), projectionSchemaVersion: 9 }));
  expect(await fetchTripMapProjection('visit')).toEqual({ state: 'unavailable', detail: 'TRIP_PROJECTION_SCHEMA_MISMATCH' });
  api.mockResolvedValueOnce(ok({ ...projection('visit'), [PROJECTION_LAYERS[0]]: undefined }));
  expect((await fetchTripMapProjection('visit')).state).toBe('unavailable');
  api.mockResolvedValueOnce(ok({ ...structure('visit'), commitments: undefined }));
  expect((await fetchTripStructure('visit')).state).toBe('unavailable');
  expect((await fetchTripStructure('visit')).state).toBe('ok');
});

it('does not request either private panel without a configured API', async () => {
  delete process.env.EXPO_PUBLIC_API_BASE_URL;
  expect(await fetchTripStructure('visit')).toEqual({ state: 'off' });
  expect(await fetchTripMapProjection('visit')).toEqual({ state: 'off' });
  expect(api).not.toHaveBeenCalled();
});
