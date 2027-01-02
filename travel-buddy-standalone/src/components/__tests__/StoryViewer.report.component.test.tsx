/**
 * Reporting somebody's story from the viewer. A story goes on after five seconds, ends after a day, and can be taken back
 * at any time; a report is written in peace. So the story waits under the sheet, and what has ended meanwhile goes when
 * the sheet is closed.
 *
 * The viewer and the report sheet are the real ones. Played are the server's answers and the phone (iphoneSheets.tsx).
 */
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { MOVE_MS, phone, wait } from './iphoneSheets.tsx';
import { StoryViewer } from '../StoryViewer.tsx';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('./iphoneSheets.tsx').IphoneModal }));
let mockSession = { userId: 'me', sessionRevision: 1 };
// NOTE: intentionally exhaustive — the real SessionContext starts auth work.
jest.mock('../../context/SessionContext.tsx', () => ({ useSession: () => mockSession }));
let mockBlocked: ReadonlySet<string> = new Set();
const mockWatchers = new Set<() => void>();
const mockBlock = (next: string[]) => { mockBlocked = new Set(next); mockWatchers.forEach((seen) => seen()); };
// NOTE: intentionally exhaustive — the real list is read over the network; this one is shared by the viewer and the sheet as well.
jest.mock('../../context/BlockedIdsContext.tsx', () => ({
  useBlockedIds: () => ({
    blockedIds: require('react').useSyncExternalStore((seen: () => void) => { mockWatchers.add(seen); return () => { mockWatchers.delete(seen); }; }, () => mockBlocked),
    addBlock: (id: string) => mockBlock([...mockBlocked, id]), removeBlock: (id: string) => mockBlock([...mockBlocked].filter((one) => one !== id)),
  }),
}));
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
// NOTE: intentionally exhaustive — the identity link navigates through expo-router.
jest.mock('../interaction/UserIdentityLink.tsx', () => ({ UserIdentityLink: ({ children }: { children: React.ReactNode }) => children }));
// NOTE: intentionally exhaustive — media hydration signs URLs through the API.
jest.mock('../ui/DisplayMediaImage.tsx', () => ({
  AvatarImage: () => null,
  DisplayMediaImage: ({ onLoad }: { onLoad: () => void }) => { require('react').useEffect(() => { onLoad(); }, [onLoad]); return null; },
}));
// NOTE: intentionally exhaustive — the shared player decodes native media.
jest.mock('../ui/SharedVideoPlayer.tsx', () => ({ SharedVideoPlayer: () => null }));
// NOTE: intentionally exhaustive — the stamp badge verifies a capture through the API.
jest.mock('../../features/capture-stamps/RecordingStamp.tsx', () => ({ RecordingStampBadge: () => null }));
const mockReport = jest.fn();
jest.mock('../../services/moderation.ts', () => ({ ...jest.requireActual('../../services/moderation.ts'), submitModerationReport: async (sent: unknown) => mockReport(sent) }));
const mockBlockUser = jest.fn();
jest.mock('../../services/blocks.ts', () => ({ ...jest.requireActual('../../services/blocks.ts'), blockUser: async (id: string) => mockBlockUser(id) }));

const T0 = Date.parse('2026-12-26T12:00:00Z');
const story = (id: string, over: Record<string, unknown> = {}) => ({
  id, owner_id: 'ana', media_url: `https://x/${id}.jpg`, media_type: 'image/jpeg', caption: `caption ${id}`, visibility: 'public',
  close_friends_only: false, trip_id: null, expires_at: '2999-01-01T00:00:00Z', state: 'active', hide_viewer_list: false, created_at: '2026-12-26T00:00:00Z', ...over,
});
const of = (stories: object[], userId = 'ana') => ({ userId, handle: userId, name: userId === 'ana' ? 'Ana' : 'Me', avatarUrl: null, stories, hasUnviewed: true });

