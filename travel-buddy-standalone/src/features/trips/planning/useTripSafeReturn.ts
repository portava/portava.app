import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getActiveSession, type SafeReturnSession } from '../../../services/safeReturn.ts';

// Trip Detail owns the timer even when the plan unmounts or access is being
// checked. A setup, extension or stop supersedes any older read.
export function useTripSafeReturn(viewer: string | null, epoch: number, trip: string) {
  const scope = useMemo(() => ({ viewer, epoch, trip }), [viewer, epoch, trip]);
  const current = useRef<typeof scope | null>(null);
  const revision = useRef(0);
  const [answer, setAnswer] = useState<{scope: typeof scope; session: SafeReturnSession | null; asking: boolean} | null>(null);
  const refresh = useCallback(async () => {
    if (current.current !== scope) return;
    const request = ++revision.current;
    let result: Awaited<ReturnType<typeof getActiveSession>>;
    try { result = await getActiveSession(); } catch { return; }
    if (current.current !== scope || request !== revision.current || result.unavailable) return;
    const session = result.session ?? null;
    setAnswer({scope, session, asking: session?.status === 'missed'});
  }, [scope]);

  useEffect(() => {
    if (!scope.viewer) return;
    current.current = scope;
    void refresh();
    const timer = setInterval(refresh, 60_000);
    return () => {
      clearInterval(timer);
      current.current = null;
      ++revision.current;
    };
  }, [scope, refresh]);

  const update = useCallback((session: SafeReturnSession | null) => {
    if (current.current !== scope) return;
    ++revision.current;
    setAnswer({scope, session, asking: false});
  }, [scope]);
  const dismiss = useCallback(() => {
    setAnswer(last => last?.scope === scope ? {...last, asking: false} : last);
  }, [scope]);
  const visible = answer?.scope === scope ? answer : null;
  return {session: visible?.session ?? null, asking: visible?.asking ?? false, refresh, update, dismiss};
}
