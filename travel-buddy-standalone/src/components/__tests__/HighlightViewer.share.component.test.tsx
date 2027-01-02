/**
 * The share button of the highlight viewer, pressed as a person presses it.
 *
 * The viewer, the way to a private file, the download and the cache are the real ones. Played are the answers of the
 * servers and the phone itself: its sheets (iphoneSheets.tsx), its files and its share sheet (sharePhone.ts). What
 * counts is what the share sheet was given, how often, what is left in the cache, and what the person was told.
 */
import React from 'react';
import { readdirSync } from 'node:fs';
import { AccessibilityInfo, Alert, AppState, Text } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { MOVE_MS, phone, wait } from './iphoneSheets.tsx';
import { anew, pictureOf, sharePhone } from '../../services/__tests__/sharePhone.ts';
import { video } from '../../lib/media/__tests__/handMadeVideo.ts';
import { POST_REFERENCE_MEDIA_TYPE } from '../../constants/postReference.ts';
import { _resetBatchSignCache, _setTestSignTokenProvider } from '../../lib/batchSignMedia.ts';
import { noteDiscoveryViewer, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, observedOwnerAccessToken, seedObservedOwnerSession } from '../../services/__tests__/observedOwnerSessionFixture.ts';
import { HighlightViewer } from '../HighlightViewer.tsx';
import type { Highlight } from '../../services/highlights.ts';

jest.mock('expo-file-system/legacy', () => require('../../services/__tests__/sharePhone.ts').legacyFiles);
jest.mock('expo-file-system', () => require('../../services/__tests__/sharePhone.ts').files);
jest.mock('expo-image-manipulator', () => require('../../services/__tests__/sharePhone.ts').pictures);
jest.mock('expo-sharing', () => require('../../services/__tests__/sharePhone.ts').sharing);
// NOTE: intentionally exhaustive — Expo's fetch is native code; the test answers in its place.
jest.mock('expo/fetch', () => ({ fetch: (uri: string, init: RequestInit) => mockDownload(uri, init) }));
// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('./iphoneSheets.tsx').IphoneModal }));
// NOTE: intentionally exhaustive — react-native-safe-area-context needs a native provider.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive — expo-av needs native modules.
jest.mock('expo-av', () => ({ ResizeMode: { COVER: 'cover' }, Video: () => null }));
// NOTE: intentionally exhaustive — expo-linear-gradient is a native view.
jest.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
// NOTE: intentionally exhaustive — pictures come over the network.
jest.mock('../ui/DisplayMediaImage.tsx', () => ({ DisplayMediaImage: ({ onLoad }: { onLoad?: () => void }) => { require('react').useEffect(() => { onLoad?.(); }, []); return null; }, AvatarImage: () => null }));
// NOTE: intentionally exhaustive — has its own suite.
jest.mock('../PostReferenceCard.tsx', () => ({ PostReferenceCard: () => null }));
// NOTE: intentionally exhaustive — has its own suite.
jest.mock('../../features/highlights/actions/HighlightActionChips.tsx', () => ({ HighlightActionChips: () => null }));
const mockPushed: string[] = [];
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), useLocalSearchParams: () => ({ id: 'h-1' }), router: { push: (to: string) => { mockPushed.push(to); }, back: () => {} } }));
let mockReplied: (answer: unknown) => void;
jest.mock('../../services/highlightReply.ts', () => ({ ...jest.requireActual('../../services/highlightReply.ts'), sendHighlightReply: () => new Promise((resolve) => { mockReplied = resolve; }) }));
jest.mock('../../services/highlightDetail.ts', () => ({ ...jest.requireActual('../../services/highlightDetail.ts'), fetchHighlightDetail: jest.fn() }));
const mockOfAna = jest.fn<Highlight[], []>();
jest.mock('../../services/highlights.ts', () => ({
  ...jest.requireActual('../../services/highlights.ts'), markHighlightViewed: async () => {}, fetchUserHighlights: async () => ({ ok: true, data: mockOfAna() }),
  fetchFollowingHighlightsFeed: async () => ({ ok: true, nextCursor: null, data: [{ userId: mockOfAna()[0]?.ownerId, handle: 'ana', name: 'Ana', avatarUrl: null, highlights: mockOfAna() }] }),
}));
jest.mock('../../services/follows.ts', () => ({ ...jest.requireActual('../../services/follows.ts'), getMyFollowing: async () => ({ ok: true, data: [{ id: mockOfAna()[0]?.ownerId, handle: 'ana', name: 'Ana', avatarUrl: null }] }), getMyFollowers: async () => ({ ok: true, data: [] }) }));
jest.mock('../../services/collections.ts', () => ({ ...jest.requireActual('../../services/collections.ts'), checkSaved: async () => ({ ok: true, saved: false, collectionIds: [] }), readCollections: async () => ({ ok: true, data: [] }) }));
let mockMe: string;
jest.mock('../../context/SessionContext.tsx', () => ({ ...jest.requireActual('../../context/SessionContext.tsx'), useSession: () => ({ userId: mockMe, isAuthed: true, configured: true, sessionRevision: 1 }) }));
jest.mock('../../services/messaging.ts', () => ({ ...jest.requireActual('../../services/messaging.ts'), markHighlightsViewed: async () => {} }));
jest.mock('../../services/apiToken.ts', () => ({ ...jest.requireActual('../../services/apiToken.ts'), freshToken: jest.fn(), isCurrentSessionToken: async () => true }));
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { ...jest.requireActual('../../lib/supabase.ts'), isSupabaseConfigured: true, supabase: { auth: { listeners, stopAutoRefresh() {}, onAuthStateChange: (listener: unknown) => { listeners.add(listener); return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } }; } } } };
});
import { freshToken } from '../../services/apiToken.ts';
import { fetchHighlightDetail } from '../../services/highlightDetail.ts';
import HighlightPage from '../../../app/highlights/[id].tsx';
import CirclePage from '../../../app/circle.tsx';
import { InboxFollowingHighlights } from '../../features/telegraph/inbox/InboxFollowingHighlights.tsx';
import { useHighlightRingState } from '../../hooks/useHighlightRingState.ts';
import { useInputAccountEpoch } from '../../platform/input-assistance/hooks/useInputAccountEpoch.ts';

