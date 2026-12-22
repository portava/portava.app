import { AppState } from 'react-native';

/** Allow TalkBack to finish restoring the activity window before focusing anything in it. */
export const ANDROID_RETURN_MS = 1800;

let cancelPending: (() => void) | null = null;

/** Android gives the activity its window back after a dialog has gone, and TalkBack then
 * restores its own focus, overwriting earlier requests. Run `move` once that has settled.
 * The wait starts now in case the window is already back, and restarts when it returns.
 * One move can be waiting at a time: the latest owns focus. `onWait` runs at each start. */
export function afterWindowReturns(move: () => void, onWait?: () => void): () => void {
  cancelPending?.();
  const cancel = () => {
    clearTimeout(timer);
    subscription.remove();
    if (cancelPending === cancel) cancelPending = null;
  };
  const wait = () => {
    onWait?.();
    return setTimeout(() => { cancel(); move(); }, ANDROID_RETURN_MS);
  };
  let timer = wait();
  const subscription = AppState.addEventListener('focus', () => {
    clearTimeout(timer);
    timer = wait();
  });
  cancelPending = cancel;
  return cancel;
}

/** A menu that has just opened owns focus. */
export function cancelWindowReturn() {
  cancelPending?.();
}
