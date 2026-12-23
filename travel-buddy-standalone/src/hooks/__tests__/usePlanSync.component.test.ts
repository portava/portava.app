import { act, renderHook } from '@testing-library/react-native';
import { usePlanSync } from '../usePlanSync.ts';
import { fetchTripPlan, type TripPlanResult } from '../../features/trips/planning/tripPlan.ts';

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (callback: () => void) => require('react').useEffect(callback, [callback]),
}));
jest.mock('../../features/trips/planning/tripPlan.ts', () => ({
  ...jest.requireActual('../../features/trips/planning/tripPlan.ts'),
  fetchTripPlan: jest.fn(),
}));

const read = jest.mocked(fetchTripPlan);
const stale = { items: [], canEdit: true };
const fresh = { items: [], canEdit: false };
beforeEach(() => { read.mockReset(); });

it.each(['different trip', 'disabled while refreshing', 'unmount'])('retires an older request on %s', async change => {
  let finish!: (data: TripPlanResult) => void;
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue(fresh);
  const onResult = jest.fn();
  const { result, rerender, unmount } = await renderHook(({ id, enabled }: { id: string; enabled: boolean }) =>
    usePlanSync(id, { enabled, onResult }), { initialProps: { id: 'a', enabled: true } });
  const old = result.current.syncNow;
  const first = old();
  if (change === 'unmount') await unmount();
  else {
    if (change === 'disabled while refreshing') {
      await rerender({ id: 'a', enabled: false });
      await result.current.syncNow();
      expect(read).toHaveBeenCalledTimes(1);
    }
    await rerender({ id: change === 'different trip' ? 'b' : 'a', enabled: true });
    await result.current.syncNow();
    expect(onResult).toHaveBeenCalledWith(fresh);
  }
  await act(async () => { finish(stale); await first; });
  expect(onResult).not.toHaveBeenCalledWith(stale);
  expect(read).toHaveBeenCalledTimes(change === 'unmount' ? 1 : 2);
});

it.each([true, false])('hands over a read that a write overtook as outdated and reads again (overtaken: %s)', async overtaken => {
  let finish!: (data: TripPlanResult) => void;
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockResolvedValue(fresh);
  const onResult = jest.fn();
  const onOutdated = jest.fn();
  const writes = { current: 0 };
  const { result } = await renderHook(() => usePlanSync('a', { onResult, onOutdated, writes }));
  const first = result.current.syncNow();
  if (overtaken) writes.current++;
  await act(async () => { finish(stale); await first; });
  expect(onOutdated.mock.calls).toEqual(overtaken ? [[stale]] : []);
  expect(onResult.mock.calls).toEqual([[overtaken ? fresh : stale]]);
  expect(read).toHaveBeenCalledTimes(overtaken ? 2 : 1);
});