const ME = '10000000-0000-4000-a000-000000000001', ANA = '20000000-0000-4000-a000-000000000002', OTHER = '30000000-0000-4000-a000-000000000003';
const highlight = (id: string, over: Partial<Highlight> = {}) => ({
  id, ownerId: ANA, mediaUrl: `post-media/${ANA}/${id}.jpg`, mediaType: 'image/jpeg', videoDurationSeconds: null, caption: `Caption of ${id}`, locationName: null,
  locationCity: null, locationCountry: null, visibility: 'public', expiresAt: null, createdAt: '2026-12-01T10:00:00.000Z', deletedAt: null, author: null,
  viewCount: 0, likeCount: 0, viewedByMe: true, likedByMe: false, filterId: 'original', filterIntensity: 100, ...over,
}) as Highlight;
const [one, two] = [highlight('h-1'), highlight('h-2')];

/** What the app asked our server for, and the way to answer it. */
let downloads: Array<{ uri: string; init: RequestInit; answer: (response: Response) => Promise<void> }>;
let signs: string[][];
function mockDownload(uri: string, init: RequestInit): Promise<Response> {
  return new Promise((resolve, reject) => {
    init.signal!.addEventListener('abort', () => reject(new Error('Fetch request has been canceled')));
    downloads.push({ uri, init, answer: async (response) => { await act(async () => { resolve(response); }); await wait(60); } });
  });
}
const file = (bytes: Buffer) => new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/jpeg', 'content-length': String(bytes.length) } });
const refusal = (status: number) => new Response('{"error":"forbidden","message":"Not authorized for this media"}', { status });

