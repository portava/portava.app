/**
 * census G303 — the confirmed tap of a `share_entity` candidate in the Telegraph
 * composer. The sender confirms first ("Share this event?"); only then is the
 * object sent, through the EXISTING §5 share route (POST /threads/:id/share),
 * which re-checks that the sender can open it and projects it for each
 * recipient at read time (§5.3). What became of it is said, never swallowed: a
 * lost answer is not called a failure, and the next try carries the same id (CB122).
 */
import { showAlert } from '../../../lib/showAlert.ts';
import { chatIsEncrypted, sendSharedReference, CHAT_NOT_CHECKED, NOT_IN_ENCRYPTED } from '../../../features/telegraph/sharing/sendSharedCard.ts'; import { forThisAccount } from '../../../services/forThisAccount.ts'; import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts';
import { tellAlreadyThere } from '../../../features/telegraph/sharing/tellNotSent.ts'; import type { ShareAttempts } from '../../../features/telegraph/sharing/shareAttempts.ts';
import type { MeetAtSharedObject } from './telegraphMeetAt.ts'; import { tr } from '../../../i18n/index.ts';

export interface ConfirmShareDeps { alert: typeof showAlert; send: typeof sendSharedReference; encrypted: typeof chatIsEncrypted }

const DEFAULT_DEPS: ConfirmShareDeps = { alert: showAlert, send: sendSharedReference, encrypted: chatIsEncrypted };

/** The chip label without its "Share Event: " prefix, which the server writes in the sender's language — what the sender is asked about. */
export function sharedObjectName(label: string): string {
  return label.replace(/^[^:：]*[:：]\s*/, '').trim() || tr('posts.thisEvent');
}

/** `attempts` lives as long as the open chat. */
export function confirmShareObject(threadId: string, object: MeetAtSharedObject, label: string, attempts: ShareAttempts, deps: ConfirmShareDeps = DEFAULT_DEPS): void {
  const name = sharedObjectName(label);
  // Taken at the tap: two quick taps ask twice, but they are one share. After a confirmed one, a tap is a new share.
  const attempt = attempts.of(threadId, object.objectType, object.objectId, null);
  const share = async () => {
    if (attempt.sending || attempt.confirmed) return;
    attempt.sending = true;
    const account = currentAccountKey();
    try {
      // Asked now, not when the chip was drawn: the server would refuse the item in an encrypted chat, but only after it was told of it.
      let why: { title: string; message: string } = CHAT_NOT_CHECKED; const encrypted = await deps.encrypted(threadId, null, (words) => { why = words; });
      if (currentAccountKey() !== account) return;
      if (encrypted !== false) {
        if (encrypted) why = NOT_IN_ENCRYPTED;
        deps.alert(why.title, why.message);
        return;
      }
      const sent = await deps.send(threadId, object, null, attempts);
      if ('title' in sent) deps.alert(sent.title, sent.message);
      else if (sent.state === 'sent' && sent.earlier) tellAlreadyThere(sent.earlier);
    } finally {
      attempt.sending = false;
    }
  };
  deps.alert(tr('posts.shareThisEvent'), tr('posts.willSharedChatEachPersonSeesOnly', { name }), [
    { text: tr('common.cancel'), style: 'cancel' },
    { text: tr('common.share'), onPress: forThisAccount(share) },
  ]);
}
