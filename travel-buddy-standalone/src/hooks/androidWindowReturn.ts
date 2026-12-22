import { AppState, TextInput } from 'react-native';

/** Allow TalkBack to finish restoring the activity window before focusing anything in it. */
export const ANDROID_RETURN_MS = 1800;

const focusedInput = () => TextInput.State?.currentlyFocusedInput?.() ?? null;

let cancelPending: (() => void) | null = null;

/** Android gives the activity its window back after a dialog has gone, and TalkBack then
 * restores its own focus, overwriting earlier requests. Run `move` once that has settled.
 * The wait starts now in case the window is already back, and restarts when it returns.
 * It pauses while another dialog or app has the window. One move can be waiting at a time:
 * the latest owns focus. `onWait` runs at each start.
 *
 * A text field focused meanwhile keeps focus. A swipe or a press on another control cannot
 * be seen from here, so focus can still leave it if that happens during the wait. */
export function afterWindowReturns(move: () => void, onWait?: () => void): () => void {
  cancelPending?.();
  const typing = focusedInput();
  const cancel = () => {
    clearTimeout(timer);
    for (const subscription of subscriptions) subscription.remove();
    if (cancelPending === cancel) cancelPending = null;
  };
  const wait = () => {
    onWait?.();
    return setTimeout(() => {
      cancel();
      const now = focusedInput();
      if (now === null || now === typing) move();
    }, ANDROID_RETURN_MS);
  };
  let timer = wait();
  const subscriptions = [
    AppState.addEventListener('blur', () => clearTimeout(timer)),
    AppState.addEventListener('focus', () => {
      clearTimeout(timer);
      timer = wait();
    }),
  ];
  cancelPending = cancel;
  return cancel;
}

/** A menu that has just opened owns focus. */
export function cancelWindowReturn() {
  cancelPending?.();
}