const closed = jest.fn();
let show: (open: boolean) => void;
/** The page: it closes the viewer when it is told to. */
function Page({ of, start = 0 }: { of: Highlight[]; start?: number }) {
  const [open, setOpen] = React.useState(true);
  show = setOpen;
  return <HighlightViewer visible={open} highlights={of} startIndex={start} currentUserId={ME} onClose={() => { closed(); setOpen(false); }} />;
}
const open = async (...of: Highlight[]) => { const view = await render(<Page of={of} />); await wait(MOVE_MS + 40); return view; };
const button = () => screen.queryByLabelText('Share this highlight');
/** The person closes the share sheet, and it has gone. */
const closeSheet = async () => { await act(async () => { sharePhone.sheets[0].close(); }); await wait(600); };
/** A finger on the picture. */
const touch = () => act(async () => { fireEvent(screen.getByText('Caption of h-1'), 'touchStart'); });
const press = async (label = 'Share this highlight') => { await act(async () => { fireEvent.press(screen.getByLabelText(label)); }); await wait(20); };
const sees = (words: string) => screen.queryByText(words) !== null;
const alerts = () => jest.mocked(Alert.alert).mock.calls.map(([title, message]) => `${title}: ${message}`);
/** Files, without the empty folder of the picture functions. */
const left = () => sharePhone.left().filter((name) => !name.endsWith('/'));
/** The system tells the app where it stands. */
const listeners = new Set<(state: never) => void>();
const become = (state: string) => act(async () => { (AppState as { currentState: unknown }).currentState = state; listeners.forEach((listener) => listener(state as never)); });
const token = (n: number) => `${observedOwnerAccessToken(ME, 'phone')}${n}`;
const saved = { fetch: globalThis.fetch, base: process.env.EXPO_PUBLIC_API_BASE_URL, state: AppState.currentState };

beforeEach(() => {
  jest.useFakeTimers();
  phone.reset(); sharePhone.reset(); closed.mockReset(); mockPushed.length = 0;
  // The share sheet lies in the sheet on top, as every sheet of an iPhone does.
  sharePhone.above = (up) => {
    let top = phone.page.up!;
    while (top.inside.up && top.inside.up.over) top = top.inside.up;
    top.inside.up = up ? { state: 'open' } as never : null;
  };
  downloads = []; signs = [];
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const { urls } = JSON.parse(String(init.body)) as { urls: string[] };
    signs.push(urls);
    return new Response(JSON.stringify({ signed: Object.fromEntries(urls.map((url) => [url, `/api/media/file/${url}?viewer=${ME}`])), ttlSeconds: 3600 }));
  }) as typeof fetch;
  setDiscoveryViewerFromSession(ME); seedObservedOwnerSession(ME, 'phone');
  _setTestSignTokenProvider(async () => token(1));
  jest.mocked(freshToken).mockReset().mockResolvedValue(token(1));
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  listeners.clear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => { listeners.add(listener); return { remove: () => { listeners.delete(listener); } }; });
  mockMe = ME; mockOfAna.mockReset().mockReturnValue([one]);
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers(); jest.restoreAllMocks();
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); _setTestSignTokenProvider(null); _resetBatchSignCache();
  globalThis.fetch = saved.fetch; (AppState as { currentState: unknown }).currentState = saved.state;
  if (saved.base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = saved.base;
});
afterAll(() => sharePhone.reset());

it('hands a file of this phone to the share sheet, with a neutral name and without what the picture said about its place', async () => {
  await open(one, two);
  await press();
  expect(downloads.map(({ uri, init }) => [uri, init.headers, init.redirect, init.credentials])).toEqual([[`https://api.test/api/media/file/${one.mediaUrl}?viewer=${ME}`, { Authorization: `Bearer ${token(1)}` }, 'error', 'omit']]);
  await downloads[0].answer(file(pictureOf('a beach')));
  expect(sharePhone.sheets).toHaveLength(1);
  const [{ uri, options, content }] = sharePhone.sheets;
  expect(uri).toMatch(/^file:\/\/\S+\/highlight\.jpg$/);
  expect(uri).not.toMatch(new RegExp(`${ANA}|${ME}|h-1|post-media`));
  expect([options, content]).toEqual([{ mimeType: 'image/jpeg', UTI: 'public.jpeg' }, anew('jpeg', 'a beach')]);
  await closeSheet();
  // The other app may read it only now. It stays, alone, until it is old enough.
  expect(left()).toEqual(['highlight-share/highlight.jpg']);
  expect(alerts()).toEqual([]);
});

