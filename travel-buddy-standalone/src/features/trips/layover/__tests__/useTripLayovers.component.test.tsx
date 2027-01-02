/**
 * The one read behind everything on the trip page that shows layovers: when it asks, and which answer counts.
 */
import { AppState, type AppStateStatus } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { useTripLayovers } from '../useTripLayovers.ts';
import { comeBack, leave } from './pageFocus.ts';

jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useFocusEffect: require('./pageFocus.ts').useFocusEffect }));

const ok = (...sessions: string[]) => ({ state: 'ok' as const, data: { connections: [], degraded: false, degradedReasons: [], running: sessions.map((sessionId) => ({ sessionId })) } as any });
const down = (status?: number) => ({ state: 'unavailable' as const, detail: 'HTTP', ...(status ? { status } : {}) });
const shown = (l: { read: any }) => l.read?.data?.running?.map((r: any) => r.sessionId);

let phone: ((s: AppStateStatus) => void)[] = [];
beforeEach(() => {
  phone = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, heard: (s: AppStateStatus) => void) => {
    phone.push(heard);
    return { remove: () => { phone = phone.filter((h) => h !== heard); } };
  }) as any);
});
afterEach(() => { jest.restoreAllMocks(); });
const phoneIs = (s: AppStateStatus) => act(async () => { for (const heard of [...phone]) heard(s); });

it('asks once when the page opens, and again each time it comes back to the front', async () => {
  const load = jest.fn().mockResolvedValueOnce(ok('s1')).mockResolvedValue(ok());
  const { result } = await renderHook(() => useTripLayovers('t1', 0, load));
  expect(load.mock.calls).toEqual([['t1']]);
  expect(shown(result.current)).toEqual(['s1']);
  await act(async () => { leave(); });
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => { comeBack(); });
  expect(load).toHaveBeenCalledTimes(2);
  expect(shown(result.current)).toEqual([]); // ended meanwhile
});

it('asks again when the phone comes back from the background, as after landing', async () => {
  const load = jest.fn().mockResolvedValueOnce(ok()).mockResolvedValue(ok('s1'));
  const { result } = await renderHook(() => useTripLayovers('t1', 0, load));
  await phoneIs('inactive');
  await phoneIs('active');
  expect(load).toHaveBeenCalledTimes(1);
  await phoneIs('background');
  await phoneIs('active');
  expect(load).toHaveBeenCalledTimes(2);
  expect(shown(result.current)).toEqual(['s1']);
});

it('keeps what is shown while it asks again, and drops the answer that was overtaken', async () => {
  let first!: (v: unknown) => void, second!: (v: unknown) => void;
  const load = jest.fn().mockResolvedValueOnce(ok('s0'))
    .mockReturnValueOnce(new Promise((r) => { first = r; })).mockReturnValueOnce(new Promise((r) => { second = r; }));
  const { result } = await renderHook(() => useTripLayovers('t1', 0, load));
  await act(async () => { void result.current.refresh(); void result.current.refresh(); });
  expect(shown(result.current)).toEqual(['s0']);
  await act(async () => { second(ok('new')); });
  await act(async () => { first(ok('old')); });
  expect(shown(result.current)).toEqual(['new']);
});

it('a late answer for the trip before is not this trip\'s', async () => {
  let late!: (v: unknown) => void;
  const load = jest.fn((trip: string) => (trip === 't1' ? new Promise((r) => { late = r; }) : new Promise(() => {}))) as any;
  const { result, rerender } = await renderHook((p: { trip: string }) => useTripLayovers(p.trip, 0, load), { initialProps: { trip: 't1' } });
  await rerender({ trip: 't2' });
  expect(load.mock.calls).toEqual([['t1'], ['t2']]);
  await act(async () => { late(ok('of-t1')); });
  expect(result.current.read).toBeUndefined();
});

it('shows nothing of the trip before while the new one is being read', async () => {
  const load = jest.fn((trip: string) => (trip === 't1' ? Promise.resolve(ok('of-t1')) : new Promise(() => {}))) as any;
  const { result, rerender } = await renderHook((p: { trip: string }) => useTripLayovers(p.trip, 0, load), { initialProps: { trip: 't1' } });
  expect(shown(result.current)).toEqual(['of-t1']);
  await rerender({ trip: 't2' });
  expect(result.current.read).toBeUndefined();
});

it('a read that fails later keeps the last answer and says that it is not fresh, until one works', async () => {
  const load = jest.fn().mockResolvedValueOnce(ok('s1')).mockResolvedValueOnce(down()).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(ok('s2'));
  const { result } = await renderHook(() => useTripLayovers('t1', 0, load));
  for (let i = 0; i < 2; i++) {
    await act(async () => { await result.current.refresh(); });
    expect([shown(result.current), result.current.stale]).toEqual([['s1'], true]);
  }
  await act(async () => { await result.current.refresh(); });
  expect([shown(result.current), result.current.stale]).toEqual([['s2'], false]);
});

it.each([403, 404])('an answer that is no longer this person\'s (%i) takes the old one away', async (status) => {
  const load = jest.fn().mockResolvedValueOnce(ok('s1')).mockResolvedValue(down(status));
  const { result } = await renderHook(() => useTripLayovers('t1', 0, load));
  await act(async () => { await result.current.refresh(); });
  expect(result.current.read).toEqual(down(status));
});

it('a feature that was switched off takes the old answer away', async () => {
  const load = jest.fn().mockResolvedValueOnce(ok('s1')).mockResolvedValue({ state: 'off' });
  const { result } = await renderHook(() => useTripLayovers('t1', 0, load));
  await act(async () => { await result.current.refresh(); });
  expect(result.current.read).toEqual({ state: 'off' });
});

it('asks once more when the trip\'s legs changed, and nothing while there is no trip', async () => {
  const load = jest.fn().mockResolvedValue(ok());
  const { rerender } = await renderHook((p: { trip?: string; legs: number }) => useTripLayovers(p.trip, p.legs, load), { initialProps: { legs: 0 } as { trip?: string; legs: number } });
  expect(load).not.toHaveBeenCalled();
  await rerender({ trip: 't1', legs: 0 });
  expect(load).toHaveBeenCalledTimes(1);
  await rerender({ trip: 't1', legs: 1 });
  expect(load).toHaveBeenCalledTimes(2);
  await rerender({ trip: 't1', legs: 1 });
  expect(load).toHaveBeenCalledTimes(2);
});
