/**
 * A Discovery request without a token makes the viewer anonymous while the account is still signed in. The trip crew
 * map must not call that "No crew members yet": it asks, says when there is no answer, and asks again. The real hook,
 * service, observer and Discovery scope run here; only the token, the network and the SDK are replaced.
 */
import { act, renderHook } from '@testing-library/react-native';
import { useTripCrewMap } from '../useTripCrewMap.ts';
import { freshToken } from '../../services/apiToken.ts';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerAccessToken, observedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../services/apiToken.ts', () => ({ ...jest.requireActual('../../services/apiToken.ts'), freshToken: jest.fn() }));
// NOTE: intentionally narrow. The screen has the focus throughout.
jest.mock('expo-router', () => ({ useFocusEffect: (start: () => () => void) => require('react').useEffect(start, [start]) }));

const token = freshToken as jest.Mock;
const fetchMock = jest.fn();
const realFetch = global.fetch;
const crew = { featureEnabled: true, totalCount: 1, members: [{ userId: 'mate', liveShareActive: true, liveShareExpiresAt: new Date(Date.now() + 3_600_000).toISOString() }] };
const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
beforeAll(() => { global.fetch = fetchMock; });
afterAll(() => { global.fetch = realFetch; });
beforeEach(() => {
  jest.useFakeTimers();
  setDiscoveryViewerFromSession('me');
  seedObservedOwnerSession('me', 's');
  token.mockReset().mockResolvedValue(observedOwnerAccessToken('me', 's'));
  fetchMock.mockReset().mockImplementation(async (_url: string, init: { headers: Record<string, string> }) => init.headers.Authorization
    ? { ok: true, status: 200, json: async () => crew } : { ok: false, status: 401, json: async () => ({ error: 'unauthenticated', message: 'Missing or malformed Authorization header' }) }); // the server's own words
});
afterEach(() => { jest.useRealTimers(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

it('no token for a moment: a failure with a reason, asked again on time, and the crew returns with the token', async () => {
  const view = await renderHook(() => useTripCrewMap('trip'));
  await pass(0);
  expect(view.result.current.totalCount).toBe(1);
  token.mockResolvedValue(null);
  await act(async () => { openDiscoveryLease(null); });
  await pass(0);
  expect(view.result.current).toMatchObject({ members: [], loading: false, error: 'Could not refresh crew locations.' });
  const asked = fetchMock.mock.calls.length;
  await pass(30_000);
  expect(fetchMock.mock.calls.length).toBe(asked + 1);
  token.mockResolvedValue(observedOwnerAccessToken('me', 's'));
  await pass(30_000);
  expect(view.result.current).toMatchObject({ totalCount: 1, error: null });
});

it('a refusal without words of its own is not told as a change of settings', async () => {
  fetchMock.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: 'forbidden' }) });
  const view = await renderHook(() => useTripCrewMap('trip'));
  await pass(0);
  expect(view.result.current).toMatchObject({ members: [], error: 'Could not load crew locations.' });
});

it('never sends another account\'s token for this one', async () => {
  token.mockResolvedValue(observedOwnerAccessToken('other', 'o'));
  await renderHook(() => useTripCrewMap('trip'));
  await pass(0);
  expect(token).toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

it('after signing out it shows nothing, asks nothing, and drops an answer that is on its way', async () => {
  const view = await renderHook(() => useTripCrewMap('trip'));
  await pass(0);
  let answer!: (value: unknown) => void;
  fetchMock.mockReset().mockImplementation(() => new Promise((yes) => { answer = yes; }));
  await act(async () => { setDiscoveryViewerFromSession(null); }); // the order of the app's own sign-out
  await pass(0);
  await act(async () => { emitObservedAuthEvent('SIGNED_OUT', null); setDiscoveryViewerFromSession(null); });
  answer({ ok: true, status: 200, json: async () => crew });
  const asked = fetchMock.mock.calls.length;
  await pass(61_000);
  expect(view.result.current).toMatchObject({ members: [], totalCount: 0, loading: false, error: null });
  expect(fetchMock.mock.calls.length).toBe(asked);
});

it('an answer for one account is not shown to the next one', async () => {
  openDiscoveryLease(null);
  let answer!: (value: unknown) => void;
  fetchMock.mockReset().mockImplementationOnce(() => new Promise((yes) => { answer = yes; })).mockImplementation(() => new Promise(() => {}));
  const view = await renderHook(() => useTripCrewMap('trip'));
  await pass(0);
  await act(async () => { emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('other', 'o')); });
  answer({ ok: true, status: 200, json: async () => crew });
  await pass(0);
  expect(view.result.current.members).toEqual([]);
});