it('what earlier shares left goes with the next one, once nobody can still be reading it', async () => {
  const folder = (minutes: number) => `highlight-share-${Date.now() - minutes * 60_000}-1`;
  const [old, young] = [folder(61), folder(59)];
  for (const name of [old, young]) sharePhone.put(`${name}/highlight.jpg`);
  await open(one, two);
  await press();
  expect(readdirSync(sharePhone.root.slice('file://'.length))).toEqual([young]);
});

it('a video goes as a video', async () => {
  await open(highlight('film', { mediaType: 'video', mediaUrl: `post-media/${ANA}/film.mov` }));
  await press();
  await downloads[0].answer(file(video({ brand: 'qt  ' }).file));
  const [{ uri, options, content }] = sharePhone.sheets;
  expect([uri.split('/').at(-1), options]).toEqual(['highlight.mov', { mimeType: 'video/quicktime', UTI: 'com.apple.quicktime-movie' }]);
  expect(content.includes('48.8577')).toBe(false);
});

describe('pressed more than once', () => {
  it('there is one download and one share sheet', async () => {
    await open(one, two);
    await act(async () => { const share = screen.getByLabelText('Share this highlight'); fireEvent.press(share); fireEvent.press(share); fireEvent.press(share); });
    await wait(500);
    await press();
    await downloads[0].answer(file(pictureOf('a beach')));
    await press();
    expect([downloads.length, sharePhone.sheets.length, signs.length]).toEqual([1, 1, 1]);
    // Closed, it can be shared again at once, for instance to somebody else, and the first time has no say in it any more.
    await closeSheet();
    await press();
    await wait(7000);
    expect([sees('Caption of h-1'), button()!.props.accessibilityState.busy, downloads[1].init.signal!.aborted]).toEqual([true, true, false]);
    await downloads[1].answer(file(pictureOf('a beach')));
    expect([sharePhone.sheets.length, sees('Caption of h-1')]).toEqual([2, true]);
  });

  it('also when the share sheet has gone without a word, as on an iPhone after an app was chosen and left', async () => {
    await open(one, two);
    await press();
    await downloads[0].answer(file(pictureOf('a beach')));
    await wait(30_000);
    await act(async () => { sharePhone.sheets[0].vanish(); });
    await press();
    await downloads[1].answer(file(pictureOf('a beach')));
    expect(sharePhone.sheets).toHaveLength(2);
    await wait(2000);
    await closeSheet(); // it may still say so later
    await wait(20_000);
    expect([sees('Caption of h-1'), closed.mock.calls.length]).toEqual([true, 0]);
  });
});

