/**
 * How the map of a trip comes by the viewer's own layover (census-trips TR425): when it asks, what it keeps, and whose it is.
 */
import { act, renderHook, waitFor } from '@testing-library/react-native';

import { comeBack, leave } from '../../layover/__tests__/pageFocus.ts';
import type { ProjectionRead } from '../tripMapProjection.ts';
import { useTripLayoverPins } from '../useTripLayoverPins.ts';

let mockAccount = 'ana';
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useFocusEffect: (effect: () => void) => jest.requireActual('../../layover/__tests__/pageFocus.ts').useFocusEffect(effect) }));
// Which account is signed in is an input here; the focus half of the module is the real one.
jest.mock('../../../../hooks/usePrivateSurfaceKey.ts', () => ({ ...jest.requireActual('../../../../hooks/usePrivateSurfaceKey.ts'), usePrivateSurfaceKey: () => mockAccount }));

const H = 3_600_000;
const pin = (id: string, endsInMs = 6 * H) => ({ id, kind: 'layover', lat: 51.47, lng: -0.4543, label: 'London (LHR)', meta: { sessionId: id, endsAt: new Date(Date.now() + endsInMs).toISOString(), iata: 'LHR' } });
const answer = (...items: unknown[]): ProjectionRead => ({ state: 'ok', projection: { safetyPoints: { status: 'ok', items }, layoversNotDrawn: [] } as never });
const FAILED: ProjectionRead = { state: 'unavailable', detail: 'HTTP 503' };

type Props = { tripId: string | null };
const start = async (load: jest.Mock, tripId: string | null = 't1') => renderHook(({ tripId: id }: Props) => useTripLayoverPins(id, load as never), { initialProps: { tripId } });
const ids = (r: { current: { objects: { id: string }[] } }) => r.current.objects.map((o) => o.id);

beforeEach(() => { mockAccount = 'ana'; comeBack(); });
afterEach(() => { jest.useRealTimers(); });

it('asks when the map is in front, and again when it comes back there; without a trip it does not ask', async () => {
  const load = jest.fn(async () => answer(pin('s1')));
  const { result } = await start(load);
  await waitFor(() => expect(ids(result)).toEqual(['trip_layover:s1']));
  await act(async () => { leave(); });
  expect(load).toHaveBeenCalledTimes(1);
  load.mockResolvedValue(answer());
  await act(async () => { comeBack(); });
  await waitFor(() => expect(ids(result)).toEqual([]));
  expect(load).toHaveBeenCalledTimes(2);

  const none = jest.fn();
  await start(none, null);
  expect(none).not.toHaveBeenCalled();
});

it('a failed read keeps the last answer and says that it is not the newest; a first one says that nothing is known', async () => {
  const load = jest.fn(async (): Promise<ProjectionRead> => answer(pin('s1')));
  const { result } = await start(load);
  await waitFor(() => expect(ids(result)).toEqual(['trip_layover:s1']));
  for (const fail of [async () => FAILED, async () => { throw new Error('offline'); }]) {
    load.mockImplementationOnce(fail);
    await act(async () => { await result.current.refresh(); });
    expect([ids(result), result.current.unread]).toEqual([['trip_layover:s1'], true]);
  }
  await act(async () => { await result.current.refresh(); });
  expect(result.current.unread).toBe(false);

  const first = await start(jest.fn(async () => FAILED));
  await waitFor(() => expect(first.result.current.unread).toBe(true));
  expect(ids(first.result)).toEqual([]);
});

it('one the map cannot place is told, and stays told when the next read fails', async () => {
  const lost: ProjectionRead = { state: 'ok', projection: { safetyPoints: { status: 'ok', items: [] }, layoversNotDrawn: [{ id: 's9', label: 'QQQ', iata: 'QQQ' }] } as never };
  const load = jest.fn(async (): Promise<ProjectionRead> => lost);
  const { result } = await start(load);
  await waitFor(() => expect(result.current.notDrawn).toEqual([{ sessionId: 's9', title: 'Your layover at QQQ' }]));
  load.mockResolvedValue(FAILED);
  await act(async () => { await result.current.refresh(); });
  expect([result.current.notDrawn.length, result.current.unread]).toEqual([1, true]);
});

it('a late answer about another trip is dropped', async () => {
  const late: Array<(r: ProjectionRead) => void> = [];
  const load = jest.fn((_tripId: string) => new Promise<ProjectionRead>((r) => { late.push(r); }));
  const { result, rerender } = await start(load);
  await rerender({ tripId: 't2' });
  await act(async () => { late[1]!(answer(pin('second'))); });
  await act(async () => { late[0]!(answer(pin('first'))); });
  expect(load.mock.calls.map(([id]) => id)).toEqual(['t1', 't2']);
  expect(ids(result)).toEqual(['trip_layover:second']);
});

it('the next account on the same phone never sees it, not even until its own answer comes', async () => {
  const load = jest.fn(async (): Promise<ProjectionRead> => answer(pin('anas')));
  const { result, rerender } = await start(load);
  await waitFor(() => expect(ids(result)).toEqual(['trip_layover:anas']));
  load.mockImplementation(() => new Promise(() => {}));
  mockAccount = 'bob';
  await rerender({ tripId: 't1' });
  expect(ids(result)).toEqual([]);
  expect(load).toHaveBeenCalledTimes(2);
});

it('one that ends while the map is open leaves it at that moment, before anything is read; the list is the same one until then', async () => {
  jest.useFakeTimers();
  const load = jest.fn(async (): Promise<ProjectionRead> => answer(pin('ends', 60_000), pin('goes on')));
  const { result, rerender } = await start(load);
  await act(async () => { await Promise.resolve(); });
  expect(ids(result)).toEqual(['trip_layover:ends', 'trip_layover:goes on']);
  const list = result.current.objects;
  await rerender({ tripId: 't1' });
  expect(result.current.objects).toBe(list);
  load.mockImplementation(() => new Promise(() => {}));
  await act(async () => { jest.advanceTimersByTime(60_001); });
  expect(ids(result)).toEqual(['trip_layover:goes on']);
  const later = result.current.objects;
  await rerender({ tripId: 't1' });
  expect(result.current.objects).toBe(later); // the map works out its markers from it again whenever it is another one
});

it('at its end it is asked for once more: its flight may have been delayed, and then it is still there', async () => {
  jest.useFakeTimers();
  const load = jest.fn(async () => answer(pin('s1', 60_000)));
  const { result } = await start(load);
  await act(async () => { await Promise.resolve(); });
  load.mockImplementation(async () => answer(pin('s1', 2 * H)));
  await act(async () => { jest.advanceTimersByTime(59_000); });
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => { jest.advanceTimersByTime(2_000); });
  expect(ids(result)).toEqual(['trip_layover:s1']);
  expect(load).toHaveBeenCalledTimes(2);

  // A phone whose clock is ahead: the server still sends one that is over here. It stays away, and is not asked for without end.
  load.mockImplementation(async () => answer(pin('s1', -60_000)));
  await act(async () => { jest.advanceTimersByTime(3 * H); });
  await act(async () => { jest.advanceTimersByTime(3 * H); });
  expect(ids(result)).toEqual([]);
  expect(load).toHaveBeenCalledTimes(3);
});
