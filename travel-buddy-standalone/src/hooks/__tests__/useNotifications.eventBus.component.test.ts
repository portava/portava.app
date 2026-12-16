/**
 * useNotifications event-bus integration tests.
 *
 * Run with: pnpm --dir travel-buddy-standalone test:component -- --testPathPattern=useNotifications.eventBus
 *
 * The in-app notification event bus (src/services/notificationEvents.ts) is fed
 * by the SSE stream. These tests confirm that the polling hooks also react to
 * bus events in realtime:
 *
 *  1. useUnreadNotificationCount rereads authoritative counts on bus events.
 *  2. useNotifications (Activity Center list) re-fetches when a bus event fires.
 *  3. Unmounted hooks no longer react to bus events (unsubscribed on cleanup).
 */

import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { changeOwnTagChoice, setTagDisplayGrant } from '../../services/tagDisplayPrivacy.ts';
import { renderHook, act, waitFor } from '@testing-library/react-native';
import {
  useNotifications,
  useUnreadNotificationCount,
  useRecentNotifications,
} from '../useNotifications.ts';
import {
  emitNotificationEvent,
} from '../../services/notificationEvents.ts';
import {
  listNotifications,
  getUnreadNotificationCount,
  getRecentNotifications,
} from '../../services/notifications.ts'; // eslint-disable-line @typescript-eslint/no-unused-vars

// NOTE: intentionally exhaustive — the real module pulls in Supabase/network
// initialisation unavailable under Jest; the hooks under test only use the
// listed exports.
jest.mock('../../services/notifications.ts', () => ({
  listNotifications: jest.fn(),
  getUnreadNotificationCount: jest.fn(),
  markNotificationRead: jest.fn(),
  markAllNotificationsRead: jest.fn(),
  dismissNotification: jest.fn(),
  getRecentNotifications: jest.fn(),
  getNotificationPreferences: jest.fn(),
  updateNotificationPreferences: jest.fn(),
}));

// NOTE: intentionally exhaustive — the real module pulls in Supabase/network
// initialisation unavailable under Jest; the hooks under test only use the
// listed exports.
jest.mock('../../services/pushTokenService.ts', () => ({
  getDeviceTimezone: jest.fn(() => 'UTC'),
}));

// NOTE: intentionally exhaustive — the real module pulls in Supabase/network
// initialisation unavailable under Jest; the hooks under test only use the
// listed exports.
jest.mock('../../services/apiToken.ts', () => ({
  freshToken: jest.fn(async () => null),
}));

// NOTE: intentionally exhaustive — the real module pulls in Supabase/network
// initialisation unavailable under Jest; the hooks under test only use the
// listed exports.
jest.mock('../../components/NotificationToast.tsx', () => ({
  showNotificationToast: jest.fn(),
}));

jest.mock('../../services/tagDisplayWatch.ts', () => ({
  ...jest.requireActual('../../services/tagDisplayWatch.ts'),
  retainTagDisplayWatch: () => () => {}, onTagDisplayRevision: () => () => {},
}));

const viewer = 'badge-viewer';
const grant = 'b'.repeat(64);
const counts = (ordinaryUnreadCount: number, memoryTagUnreadCount = 0) => ({
  ordinaryUnreadCount, memoryTagUnreadCount, viewerId: viewer, tagDisplayGrant: grant,
});

const mockList = listNotifications as jest.Mock;
const mockUnread = getUnreadNotificationCount as jest.Mock;
const mockRecent = getRecentNotifications as jest.Mock;

function notif(id: string, readAt: string | null = null) {
  return { id, category: 'social', eventType: 'x', title: 't', body: 'b', actionUrl: null, readAt, createdAt: new Date(0).toISOString() };
}

