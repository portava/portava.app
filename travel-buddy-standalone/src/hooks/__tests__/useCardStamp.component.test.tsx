/**
 * useCardStamp and useDoubleTapToStamp — a post card's double tap and its
 * stamp button (audit A0, 2027-01-02).
 *
 * Before: the card's burst always played in the middle of the whole card,
 * wherever it had been touched, and also for a double tap that added nothing
 * (a removal still on its way). Pinned here:
 *
 *   1. the mark is asked to land where the second tap was, in the card's own
 *      coordinates (the card is measured at that moment);
 *   2. a card that is already stamped shows the mark again, without the haptic;
 *   3. a double tap while a removal is on its way shows nothing;
 *   4. a viewer who may not stamp gets nothing, and nothing is asked;
 *   5. a measurement that never answers, or answers late, lands the mark in
 *      place exactly once;
 *   6. the button's add lands the mark in the middle of the picture; a
 *      text-only card has no picture, so the button answers on itself;
 *   7. the second tap's position is what is passed on; a press with no
 *      position (keyboard, screen reader) passes none;
 *   8. a single tap still fires alone, and never after the card is gone.
 *
 * Run with: pnpm test:component
 */
import { renderHook, act } from '@testing-library/react-native';
import type { GestureResponderEvent, View } from 'react-native';

import { useCardStamp } from '../useCardStamp.ts';
import { useDoubleTapToStamp } from '../useDoubleTapToStamp.ts';
import { MEASURE_WAIT_MS } from '../../lib/stampFeedback.ts';
import type { StampAddOutcome } from '../useStamp.ts';
import type { PostCardStampBurstHandle } from '../../components/stamps/PostCardStampBurst.tsx';

type Measure = (cb: (x: number, y: number, w: number, h: number, pageX: number, pageY: number) => void) => void;

/** A card whose top-left corner is at (40, 700) of the page: low on the screen, as in the owner's report. */
const CARD_AT = { pageX: 40, pageY: 700 };
const answers: Measure = (cb) => cb(0, 0, 320, 480, CARD_AT.pageX, CARD_AT.pageY);

async function card({ outcome = 'added' as StampAddOutcome, canStamp = true, mediaHeight = 400 as number | null, measure = answers as Measure | null } = {}) {
  const add = jest.fn(() => outcome);
  const play = jest.fn();
  const view = await renderHook(() => useCardStamp({ stamp: { add }, canStamp, mediaHeight }));
  view.result.current.cardRef.current = (measure ? { measure } : {}) as unknown as View;
  view.result.current.burstRef.current = { play } as PostCardStampBurstHandle;
  return { add, play, hook: view.result };
}

const tapAt = (pageX: number, pageY: number) => ({ pageX, pageY, locationX: 3, locationY: 4 });

