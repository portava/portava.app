/**
 * What the comments of a post open, on an iPhone: the person behind a name, the report of a comment, the list
 * of who likes it, and other pages. Each has to come up over the open comments, a page must not stay hidden
 * behind them, and no touch may be lost afterwards. The report form of the chat settings works the same way.
 *
 * The sheets are the real ones. Played are the server's answers, the navigation and the phone itself (iphoneSheets.tsx).
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { MOVE_MS, phone, wait } from './iphoneSheets.tsx';
import { CommentsSheet } from '../CommentsSheet.tsx';
import { ThreadSafetySheet } from '../ThreadSafetySheet.tsx';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('./iphoneSheets.tsx').IphoneModal }));

const mockOwner = { ownerId: 'me', sessionId: 'session', isCurrent: () => true, invalidate: () => {} };
jest.mock('../../services/messagingOwnerRequest.ts', () => ({ ...jest.requireActual('../../services/messagingOwnerRequest.ts'), captureMessagingOwnerRequest: () => mockOwner }));
jest.mock('../../platform/input-assistance/hooks/useInputAccountEpoch.ts', () => ({ ...jest.requireActual('../../platform/input-assistance/hooks/useInputAccountEpoch.ts'), useInputAccountEpoch: () => 'me:1' }));
jest.mock('../../hooks/useCommentTyping.ts', () => ({ ...jest.requireActual('../../hooks/useCommentTyping.ts'), useCommentTyping: () => 0 }));
jest.mock('../../context/SessionContext', () => ({ ...jest.requireActual('../../context/SessionContext'), useSession: () => ({ userId: 'me', isAuthed: true, sessionRevision: 1 }) }));
// NOTE: intentionally exhaustive — react-native-safe-area-context needs a native provider.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));

// The page in front. A page that is pushed lies over the one with the comments, which is then no longer in front.
const mockPages = { pushed: [] as string[], tell: (_: boolean) => {} };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: (to: string) => { mockPages.pushed.push(to); mockPages.tell(false); }, back: jest.fn() },
}));
// NOTE: intentional stub — tells whether the page with the comments is in front.
jest.mock('../../hooks/useScreenFocused.ts', () => ({ useScreenFocused: () => {
  const [front, setFront] = require('react').useState(true);
  mockPages.tell = setFront;
  return front;
} }));

const BODY = 'Ask @mira about #sunset';
const mockComment = {
  id: 'c1', body: BODY, author: { id: 'u-mira', name: 'Mira', handle: 'mira', avatarUrl: null }, createdAt: '2026-12-01T10:00:00.000Z', updatedAt: null,
  canDelete: false, likeCount: 3, likedByMe: false,
  tags: [{ type: 'user', id: 'u-mira', matchToken: 'mira', startChar: 4, endChar: 9 }], hashtagUsages: [{ slug: 'sunset', hashtagId: 'h1', startChar: 16, endChar: 23 }],
};
jest.mock('../../services/commentActivity.ts', () => ({
  ...jest.requireActual('../../services/commentActivity.ts'),
  readLiveComments: async () => ({ ok: true, comments: [mockComment] }), readLiveReplies: async () => ({ ok: true, replies: [] }),
}));
jest.mock('../../services/profile.ts', () => ({
  ...jest.requireActual('../../services/profile.ts'), getPublicProfile: async () => ({ ok: true, data: { id: 'u-mira', username: 'mira', displayName: 'Mira', tripCount: 2, stampCount: 3 } }),
}));
const mockReport = jest.fn();
jest.mock('../../services/moderation.ts', () => ({ ...jest.requireActual('../../services/moderation.ts'), submitModerationReport: async (what: unknown) => { mockReport(what); return { ok: true }; } }));
// NOTE: intentional stub — needs native crypto and is not under test here.
jest.mock('../../screens/SafetyNumberScreen', () => ({ SafetyNumberScreen: () => null }));

/** Only what is drawn in a sheet that is really on the screen is found. */
const sees = (words: string) => screen.queryByText(words) !== null;
const pressText = (words: string) => act(async () => { fireEvent.press(screen.getAllByText(words)[0]!); });
const pressId = (id: string) => act(async () => { fireEvent.press(screen.getByTestId(id)); });
const closed = jest.fn();
/** The page keeps the comments open until they say that they are closed. */
function Page() {
  const [open, setOpen] = React.useState(true);
  return <CommentsSheet visible={open} postId="post" onCountChange={() => {}} onClose={() => { closed(); setOpen(false); }} />;
}
async function sendReport() {
  await pressId('report-cat-spam');
  await pressId('report-sheet-next');
  await pressId('report-sheet-submit');
  await wait(MOVE_MS + 50);
}

