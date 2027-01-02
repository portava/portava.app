/**
 * Goes to a part of a long page: its name moves to the top of what is in sight, and a screen reader goes on from there.
 * Without the second half a person who cannot see the page would have pressed something that says nothing.
 */
import { Platform, type HostInstance, type ScrollView, type Text } from 'react-native';
import { moveAccessibilityFocusTo } from '../../platform/input-assistance/components/a11yFocus.ts';

/** Between the edge and the name of the part. */
const GAP = 14;
/** React Native has this method; the types of this version leave it out. */
type WithInside = { getInnerViewRef(): HostInstance | null };

/** At once and not in a long glide: the way is many screens long, and whoever presses this is in a hurry. */
export function goToPart(list: ScrollView | null, name: Text | null) {
  if (!name) return;
  if (Platform.OS === 'web') {
    // A browser has neither handles nor `measureLayout`; what a ref holds there is the element itself.
    const element = name as unknown as { scrollIntoView(how: object): void; focus(how: object): void };
    element.scrollIntoView({ block: 'start' });
    element.focus({ preventScroll: true });
    return;
  }
  const inside = (list as unknown as WithInside | null)?.getInnerViewRef();
  if (!inside) { moveAccessibilityFocusTo(name); return; }
  name.measureLayout(inside, (_x, y) => {
    list?.scrollTo({ y: Math.max(0, y - GAP), animated: false });
    moveAccessibilityFocusTo(name);
  }, () => { moveAccessibilityFocusTo(name); });
}
