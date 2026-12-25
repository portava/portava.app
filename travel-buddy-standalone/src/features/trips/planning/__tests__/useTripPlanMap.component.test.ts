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

it('brings the viewer\'s own layover along from the plan, without a place and without waiting for the shared map; nobody else\'s', async () => {
  const layover = { ...stop, id: 'row', creatorId: 'first', sourceType: 'layover_session', sourceId: 's1', lat: null, lng: null, locationIsPrivate: true } as unknown as TripPlanItem;
  const hidden = { ...layover, id: 'with a private place', lat: 51, lng: 0 };
  const items = [stop, layover, { ...layover, id: 'theirs', creatorId: 'second' }, { ...hidden, id: 'with a public place', locationIsPrivate: false }, hidden];
  let finish!: (rows: TripPlanItem[]) => void;
  const hook = await renderHook(() => useTripPlanMap('trip', 'first', items, true, read));
  function read() { return new Promise<TripPlanItem[]>(resolve => { finish = resolve; }); }
  expect(hook.result.current).toMatchObject({ rows: [layover, hidden], loading: true });
  await act(async () => finish(plan));
  expect(hook.result.current).toMatchObject({ rows: [stop, layover, hidden], loading: false });
  expect(visibleMapStops('trip', hook.result.current.rows, items)).toEqual([stop, layover, hidden]);
  expect(visibleMapStops('trip', hook.result.current.rows, plan)).toEqual([stop]); // the day or the kind that was picked leaves it out
});

it('never promotes a filtered, private, unset or wrong-trip stop', () => {
  const other = { ...stop, id: 'other' };
  const unset = { ...stop, locationIsPrivate: undefined } as unknown as TripPlanItem;
  expect(visibleMapStops('trip', [other, unset, { ...stop, tripId: 'another' }, stop], plan)).toEqual(plan);
  expect(visibleMapStops('trip', plan, [{ ...stop, locationIsPrivate: true }])).toEqual([]);
});
