import type { MsgResult } from '../../../services/messaging.ts';

/**
 * Why no chat with a person could be opened, in the app's own words: the
 * server's sentence names an API path. "No" has many causes there (settings, a
 * private profile, a block, a limit on the own account) and they all read the
 * same here, so nobody learns from this that they were blocked.
 */
export function chatNotOpened(result: Pick<MsgResult<unknown>, 'errorKind' | 'refused' | 'message'>): string {
  if (result.errorKind === 'forbidden') {
    return /message request/i.test(result.message ?? '')
      ? 'This person takes a message request before a chat, so nothing was sent. You can send one from their profile.'
      : "You can't send direct messages to this person, so nothing was sent.";
  }
  if (result.refused) return 'Messaging is not available right now, so nothing was sent.';
  return 'Could not open a chat with this person. Please try again.';
}
