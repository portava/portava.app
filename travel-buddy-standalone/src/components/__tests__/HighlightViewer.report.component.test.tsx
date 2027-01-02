/**
 * Reporting somebody's highlight from the viewer, with the report sheet of the app. A highlight goes on after five
 * seconds, runs out, and some pages take the viewer away whenever the app is not in front, which is also so while
 * Android's photo library is open. None of that may cost the person the words of their report.
 *
 * The viewer, the report sheet and the pages are the real ones. Played are the server's answers and the phone
 * (iphoneSheets.tsx).
 */
import React from 'react';
import { Alert, AppState } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { MOVE_MS, phone, wait } from './iphoneSheets.tsx';
import { HighlightViewer } from '../HighlightViewer.tsx';
import { noteDiscoveryViewer, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import type { Highlight } from '../../services/highlights.ts';

// NOTE: intentionally exhaustive — the real observer, with a login of the test.
jest.mock('../../lib/supabase.ts', () => require('../../services/__tests__/observedAuthStub.ts'));
// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('./iphoneSheets.tsx').IphoneModal }));
// NOTE: intentionally exhaustive — react-native-safe-area-context needs a native provider.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — expo-av needs native modules.
jest.mock('expo-av', () => ({ ResizeMode: { COVER: 'cover' }, Video: () => null }));
// NOTE: intentionally exhaustive — expo-linear-gradient is a native view.
jest.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
// NOTE: intentionally exhaustive — expo-sharing reaches a native share sheet.
jest.mock('expo-sharing', () => ({ isAvailableAsync: async () => false, shareAsync: async () => {} }));
// NOTE: intentionally exhaustive — pictures and signed addresses come over the network.
jest.mock('../../services/mediaUrl.ts', () => ({ useHydratedMedia: () => ({ resolved: {}, sources: {}, loading: false }), hydrateMediaUrl: async (u: string) => u }));
// NOTE: intentionally exhaustive — as above.
jest.mock('../ui/DisplayMediaImage.tsx', () => ({ DisplayMediaImage: ({ onLoad }: { onLoad?: () => void }) => { require('react').useEffect(() => { onLoad?.(); }, []); return null; }, AvatarImage: () => null }));
// NOTE: intentionally exhaustive — has its own suite.
jest.mock('../SaveButton.tsx', () => ({ SaveButton: () => null }));
// NOTE: intentionally exhaustive — has its own suite.
jest.mock('../../features/highlights/actions/HighlightActionChips.tsx', () => ({ HighlightActionChips: () => null }));
const mockBack = jest.fn();
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useLocalSearchParams: () => ({ id: 'one' }), router: { push: () => {}, back: () => mockBack() } }));
let mockSession: { userId: string; isAuthed: boolean; configured: boolean; sessionRevision: number };
jest.mock('../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../context/SessionContext.tsx'), useSession: () => mockSession }));
let mockBlocked: ReadonlySet<string> = new Set();
const mockWatchers = new Set<() => void>();
const mockBlock = (next: string[]) => { mockBlocked = new Set(next); mockWatchers.forEach((seen) => seen()); };
// NOTE: intentionally exhaustive — the real list is read over the network; this one is shared by the viewer and the sheet as well.
jest.mock('../../context/BlockedIdsContext.tsx', () => ({
  useBlockedIds: () => ({
    blockerIds: new Set(), isLoading: false, loadFailed: false,
    blockedIds: require('react').useSyncExternalStore((seen: () => void) => { mockWatchers.add(seen); return () => { mockWatchers.delete(seen); }; }, () => mockBlocked),
    addBlock: (id: string) => mockBlock([...mockBlocked, id]), removeBlock: (id: string) => mockBlock([...mockBlocked].filter((one) => one !== id)),
  }),
}));
/** What the server shows at present. */
const mockOfAna = jest.fn<Highlight[], []>();
jest.mock('../../services/highlightDetail.ts', () => ({
  ...jest.requireActual('../../services/highlightDetail.ts'),
  fetchHighlightDetail: async () => (mockOfAna().length ? { ok: true, data: mockOfAna()[0] } : { ok: false, data: null, errorKind: 'not_found' }),
}));
jest.mock('../../services/highlights.ts', () => ({
  ...jest.requireActual('../../services/highlights.ts'), markHighlightViewed: async () => {},
  fetchFollowingHighlightsFeed: async () => ({ ok: true, nextCursor: null, data: mockOfAna().length ? [{ userId: mockOfAna()[0].ownerId, handle: 'ana', name: 'Ana', avatarUrl: null, highlights: mockOfAna() }] : [] }),
}));
jest.mock('../../services/messaging.ts', () => ({ ...jest.requireActual('../../services/messaging.ts'), markHighlightsViewed: async () => {} }));
jest.mock('../../hooks/useHighlightRingState.ts', () => ({ ...jest.requireActual('../../hooks/useHighlightRingState.ts'), markViewed: () => {}, invalidateHighlightCache: () => {} }));
jest.mock('../../services/engagementLikers.ts', () => ({ ...jest.requireActual('../../services/engagementLikers.ts'), getLikers: async () => ({ users: [], nextCursor: null, hasMore: false }) }));
const mockReport = jest.fn();
jest.mock('../../services/moderation.ts', () => ({ ...jest.requireActual('../../services/moderation.ts'), submitModerationReport: async (sent: unknown) => mockReport(sent) }));
const mockBlockUser = jest.fn();
jest.mock('../../services/blocks.ts', () => ({ ...jest.requireActual('../../services/blocks.ts'), blockUser: async (id: string) => mockBlockUser(id) }));
import HighlightPage from '../../../app/highlights/[id].tsx';
import { InboxFollowingHighlights } from '../../features/telegraph/inbox/InboxFollowingHighlights.tsx';

