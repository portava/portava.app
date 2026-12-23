import { act, renderHook } from '@testing-library/react-native';
import { useTripSafeReturn } from '../../features/trips/planning/useTripSafeReturn.ts';

const mockRead = jest.fn();
jest.mock('../../services/safeReturn.ts', () => ({
  ...jest.requireActual('../../services/safeReturn.ts'),
  getActiveSession: () => mockRead(),
}));
const active = {id: 'first', status: 'active', tripId: 't'};
const missed = {...active, status: 'missed'};

beforeEach(() => { jest.useFakeTimers(); mockRead.mockReset(); });
afterEach(() => { jest.useRealTimers(); });

it('keeps a running session through unavailable and rejected polls and accepts a real empty answer', async () => {
  mockRead.mockResolvedValueOnce({session: missed}).mockResolvedValueOnce({session: null, unavailable: true})
    .mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({session: null});
  const view = await renderHook(() => useTripSafeReturn('a', 1, 't'));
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
  const view = await renderHook(() => useTripSafeReturn('a', 1, 't'));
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

it('withdraws the previous session immediately when the account epoch changes', async () => {
  mockRead.mockResolvedValueOnce({session: active}).mockResolvedValueOnce({session: null, unavailable: true});
  const view = await renderHook((epoch: number) => useTripSafeReturn('a', epoch, 't'), {initialProps: 1});
  const old = view.result.current;
  expect(old.session).toEqual(active);
  await view.rerender(2);
  expect(view.result.current.session).toBeNull();
  await act(async () => { old.update(old.session); await old.refresh(); });
  expect(view.result.current.session).toBeNull();
  expect(mockRead).toHaveBeenCalledTimes(2);
  await view.unmount();
});
