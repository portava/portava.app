import { useLayoutEffect, useRef } from 'react';
import { useSession } from '../context/SessionContext.tsx';
import { captureObservedOwnerSnapshot } from '../services/observedOwnerSnapshot.ts';

/** A report draft belongs to one opening, target and sign-in. A request
 * already sent can still notify its original caller while hidden, but must
 * never close a later report or send after an interrupted photo upload. */
export function useReportOpening(visible: boolean, target: string, reset: () => void) {
  const { userId, sessionRevision } = useSession();
  const key = JSON.stringify([target, userId, sessionRevision]);
  const current = useRef({ key, visible, closed: !visible, busy: false });
  const mounted = useRef(true);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  function dismiss() {
    if (current.current.closed) return;
    current.current.closed = true;
    reset();
  }

  useLayoutEffect(() => {
    const previous = current.current;
    if (key !== previous.key || (visible && !previous.visible)) {
      current.current = { key, visible, closed: !visible, busy: false };
      if (!previous.closed) reset();
    } else if (!visible && previous.visible) {
      previous.visible = false;
      dismiss();
    }
  });

  function begin() {
    const opening = current.current;
    if (!mounted.current || opening.closed || opening.busy || opening.key !== key) return null;
    opening.busy = true;
    const owner = captureObservedOwnerSnapshot();
    const same = () => mounted.current && current.current === opening;
    const active = () => same() && !opening.closed;
    return {
      same,
      active,
      canSend: () => active() && (!owner || owner.isCurrent()),
      finish: () => { opening.busy = false; },
    };
  }

  return { dismiss, begin };
}
