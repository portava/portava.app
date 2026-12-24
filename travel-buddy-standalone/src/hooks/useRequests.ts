/**
 * Request hooks — unified inbox (friend requests, circle invites, trip invites).
 * useRequests splits data into incoming/outgoing for two-tab display.
 * useRequestCount includes an AppState listener so the nav badge stays fresh.
 */
import { useEffect, useRef, useCallback } from 'react';
import { useNotificationScope, useNotificationState } from './useNotificationScope.ts';
import { getMyRequests, getRequestCount, type InboxItem } from '../services/requests.ts';
import { onFriendsChanged } from '../lib/friendEvents.ts'; import { tr } from '../i18n/index.ts';

const EMPTY: InboxItem[] = [];

export function useRequests() {
  const scope = useNotificationScope();
  const [items, setItems] = useNotificationState(scope, EMPTY);
  const [loading, setLoading] = useNotificationState(scope, true);
  const [error, setError] = useNotificationState<string | null>(scope, null);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (!scope.isCurrent()) return;
    const ticket = ++seq.current;
    setLoading(() => true);
    const res = await getMyRequests();
    if (seq.current !== ticket) return;
    const rows = res.ok && Array.isArray(res.data?.items) ? res.data.items : null;
    setItems(() => rows ?? EMPTY);
    setError(() => rows ? null : tr('ui.couldNotLoadRequests'));
    setLoading(() => false);
  }, [scope, setItems, setError, setLoading]);
  useEffect(() => { void reload(); return onFriendsChanged(reload); }, [reload]);
  return {
    incoming: items.filter(i => i.direction === 'incoming'),
    outgoing: items.filter(i => i.direction === 'outgoing'),
    loading: scope.enabled && loading, error: scope.enabled ? error : tr('ui.requestsUnavailable'),
    scope, reload, isCurrent: () => scope.isCurrent(),
  };
}

export function useRequestCount() {
  const scope = useNotificationScope();
  const [count, setCount] = useNotificationState(scope, 0);
  const [loading, setLoading] = useNotificationState(scope, false);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    if (!scope.isCurrent()) return;
    const ticket = ++seq.current;
    setLoading(() => true);
    const res = await getRequestCount();
    if (ticket !== seq.current) return;
    setCount(() => res.ok ? res.data?.count ?? 0 : 0);
    setLoading(() => false);
  }, [scope, setCount, setLoading]);
  useEffect(() => { void reload(); return onFriendsChanged(reload); }, [reload]);
  return { count, loading, reload };
}
