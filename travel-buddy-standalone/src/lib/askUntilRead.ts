/**
 * Asks at once and, until `ask` answers that it was read, again after 2 seconds, growing to 30: for what is read once
 * for the whole app, where nothing on the screen would ask again after a start without a server.
 *
 * Never in the background, and at once on the return to the front. An ask without an answer counts as failed after a
 * while. Whoever starts it ends it with the returned function: with the login the answer belongs to, or with the page.
 */
import { READ_ANSWER_MS, answerWithin } from './answerWithin.ts';

export function askUntilRead(ask: (signal: AbortSignal) => Promise<boolean>): () => void {
  let over = false;
  let asking = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let front: { remove?: () => void } | undefined;
  const end = () => { over = true; clearTimeout(timer); front?.remove?.(); };
  const next = async () => {
    clearTimeout(timer);
    if (over || asking) return;
    asking = true;
    const read = await answerWithin(READ_ANSWER_MS, ask, false).catch(() => false);
    asking = false;
    if (over) return;
    if (read) { end(); return; }
    failures += 1;
    // Here and not above, so that Node tests can load the modules that use this.
    const { AppState } = require('react-native') as typeof import('react-native');
    front ??= AppState.addEventListener('change', state => {
      if (state === 'background') clearTimeout(timer);
      else if (state === 'active') { failures = 0; void next(); }
    });
    if (AppState.currentState !== 'background') timer = setTimeout(() => { void next(); }, Math.min(30_000, 1000 * 2 ** failures));
  };
  void next();
  return end;
}
