import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { captureMessagingLogin, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { postOutboxEntry, type Message } from '../../../services/messaging.ts';
import { messageOutbox } from './runtime.ts';
import { pendingMessage } from './pendingMessages.ts';
import { isRefusedCard, takeBackRefusedCards } from './refusedCard.ts'; import { appLocale, tr } from '../../../i18n/index.ts';
export function useThreadOutbox(threadId: string | null, ownerId: string | null | undefined, recovered: (messages: Message[]) => void, replayed: () => void, failed: (message: string) => void, removed: (clientIds: string[]) => void) {
  const callbacks = useRef({ recovered, replayed, failed, removed });
  callbacks.current = { recovered, replayed, failed, removed };
  useEffect(() => {
    if (!threadId || !ownerId) return;
    // Ends with the login, not with a mute, block or follow elsewhere: those left an open chat unable to send.
    // A token that could not be renewed does not end it: nothing leaves the phone, and the next look asks for one again.
    let login: MessagingOwnerRequest | null = null;
    const currentLogin = () => { if (!login?.isCurrent()) login = captureMessagingLogin(); return login?.ownerId === ownerId ? login : null; };
    let running = false;
    // Leaving ends what is shown and what is sent next, never the login: the request on its way still
    // has to record its answer, or a message the server has is sent again on the next visit.
    let open = true;
    let shown: string[] = [];
    /** Makes the chat show what this device still holds, and returns that. */
    const show = async (owner: MessagingOwnerRequest) => {
      const entries = await messageOutbox.pending(owner, threadId);
      if (!open || !owner.isCurrent()) return [];
      const refused = entries.filter(isRefusedCard);
      const waiting = entries.filter((entry) => !isRefusedCard(entry));
      // A row whose entry is gone was taken back elsewhere, unless the server has the message.
      const gone = shown.filter((id) => !entries.some((entry) => entry.clientId === id) && !messageOutbox.isConfirmed(owner, id));
      shown = waiting.map((entry) => entry.clientId);
      if (gone.length > 0) callbacks.current.removed(gone);
      callbacks.current.recovered(waiting.map((entry) => messageOutbox.isSending(owner, entry.clientId) ? { ...pendingMessage(entry), deliveryStatus: 'sending' } : pendingMessage(entry)));
      if (refused.length > 0) {
        await takeBackRefusedCards(refused.map((entry) => ({ clientId: entry.clientId, message: (entry.failureIn ?? 'en') === appLocale() ? entry.failure : undefined })),
          (clientId) => messageOutbox.cancel(owner, clientId), (ids) => callbacks.current.removed(ids));
      }
      return waiting;
    };
    const recover = async () => {
      if (!open || running || AppState.currentState !== 'active') return;
      const owner = currentLogin(); if (!owner) return;
      running = true;
      try {
        const waiting = await show(owner);
        if (!owner.isCurrent() || !waiting.some((entry) => entry.state !== 'blocked' && entry.nextAttemptAt <= Date.now())) return;
        const count = await messageOutbox.replay(owner, (entry, signal) => postOutboxEntry(entry, owner, signal), threadId, () => open);
        if (!open || !owner.isCurrent()) return;
        if (count > 0) callbacks.current.replayed();
        // Also covers a request this replay only joined: its outcome is in the store.
        await show(owner);
      } catch {
        if (open && owner.isCurrent()) callbacks.current.failed(tr('telegraph.pendingMessagesCouldNotRestoredFrom'));
      } finally { running = false; }
    };
    void recover();
    const timer = setInterval(() => void recover(), 10_000);
    const app = AppState.addEventListener('change', (state) => { if (state === 'active') void recover(); });
    return () => { open = false; clearInterval(timer); app.remove(); };
  }, [threadId, ownerId]);
}
