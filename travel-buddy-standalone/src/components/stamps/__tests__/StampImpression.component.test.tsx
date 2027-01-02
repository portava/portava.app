/**
 * StampImpression — the mark a stamp leaves, inside the item it belongs to
 * (audit A0, 2027-01-02).
 *
 * Before this the mark was a stamp that flew across the window to a fixed
 * point of it, or a burst in the middle of a card wherever the card had been
 * touched. Pinned here, for the one overlay every surface now shares:
 *
 *   1. the mark lands at the touch, in the item's own coordinates, and is moved
 *      only as far as keeps it whole inside the item;
 *   2. an item that has no size yet lands the mark in place and guesses nothing;
 *   3. one haptic, at contact (when the mark arrives), not at the start and not
 *      a second time when it fades; contact is 100–160 ms after the gesture
 *      and the mark is gone within 500–700 ms;
 *   4. a mark that only repeats a stamp already there is drawn but not felt;
 *   5. with motion reduced the mark does not travel or compress, and the one
 *      haptic comes at once;
 *   6. a second play takes the mark over: nothing queues, nothing stays locked;
 *   7. an item closed while its mark is coming down is never felt afterwards;
 *   8. the overlay takes no touch and is not read out.
 *
 * jest's Animated finishes every animation the moment it is started, so the
 * mark's way down (the one part that takes time before contact) is held here
 * by hand: a test says when it arrives.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { AccessibilityInfo, Animated, processColor, StyleSheet, Text } from 'react-native';
import { render, act, fireEvent } from '@testing-library/react-native';

const mockImpact = jest.fn();
// NOTE: intentionally exhaustive — there is no haptic engine under jest; the
// test counts the impacts asked for.
jest.mock('expo-haptics', () => ({
  impactAsync: (...a: unknown[]) => mockImpact(...a),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium', Heavy: 'heavy' },
}));

import { StampImpression, type StampImpressionHandle } from '../StampImpression.tsx';
import { PostCardStampBurst } from '../PostCardStampBurst.tsx';
import { STAMP_MOTION, STAMP_STILL } from '../../../lib/stampFeedback.ts';
import type { ImpressionPlacement } from '../../../lib/stampImpressionPlacement.ts';
import { color } from '../../../theme/tokens.ts';

const MARK = 96;
const ITEM = { width: 300, height: 400 };

let reduced: jest.SpyInstance;
let timing: jest.SpyInstance;
let parallel: jest.SpyInstance;
let sequence: jest.SpyInstance;
/** How many times the mark has been pressed and let go (full motion) or simply shown (reduced motion). */
let sequencesStarted = 0;

/** A mark on its way down. `arrive` is contact; `stopped` says the component took it back. */
interface Approach { arrive: () => void; stopped: boolean }
let approaches: Approach[];

beforeEach(() => {
  mockImpact.mockReset();
  approaches = [];
  sequencesStarted = 0;
  const realSequence = Animated.sequence;
  sequence = jest.spyOn(Animated, 'sequence').mockImplementation((animations) => {
    const inner = realSequence(animations);
    return { ...inner, start: (cb?: Animated.EndCallback) => { sequencesStarted += 1; inner.start(cb); } };
  });
  reduced = jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(false);
  timing = jest.spyOn(Animated, 'timing');
  parallel = jest.spyOn(Animated, 'parallel').mockImplementation(() => {
    let done: Animated.EndCallback | undefined;
    const settle = (finished: boolean) => { const cb = done; done = undefined; cb?.({ finished }); };
    const approach: Approach = { arrive: () => settle(true), stopped: false };
    approaches.push(approach);
    return { start: (cb?: Animated.EndCallback) => { done = cb; }, stop: () => { approach.stopped = true; settle(false); }, reset: () => {} };
  });
});
afterEach(() => {
  reduced.mockRestore();
  timing.mockRestore();
  parallel.mockRestore();
  sequence.mockRestore();
});

const arrive = (index: number) => act(async () => { approaches[index].arrive(); });

