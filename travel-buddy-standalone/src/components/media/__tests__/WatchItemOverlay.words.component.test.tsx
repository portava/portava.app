/**
 * The words over a video of Watch keep to the room between the bars and their last button: closed, opened with "Show more",
 * with large text of the phone, and on the lowest screens. What the phone would measure is told to them here.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { MediaFeedItem } from '../../../types/media.ts';

let mockWindow = { width: 375, height: 667, scale: 2, fontScale: 1 }, mockTop = 0, mockBottom = 0, mockFlags: Record<string, boolean> = {};
// NOTE: intentional exhaustive stub, the size of the screen and of its text is under test.
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow }));
// NOTE: intentional exhaustive stub, only the router is needed.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() } }));
// NOTE: intentional stub, a phone with or without a notch, and with or without a bar for the finger below.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: mockTop, bottom: mockBottom, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));
// NOTE: intentional exhaustive stub, no layover session.
jest.mock('../../../context/LayoverSessionContext.tsx', () => ({ useLayoverSessionContext: () => ({ session: null }) }));
// NOTE: intentional exhaustive stub, each case sets the flags it is about.
jest.mock('../../../context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: (key: string) => mockFlags[key] ?? false, loading: false }) }));
// NOTE: intentional stub, following somebody is not under test.
jest.mock('../../../hooks/useFollow', () => ({
  useFollow: () => ({ isFollowing: false, loading: false, toggling: false, followsYou: false, followersCount: 0, followingCount: 0, toggle: jest.fn() }),
}));
const mockSheet = jest.fn();
// NOTE: intentional stub, the sheet has its own tests. What it is opened with counts here.
jest.mock('../../ShareSheet.tsx', () => ({ ShareSheet: (props: unknown) => { mockSheet(props); return null; } }));
const mockEvents = jest.fn();
// NOTE: intentional stub, the sheet has its own tests. Here it says when it is opened anew.
jest.mock('../../AddToEventSheet.tsx', () => ({ AddToEventSheet: () => { const { useEffect } = require('react'); const { View: Box } = require('react-native'); useEffect(() => { mockEvents(); }, []); return <Box testID="events-sheet" />; } }));
const mockShared = jest.fn(() => Promise.resolve());
jest.mock('../../../services/mediaInteractions.ts', () => ({ ...jest.requireActual('../../../services/mediaInteractions.ts'), recordMediaShare: (...args: unknown[]) => (mockShared as (...a: unknown[]) => unknown)(...args) }));

import { WatchItemOverlay } from '../WatchItemOverlay.tsx';
import { WatchSlot } from '../WatchVideoControls.tsx';
import { PlaceTitle } from '../PlaceTitle.tsx';
import { linesOfName } from '../watchWords.ts';

const LONG = "Ten minutes after the rain stopped, every sign in the street stood twice in the puddles. ".repeat(8).trim();
const NAME = "The Old Fisherman's Market by the Harbor";
const makeItem = (over: object = {}) => ({
  id: 'video-1', videoUrl: 'https://example.com/v.mp4', posterUrl: null, duration: null,
  creator: { id: 'c-1', displayName: 'Ona Sample', username: 'ona.sample', avatarUrl: null, isFollowing: false, verified: true },
  caption: LONG, hashtags: ['rain', 'neon'], place: { id: 'p-1', name: NAME, city: 'Tokyo', country: 'Japan', lat: 1, lng: 2 }, locationVerified: true,
  linkedEntity: null, audioLabel: null, likeCount: 1, commentCount: 2, saveCount: 3, likedByMe: false, savedByMe: false, stampItCount: 4, ...over,
}) as unknown as MediaFeedItem;

const mockTouch = jest.fn();
const page = (over: object = {}, props: object = {}) => (
  <WatchItemOverlay item={makeItem(over)} currentUserId="viewer-1" isSaved={false} onComment={jest.fn()} onSave={jest.fn()} onMore={jest.fn()} onTextTouch={mockTouch}
    stampGroupRef={React.createRef<View>()} stampVisualIsStamped={false} stampVisualCount={5} stampButtonStyle={{}} onStampPress={jest.fn()} {...props} />
);
const tall = (node: Parameters<typeof fireEvent>[0], height: number, width = 257) => fireEvent(node, 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height } } });
/** The phone says how high all of the text is: the unseen copy is drawn for that. */
const measureText = (height: number) => tall(screen.getAllByText(LONG, { includeHiddenElements: true }).find(node => StyleSheet.flatten(node.props.style).opacity === 0)!, height);
const look = (node: { props: { style?: unknown } }) => StyleSheet.flatten(node.props.style as never) as Record<string, never>;
const box = () => look(screen.getByTestId('watch-text-page')) as unknown as { maxHeight: number; overscrollBehavior?: string };
const BARS_END = 164; // the choice of a feed ends at 156 on a phone without a notch
const footOf = () => Math.max(mockBottom + 100, mockWindow.height < 620 ? 112 : 120);

