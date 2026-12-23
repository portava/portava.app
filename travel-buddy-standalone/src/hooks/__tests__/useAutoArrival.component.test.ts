/**
 * A stop is marked as arrived without a press only while the person lets others see where they are: everybody on the
 * route sees the arrival and its time.
 */
import { act, renderHook } from '@testing-library/react-native';
import { ASK_AGAIN_MS, useAutoArrival, type AutoArrivalInput } from '../useAutoArrival.ts';
import { getMyLocationPrivacy } from '../../services/map.ts';

jest.mock('../../services/map.ts', () => ({ ...jest.requireActual('../../services/map.ts'), getMyLocationPrivacy: jest.fn() }));

const settings = getMyLocationPrivacy as jest.Mock, markArrived = jest.fn(async (_stop: string) => {});
const open = { locationMode: 'nearby', sharingPaused: false };
const stops = [{ id: 'near', lat: 0, lng: 0 }, { id: 'far', lat: 50, lng: 0 }];
const input = (over: Partial<AutoArrivalInput> = {}): AutoArrivalInput =>
  ({ started: true, lat: 0, lng: 0, stops, markArrived, distance: (a, _b, c) => Math.abs(a - c) * 10, ...over });
const start = async (over: Partial<AutoArrivalInput> = {}) => {
  const hook = await renderHook((props: AutoArrivalInput) => useAutoArrival(props), { initialProps: input(over) });
  await act(async () => {});
  return { hook, move: async (next: Partial<AutoArrivalInput>) => { await hook.rerender(input(next)); await act(async () => {}); } };
};
let now = 1_000_000;
beforeEach(() => { now = 1_000_000; jest.spyOn(Date, 'now').mockImplementation(() => now); settings.mockReset().mockResolvedValue(open); markArrived.mockReset().mockResolvedValue(undefined); });
afterEach(() => jest.restoreAllMocks());

it('marks the stop within 80 m once, and not one that is farther away', async () => {
  const { hook, move } = await start();
  expect(markArrived.mock.calls).toEqual([['near']]);
  now += ASK_AGAIN_MS; await move({ lat: 1 });
  expect(markArrived).toHaveBeenCalledTimes(1);
  expect(hook.result.current.heldBack).toBeNull();
});

it.each([
  ['paused', { locationMode: 'nearby', sharingPaused: true }],
  ['mode Off', { locationMode: 'off', sharingPaused: false }],
  ['not readable', null],
])('marks nothing while sharing is %s, and names the stop', async (_name, answer) => {
  settings.mockResolvedValue(answer);
  const { hook } = await start();
  expect(markArrived).not.toHaveBeenCalled();
  expect(hook.result.current.heldBack).toBe('near');
});

it('marks it later when sharing is on again, without asking at every new position', async () => {
  settings.mockResolvedValue({ ...open, sharingPaused: true });
  const { hook, move } = await start();
  settings.mockResolvedValue(open);
  now += ASK_AGAIN_MS - 1; await move({ lat: 1 });
  expect(settings).toHaveBeenCalledTimes(1);
  now += 1; await move({ lat: 2 });
  expect(markArrived.mock.calls).toEqual([['near']]);
  expect(hook.result.current.heldBack).toBeNull();
});

it('tries again after a failed save, and does nothing before the start, without a position or after leaving', async () => {
  markArrived.mockRejectedValueOnce(new Error('offline'));
  const first = await start();
  now += ASK_AGAIN_MS; await first.move({ lat: 1 });
  expect(markArrived).toHaveBeenCalledTimes(2);
  await first.hook.unmount(); settings.mockClear(); markArrived.mockClear();
  for (const over of [{ started: false }, { lat: null }]) { const { hook } = await start(over); await hook.unmount(); }
  expect(settings).not.toHaveBeenCalled();
  let tell: (value: unknown) => void = () => {};
  settings.mockReturnValue(new Promise(resolve => { tell = resolve; }));
  const left = await start(); await left.hook.unmount();
  await act(async () => { tell(open); });
  expect(markArrived).not.toHaveBeenCalled();
});