async function mount({ still = false, laidOut = true }: { still?: boolean; laidOut?: boolean } = {}) {
  reduced.mockResolvedValue(still);
  const ref = React.createRef<StampImpressionHandle>();
  const view = await render(
    <StampImpression ref={ref} markWidth={MARK} markHeight={MARK} testID="mark"><Text>seal</Text></StampImpression>,
  );
  await act(async () => {}); // the reduced-motion setting is read
  const overlay = view.getByTestId('mark', { includeHiddenElements: true });
  if (laidOut) await act(async () => { fireEvent(overlay, 'layout', { nativeEvent: { layout: { x: 0, y: 0, ...ITEM } } }); });
  const play = async (...args: Parameters<StampImpressionHandle['play']>) => {
    let placed!: ImpressionPlacement;
    await act(async () => { placed = ref.current!.play(...args); });
    return placed;
  };
  return { view, overlay, play };
}

/** Every value the mark was asked to go to (sizes and opacities) during the plays so far. */
const valuesAskedFor = () => timing.mock.calls.map(([, config]) => (config as { toValue: number }).toValue);

describe('StampImpression — where the mark lands', () => {
  it('lands at the touch, in the item own coordinates', async () => {
    const { play } = await mount();
    expect(await play({ x: 120, y: 310 })).toEqual({ x: 120, y: 310, dx: 120 - 150, dy: 310 - 200, clamped: false, inPlace: false });
  });

  it('a corner touch moves only as far as keeps the whole mark inside the item', async () => {
    const { play } = await mount();
    const placed = await play({ x: 2, y: 398 });
    expect(placed).toMatchObject({ x: MARK / 2 + 8, y: ITEM.height - MARK / 2 - 8, clamped: true, inPlace: false });
  });

  it('a press with no position lands in the middle of the item', async () => {
    const { play } = await mount();
    expect(await play()).toMatchObject({ x: 150, y: 200, dx: 0, dy: 0, inPlace: true });
    expect(await play({ y: 90 })).toMatchObject({ x: 150, y: 90, dx: 0, dy: -110 });
  });

  it('an item that has no size yet lands the mark in place and guesses no position', async () => {
    const { play } = await mount({ laidOut: false });
    expect(await play({ x: 40, y: 40 })).toEqual({ x: null, y: null, dx: 0, dy: 0, clamped: false, inPlace: true });
  });
});

