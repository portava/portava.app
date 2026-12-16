import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useFocusEffect } from 'expo-router';
import type { AppNotification } from '../services/notifications.ts';
import { isProtectedTagNotice, tagNoticeViewer } from '../services/notificationTagPrivacy.ts';
import { subscribeTagDisplay, tagDisplayState } from '../services/tagDisplayPrivacy.ts';
import { useTagDisplayGrant } from './useTagDisplayRead.ts';

interface Page {
  scope: object;
  viewer: string | null;
  rows: AppNotification[];
  grant: string | null;
  receipt: object;
  incomplete: boolean;
}
const EMPTY: AppNotification[] = [];

/** Only a server fetch can install a receipt. Local read/dismiss changes and
 * ordinary SSE prepends cannot turn an old tag notice back on. */
export function useNotificationTagRows(key: string, refresh: React.RefObject<() => void>) {
  const display = useSyncExternalStore(subscribeTagDisplay, tagDisplayState, tagDisplayState);
  const scope = useMemo(() => ({ owner: display.ownerId }), [key, display.ownerId]);
  const [page, setPage] = useState<Page | null>(null);
  const sequence = useRef(0);
  const active = useRef(false);
  const current = useRef(scope);
  useLayoutEffect(() => { current.current = scope; sequence.current++; }, [scope]);
  const retire = useCallback(() => {
    sequence.current++;
    setPage(prev => prev?.rows.some(isProtectedTagNotice) ? { ...prev, rows: prev.rows.filter(n => !isProtectedTagNotice(n)) } : prev);
  }, []);
  useLayoutEffect(() => {
    let wasVisible = tagDisplayState().ownTagsVisible;
    return subscribeTagDisplay(() => {
      const visible = tagDisplayState().ownTagsVisible;
      if (visible === wasVisible) return;
      wasVisible = visible;
      if (!visible) retire();
      else if (active.current) refresh.current();
    });
  }, [retire, refresh]);
  const mounted = useRef(false);
  const hasGrant = useRef(false);
  useLayoutEffect(() => { hasGrant.current = page?.scope === scope && !!page.grant; }, [page, scope]);
  useFocusEffect(useCallback(() => {
    active.current = true;
    if (mounted.current && !hasGrant.current) refresh.current();
    mounted.current = true;
    return () => { active.current = false; retire(); };
  }, [retire, refresh]));
  const start = useCallback(() => {
    const turn = ++sequence.current;
    return {
      viewer: scope.owner,
      current: () => active.current && current.current === scope && turn === sequence.current && tagDisplayState().ownerId === scope.owner,
    };
  }, [scope]);
  const replace = useCallback((rows: AppNotification[], merge?: (previous: AppNotification[], next: AppNotification[]) => AppNotification[]) => {
    const received = rows.filter(n => !isProtectedTagNotice(n) || (scope.owner && tagDisplayState().ownTagsVisible && tagNoticeViewer(n) === scope.owner && /^[a-f0-9]{64}$/.test(n.tagDisplayGrant ?? '')));
    setPage(prev => {
      if (current.current !== scope || !active.current) return prev;
      const prior = prev?.scope === scope ? prev.rows : EMPTY;
      const next = merge ? merge(prior, received) : received;
      // The most recent page can supersede a previous page's grant. The
      // common watcher requests the current page if this result is outdated.
      const grant = (received.find(isProtectedTagNotice) ?? next.find(isProtectedTagNotice))?.tagDisplayGrant ?? null;
      const incomplete = received.length !== rows.length || next.some(n => isProtectedTagNotice(n) && n.tagDisplayGrant !== grant);
      return { scope, viewer: scope.owner, rows: next, grant, receipt: {}, incomplete };
    });
  }, [scope]);
  const update = useCallback((change: (rows: AppNotification[]) => AppNotification[]) => {
    setPage(prev => {
      if (current.current !== scope || !active.current) return prev;
      if (prev?.scope === scope) return { ...prev, rows: change(prev.rows) };
      return { scope, viewer: scope.owner, rows: change(EMPTY), grant: null, receipt: {}, incomplete: false };
    });
  }, [scope]);
  const own = page?.scope === scope ? page : null;
  const gate = useTagDisplayGrant({ grant: own?.grant, viewerId: own?.viewer ?? null, receipt: own?.receipt,
    refresh: () => refresh.current(), invalidatePending: retire });
  const allowed = (n: AppNotification) => !isProtectedTagNotice(n) ||
    (gate.tagsVisible && gate.ownTagsVisible && tagNoticeViewer(n) === own?.viewer && n.tagDisplayGrant === own?.grant);
  return {
    start, replace, update, rows: (own?.rows ?? EMPTY).filter(allowed),
    totalVerified: !!own && !own.incomplete && (!own.grant || (gate.tagsVisible && gate.ownTagsVisible)),
    canOpen: (n: AppNotification) => !isProtectedTagNotice(n) || (allowed(n) && tagDisplayState().ownTagsVisible && gate.canDisplayNow()),
  };
}