const ME = '10000000-0000-4000-a000-000000000001', ANA = '20000000-0000-4000-a000-000000000002', OTHER = '30000000-0000-4000-a000-000000000003';
const highlight = (id: string, over: Partial<Highlight> = {}) => ({
  id, ownerId: ANA, mediaUrl: `https://pictures.test/${id}`, mediaType: 'image/jpeg', videoDurationSeconds: null, caption: `Caption of ${id}`, locationName: null, locationCity: null,
  locationCountry: null, visibility: 'friends', expiresAt: null, createdAt: '2026-12-01T10:00:00.000Z', deletedAt: null,
  author: { id: ANA, handle: 'ana', name: 'Ana', avatarUrl: null }, viewCount: 4, likeCount: 2, viewedByMe: true, likedByMe: false, filterId: 'original', filterIntensity: 100, ...over,
}) as Highlight;
const closed = jest.fn();
/** Most pages: the viewer goes only when it asks for that itself. */
function Page({ of }: { of: Highlight[] }) {
  const [open, setOpen] = React.useState(true);
  return <HighlightViewer visible={open} highlights={of} currentUserId={ME} onClose={() => { closed(); setOpen(false); }} />;
}
const open = async (...of: Highlight[]) => { await render(<Page of={of} />); await wait(MOVE_MS + 40); };
/** Only what is drawn in a sheet that is really on the screen is found. */
const sees = (words: string | RegExp) => screen.queryAllByText(words).length > 0;
const press = (name: string) => act(async () => { fireEvent.press(screen.getByRole('button', { name })); });
const report = async () => { await act(async () => { fireEvent.press(screen.getByTestId('highlight-report')); }); await wait(MOVE_MS + 40); };
const details = () => screen.getByLabelText('Additional report details (optional)');
const write = async (words: string) => { await press('Spam'); await press('Next'); await act(async () => { fireEvent.changeText(details(), words); }); };
/** What lies on the screen, the sheet above it, and whether the phone still takes touches. */
const lies = () => [phone.page.up?.state ?? 'none', phone.page.up?.inside.up?.state ?? 'none', phone.frozen];
const now = () => [closed.mock.calls.length, ...lies()];
const ONLY_THE_VIEWER = [0, 'open', 'none', false], WITH_THE_SHEET = [0, 'open', 'open', false], ALL_GONE = [1, 'none', 'none', false];
/** The system tells the app where it stands. */
const listeners = new Set<(state: never) => void>();
const become = (state: string) => act(async () => { (AppState as { currentState: unknown }).currentState = state; listeners.forEach((listener) => listener(state as never)); });
const stateBefore = AppState.currentState;

beforeEach(() => {
  jest.useFakeTimers();
  phone.reset();
  mockSession = { userId: ME, isAuthed: true, configured: true, sessionRevision: 1 };
  setDiscoveryViewerFromSession(ME); seedObservedOwnerSession(ME, 'phone');
  mockBlocked = new Set();
  for (const mock of [closed, mockReport, mockBlockUser, mockBack, mockOfAna]) mock.mockReset();
  mockOfAna.mockReturnValue([highlight('one')]);
  mockReport.mockResolvedValue({ ok: true, reportId: 'r1' });
  mockBlockUser.mockResolvedValue({ ok: true });
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  listeners.clear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => { listeners.add(listener); return { remove: () => { listeners.delete(listener); } }; });
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
  jest.restoreAllMocks();
  (AppState as { currentState: unknown }).currentState = stateBefore;
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
});

it('is offered for the highlight of somebody else, and not for one’s own', async () => {
  await open(highlight('one'));
  expect(screen.queryAllByTestId('highlight-report').length).toBe(1);
  await cleanup();
  phone.reset();
  await open(highlight('mine', { ownerId: ME }));
  expect([sees('Caption of mine'), screen.queryAllByTestId('highlight-report').length]).toEqual([true, 0]);
});

it('sends the highlight that was on the screen, however long the words took, and then goes on', async () => {
  await open(highlight('one'), highlight('two'));
  await wait(1000);
  await report();
  await wait(30_000);
  await write('the same text every day');
  expect(now()).toEqual(WITH_THE_SHEET);
  await press('Submit report');
  expect(mockReport.mock.calls).toEqual([[{ subjectType: 'highlight', subjectId: 'one', category: 'spam', details: 'the same text every day', threadId: undefined, imageUrl: undefined }]]);
  expect([sees('Thanks. Our team will review this.'), jest.mocked(Alert.alert).mock.calls]).toEqual([true, []]);
  await press('Done');
  await wait(MOVE_MS + 40);
  expect([sees('Caption of one'), ...now()]).toEqual([true, ...ONLY_THE_VIEWER]);
  await wait(5000);
  expect(sees('Caption of two')).toBe(true);
});