beforeEach(() => {
  mockWindow = { width: 375, height: 667, scale: 2, fontScale: 1 }; mockTop = 0; mockBottom = 0; mockFlags = {};
  jest.clearAllMocks();
});

describe('a text that is open', () => {
  const sizes: [number, number, number][] = [[320, 568, 1], [320, 568, 2], [360, 640, 1], [375, 667, 1], [375, 667, 2], [390, 844, 1], [390, 844, 3]];
  it.each(sizes)('at %dx%d with text of %d has at most the room below the bars, shows a few lines at once, and scrolls the rest', async (width, height, fontScale) => {
    mockWindow = { width, height, scale: 2, fontScale };
    await render(page());
    await measureText(900 * fontScale);
    await fireEvent.press(screen.getByRole('button', { name: /Show more/ }));
    const { maxHeight } = box(), line = 22 * fontScale;
    // Below it stand "Show less" and the row of buttons at the least.
    const mode = Math.max(44, 20 * fontScale + 20), barsEnd = 56 + 4 + mode + 8 + mode + 8;
    expect(maxHeight).toBeLessThanOrEqual(height - barsEnd - footOf() - 4 - 20 * fontScale);
    expect(maxHeight).toBeGreaterThanOrEqual(2.4 * line);
    // The whole of it, and none of it cut.
    const words = within(screen.getByTestId('watch-text-page')).getByText(LONG);
    expect(words.props.numberOfLines).toBeUndefined();
  });

  it('begins at its beginning, keeps every drag to itself, and is no button', async () => {
    await render(page());
    await measureText(900);
    await fireEvent.press(screen.getByRole('button', { name: /Show more/ }));
    const scroll = screen.getByTestId('watch-text-page');
    expect(scroll.props.contentOffset).toBeUndefined();
    // What is left of a drag at its end may not go on to the list of the videos.
    expect(scroll.props.nestedScrollEnabled).toBe(false);
    expect(screen.queryByRole('button', { name: LONG })).toBeNull();
    await fireEvent(scroll, 'touchStart');
    expect(mockTouch).toHaveBeenLastCalledWith(true);
    await fireEvent(scroll, 'touchEnd');
    expect(mockTouch).toHaveBeenLastCalledWith(false);
  });

  it('lets the list go when it closes under the finger', async () => {
    await render(page());
    await measureText(900);
    await fireEvent.press(screen.getByRole('button', { name: /Show more/ }));
    await fireEvent(screen.getByTestId('watch-text-page'), 'touchStart');
    await screen.rerender(page({}, { inSight: false }));
    expect(mockTouch).toHaveBeenLastCalledWith(false);
  });

  it('that fits holds nothing: there is nothing to scroll', async () => {
    mockWindow = { width: 390, height: 844, scale: 2, fontScale: 1 };
    await render(page());
    await measureText(110);
    await fireEvent.press(screen.getByRole('button', { name: /Show more/ }));
    await fireEvent(screen.getByTestId('watch-text-page'), 'touchStart');
    expect(mockTouch).not.toHaveBeenCalled();
    expect(box().maxHeight).toBeGreaterThanOrEqual(110);
  });

  it('says so, and "Show less" closes it and brings back what gave way', async () => {
    mockWindow = { width: 320, height: 568, scale: 2, fontScale: 1 };
    await render(page());
    await measureText(900);
    const more = screen.getByRole('button', { name: /Show more/ });
    expect(more.props.accessibilityState).toMatchObject({ expanded: false });
    expect(screen.getByText(NAME)).toBeTruthy();
    await fireEvent.press(more);
    expect(screen.queryByText(NAME)).toBeNull();
    const less = screen.getByRole('button', { name: 'Show less' });
    expect(less.props.accessibilityState).toMatchObject({ expanded: true });
    // It stands below the text, and does not scroll away with it.
    expect(within(screen.getByTestId('watch-text-page')).queryByText('Show less')).toBeNull();
    await fireEvent.press(less);
    expect(screen.queryByTestId('watch-text-page')).toBeNull();
    expect(screen.getByText(NAME)).toBeTruthy();
  });

  it('closes when its video goes out of sight, and stays closed on the way back', async () => {
    await render(page({}, { inSight: true }));
    await fireEvent.press(screen.getByRole('button', { name: /Show more/ }));
    expect(screen.getByTestId('watch-text-page')).toBeTruthy();
    await screen.rerender(page({}, { inSight: false }));
    expect(screen.queryByTestId('watch-text-page')).toBeNull();
    await screen.rerender(page({}, { inSight: true }));
    expect(screen.queryByTestId('watch-text-page')).toBeNull();
  });

  it('a short one is no button at all once the phone knows that nothing is missing', async () => {
    await render(page({ caption: 'Rain in Tokyo' }));
    await tall(screen.getAllByText('Rain in Tokyo', { includeHiddenElements: true })[1], 22);
    expect(screen.getByText('Rain in Tokyo')).toBeTruthy();
    expect(screen.queryByText('Show more')).toBeNull();
    expect(screen.queryByRole('button', { name: /Rain in Tokyo/ })).toBeNull();
  });

  it('a short one of many lines can be opened too', async () => {
    const poem = 'Rain\nand\nneon\nand\nrain';
    await render(page({ caption: poem }));
    await tall(screen.getAllByText(poem, { includeHiddenElements: true })[1], 110);
    await fireEvent.press(screen.getByText('Show more'));
    expect(screen.getByTestId('watch-text-page')).toBeTruthy();
  });
});

