/**
 * useRoutePlan — a poll that fails for the moment keeps the route; a definite
 * answer takes it away; and what was read for one account is never another's.
 */
import { act, renderHook } from '@testing-library/react-native';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';

const mockFetchPlan = jest.fn();
const mockFetchMembers = jest.fn();
// NOTE: intentionally exhaustive — the three calls the hook makes.
jest.mock('../../services/routePlan.ts', () => ({
  fetchRoutePlan: (...a: unknown[]) => mockFetchPlan(...a),
  fetchRoutePlanMembers: (...a: unknown[]) => mockFetchMembers(...a),
  patchRoutePlanStop: jest.fn(),
}));

import { useRoutePlan } from '../useRoutePlan.ts';

const route = (title: string) => ({ plan: { id: 'rp-1', title, tripId: 'trip' }, stops: [], legs: [] });
const failure = (status?: number) => Object.assign(new Error(status === 404 ? 'Route plan not found' : 'Could not check your sign-in.'), { status });
const poll = () => act(async () => { await jest.advanceTimersByTimeAsync(10_000); });

async function open() {
  const view = await renderHook((id: string) => useRoutePlan({ planId: id }), { initialProps: 'rp-1' });
  await act(async () => {});
  return view;
}

beforeEach(() => {
  jest.useFakeTimers();
  _resetDiscoveryViewerScopeForTests();
  setDiscoveryViewerFromSession('alice');
  mockFetchPlan.mockReset().mockResolvedValue(route('Old town'));
  mockFetchMembers.mockReset().mockResolvedValue({ members: [{ userId: 'u' }], totalStops: 0, arrivedCount: 0 });
});
afterEach(() => { jest.useRealTimers(); });

it.each([['the sign-in service did not answer', 503], ['too many requests', 429], ['no connection', undefined]])(
  'keeps the route when %s, says so, and clears that with the next answer', async (_why, status) => {
    const { result } = await open();
    expect(result.current.plan?.plan.title).toBe('Old town');
    mockFetchPlan.mockRejectedValue(failure(status));
    await poll();
    expect(result.current).toMatchObject({ refreshFailed: true, error: null, loading: false });
    expect(result.current.plan?.plan.title).toBe('Old town');
    expect(result.current.memberProgress?.members).toHaveLength(1);
    mockFetchPlan.mockResolvedValue(route('New town'));
    await poll();
    expect(result.current.refreshFailed).toBe(false);
    expect(result.current.plan?.plan.title).toBe('New town');
  });

it.each([401, 403, 404])('a definite %s takes the route and its people away', async (status) => {
  const { result } = await open();
  mockFetchPlan.mockRejectedValue(failure(status));
  await poll();
  expect(result.current).toMatchObject({ plan: null, memberProgress: null, refreshFailed: false });
  expect(result.current.error).toBeTruthy();
});

it('a first read that fails is an error, and the next poll can still bring the route', async () => {
  mockFetchPlan.mockRejectedValueOnce(failure(503));
  const { result } = await open();
  expect(result.current).toMatchObject({ plan: null, loading: false, error: 'Could not check your sign-in.' });
  await poll();
  expect(result.current).toMatchObject({ error: null });
  expect(result.current.plan?.plan.title).toBe('Old town');
});

it('an answer older than the one on screen changes nothing', async () => {
  const { result } = await open();
  let late!: (error: Error) => void;
  mockFetchPlan.mockReturnValueOnce(new Promise((_yes, no) => { late = no; }));
  await poll();
  mockFetchPlan.mockResolvedValue(route('New town'));
  await poll();
  await act(async () => { late(failure(404)); });
  expect(result.current.plan?.plan.title).toBe('New town');
});

it('another account sees nothing of the previous one, not even from a late answer or when its own read fails', async () => {
  const { result } = await open();
  let late!: (value: unknown) => void;
  mockFetchPlan.mockReturnValueOnce(new Promise((yes) => { late = yes; }));
  await poll();
  mockFetchPlan.mockRejectedValue(failure(503));
  await act(async () => { setDiscoveryViewerFromSession('bob'); });
  expect(result.current).toMatchObject({ plan: null, memberProgress: null });
  await act(async () => { late(route('Of alice')); });
  await poll();
  expect(result.current).toMatchObject({ plan: null, memberProgress: null, refreshFailed: false });
});
