/**
 * A reply to a Highlight, sent once however often the person presses Send.
 *
 * The answer can be lost after the server wrote the reply. The same text to the
 * same Highlight then keeps its id until the server confirms it, so a server that
 * knows the id answers the repetition with the first reply. An older server does
 * not, which is why the person is told to look first.
 *
 * The server writes the reply into the chat with the author and refuses it when
 * that chat is encrypted, but only after it has received the words. So the phone
 * looks first, and sends nothing when it cannot tell.
 */
import { CHAT_NOT_CHECKED, keptBack, UNCONFIRMED } from '../features/telegraph/sharing/sendSharedCard.ts';
import { listedEncryption } from '../features/telegraph/sharing/listedEncryption.ts';
import { getMyThreads } from './messaging.ts';
import { accountShareAttempts } from '../features/telegraph/sharing/shareAttempts.ts';
import { replyToHighlight } from './highlights.ts';
import { currentAccountKey } from './observedOwnerSnapshot.ts'; import { errorCopy } from '../lib/errorCopy.ts';

export type HighlightReplySend =
  | { state: 'sent'; threadId: string }
  /** Nothing to say: another account is in use now, or the same reply is on its way already. */
  | { state: 'ended' }
  | { state: 'failed' | 'refused' | 'unconfirmed'; title: string; message: string };

/** Without a chat between the two there is nothing encrypted yet: the server makes an ordinary one for the reply. */
async function keptFromAuthor(authorId: string): Promise<Exclude<Awaited<ReturnType<typeof keptBack>>, { state: 'ended' }>> {
  const listed = await getMyThreads();
  if (!listed.ok || !listed.data) return CHAT_NOT_CHECKED;
  const chats = listed.data.threads.filter((thread) => thread.threadType === 'direct' && thread.otherMembers.length === 1 && thread.otherMembers[0]!.id === authorId);
  if (!chats.length && listed.data.degraded?.length) return CHAT_NOT_CHECKED;
  for (const chat of chats) {
    const kept = await keptBack(chat.id, listedEncryption(chat));
    if (kept && kept.state !== 'ended') return kept;
  }
  return null;
}

export async function sendHighlightReply(highlightId: string, authorId: string, text: string): Promise<HighlightReplySend> {
  const account = currentAccountKey();
  const attempts = accountShareAttempts(account);
  const attempt = attempts.of(`highlight:${highlightId}`, 'HIGHLIGHT_REPLY', highlightId, text);
  if (attempt.sending) return { state: 'ended' };
  attempt.sending = true;
  const kept = await keptFromAuthor(authorId).catch(() => CHAT_NOT_CHECKED);
  if (kept || currentAccountKey() !== account) {
    attempt.sending = false;
    if (currentAccountKey() !== account) return { state: 'ended' };
    return attempt.unconfirmed ? UNCONFIRMED : kept!;
  }
  const result = await replyToHighlight(highlightId, text, attempt.clientId).finally(() => { attempt.sending = false; });
  const threadId = result.ok ? result.data?.threadId : undefined;
  const removed = Boolean(threadId) && result.data?.deleted === true;
  if (removed) attempts.end(attempt); else if (threadId) attempts.confirm(attempt);
  if (currentAccountKey() !== account) return { state: 'ended' };
  if (removed) {
    return { state: 'failed', title: 'Not sent', message: 'You sent this reply before and then removed it from the chat, so nothing was sent now. To send it as a new message, press Send again.' };
  }
  if (threadId) return { state: 'sent', threadId };
  // A yes that names no chat is not an answer. A refused repetition says nothing about the first try.
  if (result.unconfirmed || result.ok) attempt.unconfirmed = true;
  if (attempt.unconfirmed) return UNCONFIRMED;
  return { state: 'failed', title: 'Could not send reply', message: errorCopy(result.message, 'Try again.') };
}
