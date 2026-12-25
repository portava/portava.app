import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import { keptBack, UNCONFIRMED, type SharedCardSend } from '../sharing/sendSharedCard.ts';
import { alreadyThere, untilWhen } from './otherShares.ts';
import { sendTypedMessage, type RunningShare, type SendableKind } from './kindsApi.ts'; import { errorCopy } from '../../../lib/errorCopy.ts'; import { tr, sentenceGap } from '../../../i18n/index.ts';

/**
 * What a person wrote in a sheet of the open chat (a place, a Memory Note), sent
 * as a typed message. Those are not encrypted, so in an encrypted chat, and while
 * that is not known, nothing leaves the phone. `otherShares` is for tellOtherShares.
 *
 * `cancelled` says whether the person took it back since. What has not left the
 * phone by then does not leave it, and nobody is told. `anyway` is a message that
 * had left before, for tellSentAnyway; one that may have arrived is told as such.
 * `earlier` says that the first try had arrived, and that nothing new was sent now.
 */
export async function sendTypedFromChat(threadId: string, kind: SendableKind, payload: unknown, encrypted?: boolean | null, cancelled: () => boolean = () => false): Promise<Exclude<SharedCardSend, { state: 'sent' }> | { state: 'sent'; otherShares?: RunningShare[] | null; anyway?: { id: string }; earlier?: string }> {
  const account = currentAccountKey();
  const kept = await keptBack(threadId, encrypted);
  if (cancelled()) return { state: 'ended' };
  if (kept) return kept;
  const sent = await sendTypedMessage(threadId, kind, payload, cancelled);
  if (currentAccountKey() !== account) return { state: 'ended' };
  if (sent.ok) return { state: 'sent', ...(sent.data.otherShares !== undefined ? { otherShares: sent.data.otherShares } : {}), ...(cancelled() ? { anyway: { id: sent.data.id } } : sent.data.idempotentReplay ? { earlier: `${alreadyThere(sent.data.createdAt)}${untilWhen(payload, 'telegraph.itEndsBy')}` } : {}) };
  const endIt = untilWhen(payload, 'telegraph.itRunsUntil') ? `${sentenceGap()}${tr('telegraph.youCanEndThereEnd')}` : '';
  if (cancelled()) return sent.unconfirmed ? { ...UNCONFIRMED, message: tr('telegraph.youCancelledWhileBeingSentWeCould', { untilWhen: untilWhen(payload, 'telegraph.ifDidEnds'), endIt }) } : { state: 'ended' };
  if (sent.unconfirmed && endIt) return { ...UNCONFIRMED, message: tr('telegraph.weCouldNotConfirmLookChatBefore2', { untilWhen: untilWhen(payload, 'telegraph.yourLocationMaySharedChatNowUntil'), endIt }) };
  return sent.unconfirmed ? UNCONFIRMED : { state: 'failed', title: tr('telegraph.couldNotSend'), message: errorCopy(sent.message, tr('common.pleaseTryAgain')) };
}
