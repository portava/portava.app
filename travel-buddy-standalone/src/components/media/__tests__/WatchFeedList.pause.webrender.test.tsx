/**
 * Stopping a video of Watch and starting it again, with the real gesture handler: Enter and the space bar run through
 * the same tap, double tap and hold as a finger, in the same order. That order is the point here. The hold ends at every
 * touch, also when there was none, and it once started the video just before the tap stopped it again.
 *
 * Runs via jest.web.config.js.
 */
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import type { MediaFeedItem } from '../../../types/media.ts';

// NOTE: intentional stub, there is no navigation in Jest.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() }, useFocusEffect: () => {} }));
// NOTE: intentional stub, the insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
let mockTapToPlay = false;
jest.mock('../../../context/FeatureFlagsContext.tsx', () => ({
  ...jest.requireActual('../../../context/FeatureFlagsContext.tsx'),
  useFeatureFlags: () => ({ isEnabled: (key: string) => key === 'MEDIA_WATCH_TAP_TO_PLAY_ENABLED' && mockTapToPlay, loading: false }),
}));
const mockPlays: Record<string, boolean> = {};
let mockGone = false;
// NOTE: intentional stub, the player has its own tests. It says here whether it may play.
jest.mock('../WatchVideoCell.tsx', () => ({
  WatchVideoCell: ({ id, isActive, onUnavailable }: { id: string; isActive: boolean; onUnavailable: (gone: boolean) => void }) => {
    mockPlays[id] = isActive;
    require('react').useEffect(() => { onUnavailable(mockGone); });
    return null;
  },
}));
const mockSaysPaused: Record<string, boolean> = {};
jest.mock('../WatchItemOverlay.tsx', () => ({
  ...jest.requireActual('../WatchItemOverlay.tsx'),
  WatchItemOverlay: ({ item, saysPaused }: { item: { id: string }; saysPaused: boolean }) => { mockSaysPaused[item.id] = saysPaused; return null; },
}));
let mockCaptions = false;
jest.mock('../WatchVideoControls.tsx', () => ({ ...jest.requireActual('../WatchVideoControls.tsx'), useWatchHas: () => mockCaptions }));
let mockLow = false; // jsdom has no height of its own
jest.mock('../roamBars.ts', () => ({ ...jest.requireActual('../roamBars.ts'), isLowScreen: () => mockLow, pauseMarkTop: () => mockTop }));
let mockTop: number | null = 200;
let mockRouteIt = false;
// NOTE: intentional stub, the sheet has its own tests. Only whether it is open counts here.
jest.mock('../RouteItPlaceSheet.tsx', () => ({ ...jest.requireActual('../RouteItPlaceSheet.tsx'), RouteItPlaceSheet: ({ visible }: { visible: boolean }) => { mockRouteIt = visible; return null; } }));
const mockStamp = jest.fn();
jest.mock('../../../hooks/useWatchStamp.ts', () => ({
  ...jest.requireActual('../../../hooks/useWatchStamp.ts'),
  useWatchStamp: () => ({ stampGroupRef: { current: null }, visualIsStamped: false, visualCount: 0, stampLoading: false, buttonStyle: null, handleStampPress: () => {}, addFromDoubleTap: mockStamp }),
}));
const mockMark = jest.fn();
// NOTE: intentional stub, the mark has its own tests. Only whether it is asked to land, and how, counts here.
jest.mock('../StampItBurst.tsx', () => {
  const React = require('react');
  return {
    ...jest.requireActual('../StampItBurst.tsx'),
    StampItBurst: React.forwardRef((_props: object, ref: unknown) => { React.useImperativeHandle(ref, () => ({ trigger: mockMark })); return null; }),
  };
});

