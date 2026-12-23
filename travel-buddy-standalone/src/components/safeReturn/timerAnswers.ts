import type { SafeReturnSession } from '../../services/safeReturn.ts';

/**
 * What the server has answered about a person's own timer, for every place of the app that shows it. The trip page
 * can stay mounted below another page with the same timer, and must not go on asking for one that is closed.
 */
export type TimerAnswer =
  /** Safe, cancelled, closed by the arrival at the airport, or found closed. */
  | { kind: 'closed'; timerId: string }
  /** Started, extended, or read again. */
  | { kind: 'open'; session: SafeReturnSession }
  /** A refusal has shown that this timer belongs to a layover. */
  | { kind: 'linked'; timerId: string };

interface Login { readonly ownerId: string; readonly sessionId: string }
type Reader = { login: string; hear: (answer: TimerAnswer) => void };

/** Account and sign-in: another login never hears an answer. */
export const loginKey = (login: Login): string => JSON.stringify([login.ownerId, login.sessionId]);

const readers = new Set<Reader>();

export function onTimerAnswer(login: string, hear: Reader['hear']): () => void {
  const reader = { login, hear };
  readers.add(reader);
  return () => { readers.delete(reader); };
}

export function tellTimerAnswer(login: Login, answer: TimerAnswer): void {
  const key = loginKey(login);
  for (const reader of [...readers]) {
    if (reader.login !== key) continue;
    try { reader.hear(answer); } catch { /* the others must still hear it */ }
  }
}
