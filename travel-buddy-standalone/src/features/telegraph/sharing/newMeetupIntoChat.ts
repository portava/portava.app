import { showAlert } from '../../../lib/showAlert.ts';
import { sendSharedCard } from './sendSharedCard.ts';
import { tellNotSent } from './tellNotSent.ts';

/**
 * Tells an encrypted chat, or one whose encryption is not known yet, of a meetup
 * that was just planned there. A card cannot be encrypted, so an encrypted chat
 * gets the same in words. The meetup exists already: nobody is asked to try again,
 * which would plan a second one.
 */
export async function newMeetupIntoChat(
  threadId: string, card: string, meetup: { title: string; locationName?: string | null },
  chat: { encrypted: boolean | null; chatOpen: () => boolean },
): Promise<void> {
  const sent = await sendSharedCard(threadId, card, { msgType: 'system', subtype: 'meetup' },
    { ...chat, encryptedText: () => [`Meetup: ${meetup.title}`, meetup.locationName].filter(Boolean).join('\n') });
  if (sent.state === 'sent' || sent.state === 'ended') return;
  if (sent.state === 'waiting') { tellNotSent(sent, threadId); return; }
  showAlert('Meetup created', 'The message about it was not sent to this chat. You can find the meetup under Meetups.');
}
