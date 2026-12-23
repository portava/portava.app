import { act, renderHook } from '@testing-library/react-native';
import type { TripPlanItem } from '../../../../types/models.ts';
import { useTripPlanMap, visibleMapStops } from '../useTripPlanMap.ts';

const stop = { tripId: 'trip', id: 'stop', lat: 45, lng: 17, locationIsPrivate: false } as TripPlanItem;
const plan = [stop];
const start = { viewer: 'first', enabled: true, items: plan };
function mount(read: (id: string) => Promise<TripPlanItem[]>) {
  return renderHook(({ viewer, enabled, items }: typeof start) =>
    useTripPlanMap('trip', viewer, items, enabled, read), { initialProps: start });
}

it('an empty map is final even if the timeline contains coordinates', async () => {
  const read = jest.fn(async () => []);
  const hook = await mount(read);
  await hook.rerender({ ...start });
  expect(hook.result.current).toMatchObject({ rows: [], failed: false, loading: false });
  expect(visibleMapStops('trip', hook.result.current.rows, plan)).toEqual([]);
  expect(read).toHaveBeenCalledTimes(1);
});

it('stops on failure and retries exactly once on request', async () => {
  const read = jest.fn(async () => plan).mockRejectedValueOnce(new Error('offline'));
  const hook = await mount(read);
  await hook.rerender({ ...start });
  expect(hook.result.current).toMatchObject({ rows: [], failed: true, loading: false });
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => hook.result.current.retry());
  expect(hook.result.current.rows).toEqual(plan);
  expect(read).toHaveBeenCalledTimes(2);
});

it('discards stale replies across viewers, plan changes, and map dismissal', async () => {
  let finish!: (rows: TripPlanItem[]) => void;
  const read = jest.fn(async () => [] as TripPlanItem[])
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce([{ ...stop, id: 'second' }]);
  const hook = await mount(read);
  await hook.rerender({ ...start, viewer: 'second' });
  await act(async () => finish(plan));
  expect(hook.result.current.rows[0]?.id).toBe('second');
  await hook.rerender({ ...start, viewer: 'second', items: [...plan] });
  expect(hook.result.current.rows).toEqual([]);
  await hook.rerender({ ...start, enabled: false });
  await hook.rerender({ ...start, viewer: '' });
  expect(read).toHaveBeenCalledTimes(3);
});

it('never promotes a filtered, private, unset or wrong-trip stop', () => {
  const other = { ...stop, id: 'other' };
  const unset = { ...stop, locationIsPrivate: undefined } as unknown as TripPlanItem;
  expect(visibleMapStops('trip', [other, unset, { ...stop, tripId: 'another' }, stop], plan)).toEqual(plan);
  expect(visibleMapStops('trip', plan, [{ ...stop, locationIsPrivate: true }])).toEqual([]);
});
