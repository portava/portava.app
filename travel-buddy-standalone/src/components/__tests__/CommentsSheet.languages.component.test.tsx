/**
 * The comments of a post in Vietnamese and in Arabic: what is shown and read aloud, and that a comment, a reply and a
 * like reach the server exactly as they do in English.
 */
import React from 'react';
import { inLanguage } from '../../i18n/testing/inLanguage.ts';

const mockReadComments = jest.fn();
const mockReadReplies = jest.fn();
const mockOwner = { ownerId: 'viewer', sessionId: 'session', isCurrent: () => true, invalidate: () => {} };
jest.mock('../../services/messagingOwnerRequest.ts', () => ({ ...jest.requireActual('../../services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => mockOwner }));
jest.mock('../../platform/input-assistance/hooks/useInputAccountEpoch.ts', () => ({ ...jest.requireActual('../../platform/input-assistance/hooks/useInputAccountEpoch.ts'), useInputAccountEpoch: () => 0 }));
jest.mock('../../hooks/useCommentTyping.ts', () => ({ ...jest.requireActual('../../hooks/useCommentTyping.ts'), useCommentTyping: () => 0 }));
jest.mock('../../services/commentActivity.ts', () => ({ ...jest.requireActual('../../services/commentActivity.ts'), readLiveComments: (...args: unknown[]) => mockReadComments(...args), readLiveReplies: (...args: unknown[]) => mockReadReplies(...args) }));
jest.mock('../../services/postEngagement', () => ({
  ...jest.requireActual('../../services/postEngagement'), addComment: jest.fn(), addReply: jest.fn(), likeComment: jest.fn(),
}));
jest.mock('../../context/SessionContext', () => ({ ...jest.requireActual('../../context/SessionContext'), useSession: () => ({ userId: 'viewer', isAuthed: true }) }));
// NOTE: intentionally exhaustive — a native provider that is not there under jest.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — translating what people wrote asks a service.
jest.mock('../../hooks/useContentTranslation', () => ({
  useContentTranslation: () => ({ translated: false, translatedFields: {}, toggle: () => {}, loading: false, available: false }),
}));
// NOTE: intentionally exhaustive — a native field with refs; the text field stands in for it.
jest.mock('../MentionInput.tsx', () => ({
  MentionInput: (props: Record<string, unknown>) => {
    const { TextInput } = require('react-native');
    return <TextInput {...props} />;
  },
}));
// NOTE: intentionally exhaustive — the like icon draws with worklets that are not there under jest.
jest.mock('../stamps/StampIcon.tsx', () => ({ StampIcon: () => null }));
// NOTE: intentionally exhaustive — sheets with tests of their own, closed here.
jest.mock('../ProfilePreviewCard.tsx', () => ({ ProfilePreviewCard: () => null }));
jest.mock('../ReportSheet.tsx', () => ({ ReportSheet: () => null }));

const POST = 'post-1';
const WRITTEN = '2026-10-14T02:55:00.000Z';
const NOW = Date.parse('2026-10-14T03:00:00.000Z');
const person = (id: string, name: string | null, handle: string) => ({ id, name, handle, avatarUrl: null });
const row = (id: string, author: ReturnType<typeof person>, body: string, extra = {}) =>
  ({ id, body, author, createdAt: WRITTEN, updatedAt: WRITTEN, canDelete: true, likeCount: 0, likedByMe: false, ...extra });
const COMMENTS = [row('c-linh', person('linh', 'Linh', 'linh'), 'Quán này ở đâu?'), row('c-mine', person('viewer', 'Mai', 'mai'), '12 Bạch Đằng')];
const REPLIES = [row('r-bao', person('bao', null, 'bao'), '👍', { parentCommentId: 'c-linh' }), row('r-mine', person('viewer', 'Mai', 'mai'), '🙏', { parentCommentId: 'c-linh' })];

const WORDS = {
  vi: {
    heading: 'Bình luận', age: '5 phút', likeTheirs: 'Thích bình luận của Linh', likeMine: 'Thích bình luận của bạn', deleteMine: 'Xóa bình luận của bạn',
    open: 'Xem câu trả lời', close: 'Ẩn câu trả lời', two: '2 câu trả lời', deleteReply: 'Xóa câu trả lời của @bao', editReply: 'Sửa câu trả lời của bạn',
    reply: 'Trả lời', answer: 'Trả lời Linh…', sendReply: 'Gửi câu trả lời', write: 'Thêm bình luận…', send: 'Gửi bình luận',
  },
  ar: {
    heading: 'التعليقات', age: '5 د', likeTheirs: 'إعجاب بتعليق \u2068Linh\u2069', likeMine: 'إعجاب بتعليقك', deleteMine: 'حذف تعليقك',
    open: 'عرض الردود', close: 'إخفاء الردود', two: 'ردّان', deleteReply: 'حذف رد \u2068@bao\u2069', editReply: 'تعديل ردك',
    reply: 'رد', answer: 'الرد على \u2068Linh\u2069…', sendReply: 'إرسال الرد', write: 'إضافة تعليق…', send: 'إرسال التعليق',
  },
} as const;

describe.each(['vi', 'ar'] as const)('comments in %s', (locale) => {
  const app = inLanguage(locale, () => ({
    ...require('../CommentsSheet.tsx') as typeof import('../CommentsSheet.tsx'),
    ...require('../../services/postEngagement.ts') as typeof import('../../services/postEngagement.ts'),
  }));
  const words = WORDS[locale];
  // The list is read again after every change, so what was sent has to be there.
  let comments: ReturnType<typeof row>[]; let replies: ReturnType<typeof row>[];

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
    comments = [...COMMENTS]; replies = [...REPLIES];
    mockReadComments.mockImplementation(async () => ({ ok: true, comments: [...comments] }));
    mockReadReplies.mockImplementation(async (_post: string, parent: string) => ({ ok: true, replies: parent === 'c-linh' ? [...replies] : [] }));
    const { CommentsSheet, render, screen } = app();
    await render(<CommentsSheet visible postId={POST} onClose={() => {}} onCountChange={() => {}} />);
    await screen.findByText('Quán này ở đâu?');
  });
  afterEach(() => jest.restoreAllMocks());

  it('speaks the language, also in the names of the icons', async () => {
    const { screen, fireEvent, englishOnScreen } = app();
    expect(screen.getByText(words.heading)).toBeTruthy();
    expect(screen.getAllByText(words.age)).toHaveLength(2);
    for (const name of [words.likeTheirs, words.likeMine, words.deleteMine]) expect(screen.getByRole('button', { name })).toBeTruthy();
    expect(englishOnScreen('posts')).toEqual([]);

    await fireEvent.press(screen.getAllByText(words.open)[0]!);
    await screen.findByText('👍');
    for (const name of [words.deleteReply, words.editReply]) expect(screen.getByRole('button', { name })).toBeTruthy();
    expect(englishOnScreen('posts')).toEqual([]);

    // Closed again, the row says how many there are, in the form this number needs.
    await fireEvent.press(screen.getByText(words.close));
    expect(screen.getByText(words.two)).toBeTruthy();
    expect(englishOnScreen('posts')).toEqual([]);
  });

  it('sends a comment, a reply and a like as in English', async () => {
    const { screen, fireEvent, waitFor, addComment, addReply, likeComment, englishOnScreen } = app();
    const mine = (id: string, body: string, extra = {}) => row(id, person('viewer', 'Mai', 'mai'), body, extra);
    jest.mocked(addComment).mockImplementation(async (_post, body) => { comments.push(mine('c-new', body)); return { comment: comments.at(-1), commentCount: 3 } as never; });
    jest.mocked(addReply).mockImplementation(async (_post, parentCommentId, body) => { replies.push(mine('r-new', body, { parentCommentId })); return { reply: replies.at(-1) } as never; });
    jest.mocked(likeComment).mockResolvedValue({ likedByMe: true, likeCount: 1 } as never);

    await fireEvent.changeText(screen.getByPlaceholderText(words.write), 'Mở đến 22:00');
    await fireEvent.press(screen.getByRole('button', { name: words.send }));
    await screen.findByText('Mở đến 22:00');
    expect(jest.mocked(addComment).mock.calls).toEqual([[POST, 'Mở đến 22:00']]);

    await fireEvent.press(screen.getAllByText(words.reply)[0]!);
    await fireEvent.changeText(screen.getByPlaceholderText(words.answer), 'Gần cầu Rồng');
    await fireEvent.press(screen.getByRole('button', { name: words.sendReply }));
    await screen.findByText('Gần cầu Rồng');
    expect(jest.mocked(addReply).mock.calls).toEqual([[POST, 'c-linh', 'Gần cầu Rồng']]);

    await fireEvent.press(screen.getByRole('button', { name: words.likeTheirs }));
    await waitFor(() => expect(jest.mocked(likeComment).mock.calls).toEqual([[POST, 'c-linh']]));
    expect(englishOnScreen('posts')).toEqual([]);
  });
});