describe('useNotifications hooks — event-bus realtime updates', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockList.mockResolvedValue({ ok: true, data: { notifications: [notif('n1')], total: 1 } });
    setDiscoveryViewerFromSession(viewer);
    setTagDisplayGrant(viewer, grant);
    changeOwnTagChoice(false)(true);
    mockUnread.mockResolvedValue(counts(1));
    mockRecent.mockResolvedValue([notif('n1')]);
  });

  afterEach(async () => {
    await act(async () => {});
  });

  it('useUnreadNotificationCount reconciles on a bus event with the server', async () => {
    const { result } = await renderHook(() => useUnreadNotificationCount());
    await waitFor(() => expect(result.current.count).toBe(1), { timeout: 500 });

    // Server now reports 2 unread; bus event fires.
    mockUnread.mockResolvedValue(counts(2));
    await act(async () => {
      emitNotificationEvent({ id: 'n2' });
    });

    await waitFor(() => expect(result.current.count).toBe(2), { timeout: 500 });
    // refresh() was called to reconcile (initial mount + bus event = 2 calls).
    expect(mockUnread).toHaveBeenCalledTimes(2);
  });

  it('drops only the Memory count immediately on withdrawal and never increments it from a delayed SSE hint', async () => {
    mockUnread.mockResolvedValue(counts(3, 2));
    const { result } = await renderHook(() => useUnreadNotificationCount());
    await waitFor(() => expect(result.current.count).toBe(5));
    await act(async () => { changeOwnTagChoice(true)(true); });
    expect(result.current.count).toBe(3);
    let resolve!: (response: ReturnType<typeof counts>) => void;
    mockUnread.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    await act(async () => { emitNotificationEvent({ eventType: 'trip.memory_tagged' }); });
    expect(result.current.count).toBe(3);
    await act(async () => { resolve(counts(3, 2)); });
    expect(result.current.count).toBe(3);
  });

  it('keeps ordinary unread when the watch loses authority, and clears old counts on account change', async () => {
    mockUnread.mockResolvedValue(counts(3, 2));
    const { result } = await renderHook(() => useUnreadNotificationCount());
    await waitFor(() => expect(result.current.count).toBe(5));
    await act(async () => { setTagDisplayGrant(viewer, null); });
    expect(result.current.count).toBe(3);
    await act(async () => { setDiscoveryViewerFromSession('second-viewer'); });
    expect(result.current.count).toBe(0);
  });

  it('useNotifications re-fetches the list when a bus event fires', async () => {
    const { result } = await renderHook(() => useNotifications());
    await waitFor(() => expect(result.current.notifications).toHaveLength(1), { timeout: 500 });
    const callsAfterMount = mockList.mock.calls.length;

    mockList.mockResolvedValue({ ok: true, data: { notifications: [notif('n2'), notif('n1')], total: 2 } });
    await act(async () => {
      emitNotificationEvent({ id: 'n2' });
    });

    await waitFor(() => expect(result.current.notifications).toHaveLength(2), { timeout: 500 });
    expect(mockList.mock.calls.length).toBeGreaterThan(callsAfterMount);
  });

  it('useRecentNotifications (bell popover) refreshes silently when a bus event fires', async () => {
    const { result } = await renderHook(() => useRecentNotifications());
    // Popover loads on demand.
    await act(async () => { await result.current.reload(); });
    expect(result.current.notifications).toHaveLength(1);

    mockRecent.mockResolvedValue([notif('n2'), notif('n1')]);
    await act(async () => {
      emitNotificationEvent({ id: 'n2' });
    });

    await waitFor(() => expect(result.current.notifications).toHaveLength(2), { timeout: 500 });
    // Silent refresh: loading must NOT flip back to true.
    expect(result.current.loading).toBe(false);
  });

  it('useRecentNotifications prepends the event payload instantly, before the refetch resolves', async () => {
    const { result } = await renderHook(() => useRecentNotifications());
    await act(async () => { await result.current.reload(); });
    expect(result.current.notifications).toHaveLength(1);

    // Refetch hangs (simulating SSE→DB read lag); the optimistic prepend must
    // land regardless.
    let resolveRecent!: (v: unknown) => void;
    mockRecent.mockReturnValue(new Promise((res) => { resolveRecent = res; }));
    await act(async () => {
      emitNotificationEvent(notif('n2'));
    });

    expect(result.current.notifications.map((n) => n.id)).toEqual(['n2', 'n1']);

    // Reconciling refetch resolves with the authoritative list.
    await act(async () => { resolveRecent([notif('n2'), notif('n1')]); });
    expect(result.current.notifications).toHaveLength(2);
  });

  it('useRecentNotifications keeps the optimistic entry when a stale refetch omits it', async () => {
    const { result } = await renderHook(() => useRecentNotifications());
    await act(async () => { await result.current.reload(); });

    // Server read lags behind SSE: reconciling refetch returns a stale list
    // that does not yet include n2.
    mockRecent.mockResolvedValue([notif('n1')]);
    await act(async () => {
      emitNotificationEvent(notif('n2'));
    });
    await act(async () => {});

    // The optimistic n2 must survive the stale overwrite.
    expect(result.current.notifications.map((n) => n.id)).toEqual(['n2', 'n1']);

    // A later refetch that includes n2 confirms it (no duplicate, server order).
    mockRecent.mockResolvedValue([notif('n2'), notif('n1')]);
    await act(async () => {
      emitNotificationEvent(notif('n3', null));
    });
    await act(async () => {});
    expect(result.current.notifications.filter((n) => n.id === 'n2')).toHaveLength(1);
  });

  it('useRecentNotifications does not duplicate a notification already in the list', async () => {
    const { result } = await renderHook(() => useRecentNotifications());
    await act(async () => { await result.current.reload(); });

    mockRecent.mockReturnValue(new Promise(() => { /* never resolves */ }));
    await act(async () => {
      emitNotificationEvent(notif('n1'));
    });

    expect(result.current.notifications.map((n) => n.id)).toEqual(['n1']);
  });

  it('useRecentNotifications stops reacting to bus events after unmount', async () => {
    const { result, unmount } = await renderHook(() => useRecentNotifications());
    await act(async () => { await result.current.reload(); });
    const callsBefore = mockRecent.mock.calls.length;

    await act(async () => { unmount(); });
    emitNotificationEvent({ id: 'n4' });
    await act(async () => {});

    expect(mockRecent.mock.calls.length).toBe(callsBefore);
  });

  it('stops reacting to bus events after unmount (unsubscribes on cleanup)', async () => {
    const { result, unmount } = await renderHook(() => useUnreadNotificationCount());
    await waitFor(() => expect(result.current.count).toBe(1), { timeout: 500 });
    const callsBefore = mockUnread.mock.calls.length;

    await act(async () => { unmount(); });
    emitNotificationEvent({ id: 'n3' });
    await act(async () => {});

    expect(mockUnread.mock.calls.length).toBe(callsBefore);
  });
});

