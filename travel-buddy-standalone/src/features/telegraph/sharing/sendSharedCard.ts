import { cancelPendingMessage, sendMessage, type MsgResult } from '../../../services/messaging.ts';
import { captureObservedOwnerSnapshot, currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import { E2eeSendBlockedError } from '../../../lib/e2ee/threadCrypto.ts';
import { fetchConversationProjection } from '../conversation/conversationProjection.ts'; import { alreadyThere } from '../kinds/otherShares.ts';
import { shareObjectIntoThread } from './shareApi.ts';
import type { ShareRef } from './shareApi.ts';
import { newShareAttempts, type ShareAttempts } from './shareAttempts.ts';
import { READ_ANSWER_MS, answerWithin } from '../../../lib/answerWithin.ts'; import { CARD_REFUSED, CARD_REFUSED_MESSAGE, CARD_REFUSED_TITLE, tellRefusalMyself } from '../outbox/refusedCard.ts'; import { errorCopy } from '../../../lib/errorCopy.ts'; import { tr } from '../../../i18n/index.ts';

export type SharedCardSend =
  | { state: 'sent'; /** The first try had arrived, so nothing new was sent now: these words say it, for tellAlreadyThere. */ earlier?: string }
  /** The account changed on the way. Whoever uses the phone now is told nothing. */
  | { state: 'ended' }
  /** Kept on this device; the open chat sends it again by itself (useThreadOutbox). Another try would make a second message. */
  | { state: 'waiting'; title: string; message: string; /** That chat is on the screen already. */ chatOpen?: true }
  /** 'unconfirmed': it may have arrived, so nobody is told to send it again without looking. */
  | { state: 'refused' | 'failed' | 'unconfirmed'; title: string; message: string };

const FAILED = { state: 'failed', title: tr('telegraph.couldNotSend'), message: tr('common.somethingWentWrongPleaseTryAgain') } as const;
export const UNCONFIRMED = { state: 'unconfirmed', title: tr('telegraph.notConfirmed'), message: tr('telegraph.weCouldNotConfirmLookChatBefore') } as const;
/** Nothing may leave the phone before it is known whether the chat is encrypted. */
export const CHAT_NOT_CHECKED = { ...FAILED, message: tr('telegraph.weCouldNotCheckWhetherChatEncrypted') } as const;
export const NOT_IN_ENCRYPTED = { state: 'refused', title: CARD_REFUSED_TITLE, message: tr('telegraph.thisChatEncryptedCantSharedThereYet') } as const; /** The person unsent it, or it was taken out of the chat, before this repetition. */ const REMOVED = { state: 'refused', title: tr('telegraph.notShared'), message: tr('telegraph.thisSharedHereBeforeThenRemovedFrom') } as const;

/** Only the open chat sends a waiting card, so the words name the cause and that condition, and no more. */
function waitingCard(result: MsgResult<unknown>, chatOpen: boolean): SharedCardSend {
  const seconds = result.retryAfterSeconds ?? 0;
  const [cause, when] = result.errorKind === 'network_unreachable' ? [tr('telegraph.theConnectionWasInterrupted'), tr('telegraph.onceConnected')]
    : result.errorKind === 'rate_limited' ? [tr('telegraph.youSendingTooFast'), seconds > 60 ? tr('telegraph.inAboutMinutes', { count: Math.ceil(seconds / 60) }) : tr('telegraph.inAMinute')]
    : [tr('telegraph.portavaCouldNotSendRightNow'), tr('telegraph.inALittleWhile')];
  const next = chatOpen ? tr('telegraph.keepChatOpenWillTryAgain', { when }) : tr('telegraph.openChatWillTryAgain', { when });
  return { state: 'waiting', title: tr('telegraph.notSentYet'), message: tr('telegraph.itSavedDeviceDontNeedShareAgain', { cause, next }), ...(chatOpen ? { chatOpen: true as const } : {}) };
}

/**
 * The server said no for good, and why. Trying again changes nothing, so the
 * words do not ask for it. The entry stays in the chat as a failed message;
 * the person can remove it there, or send it once the reason is gone.
 */
function refusedByServer(result: MsgResult<unknown>): SharedCardSend | null {
  const why = (result.refused || result.errorKind === 'forbidden') ? errorCopy(result.message, '') : null;
  return why ? { state: 'refused', title: tr('telegraph.couldNotSend'), message: tr('telegraph.itStaysChatMessageNotSent', { why: why.replace(/[^.!?؟]$/, '$&.') }) } : null;
}

/** What the caller already knows wins; otherwise the server is asked. Null: no answer, so do not send. `sayWhy` gets the words for it. */
export async function chatIsEncrypted(threadId: string, known?: boolean | null, sayWhy?: SayWhy): Promise<boolean | null> {
  const answer = await encryptionOf(threadId, known); if (typeof answer === 'boolean') return answer;
  sayWhy?.(answer); return null;
} /** One of two fixed texts, and nothing of the chat. */
type SayWhy = (words: typeof CHAT_NOT_CHECKED | typeof MAY_NOT_SEND) => void;

interface SendOptions {
  /** Asked when the answer is in, because the person can leave the chat before that. */
  chatOpen?: boolean | (() => boolean);
  /** From the chat list or the open chat, when known. */
  encrypted?: boolean | null;
  /**
   * What an encrypted chat gets instead of a card. The server cannot check or
   * redraw a card there, and drawing one would ask the server about its content.
   * A card without this is refused on the phone.
   */
  encryptedText?: () => string | null;
}

/**
 * Sends a card, a link or a reply from outside the message field and says what
 * became of it. A card the server will never take is removed from this device
 * again; left there, the chat would show it to the sender as a failed message.
 */
export async function sendSharedCard(
  threadId: string, body: string,
  /** Empty for plain text, such as a link. */
  kind: { msgType: 'system'; subtype: 'discovery_card' | 'compass_card' | 'post_card' | 'meetup' } | { msgType?: undefined },
  { chatOpen = false, encrypted, encryptedText }: SendOptions = {},
): Promise<SharedCardSend> {
  const account = currentAccountKey();
  const ended = () => currentAccountKey() !== account;
  const isE2ee = await encryptionOf(threadId, encrypted);
  if (ended()) return { state: 'ended' };
  if (typeof isE2ee !== 'boolean') return isE2ee;
  const text = isE2ee && kind.msgType ? encryptedText?.() : body;
  if (!text) return NOT_IN_ENCRYPTED;

  const clientId = `c_${Date.now()}_${Math.random().toString(36).slice(2)}`;
  // The caller shows the refusal. For any other outcome the open chat says what comes later.
  const leaveToChat = tellRefusalMyself(clientId);
  // A mute or block that completes meanwhile must not hide the server's answer, or the card is sent twice.
  const login = captureObservedOwnerSnapshot({ loginOnly: true });
  try {
    const result = await sendMessage(threadId, text, { ...(isE2ee ? { isE2ee } : kind), clientId }, ...(login ? [login] : []));
    if (ended()) { leaveToChat(); return { state: 'ended' }; }
    if (!result.ok && result.reason === CARD_REFUSED) {
      await cancelPendingMessage(clientId).catch(() => undefined);
      return { state: 'refused', title: CARD_REFUSED_TITLE, message: errorCopy(result.message, CARD_REFUSED_MESSAGE) };
    }
    leaveToChat();
    if (result.ok) return { state: 'sent' };
    return result.retryable || result.held || result.errorKind === 'network_unreachable'
      ? waitingCard(result, typeof chatOpen === 'function' ? chatOpen() : chatOpen) : refusedByServer(result) ?? FAILED;
  } catch (error) {
    leaveToChat();
    if (ended()) return { state: 'ended' };
    // It could not be encrypted, so it was neither sent nor stored. Its own words say why.
    return error instanceof E2eeSendBlockedError ? { ...FAILED, message: errorCopy(error, FAILED.message) } : FAILED;
  }
}

/**
 * A post, a video, an event or a memory as a typed reference. It goes straight to the server and is
 * never stored here. When the answer is lost the message may be in the chat, so
 * that is said, and a repetition carries the same id: a server that knows it
 * writes no second message, and an older one is the reason to look first.
 */
export async function sendSharedReference(
  threadId: string, { objectType, objectId }: Pick<ShareRef, 'objectType' | 'objectId'>, note: string | null, attempts: ShareAttempts = newShareAttempts(),
): Promise<SharedCardSend> {
  const account = currentAccountKey();
  // As above: a mute that completes meanwhile must not make a stored share look like a failed one.
  const owner = captureObservedOwnerSnapshot({ loginOnly: true });
  const attempt = attempts.of(threadId, objectType, objectId, note);
  const sent = await shareObjectIntoThread(threadId, objectType, objectId, note, { ...(owner ? { owner } : {}), clientId: attempt.clientId });
  if (sent.ok) attempts.confirm(attempt); else if (sent.removed) attempts.end(attempt); if (currentAccountKey() !== account) return { state: 'ended' };
  if (sent.ok) {
    const { idempotentReplay, createdAt } = (sent.data ?? {}) as { idempotentReplay?: boolean; createdAt?: string };
    return { state: 'sent', ...(idempotentReplay ? { earlier: alreadyThere(createdAt, tr('common.share')) } : {}) };
  }
  if (sent.removed) return REMOVED;
  // A refused repetition says nothing about the first try, whose answer was lost.
  if (sent.unconfirmed) attempt.unconfirmed = true;
  if (attempt.unconfirmed) return UNCONFIRMED; if (sent.error === 'e2ee_thread') return NOT_IN_ENCRYPTED;
  return sent.message ? { state: 'refused', title: tr('telegraph.couldNotSend'), message: errorCopy(sent.message, FAILED.message) } : FAILED;
}

/**
 * Asked before words, a recording or a file go to the server as they are: it
 * refuses them in an encrypted chat only after it has received them. Null: they
 * may go. `known` is what the open chat was told; without that the server is asked.
 */
export async function keptBack(threadId: string, known?: boolean | null): Promise<{ state: 'ended' } | typeof CHAT_NOT_CHECKED | typeof NOT_IN_ENCRYPTED | typeof MAY_NOT_SEND | null> {
  const account = currentAccountKey();
  const encrypted = await encryptionOf(threadId, known);
  if (currentAccountKey() !== account) return { state: 'ended' };
  return typeof encrypted !== 'boolean' ? encrypted : encrypted ? NOT_IN_ENCRYPTED : null;
}

/** The person was removed from the chat, or may not write there. Another try changes nothing, and the server does not say which it is. */
const MAY_NOT_SEND = { state: 'refused', title: tr('telegraph.couldNotSend'), message: tr('telegraph.youCantSendMessagesChatSoNothing') } as const;

/** Whether the chat is encrypted, or why that is not known. */
async function encryptionOf(threadId: string, known?: boolean | null): Promise<boolean | typeof CHAT_NOT_CHECKED | typeof MAY_NOT_SEND> {
  if (typeof known === 'boolean') return known;
  const chat = await answerWithin(READ_ANSWER_MS, () => fetchConversationProjection(threadId), null).catch(() => null);
  const isE2ee = chat?.conversation?.isE2ee;
  if (typeof isE2ee === 'boolean') return isE2ee;
  return chat?.degraded === false && chat.conversation?.degraded === false && chat.capabilities?.canSendMessage === false ? MAY_NOT_SEND : CHAT_NOT_CHECKED;
}