describe('while the file comes', () => {
  it('the button is busy, also for a screen reader, and the viewer waits for it', async () => {
    await open(one, two);
    await wait(4000);
    const announce = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockClear();
    const turns = () => button()!.children.some((sign) => typeof sign !== 'string' && sign.type === 'ActivityIndicator');
    expect([button()!.props.accessibilityState, turns()]).toEqual([{ busy: false, disabled: false }, false]);
    await press();
    await press();
    await wait(30_000);
    expect([button()!.props.accessibilityState, turns()]).toEqual([{ busy: true, disabled: true }, true]);
    expect(announce.mock.calls).toEqual([['Getting it ready to share']]);
    expect(sees('Caption of h-1')).toBe(true);
    await downloads[0].answer(file(pictureOf('a beach')));
    expect(button()!.props.accessibilityState).toEqual({ busy: false, disabled: false });
    await closeSheet();
    await wait(5300);
    expect(sees('Caption of h-1')).toBe(true);
    await wait(200);
    expect(sees('Caption of h-2')).toBe(true);
  });

  it('it is given up after a minute, and the person is told', async () => {
    await open(one, two);
    await press();
    await wait(60_100);
    expect(alerts()).toEqual(['Could not share: This took too long. Please check your connection and try again.']);
    expect(downloads[0].init.signal!.aborted).toBe(true);
    await downloads[0].answer(file(pictureOf('too late')));
    expect([sharePhone.sheets, left()]).toEqual([[], []]);
    await wait(5100);
    expect(sees('Caption of h-2')).toBe(true);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['goes on to the next highlight', () => press('Next highlight')],
    ['goes back', () => press('Previous highlight')],
    ['closes the viewer', () => press('Close highlights')],
    ['closes it with the back button of Android', async () => act(async () => { phone.back(); })],
    ['leaves the page, which closes it', async () => act(async () => { show(false); })],
    ['leaves the screen', async () => cleanup()],
    ['signs out', async () => act(async () => { setDiscoveryViewerFromSession(null); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(undefined); })],
    ['signs in as somebody else', async () => act(async () => { setDiscoveryViewerFromSession(OTHER); seedObservedOwnerSession(OTHER, 'phone'); })],
  ])('the person %s: the download stops, no share sheet comes, and nothing is left', async (_name, leave) => {
    await render(<Page start={1} of={[one, two, highlight('h-3')]} />); // so that one can go back as well
    await wait(MOVE_MS + 40);
    await press();
    expect(downloads).toHaveLength(1);
    await leave();
    expect(downloads[0].init.signal!.aborted).toBe(true);
    await downloads[0].answer(file(pictureOf('too late')));
    await wait(70_000);
    expect([sharePhone.sheets, left(), alerts()]).toEqual([[], [], []]);
  });

  it('a file that is just being written then goes as well', async () => {
    await open(one, two);
    let written!: () => void;
    sharePhone.pictures = () => new Promise<void>((resolve) => { written = resolve; });
    await press();
    await downloads[0].answer(file(pictureOf('too late')));
    expect(left()).toEqual(['highlight-share/loaded.jpg']);
    await press('Next highlight');
    await act(async () => { written(); });
    await wait(100);
    expect([sharePhone.sheets, left(), alerts()]).toEqual([[], [], []]);
  });

  it('it is never shared as another one', async () => {
    await open(one, two);
    await press();
    await press('Next highlight');
    await press();
    await downloads[0].answer(file(pictureOf('the first')));
    expect(sharePhone.sheets).toEqual([]);
    await downloads[1].answer(file(pictureOf('the second')));
    expect(downloads.map(({ uri }) => uri.includes('/h-2.jpg'))).toEqual([false, true]);
    expect(sharePhone.sheets.map(({ content }) => content)).toEqual([anew('jpeg', 'the second')]);
  });

  it('it ends when the highlight is not for everybody any more', async () => {
    const view = await open(one, two);
    await press();
    await view.rerender(<Page of={[{ ...one, visibility: 'circle_only' }, two]} />);
    expect([button(), downloads[0].init.signal!.aborted]).toEqual([null, true]);
    await downloads[0].answer(file(pictureOf('a beach')));
    expect([sharePhone.sheets, left()]).toEqual([[], []]);
  });

  it('a login that cannot be renewed for a moment is no change of account', async () => {
    await open(one, two);
    await press();
    await act(async () => { noteDiscoveryViewer('anon'); });
    await downloads[0].answer(file(pictureOf('a beach')));
    expect(sharePhone.sheets).toHaveLength(1);
  });
});

