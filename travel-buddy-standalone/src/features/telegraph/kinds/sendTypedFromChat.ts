import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import { keptBack, UNCONFIRMED, type SharedCardSend } from '../sharing/sendSharedCard.ts';
import { sendTypedMessage, type SendableKind } from './kindsApi.ts';

/**
 * What a person wrote in a sheet of the open chat (a place, a Memory Note), sent
 * as a typed message. Those are not encrypted, so in an encrypted chat, and while
 * that is not known, nothing leaves the phone.
 */
export async function sendTypedFromChat(threadId: string, kind: SendableKind, payload: unknown, encrypted?: boolean | null): Promise<SharedCardSend> {
  const account = currentAccountKey();
  const kept = await keptBack(threadId, encrypted);
  if (kept) return kept;
  const sent = await sendTypedMessage(threadId, kind, payload);
  if (currentAccountKey() !== account) return { state: 'ended' };
  if (sent.ok) return { state: 'sent' };
  return sent.error === 'network' ? UNCONFIRMED : { state: 'failed', title: 'Could not send', message: sent.message ?? 'Please try again.' };
}
