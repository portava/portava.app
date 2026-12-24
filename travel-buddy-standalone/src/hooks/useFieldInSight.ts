import { useEffect, type RefObject } from 'react';
import { Keyboard, Platform, TextInput, type HostInstance, type ScrollView } from 'react-native';

/** Between the text field and the keyboard, or the top edge of the list. */
const GAP = 12;
/** React Native has this method; the types of this version leave it out. */
type WithInside = { getInnerViewRef(): HostInstance | null };

/**
 * Keeps the text field in use above the keyboard. An iPhone moves a list only to a field of one line; a field for
 * several lines stayed behind the keyboard, and people wrote blind. A field that is taller than the room there is
 * shows its beginning. Android moves the list to every field by itself.
 */
export function useFieldInSight(list: RefObject<ScrollView | null>) {
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const shown = Keyboard.addListener('keyboardDidShow', ({ endCoordinates }) => {
      const box = list.current?.getNativeScrollRef(), inside = (list.current as unknown as WithInside | null)?.getInnerViewRef();
      const field = TextInput.State.currentlyFocusedInput();
      if (!box || !inside || !field) return;
      // A field of another list has no place in this one: then nothing is measured.
      field.measureLayout(inside, (_x, y, _w, height) => box.measureInWindow((_bx, top, _bw, tall) => inside.measureInWindow((_ix, start) => {
        const below = start + y + height + GAP - Math.min(top + tall, endCoordinates.screenY), above = start + y - GAP - top;
        const by = Math.min(below, above);
        if (by > 1) list.current?.scrollTo({ y: top - start + by, animated: true });
      })), () => {});
    });
    return () => shown.remove();
  }, [list]);
}
