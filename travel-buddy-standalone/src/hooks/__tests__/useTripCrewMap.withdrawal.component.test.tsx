import { act, renderHook } from '@testing-library/react-native';
import { useTripCrewMap } from '../useTripCrewMap.ts';
import { getCrewMap } from '../../features/trips/crew/tripCrewLocation.ts';

let mockViewer = 'alice';
jest.mock('../usePrivateSurfaceKey.ts', () => ({ ...jest.requireActual('../usePrivateSurfaceKey.ts'),
  usePrivateSurfaceKey: () => mockViewer,
  usePrivateFocusEffect: (start: () => () => void) => require('react').useEffect(start, [start]),
}));
jest.mock('../../services/messagingOwnerRequest.ts', () => ({ ...jest.requireActual('../../services/messagingOwnerRequest.ts'),
  captureMessagingOwnerRequest: () => {
    const owner = mockViewer;
    return { isCurrent: () => owner === mockViewer };
  },
}));
jest.mock('../../features/trips/crew/tripCrewLocation.ts', () => ({ ...jest.requireActual('../../features/trips/crew/tripCrewLocation.ts'), getCrewMap: jest.fn() }));
const read = getCrewMap as jest.Mock;
const reply = (...ids: string[]) => ({ ok: true, data: {
  featureEnabled: true, totalCount: ids.length,
  members: ids.map(userId => ({ userId, liveShareActive: true, liveShareExpiresAt: new Date(Date.now() + 5000).toISOString() })),
} });
beforeEach(() => {
  mockViewer = 'alice';
  jest.useFakeTimers();
  read.mockReset().mockResolvedValue(reply('first', 'second'));
});
afterEach(() => { jest.useRealTimers(); });

it('clears every member and the count when a refresh is refused', async () => {
  const view = await renderHook(() => useTripCrewMap('one'));
  expect(view.result.current.totalCount).toBe(2);
  read.mockResolvedValueOnce({ ok: false, error: 'Access withdrawn' });
  await act(async () => { await view.result.current.refresh(); });
  expect(view.result.current).toMatchObject({ members: [], totalCount: 0, error: 'Access withdrawn' });
});

it('ignores the older reply even if the transport ignores abort', async () => {
  let finish!: (value: unknown) => void;
  read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const view = await renderHook(() => useTripCrewMap('one'));
  read.mockResolvedValueOnce(reply('still-visible'));
  await act(async () => { await view.result.current.refresh(); });
  expect(read.mock.calls[0][1].aborted).toBe(true);
  await act(async () => { finish(reply('withdrawn')); });
  expect(view.result.current.members.map(m => m.userId)).toEqual(['still-visible']);
});

it('expires locations without waiting for the next poll or an outstanding refresh', async () => {
  const view = await renderHook(() => useTripCrewMap('one'));
  read.mockImplementationOnce(() => new Promise(() => {}));
  await act(async () => { void view.result.current.refresh(); });
  await act(async () => { jest.advanceTimersByTime(5000); });
  expect(view.result.current).toMatchObject({ members: [], totalCount: 0 });
  await view.unmount();
  expect(read.mock.calls[1][1].aborted).toBe(true);
});

it('clears the previous trip and account immediately while new reads are pending', async () => {
  const view = await renderHook((trip: string) => useTripCrewMap(trip), { initialProps: 'one' });
  expect(view.result.current.totalCount).toBe(2);
  read.mockImplementationOnce(() => new Promise(() => {}));
  await view.rerender('two');
  expect(view.result.current.members).toEqual([]);
  await act(async () => { await view.result.current.refresh(); });
  expect(view.result.current.totalCount).toBe(2);
  mockViewer = 'bob';
  read.mockImplementationOnce(() => new Promise(() => {}));
  await view.rerender('two');
  expect(view.result.current).toMatchObject({ members: [], totalCount: 0 });
});

const crew = (minutes: number) => ({ ok: true, data: { featureEnabled: true, totalCount: 1,
  members: [{ userId: 'mate', liveShareActive: true, liveShareExpiresAt: new Date(Date.now() + minutes * 60_000).toISOString() }] } });
const noAnswer = { ok: false, error: 'Could not check your sign-in.', temporary: true };

