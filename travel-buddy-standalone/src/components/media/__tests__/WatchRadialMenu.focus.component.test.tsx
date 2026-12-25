import React from 'react';
import { AccessibilityInfo, Platform, Share } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { moveAccessibilityFocusTo } from '../../../platform/input-assistance/components/a11yFocus.ts';
import { WatchRadialMenu } from '../WatchRadialMenu.tsx';
import { WatchFeedList } from '../WatchFeedList.tsx';
import { speaking } from '../../../i18n/testing/speaking.ts';
import type { MediaFeedItem } from '../../../types/media.ts';

// NOTE: replace only the native focus bridge. The feed, its video control and the menu stay real.
jest.mock('../../../platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../../platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: (...args: unknown[]) => mockPush(...args) },
  useFocusEffect: () => {},
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('../WatchItemOverlay.tsx', () => ({
  ...jest.requireActual('../WatchItemOverlay.tsx'),
  WatchItemOverlay: () => null,
}));
// NOTE: intentional stub — the share sheet has its own suite; here it says which post it was opened with.
jest.mock('../../ShareSheet.tsx', () => {
  const { Text } = require('react-native');
  return { ShareSheet: ({ visible, postId }: { visible: boolean; postId: string }) => (visible ? <Text>{`sharing ${postId}`}</Text> : null) };
});

const item: MediaFeedItem = {
  id: 'focus-cell', videoUrl: 'https://example.com/focus.mp4', posterUrl: null, duration: null,
  creator: { id: 'creator', displayName: 'Test', username: 'test', avatarUrl: null },
  caption: '', hashtags: [], place: null, linkedEntity: null, audioLabel: null,
  likeCount: 0, commentCount: 0, saveCount: 0, likedByMe: false, savedByMe: false,
};
const feed = (activeIndex = 0, caption = '') => <WatchFeedList items={[{ ...item, caption }]} activeIndex={activeIndex} savedSet={{}}
  onActiveIndexChange={jest.fn()} onEndReached={jest.fn()} onComment={jest.fn()} onSave={jest.fn()} onMore={jest.fn()} />;
const native = Platform.OS;
const button = (name: string) => screen.getByRole('button', { name });
const settle = () => act(async () => { jest.advanceTimersByTime(500); });

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
});
afterEach(async () => { await cleanup(); jest.restoreAllMocks(); jest.useRealTimers(); Platform.OS = native; });

async function openMenu() {
  await fireEvent(screen.getByRole('button', { name: /^(Play|Pause) video$/ }), 'accessibilityAction',
    { nativeEvent: { actionName: 'showMenu' } });
  expect(button('Close menu')).toBeTruthy();
}

describe.each(['ios', 'android'] as const)('Watch quick menu on %s', os => {
  it.each(['close button', 'screen reader escape'])('returns focus to the video control after the %s', async exit => {
    Platform.OS = os;
    await render(feed());
    await openMenu();
    if (exit === 'close button') await fireEvent.press(button('Close menu'));
    else await fireEvent(screen.getByTestId('watch-radial-menu'), 'accessibilityEscape');
    await settle();
    expect(screen.queryByRole('button', { name: 'Close menu' })).toBeNull();
    expect(moveAccessibilityFocusTo).toHaveBeenCalledTimes(1);
    expect((moveAccessibilityFocusTo as jest.Mock).mock.calls[0][0]).toBeTruthy();
    expect((moveAccessibilityFocusTo as jest.Mock).mock.calls[0][0].props.accessibilityLabel).toMatch(/video$/);
  });

  it('leaves focus to the destination after an action', async () => {
    Platform.OS = os;
    await render(feed());
    await openMenu();
    await fireEvent.press(button('Find here'));
    await settle();
    expect(mockPush).toHaveBeenCalledTimes(1);
    expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
  });

  it('does not pull focus back to a video the traveler has left', async () => {
    Platform.OS = os;
    const view = await render(feed());
    await openMenu();
    await fireEvent.press(button('Close menu'));
    await view.rerender(feed(-1));
    await settle();
    expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
  });
});

// Its words, in the language of the app, are tested with the sheet (ShareSheet.nativeDismiss).
it.each([
  ['en', ''], ['en', 'Sunset'],
  ['vi', ''], ['vi', 'Sunset'],
  ['ar', ''], ['ar', 'Sunset'],
] as const)('Telegraph opens the share sheet for this post and sends nothing by itself (%s, caption "%s")', async (locale, caption) => {
  const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
  await render(feed(0, caption));
  await openMenu();
  await speaking(locale, async () => { await fireEvent.press(button('Telegraph')); await settle(); });
  expect(screen.getByText('sharing focus-cell')).toBeTruthy();
  expect(share).not.toHaveBeenCalled();
});

it('runs one action when it is activated again while the menu is closing', async () => {
  const save = jest.fn(), trip = jest.fn(), close = jest.fn();
  await render(<WatchRadialMenu visible onDismiss={close} onSaveGem={save} onAddToTrip={trip}
    onShareTelegraph={jest.fn()} onFindHere={jest.fn()} />);
  await fireEvent.press(button('Save Gem'));
  await fireEvent.press(button('Save Gem'));
  await fireEvent.press(button('Add to Trip'));
  await fireEvent.press(button('Close menu'));
  await settle();
  expect(save).toHaveBeenCalledTimes(1);
  expect(trip).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

it('accepts an action again after the menu is reopened', async () => {
  const save = jest.fn();
  const menu = (visible: boolean) => <WatchRadialMenu visible={visible} onDismiss={jest.fn()} onSaveGem={save}
    onAddToTrip={jest.fn()} onShareTelegraph={jest.fn()} onFindHere={jest.fn()} />;
  const view = await render(menu(true));
  await fireEvent.press(button('Save Gem'));
  await settle();
  await view.rerender(menu(false));
  await view.rerender(menu(true));
  await fireEvent.press(button('Save Gem'));
  expect(save).toHaveBeenCalledTimes(2);
});
