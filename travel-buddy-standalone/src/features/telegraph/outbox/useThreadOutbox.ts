import { useEffect, useRef } from 'react';
import { Alert, AppState } from 'react-native';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { postOutboxEntry, type Message } from '../../../services/messaging.ts';
import { messageOutbox } from './runtime.ts';
import { pendingMessage } from './pendingMessages.ts';
export function useThreadOutbox(threadId: string | null, ownerId: string | null | undefined, recovered: (messages: Message[]) => void, replayed: () => void, failed: (message: string) => void, refused: (clientIds: string[]) => void) {
  const callbacks = useRef({ recovered, replayed, failed, refused });
  callbacks.current = { recovered, replayed, failed, refused };
  useEffect(() => {
    if (!threadId || !ownerId) return;
    const owner = captureMessagingOwnerRequest();
    if (!owner || owner.ownerId !== ownerId) return;
    let running = false;
    const recover = async () => {
      if (running || !owner.isCurrent() || AppState.currentState !== 'active') return;
      running = true;
      try {
        const entries = await messageOutbox.pending(owner, threadId);
        if (!owner.isCurrent()) return;
        callbacks.current.recovered(entries.map(pendingMessage));
        if (!entries.some((entry) => entry.state !== 'blocked' && entry.nextAttemptAt <= Date.now())) return;
        const refusals = new Map<string, string | undefined>();
        const count = await messageOutbox.replay(owner, async (entry, signal) => {
          const result = await postOutboxEntry(entry, owner, signal);
          if (!result.ok && result.reason === 'card_source_required') refusals.set(entry.clientId, result.message);
          return result;
        }, threadId);
        if (!owner.isCurrent()) return;
        if (count > 0) callbacks.current.replayed();
        if (refusals.size > 0) {
          // A card the chat will never take leaves this device, as after a direct share (sendSharedCard.ts).
          for (const clientId of refusals.keys()) await messageOutbox.cancel(owner, clientId).catch(() => undefined);
          if (!owner.isCurrent()) return;
          callbacks.current.refused([...refusals.keys()]);
          Alert.alert("Couldn't share", [...refusals.values()].find(Boolean) ?? "This can't be shared in a chat yet.");
        }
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
