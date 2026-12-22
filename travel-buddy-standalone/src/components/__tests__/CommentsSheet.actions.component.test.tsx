/**
 * CommentsSheet / CommentsSection — like, edit and delete name the intended
 * comment or reply; close and cancellation never post or delete.
 *
 * Accessibility inventory: A11Y-12 (header close had no name) and A11Y-13
 * (comment like, comment delete, reply like, reply edit and reply delete were
 * icon-only and unnamed). Mounts the real sheet and inline section with
 * synthetic comments; every service is a local spy and nothing is sent.
 *
 * The two send buttons and the "Cancel reply" control are already named; the
 * existing CommentsSection.editSave suite covers them and must stay green.
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react-native';
import { expectSeparateAction } from '../../__fixtures__/accessibilityGroup.ts';
import { CommentsSection, CommentsSheet } from '../CommentsSheet.tsx';
import {
  addComment,
  addReply,
  deleteComment,
  editComment,
  likeComment,
  unlikeComment,
} from '../../services/postEngagement.ts';
import { blockUser } from '../../services/blocks.ts';

const mockReadComments = jest.fn();
const mockReadReplies = jest.fn();
const mockOwner = { ownerId: 'synthetic-viewer', sessionId: 'session', isCurrent: () => true, invalidate: () => {} };
jest.mock('../../services/messagingOwnerRequest.ts', () => ({ ...jest.requireActual('../../services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => mockOwner }));
jest.mock('../../platform/input-assistance/hooks/useInputAccountEpoch.ts', () => ({ ...jest.requireActual('../../platform/input-assistance/hooks/useInputAccountEpoch.ts'), useInputAccountEpoch: () => 0 }));
jest.mock('../../hooks/useCommentTyping.ts', () => ({ ...jest.requireActual('../../hooks/useCommentTyping.ts'), useCommentTyping: () => 0 }));
jest.mock('../../services/commentActivity.ts', () => ({ ...jest.requireActual('../../services/commentActivity.ts'), readLiveComments: (...args: unknown[]) => mockReadComments(...args), readLiveReplies: (...args: unknown[]) => mockReadReplies(...args) }));

jest.mock('../../services/postEngagement', () => ({
  ...jest.requireActual('../../services/postEngagement'),
  listComments: jest.fn(),
  editComment: jest.fn(),
  listReplies: jest.fn(),
  addComment: jest.fn(),
  deleteComment: jest.fn(),
  likeComment: jest.fn(),
  unlikeComment: jest.fn(),
  addReply: jest.fn(),
}));

jest.mock('../../context/SessionContext', () => ({
  ...jest.requireActual('../../context/SessionContext'),
  useSession: () => ({ userId: 'synthetic-viewer', isAuthed: true }),
}));

// NOTE: intentionally exhaustive — react-native-safe-area-context requires a
// native SafeAreaProvider which is unavailable under jest-expo.
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// NOTE: intentionally exhaustive — useContentTranslation hits a real async
// translation service; the stub keeps every body in its original language.
jest.mock('../../hooks/useContentTranslation', () => ({
  useContentTranslation: () => ({ translated: false, translatedFields: {}, toggle: () => {}, loading: false, available: false }),
}));

// NOTE: intentionally exhaustive — RichText pulls in mention/hashtag rendering;
// the stub renders the body as plain text.
jest.mock('../RichText.tsx', () => ({
  RichText: ({ content }: { content: string }) => {
    const { Text } = require('react-native');
    return <Text>{content}</Text>;
  },
}));

// NOTE: intentionally exhaustive — MentionInput is a ref-forwarding native input
// wrapper that requires native modules unavailable under jest.
jest.mock('../MentionInput.tsx', () => ({
  MentionInput: (props: Record<string, unknown>) => {
    const { TextInput } = require('react-native');
    return <TextInput {...props} />;
  },
}));

// NOTE: intentionally exhaustive — avoids SafeAreaProvider and navigation requirements.
jest.mock('../ProfilePreviewCard.tsx', () => ({ ProfilePreviewCard: () => null }));
// NOTE: intentionally exhaustive — the likers list has its own suite.
jest.mock('../EngagementUserListSheet.tsx', () => ({ EngagementUserListSheet: () => null }));
// NOTE: intentionally exhaustive — ReportSheet has its own suite.
jest.mock('../ReportSheet.tsx', () => ({ ReportSheet: () => null }));
// NOTE: intentionally exhaustive — StampIcon uses Reanimated worklets unavailable under jest.
jest.mock('../stamps/StampIcon.tsx', () => ({ StampIcon: () => null }));
// NOTE: intentionally exhaustive — VerifiedStamp renders an SVG-based icon.
jest.mock('../ui/VerifiedStamp.tsx', () => ({ VerifiedStamp: () => null }));
// NOTE: intentionally exhaustive — TranslationToggle uses async translation service.
jest.mock('../TranslationToggle.tsx', () => ({ TranslationToggle: () => null }));
// NOTE: intentionally exhaustive — MentionSuggestionList has internal async fetch.
jest.mock('../MentionSuggestionList.tsx', () => ({ MentionSuggestionList: () => null }));

jest.mock('../../services/blocks.ts', () => ({ ...jest.requireActual('../../services/blocks.ts'), blockUser: jest.fn() }));

const mockLike = likeComment as jest.Mock;
const mockUnlike = unlikeComment as jest.Mock;
const mockDelete = deleteComment as jest.Mock;
const mockEdit = editComment as jest.Mock;
const mockAddComment = addComment as jest.Mock;
const mockAddReply = addReply as jest.Mock;

const POST_ID = 'synthetic-post';
const author = (id: string, name: string | null, handle: string) => ({ id, name, handle, avatarUrl: null });
const VIEWER = author('synthetic-viewer', 'Morgan', '@morgan');

function comment(id: string, by: ReturnType<typeof author>, body: string, extra = {}) {
  return { id, body, author: by, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', canDelete: true, likeCount: 0, likedByMe: false, ...extra };
}
function reply(id: string, parent: string, by: ReturnType<typeof author>, body: string, extra = {}) {
  return { ...comment(id, by, body, extra), parentCommentId: parent };
}

const COMMENTS = [
  comment('synthetic-c-alice', author('synthetic-alice', 'Alice', '@alice'), 'Alice comment body', { likeCount: 2 }),
  comment('synthetic-c-own', VIEWER, 'My own comment body'),
];
const REPLIES = [
  reply('synthetic-r-bob', 'synthetic-c-alice', author('synthetic-bob', null, '@bob'), 'Bob reply body'),
  reply('synthetic-r-own', 'synthetic-c-alice', VIEWER, 'My own reply body'),
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

function modalHost() {
  const stack: unknown[] = [screen.root];
  while (stack.length) {
    const node = stack.pop() as { props?: Record<string, unknown>; children?: unknown[] } | string | null;
    if (!node || typeof node === 'string') continue;
    if (typeof node.props?.onRequestClose === 'function') return node as Parameters<typeof fireEvent>[0];
    stack.push(...(node.children ?? []));
  }
  throw new Error('No modal host with onRequestClose');
}

/** The handler a native Alert button would run; the Cancel button has none. */
function alertButton(call: number, text: string) {
  const buttons = (jest.mocked(Alert.alert).mock.calls[call]?.[2] ?? []) as { text: string; onPress?: () => void }[];
  const found = buttons.find((b) => b.text === text);
  if (!found) throw new Error(`No ${text} button in alert ${call}`);
  return found;
}

