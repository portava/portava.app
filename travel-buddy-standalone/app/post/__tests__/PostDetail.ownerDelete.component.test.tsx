/**
 * Post detail — the owner can delete their post here.
 *
 * The owner's menu had Edit but no Delete, while the edit screen tells them to
 * "delete this post and create a new one" to change its media. Delete now sits
 * in the owner's overflow menu: it asks first, says so when the delete fails
 * (and stays put), and goes back once the server has deleted the post.
 *
 * TWO PRESSES in this file (renderer press budget, see
 * .agents/memory/rntl-react19-renderer-budget.md): open the menu, tap Delete.
 * The confirm dialog's buttons are driven through the Alert spy.
 *
 * Run with: pnpm test:component
 */

import React from 'react';
import { Alert } from 'react-native';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react-native';

// ── Module mocks ──────────────────────────────────────────────────────────────

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// Mock expo-router so useLocalSearchParams returns a predictable id.
// NOTE: deliver the native iOS dismissal event before starting an action from the overflow sheet.
jest.mock('react-native', () => require('../../../src/__fixtures__/modalDismissal.ts').withModalDismissal(jest.requireActual('react-native')));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => ({ id: 'post-abc' }),
  useFocusEffect: (fn: () => void) => require('react').useEffect(fn,[fn]),
  router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true },
}));

jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
import { seedObservedOwnerSession, disposeObservedOwnerSession, observedOwnerSession, emitObservedAuthEvent } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { AppState } from 'react-native';
beforeEach(() => {
  setDiscoveryViewerFromSession('user-1');
  seedObservedOwnerSession('user-1','login');
  jest.clearAllMocks();
  mockDeletePost.mockReset();
  mockGetPostById.mockReset().mockResolvedValue({ok:true,data:OWN_POST});
});
afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  jest.restoreAllMocks();
});

// Mock SessionContext — the screen only needs userId.
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: 'user-1', isAuthed: true }),
}));

// Mock the posts service — tests control the resolved PostRow.
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/posts', () => ({
  getPostById: jest.fn(),
}));

// Mock nav-bar collapse — NavBarFiller and the scroll handler aren't relevant
// to media-rendering behaviour.
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  NavBarFiller: () => null,
  useNavBarScrollHandler: () => () => undefined,
}));

// Mock CommentsSection — not under test.
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/CommentsSheet', () => ({
  CommentsSection: () => null,
}));

// Mock ReportPostSheet — not under test.
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ReportPostSheet', () => ({
  ReportPostSheet: () => null,
}));

// Mock ScreenHeader — not under test.
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ScreenHeader', () => ({
  ScreenHeader: () => null,
}));

// Mock KeyboardSafeScrollView — not under test.
jest.mock('../../../src/components/ui/KeyboardSafeView', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    KeyboardSafeScrollView: ({ children }: { children: React.ReactNode }) => (
      <View>{children}</View>
    ),
  };
});

// Mock commentCountStore — no side-effects needed.
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/lib/commentCountStore', () => ({
  emitCommentCount: jest.fn(),
}));

// Mock expo-av so Video doesn't try to load native modules.
jest.mock('expo-av', () => {
  const React = require('react');
  const { View } = require('react-native');
  const Video = React.forwardRef(({ testID, ...rest }: any, ref: any) => {
    React.useImperativeHandle(ref, () => ({
      playAsync: jest.fn(),
      pauseAsync: jest.fn(),
      setStatusAsync: jest.fn(),
    }));
    return <View testID={testID ?? 'mock-video'} {...rest} />;
  });
  Video.displayName = 'Video';
  return {
    Video,
    ResizeMode: { COVER: 'cover', CONTAIN: 'contain' },
  };
});

// Mock SharedVideoPlayer with a stable testID so we can assert its presence /
// absence without relying on expo-av internals.
jest.mock('../../../src/components/ui/SharedVideoPlayer', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    SharedVideoPlayer: (props: any) => (
      <View testID="shared-video-player" accessibilityLabel="Play video" />
    ),
  };
});

// Mock MediaStampOverlay with a stable testID for absence assertions.
jest.mock('../../../src/components/StampOverlayBadge', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    MediaStampOverlay: () => <View testID="stamp-overlay" />,
  };
});

// NOTE: intentional stub — the delete call is the seam under test.
jest.mock('../../../src/services/postEngagement', () => ({
  deletePost: jest.fn(),
}));

// ── Imports (after mocks) ─────────────────────────────────────────────────────