describe('useCardStamp — the card answers a double tap inside itself', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('lands the mark where the finger was, in the card own coordinates', async () => {
    const { add, play, hook } = await card();
    await act(async () => { hook.current.onDoubleTap(tapAt(300, 1100)); });
    expect(add).toHaveBeenCalledTimes(1);
    // Not the locationX/locationY of the touched child (3, 4), and not a point of the window.
    expect(play.mock.calls).toEqual([[{ x: 300 - CARD_AT.pageX, y: 1100 - CARD_AT.pageY }, { haptic: true }]]);
  });

  it('a card that is already stamped shows the mark again, without the haptic', async () => {
    const { play, hook } = await card({ outcome: 'already' });
    await act(async () => { hook.current.onDoubleTap(tapAt(100, 800)); });
    expect(play.mock.calls).toEqual([[{ x: 60, y: 100 }, { haptic: false }]]);
  });

  it('a double tap while a removal is on its way shows nothing', async () => {
    const { add, play, hook } = await card({ outcome: 'busy' });
    await act(async () => { hook.current.onDoubleTap(tapAt(100, 800)); jest.advanceTimersByTime(500); });
    expect(add).toHaveBeenCalledTimes(1);
    expect(play).not.toHaveBeenCalled();
  });

  it('a viewer who may not stamp gets nothing, and nothing is asked', async () => {
    const { add, play, hook } = await card({ canStamp: false });
    await act(async () => { hook.current.onDoubleTap(tapAt(100, 800)); jest.advanceTimersByTime(500); });
    expect(add).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
  });

  it('a measurement that never answers lands the mark in place, once', async () => {
    const { play, hook } = await card({ measure: () => {} });
    await act(async () => { hook.current.onDoubleTap(tapAt(100, 800)); });
    expect(play).not.toHaveBeenCalled();
    await act(async () => { jest.advanceTimersByTime(MEASURE_WAIT_MS + 5); });
    expect(play.mock.calls).toEqual([[null, { haptic: true }]]);
  });

  it('a measurement that answers late cannot land a second mark', async () => {
    let late!: Parameters<Measure>[0];
    const { play, hook } = await card({ measure: (cb) => { late = cb; } });
    await act(async () => { hook.current.onDoubleTap(tapAt(100, 800)); jest.advanceTimersByTime(MEASURE_WAIT_MS + 5); });
    await act(async () => { late(0, 0, 320, 480, CARD_AT.pageX, CARD_AT.pageY); });
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('a card that cannot be measured, a measurement that throws, and a press with no position all land in place', async () => {
    const unmeasurable = await card({ measure: null });
    await act(async () => { unmeasurable.hook.current.onDoubleTap(tapAt(100, 800)); });
    expect(unmeasurable.play.mock.calls).toEqual([[null, { haptic: true }]]);

    const throwing = await card({ measure: () => { throw new Error('detached'); } });
    await act(async () => { throwing.hook.current.onDoubleTap(tapAt(100, 800)); jest.advanceTimersByTime(500); });
    expect(throwing.play.mock.calls).toEqual([[null, { haptic: true }]]);

    const keyboard = await card();
    await act(async () => { keyboard.hook.current.onDoubleTap(undefined); });
    expect(keyboard.play.mock.calls).toEqual([[null, { haptic: true }]]);
  });

  it('the button lands the mark in the middle of the picture; a text-only card leaves the button to answer', async () => {
    const withPicture = await card({ mediaHeight: 400 });
    await act(async () => { withPicture.hook.current.onButtonStamped?.(); });
    expect(withPicture.play.mock.calls).toEqual([[{ y: 200 }, { haptic: true }]]);
    expect(withPicture.add).not.toHaveBeenCalled(); // the button has already toggled

    const textOnly = await card({ mediaHeight: null });
    expect(textOnly.hook.current.onButtonStamped).toBeUndefined();
  });
});

describe('useDoubleTapToStamp — one press or two', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const press = (pageX?: number, pageY?: number) =>
    (pageX === undefined ? undefined : { nativeEvent: { pageX, pageY, locationX: 1, locationY: 2 } }) as GestureResponderEvent | undefined;

  it('passes on where the second tap was, and the single-tap action never fires', async () => {
    const single = jest.fn(), double = jest.fn();
    const { result } = await renderHook(() => useDoubleTapToStamp(single, double));
    await act(async () => { result.current(press(10, 20)); jest.advanceTimersByTime(120); result.current(press(300, 1100)); });
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect(double.mock.calls).toEqual([[{ pageX: 300, pageY: 1100, locationX: 1, locationY: 2 }]]);
    expect(single).not.toHaveBeenCalled();
  });

  it('a press with no position, as from a keyboard, passes none', async () => {
    const single = jest.fn(), double = jest.fn();
    const { result } = await renderHook(() => useDoubleTapToStamp(single, double));
    await act(async () => { result.current(press()); result.current(press()); });
    expect(double.mock.calls).toEqual([[undefined]]);
  });

  it('a single tap fires alone after the window, and a third tap starts over', async () => {
    const single = jest.fn(), double = jest.fn();
    const { result } = await renderHook(() => useDoubleTapToStamp(single, double));
    await act(async () => { result.current(press(10, 20)); jest.advanceTimersByTime(400); });
    expect([single.mock.calls.length, double.mock.calls.length]).toEqual([1, 0]);
    await act(async () => { result.current(press(10, 20)); result.current(press(10, 20)); result.current(press(10, 20)); jest.advanceTimersByTime(400); });
    expect([single.mock.calls.length, double.mock.calls.length]).toEqual([2, 1]);
  });

  it('a card that is gone never fires its pending single tap', async () => {
    const single = jest.fn();
    const view = await renderHook(() => useDoubleTapToStamp(single, jest.fn()));
    await act(async () => { view.result.current(press(10, 20)); });
    await act(async () => { view.unmount(); });
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect(single).not.toHaveBeenCalled();
  });
});
