import { cancelPendingMessage, sendMessage } from '../../../services/messaging.ts';

export type SharedCardSend =
  | { state: 'sent' }
  /** Kept on this device; the open chat sends it again by itself (useThreadOutbox). Another try would make a second message. */
  | { state: 'waiting'; title: string; message: string }
  | { state: 'refused' | 'failed'; title: string; message: string };

const FAILED = { state: 'failed', title: 'Could not send', message: 'Something went wrong. Please try again.' } as const;

/**
 * Sends a place or Compass card and says what became of it. A card the server
 * will never take is removed from this device again; left there, the chat would
 * show it to the sender as a message that failed.
 */
export async function sendSharedCard(
  threadId: string, body: string, kind: { msgType: 'system'; subtype: 'discovery_card' | 'compass_card' },
): Promise<SharedCardSend> {
  const clientId = `c_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  try {
    const result = await sendMessage(threadId, body, { ...kind, clientId });
    if (result.ok) return { state: 'sent' };
    if (result.reason === 'card_source_required') {
      await cancelPendingMessage(clientId).catch(() => undefined);
      return { state: 'refused', title: "Couldn't share", message: result.message ?? "This can't be shared in a chat yet." };
    }
    if (result.retryable || result.errorKind === 'network_unreachable') {
      return { state: 'waiting', title: 'Not sent yet', message: "It is saved on this device. Open the chat when you are back online and it will be sent. You don't need to share it again." };
    }
    return FAILED;
  } catch { return FAILED; }
}
