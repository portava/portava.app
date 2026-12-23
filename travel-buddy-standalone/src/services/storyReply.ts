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
 *      before anything reaches a chat.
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
import { captureMessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { replyToStory } from './stories.ts';
import { openDirectThread } from './messaging.ts'; import { sendSharedCard, type SharedCardSend } from '../features/telegraph/sharing/sendSharedCard.ts';

/** `waiting`: stored on this device, not sent yet. The caller says so (tellNotSent); a second try would make a second reply. */
export type StoryReplyResult = { ok: true; threadId: string; waiting?: Extract<SharedCardSend, { state: 'waiting' }> } | { ok: false; message: string };

const REPLY_MAX = 1000;

export async function sendStoryReply(input: { storyId: string; ownerId: string; text: string }): Promise<StoryReplyResult> {
  const text = input.text.trim();
  if (!text) return { ok: false, message: 'Write a reply first.' };
  if (text.length > REPLY_MAX) return { ok: false, message: `Replies can be up to ${REPLY_MAX} characters.` };

  const changed = { ok: false as const, message: 'Your sign-in changed. Reopen Stories before replying.' };
  const owner = captureMessagingOwnerRequest();
  if (!owner?.isCurrent()) return changed;
  const gated = await replyToStory(input.storyId, text, owner);
  if (!owner.isCurrent()) return changed;
  if (!gated.ok) return { ok: false, message: 'This story is no longer available to reply to.' };

  const thread = await openDirectThread(input.ownerId);
  if (!owner.isCurrent()) return changed;
  if (!thread.ok || !thread.data?.threadId) {
    return { ok: false, message: (!thread.ok && thread.message) || 'Could not open a chat with this person. Please try again.' };
  }
  const threadId = thread.data.threadId;
  const body = `Replied to your story: ${text}`;

  const sent = await sendSharedCard(threadId, body, {});
  switch (sent.state) {
    case 'sent': return { ok: true, threadId };
    case 'ended': return changed;
    case 'waiting': return { ok: true, threadId, waiting: sent };
    default: return { ok: false, message: sent.message };
  }
}
