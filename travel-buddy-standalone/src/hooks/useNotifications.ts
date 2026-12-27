/**
 * useNotifications — hooks for the Activity Center and notification bell.
 *
 * Polling interval respects app foreground state (same pattern as useMessaging).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNotificationScope, useNotificationState } from './useNotificationScope.ts';
import {
  listNotifications, visibleNotification,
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
import { captureMessagingOwnerRequest, messagingOwnerToken } from '../services/messagingOwnerRequest.ts';
import { ownedApiEndpoint } from '../services/ownedApiRequest.ts';
import { showNotificationToast } from '../components/NotificationToast.tsx';
import { mayShowInApp } from '../lib/foregroundAlerts.ts';
import { soundNotice } from '../lib/ring.ts';
import { _connectOnce, STREAM_RECONNECT_BASE_MS, STREAM_SILENCE_MS, nextStreamReconnectDelay, grownReconnectDelay } from './notificationStreamUtils.ts'; import { READ_ANSWER_MS } from '../lib/answerWithin.ts';
import { denyNotifications, emitNotificationEvent, subscribeNotificationEvents, notifyInboxChange, subscribeNotificationChanges } from '../services/notificationEvents.ts';

// Poll intervals are relaxed because the SSE-fed notification event bus
// (subscribeNotificationEvents) delivers realtime updates; polling is now a
// slow safety net for missed events.
const UNREAD_POLL_MS = 60_000;
const NOTIF_POLL_MS  = 120_000;

// ── useNotifications ──────────────────────────────────────────────────────────

// A foreground screen can outlive the alert. Retire it exactly at expiry, including while offline.
function useVisibleRows(rows: AppNotification[]) {
  'use no memo'; const [now, tick] = useState(Date.now);
  const visible = rows.filter(row => row.expiresAt == null || Date.parse(row.expiresAt) > Math.max(now, Date.now()));
  const next = visible.reduce((time, row) => row.expiresAt ? Math.min(time, Date.parse(row.expiresAt)) : time, Infinity);
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const timer = setTimeout(() => tick(Date.now()), Math.min(2147483647, Math.max(1, next - Date.now())));
    return () => clearTimeout(timer);
  }, [next, now]);
  return visible.length === rows.length ? rows : visible;
}

const EMPTY: AppNotification[] = [];
const INITIAL = { rows: EMPTY, total: 0, loading: true, loadingMore: false, loadFailure: null as 'page' | 'refresh' | null, error: null as string | null, pending: 0 };

export function useNotifications(params: ListNotificationsParams = {}) {
  const limit = Math.max(1, Math.min(100, params.limit ?? 20));
  const scope = useNotificationScope(JSON.stringify(params));
  const [state, update] = useNotificationState(scope, INITIAL);
  const page = useMemo(() => ({
    seq: 0, offset: 0, nextCursor: undefined as string | null | undefined, busy: false, continuing: false, dismissals: 0, pending: new Set<string>(), rows: EMPTY, total: 0,
  }), [scope]);

  const load = useCallback(async (more = false, silent = false) => {
    // undefined selects legacy offset paging. null is an explicit end, even
    // when newer notices have changed the full count on a different device.
    const done = page.nextCursor === undefined ? page.offset >= page.total : page.nextCursor === null;
    if (!scope.isCurrent() || (more && (page.busy || done))) return;
    const seq = ++page.seq;
    const offset = more ? page.offset : 0;
    page.busy = true;
    page.continuing = more;
    update(prev => ({ ...prev, loading: !more && !silent, loadingMore: more,
      loadFailure: silent ? prev.loadFailure : null, error: silent ? prev.error : null }));
    const cursor = more ? page.nextCursor ?? undefined : undefined;
    const read = () => listNotifications({ ...params, limit, offset, cursor }).catch(() => null);
    let before = page.dismissals;
    let res = await read();
    if (!scope.isCurrent() || seq !== page.seq) return;
    // A dismissal can retire a row in the held response or change its total.
    // Repeat the same cursor once, even when several receipts arrived together.
    if (cursor && before !== page.dismissals) {
      before = page.dismissals;
      res = await read();
      if (!scope.isCurrent() || seq !== page.seq) return;
      if (before !== page.dismissals) res = null; // leave explicit retry at this cut
    }
    page.busy = page.continuing = false;
    if (res?.ok && res.data) {
      const rows = new Map((more ? page.rows : EMPTY).map(n => [n.id, n]));
      for (const item of res.data.notifications) rows.set(item.id, item);
      page.rows = [...rows.values()];
      page.total = res.data.total;
      page.offset = offset + limit;
      page.nextCursor = res.data.nextCursor;
    } else if (!more) {
      page.rows = EMPTY;
      page.total = page.offset = 0;
      page.nextCursor = undefined;
    }
    const {rows, total} = page;
    update(prev => ({ ...prev, rows, total, loading: false, loadingMore: false,
      // A fresh read resolves paging errors. It cannot confirm a lost mutation.
      loadFailure: res?.ok && res.data ? null : more ? 'page' : 'refresh' }));
  }, [scope, page, limit]);

  const reload = useCallback(() => load(), [load]);
  const loadMore = useCallback(() => load(true), [load]);
  useEffect(() => {
    if (!scope.enabled) return;
    void reload();
    const refresh = () => { void load(false, true); };
    const timer = setInterval(refresh, NOTIF_POLL_MS);
    const stop = subscribeNotificationEvents(event => {
      if (!event.userId || event.userId === scope.owner?.ownerId) refresh();
    });
    const changed = subscribeNotificationChanges(change => {
      if (!scope.isCurrent()) return;
      if (change.kind === 'dismiss' && change.id) {
        page.dismissals++;
        const rows = page.rows.filter(n => n.id !== change.id);
        if (rows.length < page.rows.length) {
          page.rows = rows;
          const total = page.total = Math.max(0, page.total - 1);
          update(prev => ({ ...prev, rows, total }));
        }
        // A time/ID cursor survives removal of the boundary. Keep loaded rows
        // and the scroll position. Offset clients and held first reads restart.
        if (page.nextCursor !== undefined && (!page.busy || page.continuing)) {
          if (!rows.length && page.nextCursor) void load(true);
          return;
        }
      }
      refresh();
    });
    return () => { clearInterval(timer); stop(); changed(); };
  }, [scope, reload, load, page, update]);

  const isCurrent = useCallback((item?: AppNotification) => scope.isCurrent() && (!item ||
    (page.rows.includes(item) && (item.expiresAt == null || Date.parse(item.expiresAt) > Date.now()))), [scope, page]);
  const mutate = useCallback(async (action: 'read' | 'dismiss' | 'all', id?: string, category?: NotificationCategory) => {
    const item = id && page.rows.find(n => n.id === id);
    if (!isCurrent() || (action !== 'all' && (!item || !isCurrent(item)))) return false;
    const key = action + ':' + (id ?? category ?? '');
    if (page.pending.has(key)) return false;
    page.pending.add(key);
    update(prev => ({ ...prev, pending: prev.pending + 1, error: null }));
    const current = () => isCurrent() && (!item || isCurrent(item));
    const ok = await (action === 'all' ? markAllNotificationsRead(category, current)
      : action === 'dismiss' ? dismissNotification(id!, current) : markNotificationRead(id!, current)).catch(() => false);
    page.pending.delete(key);
    if (!scope.isCurrent()) return false;
    update(prev => ({ ...prev, pending: prev.pending - 1,
      error: ok ? prev.error : 'Change not confirmed. Refresh and try again.' }));
    // Re-read even after a lost reply. Never invent read timestamps or assume that every item changed.
    notifyInboxChange(ok && action !== 'all' ? { kind: action, id } : { kind: 'refresh' });
    return ok;
  }, [page, scope, update, isCurrent]);
  const markRead = useCallback((id: string) => mutate('read', id), [mutate]);
  const dismiss = useCallback((id: string) => mutate('dismiss', id), [mutate]);
  const markAllRead = useCallback((category?: NotificationCategory) => mutate('all', undefined, category), [mutate]);

  const notifications = useVisibleRows(state.rows);
  return { notifications, total: state.total, loading: scope.enabled && state.loading,
    error: !scope.enabled ? 'Notifications unavailable. Check your sign-in.' :
      state.error ?? (state.loadFailure ? 'Could not load notifications. Try again.' : null),
    loadingMore: state.loadingMore, moreFailed: state.loadFailure === 'page' && !state.error,
    pending: state.pending, scope, isCurrent,
    unreadCount: notifications.filter(n => !n.readAt).length, reload, loadMore, markRead, markAllRead, dismiss };
}

export function useUnreadNotificationCount() {
  const scope = useNotificationScope();
  const [count, update] = useNotificationState(scope, 0);
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    if (!scope.isCurrent()) return;
    const ticket = ++seq.current;
    const value = await getUnreadNotificationCount();
    if (ticket === seq.current && value != null) update(() => value);
  }, [scope, update]);
  useEffect(() => {
    if (!scope.enabled) return;
    void refresh();
    const timer = setInterval(refresh, UNREAD_POLL_MS);
    const changed = subscribeNotificationChanges(() => { void refresh(); });
    const stop = subscribeNotificationEvents(event => {
      if (event.userId && event.userId !== scope.owner?.ownerId) return;
      update(c => c + 1);
      void refresh();
    });
    return () => { clearInterval(timer); stop(); changed(); };
  }, [scope, refresh, update]);
  return { count, refresh, scope };
}

export function useRecentNotifications() {
  const scope = useNotificationScope();
  const [notifications, update] = useNotificationState(scope, EMPTY);
  const [loading, setLoading] = useNotificationState(scope, false);
  const seq = useRef(0);
  const pending = useMemo(() => new Map<string, AppNotification>(), [scope]);
  const read = useCallback(async (silent: boolean) => {
    if (!scope.isCurrent()) return;
    const ticket = ++seq.current;
    if (!silent) setLoading(() => true);
    const items = await getRecentNotifications();
    if (ticket !== seq.current || !scope.isCurrent()) return;
    for (const item of items) pending.delete(item.id);
    const merged = [...[...pending.values()].reverse(), ...items].slice(0, 5);
    update(() => merged);
    setLoading(() => false);
  }, [scope, update, setLoading, pending]);
  const reload = useCallback(() => read(false), [read]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const reconcile = () => { pending.clear(); void read(true); };
    const changed = subscribeNotificationChanges(change => {
      if (change.kind === 'dismiss') update(prev => prev.filter(n => n.id !== change.id));
      reconcile();
    });
    const stop = subscribeNotificationEvents(event => {
      if (!scope.isCurrent() || event.userId && event.userId !== scope.owner?.ownerId) return;
      if (event.id && event.title && (event.expiresAt == null || Date.parse(event.expiresAt) > Date.now())) {
        const item = event as AppNotification;
        pending.set(item.id, item);
        if (pending.size > 5) pending.delete(pending.keys().next().value!);
        update(prev => prev.some(n => n.id === item.id) ? prev : [item, ...prev].slice(0, 5));
        // Allow one short window for stream-to-read lag, then defer to the server.
        timer ??= setTimeout(() => { timer = undefined; reconcile(); }, 5000);
      }
      void read(true);
    });
    return () => { clearTimeout(timer); changed(); stop(); };
  }, [scope, read, pending, update]);
  return { notifications: useVisibleRows(notifications), loading, reload };
}

/** The server routes frames by recipient and omits userId and private metadata from the payload. It names one cause: somebody asks for help. */
function createdNotification(data: Partial<AppNotification> & { cause?: unknown }, userId: string): AppNotification | null {
  if (!data || (data.userId != null && data.userId !== userId) || typeof data.category !== 'string'
      || typeof data.eventType !== 'string' || typeof data.createdAt !== 'string'
      || (data.actionUrl != null && typeof data.actionUrl !== 'string')) return null;
  const item = { ...data, userId, readAt: null, metadata: data.cause === 'SAFETY' ? { cause: 'SAFETY' } : {} } as AppNotification;
  return visibleNotification(item, userId) ? item : null;
}