const closed = jest.fn(), viewed = jest.fn();
/** The page: it closes the viewer when it is told to, and can change or withdraw what it shows at any time. */
let page: (next: { open?: boolean; user?: object }) => void;
function Page({ first }: { first: object }) {
  const [now, set] = React.useState({ open: true, user: first });
  page = (next) => set((was) => ({ ...was, ...next }));
  return <StoryViewer visible={now.open} feedUser={now.user as never} onClose={() => { closed(); set((was) => ({ ...was, open: false })); }} onStoryViewed={viewed} />;
}
const open = async (user: object = of([story('one'), story('two')])) => { await render(<Page first={user} />); await wait(MOVE_MS + 40); };
/** Only what is drawn in a sheet that is really on the screen is found; what a sheet covers is there, but hidden from assistive technology. */
const sees = (words: string | RegExp) => screen.queryAllByText(words, { includeHiddenElements: true }).some((one) => {
  for (let up = one.parent; up; up = up.parent) if ([up.props.style].flat(9).some((style) => style?.display === 'none')) return false;
  return true;
});
const press = (name: string) => act(async () => { fireEvent.press(screen.getByRole('button', { name })); });
const change = (next: Parameters<typeof page>[0]) => act(async () => { page(next); });
const report = async () => { await press('Report this story'); await wait(MOVE_MS + 40); };
/** How often the page was told to close, what lies on the screen, and whether the phone still takes touches. */
const now = () => [closed.mock.calls.length, phone.page.up?.state ?? 'none', phone.page.up?.inside.up?.state ?? 'none', phone.frozen];
const ONLY_THE_VIEWER = [0, 'open', 'none', false], WITH_THE_SHEET = [0, 'open', 'open', false], ALL_GONE = [1, 'none', 'none', false];
const send = async () => {
  await press('Spam');
  await press('Next');
  await act(async () => { fireEvent.changeText(screen.getByLabelText('Additional report details (optional)'), 'the same text every day'); });
  await press('Submit report');
};

beforeEach(() => {
  jest.useFakeTimers({ now: T0 });
  phone.reset();
  mockSession = { userId: 'me', sessionRevision: 1 };
  mockBlocked = new Set();
  for (const mock of [closed, viewed, mockReport, mockBlockUser]) mock.mockReset();
  mockReport.mockResolvedValue({ ok: true, reportId: 'r1' });
  mockBlockUser.mockResolvedValue({ ok: true });
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
});

it('is offered for the story of somebody else, and not for one’s own', async () => {
  await open();
  expect(screen.queryAllByRole('button', { name: 'Report this story' }).length).toBe(1);
  await cleanup();
  phone.reset();
  await open(of([story('mine', { owner_id: 'me' })], 'me'));
  expect([sees('caption mine'), screen.queryAllByRole('button', { name: 'Report this story' }).length]).toEqual([true, 0]);
});

it('sends the story that was on the screen, however long the words took, and then that one goes on', async () => {
  await open();
  await wait(1000);
  await report();
  await wait(30_000);
  expect([sees('caption one'), ...now()]).toEqual([true, ...WITH_THE_SHEET]);
  await send();
  expect(mockReport.mock.calls).toEqual([[{ subjectType: 'story', subjectId: 'one', category: 'spam', details: 'the same text every day', threadId: undefined, imageUrl: undefined }]]);
  expect(sees('Thanks. Our team will review this.')).toBe(true);
  await press('Done');
  await wait(MOVE_MS + 40);
  expect([sees('caption one'), ...now()]).toEqual([true, ...ONLY_THE_VIEWER]);
  await wait(4000);
  expect(sees('caption two')).toBe(true);
});

it('says that nothing was sent when the server refuses, and keeps the words', async () => {
  mockReport.mockResolvedValue({ ok: false, error: 'This content could not be found.' });
  const { Alert } = require('react-native'), alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  await open();
  await report();
  await send();
  expect(alert.mock.calls.map((call: unknown[]) => call.slice(0, 2))).toEqual([['There was a problem', 'This content could not be found.']]);
  expect([sees('Thanks. Our team will review this.'), screen.getByLabelText('Additional report details (optional)').props.value]).toEqual([false, 'the same text every day']);
  alert.mockRestore();
});

