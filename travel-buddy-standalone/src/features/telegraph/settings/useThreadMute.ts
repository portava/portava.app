import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { fetchThreadNotificationPolicy } from './threadNotificationApi.ts';

/**
 * Whether this conversation is muted, as the server keeps it. `hint` is what the way in knew, until the server has
 * answered. Without an answer the last known state of this conversation stays, never that of another one. A change that
 * was confirmed counts more than a read before it.
 */
export function useThreadMute(threadId: string | null | undefined, hint = false) {
  const [held, setHeld] = useState<{ threadId: typeof threadId; muted: boolean } | null>(null);
  const asked = useRef(0);
  const read = useCallback(() => {
    if (!threadId) return;
    const mine = ++asked.current;
    fetchThreadNotificationPolicy(threadId)
      .then((r) => { if (r.ok && mine === asked.current) setHeld({ threadId, muted: r.data.level === 'MUTED' }); })
      .catch(() => {});
  }, [threadId]);
  useFocusEffect(useCallback(() => { read(); return () => { asked.current += 1; }; }, [read]));
  const confirmed = useCallback((muted: boolean) => { asked.current += 1; setHeld({ threadId, muted }); }, [threadId]);
  return [held?.threadId === threadId && held ? held.muted : hint, confirmed, read] as const;
}