it('a poll that gets no answer keeps the crew, says so, and the next answer clears that', async () => {
  read.mockResolvedValueOnce(crew(60));
  const view = await renderHook(() => useTripCrewMap('one'));
  read.mockResolvedValueOnce(noAnswer);
  await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
  expect(view.result.current).toMatchObject({ totalCount: 1, error: 'Could not refresh crew locations. Showing the last answer.' });
  expect(view.result.current.members).toHaveLength(1);
  read.mockResolvedValueOnce(crew(60));
  await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
  expect(view.result.current).toMatchObject({ totalCount: 1, error: null });
});

it('without an answer for two minutes the positions go, and a share still ends at its own time', async () => {
  read.mockResolvedValueOnce(crew(60)).mockResolvedValue(noAnswer);
  const view = await renderHook(() => useTripCrewMap('one'));
  await act(async () => { await jest.advanceTimersByTimeAsync(90_000); });
  expect(view.result.current.members).toHaveLength(1);
  await act(async () => { await jest.advanceTimersByTimeAsync(30_000); });
  expect(view.result.current).toMatchObject({ members: [], totalCount: 0, error: 'Could not refresh crew locations.' });
  await view.unmount();

  read.mockReset().mockResolvedValueOnce(crew(1)).mockResolvedValue(noAnswer);
  const short = await renderHook(() => useTripCrewMap('one'));
  await act(async () => { await jest.advanceTimersByTimeAsync(61_000); });
  expect(short.result.current).toMatchObject({ members: [], error: 'Could not refresh crew locations.' });
});

it('says which failure is no answer: 503 and no connection are, 403 is a refusal', async () => {
  const { getCrewMap: real } = jest.requireActual('../../features/trips/crew/tripCrewLocation.ts');
  const spy = jest.spyOn(globalThis, 'fetch');
  try {
    for (const [status, temporary] of [[503, true], [403, false]] as const) {
      spy.mockResolvedValueOnce({ ok: false, status, json: async () => ({}) } as Response);
      expect(await real('one')).toMatchObject({ ok: false, temporary });
    }
    spy.mockRejectedValueOnce(new Error('Network request failed'));
    expect(await real('one')).toMatchObject({ ok: false, temporary: true });
  } finally { spy.mockRestore(); }
});

describe('reads that stay open without an answer', () => {
  const pass = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  async function hanging() {
    read.mockResolvedValueOnce(crew(60)).mockImplementation(() => new Promise(() => {}));
    return renderHook(() => useTripCrewMap('one'));
  }

  it('are said to have failed before the next one starts, and the crew leaves after two minutes', async () => {
    const view = await hanging();
    await pass(51_000); // asked again at 30 s
    expect(read.mock.calls[1][1].aborted).toBe(true);
    expect(view.result.current).toMatchObject({ totalCount: 1, loading: false, error: 'Could not refresh crew locations. Showing the last answer.' });
    await pass(68_000);
    expect(view.result.current.members).toHaveLength(1);
    await pass(1_500);
    expect(view.result.current).toMatchObject({ members: [], totalCount: 0, error: 'Could not refresh crew locations.' });
    await pass(35_000); // while the next one waits as well
    expect(view.result.current).toMatchObject({ members: [], loading: true, error: 'Could not refresh crew locations.' });
  });

  it('do not keep the crew when they are asked for again and again', async () => {
    const view = await hanging();
    for (let i = 0; i < 13; i += 1) {
      await act(async () => { void view.result.current.refresh(); });
      await pass(10_000);
    }
    expect(view.result.current).toMatchObject({ members: [], totalCount: 0, error: 'Could not refresh crew locations.' });
  });

  it('do not keep the crew longer when the phone\'s clock is set back', async () => {
    const view = await hanging();
    await pass(60_000);
    jest.setSystemTime(Date.now() - 3_600_000);
    await pass(61_000);
    expect(view.result.current.members).toEqual([]);
  });
});

it('says that arrivals could not be read for as long as that is the last answer', async () => {
  const view = await renderHook(() => useTripCrewMap('one'));
  expect(view.result.current.arrivalsUnknown).toBe(false);
  const partly = reply('first');
  read.mockResolvedValueOnce({ ...partly, data: { ...partly.data, checkInsUnreadable: true } });
  await act(async () => { await view.result.current.refresh(); });
  expect(view.result.current.arrivalsUnknown).toBe(true);
  read.mockResolvedValueOnce({ ok: false, error: 'x', temporary: true });
  await act(async () => { await view.result.current.refresh(); });
  expect(view.result.current).toMatchObject({ totalCount: 1, arrivalsUnknown: true });
  await act(async () => { await view.result.current.refresh(); });
  expect(view.result.current.arrivalsUnknown).toBe(false);
});
