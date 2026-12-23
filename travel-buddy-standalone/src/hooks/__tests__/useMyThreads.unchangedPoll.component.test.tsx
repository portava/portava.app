/**
 * useMyThreads — an unchanged inbox poll costs nothing.
 *
 * The inbox polls GET /threads every 7 s for as long as the app is open (the Messages tab stays mounted once
 * visited), and every tick called setData + saveSnapshot even when nothing had changed: two re-renders and an
 * AsyncStorage write every 7 s (2026-10-22 refresh-loop hunt). Now a poll whose answer is byte-identical to the
 * previous poll's is dropped; a changed answer still lands.
 */
import React from 'react';
import { AppState, Text } from 'react-native';
import { act, render, renderHook } from '@testing-library/react-native';

const T1 = [{ id: 'th-1', lastMessageAt: '2026-10-22T10:00:00Z', unreadCount: 0 }];
const T2 = [{ id: 'th-1', lastMessageAt: '2026-10-22T10:05:00Z', unreadCount: 1 }];
let answer: unknown[] = T1;
const mockGetMyThreads = jest.fn(async () => ({ ok: true, data: { threads: answer } }));
const mockSave = jest.fn();

// NOTE: intentionally exhaustive — only the inbox read is exercised; the real module pulls the API client.
jest.mock('../../services/messaging.ts', () => ({ getMyThreads: () => mockGetMyThreads() }));
// NOTE: intentionally exhaustive — realtime is not under test; subscribe returns an unsubscribe.
jest.mock('../../services/telegraphRealtimeService.ts', () => ({ telegraphRealtime: { subscribe: () => () => {} } }));
// NOTE: intentionally exhaustive — the snapshot cache is observed through its save.
jest.mock('../useSnapshotCache.ts', () => ({ useSnapshotCache: () => ({ snapshot: null, save: mockSave, clear: jest.fn() }) }));
let mockViewer = 'u-1';
// NOTE: intentionally exhaustive — exercise an account switch without the native session provider.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => ({ userId: mockViewer, isAuthed: true }) }));

import { useMyThreads } from '../useMessaging.ts';

let renders = 0;
function Harness() {
  const { data } = useMyThreads();
  renders += 1;
  return <Text>{data.length}</Text>;
}

beforeEach(() => { Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true }); jest.useFakeTimers(); mockViewer = 'u-1'; mockGetMyThreads.mockClear(); mockSave.mockClear(); answer = T1; renders = 0; });
afterEach(() => { jest.useRealTimers(); });

it('identical answers neither re-render nor write the snapshot; a changed one does', async () => {
  await render(<Harness />);
  await act(async () => {});
  const savesAfterLoad = mockSave.mock.calls.length;
  // first poll establishes the baseline (it may write once)
  await act(async () => { jest.advanceTimersByTime(7_000); });
  await act(async () => {});
  const baselineSaves = mockSave.mock.calls.length;
  const baselineRenders = renders;
  for (let i = 0; i < 5; i++) {
    await act(async () => { jest.advanceTimersByTime(7_000); });
    await act(async () => {});
  }
  expect(mockGetMyThreads.mock.calls.length).toBeGreaterThanOrEqual(6);
  expect(mockSave.mock.calls.length).toBe(baselineSaves);
  expect(renders).toBe(baselineRenders);
  expect(baselineSaves - savesAfterLoad).toBeLessThanOrEqual(1);

  answer = T2;
  await act(async () => { jest.advanceTimersByTime(7_000); });
  await act(async () => {});
  expect(mockSave.mock.calls.length).toBe(baselineSaves + 1);
  expect(mockSave).toHaveBeenLastCalledWith(T2);
});

it('never presents or saves a previous viewer’s inbox after an account switch', async () => {
  let release!: () => void;
  mockGetMyThreads.mockImplementationOnce(() => new Promise(resolve => {
    release = () => resolve({ ok: true, data: { threads: T1 } });
  }));
  const { result, rerender } = await renderHook(() => useMyThreads());
  mockViewer = 'u-2';
  answer = [{ id: 'private-two' }];
  await rerender(undefined);
  await act(async () => { release(); });
  expect(mockSave).not.toHaveBeenCalledWith(T1);
  expect(result.current.data).toEqual(answer);
  mockViewer = '';
  await rerender(undefined);
  expect(result.current.data).toEqual([]);
});

it('a list the server names as degraded says so, and does not replace the offline list', async () => {
  const whole = [...T1, { id: 'circle-chat' }];
  answer = whole;
  const { result } = await renderHook(() => useMyThreads());
  await act(async () => {});
  expect(result.current.incomplete).toBe(false);
  const saves = mockSave.mock.calls.length;
  const poll = async () => { await act(async () => { jest.advanceTimersByTime(7_000); }); await act(async () => {}); };

  mockGetMyThreads.mockResolvedValueOnce({ ok: true, data: { threads: T1, degraded: ['circle_chats'] } } as never);
  await poll();
  expect(result.current.data).toEqual(T1);
  expect(result.current.incomplete).toBe(true);
  expect(mockSave).toHaveBeenCalledTimes(saves);

  answer = T1; // the same conversations, and now it is known that there are no others
  await poll();
  expect(result.current.incomplete).toBe(false);
  expect(mockSave).toHaveBeenLastCalledWith(T1);
});
