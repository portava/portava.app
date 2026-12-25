/**
 * The full-screen viewer when a post cannot be read, and when a photo is opened by its id alone.
 *
 * Without a list from the Grid (a link, the media search, the timeline) the viewer knows only an id.
 * It then waited for ever after a failed read. It also waited for ever over a photo that was read,
 * because it had put the item down as a video and a photo has no video address.
 *
 *   U1  a failed read says so, and "Try again" reads once more and shows the picture
 *   U2  a post that is gone says so, and offers no retry
 *   U3  a photo opened by its id is drawn, with no spinner over it and no sound button
 *   U4  CONTROL: while the read is still under way there is a spinner and no message
 *   U5  a photo from the Grid stays on screen when its post cannot be read
 *   U6  the share button says so in the language of the person who shares, and opens the share sheet
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Share } from 'react-native';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react-native';
import { speaking } from '../../../src/i18n/testing/speaking.ts';

// NOTE: intentional exhaustive stub — insets are not under test.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => ({ id: 'm-1' }),
}));
// NOTE: intentional exhaustive stub — the viewer only reads userId.
jest.mock('../../../src/context/SessionContext.tsx', () => ({ useSession: () => ({ userId: 'viewer-1', isAuthed: true }) }));
// NOTE: intentional exhaustive stub — every flag off.
jest.mock('../../../src/context/FeatureFlagsContext.tsx', () => ({ useFeatureFlags: () => ({ isEnabled: () => false }) }));
// NOTE: intentional exhaustive stub — each case sets the answers of the one read.
const mockRead = jest.fn();
jest.mock('../../../src/services/mediaFeed.ts', () => ({ fetchMediaFeedItemById: (id: string) => mockRead(id) }));
// NOTE: intentional exhaustive stub — saving is not under test.
jest.mock('../../../src/hooks/useMediaSave.ts', () => ({ useMediaSave: () => ({ seed: () => {}, toggleSave: () => {}, isSaved: () => false, savedSet: {} }) }));
// NOTE: intentional exhaustive stub — share analytics not under test.
jest.mock('../../../src/services/mediaInteractions.ts', () => ({ recordMediaShare: async () => {} }));
// NOTE: intentional exhaustive stub — the rail's Stamp has its own suite.
jest.mock('../../../src/components/stamps/StampButton.tsx', () => ({ StampButton: () => null }));
// NOTE: intentional exhaustive stub — the comment sheet is closed here.
jest.mock('../../../src/components/media/MediaCommentSheet.tsx', () => ({ MediaCommentSheet: () => null }));
// NOTE: intentional exhaustive stub — the World shell's action rail is off.
jest.mock('../../../src/features/media/components/MediaActionRail.tsx', () => ({ MediaActionRail: () => null }));
// NOTE: intentional exhaustive stub — an image is a marker that carries its address.
jest.mock('../../../src/components/CachedImage', () => {
  const { View } = require('react-native');
  return { CachedImage: (props: any) => <View testID="mv-image" accessibilityHint={props?.source?.uri} /> };
});
// NOTE: intentional exhaustive stub — the quick-action chips are not under test.
jest.mock('../../../src/components/PlaceQuickActions.tsx', () => ({ PlaceQuickActions: () => null }));
// NOTE: intentional exhaustive stub — the player is a marker.
jest.mock('expo-av', () => {
  const R = require('react');
  const { View } = require('react-native');
  return { Video: R.forwardRef((_props: unknown, _ref: unknown) => <View testID="mv-video" />), ResizeMode: { COVER: 'cover', CONTAIN: 'contain' } };
});
// NOTE: intentional exhaustive stub — the scrim is decoration.
jest.mock('expo-linear-gradient', () => {
  const { View } = require('react-native');
  return { LinearGradient: (props: object) => <View {...props} /> };
});

// NOTE: intentional exhaustive stub — the share sheet has its own suite; here it says which post it was opened with.
jest.mock('../../../src/components/ShareSheet.tsx', () => {
  const { Text } = require('react-native');
  return { ShareSheet: ({ visible, postId }: { visible: boolean; postId: string }) => (visible ? <Text>{`sharing ${postId}`}</Text> : null) };
});

import MediaViewer from '../[id].tsx';
import { setViewerContext, clearViewerContext } from '../../../src/lib/viewerContext.ts';

const PICTURE = 'https://media.example.test/post-media/u/photo.jpg';
const photo = (id: string) => ({
  ok: true,
  data: {
    id, videoUrl: '', posterUrl: PICTURE, caption: 'A caption.',
    creator: { id: 'creator-1', username: 'maya.okafor', displayName: 'Maya Okafor', avatarUrl: null }, place: null,
    likeCount: 1, commentCount: 1, saveCount: 1, likedByMe: false, savedByMe: false, stampItCount: 0,
  },
});
const FAILED = 'This could not be loaded.';
const GONE = 'This is not available.';
const spinning = () => JSON.stringify(screen.toJSON()).includes('ActivityIndicator');
const pictures = () => screen.queryAllByTestId('mv-image').map((i) => i.props.accessibilityHint);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

beforeEach(() => { mockRead.mockReset(); });
afterEach(() => { clearViewerContext(); });

describe('MediaViewer — a post that cannot be read, a photo opened by its id', () => {
  it.each([
    ['an answer that failed', () => mockRead.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network', message: 'x' })],
    ['a read that throws', () => mockRead.mockRejectedValueOnce(new Error('offline'))],
  ])('U1 says so after %s, and shows the picture once a retry worked', async (_how, fail) => {
    fail();
    mockRead.mockImplementation(async (id: string) => photo(id));
    await render(<MediaViewer />);
    await screen.findByText(FAILED);
    expect(spinning()).toBe(false);

    await fireEvent.press(screen.getByText('Try again'));
    await waitFor(() => expect(pictures()).toContain(PICTURE));
    expect(screen.queryByText(FAILED)).toBeNull();
    expect(mockRead.mock.calls).toEqual([['m-1'], ['m-1']]);
  });

  it('the share button opens the sheet for the post on screen', async () => {
    mockRead.mockImplementation(async (id: string) => photo(id));
    await render(<MediaViewer />);
    await waitFor(() => expect(pictures()).toContain(PICTURE));
    expect(screen.queryByText('sharing m-1')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Share this media'));
    expect(screen.getByText('sharing m-1')).toBeTruthy();
  });

  it('U2 a post that is gone says so, with nothing to try again', async () => {
    mockRead.mockResolvedValue({ ok: false, data: null, errorKind: 'not_found', message: 'Not found' });
    await render(<MediaViewer />);
    await screen.findByText(GONE);
    expect(screen.queryByText('Try again')).toBeNull();
    expect(spinning()).toBe(false);
  });

  it('U3 a photo opened by its id is drawn, with no spinner over it and no sound button', async () => {
    mockRead.mockImplementation(async (id: string) => photo(id));
    await render(<MediaViewer />);
    await waitFor(() => expect(pictures()).toContain(PICTURE));
    expect(spinning()).toBe(false);
    expect(screen.queryByTestId('mv-video')).toBeNull();
    expect(screen.queryByLabelText(/^(Mute|Unmute)$/)).toBeNull();
    expect(screen.queryByTestId('mv-unread')).toBeNull();
  });

  it('U4 CONTROL: a read that is still under way shows a spinner and no message', async () => {
    mockRead.mockReturnValue(new Promise(() => {}));
    await render(<MediaViewer />);
    await settle();
    expect(spinning()).toBe(true);
    expect(screen.queryByTestId('mv-unread')).toBeNull();
  });

  it('U5 a photo from the Grid stays on screen when its post cannot be read', async () => {
    mockRead.mockResolvedValue({ ok: false, data: null, errorKind: 'server', message: 'x' });
    setViewerContext([{ id: 'm-1', posterUrl: null, thumbnailUrl: PICTURE, mediaType: 'image' as const }], 'm-1');
    await render(<MediaViewer />);
    await settle();
    expect(pictures()).toContain(PICTURE);
    expect(screen.queryByTestId('mv-unread')).toBeNull();
    expect(spinning()).toBe(false);
  });

  it.each([['en', 'Share this media'], ['vi', 'Chia sẻ ảnh hoặc video này'], ['ar', 'مشاركة هذه الوسائط']] as const)('U6 the share button is named in the language of the app, and only the sheet sends something (%s)', async (locale, name) => {
    const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
    mockRead.mockImplementation(async (id: string) => photo(id));
    await speaking(locale, async () => { await render(<MediaViewer />); await fireEvent.press(await screen.findByLabelText(name)); });
    expect(screen.getByText('sharing m-1')).toBeTruthy();
    expect(share).not.toHaveBeenCalled(); // its words, and their language, are tested with the sheet (ShareSheet.nativeDismiss)
    share.mockRestore();
  });
});