it('a refused report is not thanked for, and its words stay', async () => {
  mockReport.mockResolvedValue({ ok: false, error: 'This content could not be found.' });
  await open(highlight('one'));
  await report();
  await write('the same text every day');
  await press('Submit report');
  expect(jest.mocked(Alert.alert).mock.calls.map((call) => call.slice(0, 2))).toEqual([['There was a problem', 'This content could not be found.']]);
  expect([sees('Thanks. Our team will review this.'), details().props.value]).toEqual([false, 'the same text every day']);
});

it('the way back closes the sheet first', async () => {
  await open(highlight('one'));
  await report();
  await act(async () => { phone.back(); });
  await wait(MOVE_MS + 40);
  expect([sees('Caption of one'), ...now()]).toEqual([true, ...ONLY_THE_VIEWER]);
});

it('whoever is blocked from the sheet is not shown any longer', async () => {
  await open(highlight('one'), highlight('two'));
  await report();
  await write('again and again');
  await press('Submit report');
  await press('Also block Ana');
  expect([mockBlockUser.mock.calls, ...now()]).toEqual([[[ANA]], ...WITH_THE_SHEET]);
  await press('Done');
  await wait(3 * MOVE_MS);
  expect([sees('Caption of one'), sees('Caption of two'), ...now()]).toEqual([false, false, ...ALL_GONE]);
});

it('somebody who does not show a name is called by the handle', async () => {
  await open(highlight('one', { author: { id: ANA, handle: 'ana', name: null, avatarUrl: null } }));
  expect(sees('@ana')).toBe(true);
  await report();
  await write('again and again');
  await press('Submit report');
  expect(sees('Also block @ana')).toBe(true);
});

it('pressed while another list is coming up, it stays away, and the highlight goes on once that list is closed', async () => {
  await open(highlight('one'), highlight('two'));
  await act(async () => { fireEvent.press(screen.getByText('2')); });
  await act(async () => { fireEvent.press(screen.getByTestId('highlight-report')); });
  await wait(3 * MOVE_MS);
  expect([sees("What's the issue?"), ...now()]).toEqual([false, ...WITH_THE_SHEET]);
  await act(async () => { phone.back(); });
  await wait(5000 + MOVE_MS);
  expect([sees('Caption of two'), ...now()]).toEqual([true, ...ONLY_THE_VIEWER]);
});

const pages: Record<string, () => Promise<void>> = {
  'the page of one highlight': async () => { await render(<HighlightPage />); },
  'the strip of the inbox': async () => { await render(<InboxFollowingHighlights viewerId={ME} excluded={new Set()} />); await wait(20); await press("View Ana's highlights"); },
};
const happens: Record<string, () => Promise<unknown>> = {
  'the photo library or a question of the system lay above the app': async () => { await become('inactive'); await become('background'); await wait(10_000); await become('active'); },
  'its time has run out': () => wait(70_000),
  'the login could not be renewed for a moment': async () => {
    await act(async () => { noteDiscoveryViewer('anon'); });
    await wait(1000);
    await act(async () => { setDiscoveryViewerFromSession(ME); }); // the next request that gets through
  },
};
describe.each(Object.keys(pages))('opened from %s', (page) => {
  const begin = async () => {
    mockOfAna.mockReturnValue([highlight('one', { expiresAt: new Date(Date.now() + 60_000).toISOString() })]);
    await pages[page]();
    await wait(MOVE_MS + 40);
    await report();
    await write('half a sentence');
    mockOfAna.mockReturnValue([]); // by now it may not be seen any more
  };

  it.each(Object.keys(happens))('the words stay when %s, and can still be sent', async (what) => {
    await begin();
    await happens[what]();
    await wait(2 * MOVE_MS);
    expect([sees('Caption of one'), details().props.value, ...lies()]).toEqual([true, 'half a sentence', 'open', 'open', false]);
    await press('Submit report');
    expect(mockReport.mock.calls.map(([sent]) => [sent.subjectType, sent.subjectId, sent.details])).toEqual([['highlight', 'one', 'half a sentence']]);
    await press('Done');
    await wait(3 * MOVE_MS);
    await wait(70_000); // whatever is asked anew, it has run out by then
    expect([sees('Caption of one'), ...lies()]).toEqual([false, 'none', 'none', false]);
  });

  it('somebody else who signs in on this phone neither sees the words nor can send them', async () => {
    await begin();
    await act(async () => {
      mockSession = { ...mockSession, userId: OTHER, sessionRevision: 2 };
      setDiscoveryViewerFromSession(OTHER); seedObservedOwnerSession(OTHER, 'phone');
    });
    const left = { includeHiddenElements: true };
    expect([screen.queryAllByText('Caption of one', left).length, screen.queryAllByDisplayValue('half a sentence', left).length, mockReport.mock.calls.length]).toEqual([0, 0, 0]);
  });
});
