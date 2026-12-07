/**
 * useNotifications — hooks for the Activity Center and notification bell.
 *
 * Polling interval respects app foreground state (same pattern as useMessaging).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import {
  listNotifications,
  getUnreadNotificationCount,
  markNotificationRead,
  markAllNotificationsRead,
  dismissNotification,
  getRecentNotifications,
  getNotificationPreferences,
  updateNotificationPreferences,
  type AppNotification,
  type NotificationCategory,
  type NotificationPreferences,
  type CategoryPreference,
  type ListNotificationsParams,
} from '../services/notifications.ts';
import { getDeviceTimezone } from '../services/pushTokenService.ts';
import { useTagDisplayGrant } from './useTagDisplayRead.ts';
import { useNotificationTagRows } from './useNotificationTagRows.ts';
import { activityUpdate, isProtectedTagNotice, protectedTagEventType, tagNoticeViewer } from '../services/notificationTagPrivacy.ts';
import { tagDisplayState } from '../services/tagDisplayPrivacy.ts';
import { viewerKeyForToken, currentDiscoveryScope } from '../services/discoveryViewerScope.ts';
import { freshToken } from '../services/apiToken.ts';
import { showNotificationToast } from '../components/NotificationToast.tsx';
import { _connectOnce, STREAM_RECONNECT_BASE_MS, nextStreamReconnectDelay, grownReconnectDelay } from './notificationStreamUtils.ts';
import { emitNotificationEvent, subscribeNotificationEvents } from '../services/notificationEvents.ts';

// Poll intervals are relaxed because the SSE-fed notification event bus
// (subscribeNotificationEvents) delivers realtime updates; polling is now a
// slow safety net for missed events.
const UNREAD_POLL_MS = 60_000;
const NOTIF_POLL_MS  = 120_000;

// ── useNotifications ──────────────────────────────────────────────────────────

export function useNotifications(params: ListNotificationsParams = {}) {
  const refresh = useRef<() => void>(() => {});
  const queryKey = JSON.stringify(params);
  const { rows: notifications, start, replace, update: setNotifications, totalVerified, canOpen } = useNotificationTagRows(queryKey, refresh);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const offsetRef = useRef(0);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);

  const limit = params.limit ?? 20;

  const reload = useCallback(async () => {
    const request = start();
    setLoading(true);
    setLoadingMore(false);
    setError(null);
    offsetRef.current = 0;
    const res = await listNotifications({ ...params, limit, offset: 0 });
    if (!request.current()) return;
    if (res.ok && res.data) {
      replace(res.data.notifications);
      setTotal(res.data.total);
    } else {
      setError(res.message ?? 'Failed to load notifications');
    }
    setLoading(false);
  }, [queryKey, limit, start, replace]);

  const loadMore = useCallback(async () => {
    if (loadingMore) return;
    const nextOffset = offsetRef.current + limit;
    if (nextOffset >= total) return;
    const request = start();
    setLoadingMore(true);
    const res = await listNotifications({ ...params, limit, offset: nextOffset });
    if (!request.current()) return;
    if (res.ok && res.data) {
      replace(res.data.notifications, (previous, received) => [...previous, ...received]);
      setTotal(res.data.total);
      offsetRef.current = nextOffset;
    }
    setLoadingMore(false);
  }, [queryKey, limit, total, loadingMore, start, replace]);

  const refetchFirstPage = useCallback(async () => {
    const request = start();
    const res = await listNotifications({ ...params, limit, offset: 0 });
    if (!request.current()) return;
    setLoading(false);
    setLoadingMore(false);
    if (res.ok && res.data) {
      replace(res.data.notifications);
      setTotal(res.data.total);
      // The list now holds exactly page 1, so pagination must restart from 0 —
      // otherwise the next loadMore would skip the pages the replace dropped.
      offsetRef.current = 0;
    }
  }, [queryKey, limit, start, replace]);
  useEffect(() => { refresh.current = refetchFirstPage; }, [refetchFirstPage]);

  const silentPoll = useCallback(async () => {
    if (appStateRef.current !== 'active') return;
    await refetchFirstPage();
  }, [refetchFirstPage]);

  useEffect(() => { reload(); }, [reload]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      appStateRef.current = next;
      if (next === 'active') silentPoll();
    });
    const timer = setInterval(silentPoll, NOTIF_POLL_MS);
    return () => { sub.remove(); clearInterval(timer); };
  }, [silentPoll]);

  // Realtime: refresh the list the moment a notification arrives on the bus.
  // No foreground guard — receiving an SSE event implies the stream is live.
  useEffect(() => {
    return subscribeNotificationEvents(() => { refetchFirstPage(); });
  }, [refetchFirstPage]);

  const markRead = useCallback(async (id: string) => {
    await markNotificationRead(id);
    setNotifications((prev) =>
      prev.map((n) => n.id === id ? { ...n, readAt: new Date().toISOString() } : n),
    );
  }, [setNotifications]);

  const markAllRead = useCallback(async (category?: NotificationCategory) => {
    await markAllNotificationsRead(category);
    const now = new Date().toISOString();
    setNotifications((prev) =>
      prev.map((n) => (!n.readAt && (!category || n.category === category)) ? { ...n, readAt: now } : n),
    );
  }, [setNotifications]);

  const dismiss = useCallback(async (id: string) => {
    await dismissNotification(id);
    setNotifications((prev) => prev.filter((n) => n.id !== id));
  }, [setNotifications]);

  const unreadCount = notifications.filter((n) => !n.readAt).length;

  return { notifications, canOpenNotification: canOpen, total: totalVerified ? total : notifications.length, loading, error, loadingMore, unreadCount, reload, loadMore, markRead, markAllRead, dismiss };
}

// ── useUnreadNotificationCount ────────────────────────────────────────────────

export function useUnreadNotificationCount() {
  const [counts, setCounts] = useState<import('../services/notifications.ts').UnreadNotificationCounts | null>(null);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  const sequence = useRef(0);
  const invalidate = useCallback(() => { sequence.current++; }, []);
  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    const response = await getUnreadNotificationCount(true);
    if (request !== sequence.current) return;
    setCounts(previous => response ?? (previous ? { ...previous, tagDisplayGrant: null, memoryTagUnreadCount: 0 } : null));
  }, []);
  const permission = useTagDisplayGrant({
    grant: counts?.tagDisplayGrant, viewerId: counts?.viewerId ?? null,
    receipt: counts, refresh, invalidatePending: invalidate,
  });
  useEffect(() => { void refresh(); return invalidate; }, [refresh, invalidate, permission.viewerId]);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      appStateRef.current = next;
      if (next === 'active') void refresh();
    });
    const timer = setInterval(() => {
      if (appStateRef.current === 'active') void refresh();
    }, UNREAD_POLL_MS);
    return () => { sub.remove(); clearInterval(timer); };
  }, [refresh]);

  // SSE is only a wake-up. A late tag notice cannot increment the bell before
  // the database verifies that it still belongs in this recipient's inbox.
  useEffect(() => subscribeNotificationEvents(() => { void refresh(); }), [refresh]);
  const count = counts && counts.viewerId === permission.viewerId
    ? counts.ordinaryUnreadCount + (permission.tagsVisible && permission.ownTagsVisible ? counts.memoryTagUnreadCount : 0)
    : 0;
  return { count, refresh };
}

// ── useRecentNotifications (for bell popover) ─────────────────────────────────

export function useRecentNotifications() {
  const refresh = useRef<() => void>(() => {});
  const { rows: notifications, start, replace, update, canOpen } = useNotificationTagRows('recent', refresh);
  const [loading, setLoading] = useState(false);
  const optimistic = useRef(new Set<string>());
  const confirmed = useCallback(async (showLoading = false) => {
    const request = start();
    if (showLoading) setLoading(true);
    try {
      const items = await getRecentNotifications();
      if (!request.current()) return;
      replace(items, (previous, received) => {
        const settled = new Set(received.map(n => n.id));
        for (const id of settled) optimistic.current.delete(id);
        return [...previous.filter(n => !isProtectedTagNotice(n) && optimistic.current.has(n.id)), ...received];
      });
    } finally { if (request.current()) setLoading(false); }
  }, [start, replace]);
  const reload = useCallback(() => confirmed(true), [confirmed]);
  useEffect(() => { refresh.current = () => { void confirmed().catch(() => {}); }; }, [confirmed]);
  useEffect(() => subscribeNotificationEvents(event => {
    if (event.id && typeof event.eventType === 'string' && !isProtectedTagNotice(event) && typeof event.title === 'string') {
      update(previous => {
        if (previous.some(n => n.id === event.id)) return previous;
        optimistic.current.add(event.id!);
        return [event as AppNotification, ...previous];
      });
    }
    void confirmed().catch(() => {});
  }), [confirmed, update]);
  return { notifications, loading, reload, canOpenNotification: canOpen };
}

// ── useNotificationStream ────────────────────────────────────────────────────
// Connects to the SSE notification stream endpoint and fires in-app toast banners
// for every `notification.created` event received while the app is in the foreground.
// Uses XMLHttpRequest (React Native compatible; EventSource is not available).
// See notificationStreamUtils.ts for the testable _connectOnce helper.

export function useNotificationStream() {
  const xhrRef = useRef<XMLHttpRequest | null>(null);
  const parsedIdxRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRef = useRef(true);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  const backoffRef = useRef(STREAM_RECONNECT_BASE_MS);

  const connect = useCallback(async () => {
    if (!activeRef.current) return;
    if (appStateRef.current !== 'active') return;

    let token: string | null;
    try {
      token = await freshToken();
    } catch {
      // freshToken threw (network error, Supabase client failure) — stop silently.
      return;
    }
    const base = process.env.EXPO_PUBLIC_API_BASE_URL ?? null;

    xhrRef.current?.abort();
    parsedIdxRef.current = 0;

    const xhr = _connectOnce(token, base);
    if (!xhr) return;
    xhrRef.current = xhr;

    xhr.onprogress = () => {
      const text = xhr.responseText;
      const newChunk = text.slice(parsedIdxRef.current);
      if (newChunk) backoffRef.current = STREAM_RECONNECT_BASE_MS; // a stream that delivers is healthy: its next reconnect is prompt
      parsedIdxRef.current = text.length;
      const lines = newChunk.split('\n');
      let eventName = '';
      let dataStr = '';
      for (const line of lines) {
        if (line.startsWith('event: ')) {
          eventName = line.slice(7).trim();
        } else if (line.startsWith('data: ')) {
          dataStr = line.slice(6).trim();
        } else if (line === '' && eventName && dataStr) {
          if (eventName === 'notification.created') {
            try {
              const notification = JSON.parse(dataStr) as AppNotification;
              const tagType = protectedTagEventType(notification);
              if (tagType) {
                // No raw actor, source, title, id or deep link reaches the bus.
                emitNotificationEvent({ eventType: tagType });
                const viewer = tagDisplayState().ownerId;
                const scope = currentDiscoveryScope();
                if (viewer && tagDisplayState().ownTagsVisible && viewerKeyForToken(token) === 'u:' + viewer && tagNoticeViewer(notification) === viewer && notification.id) {
                  void listNotifications({ id: notification.id, limit: 1 }).then(result => {
                    if (!activeRef.current || appStateRef.current !== 'active' || scope.epoch !== currentDiscoveryScope().epoch ||
                        tagDisplayState().ownerId !== viewer || !tagDisplayState().ownTagsVisible || !result.ok) return;
                    const row = result.data?.notifications.find(n => n.id === notification.id && tagNoticeViewer(n) === viewer &&
                      protectedTagEventType(n) === tagType && /^[a-f0-9]{64}$/.test(n.tagDisplayGrant ?? ''));
                    if (row) showNotificationToast(activityUpdate(viewer));
                  }).catch(() => {});
                }
              } else if (typeof notification.eventType === 'string' && typeof notification.title === 'string') {
                showNotificationToast(notification);
                emitNotificationEvent(notification);
              }
            } catch { /* ignore parse errors */ }
          }
          eventName = '';
          dataStr = '';
        }
      }
    };

    // Connection ended or failed — reconnect with backoff; a 401 / 403 waits for the next foreground instead of
    // re-asking every 5 s forever (notificationStreamUtils.nextStreamReconnectDelay).
    // RN's XHR fires BOTH onreadystatechange(4) and onerror on a network failure: schedule once per connection, or the
    // ladder runs 10 → 40 → 160 s instead of 5 → 10 → 20 s (verifier, 2026-10-22).
    let scheduled = false;
    const scheduleReconnect = (httpStatus: number) => {
      if (!activeRef.current || scheduled) return;
      scheduled = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      const delay = nextStreamReconnectDelay(backoffRef.current, httpStatus);
      if (delay == null) return;
      backoffRef.current = grownReconnectDelay(delay);
      reconnectTimerRef.current = setTimeout(connect, delay);
    };

    xhr.onreadystatechange = () => {
      if (xhr.readyState === 4) scheduleReconnect(xhr.status);
    };

    xhr.onerror = () => {
      scheduleReconnect(0);
    };

    xhr.send();
  }, []);

  useEffect(() => {
    activeRef.current = true;
    connect();

    const sub = AppState.addEventListener('change', (next: AppStateStatus) => {
      appStateRef.current = next;
      if (next === 'active') {
        backoffRef.current = STREAM_RECONNECT_BASE_MS;
        connect();
      } else {
        xhrRef.current?.abort();
        xhrRef.current = null;
      }
    });

    return () => {
      activeRef.current = false;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      xhrRef.current?.abort();
      xhrRef.current = null;
      sub.remove();
    };
  }, [connect]);
}

