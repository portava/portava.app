import { useCallback, useEffect, useRef } from 'react';
import { Keyboard, type LayoutChangeEvent, type ScrollView } from 'react-native';

/** Between the button of the form and the keyboard. */
const GAP = 12;

/**
 * Keeps a short form in sight while the keyboard is up, from its first text field down to its button.
 *
 * KeyboardSafeScrollView ends the list at the keyboard, but the phone moves the list only as far as the text field in
 * use: the next field and the button stay behind the keyboard until somebody scrolls. A form that does not fit above
 * the keyboard is left to the phone, so that the text field in use is never pushed off the screen.
 *
 * For a list that begins at the top edge of the screen; `top` is the room that the clock takes there. `onBox` belongs
 * to the box of the list that holds the form, `onForm` to the form inside it, `show` to the list's own onLayout.
 */
export function useFormInSight(top: number) {
  const list = useRef<ScrollView>(null);
  const at = useRef({ box: 0, form: 0, height: 0 });
  const show = useCallback(() => {
    const keyboard = Keyboard.isVisible() ? Keyboard.metrics()?.screenY : 0; // the web has no metrics(), and never a visible keyboard
    if (!keyboard) return;
    const { box, form, height } = at.current, y = box + form + height + GAP - keyboard;
    if (y > 0 && height + GAP <= keyboard - top) list.current?.scrollTo({ y, animated: true });
  }, [top]);
  // On an iPhone the list has its new height by now. Android makes room afterwards: there the list's onLayout follows.
  useEffect(() => {
    const shown = Keyboard.addListener('keyboardDidShow', show);
    return () => shown.remove();
  }, [show]);
  const onBox = useCallback(({ nativeEvent: { layout } }: LayoutChangeEvent) => { at.current.box = layout.y; show(); }, [show]);
  const onForm = useCallback(({ nativeEvent: { layout } }: LayoutChangeEvent) => {
    at.current.form = layout.y; at.current.height = layout.height; show();
  }, [show]);
  return { list, show, onBox, onForm };
}
