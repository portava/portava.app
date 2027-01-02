import { Platform } from 'react-native';

/** An iPhone needs about half a second to put the camera or the library away, and answers when it begins to. */
const AWAY_MS = 700;
let open = 0;
const waiting = new Set<() => void>();

/** Around every call that opens the phone's camera or photo library: `await phonePicker(launchCameraAsync(…))`. */
export async function phonePicker<T>(picked: Promise<T>): Promise<T> {
  open += 1;
  try {
    return await picked;
  } finally {
    setTimeout(() => {
      open -= 1;
      if (!open) waiting.forEach((leave) => leave()); // one that is called off by another before its turn is left out
    }, AWAY_MS);
  }
}

/**
 * `leave` takes the pages away: in a moment, but on an iPhone not from below an open camera or library.
 *
 * There a sheet that is taken away with something above it stays, and only what lies above it goes. With the library
 * open above "Add media" that left an empty sheet nobody sees, and the app took no touch until it was started again.
 *
 * Gives back what calls it off, for the end of an effect.
 */
export function onceNoPickerIsOpen(leave: () => void): () => void {
  let off = false;
  const go = () => { waiting.delete(go); leave(); };
  void Promise.resolve().then(() => { // not at once: a page with unsaved edits first has to take its question back
    if (off) return;
    if (open && Platform.OS === 'ios') waiting.add(go); else leave();
  });
  return () => { off = true; waiting.delete(go); };
}