it('the way back closes the sheet first, and what lies below it is hidden from assistive technology', async () => {
  await open();
  await report();
  expect(screen.queryAllByRole('button', { name: 'Close stories' }).length).toBe(0);
  await act(async () => { phone.back(); });
  await wait(MOVE_MS + 40);
  expect([screen.queryAllByRole('button', { name: 'Close stories' }).length, ...now()]).toEqual([1, ...ONLY_THE_VIEWER]);
  await act(async () => { phone.back(); });
  await wait(MOVE_MS + 40);
  expect(now()).toEqual(ALL_GONE);
});

it('the gesture of the screen reader, which reaches the viewer below, closes the sheet first as well', async () => {
  await open();
  await report();
  await act(async () => { fireEvent(screen.getByTestId('story-viewer', { includeHiddenElements: true }), 'accessibilityEscape'); });
  await wait(MOVE_MS + 40);
  expect([sees('caption one'), ...now()]).toEqual([true, ...ONLY_THE_VIEWER]);
});

describe.each([
  ['its time is over', of([story('one', { expires_at: new Date(T0 + 4000).toISOString() })]), async () => { await wait(10_000); }],
  ['its person takes it back', of([story('one')]), async () => { await change({ user: of([]) }); }],
  ['the page closes the viewer, as one does while the app is not in front', of([story('one')]), async () => { await change({ open: false }); }],
])('when %s while the report is written', (_what, user, ends) => {
  it('the story, the sheet and the words stay, and the story goes when the sheet is closed', async () => {
    await open(user);
    await report();
    await press('Spam');
    await press('Next');
    await act(async () => { fireEvent.changeText(screen.getByLabelText('Additional report details (optional)'), 'half a sentence'); });
    await ends();
    await wait(2 * MOVE_MS);
    expect([sees('caption one'), ...now()]).toEqual([true, ...WITH_THE_SHEET]);
    expect(screen.getByLabelText('Additional report details (optional)').props.value).toBe('half a sentence');
    await press('Submit report');
    expect(mockReport.mock.calls.map(([sent]) => sent.subjectId)).toEqual(['one']);
    await press('Done');
    await wait(3 * MOVE_MS);
    expect([sees('caption one'), ...now().slice(1)]).toEqual([false, 'none', 'none', false]);
  });
});

it('whoever is blocked from the sheet is not shown any longer', async () => {
  await open();
  await report();
  await send();
  await press('Also block Ana');
  expect([mockBlockUser.mock.calls, ...now()]).toEqual([[['ana']], ...WITH_THE_SHEET]);
  await press('Done');
  await wait(3 * MOVE_MS);
  expect([sees('caption one'), sees('caption two'), ...now()]).toEqual([false, false, ...ALL_GONE]);
});

it('somebody else who signs in on this phone neither sees the words nor can send them', async () => {
  await open();
  await report();
  await press('Spam');
  await press('Next');
  await act(async () => { fireEvent.changeText(screen.getByLabelText('Additional report details (optional)'), 'my own words'); });
  mockSession = { userId: 'somebody else', sessionRevision: 2 };
  await change({});
  expect([screen.queryAllByLabelText('Additional report details (optional)').length, mockReport.mock.calls.length]).toEqual([0, 0]);
});

it('a story that comes up under the sheet is not counted as seen', async () => {
  await render(<Page first={of([story('one')])} />);
  await press('Report this story'); // before the viewer has come up
  await wait(3 * MOVE_MS);
  expect([viewed.mock.calls.length, ...now()]).toEqual([0, ...WITH_THE_SHEET]);
  await act(async () => { phone.back(); });
  await wait(MOVE_MS + 40);
  expect([viewed.mock.calls, ...now()]).toEqual([[['one']], ...ONLY_THE_VIEWER]);
});