let mockNoticeFocused = true;
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useFocusEffect: (fn: () => void | (() => void)) => require('react').useEffect(() => mockNoticeFocused ? fn() : undefined, [fn, mockNoticeFocused]),
}));

describe('signed Memory-tag notices', () => {
  const viewer = 'signed-viewer';
  const grant = 'f'.repeat(64);
  const memory = (id: string, recipient = viewer, stamp: string | null = grant) => ({
    ...notif(id), userId: recipient, eventType: 'trip.memory_tagged', title: 'private recipient detail', tagDisplayGrant: stamp,
  });
  const scopes = require('../../services/discoveryViewerScope.ts');
  const grants = require('../../services/tagDisplayPrivacy.ts');
  let watch: jest.SpyInstance;
  beforeEach(() => {
    scopes.setDiscoveryViewerFromSession(viewer); grants.readOwnTagChoice()('anyone'); grants.setTagDisplayGrant(viewer, grant);
    watch = jest.spyOn(require('../../services/tagDisplayWatch.ts'), 'retainTagDisplayWatch').mockReturnValue(() => {});
  });
  afterEach(async () => { await act(() => { scopes.setDiscoveryViewerFromSession(null); }); watch.mockRestore(); });

  it('the Activity Center discards unconfirmed, wrong-viewer and withdrawn rows and retains ordinary items', async () => {
    const yes = memory('yes');
    mockList.mockResolvedValue({ ok: true, data: { notifications: [notif('normal'), yes, memory('absent', viewer, null), memory('other', 'someone')], total: 4 } });
    const { result } = await renderHook(() => useNotifications());
    await waitFor(() => expect(result.current.notifications.map(n => n.id)).toEqual(['normal','yes']));
    const oldPress = result.current.canOpenNotification;
    expect(oldPress(yes as any)).toBe(true);
    await act(() => { grants.setTagDisplayGrant(viewer, 'b'.repeat(64)); });
    expect(oldPress(yes as any)).toBe(false);
    expect(result.current.notifications.map(n => n.id)).toEqual(['normal']);
    expect(result.current.unreadCount).toBe(1);
    expect(result.current.total).toBe(1);
  });

  it('a delayed page from before signal loss cannot restore private rows, and reconnect rereads page one', async () => {
    mockList.mockResolvedValueOnce({ ok: true, data: { notifications: [memory('old')], total: 8 } });
    let finish!: (value: unknown) => void;
    mockList.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    mockList.mockResolvedValueOnce({ ok: true, data: { notifications: [notif('normal')], total: 1 } });
    const { result } = await renderHook(() => useNotifications({ limit: 1 }));
    await waitFor(() => expect(result.current.notifications).toHaveLength(1));
    let page!: Promise<void>;
    await act(() => { page = result.current.loadMore(); });
    await act(() => { grants.setTagDisplayGrant(viewer, null); });
    expect(result.current.notifications).toHaveLength(0);
    await act(() => { grants.setTagDisplayGrant(viewer, grant); });
    await waitFor(() => expect(result.current.notifications.map(n => n.id)).toEqual(['normal']));
    await act(async () => { finish({ ok: true, data: { notifications: [memory('stale')], total: 8 } }); await page; });
    expect(result.current.notifications.map(n => n.id)).toEqual(['normal']);
    expect(mockList).toHaveBeenLastCalledWith({ limit: 1, offset: 0 });
  });

  it('retires an open page on blur and performs one signed reread on refocus', async () => {
    mockList.mockResolvedValueOnce({ ok: true, data: { notifications: [memory('former')], total: 1 } });
    let next!: (value: unknown) => void;
    mockList.mockImplementation(() => new Promise(resolve => { next = resolve; }));
    const view = await renderHook(() => useNotifications());
    await waitFor(() => expect(view.result.current.notifications.map(n => n.id)).toEqual(['former']));
    const oldPress = view.result.current.canOpenNotification;
    const before = mockList.mock.calls.length;
    try {
      mockNoticeFocused = false; await view.rerender(undefined);
      expect(view.result.current.notifications).toHaveLength(0);
      expect(oldPress(memory('former') as any)).toBe(false);
      mockNoticeFocused = true; await view.rerender(undefined);
      expect(mockList).toHaveBeenCalledTimes(before + 1);
      expect(view.result.current.notifications).toHaveLength(0);
      await act(() => { next({ ok: true, data: { notifications: [memory('current')], total: 1 } }); });
      expect(view.result.current.notifications.map(n => n.id)).toEqual(['current']);
    } finally { mockNoticeFocused = true; }
  });

  it.each(['pulse.user_tagged','telegraph.mention'])('hides both wire spellings of %s when Nobody is selected, and keeps ordinary notices', async eventType => {
    const camel = { ...memory('camel'), eventType }, snake = { ...memory('snake'), eventType: undefined, event_type: eventType, userId: undefined, user_id: viewer };
    const rows = [notif('normal'), camel, snake];
    mockList.mockResolvedValue({ ok: true, data: { notifications: rows, total: 3 } });
    mockRecent.mockResolvedValue(rows);
    const inbox = await renderHook(() => useNotifications());
    const bell = await renderHook(() => useRecentNotifications());
    await act(async () => { await bell.result.current.reload(); });
    await waitFor(() => expect(inbox.result.current.notifications.map(n => n.id)).toEqual(['normal','camel','snake']));
    expect(bell.result.current.notifications.map(n => n.id)).toEqual(['normal','camel','snake']);
    const previous = inbox.result.current.canOpenNotification;
    await act(() => { grants.changeOwnTagChoice(true)(true); });
    expect(inbox.result.current.notifications.map(n => n.id)).toEqual(['normal']);
    expect(bell.result.current.notifications.map(n => n.id)).toEqual(['normal']);
    expect(inbox.result.current.unreadCount).toBe(1);
    expect(previous(camel as any)).toBe(false);
    await act(() => { emitNotificationEvent({ id: 'raw', eventType, title: 'Sensitive raw title' }); });
    expect(bell.result.current.notifications.some(n => n.id === 'raw')).toBe(false);
  });

  it('keeps SSE Memory contents out of the bell, validates confirmed rows, discards delayed results across accounts', async () => {
    mockRecent.mockResolvedValueOnce([notif('one')]);
    const { result } = await renderHook(() => useRecentNotifications());
    await act(async () => { await result.current.reload(); });
    let finish!: (value: unknown) => void;
    mockRecent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(() => { emitNotificationEvent(memory('raw')); });
    expect(result.current.notifications.map(n => n.id)).toEqual(['one']);
    await act(() => { finish([memory('yes')]); });
    expect(result.current.notifications.map(n => n.id)).toEqual(['yes']);
    mockRecent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(() => { emitNotificationEvent(memory('raw2')); });
    await act(() => { scopes.setDiscoveryViewerFromSession('another'); grants.setTagDisplayGrant('another', grant); });
    await act(() => { finish([memory('old-viewer')]); });
    expect(result.current.notifications).toHaveLength(0);
  });
});