describe('StampImpression — one cue for one stamp', () => {
  it('is felt once, when the mark arrives: not at the start, not again as it fades', async () => {
    const { play } = await mount();
    await play({ x: 150, y: 200 });
    expect(mockImpact).not.toHaveBeenCalled(); // still coming down
    await arrive(0);
    expect(mockImpact).toHaveBeenCalledTimes(1);
    expect(mockImpact).toHaveBeenCalledWith('heavy');
    await arrive(0); // the press, the release, the hold and the fade have run: nothing more
    expect(mockImpact).toHaveBeenCalledTimes(1);
  });

  it('contact is 100–160 ms after the gesture, and the mark is gone within 500–700 ms', async () => {
    const { play } = await mount();
    await play({ x: 150, y: 200 });
    // Before contact only the fade is prepared and the way down is started; the way down is the approach.
    const beforeContact = timing.mock.calls.map(([, config]) => (config as { duration: number }).duration);
    expect(Math.max(...beforeContact.slice(1))).toBe(STAMP_MOTION.approachMs);
    expect(STAMP_MOTION.approachMs).toBeGreaterThanOrEqual(100);
    expect(STAMP_MOTION.approachMs).toBeLessThanOrEqual(160);
    const whole = STAMP_MOTION.approachMs + STAMP_MOTION.pressMs + STAMP_MOTION.releaseMs + STAMP_MOTION.holdMs + STAMP_MOTION.fadeMs;
    expect(whole).toBeGreaterThanOrEqual(500);
    expect(whole).toBeLessThanOrEqual(700);
    expect(STAMP_STILL.appearMs + STAMP_STILL.holdMs + STAMP_STILL.fadeMs).toBe(whole);
  });

  it('comes down from larger, and is pressed and let go only once it has arrived', async () => {
    const { play } = await mount();
    await play({ x: 150, y: 200 });
    expect(sequencesStarted).toBe(0); // not before contact
    await arrive(0);
    expect(sequencesStarted).toBe(1);
    expect(valuesAskedFor()).toContain(STAMP_MOTION.pressedScale);
    expect(STAMP_MOTION.fromScale).toBeGreaterThan(1);
    expect(STAMP_MOTION.pressedScale).toBeLessThan(1);
  });

  it('a mark that repeats a stamp already there is drawn but not felt', async () => {
    const { play } = await mount();
    await play({ x: 150, y: 200 }, { haptic: false });
    await arrive(0);
    expect(sequencesStarted).toBe(1); // it was drawn, all the way
    expect(mockImpact).not.toHaveBeenCalled();
  });

  it('with motion reduced it does not travel or compress, and is felt at once', async () => {
    const { play } = await mount({ still: true });
    await play({ x: 150, y: 200 });
    expect(mockImpact).toHaveBeenCalledTimes(1);
    expect(approaches).toEqual([]); // nothing comes down
    expect(sequencesStarted).toBe(1); // it is shown, held and faded
    // Only ever asked to appear (1) and to go (0): no larger size to come down from, no pressed size.
    expect(new Set(valuesAskedFor())).toEqual(new Set([1, 0]));
    const asked = timing.mock.calls.map(([, config]) => (config as { duration: number }).duration);
    expect(asked).toEqual([STAMP_STILL.fadeMs, STAMP_STILL.appearMs]);
  });

  it('a second play takes the mark over: the first is not felt late, and nothing stays locked', async () => {
    const { play } = await mount();
    await play({ x: 60, y: 60 });
    await play({ x: 240, y: 340 }, { haptic: false }); // the same stamp, shown again before the first arrived
    expect(approaches[0].stopped).toBe(true);
    await arrive(0); // a late word from the first: ignored
    await arrive(1);
    expect(mockImpact).not.toHaveBeenCalled();
    await play({ x: 150, y: 200 });
    await arrive(2);
    expect(mockImpact).toHaveBeenCalledTimes(1);
  });

  it('an item closed while its mark is coming down is never felt afterwards', async () => {
    const { play, view } = await mount();
    await play({ x: 150, y: 200 });
    await act(async () => { view.unmount(); });
    expect(approaches[0].stopped).toBe(true);
    await arrive(0);
    expect(mockImpact).not.toHaveBeenCalled();
  });

  it('a play that comes after the item is gone draws and feels nothing', async () => {
    const ref = React.createRef<StampImpressionHandle>();
    const view = await render(<StampImpression ref={ref} markWidth={MARK} markHeight={MARK}><Text>seal</Text></StampImpression>);
    const late = ref.current!.play;
    await act(async () => { view.unmount(); });
    await act(async () => { late({ x: 10, y: 10 }); });
    expect(approaches).toEqual([]);
    expect(mockImpact).not.toHaveBeenCalled();
  });
});

describe('StampImpression — stays out of the way', () => {
  it('takes no touch, is not read out, and shows nothing until it is played', async () => {
    const { overlay, view } = await mount();
    expect(StyleSheet.flatten(overlay.props.style)).toMatchObject({ pointerEvents: 'none', position: 'absolute' });
    expect(overlay.props.accessibilityElementsHidden).toBe(true);
    expect(overlay.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(view.queryByText('seal')).toBeNull(); // hidden from a screen reader
    const mark = view.getByText('seal', { includeHiddenElements: true }).parent!;
    expect(StyleSheet.flatten(mark.props.style)).toMatchObject({ opacity: 0, width: MARK, height: MARK });
  });

  it('the card mark is vermilion on paper, where the white one cannot be seen', async () => {
    const strokeOf = (tree: unknown) => Number(/"stroke":\{"type":0,"payload":(\d+)\}/.exec(JSON.stringify(tree))?.[1]);
    const onPaper = strokeOf((await render(<PostCardStampBurst tone="onPaper" />)).toJSON());
    const onMedia = strokeOf((await render(<PostCardStampBurst />)).toJSON());
    expect(onPaper).toBe(processColor(color.signal));
    expect(onMedia).toBe(processColor('rgba(255,255,255,0.95)'));
    expect(onPaper).not.toBe(onMedia);
  });
});
