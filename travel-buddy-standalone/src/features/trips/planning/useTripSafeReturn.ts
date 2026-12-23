import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getActiveSession, type SafeReturnSession } from '../../../services/safeReturn.ts';
import { ownerForTimer, timerLogin, useTimerLogin } from '../../../components/safeReturn/timerLogin.ts';

// Trip Detail owns the timer even when the plan unmounts or access is being
// checked. A setup, extension or stop supersedes any older read. The timer is
// kept for as long as the login lasts, also while a failed token refresh has
// made Discovery anonymous. Another login never sees it: the page is replaced
// only after the old account's storage is cleared, so its key is not enough.
// `trip` is null on a page that is about no trip.
export function useTripSafeReturn(viewer: string | null, trip: string | null) {
  const login = useTimerLogin();
  const scope = useMemo(() => ({ viewer, login, trip }), [viewer, login, trip]);
  const current = useRef<typeof scope | null>(null);
  const revision = useRef(0);
  // `failed`: the last read gave no answer. `session` is then what was known before, or null for "not known".
  const [answer, setAnswer] = useState<{scope: typeof scope; session: SafeReturnSession | null; asking: boolean; failed: boolean} | null>(null);
  const refresh = useCallback(async () => {
    if (current.current !== scope) return;
    const request = ++revision.current;
    const owner = ownerForTimer(scope.login, scope.viewer);
    let result: Awaited<ReturnType<typeof getActiveSession>> | null;
    try { result = owner && await getActiveSession({ owner }); } catch { result = null; }
    if (current.current !== scope || request !== revision.current || timerLogin() !== scope.login) return;
    if (!result || result.unavailable) {
      setAnswer(last => last?.scope === scope ? {...last, failed: true} : {scope, session: null, asking: false, failed: true});
      return;
    }
    const session = result.session ?? null;
    setAnswer({scope, session, asking: session?.status === 'missed', failed: false});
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
    if (current.current !== scope || timerLogin() !== scope.login) return;
    ++revision.current;
    setAnswer({scope, session, asking: false, failed: false});
  }, [scope]);
  const dismiss = useCallback(() => {
    setAnswer(last => last?.scope === scope ? {...last, asking: false} : last);
  }, [scope]);
  const visible = answer?.scope === scope ? answer : null;
  return {
    session: visible?.session ?? null, asking: visible?.asking ?? false,
    failed: visible?.failed ?? false, reading: visible === null, refresh, update, dismiss,
  };
}
