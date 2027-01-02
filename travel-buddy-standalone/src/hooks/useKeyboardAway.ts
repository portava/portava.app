import { useLayoutEffect, useState } from 'react';
import { Keyboard, Platform } from 'react-native';

/** The keyboard needs a quarter of a second to go. Should the phone never say that it is gone, the sheet still comes. */
const LONG_ENOUGH_MS = 700;

/**
 * Puts the keyboard away when a picker opens over the page. Otherwise the field behind it keeps the cursor: closing the
 * picker brings the keyboard back, the page jumps to that field, and what was just picked is out of sight.
 *
 * The iPhone returns to the field that had the keyboard while a sheet appeared, even if it was told to go a moment
 * before. So a sheet takes the answer as its `visible`: it is true once the keyboard is gone. Elsewhere it is `open`
 * itself, without drawing again: Android opens its clock a second time when a picker is drawn again.
 */
export function useKeyboardAway(open: boolean): boolean {
  const [away, setAway] = useState(false);
  useLayoutEffect(() => {
    if (Platform.OS !== 'ios') { if (open) Keyboard.dismiss(); return; }
    if (!open) { setAway(false); return; }
    const wait = Keyboard.isVisible();
    const gone = wait ? Keyboard.addListener('keyboardDidHide', () => setAway(true)) : null;
    const late = wait ? setTimeout(() => setAway(true), LONG_ENOUGH_MS) : undefined;
    Keyboard.dismiss();
    if (!wait) setAway(true);
    return () => { gone?.remove(); clearTimeout(late); };
  }, [open]);
  return Platform.OS === 'ios' ? open && away : open;
}