describe('under the share sheet', () => {
  it('the viewer stays, also after the last highlight, and an iPhone still takes touches', async () => {
    await open(one);
    await press();
    await downloads[0].answer(file(pictureOf('a beach')));
    await wait(60_000);
    expect([closed.mock.calls.length, phone.page.up?.state, phone.frozen]).toEqual([0, 'open', false]);
    await closeSheet();
    await wait(5000 + 2 * MOVE_MS);
    expect([closed.mock.calls.length, phone.page.up?.state ?? 'none', phone.frozen]).toEqual([1, 'none', false]);
  });

  it.each(['Next highlight', 'Close highlights'])('"%s" pressed while it comes up does nothing', async (label) => {
    await open(one, two);
    await press();
    await downloads[0].answer(file(pictureOf('a beach')));
    for (const later of [0, 2500]) { await wait(later); await act(async () => { fireEvent.press(screen.getByLabelText(label)); }); }
    expect([sees('Caption of h-1'), closed.mock.calls.length, phone.frozen]).toEqual([true, 0, false]);
    await closeSheet();
    await press(label);
    expect([sees('Caption of h-1'), closed.mock.calls.length]).toEqual([false, label === 'Close highlights' ? 1 : 0]);
  });

  it('the viewer goes on with the next touch when an iPhone did not say that the share sheet has closed', async () => {
    await open(one, two);
    await press();
    await downloads[0].answer(file(pictureOf('a beach')));
    await wait(10_000);
    await act(async () => { sharePhone.sheets[0].vanish(); });
    await wait(10_000);
    expect(sees('Caption of h-1')).toBe(true);
    await touch();
    await wait(5100);
    expect(sees('Caption of h-2')).toBe(true);
  });

  // Otherwise the share sheet would come up over the list, and closing the list would close it instead.
  it.each<[string, string, string]>([['who likes it', '2', 'Close list'], ['the collections it can be saved to', 'Save to collection', 'Close collections']])('a list opened while the file comes ends the share: %s', async (_name, opens, closes) => {
    await open(highlight('h-1', { likeCount: 2 }), two);
    await press();
    await act(async () => { fireEvent.press(screen.queryByLabelText(opens) ?? screen.getByText(opens)); });
    await wait(MOVE_MS + 40);
    expect(downloads[0].init.signal!.aborted).toBe(true);
    await downloads[0].answer(file(pictureOf('a beach')));
    await wait(10_000); // nor does the viewer go on under the list
    expect([screen.queryByLabelText(closes) !== null, sharePhone.sheets, left(), alerts()]).toEqual([true, [], [], []]);
    await press(closes);
    await wait(MOVE_MS + 40);
    expect([sees('Caption of h-1'), phone.page.up?.state, phone.frozen]).toEqual([true, 'open', false]);
    // Pressed again, it is shared.
    await press();
    await downloads[1].answer(file(pictureOf('a beach')));
    expect([sharePhone.sheets.length, phone.frozen]).toEqual([1, false]);
  });

  // A list of highlights loses the ones whose time runs out, also while the viewer shows them.
  it('the viewer stays when its highlight runs out, and goes when the share sheet has closed', async () => {
    const view = await open(one);
    await press();
    await downloads[0].answer(file(pictureOf('a beach')));
    await view.rerender(<Page of={[]} />);
    await wait(10_000);
    expect([sees('Caption of h-1'), phone.page.up?.state, phone.frozen]).toEqual([true, 'open', false]);
    await closeSheet();
    await wait(2 * MOVE_MS);
    expect([sees('Caption of h-1'), phone.page.up?.state ?? 'none', phone.frozen]).toEqual([false, 'none', false]);
  });

  it('a share keeps the place in the list', async () => {
    await open(one, two);
    await press('Next highlight');
    await press();
    await downloads[0].answer(file(pictureOf('a beach')));
    await closeSheet();
    await wait(1000);
    expect([sees('Caption of h-2'), closed.mock.calls.length]).toEqual([true, 0]);
  });

  const goes: Record<string, () => Promise<unknown>> = {
    'has closed': () => closeSheet(),
    'has gone without a word, and the person touches the viewer': async () => { await act(async () => { sharePhone.sheets[0].vanish(); }); await touch(); },
  };
  it.each(['had closed before', ...Object.keys(goes)])('the answer to a reply closes the viewer when the share sheet %s', async (how) => {
    await open(one, two);
    await press('Reply to this highlight');
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText('Send a reply…'), 'Lovely!'); });
    await press('Send');
    await press();
    await downloads[0].answer(file(pictureOf('a beach')));
    if (!goes[how]) await goes['has closed']();
    await act(async () => { mockReplied({ state: 'sent', threadId: 'thread' }); });
    await wait(4000);
    if (goes[how]) {
      expect([closed.mock.calls.length, phone.page.up?.state, phone.frozen, mockPushed]).toEqual([0, 'open', false, []]);
      await goes[how]();
      await wait(3000);
    }
    expect([closed.mock.calls.length, phone.page.up?.state ?? 'none', phone.frozen, mockPushed]).toEqual([1, 'none', false, ['/messages/thread']]);
  });

  it('what waits for the share sheet is forgotten when the account changes', async () => {
    await open(one, two);
    await press('Reply to this highlight');
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText('Send a reply…'), 'Lovely!'); });
    await press('Send');
    await press();
    await downloads[0].answer(file(pictureOf('a beach')));
    await act(async () => { mockReplied({ state: 'sent', threadId: 'thread' }); });
    await act(async () => { setDiscoveryViewerFromSession(OTHER); seedObservedOwnerSession(OTHER, 'phone'); });
    await closeSheet();
    await press(); // this one cannot work, and ends
    await wait(3000);
    expect([closed.mock.calls.length, mockPushed]).toEqual([0, []]);
  });

  /** An avatar that has its ring, and with it the viewer, only as long as there are highlights: the list of chats, a trip, an event. */
  function Ringed() {
    const ring = useHighlightRingState(ANA);
    const [viewing, setViewing] = React.useState(false);
    if (!ring?.hasActive) return <Text>Ana</Text>;
    return <><Text onPress={() => setViewing(true)}>Highlights of Ana</Text><HighlightViewer visible={viewing} highlights={ring.highlights} currentUserId={ME} onClose={() => setViewing(false)} /></>;
  }
  /** Pulse and Discovery start anew when the answers for the person may have changed. */
  const Anew = () => <Ringed key={useInputAccountEpoch()} />;
  const pages: Record<string, () => Promise<void>> = {
    'the page of one highlight': async () => {
      jest.mocked(fetchHighlightDetail).mockImplementation(async () => (mockOfAna().length ? { ok: true, data: mockOfAna()[0] } : { ok: false, data: null, errorKind: 'not_found' }));
      await render(<HighlightPage />);
    },
    'the strip of the inbox': async () => { await render(<InboxFollowingHighlights viewerId={ME} excluded={new Set()} />); await wait(20); await press("View Ana's highlights"); },
    'the page of a circle': async () => { await render(<CirclePage />); await wait(20); await act(async () => { fireEvent(screen.getByLabelText('Open highlights for Ana'), 'accessibilityAction', { nativeEvent: { actionName: 'activate' } }); }); },
    'an avatar with a ring': async () => { await render(<Anew />); await wait(20); await act(async () => { fireEvent.press(screen.getByText('Highlights of Ana')); }); },
  };
  const happens: Record<string, () => Promise<unknown>> = {
    'the phone was locked': async () => { await become('inactive'); await become('background'); await wait(10_000); await become('active'); },
    'a question of the system lay above it': async () => { await become('inactive'); await wait(1000); await become('active'); },
    'its time has run out': () => wait(70_000),
    'the login could not be renewed for a moment': () => act(async () => { noteDiscoveryViewer('anon'); }),
  };
  describe.each(Object.keys(pages))('opened from %s', (page) => {
    const share = async () => {
      mockOfAna.mockReturnValue([{ ...one, expiresAt: new Date(Date.now() + 60_000).toISOString() }]);
      await pages[page]();
      await wait(MOVE_MS + 40);
      await press();
      await downloads[0].answer(file(pictureOf('a beach')));
      mockOfAna.mockReturnValue([]); // by now it may not be seen any more
      await wait(3000);
    };
    it.each(Object.keys(happens).flatMap((what) => Object.keys(goes).map((how) => [what, how])))('the viewer stays when %s, and the app still takes touches when the share sheet %s', async (what, how) => {
      await share();
      await happens[what]();
      await wait(2 * MOVE_MS);
      expect([sees('Caption of h-1'), phone.page.up?.state, phone.frozen]).toEqual([true, 'open', false]);
      await goes[how]();
      await wait(2000 + 2 * MOVE_MS);
      await wait(70_000); // whatever is asked anew, it has run out by then
      expect([sees('Caption of h-1'), phone.page.up?.state ?? 'none', phone.frozen]).toEqual([false, 'none', false]);
    });

    it('what the earlier account saw goes at once when somebody else signs in, also under the share sheet', async () => {
      await share();
      await act(async () => { mockMe = OTHER; setDiscoveryViewerFromSession(OTHER); seedObservedOwnerSession(OTHER, 'phone'); });
      expect(screen.queryByText('Caption of h-1', { includeHiddenElements: true })).toBeNull();
    });
  });

  it('what was typed on that page is still there after a share', async () => {
    jest.mocked(fetchHighlightDetail).mockResolvedValue({ ok: true, data: one });
    await render(<HighlightPage />);
    await wait(MOVE_MS + 40);
    await press('Reply to this highlight');
    await act(async () => { fireEvent.changeText(screen.getByPlaceholderText('Send a reply…'), 'Lovely!'); });
    await press();
    await downloads[0].answer(file(pictureOf('a beach')));
    await closeSheet();
    await wait(2000);
    expect(screen.queryByPlaceholderText('Send a reply…')?.props.value).toBe('Lovely!');
  });
});

