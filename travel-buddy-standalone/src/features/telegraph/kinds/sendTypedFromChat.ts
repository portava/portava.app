import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import { keptBack, UNCONFIRMED, type SharedCardSend } from '../sharing/sendSharedCard.ts';
import { untilWhen } from './otherShares.ts';
import { sendTypedMessage, type RunningShare, type SendableKind } from './kindsApi.ts';

/**
 * What a person wrote in a sheet of the open chat (a place, a Memory Note), sent
 * as a typed message. Those are not encrypted, so in an encrypted chat, and while
 * that is not known, nothing leaves the phone. `otherShares` is for tellOtherShares.
 *
 * `cancelled` says whether the person took it back since. What has not left the
 * phone by then does not leave it, and nobody is told. `anyway` is a message that
 * had left before, for tellSentAnyway; one that may have arrived is told as such.
 */
export async function sendTypedFromChat(threadId: string, kind: SendableKind, payload: unknown, encrypted?: boolean | null, cancelled: () => boolean = () => false): Promise<Exclude<SharedCardSend, { state: 'sent' }> | { state: 'sent'; otherShares?: RunningShare[] | null; anyway?: { id: string } }> {
  const account = currentAccountKey();
  const kept = await keptBack(threadId, encrypted);
  if (cancelled()) return { state: 'ended' };
  if (kept) return kept;
  const sent = await sendTypedMessage(threadId, kind, payload, cancelled);
  if (currentAccountKey() !== account) return { state: 'ended' };
  if (sent.ok) return { state: 'sent', ...(sent.data.otherShares !== undefined ? { otherShares: sent.data.otherShares } : {}), ...(cancelled() ? { anyway: { id: sent.data.id } } : {}) };
  if (cancelled()) return sent.unconfirmed ? { ...UNCONFIRMED, message: `You cancelled this while it was being sent, and we could not confirm whether it arrived. Look in the chat.${untilWhen(payload, 'If it did, it ends by', ' at the latest')}` } : { state: 'ended' };
  return sent.unconfirmed ? UNCONFIRMED : { state: 'failed', title: 'Could not send', message: sent.message ?? 'Please try again.' };
}