import { View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { WatchFeedList } from '../WatchFeedList.tsx';

const video = (id: string) => ({
  id, videoUrl: `https://example.com/${id}.mp4`, posterUrl: null, duration: null,
  creator: { id: 'creator', displayName: 'Test', username: 'test', avatarUrl: null },
  caption: '', hashtags: [], place: null, linkedEntity: null, audioLabel: null,
  likeCount: 0, commentCount: 0, saveCount: 0, likedByMe: false, savedByMe: false,
}) as unknown as MediaFeedItem;
const VIDEOS = [video('first'), video('second')], nothing = () => {};
/** As app/(tabs)/_layout.tsx has it around every tab. It takes a drag at 30 px, and what has not begun by then is over. */
const betweenTabs = Gesture.Pan().minDistance(30).runOnJS(true).onEnd(nothing);

let host: HTMLDivElement, root: Root;
const wait = (ms: number) => act(async () => { await new Promise(done => setTimeout(done, ms)); });
async function show(over: Partial<React.ComponentProps<typeof WatchFeedList>> = {}) {
  await act(async () => {
    root.render(<GestureDetector gesture={betweenTabs}><View><WatchFeedList items={VIDEOS} activeIndex={0} autoplayOnView onActiveIndexChange={nothing} onEndReached={nothing}
      onComment={nothing} onSave={nothing} onMore={nothing} savedSet={{}} {...over} /></View></GestureDetector>);
  });
  await wait(20);
}
const layers = () => Array.from(host.querySelectorAll<HTMLElement>('[aria-label="Play video"],[aria-label="Pause video"]'));
const key = (type: 'keydown' | 'keyup', name = 'Enter') => act(async () => {
  layers()[0].dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true }));
});
/** One short press, and the time in which a second one would have made it a double one. */
async function press(name = 'Enter') { await key('keydown', name); await wait(30); await key('keyup', name); await wait(600); }
const says = () => [layers()[0].getAttribute('aria-label'), mockPlays.first ? 'plays' : 'stopped'].join(', ');

