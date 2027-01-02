import type { MsgResult, ThreadSummary } from '../../../services/messaging.ts';

/** A setting that keeps new chats out does not end an old one, and the server need not say that there is one. */
const OLD_CHAT = ' If you already have a chat with them, use that one.';

/**
 * Why no chat with a person could be opened, in the app's own words: the
 * server's sentence names an API path. "No" has many causes there (settings, a
 * private profile, a block, a limit on the own account) and they all read the
 * same here, so nobody learns from this that they were blocked.
 *
 * With `inList`, the person's chat is in the list on this screen, so that is the way.
 */
export function chatNotOpened(result: Pick<MsgResult<unknown>, 'errorKind' | 'refused' | 'message'>, { inList = false } = {}): string {
  if (result.errorKind === 'forbidden') {
    if (inList) return 'Nothing was sent. You already have a chat with this person: choose it in the list. If you do not see it, clear the search first.';
    return (/message request/i.test(result.message ?? '')
      ? 'This person takes a message request before a new chat, so nothing was sent. You can send one from their profile.'
      : "You can't start a new chat with this person, so nothing was sent.") + OLD_CHAT;
  }
  if (result.refused) return 'Messaging is not available right now, so nothing was sent.';
  return 'Could not open a chat with this person. Please try again.';
}

/** The 1:1 chat with that person in a loaded list. An event's chat has the same type, but a title, and more people can join it. */
export function hasListedChat(threads: readonly ThreadSummary[], personId: string): boolean {
  return threads.some((thread) => thread.threadType === 'direct' && !thread.title
    && thread.otherMembers.length === 1 && thread.otherMembers[0]!.id === personId);
}