// ── useNotificationPreferences ────────────────────────────────────────────────

export function useNotificationPreferences() {
  const [preferences, setPreferences] = useState<NotificationPreferences | null>(null);
  const [categoryPreferences, setCategoryPreferences] = useState<CategoryPreference[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    const res = await getNotificationPreferences();
    if (res.ok && res.data) {
      setPreferences(res.data.preferences);
      setCategoryPreferences(res.data.categoryPreferences);
    } else {
      setError(res.message ?? 'Failed to load preferences');
    }
    setLoading(false);
  }, []);

  useEffect(() => { reload(); }, [reload]);

  const save = useCallback(async (
    patch: Partial<Omit<NotificationPreferences, 'userId'>> & {
      categoryPreferences?: CategoryPreference[];
    },
  ) => {
    setSaving(true);
    // Always sync the device's IANA timezone alongside preference saves so
    // quiet hours run in the user's local time without manual setup.
    const timezone = getDeviceTimezone();
    const body =
      timezone && (patch as { timezone?: string | null }).timezone === undefined
        ? { ...patch, timezone }
        : patch;
    const res = await updateNotificationPreferences(body);
    if (res.ok && res.data) {
      setPreferences(res.data.preferences ?? preferences);
    }
    setSaving(false);
    return res.ok;
  }, [preferences]);

  return { preferences, categoryPreferences, loading, saving, error, reload, save };
}
