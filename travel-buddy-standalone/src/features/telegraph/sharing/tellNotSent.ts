import { showAlert } from '../../../lib/showAlert.ts';
import { router } from 'expo-router';
import { closeThenNavigate } from '../../../lib/deferredNavigate.ts';
import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import type { SharedCardSend } from './sendSharedCard.ts'; import { tr } from '../../../i18n/index.ts';

/**
 * Says once what became of something that was not sent, also when its sheet was
 * closed meanwhile: the person believes it went out. A waiting one is sent only
 * by its open chat, so that chat is offered unless it is on the screen already. `leave` closes what still covers
 * the screen before the chat opens.
 */
export function tellNotSent(sent: Exclude<SharedCardSend, { state: 'sent' }>, threadId: string, leave?: () => void): void {
  if (sent.state === 'ended') return;
  if (sent.state !== 'waiting' || sent.chatOpen) { showAlert(sent.title, sent.message); return; }
  const account = currentAccountKey();
  showAlert(sent.title, sent.message, [
    { text: tr('common.notNow'), style: 'cancel' },
    // The question can still be on the screen after another person has signed in.
    { text: tr('telegraph.openChat'), onPress: () => {
      if (currentAccountKey() !== account) return;
      const chat = `/messages/${threadId}`;
      if (leave) closeThenNavigate(leave, chat); else router.push(chat as never);
    } },
  ]);
}

/** A share whose first try had arrived after all, so that nothing new was sent now. Said also when its sheet is closed. */
export function tellAlreadyThere(earlier: string): void {
  showAlert(tr('telegraph.alreadyInTheChat'), earlier);
}
