/** Share in Watch hands out the link of a post only after a fresh check of who may see it, as the share sheet of the app does. */
import React from 'react';
import { Alert, Share, View } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { WatchItemOverlay } from '../WatchItemOverlay.tsx';
import type { MediaFeedItem } from '../../../types/media.ts';

// NOTE: intentionally exhaustive stubs — navigation, insets, the gradient and following are not part of a share.
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn(), replace: jest.fn() } }));
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
jest.mock('../../../hooks/useFollow', () => ({ useFollow: () => ({ isFollowing: false, loading: false, toggling: false, toggle: jest.fn() }) }));
const mockCheck = jest.fn();
jest.mock('../../../services/posts.ts', () => ({
  ...jest.requireActual('../../../services/posts.ts'), capturePostShare: () => ({ check: mockCheck, isCurrent: () => true }),
}));
const mockRecord = jest.fn(async (..._args: unknown[]) => ({ ok: true }));
jest.mock('../../../services/mediaInteractions.ts', () => ({
  ...jest.requireActual('../../../services/mediaInteractions.ts'), recordMediaShare: (...args: unknown[]) => mockRecord(...args),
}));

const item = {
  id: 'item-1', videoUrl: 'https://example.com/video.mp4', posterUrl: null, duration: null,
  creator: { id: 'user-1', displayName: 'Jane Doe', username: 'janedoe', avatarUrl: null, isFollowing: false },
  caption: 'Hello world!', hashtags: [], place: null, linkedEntity: null, audioLabel: null, likeCount: 0, commentCount: 0, saveCount: 0, likedByMe: false, savedByMe: false,
} as MediaFeedItem;
let share: jest.SpyInstance, said: jest.SpyInstance;
beforeEach(() => {
  mockCheck.mockReset(); mockRecord.mockClear();
  share = jest.spyOn(Share, 'share').mockResolvedValue({ action: Share.sharedAction });
  said = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => { share.mockRestore(); said.mockRestore(); });
const draw = () => render(<WatchItemOverlay item={item} currentUserId="other" isSaved={false} onComment={jest.fn()} onSave={jest.fn()} onMore={jest.fn()}
    stampGroupRef={React.createRef<View>()} stampVisualIsStamped={false} stampVisualCount={0} stampButtonStyle={{}} onStampPress={jest.fn()} />);
const pressShare = async () => {
  await draw();
  await fireEvent.press(screen.getByRole('button', { name: 'Share' }));
};

it('a post that may no longer be shared gives no link, is not counted, and the person is told', async () => {
  mockCheck.mockResolvedValue(false);
  await pressShare();
  expect(share).not.toHaveBeenCalled();
  expect(mockRecord).not.toHaveBeenCalled();
  expect(said.mock.calls.map(([title]) => title)).toEqual(['Sharing unavailable']);
});

it('one that may be shared goes out with its caption and is counted once', async () => {
  mockCheck.mockResolvedValue(true);
  await pressShare();
  expect(share.mock.calls).toEqual([[{ message: 'Hello world!', url: expect.stringMatching(/^https:.+\/posts\/item-1$/) }]]);
  expect(mockRecord.mock.calls).toEqual([['item-1', 'native']]);
});

it('a dismissed share sheet is not counted', async () => {
  mockCheck.mockResolvedValue(true);
  share.mockResolvedValue({ action: Share.dismissedAction });
  await pressShare();
  expect(mockRecord).not.toHaveBeenCalled();
});

it('Share says that it is busy during the check, keeps its name, and a further press costs nothing', async () => {
  let answer!: (may: boolean) => void;
  mockCheck.mockReturnValueOnce(new Promise((r) => { answer = r; })).mockResolvedValue(false);
  await draw();
  const button = () => screen.getByRole('button', { name: 'Share' });
  const press = () => act(async () => { void fireEvent.press(button()); }); // not waiting for the answer
  await press();
  expect(button()).toBeBusy();
  expect(button()).toBeEnabled();
  expect(JSON.stringify(screen.toJSON()).match(/ActivityIndicator/g)).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Save' })).not.toBeBusy();
  await press();
  expect(mockCheck).toHaveBeenCalledTimes(1);
  await act(async () => { answer(true); });
  expect(share).toHaveBeenCalledTimes(1);
  expect(mockRecord).toHaveBeenCalledTimes(1);
  expect(said).not.toHaveBeenCalled();
  expect(button()).not.toBeBusy();
  expect(JSON.stringify(screen.toJSON())).not.toContain('ActivityIndicator');
});
