/**
 * From the server's answer to what the map says about a layover, through the real request (census-trips TR425): what is a
 * failed read, and what is only no layover.
 */
// NOTE: the observed auth fixture supplies session events. Exercise real request ownership and panel validation.
jest.mock('../../../../lib/supabase.ts', () => require('../../../../services/__tests__/observedAuthStub.ts'));
import { setDiscoveryViewerFromSession } from '../../../../services/discoveryViewerScope.ts';
import { _resetTestSupabase, _setTestSupabase } from '../../../../services/apiToken.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../../../services/__tests__/observedOwnerSessionFixture.ts';
import { layoversNotDrawn, layoversUnread, ownLayovers } from '../tripLayoverPoints.ts';
import { PROJECTION_LAYERS, fetchTripMapProjection } from '../tripMapProjection.ts';

const previous = { fetch: global.fetch, base: process.env.EXPO_PUBLIC_API_BASE_URL };
const api = jest.fn();
const LAYOVER = { id: 's1', kind: 'layover', lat: 51.47, lng: -0.4543, label: 'London (LHR)', meta: { sessionId: 's1', startsAt: '2027-06-02T11:00:00.000Z', endsAt: '2027-06-02T17:00:00.000Z', underWay: false, iata: 'LHR' } };
const body = (over: Record<string, unknown>) => ({
  tripId: 't1', generatedAt: new Date().toISOString(), projectionSchemaVersion: 1, freshness: 'live',
  ...Object.fromEntries(PROJECTION_LAYERS.map((key) => [key, { status: 'ok', items: [] }])), ...over,
});

beforeEach(() => {
  global.fetch = api;
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  setDiscoveryViewerFromSession('one');
  seedObservedOwnerSession('one', 'first');
  _setTestSupabase({ auth: { getSession: async () => ({ data: { session: { access_token: observedOwnerAccessToken('one', 'first'), expires_at: Math.floor(Date.now() / 1000) + 3600 } } }) } } as never);
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  _resetTestSupabase();
  global.fetch = previous.fetch;
  if (previous.base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = previous.base;
});

const reading = async (status: number, answer: unknown) => {
  api.mockReset().mockResolvedValue({ ok: status === 200, status, json: async () => answer });
  const read = await fetchTripMapProjection('t1');
  const p = read.state === 'ok' ? read.projection : null;
  return { drawn: p ? ownLayovers(p).map((l) => l.title) : [], left: p ? layoversNotDrawn(p).map((l) => l.title) : [], unread: layoversUnread(read) };
};

it('a layover, one that cannot be placed, none, and an older server', async () => {
  expect(await reading(200, body({ safetyPoints: { status: 'ok', items: [LAYOVER] } }))).toEqual({ drawn: ['Your layover in London (LHR)'], left: [], unread: false });
  expect(await reading(200, body({ layoversNotDrawn: [{ id: 's2', label: 'QQQ', iata: 'QQQ', reason: 'airport_has_no_known_position' }] }))).toEqual({ drawn: [], left: ['Your layover at QQQ'], unread: false });
  expect(await reading(200, body({}))).toEqual({ drawn: [], left: [], unread: false });
});

it('a layer or an answer that did not come is a failed read; a trip the viewer is not on is none', async () => {
  const nothing = { drawn: [], left: [] };
  expect(await reading(200, body({ safetyPoints: { status: 'unread', reason: 'your layovers on this trip could not be read' }, layoversNotDrawn: [] }))).toEqual({ ...nothing, unread: true });
  expect(await reading(503, { error: 'degraded_unavailable' })).toEqual({ ...nothing, unread: true });
  for (const status of [403, 404]) expect(await reading(status, { error: 'forbidden' })).toEqual({ ...nothing, unread: false });
  api.mockReset().mockRejectedValue(new Error('offline'));
  expect(layoversUnread(await fetchTripMapProjection('t1'))).toBe(true);
});
