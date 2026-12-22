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
