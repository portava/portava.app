/**
 * The bar with the position of a video on Watch, with a keyboard: with the real gesture handler and a bar that is dragged
 * as the one in WatchFeedList is, because to that drag Enter is a finger in the middle of the bar.
 *
 * Runs via jest.web.config.js.
 */
import React, { act, useMemo, useRef, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { useWatchPositionKeys } from '../watchPositionKeys.ts';
import type { WatchVideoCellHandle } from '../WatchVideoCell.tsx';

const seek = jest.fn(async (_ms: number) => ({})), dragged = jest.fn();
let film: (ratio: number, durationMs: number | null) => void;
function Bar({ open }: { open: boolean }) {
  const [ratio, setRatio] = useState(0), duration = useRef<number | null>(null);
  const video = useRef({ videoRef: { current: { setPositionAsync: seek } } } as unknown as WatchVideoCellHandle);
  film = (now, ms) => { duration.current = ms; setRatio(now); };
  const scrub = useMemo(() => Gesture.Pan().minDistance(1).runOnJS(true).onBegin(e => { dragged(e.x); }).onFinalize(() => { dragged('end'); }), []);
  const keys = useWatchPositionKeys({ open, ratio, duration, video });
  return <GestureDetector gesture={scrub}><View accessible={open} accessibilityRole="adjustable" accessibilityLabel="Video position" {...keys}><View /></View></GestureDetector>;
}

let host: HTMLDivElement, root: Root;
const show = (open: boolean) => act(async () => { root.render(<Bar open={open} />); });
const bar = () => host.querySelector<HTMLElement>('[role="slider"]')!;
const press = async (key: string) => {
  let kept = true;
  await act(async () => { kept = bar().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
  await act(async () => { bar().dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true, cancelable: true })); });
  return !kept;
};
const went = () => seek.mock.calls.map(([ms]) => ms);

beforeEach(() => { jest.clearAllMocks(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(async () => { jest.restoreAllMocks(); await act(async () => { root.unmount(); }); host.remove(); });

it('is a stop with a position that is read out, on the video that is open and on no other', async () => {
  await show(true);
  expect([bar().tabIndex, bar().getAttribute('aria-hidden')]).toEqual([-1, 'true']); // its length is not known yet
  await act(async () => { film(12 / 47, 47_000); });
  expect([bar().tabIndex, bar().getAttribute('aria-hidden')]).toEqual([0, null]);
  expect(['aria-label', 'aria-valuetext', 'aria-valuemin', 'aria-valuemax', 'aria-valuenow'].map(name => bar().getAttribute(name))).toEqual(['Video position', '0:12 of 0:47', '0', '47', '12']);
  await show(false);
  expect([bar().tabIndex, bar().getAttribute('aria-hidden'), bar().getAttribute('aria-valuetext')]).toEqual([-1, 'true', null]);
});

it('the arrow keys go five seconds, Page Up and Page Down ten, Home and End to both ends, and the page behind does not move', async () => {
  let now = 1_000_000; jest.spyOn(Date, 'now').mockImplementation(() => now);
  await show(true); await act(async () => { film(0.5, 100_000); });
  for (const key of ['ArrowRight', 'ArrowUp', 'ArrowLeft', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End']) { now += 5000; expect(await press(key)).toBe(true); }
  // Not to the very end: the film starts again there.
  expect(went()).toEqual([55_000, 55_000, 45_000, 45_000, 60_000, 40_000, 0, 99_000]);
  expect(await press('Tab')).toBe(false);
});

it('quick presses count on, although the film is not there yet, and stay inside it', async () => {
  let now = 1_000_000; jest.spyOn(Date, 'now').mockImplementation(() => now);
  await show(true); await act(async () => { film(0.5, 6000); }); await act(async () => { film(0, 6000); });
  for (let i = 0; i < 7; i++) { now += 100; await press('ArrowRight'); }
  expect(went()).toEqual([1000, 2000, 3000, 4000, 5000]);
  for (let i = 0; i < 7; i++) { now += 100; await press('ArrowLeft'); }
  expect(went().slice(5)).toEqual([4000, 3000, 2000, 1000, 0, 0, 0]);
});

it.each(['Enter', ' '])('%j does not drag the film to the middle of the bar', async key => {
  await show(true); await act(async () => { film(0.1, 47_000); });
  expect(await press(key)).toBe(true);
  expect(dragged).not.toHaveBeenCalled();
  expect(seek).not.toHaveBeenCalled();
});
