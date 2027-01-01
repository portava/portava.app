/**
 * The menu over a video of Watch with a keyboard alone, with the real list, gesture handler and buttons: holding Enter
 * opens it, the focus goes into it when the key comes up, and is on the video again when it closes.
 *
 * Runs via jest.web.config.js.
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { MediaFeedItem } from '../../../types/media.ts';

const mockPush = jest.fn(() => { mockFocusAtPush = document.activeElement; });
let mockFocusAtPush: Element | null = null;
// NOTE: intentional stub, there is no navigation in Jest. It notes who has the focus when a page is opened.
jest.mock('expo-router', () => ({ router: { push: () => mockPush(), back: jest.fn() }, useFocusEffect: () => {} }));
// NOTE: intentional stub, the insets are not under test.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentional stub, the player has its own tests. Here it says whether it may play.
let mockPlays = false;
jest.mock('../WatchVideoCell.tsx', () => ({ WatchVideoCell: ({ isActive }: { isActive: boolean }) => { mockPlays = isActive; return null; } }));
jest.mock('../WatchItemOverlay.tsx', () => ({
  ...jest.requireActual('../WatchItemOverlay.tsx'),
  WatchItemOverlay: () => { const { Pressable } = require('react-native'); return <Pressable accessibilityRole="button" accessibilityLabel="Behind the menu" />; },
}));

import { WatchFeedList } from '../WatchFeedList.tsx';

const item = {
  id: 'first', videoUrl: 'https://example.com/first.mp4', posterUrl: null, duration: null,
  creator: { id: 'creator', displayName: 'Test', username: 'test', avatarUrl: null },
  caption: '', hashtags: [], place: null, linkedEntity: null, audioLabel: null,
  likeCount: 0, commentCount: 0, saveCount: 0, likedByMe: false, savedByMe: false,
} as unknown as MediaFeedItem;
const nothing = () => {}, NAMES = ['Save Gem', 'Add to Trip', 'Telegraph', 'Find here', 'Close menu'];

let host: HTMLDivElement, root: Root;
const wait = (ms: number) => act(async () => { await new Promise(done => setTimeout(done, ms)); });
/** As a browser does it: the key goes to what has the focus, a held one repeats, and Enter clicks a button when it goes down, the space bar when it comes up. */
const send = (type: 'keydown' | 'keyup', key: string, more: KeyboardEventInit = {}) => act(async () => {
  const at = document.activeElement ?? document.body, goesOn = at.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...more }));
  if (goesOn && at.tagName === 'BUTTON' && ((type === 'keydown' && key === 'Enter') || (type === 'keyup' && key === ' '))) (at as HTMLElement).click();
});
const down = (key: string, more?: KeyboardEventInit) => send('keydown', key, more), up = (key: string) => send('keyup', key);
const press = async (key: string, more?: KeyboardEventInit) => { await down(key, more); await wait(10); await up(key); };
const layer = () => host.querySelector<HTMLElement>('[aria-label="Play video"],[aria-label="Pause video"]')!;
const menu = () => host.querySelector('[data-testid="watch-radial-menu"]');
const on = () => document.activeElement?.getAttribute('aria-label') ?? 'the page';
async function hold(key = 'Enter') {
  await act(async () => { layer().focus(); });
  await down(key); await wait(700);
  for (let i = 0; i < 3; i++) await down(key, { repeat: true });
}

beforeEach(async () => {
  mockPush.mockClear(); mockFocusAtPush = null;
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  await act(async () => { root.render(<WatchFeedList items={[item]} activeIndex={0} autoplayOnView onActiveIndexChange={nothing} onEndReached={nothing} onComment={nothing} onSave={nothing} onMore={nothing} savedSet={{}} />); });
  await wait(20);
});
// The gesture handler keeps count of the touches of all lists. One that goes away right after a held key repeated is never taken off.
afterEach(async () => { if (menu()) await press('Escape'); await wait(700); await act(async () => { root.unmount(); }); host.remove(); });

