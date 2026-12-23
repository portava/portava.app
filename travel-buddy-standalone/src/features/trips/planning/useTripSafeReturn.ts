import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { getActiveSession, type SafeReturnSession } from '../../../services/safeReturn.ts';
import { ownerForTimer, timerLogin, useTimerLogin } from '../../../components/safeReturn/timerLogin.ts';
import { onTimerAnswer, type TimerAnswer } from '../../../components/safeReturn/timerAnswers.ts';
import { layoverRule, useAskedLayover, withKnownLayover, withUnreadLayover } from '../../../components/safeReturn/timerLayover.ts';
import { usePrivateFocusEffect } from '../../../hooks/usePrivateSurfaceKey.ts';

// Trip Detail owns the timer even when the plan unmounts or access is being
// checked. A setup, extension or stop supersedes any older read. The timer is
// kept for as long as the login lasts, also while a failed token refresh has
// made Discovery anonymous. Another login never sees it: the page is replaced
// only after the old account's storage is cleared, so its key is not enough.
// `trip` is null on a page that is about no trip. What another page or card of
// the same login is answered about the timer counts here at once.
export function useTripSafeReturn(viewer: string | null, trip: string | null) {
  const login = useTimerLogin();
  const scope = useMemo(() => ({ viewer, login, trip }), [viewer, login, trip]);
  const current = useRef<typeof scope | null>(null);
  const revision = useRef(0);
  const reading = useRef<number | null>(null);
  // `failed`: the last read gave no answer. `session` is then what was known before, or null for "not known".
  // `read`: the session came from a reading, which says its layover where the server can.
  const [answer, setAnswer] = useState<{scope: typeof scope; session: SafeReturnSession | null; asking: boolean; failed: boolean; read?: boolean} | null>(null);
  /** The timer shown now, for an answer that comes before it is drawn. */
  const shown = useRef<{scope: typeof scope; session: SafeReturnSession | null} | null>(null);
  // Timer IDs. An ended timer never runs again, and one that belongs to a layover always does.
  const ended = useRef(new Set<string>()), linked = useRef(new Set<string>());
  const [answers, setAnswers] = useState(0);
  const show = useCallback((session: SafeReturnSession | null, asking: (before: boolean) => boolean, read = false) => {
    const before = shown.current?.scope === scope ? shown.current.session : null;
    let next = session && withKnownLayover(session, before);
    if (next && !next.layover && linked.current.has(next.id)) next = withUnreadLayover(next);
    shown.current = {scope, session: next};
    setAnswer(last => ({scope, session: next, asking: next?.status === 'missed' && asking(last?.scope === scope && last.asking), failed: false, read}));
    return next;
  }, [scope]);
  const refresh = useCallback(async () => {
    if (current.current !== scope) return;
    const request = ++revision.current;
    reading.current = request;
    const owner = ownerForTimer(scope.login, scope.viewer);
    let result: Awaited<ReturnType<typeof getActiveSession>> | null;
    try { result = owner && await getActiveSession({ owner }); } catch { result = null; }
    if (current.current !== scope || request !== revision.current || timerLogin() !== scope.login) return;
    reading.current = null;
    if (!result || result.unavailable) {
      setAnswer(last => last?.scope === scope ? {...last, failed: true} : {scope, session: null, asking: false, failed: true});
      return;
    }
    if (result.session) ended.current.delete(result.session.id);
    show(result.session ?? null, () => true, true);
  }, [scope, show]);

  /** An answer to a press. Reads again when it leaves the layover of the timer open. */
  const take = useCallback((session: SafeReturnSession) => {
    if (ended.current.has(session.id)) return;
    ++revision.current;
    reading.current = null;
    const next = show(session, before => before);
    if (next && layoverRule(next) === 'unknown') void refresh();
  }, [show, refresh]);

  const hear = useCallback((heard: TimerAnswer) => {
    // The page can still be the one of the account before.
    if (current.current !== scope || !ownerForTimer(scope.login, scope.viewer)) return;
    const now = shown.current?.scope === scope ? shown.current.session : null;
    if (heard.kind === 'linked') {
      linked.current.add(heard.timerId);
      if (now?.id === heard.timerId && !now.layover) show(now, before => before);
      return;
    }
    setAnswers(n => n + 1);
    if (heard.kind === 'open') { take(heard.session); return; }
    ended.current.add(heard.timerId);
    // A reading on its way can still say that the timer runs.
    const readingNow = reading.current !== null;
    if (now?.id === heard.timerId) { ++revision.current; show(null, () => false); }
    if (readingNow) void refresh();
  }, [scope, show, take, refresh]);

  useEffect(() => {
    if (!scope.viewer) return;
    current.current = scope;
    void refresh();
    const timer = setInterval(refresh, 60_000);
    const stop = scope.login ? onTimerAnswer(scope.login, hear) : null;
    return () => {
      stop?.();
      clearInterval(timer);
      current.current = null;
      reading.current = null;
      ++revision.current;
    };
  }, [scope, refresh, hear]);

  /** `endedId`: which timer has ended. Another one that is shown by now stays. */
  const update = useCallback((session: SafeReturnSession | null, endedId?: string) => {
    if (current.current !== scope || timerLogin() !== scope.login) return;
    if (session) { take(session); return; }
    const now = shown.current?.scope === scope ? shown.current.session : null;
    if (endedId && now && now.id !== endedId) return;
    ++revision.current;
    reading.current = null;
    show(null, () => false);
  }, [scope, show, take]);
  const dismiss = useCallback(() => {
    setAnswer(last => last?.scope === scope ? {...last, asking: false} : last);
  }, [scope]);

  const visible = answer?.scope === scope ? answer : null;
  const open = visible?.session ?? null;
  const learn = useCallback((timerId: string, layover: SafeReturnSession['layover']) => {
    const now = shown.current?.scope === scope ? shown.current.session : null;
    if (current.current !== scope || now?.id !== timerId || layoverRule(now) !== 'unknown' || (!layover && linked.current.has(timerId))) return;
    const { layoverUnread: _unread, ...rest } = now;
    const session = {...rest, layover};
    shown.current = {scope, session};
    setAnswer(last => last?.scope === scope && last.session?.id === timerId ? {...last, session} : last);
  }, [scope]);
  const layover = useAskedLayover(open && visible?.read && layoverRule(open) === 'unknown' ? open : null, learn);
  const { check } = layover;
  const recheck = useCallback(() => { check(); return refresh(); }, [check, refresh]);
  return {
    session: open, asking: visible?.asking ?? false,
    failed: visible?.failed ?? false, reading: visible === null, refresh, update, dismiss,
    /** Goes up with every answer about a timer of this login, wherever it was given. */
    answers,
    /** Whether the timer belongs to a layover could not be found out. */
    layoverFailed: layover.failed, recheck,
  };
}

/** Reads the timer again when the page comes back to the front. It may have changed elsewhere, or on another phone. */
export function useTimerReadOnReturn(refresh: () => Promise<void>) {
  const latest = useRef(refresh);
  useEffect(() => { latest.current = refresh; }, [refresh]);
  const away = useRef(AppState.currentState === 'background');
  usePrivateFocusEffect(useCallback(() => {
    if (away.current) void latest.current();
    away.current = false;
    return () => { away.current = true; };
  }, []));
}
