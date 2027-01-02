/**
 * "Need help" in the coordination panel: a call for help to the people in the conversation.
 *
 * One at a time, and the person is always told one of three things: it was sent, it was not
 * sent, or nobody can say. The text stays above the panel until it is dismissed or help is asked
 * for again. A dialog tells it too where the text would be out of sight: another screen or sheet
 * on top, the conversation closed, or signed out. The panel does not know every sheet of the chat,
 * so whatever is not known to be sent is always told by a dialog as well. An earlier call that had
 * arrived after all is called that, never a new one. Another account is told nothing.
 */
import { useCallback, useLayoutEffect, useRef } from 'react';
import { useFocusEffect } from 'expo-router';
import { showAlert } from '../../../lib/showAlert.ts';
import { ANONYMOUS_VIEWER } from '../../../services/discoveryViewerScope.ts';
import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import { useHostAlert } from '../../../components/circle/hostAlert.tsx';
import { NEED_HELP_EMERGENCY } from '../../../components/circle/needHelpCopy.ts';
import { alreadyThere } from '../kinds/otherShares.ts';
import { postQuickState, type CoordinationResult, type SentState } from './coordinationApi.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';

const TITLE = 'Request for help';
const SENT = 'Your request for help was sent to the conversation. If you don’t hear back soon, contact someone you trust directly.';
const UNCONFIRMED = 'We could not confirm your request for help. Check the conversation to see whether it was sent, or contact someone you trust directly.';

/** `isCovered`: whether a sheet or dialog hides the panel now. `ask` answers whether the panel is still there and the request was sent. */
export function useHelpRequest(threadId: string, isCovered: () => boolean, onUnconfirmed?: () => void) {
  const mounted = useRef(false);
  const focused = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => { focused.current = false; };
  }, []));
  const { pending, alerting, setAlerting, failure, showFailure, clearFailure } = useHostAlert(
    useCallback(() => !mounted.current || !focused.current || isCovered(), [isCovered]),
  );

  const ask = useCallback(async (): Promise<boolean> => {
    if (pending.current) return false;
    pending.current = true;
    setAlerting(true);
    clearFailure();
    const account = currentAccountKey();
    let result: CoordinationResult<SentState>;
    try {
      result = await postQuickState(threadId, 'NEED_HELP');
    } catch {
      result = { ok: false, error: 'unconfirmed', unconfirmed: true };
    }
    pending.current = false;
    if (mounted.current) setAlerting(false);
    const viewer = currentAccountKey();
    if (viewer !== account && viewer !== ANONYMOUS_VIEWER && viewer !== undefined) return false;

    const unconfirmed = !result.ok && result.unconfirmed === true;
    // The server's reason stays in its own conversation; the dialog can open over another one.
    const sent = !result.ok ? null : result.data.idempotentReplay
      ? `Your request for help was already in the conversation. ${alreadyThere(result.data.createdAt, '“Need help”')}` : SENT;
    const [here, elsewhere] = sent ? [sent, sent] : unconfirmed ? [UNCONFIRMED, UNCONFIRMED] : [
      `${errorCopy(!result.ok && result.message, 'Your request for help was not sent.')}\n\nYou can also contact someone you trust directly.`,
      'Your request for help was not sent. Go back to the conversation to try again, or contact someone you trust directly.',
    ];
    const shown = showFailure({ title: TITLE, body: `${here}\n\n${NEED_HELP_EMERGENCY}`, retry: false });
    if (!shown || !result.ok) showAlert(TITLE, `${shown ? here : elsewhere}\n\n${NEED_HELP_EMERGENCY}`, undefined, { account: account ?? null });
    if (unconfirmed && mounted.current) onUnconfirmed?.();
    return result.ok && mounted.current;
  }, [threadId, pending, setAlerting, clearFailure, showFailure, onUnconfirmed]);

  return { ask, asking: alerting, told: failure, dismiss: clearFailure };
}