describe('beside captions', () => {
  /** What the video hands on while its captions are on. */
  const captioned = (props: object = {}) => <>
    <WatchSlot id="video-1" part="cue"><Text>The rain has stopped.</Text></WatchSlot>
    <WatchSlot id="video-1" part="captions"><Text>Generated captions, not checked by a person</Text><Pressable accessibilityRole="button" accessibilityLabel="Hide timed captions"><Text>Captions on</Text></Pressable></WatchSlot>
    {page({}, props)}
  </>;
  /** The buttons of the captions, and those of the place below them. */
  const buttons = () => screen.getByTestId('watch-video-controls').parent!.parent!;

  it('the text can be opened at 375x667 too, also when the phone has just measured the higher words from before', async () => {
    await render(captioned());
    await measureText(900);
    await tall(screen.getByTestId('watch-words'), 383);
    await tall(buttons(), 90);
    expect(screen.getByText('The rain has stopped.')).toBeTruthy();
    expect(screen.getByText(NAME)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: /Show more/ }));
    expect(screen.getByTestId('watch-text-page')).toBeTruthy();
  });

  it('the name of the place waits before the text does, and both are back when the captions are off', async () => {
    mockWindow = { width: 360, height: 568, scale: 2, fontScale: 1 };
    await render(captioned({ barsEnd: 140 }));
    await measureText(900);
    await tall(buttons(), 90);
    expect(screen.queryByText(NAME)).toBeNull();
    expect(screen.getByText('Show more')).toBeTruthy();
    expect(screen.getByText('Ona Sample')).toBeTruthy();
    await screen.rerender(<>{null}{null}{page({}, { barsEnd: 140 })}</>);
    expect(screen.getByText(NAME)).toBeTruthy();
  });

  it('their buttons and those of the place do not touch', async () => {
    mockWindow = { width: 390, height: 844, scale: 2, fontScale: 1 };
    await render(captioned());
    expect(within(screen.getByTestId('watch-video-controls')).queryByRole('button', { name: 'Add to trip' })).toBeNull();
    expect(look(buttons()) as unknown).toMatchObject({ gap: 10 });
    expect(within(buttons()).getByRole('button', { name: 'Add to trip' })).toBeTruthy();
  });
});

