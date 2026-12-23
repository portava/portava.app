import { cancelPendingMessage, sendMessage, type MsgResult } from '../../../services/messaging.ts';
import { CARD_REFUSED, CARD_REFUSED_MESSAGE, CARD_REFUSED_TITLE, tellRefusalMyself } from '../outbox/refusedCard.ts';

export type SharedCardSend =
  | { state: 'sent' }
  /** Kept on this device; the open chat sends it again by itself (useThreadOutbox). Another try would make a second message. */
  | { state: 'waiting'; title: string; message: string }
  | { state: 'refused' | 'failed'; title: string; message: string };

const FAILED = { state: 'failed', title: 'Could not send', message: 'Something went wrong. Please try again.' } as const;

/** Only the open chat sends a waiting card, so the words name the cause and that condition, and no more. */
function waitingCard(result: MsgResult<unknown>, chatOpen: boolean): SharedCardSend {
  const seconds = result.retryAfterSeconds ?? 0;
  const [cause, when] = result.errorKind === 'network_unreachable' ? ['The connection was interrupted.', 'once you are connected']
    : result.errorKind === 'rate_limited' ? ['You are sending too fast.', seconds > 60 ? `in about ${Math.ceil(seconds / 60)} min` : 'in a minute']
    : ['Portava could not send it right now.', 'in a little while'];
  const next = chatOpen ? `Keep this chat open and it will try again ${when}.` : `Open the chat ${when} and it will try again.`;
  return { state: 'waiting', title: 'Not sent yet', message: `${cause} It is saved on this device. ${next} You don't need to share it again.` };
}

/**
 * Sends a place or Compass card and says what became of it. A card the server
 * will never take is removed from this device again; left there, the chat would
 * show it to the sender as a message that failed.
 */
export async function sendSharedCard(
  threadId: string, body: string, kind: { msgType: 'system'; subtype: 'discovery_card' | 'compass_card' }, { chatOpen = false } = {},
): Promise<SharedCardSend> {
  const clientId = `c_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  // The caller shows the refusal. For any other outcome the open chat says what comes later.
  const leaveToChat = tellRefusalMyself(clientId);
  try {
    const result = await sendMessage(threadId, body, { ...kind, clientId });
    if (!result.ok && result.reason === CARD_REFUSED) {
      await cancelPendingMessage(clientId).catch(() => undefined);
      return { state: 'refused', title: CARD_REFUSED_TITLE, message: result.message ?? CARD_REFUSED_MESSAGE };
    }
    leaveToChat();
    if (result.ok) return { state: 'sent' };
    return result.retryable || result.errorKind === 'network_unreachable' ? waitingCard(result, chatOpen) : FAILED;
  } catch { leaveToChat(); return FAILED; }
}
