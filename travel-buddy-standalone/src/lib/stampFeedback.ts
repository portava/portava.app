/**
 * stampFeedback — the parts of a stamp's feedback that every surface shares:
 * the one haptic, the timing of the mark, and how a press is turned into a
 * point inside the item that was pressed.
 *
 * Each surface keeps its own write path (entity stamps, Memory likes, comment
 * likes, Highlight likes); only what the person feels and sees is shared.
 */
import { Platform } from 'react-native';
import * as Haptics from 'expo-haptics';
import { pointInside, type ImpressionPoint, type TapPoint } from './stampImpressionPlacement.ts';

/**
 * The mark's motion, in milliseconds. The stamp comes down (approach), is
 * pressed (press), lets go (release), stays where it landed (hold) and fades.
 * Contact is at `approachMs`; the whole mark is gone after 650 ms.
 */
export const STAMP_MOTION = {
  approachMs: 120,
  pressMs: 50,
  releaseMs: 110,
  holdMs: 170,
  fadeMs: 200,
  /** Size of the mark at the start of the approach, as a factor of its resting size. */
  fromScale: 1.4,
  /** Size of the mark while pressed. */
  pressedScale: 0.93,
} as const;

/** With motion reduced the mark does not move: it is there, stays, and fades. Same 650 ms in all. */
export const STAMP_STILL = { appearMs: 60, holdMs: 390, fadeMs: 200 } as const;

/** How long a press waits for the item's measurement before the mark lands in place. */
export const MEASURE_WAIT_MS = 80;

/**
 * The one haptic of an accepted stamp, at contact. Adding only: a removal is
 * silent. Nothing on the web, and never an error where there is no engine.
 */
export function stampHaptic(): void {
  if (Platform.OS === 'web') return;
  try {
    const sent = Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy) as Promise<void> | undefined;
    sent?.catch?.(() => {});
  } catch {
    // No haptic engine: the fill and the count have already answered.
  }
}

type Measurable = { measure?: (callback: (x: number, y: number, width: number, height: number, pageX: number, pageY: number) => void) => void };

const usable = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/**
 * Turns a press into a point inside `item` and hands it to `land`, exactly once.
 *
 *   - On the web the press already carries its position inside the pressed
 *     element, so nothing is measured.
 *   - On a device the item is measured and the press's page position is taken
 *     relative to it.
 *   - No press position, no measurement, a measurement with unreadable
 *     numbers, or one that does not come back in time: `land(null)`, and the
 *     mark lands in place. A late answer is ignored.
 */
export function landStampInside(
  item: Measurable | null | undefined,
  tap: TapPoint | null | undefined,
  land: (point: ImpressionPoint | null) => void,
): void {
  if (!tap) { land(null); return; }
  if (Platform.OS === 'web' && usable(tap.locationX) && usable(tap.locationY)) {
    land({ x: tap.locationX, y: tap.locationY });
    return;
  }
  if (!usable(tap.pageX) || !usable(tap.pageY) || typeof item?.measure !== 'function') { land(null); return; }
  let landed = false;
  let wait: ReturnType<typeof setTimeout> | null = null;
  const once = (point: ImpressionPoint | null) => {
    if (landed) return;
    landed = true;
    if (wait) clearTimeout(wait);
    land(point);
  };
  wait = setTimeout(() => once(null), MEASURE_WAIT_MS);
  try {
    item.measure((_x, _y, _width, _height, pageX, pageY) => once(pointInside(tap, pageX, pageY)));
  } catch {
    once(null);
  }
}