describe('the name of a place', () => {
  it('stands whole below the bars at 375x667, in smaller print or on more lines', async () => {
    await render(page());
    await measureText(900);
    // What a phone of 375 measured: the captions' row and that of the place, "Navigate" on a line of its own.
    const name = screen.getByText(NAME), { fontSize, lineHeight } = look(name) as unknown as { fontSize: number; lineHeight: number };
    expect(name.props.numberOfLines).toBeGreaterThanOrEqual(2);
    expect(fontSize).toBeGreaterThanOrEqual(24);
    const rest = 23 + 39 + 43 + 44 + 3 * 10; // the city, the person, a line of the text with "Show more", a row of buttons
    expect(name.props.numberOfLines * lineHeight + rest).toBeLessThanOrEqual(667 - BARS_END - 120 + 1);
  });

  it('takes no more than there is where even that is too much, and is still said in full', async () => {
    mockWindow = { width: 320, height: 568, scale: 2, fontScale: 2 };
    await render(page());
    const name = screen.getByText(NAME), { lineHeight } = look(name) as unknown as { lineHeight: number };
    // Below it stand the name of the person with "Follow", "Show more" and a row of buttons, all of them twice as large. The bars end at 196.
    const rest = 40 + 1 + 36 + 41 + 44 + 3 * 10;
    expect(name.props.numberOfLines * lineHeight * 2 + rest).toBeLessThanOrEqual(568 - 196 - 112 + 1);
    for (const words of ['Ona Sample', 'Follow', 'Show more']) expect(screen.getByText(words)).toBeTruthy();
    expect(screen.getByRole('link', { name: `Go to ${NAME}` })).toBeTruthy();
  });

  it('nothing gives way in a window that is not measured yet', async () => {
    mockWindow = { width: 0, height: 0, scale: 2, fontScale: 1 };
    await render(page());
    for (const words of [NAME, 'Tokyo', 'Ona Sample', 'Show more']) expect(screen.getByText(words)).toBeTruthy();
  });

  it('gives way to what else floats there', async () => {
    const lines = async (barsEnd: number) => {
      const view = await render(page({}, { barsEnd })), name = screen.getByText(NAME), high = name.props.numberOfLines * (look(name) as unknown as { lineHeight: number }).lineHeight;
      await view.unmount();
      return high;
    };
    expect(await lines(290)).toBeLessThan(await lines(120));
  });
});

describe('with the text of the phone at twice its size', () => {
  beforeEach(() => { mockWindow = { width: 375, height: 667, scale: 2, fontScale: 2 }; });

  it.each([[375, 667, 257], [390, 844, 272]])('the title of a gem at %dx%d has the lines that its words need', async (width, height, column) => {
    mockWindow = { width, height, scale: 2, fontScale: 2 };
    for (const name of ['Paper Crane Market', NAME, 'Lantern Row behind the old Station']) {
      const view = await render(<PlaceTitle name={name} width={column} />), title = screen.getByText(name), size = (look(title) as unknown as { fontSize: number }).fontSize * 2;
      expect(title.props.numberOfLines).toBeGreaterThanOrEqual(linesOfName(name, size, column));
      expect(size).toBeGreaterThanOrEqual(24);
      await view.unmount();
    }
  });

  it('the name of the person keeps whole words, and the handle stands on a line of its own', async () => {
    mockWindow = { ...mockWindow, height: 844 };
    await render(page());
    const name = screen.getByText('Ona Sample'), handle = screen.getByText('@ona.sample');
    expect(name.props.numberOfLines).toBe(2);
    expect((look(name) as unknown as { fontSize: number }).fontSize).toBe(16);
    let row = handle.parent;
    while (row && look(row as never)?.gap === undefined) row = row.parent;
    expect(look(row as never)).toMatchObject({ flexDirection: 'column' });
    expect(within(row as never).getByText('Follow')).toBeTruthy();
  });

  it('a long word of a name is made to fit its line and not broken', async () => {
    await render(page({ creator: { id: 'c-1', displayName: 'Konstantinopoulou', username: 'kk', avatarUrl: null, isFollowing: false } }));
    const { fontSize } = look(screen.getByText('Konstantinopoulou')) as unknown as { fontSize: number };
    expect(fontSize).toBeLessThan(16);
    expect(fontSize * 2).toBeGreaterThanOrEqual(13);
  });
});

