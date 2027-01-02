import { useLayoutEffect, useMemo, useRef } from 'react';
import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import { newShareAttempts } from './shareAttempts.ts';

/**
 * One opening of a share sheet: from the moment it shows an item until the
 * person closes it, another item is shown, or another account is in use.
 *
 * A mute, block or "Not interested" elsewhere only makes Discovery read again.
 * It does not end the opening, so a share that was sent is still told, and the
 * sheet does not start again as if nothing had been sent.
 */
export function useShareOpening(visible: boolean, item: unknown) {
  const account = currentAccountKey();
  const opening = useMemo(() => ({ closed: !visible, sending: null as object | null, attempts: newShareAttempts() }), [visible, account, item]);
  const shown = useRef<object | null>(opening);
  useLayoutEffect(() => {
    shown.current = opening;
    return () => { shown.current = null; };
  }, [opening]);
  const stillHere = () => !opening.closed && shown.current === opening && currentAccountKey() === account;
  return {
    /** The same as long as this opening lasts. */
    id: opening as object,
    stillHere,
    /** Nobody closed it: what became of a share is told. A page that is built anew after an unfollow takes the sheet along, and nobody wished for that. */
    notClosed: () => stillHere() || (!opening.closed && shown.current === null && currentAccountKey() === account),
    attempts: opening.attempts,
    /** A share of this opening is on its way; the sheet keeps its choice until the answer is in. */
    isSending: () => opening.sending !== null && !opening.closed,
    close: () => { opening.closed = true; },
    /** Returns what ends the send: true when the sheet has to become usable again. */
    beginSend: () => {
      const mine = {};
      opening.sending = mine;
      return () => {
        if (opening.sending !== mine) return false;
        opening.sending = null;
        return stillHere();
      };
    },
  };
}
