import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { postOutboxEntry, type Message } from '../../../services/messaging.ts';
import { messageOutbox } from './runtime.ts';
import { pendingMessage } from './pendingMessages.ts';
import { isRefusedCard, takeBackRefusedCards } from './refusedCard.ts';
export function useThreadOutbox(threadId: string | null, ownerId: string | null | undefined, recovered: (messages: Message[]) => void, replayed: () => void, failed: (message: string) => void, removed: (clientIds: string[]) => void) {
  const callbacks = useRef({ recovered, replayed, failed, removed });
  callbacks.current = { recovered, replayed, failed, removed };
  useEffect(() => {
    if (!threadId || !ownerId) return;
    const owner = captureMessagingOwnerRequest();
    if (!owner || owner.ownerId !== ownerId) return;
    let running = false;
    let shown: string[] = [];
    /** Makes the chat show what this device still holds, and returns that. */
    const show = async () => {
      const entries = await messageOutbox.pending(owner, threadId);
      if (!owner.isCurrent()) return [];
      const refused = entries.filter(isRefusedCard);
      const waiting = entries.filter((entry) => !isRefusedCard(entry));
      // A row whose entry is gone was taken back elsewhere, unless the server has the message.
      const gone = shown.filter((id) => !entries.some((entry) => entry.clientId === id) && !messageOutbox.isConfirmed(owner, id));
      shown = waiting.map((entry) => entry.clientId);
      if (gone.length > 0) callbacks.current.removed(gone);
      callbacks.current.recovered(waiting.map((entry) => messageOutbox.isSending(owner, entry.clientId) ? { ...pendingMessage(entry), deliveryStatus: 'sending' } : pendingMessage(entry)));
      if (refused.length > 0) {
        await takeBackRefusedCards(refused.map((entry) => ({ clientId: entry.clientId, message: entry.failure })),
          (clientId) => messageOutbox.cancel(owner, clientId), (ids) => callbacks.current.removed(ids));
      }
      return waiting;
    };
    const recover = async () => {
      if (running || !owner.isCurrent() || AppState.currentState !== 'active') return;
      running = true;
      try {
        const waiting = await show();
        if (!owner.isCurrent() || !waiting.some((entry) => entry.state !== 'blocked' && entry.nextAttemptAt <= Date.now())) return;
        const count = await messageOutbox.replay(owner, (entry, signal) => postOutboxEntry(entry, owner, signal), threadId);
        if (!owner.isCurrent()) return;
        if (count > 0) callbacks.current.replayed();
        // Also covers a request this replay only joined: its outcome is in the store.
        await show();
      } catch {
        if (owner.isCurrent()) callbacks.current.failed('Pending messages could not be restored from secure storage. Retry when this device is unlocked.');
      } finally { running = false; }
    };
    void recover();
    const timer = setInterval(() => void recover(), 10_000);
    const app = AppState.addEventListener('change', (state) => { if (state === 'active') void recover(); });
    return () => { owner.invalidate(); clearInterval(timer); app.remove(); };
  }, [threadId, ownerId]);
}
