/**
 * Layout helpers for languages that run right to left. In every other language each of them changes nothing.
 *
 * App styles say "start" and "end", and the whole screen mirrors. What is here is for the places where that is
 * wrong (a photo, a map, a scrubber) or not enough (anything a finger or a scroll position moves sideways).
 * React Native swaps "left" and "right" in styles by itself in such a language, the web build does not, and
 * neither of them touches a transform, a gesture's dx or a measured x.
 */
import { isRTL, startsLeftToRight } from './core.ts';

const LTR = { direction: 'ltr' } as const;
const RTL = { direction: 'rtl' } as const;

/**
 * Style for a box whose insides sit at a measured or computed x: a pin, a sticker, a scrubber's knob. Inside it
 * "left" is the left again; without it a phone counts that x from the right edge. For a map as well: Android moves its
 * markers from the side where a line starts, and the map library counts from the left.
 * Never through StyleSheet.create: react-native-web drops `direction` there.
 */
export const ltrBox = (): typeof LTR | undefined => (isRTL() ? LTR : undefined);

/** Back to the reading direction inside an ltrBox: a caption, a sheet, a button with an icon beside its text. */
export const readingBox = (): typeof RTL | undefined => (isRTL() ? RTL : undefined);

const LTR_INPUT = { direction: 'ltr', writingDirection: 'ltr', textAlign: 'right' } as const;
/**
 * Style for a field that is typed from left to right in every language: an e-mail, a phone number, a code, a password,
 * a web address, an @handle, a date as numbers. In a right-to-left field "+84 90 123" turns into "123 90 84+" under the
 * fingers. Its hint and what is typed still stand at the right, where the reader looks for them, beside the field's icon.
 */
export const ltrInput = (): typeof LTR_INPUT | undefined => (isRTL() ? LTR_INPUT : undefined);

/**
 * The measured `left` of one box as the `start` to give it: for a menu under a finger, in a parent that mirrors with
 * the screen. `parentWidth` is the width that `left` was measured in.
 */
export const startFromLeft = (left: number, width: number, parentWidth: number): number =>
  isRTL() ? parentWidth - left - width : left;

/** The words among a Text's children, as far as they can be read without drawing them. */
function wordsIn(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(wordsIn).join('');
  return wordsIn((node as { props?: { children?: unknown } } | null | undefined)?.props?.children ?? '');
}
/**
 * The direction of a whole Text on a right-to-left screen, as Android finds it: the first letter decides, and a text
 * without letters ("18:05 – 19:30", "3 / 5") runs like the screen. An iPhone asks its own language there; a browser
 * takes left to right, and also counts the letters of a name that is held in its own direction.
 * undefined where there is nothing to say.
 */
export function textDirection(children: unknown): 'ltr' | 'rtl' | undefined {
  const words = isRTL() ? wordsIn(children) : '';
  return words ? (startsLeftToRight(words) ? 'ltr' : 'rtl') : undefined;
}

/** The sides of a `hitSlop`, which knows only left and right and is not swapped by a phone. */
export const sideSlop = (start: number, end: number): { left: number; right: number } =>
  isRTL() ? { left: end, right: start } : { left: start, right: end };

/** A sideways distance times this is positive towards the end of a line: right in English, left in Arabic. */
export const readingSign = (): 1 | -1 => (isRTL() ? -1 : 1);

/**
 * `inverted` for @react-native-community/slider. Its browser version turns its track round by itself but still counts
 * the finger from the left. Android needs nothing; an iPhone's slider follows the phone's own language.
 */
export const sliderInverted = (): boolean => process.env.EXPO_OS === 'web' && isRTL();

interface SidewaysScroll {
  contentOffset: { x: number };
  contentSize: { width: number };
  layoutMeasurement: { width: number };
}

/**
 * How far a sideways list has moved from its first item. Right to left, the first item is at the right end: a phone
 * still counts contentOffset.x from the left, a browser counts down from 0.
 * A worklet, so it takes both answers as arguments: `isRTL()` and `Platform.OS === 'web'`, read outside of it.
 */
export function scrolledFromStart(scroll: SidewaysScroll, rtl: boolean, web: boolean): number {
  'worklet';
  const { x } = scroll.contentOffset;
  if (!rtl) return x;
  return web ? Math.abs(x) : scroll.contentSize.width - scroll.layoutMeasurement.width - x;
}