it.each([' ', 'Enter'])('the focus goes to the first entry when the held key %j comes up, and not before: the entry is not pressed', async key => {
  await hold(key);
  expect(menu()).not.toBeNull();
  expect(on()).toBe('Play video');
  await up(key); await wait(300);
  expect(menu()).not.toBeNull();
  expect(menu()!.getAttribute('role')).toBe('dialog');
  expect(on()).toBe('Save Gem');
  expect(mockPlays).toBe(true);
});

it('Tab and the arrow keys go around the entries and "Close menu", and never behind the menu', async () => {
  await hold(); await up('Enter');
  const went: string[] = [];
  for (const [key, more] of [['Tab'], ['Tab'], ['Tab'], ['Tab'], ['Tab'], ['Tab', { shiftKey: true }], ['ArrowLeft'], ['ArrowRight'], ['ArrowDown'], ['ArrowUp'], ['End'], ['Home']] as [string, KeyboardEventInit?][]) { await press(key, more); went.push(on()); }
  expect(went).toEqual([...NAMES.slice(1), NAMES[0], 'Close menu', 'Find here', 'Close menu', 'Save Gem', 'Close menu', 'Find here', 'Save Gem']);
});

it('Escape closes it, and so does "Close menu": the video has the focus again', async () => {
  for (const way of ['Escape', 'Close menu']) {
    await hold(); await up('Enter');
    if (way === 'Escape') await press('Escape'); else { await press('ArrowLeft'); expect(on()).toBe('Close menu'); await press('Enter'); }
    await wait(400);
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(layer());
  }
});

it('an entry is chosen with Enter, and the video has the focus before what it opens is there', async () => {
  await hold(); await up('Enter');
  for (let i = 0; i < 3; i++) await press('ArrowRight');
  expect(on()).toBe('Find here');
  await press('Enter'); await wait(400);
  expect(mockPush).toHaveBeenCalledTimes(1);
  expect(mockFocusAtPush).toBe(layer());
  expect(menu()).toBeNull();
  expect(document.activeElement).toBe(layer());
});

it('a menu opened without the keyboard takes no focus, and the first key goes into it instead of to the video behind it', async () => {
  await hold(); await up('Enter');
  // As if the mouse had opened it: the focus is still on the video.
  await act(async () => { layer().focus(); });
  await press('Tab'); expect(on()).toBe('Save Gem');
  await act(async () => { layer().focus(); });
  const played = mockPlays;
  await press('Enter'); await wait(400);
  expect(mockPlays).toBe(played);
  expect(on()).toBe('Save Gem');
});

/** The key stays down, and reports itself every 40 ms as a real one does. */
const keep = async (key: string, ms: number) => { for (let t = 0; t < ms; t += 40) { await wait(40); await down(key, { repeat: true }); } };

it('a held key that repeats opens the menu like one that does not, and letting go does not stop the video', async () => {
  await act(async () => { layer().focus(); });
  await down('Enter'); await keep('Enter', 800);
  expect(menu()).not.toBeNull();
  await up('Enter'); await wait(800);
  expect(on()).toBe('Save Gem');
  expect(mockPlays).toBe(true);
});

it.each(['Close menu', 'Find here'])('a key that is held long on %j does that once: the menu does not open again, and the video plays on', async name => {
  await hold(); await up('Enter');
  for (let i = 0; i < 6 && on() !== name; i++) await press('ArrowRight');
  await down('Enter'); await keep('Enter', 900);
  expect(document.activeElement).toBe(layer());
  await up('Enter'); await wait(800);
  expect(menu()).toBeNull();
  expect(mockPlays).toBe(true);
  expect(mockPush).toHaveBeenCalledTimes(name === 'Find here' ? 1 : 0);
  // The next press is one of its own again.
  await press('Enter'); await wait(800);
  expect(mockPlays).toBe(false);
});
