/**
 * After an answer that did not confirm what was pressed: the timer is read first, every reader of it hears what is
 * known now, and the person is told the true reason and the way out. A timer that is already closed is called that.
 */
import { getActiveSession, type SafeReturnSession } from '../../services/safeReturn.ts';
import { captureMessagingLogin } from '../../services/messagingOwnerRequest.ts';
import { tellTimerAnswer } from './timerAnswers.ts';
import { ARRIVED, layoverRule, SAFE, withKnownLayover } from './timerLayover.ts';

export type TimerNow = { state: 'closed' } | { state: 'open'; session: SafeReturnSession } | { state: 'unknown'; session: SafeReturnSession };

/** The person waits for a word while this is read. */
const READ_LIMIT_MS = 4_000;
const LINKED = ['layover_deadline_cannot_extend', 'record_airport_arrival_on_layover'];

/** `isCurrent`: the login that pressed. Its end leaves the answer unknown, and nobody hears it. */
export async function readTimerNow(session: SafeReturnSession, isCurrent: () => boolean, reason?: string): Promise<TimerNow> {
  // An owner of its own: a request without a token can have ended the one that pressed.
  const owner = captureMessagingLogin();
  if (!owner || !isCurrent()) return { state: 'unknown', session };
  if (reason && LINKED.includes(reason)) tellTimerAnswer(owner, { kind: 'linked', timerId: session.id });
  const over = (timer: SafeReturnSession): SafeReturnSession => reason === 'layover_ended' && timer.layover
    ? { ...timer, layover: { ...timer.layover, live: false } } : timer;

  let limit: ReturnType<typeof setTimeout> | undefined;
  const tooLong = new Promise<null>(resolve => { limit = setTimeout(() => resolve(null), READ_LIMIT_MS); });
  const read = await Promise.race([getActiveSession({ owner, isCurrent }).catch(() => null), tooLong]);
  clearTimeout(limit);
  if (!isCurrent()) return { state: 'unknown', session };
  // Switched off for now says nothing about this timer.
  if (!read || read.unavailable || read.featureEnabled === false) {
    if (reason === 'layover_ended') tellTimerAnswer(owner, { kind: 'open', session: over(session) });
    return { state: 'unknown', session: over(session) };
  }
  if (read.session?.id !== session.id) {
    tellTimerAnswer(owner, { kind: 'closed', timerId: session.id });
    if (read.session) tellTimerAnswer(owner, { kind: 'open', session: read.session });
    return { state: 'closed' };
  }
  const now = over(withKnownLayover(read.session, session));
  tellTimerAnswer(owner, { kind: 'open', session: now });
  return { state: 'open', session: now };
}

const ALERTS = 'Until then your contacts may be alerted.';

/** `pressed`: the timer as it was when the button was pressed. */
export function refusalWords(action: 'safe' | 'extend', now: TimerNow, reason: string | undefined, pressed: SafeReturnSession): [title: string, body: string] {
  if (now.state === 'closed') {
    return action === 'extend' ? ['Timer already closed', 'This timer is closed, so there is nothing to extend.']
      : ['Timer closed', 'This timer is closed. There is nothing more to answer.'];
  }
  const rule = layoverRule(now.session);
  const close = rule === 'live' ? `Press "${ARRIVED}" when you are there to close it.`
    : rule === 'over' ? `That layover is over, so press "${SAFE}" to close it.`
    : `To close it, open your layover and report that you are back at the airport. If the layover is over, press "${SAFE}".`;
  switch (reason) {
    case 'layover_deadline_cannot_extend':
      return ['Timer not extended', `This timer belongs to a layover. It ends when you need to be back at the airport, so it cannot be extended. ${close} ${ALERTS}`];
    case 'record_airport_arrival_on_layover':
      return ['Timer not closed', `This timer belongs to your layover. ${close} ${ALERTS}`];
    case 'layover_ended':
      return ['Timer not closed', `This layover has ended, so it takes no arrival report any more. Press "${SAFE}" to close the timer. ${ALERTS}`];
    case 'arrival_saved_timer_open':
      return ['Timer not closed', `Your arrival at the airport was saved, but the timer is not closed yet. Press "${rule === 'live' ? ARRIVED : SAFE}" again. ${ALERTS}`];
    case 'layover_unavailable': case 'airport_presence_unavailable': case 'layover_safe_return_unavailable':
      return [action === 'extend' ? 'Timer not extended' : 'Timer not closed',
        `We could not check the layover of this timer, so nothing was changed. Try again in a moment. ${ALERTS}`];
    default:
      if (action === 'extend' && now.state === 'open' && pressed.status === 'missed' && now.session.status === 'active' && now.session.timerEndAt) {
        return ['Timer running again', `This timer is running again. Check in by ${new Date(now.session.timerEndAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`];
      }
      return ['Timer update not confirmed', 'Check Safe Return before trying again. Your contacts may still be alerted.'];
  }
}