beforeEach(async () => {
  mockTapToPlay = false; mockCaptions = false; mockLow = false; mockTop = 200; mockGone = false; mockStamp.mockReset(); mockStamp.mockReturnValue('added'); mockMark.mockReset();
  for (const id of Object.keys(mockPlays)) delete mockPlays[id];
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

it('every press turns it round: stop, play, stop, play', async () => {
  await show();
  expect(says()).toBe('Pause video, plays');
  await press(); expect(says()).toBe('Play video, stopped');
  await press(); expect(says()).toBe('Pause video, plays');
  await press(' '); expect(says()).toBe('Play video, stopped');
  await press(' '); expect(says()).toBe('Pause video, plays');
});

it('a hold stops it and opens the menu, and letting go plays on', async () => {
  await show();
  await key('keydown'); await wait(500);
  expect(says()).toBe('Play video, stopped');
  expect(host.querySelector('[data-testid="watch-radial-menu"]')).not.toBeNull();
  await key('keyup'); await wait(300);
  expect(says()).toBe('Pause video, plays');
});

it('a double press stamps, and a video that was stopped stays stopped', async () => {
  await show();
  await press(); expect(says()).toBe('Play video, stopped');
  await key('keydown'); await key('keyup'); await key('keydown'); await key('keyup'); await wait(600);
  expect(mockStamp).toHaveBeenCalledTimes(1);
  expect(says()).toBe('Play video, stopped');
  // One mark for the one stamp, inside the video, and it is the one that is felt.
  expect(mockMark.mock.calls.map(([, options]) => options)).toEqual([{ haptic: true }]);
});

/** Two short presses, as one double press. */
async function twice() { await key('keydown'); await key('keyup'); await key('keydown'); await key('keyup'); await wait(600); }

it('a double press on a video that is already stamped shows the mark again, but it is not felt', async () => {
  mockStamp.mockReturnValue('already');
  await show();
  await twice();
  expect(mockStamp).toHaveBeenCalledTimes(1);
  expect(mockMark.mock.calls.map(([, options]) => options)).toEqual([{ haptic: false }]);
});

it('a double press while a stamp is being removed shows no "Stamped" mark at all', async () => {
  mockStamp.mockReturnValue('busy');
  await show();
  await twice();
  expect(mockStamp).toHaveBeenCalledTimes(1);
  expect(mockMark).not.toHaveBeenCalled();
});

it('a stopped video plays again when somebody comes back to it from the next one', async () => {
  await show();
  await press(); expect(says()).toBe('Play video, stopped');
  await show({ activeIndex: 1 }); expect(mockPlays).toMatchObject({ first: false, second: true });
  await show(); expect(says()).toBe('Pause video, plays');
});

it('with "Tap to play" it waits, and every press turns it round as well', async () => {
  mockTapToPlay = true;
  await show({ autoplayOnView: false });
  expect(says()).toBe('Play video, stopped');
  await press(); expect(says()).toBe('Pause video, plays');
  await press(); expect(says()).toBe('Play video, stopped');
  await press(); expect(says()).toBe('Pause video, plays');
});

it('"Tap to play" that is switched off while a video waits leaves it to the first press', async () => {
  mockTapToPlay = true;
  await show({ autoplayOnView: false });
  mockTapToPlay = false;
  await show({ autoplayOnView: false, currentUserId: 'viewer' });
  expect(says()).toBe('Play video, stopped');
  await press(); expect(says()).toBe('Pause video, plays');
});

it('Escape closes the menu that a held key opened, and the keyboard is on the video again', async () => {
  await show();
  await key('keydown'); await wait(500); await key('keyup'); await wait(300);
  const menu = () => host.querySelector('[data-testid="watch-radial-menu"]');
  expect(menu()).not.toBeNull();
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await wait(400);
  expect(menu()).toBeNull();
  expect(document.activeElement).toBe(layers()[0]);
  expect(says()).toBe('Pause video, plays');
});

it('the Tab key and a screen reader reach the video that is open, and none of the next ones', async () => {
  await show();
  const reach = () => layers().map(layer => [layer.tabIndex, layer.getAttribute('aria-hidden')]);
  expect(reach()).toEqual([[0, null], [-1, 'true']]);
  await show({ activeIndex: 1 });
  expect(reach()).toEqual([[-1, 'true'], [0, null]]);
});

it('while the captions are on, a stopped video says so beside the words, and not with the large mark on top of them', async () => {
  await show();
  const large = () => host.querySelector('[data-testid="watch-pause-mark"]') !== null;
  expect([large(), mockSaysPaused.first]).toEqual([false, false]);
  await press();
  expect([large(), mockSaysPaused.first]).toEqual([true, false]);
  mockCaptions = true; await show({ currentUserId: 'viewer' });
  expect([large(), mockSaysPaused.first, mockSaysPaused.second]).toEqual([false, true, false]);
  // On a low screen the words over the video leave no open part for the large one.
  mockCaptions = false; mockLow = true; await show({ currentUserId: 'viewer 2' });
  expect([large(), mockSaysPaused.first]).toEqual([false, true]);
  // Nor does a text that somebody has opened, or a place with a long name.
  mockLow = false; mockTop = null; await show({ currentUserId: 'viewer 3' });
  expect([large(), mockSaysPaused.first]).toEqual([false, true]);
  mockTop = 200; await show({ currentUserId: 'viewer 4' });
  expect([large(), mockSaysPaused.first]).toEqual([true, false]);
  // The film cannot be played. That stands there now, and the button over it offers neither to stop nor to play it.
  mockGone = true; await show({ currentUserId: 'viewer 5' }); await show({ currentUserId: 'viewer 5' });
  expect([large(), mockSaysPaused.first]).toEqual([false, false]);
  expect(layers()).toHaveLength(0);
  expect(host.querySelectorAll('[aria-label="Video unavailable"]').length).toBeGreaterThan(0);
});

describe('with a mouse', () => {
  const saved = { box: Element.prototype.getBoundingClientRect, capture: Element.prototype.setPointerCapture, release: Element.prototype.releasePointerCapture, has: Element.prototype.hasPointerCapture };
  beforeEach(() => { // jsdom has no sizes, and does not know that a pointer can be held
    Element.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844, toJSON: () => '' });
    Object.assign(Element.prototype, { setPointerCapture: () => {}, releasePointerCapture: () => {}, hasPointerCapture: () => true });
  });
  afterEach(() => { Element.prototype.getBoundingClientRect = saved.box; Object.assign(Element.prototype, { setPointerCapture: saved.capture, releasePointerCapture: saved.release, hasPointerCapture: saved.has }); });
  const mouse = (type: string, x: number, y: number) => act(async () => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1 });
    for (const [name, value] of Object.entries({ pointerId: 1, pointerType: 'mouse', offsetX: x, offsetY: y })) Object.defineProperty(event, name, { value });
    layers()[0].dispatchEvent(event);
  });
  /** From the middle of the video, in ten steps. */
  const drag = async (dx: number, dy: number) => {
    await mouse('pointerdown', 150, 300);
    for (let step = 1; step <= 10; step++) { await mouse('pointermove', 150 + dx * step / 10, 300 + dy * step / 10); await wait(30); }
    await mouse('pointerup', 150 + dx, 300 + dy); await wait(600);
    return mockRouteIt;
  };

  it('a click turns it round as well', async () => {
    await show();
    for (const now of ['Play video, stopped', 'Pause video, plays']) { await mouse('pointerdown', 150, 300); await mouse('pointerup', 150, 300); await wait(600); expect(says()).toBe(now); }
  });
  it.each([['down', 0, 12], ['a little to the right', 40, 0], ['to the left', -80, 0]])('a drag %s does not open Route It over the video', async (_way, dx, dy) => {
    await show();
    expect(await drag(dx, dy)).toBe(false);
  });
  it('a swipe to the right opens Route It, although the swipe between the tabs waits for it as well', async () => {
    await show();
    expect(await drag(120, 0)).toBe(true);
  });
});