export function useNotificationStream() {
  const scope = useNotificationScope();
  useEffect(() => {
    if (!scope.enabled) return;
    let xhr: XMLHttpRequest | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined; let limit: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let delay = STREAM_RECONNECT_BASE_MS;
    const seen = new Set<string>();
    const remember = (id: string) => {
      seen.add(id);
      if (seen.size > 128) seen.delete(seen.values().next().value!);
    };
    let missed = false; const again = (wait: number) => { missed = true; delay = grownReconnectDelay(wait); timer = setTimeout(connect, wait); };
    const connect = async () => {
      if (stopped || !scope.isCurrent()) return;
      const owner = captureMessagingOwnerRequest();
      if (!owner) return;
      const token = await messagingOwnerToken(owner); if (stopped || !scope.isCurrent()) return;
      if (!token || !owner.isCurrent()) { again(delay); return; } // the login could not be renewed, as without a server
      let socket: XMLHttpRequest | null;
      try {
        socket = _connectOnce(token, ownedApiEndpoint('/api/me/notifications/stream').origin);
      } catch { return; }
      if (!socket) return;
      xhr = socket;
      let parsed = 0;
      let remaining = '';
      const current = () => !stopped && xhr === socket && scope.isCurrent();
      // Retire BEFORE abort. RN reports both readyState 4 and onerror on a failure.
      const finish = (status: number) => {
        if (!current()) return;
        xhr = null; clearTimeout(limit);
        const wait = nextStreamReconnectDelay(delay, status);
        if (wait == null) { denyNotifications(owner); return; }
        // Each further failure waits twice as long; what was missed
        // meanwhile is read once the stream is back.
        again(wait);
      }; // Without a word from the server within `ms`, the connection counts as lost. This effect runs in front only.
      const expectWithin = (ms: number) => { clearTimeout(limit); limit = setTimeout(() => { finish(0); socket.abort(); }, ms); };
      // Any word counts. What a failed stream missed is read once after the reconnect, not after the first connection.
      const recover = () => { if (current() && socket.status === 200) expectWithin(STREAM_SILENCE_MS);
        if (!missed || !current() || socket.status !== 200) return;
        missed = false;
        notifyInboxChange({kind: 'refresh'});
      };
      socket.onprogress = () => {
        recover();
        if (!current() || socket.status >= 400) return;
        const text = socket.responseText;
        if (text.length > parsed) delay = STREAM_RECONNECT_BASE_MS;
        const frames = (remaining + text.slice(parsed)).split(/\r?\n\r?\n/);
        remaining = frames.pop()!;
        parsed = text.length;
        if (remaining.length > 65536) { finish(0); socket.abort(); return; }
        for (const frame of frames) {
          if (!current()) return;
          const name = /^event: *([^\r\n]+)/m.exec(frame)?.[1];
          if (name === 'access.revoked') { denyNotifications(owner); return; }
          if (!name || frame.length > 65536) continue;
          try {
            const data = JSON.parse(/^data: *([^\r\n]+)/m.exec(frame)?.[1] ?? '');
            if (data?.userId != null && data.userId !== owner.ownerId) continue;
            if (name === 'notification.created') {
              const item = createdNotification(data, owner.ownerId);
              if (!item || seen.has(item.id)) continue;
              remember(item.id);
              if (mayShowInApp(item)) { showNotificationToast(item); soundNotice(item); }
              emitNotificationEvent(item);
            } else if (name === 'unread_count.updated' || name === 'inbox.invalidated') {
              notifyInboxChange({kind: 'refresh'});
            } else if (typeof data?.id === 'string' && (name === 'notification.read' || name === 'notification.dismissed')) {
              // An older creation can arrive after another device's receipt.
              remember(data.id);
              notifyInboxChange({kind: name === 'notification.read' ? 'read' : 'dismiss', id: data.id});
            }
          } catch { /* malformed frame */ }
        }
      };
      socket.onreadystatechange = () => {
        if (socket.readyState === 4) finish(socket.status);
        else if (socket.readyState >= 2) recover();
      };
      socket.onerror = () => finish(socket.status || 0);
      expectWithin(READ_ANSWER_MS); try { socket.send(); } catch { finish(0); }
    };
    void connect();
    return () => { stopped = true; clearTimeout(timer); clearTimeout(limit); xhr?.abort(); };
  }, [scope]);
}

