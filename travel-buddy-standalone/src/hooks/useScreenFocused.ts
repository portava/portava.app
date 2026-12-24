/**
 * useScreenFocused — true while the screen this component sits on is the one
 * in front.
 *
 * A screen pushed on top of another leaves the one underneath MOUNTED, so a
 * video on it kept playing: once videos autoplay with sound (2026-11-04), the
 * post you opened a profile from went on talking under the profile. Players
 * fold this into whether they play.
 *
 * True outside a navigator (a test, a web render with no screen around it).
 * Not built on useFocusEffect: that says nothing on a screen that is covered
 * while it is drawn for the first time, and the answer would stay true.
 */
import { useOnScreen } from './useIsOnScreen.ts';

export function useScreenFocused(): boolean {
  return useOnScreen();
}