beforeEach(() => {
  jest.useFakeTimers();
  phone.reset();
  closed.mockReset(); mockReport.mockReset(); mockPages.pushed = [];
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('the comments of a post', () => {
  beforeEach(async () => {
    await render(<Page />);
    await wait(MOVE_MS + 100);
  });

  it('a name brings the person up over them, and the way to the profile closes both before the page opens', async () => {
    await pressText('Mira');
    await wait(MOVE_MS + 100);
    expect(sees('View full profile')).toBe(true);
    await pressText('View full profile');
    await wait(4 * MOVE_MS);
    expect(mockPages.pushed).toEqual(['/u/mira']);
    expect([closed.mock.calls.length, phone.page.up?.state ?? 'none', phone.frozen]).toEqual([1, 'none', false]);
  });

  it.each([['@mira', '/u/mira'], ['#sunset', '/hashtag/sunset']])('%s in a comment opens its page, and the comments do not stay in front of it', async (link, page) => {
    await pressText(link);
    await wait(2 * MOVE_MS);
    expect(mockPages.pushed).toEqual([page]);
    expect([closed.mock.calls.length, phone.page.up?.state ?? 'none', phone.frozen]).toEqual([1, 'none', false]);
  });

  it('the report form comes up, sends, says so, and leaves the comments open under it', async () => {
    const row = screen.getAllByText('Mira')[0]!;
    await act(async () => { fireEvent(row, 'longPress'); });
    const report = jest.mocked(Alert.alert).mock.calls[0]![2]!.find(b => b.text === 'Report')!;
    await act(async () => { report.onPress!(); });
    await wait(MOVE_MS + 50);
    await sendReport();
    expect(mockReport.mock.calls).toEqual([[expect.objectContaining({ subjectType: 'comment', subjectId: 'c1', category: 'spam' })]]);
    expect(sees('Report submitted')).toBe(true);
    await pressId('report-sheet-done-close');
    await wait(MOVE_MS + 50);
    expect([sees('Report submitted'), sees('Comments'), closed.mock.calls.length, phone.frozen]).toEqual([false, true, 0, false]);
  });

  it('closed by hand they leave once and for all', async () => {
    await act(async () => { fireEvent.press(screen.getByLabelText('Close comments')); });
    await wait(3 * MOVE_MS);
    expect([closed.mock.calls.length, phone.page.up?.state ?? 'none', phone.frozen]).toEqual([1, 'none', false]);
  });
});

it('the report form of the chat settings comes up over them, sends, says so, and both leave together', async () => {
  function Chat() {
    const [open, setOpen] = React.useState(true);
    return <ThreadSafetySheet visible={open} onClose={() => { closed(); setOpen(false); }} threadType="direct" otherUserId="u-mira" otherUserName="Mira"
      isMuted={false} onToggleMute={async () => {}} hideAiSuggestions={false} onToggleHideAi={() => {}} onBlock={() => {}} />;
  }
  await render(<Chat />);
  await wait(MOVE_MS + 50);
  await pressText('Report conversation');
  await wait(MOVE_MS + 50);
  await sendReport();
  expect(mockReport.mock.calls).toEqual([[expect.objectContaining({ subjectType: 'user', subjectId: 'u-mira', category: 'spam' })]]);
  expect(sees('Report submitted')).toBe(true);
  await pressId('report-sheet-done-close');
  await wait(3 * MOVE_MS);
  expect([closed.mock.calls.length, phone.page.up?.state ?? 'none', phone.frozen]).toEqual([1, 'none', false]);
});
