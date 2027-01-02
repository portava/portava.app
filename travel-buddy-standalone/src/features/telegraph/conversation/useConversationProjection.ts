/**
 * Hook over `fetchConversationProjection`. It reads when the thread opens or
 * changes, when the app returns to the foreground, when the stream reconnects,
 * and a few times by itself while the answer is still incomplete: one failed read
 * used to keep the message field from sending until the chat was closed and
 * opened again. `recheck` reads once more for a Send that waits for it.
 *
 * The answer is stored WITH the thread id it is for, and an answer for any other
 * thread reads as `loading`, so one conversation's permissions are never drawn on
 * another's screen (and an answer that arrives after the thread changed is simply
 * never shown).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { READ_ANSWER_MS, answerWithin } from '../../../lib/answerWithin.ts';
import { telegraphRealtime } from '../../../services/telegraphRealtimeService.ts';
import {
  fetchConversationProjection,
  toProjectionState,
  type ConversationProjectionState,
} from './conversationProjection.ts';

/** Waits between the reads it makes by itself. After the last one, the foreground, a reconnect or Send asks again. */
export const RETRY_AFTER_MS = [2_000, 5_000, 15_000, 30_000];

/** 'closed': a complete answer that this person cannot send here, for example after a block or a removal. It does not say whether the chat is encrypted, and asking again does not change it. */
const encryptionOf = (state: ConversationProjectionState): boolean | null | 'closed' =>
  (state.status !== 'ready' ? null : state.isE2ee === null && !state.canSendMessage && !state.degraded ? 'closed' : state.isE2ee);

/** What is known after another read. One that failed, or that the server could not complete, takes nothing away; one that says "encrypted" always counts. */
export function afterRead(before: ConversationProjectionState, now: ConversationProjectionState): ConversationProjectionState {
  if (before.status !== 'ready') return now;
  if (now.status !== 'ready') return before;
  const merged = { ...(now.degraded && !before.degraded ? before : now), isE2ee: now.degraded && before.isE2ee ? true : now.isE2ee ?? before.isE2ee };
  return JSON.stringify(merged) === JSON.stringify(before) ? before : merged;
}

type Read = () => Promise<boolean | null | 'closed'>;

export function useConversationProjection(
  threadId: string | null | undefined,
): ConversationProjectionState & { /** Whether the chat is encrypted, read again now. Null: still not known. 'closed': this person cannot send here. */ recheck: Read } {
  const [answer, setAnswer] = useState<{ threadId: string; state: ConversationProjectionState } | null>(null);
  const reader = useRef<{ threadId: string; read: Read } | null>(null);

  useEffect(() => {
    if (!threadId) return;
    let over = false;
    let known: ConversationProjectionState = { status: 'loading' };
    let reading: ReturnType<Read> | null = null;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const readOnce = async () => {
      const wire = await answerWithin(READ_ANSWER_MS, () => fetchConversationProjection(threadId), null).catch(() => null);
      reading = null;
      if (over) return null;
      known = afterRead(known, toProjectionState(wire));
      setAnswer({ threadId, state: known });
      const complete = encryptionOf(known) !== null && known.status === 'ready' && !known.degraded;
      if (!complete && tries < RETRY_AFTER_MS.length) timer = setTimeout(read, RETRY_AFTER_MS[tries++]);
      return encryptionOf(known);
    };
    /** Who asks while a read is on its way gets that one's answer. */
    const read: Read = () => {
      clearTimeout(timer);
      return (reading ??= readOnce());
    };
    const startAgain = () => { tries = 0; void read(); };

    reader.current = { threadId, read };
    void read();
    const foreground = AppState.addEventListener('change', (state) => { if (state === 'active') startAgain(); });
    const unsubscribe = telegraphRealtime.subscribe((event) => { if (event.type === 'stream.resumed') startAgain(); });
    return () => {
      over = true;
      clearTimeout(timer);
      foreground.remove();
      unsubscribe();
    };
  }, [threadId]);

  const recheck = useCallback<Read>(
    async () => (reader.current && reader.current.threadId === threadId ? reader.current.read() : null),
    [threadId],
  );
  const state = answer && answer.threadId === threadId ? answer.state : null;
  return useMemo(
    () => ({ ...(state ?? { status: threadId ? 'loading' as const : 'unavailable' as const }), recheck }),
    [state, threadId, recheck],
  );
}
