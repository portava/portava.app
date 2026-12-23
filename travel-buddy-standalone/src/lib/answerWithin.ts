/**
 * Waits at most `ms` for `work`, then aborts its request and answers with `late` instead.
 *
 * A request can stay open without an answer: React Native on Android sets no time limit at all. The wait also ends when
 * the work does not listen to its signal, for example while a sign-in is being renewed.
 */
import { timeoutSignal } from './timeoutSignal.ts';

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