describe('what is measured', () => {
  const person = () => {
    let row = screen.getByText('Ona Sample').parent;
    while (row && !row.props.onLayout) row = row.parent;
    return row!;
  };
  const printOf = () => (look(screen.getByText('Ona Sample')) as unknown as { fontSize: number }).fontSize;

  it('the row of the person counts as high as it was drawn, whatever was expected of it', async () => {
    // At 320x568 with twice the text the row was drawn 40 higher than counted, and the name of the place lay under the bars.
    mockWindow = { width: 320, height: 568, scale: 2, fontScale: 2 };
    await render(page());
    await measureText(900);
    const lines = () => screen.getByText(NAME).props.numberOfLines * (look(screen.getByText(NAME)) as unknown as { lineHeight: number }).lineHeight * 2;
    await tall(person(), 77);
    const before = lines();
    expect(before + 77 + 41 + 44 + 3 * 10).toBeLessThanOrEqual(568 - 196 - 112 + 1);
    await tall(person(), 103);
    expect(before - lines()).toBeGreaterThanOrEqual(20);
    expect(screen.getByText('Ona Sample').props.numberOfLines).toBe(1);
  });

  it('a name with a single line there is made to fit it, and is not smaller than usual', async () => {
    mockWindow = { width: 320, height: 568, scale: 2, fontScale: 2 };
    await render(page());
    expect(screen.getByText('Ona Sample').props.numberOfLines).toBe(1);
    expect(printOf() * 2).toBeGreaterThanOrEqual(16);
    expect(printOf() * 2).toBeLessThan(32);
  });

  it('with another width of the column, or another text, the text is measured anew', async () => {
    mockWindow = { width: 390, height: 844, scale: 2, fontScale: 1 };
    const short = 'Rain in Tokyo tonight', unseen = (words: string) => screen.getAllByText(words, { includeHiddenElements: true }).filter(node => look(node).opacity as unknown === 0);
    await render(page({ caption: short }));
    await tall(screen.getByTestId('watch-words'), 300, 288);
    await tall(unseen(short)[0], 22);
    expect(unseen(short)).toHaveLength(0);
    expect(screen.queryByText('Show more')).toBeNull();
    // The first count of a video makes the rail wider: the text is higher now, and has to have its limit again.
    await tall(screen.getByTestId('watch-words'), 300, 120);
    expect(unseen(short)).toHaveLength(1);
    await tall(unseen(short)[0], 88);
    expect(screen.getByText('Show more')).toBeTruthy();
    // The person changes the words of the post.
    await screen.rerender(page({ caption: LONG }));
    expect(unseen(LONG)).toHaveLength(1);
    expect(screen.getByText('Show more')).toBeTruthy();
  });

  it('nothing in the column is wider than it: a long word stood under the buttons of the rail', async () => {
    mockWindow = { width: 390, height: 844, scale: 2, fontScale: 2 };
    await render(page());
    const upTo = (from: { parent: unknown } | null, found: (style: Record<string, unknown>) => boolean) => {
      let node = from as null | { parent: never; props: { style?: never } };
      while (node && !found((look(node as never) ?? {}) as Record<string, unknown>)) node = node.parent;
      return node && look(node as never) as unknown;
    };
    expect(upTo(screen.getByText(NAME) as never, style => style.alignSelf === 'flex-start' && style.gap === 3)).toMatchObject({ maxWidth: '100%' });
    expect(upTo(screen.getByText('@ona.sample') as never, style => style.flexShrink === 1 && style.maxWidth !== undefined)).toMatchObject({ maxWidth: '100%' });
  });
});

