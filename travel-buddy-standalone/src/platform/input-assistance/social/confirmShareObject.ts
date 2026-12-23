/**
 * census G303 — the confirmed tap of a `share_entity` candidate in the Telegraph
 * composer. The sender confirms first ("Share this event?"); only then is the
 * object sent, through the EXISTING §5 share route (POST /threads/:id/share),
 * which re-checks that the sender can open it and projects it for each
 * recipient at read time (§5.3). What became of it is said, never swallowed: a
 * lost answer is not called a failure, and the next try carries the same id (CB122).
 */
import { Alert } from 'react-native';
import { sendSharedReference } from '../../../features/telegraph/sharing/sendSharedCard.ts';
import type { ShareAttempts } from '../../../features/telegraph/sharing/shareAttempts.ts';
import type { MeetAtSharedObject } from './telegraphMeetAt.ts';

export interface ConfirmShareDeps { alert: typeof Alert.alert; send: typeof sendSharedReference }

const DEFAULT_DEPS: ConfirmShareDeps = { alert: (...a) => Alert.alert(...a), send: sendSharedReference };

/** The chip label without its "Share Event: " prefix — what the sender is asked about. */
export function sharedObjectName(label: string): string {
  return label.replace(/^Share Event:\s*/i, '').trim() || 'this event';
}

/** `attempts` lives as long as the open chat. */
export function confirmShareObject(threadId: string, object: MeetAtSharedObject, label: string, attempts: ShareAttempts, deps: ConfirmShareDeps = DEFAULT_DEPS): void {
  const name = sharedObjectName(label);
  // Taken at the tap: two quick taps ask twice, but they are one share. After a confirmed one, a tap is a new share.
  const attempt = attempts.of(threadId, object.objectType, object.objectId, null);
  const share = async () => {
    if (attempt.sending || attempt.confirmed) return;
    attempt.sending = true;
    try {
      const sent = await deps.send(threadId, object, null, attempts);
      if ('title' in sent) deps.alert(sent.title, sent.message);
    } finally {
      attempt.sending = false;
    }
  };
  deps.alert('Share this event?', `${name} will be shared in this chat. Each person sees only what they are allowed to see.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Share', onPress: () => { void share(); } },
  ]);
}