import { router } from 'expo-router';
import { getPostById } from '../../../src/services/posts';
import { deletePost } from '../../../src/services/postEngagement';
import PostDetail from '../[id]';

const mockGetPostById = getPostById as jest.Mock;
const mockDeletePost = deletePost as jest.Mock;

const OWN_POST = {
  id: 'post-abc', authorId: 'user-1', tripId: null, content: 'A great trip!',
  mediaUrls: [], media: [], visibility: 'public', status: 'published',
  createdAt: '2025-01-01T12:00:00.000Z', updatedAt: '2025-01-01T12:00:00.000Z',
  locationName: null, locationCity: null, locationCountry: null,
  author: { id: 'user-1', name: 'Alice', handle: 'alice', avatarUrl: null },
  likeCount: 0, commentCount: 0, shareCount: 0, likedByMe: false, savedByMe: false, saveCount: 0,
  canLike: true, canComment: true, canShare: true, filterId: 'none', filterIntensity: 0,
  tags: [], hashtagUsages: [],
};

jest.setTimeout(20000);

it('owner: Delete asks first, reports a failed delete, and goes back after a delete', async () => {
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockGetPostById.mockResolvedValue({ ok: true, data: OWN_POST });

  await render(<PostDetail />);
  await waitFor(() => expect(screen.getByLabelText('More options')).toBeTruthy());
  await fireEvent.press(screen.getByLabelText('More options'));
  await fireEvent.press(await screen.findByTestId('overflow-delete-post'));

  // The confirm waits out the sheet's dismissal.
  await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('Delete post?', 'This cannot be undone.', expect.any(Array)), { timeout: 2000 });
  expect(mockDeletePost).not.toHaveBeenCalled();
  const buttons = alertSpy.mock.calls[0]![2] as Array<{ text: string; onPress?: () => Promise<void> }>;
  const confirm = buttons.find((b) => b.text === 'Delete')!;

  mockDeletePost.mockResolvedValueOnce(false);
  await act(async () => { await confirm.onPress!(); });
  expect(mockDeletePost).toHaveBeenCalledWith('post-abc');
  expect(alertSpy).toHaveBeenLastCalledWith('There was a problem', 'Could not delete post. Please try again.');
  expect(router.back).not.toHaveBeenCalled();

  mockDeletePost.mockResolvedValueOnce(true);
  await act(async () => { await confirm.onPress!(); });
  expect(router.back).toHaveBeenCalledTimes(1);
  alertSpy.mockRestore();
});

it('keeps the author and individual actions reachable through the keyboard dismissal area', async () => {
  await render(<PostDetail />);
  await screen.findByLabelText('More options');
  const author = screen.getByRole('button', {name:/Alice/i});
  for (let parent = author.parent; parent; parent = parent.parent) {
    expect(parent.props.accessible).not.toBe(true);
  }
  await fireEvent.press(screen.getByLabelText('More options'));
  for (const name of ['Edit post','Share post','Delete post','Close post options']) {
    expect(screen.getByRole('button', {name})).toBeTruthy();
  }
  await fireEvent.press(screen.getByRole('button',{name:'Close post options'}));
  expect(screen.queryByTestId('overflow-delete-post')).toBeNull();
  expect(mockDeletePost).not.toHaveBeenCalled();
});

it('offers a retry after a failed read and clears retired content before rechecking on return', async () => {
  const listeners = new Set<(value:'active'|'background') => void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((type, callback) => {
    if (type === 'change') listeners.add(callback);
    return { remove: () => { listeners.delete(callback); } };
  });
  const sendState = async (value:'active'|'background') => {
    await act(async () => { for (const callback of [...listeners]) callback(value); });
  };
  mockGetPostById.mockRejectedValueOnce(new Error('offline'));
  await render(<PostDetail />);
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this post.');
  await fireEvent.press(screen.getByRole('button',{name:'Try Again'}));
  await screen.findByLabelText('More options');
  expect(mockGetPostById).toHaveBeenCalledTimes(2);
  await sendState('background');
  expect(screen.queryByLabelText('More options')).toBeNull();
  mockGetPostById.mockResolvedValueOnce({ok:false,errorKind:'not_found',data:null});
  await sendState('active');
  expect(await screen.findByRole('alert')).toHaveTextContent('Post not found.');
  expect(screen.queryByLabelText('More options')).toBeNull();
  expect(mockGetPostById).toHaveBeenCalledTimes(3);
});

