/**
 * Owner decision K (2026-12-18): what a member reads when "Alert the host" did not go through.
 * The server answers with a reason (routes/circle.ts NEED_HELP_REASON); a request that never
 * got an answer is a connection failure. The wording below is the owner's.
 *
 *  - "Try Again" is offered only where a second press can succeed.
 *  - "Open Safe Return" is offered on every one of these.
 *  - `delivery_uncertain` is never worded as "not sent": the host may hold the alert.
 *  - Every one carries the emergency sentence.
 */
export const NEED_HELP_EMERGENCY = 'If you’re in immediate danger, contact local emergency services.';

export interface NeedHelpFailureCopy { title: string; body: string; retry: boolean }

export function needHelpFailureCopy(
  failure: { reason?: string | null; status?: number },
  contextType: 'trip' | 'event',
): NeedHelpFailureCopy {
  const place = contextType === 'trip' ? 'trip' : 'event';
  const say = (title: string, text: string, retry = false): NeedHelpFailureCopy => ({ title, body: `${text}\n\n${NEED_HELP_EMERGENCY}`, retry });
  switch (failure.reason) {
    case 'no_host':
      return say('Alert not sent', `There’s no host linked to this ${place}. Open Safe Return or contact someone you trust directly.`);
    case 'requester_is_host':
      return say('Alert not sent', `You’re the host of this ${place}. Open Safe Return or contact someone you trust directly.`);
    case 'delivery_uncertain':
      return say('Alert status unknown', 'We couldn’t confirm whether your host was alerted. Contact them directly or open Safe Return.');
    case 'host_unreachable':
      return say('Alert not sent', 'Your host can’t receive alerts right now. Contact them directly or open Safe Return.');
  }
  // Refusals the server makes before it looks for the host. Their wording was here before decision K.
  if (failure.status === 429) return say('Alert not sent', 'You have sent several alerts in a short time. Wait a moment, or open Safe Return to reach your emergency contacts.');
  if (failure.status === 403) return say('Alert not sent', 'You are not a member of this circle, so the host could not be alerted.');
  // `not_sent`, a server error, or no answer at all: nothing was submitted, and trying again can help.
  return say('Alert not sent', 'We couldn’t send your alert. Check your connection and try again, or open Safe Return.', true);
}
