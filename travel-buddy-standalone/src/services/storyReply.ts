/**
 * sendStoryReply — a story reply that reaches the author (PLAT-F33).
 *
 * `POST /stories/:id/reply` writes `story_replies`, and nothing in the product
 * reads that table, so a reply sent through it alone was never seen. The flow
 * says a reply goes to the DM, and the DM is where the author reads.
 *
 * ORDER, AND WHY.
 *   1. The story route first. It is the gate: it re-checks, at send time, that
 *      the story is still active and still visible to the replier (block,
 *      audience, expiry). A story the replier can no longer see stops HERE,
 *      before anything reaches a chat. It never gets the reply itself: the
 *      server stores what it is given in plain text, and at this point nobody
 *      knows yet whether the chat is encrypted (CB88).
 *   2. `openDirectThread(author)` — the one funnel every 1:1 entry point goes
 *      through, so the DM permission rules and new-thread E2EE negotiation
 *      apply exactly as they do everywhere else.
 *   3. The text goes through `sendSharedCard`, the ordinary send path (moderation,
 *      translation, realtime) for a message from outside the chat. It asks first
 *      whether the chat is encrypted and then sends the reply ENCRYPTED. The
 *      reverse — sending an encrypted chat plain text — never happens.
 *
 * No server-side DM write was added: a second write path into threads would
 * skip the message-request and E2EE rules the send route already owns.
 */
import { captureMessagingLogin } from './messagingOwnerRequest.ts';
import { currentAccountKey } from './observedOwnerSnapshot.ts';
import { replyToStory } from './stories.ts';
import { openDirectThread } from './messaging.ts'; import { sendSharedCard, type SharedCardSend } from '../features/telegraph/sharing/sendSharedCard.ts'; import { chatNotOpened } from '../features/telegraph/sharing/chatNotOpened.ts'; import { tr } from '../i18n/index.ts'; import { STORY_REPLY } from '../features/telegraph/kinds/ownWords.ts';

/** `waiting`: stored on this device, not sent yet. The caller says so (tellNotSent); a second try would make a second reply. */
export type StoryReplyResult = { ok: true; threadId: string; waiting?: Extract<SharedCardSend, { state: 'waiting' }> } | { ok: false; message: string; /** Another account is in use now. It is told nothing. */ ended?: true };

const REPLY_MAX = 1000;
/** The story route wants a message. It gets this one for every reply; the words go to the chat alone. */
const GATE_MESSAGE = 'Private reply'; // i18n-ignore: nobody reads it, the server keeps a word of its own

export async function sendStoryReply(input: { storyId: string; ownerId: string; text: string }): Promise<StoryReplyResult> {
  const text = input.text.trim();
  if (!text) return { ok: false, message: tr('stories.writeAReplyFirst') };
  if (text.length > REPLY_MAX) return { ok: false, message: tr('stories.repliesCanUpCharacters', { replyMax: REPLY_MAX }) };

  const account = currentAccountKey();
  const changed = () => ({ ok: false as const, message: tr('stories.yourSignChangedReopenStoriesBeforeReplying'),
    ...(currentAccountKey() === account ? {} : { ended: true as const }) });
  // Ends with the login, not with a mute or "Not interested" elsewhere: the server checks the story itself.
  const owner = captureMessagingLogin();
  if (!owner?.isCurrent()) return changed();
  const gated = await replyToStory(input.storyId, GATE_MESSAGE, owner);
  if (!owner.isCurrent()) return changed();
  if (!gated.ok) return { ok: false, message: tr('stories.thisStoryNoLongerAvailableReply') };

  const thread = await openDirectThread(input.ownerId, owner);
  if (!owner.isCurrent()) return changed();
  if (!thread.ok || !thread.data?.threadId) {
    return { ok: false, message: chatNotOpened(thread) };
  }
  const threadId = thread.data.threadId;
  const body = `${STORY_REPLY}${text}`; // sentLine() says it in the reader's language

  const sent = await sendSharedCard(threadId, body, {});
  switch (sent.state) {
    case 'sent': return { ok: true, threadId };
    case 'ended': return changed();
    case 'waiting': return { ok: true, threadId, waiting: sent };
    default: return { ok: false, message: sent.message };
  }
}