async function openConfirmation() {
  const spy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const view = await render(<PostDetail />);
  await fireEvent.press(await screen.findByLabelText('More options'));
  await fireEvent.press(await screen.findByTestId('overflow-delete-post'));
  await waitFor(() => expect(spy).toHaveBeenCalledWith('Delete post?',expect.any(String),expect.any(Array)), {timeout:2000});
  const buttons = spy.mock.calls[0]![2] as Array<{ text:string; onPress?: () => Promise<void> }>;
  return { confirm: buttons.find(b => b.text==='Delete')!.onPress!, view, spy };
}

it('an old system confirmation cannot delete after the same person signs back in', async () => {
  const {confirm} = await openConfirmation();
  await act(async () => {
    emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('user-1','different-login'));
    await confirm();
  });
  expect(mockDeletePost).not.toHaveBeenCalled();
  expect(router.back).not.toHaveBeenCalled();
});

it('a double press submits once and an old acknowledgement cannot close another screen', async () => {
  let resolve!: (ok:boolean) => void;
  const result = new Promise<boolean>(done => { resolve = done; });
  mockDeletePost.mockReturnValue(result);
  const {confirm,view,spy} = await openConfirmation();
  let first!: Promise<void>;
  let second!: Promise<void>;
  await act(async () => { first=confirm(); second=confirm(); });
  await view.unmount();
  await act(async () => { resolve(true); await Promise.all([first,second]); });
  expect(mockDeletePost).toHaveBeenCalledTimes(1);
  expect(router.back).not.toHaveBeenCalled();
  expect(spy).toHaveBeenCalledTimes(1);
});

it('owner: opens image understanding from the post media menu', async () => {
  mockGetPostById.mockResolvedValue({ ok: true, data: { ...OWN_POST, media: [
    { id: '55555555-5555-4555-8555-555555555555', media_type: 'image', url: 'https://media.example.test/photo.jpg' },
  ] } });
  await render(<PostDetail />);
  await fireEvent.press(await screen.findByLabelText('More options'));
  await fireEvent.press(await screen.findByTestId('overflow-image-understanding'));
  await waitFor(() => expect(screen.getByText('Image understanding')).toBeTruthy());
});

it('another author: does not expose image understanding consent', async () => {
  mockGetPostById.mockResolvedValue({ ok: true, data: { ...OWN_POST, authorId: 'user-2', author: { ...OWN_POST.author, id: 'user-2' }, media: [
    { id: '55555555-5555-4555-8555-555555555555', media_type: 'image', url: 'https://media.example.test/photo.jpg' },
  ] } });
  await render(<PostDetail />);
  await fireEvent.press(await screen.findByLabelText('More options'));
  expect(screen.queryByTestId('overflow-image-understanding')).toBeNull();
});

it("tells its author that a moderator took the post down, and leads to the appeal; nobody else reads that", async () => {
  const line = 'A moderator took this post down. Only you can see it.', somebody = { ...OWN_POST, authorId: 'user-2', author: { ...OWN_POST.author, id: 'user-2' } };
  for (const [post, says] of [[OWN_POST, false], [{ ...OWN_POST, postStatus: 'pending_delay' }, false], [{ ...somebody, postStatus: 'private' }, false], [{ ...OWN_POST, postStatus: 'private' }, true]] as const) {
    mockGetPostById.mockResolvedValue({ ok: true, data: post });
    const view = await render(<PostDetail />);
    await screen.findByLabelText('More options');
    expect(!!screen.queryByText(line)).toBe(says);
    if (!says) await view.unmount();
  }
  await fireEvent.press(screen.getByRole('link', { name: 'Appeal this decision' }));
  expect(router.push).toHaveBeenCalledWith('/appeals?targetType=post&targetId=post-abc');
});

it('remembers a signed-out post for sign-in and clears that destination after a successful read', async () => {
  const { getPostAuthRedirect } = require('../../../src/lib/postAuthRedirect.ts');
  mockGetPostById.mockResolvedValueOnce({ ok: false, errorKind: 'unauthenticated', data: null });
  const detail = await render(<PostDetail />);
  await fireEvent.press(await screen.findByText('Sign In'));
  expect(router.replace).toHaveBeenCalledWith('/(auth)/sign-in');
  expect(getPostAuthRedirect()).toBe('/post/post-abc');
  await detail.unmount();
  await render(<PostDetail />);
  await screen.findByLabelText('More options');
  expect(getPostAuthRedirect()).toBeNull();
});
