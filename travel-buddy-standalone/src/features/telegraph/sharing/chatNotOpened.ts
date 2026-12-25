import type { MsgResult, ThreadSummary } from '../../../services/messaging.ts'; import { tr, sentenceGap } from '../../../i18n/index.ts';

/** A setting that keeps new chats out does not end an old one, and the server need not say that there is one. */
const OLD_CHAT = `${sentenceGap()}${tr('telegraph.ifAlreadyHaveChatThemUseOne')}`;

/**
 * Why no chat with a person could be opened, in the app's own words: the
 * server's sentence names an API path. "No" has many causes there (settings, a
 * private profile, a block, a limit on the own account) and they all read the
 * same here, so nobody learns from this that they were blocked.
 *
 * With `inList`, the person's chat is in the list on this screen, so that is the way.
 */
export function chatNotOpened(result: Pick<MsgResult<unknown>, 'errorKind' | 'refused' | 'reason' | 'message'>, { inList = false } = {}): string {
  if (result.errorKind === 'forbidden') {
    if (inList) return tr('telegraph.nothingSentAlreadyHaveChatPersonChoose');
    return (result.reason === 'message_request_required' || (!result.reason && /message request/i.test(result.message ?? '')) // a server that gives no reasons yet answers in English
      ? tr('telegraph.takesMessageRequestFirst')
      : tr('telegraph.cantStartNewChat')) + OLD_CHAT;
  }
  if (result.refused) return tr('telegraph.messagingNotAvailableRightNowSoNothing');
  return tr('telegraph.couldNotOpenChatPersonPleaseTry');
}

/** The 1:1 chat with that person in a loaded list. An event's chat has the same type, but a title, and more people can join it. */
export function hasListedChat(threads: readonly ThreadSummary[], personId: string): boolean {
  return threads.some((thread) => thread.threadType === 'direct' && !thread.title
    && thread.otherMembers.length === 1 && thread.otherMembers[0]!.id === personId);
}
