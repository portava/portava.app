import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { Keyboard, Platform, TextInput, type HostInstance, type ScrollView } from 'react-native';

/** Between the text field and the keyboard, or the top edge of the list. */
const GAP = 12;
/** React Native has this method; the types of this version leave it out. */
type WithInside = { getInnerViewRef(): HostInstance | null };

/**
 * Keeps the text field in use above the keyboard; for `FormScrollView`.
 *
 * iPhone: the phone moves a list only to a field of one line. A field for several lines stayed behind the keyboard, and
 * one wrote blind. A field taller than the room there is shows its beginning, and one that grows while somebody writes
 * at its end is followed.
 *
 * Android: the phone moves the list to every field by itself, but only inside the room the list has. Nothing takes the
 * room of the keyboard from a list that no wrapper makes smaller (`alone`): `room` is what it has to give up.
 */
export function useFieldInSight(list: RefObject<ScrollView | null>, alone: boolean) {
  const [room, setRoom] = useState(0);
  const known = useRef(0);
  const show = useCallback((keyboard: number, grown: number) => {
    const box = list.current?.getNativeScrollRef(), inside = (list.current as unknown as WithInside | null)?.getInnerViewRef();
    const field = TextInput.State.currentlyFocusedInput();
    if (!box || !inside || !field) return;
    // A field of another list has no place in this one: then nothing is measured.
    field.measureLayout(inside, (_x, y, _w, height) => box.measureInWindow((_bx, top, _bw, tall) => inside.measureInWindow((_ix, start) => {
      const below = start + y + height + GAP - Math.min(top + tall, keyboard), above = start + y - GAP - top;
      if (grown && below - grown > GAP) return; // its end was out of sight before: somebody writes further up
      const by = grown ? below : Math.min(below, above);
      if (by > 1) list.current?.scrollTo({ y: top - start + by, animated: true });
    })), () => {});
  }, [list]);

  useEffect(() => {
    if (Platform.OS === 'ios') {
      const shown = Keyboard.addListener('keyboardDidShow', ({ endCoordinates }) => show(endCoordinates.screenY, 0));
      return () => shown.remove();
    }
    if (Platform.OS !== 'android' || !alone) return;
    const shown = Keyboard.addListener('keyboardDidShow', ({ endCoordinates }) => list.current?.getNativeScrollRef()?.measureInWindow((_x, top, _w, tall) => {
      setRoom(given => Math.max(0, Math.ceil(top + tall + given - endCoordinates.screenY)));
    }));
    const gone = Keyboard.addListener('keyboardDidHide', () => setRoom(0));
    return () => { shown.remove(); gone.remove(); };
  }, [list, alone, show]);

  const onHeight = useCallback((height: number) => {
    const grown = height - known.current; known.current = height;
    const keyboard = Platform.OS === 'ios' && grown > 0 && Keyboard.isVisible() ? Keyboard.metrics()?.screenY : 0;
    if (keyboard) show(keyboard, grown);
  }, [show]);
  return { room, onHeight };
}
