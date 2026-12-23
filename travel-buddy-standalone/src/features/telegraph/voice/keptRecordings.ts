import { currentAccountKey, onObservedLoginChange } from '../../../services/observedOwnerSnapshot.ts';
import { holdRecording } from './recordingFiles.ts';
import type { sendVoiceMessage } from './voiceApi.ts';

/** One press of Send. */
export interface Turn {
  cancelled: boolean;
  /** The message has left the phone, so cancelling cannot stop it any more. */
  left: boolean;
  readonly upload: AbortController;
}

/** One recording from its first Send on. Every try of it goes under the same id and says the same, so the server can answer a repeated one with the first. */
export interface VoiceAttempt {
  readonly clientId: string;
  readonly replyToId: string | null;
  readonly localUri: string;
  readonly seconds: number;
  readonly waveform: number[];
  /** The sends of it that still run, also from a sheet that was closed since. */
  readonly turns: Set<Turn>;
  payload?: Parameters<typeof sendVoiceMessage>[1];
  /** A try of it got no answer, so it may be in the chat, whatever a later try is told. */
  unconfirmed?: true;
  /** This chat cannot take it at all, in the words the person was told. */
  refused?: string;
  /** The person threw it away. It does not come back, however a send of it ends. */
  discarded?: true;
}

/**
 * Recordings that may be in the chat or not, and those whose send failed after the
 * sheet was closed. They wait here for that chat and account until they are sent,
 * discarded or the login changes. Only in memory: closing the app ends it.
 */
const kept = new Map<string, { attempt: VoiceAttempt; letGo: () => void }[]>();
onObservedLoginChange(() => {
  const all = [...kept.values()].flat();
  kept.clear();
  for (const one of all) one.letGo();
});

const place = (threadId: string) => JSON.stringify([currentAccountKey() ?? null, threadId]);

export function keepRecording(threadId: string, attempt: VoiceAttempt): void {
  const key = place(threadId);
  const here = kept.get(key) ?? [];
  if (attempt.discarded || here.some((one) => one.attempt === attempt)) return;
  kept.set(key, [...here, { attempt, letGo: holdRecording(attempt.localUri) }]);
}

export function forgetRecording(threadId: string, attempt: VoiceAttempt | null): void {
  const key = place(threadId);
  const here = kept.get(key) ?? [];
  const left = here.filter((one) => one.attempt !== attempt);
  if (left.length > 0) kept.set(key, left); else kept.delete(key);
  for (const one of here) if (one.attempt === attempt) one.letGo();
}

/** The one that has waited longest in this chat. */
export function keptRecording(threadId: string): VoiceAttempt | null {
  return kept.get(place(threadId))?.[0]?.attempt ?? null;
}