async function mount(surface: 'sheet' | 'section', onClose = jest.fn()) {
  await render(surface === 'sheet'
    ? <CommentsSheet visible postId={POST_ID} onClose={onClose} onCountChange={jest.fn()} />
    : <CommentsSection postId={POST_ID} onCountChange={jest.fn()} />);
  await screen.findByText('Alice comment body');
  return onClose;
}

async function openAliceReplies() {
  await fireEvent.press(screen.getAllByText('View replies')[0]);
  await screen.findByText('Bob reply body');
}

// A synthetic server: the live hook re-reads after every mutation, so reads
// return what the spied like and delete calls left behind.
type Row = ReturnType<typeof comment> & { parentCommentId?: string };
let server: { comments: Row[]; replies: Row[] };

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  server = { comments: COMMENTS.map((row) => ({ ...row })), replies: REPLIES.map((row) => ({ ...row })) };
  mockReadComments.mockReset().mockImplementation(async () => ({ ok: true, comments: server.comments.map((row) => ({ ...row })) }));
  mockReadReplies.mockReset().mockImplementation(async (_post: string, parent: string) => ({
    ok: true, replies: server.replies.filter((row) => row.parentCommentId === parent).map((row) => ({ ...row })),
  }));
  mockDelete.mockImplementation(async (_post: string, id: string) => {
    server.comments = server.comments.filter((row) => row.id !== id);
    server.replies = server.replies.filter((row) => row.id !== id);
    return { commentCount: server.comments.length };
  });
  mockLike.mockImplementation(async (_post: string, id: string) => {
    const row = [...server.comments, ...server.replies].find((r) => r.id === id)!;
    row.likedByMe = true; row.likeCount += 1;
    return { likedByMe: true, likeCount: row.likeCount };
  });
});