describe('when it does not work', () => {
  it('an address that has run out is asked for anew, once, with a fresh login', async () => {
    await open(one, two);
    jest.mocked(freshToken).mockResolvedValueOnce(token(1)).mockResolvedValue(token(2));
    await press();
    await downloads[0].answer(refusal(401));
    expect(signs).toEqual([[one.mediaUrl], [one.mediaUrl]]);
    expect(downloads[1].init.headers).toEqual({ Authorization: `Bearer ${token(2)}` });
    await downloads[1].answer(file(pictureOf('a beach')));
    expect([sharePhone.sheets.length, alerts()]).toEqual([1, []]);
  });

  it.each<[string, () => Promise<void>, string]>([
    ['the server refuses twice', async () => { await downloads[0].answer(refusal(403)); await downloads[1].answer(refusal(403)); }, 'This photo or video is not available.'],
    ['an error comes as a success', () => downloads[0].answer(file(Buffer.from('{"error":"forbidden","message":"Not authorized for this media"}'))), 'This photo or video could not be loaded. Please try again later.'],
    ['the server is in trouble', () => downloads[0].answer(new Response('Bad Gateway', { status: 502 })), 'This photo or video could not be loaded. Please try again later.'],
    ['the connection breaks off', () => downloads[0].answer(new Response('\xff\xd8\xff only a part of it', { headers: { 'content-length': '5000' } })), 'Please check your connection and try again.'],
    ['the phone is full', async () => { sharePhone.room = 5_000_000; await downloads[0].answer(file(pictureOf('a beach'))); }, 'It could not be saved on this device. Please check that there is enough free space.'],
    ['a video may say where it was recorded', () => downloads[0].answer(file(Buffer.from('\x1aE\xdf\xa3 webm LOCATION', 'latin1'))), 'This video may say where it was filmed, so it cannot be shared.'],
    ['the share sheet does not open', async () => { sharePhone.sheet = async () => { throw new Error('Failed to share the file'); }; await downloads[0].answer(file(pictureOf('a beach'))); }, 'Sharing did not open. Please try again.'],
  ])('%s: nothing is shared, nothing is left, and the person hears why', async (_name, happens, message) => {
    await open(one, two);
    await press();
    await happens();
    await wait(100);
    expect([sharePhone.sheets, left(), alerts()]).toEqual([[], [], [`Could not share: ${message}`]]);
    // The viewer goes on, and the button works again.
    expect(button()!.props.accessibilityState).toEqual({ busy: false, disabled: false });
    await wait(5100);
    expect(sees('Caption of h-2')).toBe(true);
  });

  it('a phone that has no share sheet says so, and nothing is loaded', async () => {
    sharePhone.available = false;
    await open(one, two);
    await press();
    expect([downloads, signs, sharePhone.sheets, alerts()]).toEqual([[], [], [], ['Sharing not available on this device: undefined']]);
  });

  it('a phone without a connection', async () => {
    globalThis.fetch = async () => { throw new TypeError('Network request failed'); };
    await open(one, two);
    await press();
    expect([downloads, sharePhone.sheets, left(), alerts()]).toEqual([[], [], [], ['Could not share: Please check your connection and try again.']]);
  });
});

describe('who may share', () => {
  it.each<[string, Partial<Highlight>, boolean]>([
    ['a public one of somebody else', {}, true],
    ['one for travelers nearby', { visibility: 'travelers_nearby' }, true],
    ['one for followers', { visibility: 'circle_only' }, false],
    ['one for a trip', { visibility: 'trip_only' }, false],
    ['a private one', { visibility: 'private' }, false],
    ['one with a visibility that nobody knows', { visibility: 'friends' as never }, false],
    ['the own one', { ownerId: ME }, false],
    ['the copy of a post', { mediaType: POST_REFERENCE_MEDIA_TYPE, mediaUrl: 'portava-post-reference:x' }, false],
  ])('%s: %s', async (_name, over, may) => {
    await open(highlight('h-1', over), two);
    expect(button() !== null).toBe(may);
  });
});
