/**
 * Waits at most `ms` for `work`, then aborts its request and answers with `late` instead.
 *
 * A request can stay open without an answer: React Native on Android sets no time limit at all. The wait also ends when
 * the work does not listen to its signal, for example while a sign-in is being renewed.
 */
import { timeoutSignal } from './timeoutSignal.ts';

/**
 * How long a request may take where its caller sets nothing else. A change gets longer than a read, because giving up on
 * one leaves the person not knowing whether it was made. A payment gets more: the server waits up to 20 seconds for each
 * answer of the payment provider. Uploads, and jobs that the server finishes before it answers, get more still.
 */
export const READ_ANSWER_MS = 15_000, CHANGE_ANSWER_MS = 30_000, PROVIDER_ANSWER_MS = 60_000, UPLOAD_ANSWER_MS = 120_000;

export async function answerWithin<T, L>(ms: number, work: (signal: AbortSignal) => Promise<T>, late: L): Promise<T | L> {
  const signal = timeoutSignal(ms);
  let stop = () => {};
  const tooLate = new Promise<L>(resolve => {
    stop = () => resolve(late);
    signal.addEventListener('abort', stop);
  });
  try {
    return await Promise.race([work(signal), tooLate]);
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