// ── useNotificationPreferences ────────────────────────────────────────────────

const EMPTY_PREFS = { preferences: null as NotificationPreferences | null,
  categoryPreferences: [] as CategoryPreference[], loading: true, saving: false, error: null as string | null };

export function useNotificationPreferences() {
  const scope = useNotificationScope();
  const [state, update] = useNotificationState(scope, EMPTY_PREFS);
  const request = useMemo(() => ({ seq: 0, saving: false }), [scope]);

  const reload = useCallback(async () => {
    if (!scope.isCurrent()) return false;
    const ticket = ++request.seq;
    update(prev => ({ ...prev, loading: !prev.preferences, error: null }));
    const res = await getNotificationPreferences();
    if (!scope.isCurrent() || ticket !== request.seq) return false;
    const data = res.data;
    if (!res.ok || !data || data.preferences?.userId !== scope.owner?.ownerId || !Array.isArray(data.categoryPreferences)) {
      update(() => ({ ...EMPTY_PREFS, loading: false, error: 'Could not load notification settings.' }));
      return false;
    }
    update(prev => ({ ...prev, preferences: data.preferences, categoryPreferences: data.categoryPreferences, loading: false }));
    return true;
  }, [scope, update, request]);
  useEffect(() => { void reload(); }, [reload]);

  const save = useCallback(async (
    patch: Parameters<typeof updateNotificationPreferences>[0],
  ) => {
    if (!scope.isCurrent() || !state.preferences || request.saving) return false;
    request.saving = true;
    ++request.seq;
    update(prev => ({ ...prev, saving: true, error: null }));
    const timezone = getDeviceTimezone();
    const res = await updateNotificationPreferences(timezone && patch.timezone === undefined ? { ...patch, timezone } : patch, () => scope.isCurrent());
    // Global settings and category writes can commit independently. Read both even on a lost reply.
    const confirmed = await reload();
    request.saving = false;
    if (!scope.isCurrent()) return false;
    const ok = res.ok && res.data?.preferences?.userId === scope.owner?.ownerId && confirmed;
    update(prev => ({ ...prev, saving: false, error: ok ? null : 'Change not confirmed. Check your settings and try again.' }));
    return ok;
  }, [request, reload, scope, state.preferences, update]);

  return { ...state, loading: scope.enabled && state.loading,
    error: scope.enabled ? state.error : 'Check your sign-in to view settings.', reload, save };
}