describe('the rail', () => {
  it('a count keeps the rail beside the words with large text', async () => {
    mockWindow = { width: 375, height: 667, scale: 2, fontScale: 2 };
    await render(page({ commentCount: 842, stampItCount: 731 }));
    for (const count of ['842', '731']) {
      const { fontSize } = look(within(screen.getByTestId('watch-action-rail')).getByText(count)) as unknown as { fontSize: number };
      expect(fontSize * 2).toBeGreaterThanOrEqual(13);
      expect(fontSize * 2).toBeLessThan(20);
    }
  });

  const RAIL = ['Stamp', 'Comment', 'Save', 'Share', 'More options'];
  const inRail = () => within(screen.getByTestId('watch-action-rail'));

  it.each([[320, 568, 0], [320, 568, 34], [360, 640, 0], [360, 640, 34], [375, 667, 0], [375, 667, 34], [390, 844, 0], [390, 844, 34]])('at %dx%d with %d for the finger: "Compass" is there once, and the rail ends below the bar', async (width, height, bottom) => {
    mockWindow = { width, height, scale: 2, fontScale: 1 }; mockBottom = bottom; mockFlags = { MEDIA_WATCH_CONTEXT_OVERLAY_ENABLED: true };
    await render(page());
    expect(screen.getAllByRole('button', { name: 'Ask Compass about this' })).toHaveLength(1);
    for (const label of RAIL) expect(inRail().getByRole('button', { name: label })).toBeTruthy();
    const led = !!inRail().queryByTestId('watch-context-compass'), send = !!inRail().queryByRole('button', { name: 'Send to a chat' });
    const buttons = send ? 6 : 5, content = buttons * 44 + (led ? 56 : 0), gaps = buttons - (led ? 0 : 1);
    // The phone measures it at the gap it has now, and gets the gap that fits.
    const before = (look(screen.getByTestId('watch-action-rail')) as unknown as { gap: number }).gap;
    await tall(screen.getByTestId('watch-action-rail'), content + gaps * before, 71);
    const { gap, marginBottom } = look(screen.getByTestId('watch-action-rail')) as unknown as { gap: number; marginBottom: number };
    expect(gap).toBeGreaterThanOrEqual(4);
    expect(height - footOf() - marginBottom - content - gaps * gap).toBeGreaterThanOrEqual(56 + 4 + 44 + 2); // where the mode selector ends
  });

  it('on the lowest screen with a notch and a bar for the finger "Share" stands with the buttons of the place too', async () => {
    mockWindow = { width: 320, height: 568, scale: 2, fontScale: 1 }; mockTop = 47; mockBottom = 34;
    await render(page());
    expect(inRail().queryByRole('button', { name: 'Share' })).toBeNull();
    expect(inRail().getAllByRole('button')).toHaveLength(4);
    // Round and without its word: with it "Trip" stood out of sight, and nothing said that the row goes on.
    const share = within(screen.getByTestId('watch-video-controls')).getByRole('button', { name: 'Share' });
    expect(within(share).queryByText('Share')).toBeNull();
    expect(look(share) as unknown).toMatchObject({ width: 44, minHeight: 44 });
    await fireEvent.press(share);
    expect((mockSheet.mock.calls.at(-1)![0] as { visible: boolean }).visible).toBe(true);
  });

  it('"Compass" goes to the buttons of the place at 320x568, and asks there', async () => {
    mockWindow = { width: 320, height: 568, scale: 2, fontScale: 1 }; mockFlags = { MEDIA_WATCH_CONTEXT_OVERLAY_ENABLED: true };
    await render(page());
    expect(inRail().queryByTestId('watch-context-compass')).toBeNull();
    const row = within(screen.getByTestId('watch-video-controls'));
    await fireEvent.press(row.getByRole('button', { name: 'Ask Compass about this' }));
    const { router } = jest.requireMock('expo-router');
    expect(router.push).toHaveBeenCalledWith(expect.objectContaining({ pathname: '/(tabs)/ai', params: expect.objectContaining({ mediaId: 'video-1' }) }));
    expect(row.getByRole('button', { name: 'Add to trip' })).toBeTruthy();
  });

  it('an open sheet of the events stays when the buttons change from two rows to one', async () => {
    mockWindow = { width: 375, height: 667, scale: 2, fontScale: 1 };
    const view = await render(page());
    await fireEvent.press(screen.getByRole('button', { name: 'Add to event' }));
    expect(mockEvents.mock.calls.length).toBe(1);
    // On the lowest screens both rows are one.
    mockWindow = { width: 375, height: 568, scale: 2, fontScale: 1 };
    await view.rerender(page());
    expect(screen.getByTestId('events-sheet')).toBeTruthy();
    expect(mockEvents.mock.calls.length).toBe(1);
  });

  it('where one button shares, it opens the sheet that has every way to do it, and each is counted as what it was', async () => {
    mockWindow = { width: 320, height: 568, scale: 2, fontScale: 1 }; mockBottom = 34; mockFlags = { MEDIA_WATCH_CONTEXT_OVERLAY_ENABLED: true };
    await render(page());
    expect(screen.queryByRole('button', { name: 'Send to a chat' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Share' }));
    const sheet = mockSheet.mock.calls.at(-1)![0] as { visible: boolean; onShareSuccess: (target: string) => void };
    expect(sheet.visible).toBe(true);
    await act(async () => { sheet.onShareSuccess('copy_link'); sheet.onShareSuccess('dm'); });
    expect(mockShared.mock.calls).toEqual([['video-1', 'native'], ['video-1', 'telegraph']]);
  });
});