afterEach(() => { jest.mocked(Alert.alert).mockRestore(); });

describe.each(['sheet', 'section'] as const)('comment and reply actions in the %s', (surface) => {
  it('names each like, edit and delete control for the intended comment or reply', async () => {
    await mount(surface);
    await openAliceReplies();
    const like = screen.getByRole('button', { name: "Like Alice's comment" });
    expectSeparateAction(like);
    expect(like.props.accessibilityState).toMatchObject({ selected: false, disabled: false });
    expectSeparateAction(screen.getByRole('button', { name: 'Like your comment' }));
    expectSeparateAction(screen.getByRole('button', { name: "Delete Alice's comment" }));
    expectSeparateAction(screen.getByRole('button', { name: 'Delete your comment' }));
    expectSeparateAction(screen.getByRole('button', { name: "Like @bob's reply" }));
    expectSeparateAction(screen.getByRole('button', { name: "Delete @bob's reply" }));
    expectSeparateAction(screen.getByRole('button', { name: 'Edit your reply' }));
    expectSeparateAction(screen.getByRole('button', { name: 'Delete your reply' }));
    // Only the viewer's own reply can be edited.
    expect(screen.getAllByRole('button', { name: /^Edit your reply$/ })).toHaveLength(1);
    for (const button of screen.getAllByRole('button')) {
      expect(String(button.props.accessibilityLabel ?? '')).not.toMatch(/synthetic-|body/);
    }
  });

  it('like targets the intended comment, then the intended reply', async () => {
    await mount(surface);
    await fireEvent.press(screen.getByRole('button', { name: "Like Alice's comment" }));
    await waitFor(() => expect(screen.getByRole('button', { name: "Like Alice's comment" }).props.accessibilityState).toMatchObject({ selected: true, disabled: false }));
    expect(mockLike).toHaveBeenLastCalledWith(POST_ID, 'synthetic-c-alice');
    await openAliceReplies();
    await fireEvent.press(screen.getByRole('button', { name: "Like @bob's reply" }));
    await waitFor(() => expect(screen.getByRole('button', { name: "Like @bob's reply" }).props.accessibilityState).toMatchObject({ selected: true }));
    expect(mockLike).toHaveBeenLastCalledWith(POST_ID, 'synthetic-r-bob');
    expect(mockLike).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: "Like Alice's comment" }).props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByRole('button', { name: "Like your reply" }).props.accessibilityState).toMatchObject({ selected: false });
    expect(screen.getByText('3')).toBeTruthy();
  });

  it('a pending like is busy, ignores repeated taps and restores after a refusal', async () => {
    const pending = deferred<null>();
    mockLike.mockReturnValueOnce(pending.promise);
    await mount(surface);
    const like = () => screen.getByRole('button', { name: "Like Alice's comment" });
    const pressing = fireEvent.press(like());
    await waitFor(() => expect(like().props.accessibilityState).toMatchObject({ selected: true, busy: true, disabled: true }));
    await fireEvent.press(like());
    expect(mockLike).toHaveBeenCalledTimes(1);
    await act(async () => { pending.resolve(null); });
    await pressing;
    await waitFor(() => expect(like().props.accessibilityState).toMatchObject({ selected: false, busy: false, disabled: false }));
    expect(screen.getByText('2')).toBeTruthy();
    expect(mockUnlike).not.toHaveBeenCalled();
  });

  it('delete waits for confirmation and removes only the intended reply', async () => {
    await mount(surface);
    await openAliceReplies();
    await fireEvent.press(screen.getByRole('button', { name: "Delete @bob's reply" }));
    expect(Alert.alert).toHaveBeenLastCalledWith('Delete reply?', 'This cannot be undone.', expect.any(Array));
    expect(alertButton(0, 'Cancel').onPress).toBeUndefined();
    expect(mockDelete).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: "Delete @bob's reply" }));
    alertButton(1, 'Delete').onPress!();
    await waitFor(() => expect(screen.queryByText('Bob reply body')).toBeNull());
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDelete).toHaveBeenCalledWith(POST_ID, 'synthetic-r-bob');
    expect(screen.getByText('My own reply body')).toBeTruthy();
    expect(screen.getByText('Alice comment body')).toBeTruthy();
  });

  it('delete waits for confirmation and removes only the intended comment', async () => {
    await mount(surface);
    await fireEvent.press(screen.getByRole('button', { name: "Delete Alice's comment" }));
    expect(Alert.alert).toHaveBeenLastCalledWith('Delete comment?', 'This cannot be undone.', expect.any(Array));
    expect(mockDelete).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: "Delete Alice's comment" }));
    alertButton(1, 'Delete').onPress!();
    await waitFor(() => expect(screen.queryByText('Alice comment body')).toBeNull());
    expect(mockDelete).toHaveBeenCalledTimes(1);
    expect(mockDelete).toHaveBeenCalledWith(POST_ID, 'synthetic-c-alice');
    expect(screen.getByText('My own comment body')).toBeTruthy();
  });

  it.each([
    ['refused', async () => ({ ok: false, error: 'You are offline.' }), ['Could not block', 'You are offline.']],
    ['thrown', async () => { throw new Error('TypeError: x'); }, ['Could not block', 'Nothing was changed. Please try again.']],
    ['confirmed (control)', async () => ({ ok: true }), null],
  ] as const)('a %s block of a comment author is reported as it is', async (_name, answer, said) => {
    jest.mocked(blockUser).mockImplementation(answer as typeof blockUser);
    await mount(surface);
    await fireEvent(screen.getByText('Alice comment body'), 'longPress');
    alertButton(0, 'Block author').onPress!();
    const confirm = alertButton(1, 'Block');
    jest.mocked(Alert.alert).mockClear();
    await act(async () => { await confirm.onPress!(); });
    expect(blockUser).toHaveBeenCalledWith('synthetic-alice');
    expect(jest.mocked(Alert.alert).mock.calls).toEqual(said ? [said] : []);
  });

  it('editing a reply opens the intended reply and Cancel saves nothing', async () => {
    await mount(surface);
    await openAliceReplies();
    await fireEvent.press(screen.getByRole('button', { name: 'Edit your reply' }));
    expect(screen.getByDisplayValue('My own reply body')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit your reply' })).toBeNull();
    await fireEvent.press(screen.getByText('Cancel'));
    expect(screen.queryByDisplayValue('My own reply body')).toBeNull();
    expect(screen.getByRole('button', { name: 'Edit your reply' })).toBeTruthy();
    expect(mockEdit).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });
});

describe('closing the comments sheet', () => {
  it('the named close control closes without posting a typed comment', async () => {
    const onClose = await mount('sheet');
    await fireEvent.changeText(screen.getByPlaceholderText('Add a comment…'), 'synthetic unsent draft');
    expectSeparateAction(screen.getByRole('button', { name: 'Send comment' }));
    const close = screen.getByRole('button', { name: 'Close comments' });
    expectSeparateAction(close);
    await fireEvent.press(close);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mockAddComment).not.toHaveBeenCalled();
    expect(mockAddReply).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('the back gesture closes a reply in progress without posting it', async () => {
    const onClose = await mount('sheet');
    await fireEvent.press(screen.getAllByText('Reply')[0]);
    await fireEvent.changeText(screen.getByPlaceholderText('Reply to Alice…'), 'synthetic unsent reply');
    expect(screen.getByRole('button', { name: 'Send reply' })).toBeTruthy();
    await fireEvent(modalHost(), 'requestClose');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(mockAddReply).not.toHaveBeenCalled();
    expect(mockAddComment).not.toHaveBeenCalled();
  });
});
