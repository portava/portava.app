import { currentAccountKey, onObservedLoginChange } from '../../../services/observedOwnerSnapshot.ts';
import type { sendVoiceMessage } from './voiceApi.ts';

/** One recording from its first Send on. Every try of it goes under the same id and says the same, so the server can answer a repeated one with the first. */
export interface VoiceAttempt {
  readonly clientId: string;
  readonly replyToId: string | null;
  readonly localUri: string;
  readonly seconds: number;
  readonly waveform: number[];
  payload?: Parameters<typeof sendVoiceMessage>[1];
  /** A try of it got no answer, so it may be in the chat, whatever a later try is told. */
  unconfirmed?: true;
}

/**
 * Recordings that may be in the chat or not. The person has to close the sheet to
 * look, so they wait here for that chat and account until they are sent, discarded
 * or the login changes. Only in memory: closing the app ends it.
 */
const kept = new Map<string, VoiceAttempt[]>();
onObservedLoginChange(() => kept.clear());

const place = (threadId: string) => JSON.stringify([currentAccountKey() ?? null, threadId]);

export function keepRecording(threadId: string, attempt: VoiceAttempt): void {
  const key = place(threadId);
  const here = kept.get(key) ?? [];
  if (!here.includes(attempt)) kept.set(key, [...here, attempt]);
}

export function forgetRecording(threadId: string, attempt: VoiceAttempt | null): void {
  const key = place(threadId);
  const left = (kept.get(key) ?? []).filter((one) => one !== attempt);
  if (left.length > 0) kept.set(key, left); else kept.delete(key);
}

/** The one that has waited longest in this chat. */
export function keptRecording(threadId: string): VoiceAttempt | null {
  return kept.get(place(threadId))?.[0] ?? null;
}
