/**
 * One read that a page holds for everything on it that shows the answer, so that two places can never show different
 * answers or ask twice.
 *
 * It is made when the page opens, whenever the page comes back to the front, from another screen or from the phone's
 * background, and when `refreshKey` changes. The latest read wins, so a late answer for another id, or from before a
 * change, is dropped. When a later read fails, the answer before it stays and is said to be not fresh.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { usePrivateFocusEffect } from '../../../hooks/usePrivateSurfaceKey.ts';
import { useLatestRead } from './latestRead.ts';
import { keepsLast, type ApiRead } from './tripApi.ts'; import { tr } from '../../../i18n/index.ts';

export interface KeptRead<T> {
  /** The last answer about this id. Undefined until there is one. */
  read: ApiRead<T> | undefined;
  /** The newest read failed, and `read` is the answer before it. */
  stale: boolean;
  /** Reads again. What was shown stays until the answer comes. */
  refresh: () => Promise<void>;
  /** Reads again from nothing, for "Try again" on a read that never worked. */
  retry: () => Promise<void>;
  /** The answer to a change. It is newer than any read that is still on its way. */
  take: (data: T) => void;
}

/** Without an id nothing is asked. */
export function useKeptRead<T>(id: string | undefined, refreshKey: number, load: (id: string) => Promise<ApiRead<T>>): KeptRead<T> {
  const [answer, setAnswer] = useState<{ id: string; read: ApiRead<T>; stale: boolean } | null>(null);

  const begin = useLatestRead();
  const refresh = useCallback(async () => {
    const current = begin();
    if (id === undefined) return;
    const read = await load(id).catch((e: unknown): ApiRead<T> => ({ state: 'unavailable', detail: e instanceof Error ? e.message : tr('itinerary.unexpectedError') }));
    if (!current()) return;
    setAnswer((last) => {
      const kept = keepsLast(read) && last?.id === id && last.read.state === 'ok';
      return kept ? { ...last, stale: true } : { id, read, stale: false };
    });
  }, [id, load, begin]);
  const retry = useCallback(() => { setAnswer(null); return refresh(); }, [refresh]);
  const take = useCallback((data: T) => {
    begin();
    if (id !== undefined) setAnswer({ id, read: { state: 'ok', data }, stale: false });
  }, [id, begin]);

  usePrivateFocusEffect(useCallback(() => { void refresh(); return () => {}; }, [refresh]));
  const asked = useRef(refreshKey);
  useEffect(() => {
    if (asked.current === refreshKey) return;
    asked.current = refreshKey;
    void refresh();
  }, [refreshKey, refresh]);

  const mine = answer?.id === id ? answer : null;
  return { read: mine?.read, stale: mine?.stale ?? false, refresh, retry, take };
}
