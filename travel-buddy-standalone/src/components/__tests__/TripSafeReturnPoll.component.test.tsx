import { act, renderHook } from '@testing-library/react-native';
import { useTripSafeReturn } from '../../features/trips/planning/useTripSafeReturn.ts';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';

const mockRead = jest.fn();
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
jest.mock('../../services/safeReturn.ts', () => ({
  ...jest.requireActual('../../services/safeReturn.ts'),
  getActiveSession: (context: unknown) => mockRead(context),
}));
const active = {id: 'first', status: 'active', tripId: 't'};
const missed = {...active, status: 'missed'};

beforeEach(() => {
  jest.useFakeTimers(); mockRead.mockReset();
  setDiscoveryViewerFromSession('a'); seedObservedOwnerSession('a', 'one');
});
afterEach(() => { jest.useRealTimers(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); });

it('keeps a running session through unavailable and rejected polls and accepts a real empty answer', async () => {
  mockRead.mockResolvedValueOnce({session: missed}).mockResolvedValueOnce({session: null, unavailable: true})
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({session: null});
  const view = await renderHook(() => useTripSafeReturn('a', 't'));
  expect(view.result.current.asking).toBe(true);
  await act(async () => view.result.current.dismiss());
  for (const session of [missed, missed, null]) {
    await act(async () => { await jest.advanceTimersByTimeAsync(60000); });
    expect(view.result.current.session).toEqual(session);
    expect(view.result.current.asking).toBe(false);
  }
  expect(mockRead).toHaveBeenCalledTimes(4);
  await view.unmount();
  await jest.advanceTimersByTimeAsync(60000);
  expect(mockRead).toHaveBeenCalledTimes(4);
});

it('starts a fresh read after setup and ignores older answers after setup and stop', async () => {
  let finish!: (r: unknown) => void;
  mockRead.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce({session: active});
  const view = await renderHook(() => useTripSafeReturn('a', 't'));
  await act(async () => view.result.current.refresh());
  await act(async () => { finish({session: null}); });
  expect(view.result.current.session).toEqual(active);
  mockRead.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await act(async () => { void view.result.current.refresh(); });
  await act(async () => view.result.current.update(null));
  await act(async () => { finish({session: missed}); });
  expect(view.result.current.session).toBeNull();
  expect(view.result.current.asking).toBe(false);
  expect(mockRead).toHaveBeenCalledTimes(3);
  await view.unmount();
});

// The page itself is given the new login a little later, once the old one's storage is cleared.
it.each([['of another account', 'b'], ['of the same account', 'a']])('withdraws the timer at a new login %s, before the page is replaced', async (_name, next) => {
  mockRead.mockResolvedValueOnce({session: active}).mockResolvedValue({session: null, unavailable: true});
  const view = await renderHook(() => useTripSafeReturn('a', 't'));
  const old = view.result.current;
  expect(old.session).toEqual(active);
  let finish!: (r: unknown) => void;
  mockRead.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await act(async () => { void old.refresh(); });
  await act(async () => { setDiscoveryViewerFromSession(next); emitObservedAuthEvent('SIGNED_IN', observedOwnerSession(next, 'two')); });
  if (next === 'a') await view.rerender({}); // the app's session context draws the page again
  expect(view.result.current.session).toBeNull();
  await act(async () => { finish({session: missed}); old.update(old.session); await old.refresh(); });
  expect(view.result.current.session).toBeNull();
  expect(view.result.current.asking).toBe(false);
  await view.unmount();
});

it('never reads for a login that is not the viewer of the page', async () => {
  mockRead.mockResolvedValue({session: active});
  const view = await renderHook(() => useTripSafeReturn('a', 't'));
  mockRead.mockClear();
  await act(async () => { setDiscoveryViewerFromSession('b'); emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('b', 'two')); });
  await act(async () => { await jest.advanceTimersByTimeAsync(60000); });
  expect(mockRead).not.toHaveBeenCalled();
  expect(view.result.current.session).toBeNull();
  await view.unmount();
});

it('keeps the timer and the question when a token refresh fails, and reads on for the same login', async () => {
  mockRead.mockResolvedValue({session: missed});
  const view = await renderHook(() => useTripSafeReturn('a', 't'));
  await act(async () => { openDiscoveryLease(null); });
  expect(view.result.current.session).toEqual(missed);
  expect(view.result.current.asking).toBe(true);
  await act(async () => { await jest.advanceTimersByTimeAsync(60000); });
  expect(mockRead).toHaveBeenCalledTimes(2);
  expect(mockRead).toHaveBeenLastCalledWith({owner: expect.objectContaining({ownerId: 'a', sessionId: 'one'})});
  await act(async () => { setDiscoveryViewerFromSession('a'); });
  expect(view.result.current.session).toEqual(missed);
  await view.unmount();
});
