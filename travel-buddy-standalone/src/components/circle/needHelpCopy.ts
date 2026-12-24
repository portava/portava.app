/**
 * Owner decision K (2026-12-18): what a member reads when "Alert the host" did not go through.
 * The server answers with a reason (routes/circle.ts NEED_HELP_REASON); a request that never
 * got an answer has an UNKNOWN outcome (services/circle.ts). The wording below is the owner's.
 * The app has no knowledge of being offline before it sends, so "not sent" is never guessed
 * from a missing answer.
 *
 *  - "Try Again" is offered only where a second press can succeed.
 *  - "Open Safe Return" is offered on every one of these.
 *  - `delivery_uncertain` is never worded as "not sent": the host may hold the alert.
 *  - Every one carries the emergency sentence, and so does the success text.
 */
/**
 * Owner decision of 2026-12-19, the body word for word. It replaces "Alert sent to the host … has
 * been alerted": the server answers once the host's notice is stored and a push can reach them,
 * which is not the same as the host having seen it. The title is not the owner's text.
 * The owner also wants the emergency sentence below it (same day), laid out as on a failure:
 * the screen shows NEED_HELP_SENT_BODY.
 */
export const NEED_HELP_SENT = tr('circle.wereAlertingHostIfDontHearFrom');
export const NEED_HELP_SENT_TITLE = tr('circle.alertingYourHost');
export const NEED_HELP_EMERGENCY = tr('circle.ifYoureImmediateDangerContactLocalEmergency');
const withEmergency = (text: string) => `${text}\n\n${NEED_HELP_EMERGENCY}`;
export const NEED_HELP_SENT_BODY = withEmergency(NEED_HELP_SENT);

export interface NeedHelpFailureCopy { title: string; body: string; retry: boolean }

export function needHelpFailureCopy(
  failure: { reason?: string | null; status?: number },
  contextType: 'trip' | 'event',
): NeedHelpFailureCopy {
  const onTrip = contextType === 'trip';
  const say = (title: string, text: string, retry = false): NeedHelpFailureCopy => ({ title, body: withEmergency(text), retry });
  switch (failure.reason) {
    case 'login_changed':
      return say(tr('circle.alertNotSent'), tr('circle.yourSignChangedPressINeedHelp'), false);
    case 'sign_in_unchecked':
      return say(tr('circle.alertNotSent'), tr('circle.weCouldNotVerifySignTryAgain'), true);
    case 'no_host':
      return say(tr('circle.alertNotSent'), onTrip ? tr('circle.noHostLinkedTrip') : tr('circle.noHostLinkedEvent'));
    case 'requester_is_host':
      return say(tr('circle.alertNotSent'), onTrip ? tr('circle.youreHostOfTrip') : tr('circle.youreHostOfEvent'));
    case 'host_unreachable':
      return say(tr('circle.alertNotSent'), tr('circle.yourHostCantReceiveAlertsRightNow'));
  }
  // The alert may have been stored and pushed: the server could not confirm it, or its answer never
  // arrived (no reply inside the time limit, a dropped connection, a gateway's 502 or 504, a reply
  // that could not be read). Never "not sent", and no "Try Again": a second press could alert twice.
  // A 5xx our own server wrote is unknown too, unless it is one of the two refusals the need-help
  // route makes before it looks for the host. An error written after that step began (a 500 once
  // the host's notice was stored) may follow an alert that reached the host.
  const serverFault = (failure.status ?? 0) >= 500 && (failure.reason == null || !BEFORE_HOST_STEP.has(failure.reason));
  const unknown = failure.reason == null || UNKNOWN_OUTCOME.has(failure.reason) || failure.status === 502 || failure.status === 504 || serverFault;
  if (unknown) return say(tr('circle.alertStatusUnknown'), tr('circle.weCouldntConfirmWhetherHostAlertedContact'));
  // Refusals the server makes before it looks for the host. Their wording was here before decision K.
  if (failure.status === 429) return say(tr('circle.alertNotSent'), tr('circle.youHaveSentSeveralAlertsShortTime'));
  if (failure.status === 403) return say(tr('circle.alertNotSent'), tr('circle.youNotMemberCircleSoHostCould'));
  // Known not to have been sent: the server said `not_sent`, the server itself refused or failed
  // before it reached the host step, or the app has no server to ask. Trying again can help.
  return say(tr('circle.alertNotSent'), tr('circle.weCouldntSendAlertCheckConnectionTry'), true);
}

/** `error` of the need-help route's 5xx refusals before its host step (routes/circle.ts; a server test pins the list). */
export const BEFORE_HOST_STEP: ReadonlySet<string> = new Set(['server_not_configured', 'db_error']);
const UNKNOWN_OUTCOME: ReadonlySet<string> = new Set(['delivery_uncertain', 'no_answer', 'unreadable_answer', 'unknown']);

import { tr } from '../../i18n/index.ts';
