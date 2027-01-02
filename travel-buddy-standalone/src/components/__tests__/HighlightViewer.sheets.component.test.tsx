/**
 * A highlight moves on by itself after five seconds, and closes after the last one. On an iPhone it must not do
 * that under a list that lies above it: the list would go with it, and while the list is still coming up the whole
 * app would take no more touches. And a reply reaches the highlight it was written for, not the one shown by then.
 *
 * The viewer and its lists are the real ones. Played are the server's answers, the navigation and the phone itself
 * (iphoneSheets.tsx).
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { MOVE_MS, phone, wait } from './iphoneSheets.tsx';
import { HighlightViewer } from '../HighlightViewer.tsx';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('./iphoneSheets.tsx').IphoneModal }));
// NOTE: intentionally exhaustive — react-native-safe-area-context needs a native provider.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
const mockVideo: { ends: () => void; plays: boolean } = { ends: () => {}, plays: false };
// NOTE: intentionally exhaustive — expo-av needs native modules; this one plays until it is told that it has ended.
jest.mock('expo-av', () => ({
  ResizeMode: { COVER: 'cover' },
  Video: ({ shouldPlay, onPlaybackStatusUpdate }: { shouldPlay: boolean; onPlaybackStatusUpdate: (s: unknown) => void }) => {
    mockVideo.plays = shouldPlay;
    mockVideo.ends = () => onPlaybackStatusUpdate({ isLoaded: true, positionMillis: 9000, durationMillis: 9000, didJustFinish: true });
    return null;
  },
}));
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
const mockPushed: string[] = [];
jest.mock('expo-router', () => ({ ...jest.requireActual('expo-router'), router: { push: (to: string) => { mockPushed.push(to); }, back: jest.fn() } }));
jest.mock('../../context/SessionContext', () => ({ ...jest.requireActual('../../context/SessionContext'), useSession: () => ({ userId: 'me', isAuthed: true, sessionRevision: 1 }) }));
jest.mock('../../services/highlights.ts', () => ({
  ...jest.requireActual('../../services/highlights.ts'), markHighlightViewed: async () => {},
  fetchHighlightViewers: async () => ({ ok: true, data: [] }),
  archiveHighlight: () => mockAnswer(), deleteHighlight: () => mockAnswer(),
}));
const mockAnswer = jest.fn();
jest.mock('../../services/messaging.ts', () => ({ ...jest.requireActual('../../services/messaging.ts'), markHighlightsViewed: async () => {} }));
jest.mock('../../hooks/useHighlightRingState.ts', () => ({ ...jest.requireActual('../../hooks/useHighlightRingState.ts'), markViewed: () => {}, invalidateHighlightCache: () => {} }));
jest.mock('../../services/engagementLikers.ts', () => ({
  ...jest.requireActual('../../services/engagementLikers.ts'),
  getLikers: async () => ({ users: [{ id: 'u-ken', handle: 'ken', displayName: 'Ken', avatarUrl: null, isFollowing: false, followsYou: false, likedAt: '2026-12-01T10:00:00.000Z' }], nextCursor: null, hasMore: false }),
}));
const mockSent = jest.fn();
jest.mock('../../services/highlightReply.ts', () => ({
  ...jest.requireActual('../../services/highlightReply.ts'), sendHighlightReply: async (...a: unknown[]) => { mockSent(...a); return { state: 'sent', threadId: 'thread' }; },
}));

const highlight = (id: string, ownerId: string, mediaType = 'image/jpeg') => ({
  id, ownerId, mediaUrl: `https://pictures.test/${id}`, mediaType, videoDurationSeconds: null, caption: `Caption of ${id}`, locationName: null, locationCity: null,
  locationCountry: null, visibility: 'friends', expiresAt: null, createdAt: '2026-12-01T10:00:00.000Z', deletedAt: null,
  author: { id: ownerId, handle: ownerId, name: ownerId, avatarUrl: null }, viewCount: 4, likeCount: 2, viewedByMe: true, likedByMe: false, filterId: 'none', filterIntensity: 0,
}) as never;
const closed = jest.fn();
/** The page: it closes the viewer when it is told to, and can open it again. */
let show: (open: boolean) => void;
function Page({ of }: { of: never[] }) {
  const [open, setOpen] = React.useState(true);
  show = setOpen;
  return <HighlightViewer visible={open} highlights={of} currentUserId="me" onClose={() => { closed(); setOpen(false); }} />;
}
const open = async (...of: never[]) => { await render(<Page of={of} />); await wait(MOVE_MS + 40); };
/** Only what is drawn in a sheet that is really on the screen is found. */
const sees = (words: string | RegExp) => screen.queryByText(words) !== null;
const pressText = (words: string) => act(async () => { fireEvent.press(screen.getByText(words)); });
const pressLabel = (label: string) => act(async () => { fireEvent.press(screen.getByLabelText(label)); });
const now = () => [closed.mock.calls.length, phone.page.up?.state ?? 'none', phone.frozen];

beforeEach(() => {
  jest.useFakeTimers();
  phone.reset();
  closed.mockReset(); mockSent.mockReset(); mockAnswer.mockReset(); mockPushed.length = 0;
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('goes on after five seconds, and closes after the last one', async () => {
  await open(highlight('one', 'me'), highlight('two', 'me'));
  await wait(5000);
  expect([sees('Caption of two'), ...now()]).toEqual([true, 0, 'open', false]);
  await wait(5000 + MOVE_MS);
  expect(now()).toEqual([1, 'none', false]);
});

describe.each([
  ['who has seen it', () => pressText('4'), /viewers/, 'Close viewers'],
  ['the privacy controls', () => pressLabel('Privacy controls for this highlight'), /rivacy/, 'Close'],
] as const)('%s', (_name, bringUp, words, close) => {
  it.each([1000, 4300])('stay on the screen as long as they are read, asked for %i ms after the start', async at => {
    await open(highlight('one', 'me'));
    await wait(at);
    await bringUp();
    await wait(12_000);
    expect([sees(words), ...now()]).toEqual([true, 0, 'open', false]);
    await pressLabel(close);
    await wait(MOVE_MS + 40);
    expect([sees(words), ...now()]).toEqual([false, 0, 'open', false]);
    await wait(5000 + MOVE_MS);
    expect(now()).toEqual([1, 'none', false]);
  });
});

it('who likes it stays on the screen, and the way to a person closes both before the page opens', async () => {
  await open(highlight('one', 'ana'));
  await wait(4300);
  await pressText('2');
  await wait(12_000);
  expect([sees('Ken'), ...now()]).toEqual([true, 0, 'open', false]);
  await pressText('Ken');
  await wait(3 * MOVE_MS);
  expect(mockPushed).toEqual(['/u/ken']);
  expect(now()).toEqual([1, 'none', false]);
});

it('closed from outside under a list, it opens again without the list', async () => {
  await open(highlight('one', 'me'));
  await pressText('4');
  await wait(MOVE_MS + 40);
  await act(async () => { show(false); });
  await wait(2 * MOVE_MS);
  await act(async () => { show(true); });
  await wait(2 * MOVE_MS);
  expect([sees('Caption of one'), sees(/viewers/), ...now()]).toEqual([true, false, 0, 'open', false]);
});

it('a video whose end arrives when a list has just been opened goes on once the list is closed', async () => {
  await open(highlight('one', 'me', 'video/mp4'), highlight('two', 'me'));
  await pressText('4');
  expect(mockVideo.plays).toBe(false);
  await act(async () => { mockVideo.ends(); });
  await wait(3000);
  expect([sees(/viewers/), sees('Caption of one')]).toEqual([true, true]);
  await pressLabel('Close viewers');
  await wait(MOVE_MS + 40);
  expect([sees('Caption of two'), ...now()]).toEqual([true, 0, 'open', false]);
});

describe.each([
  ['archived', async () => { await pressLabel('Archive this highlight'); }],
  ['deleted', async () => {
    await pressLabel('Delete this highlight');
    const [, , buttons] = jest.mocked(Alert.alert).mock.calls.at(-1)!;
    await act(async () => { void buttons!.find(b => b.text === 'Delete')!.onPress!(); });
  }],
] as const)('while the last highlight is being %s', (_how, takeOut) => {
  const lists = [['who has seen it', () => pressText('4'), /viewers/], ['the privacy controls', () => pressLabel('Privacy controls for this highlight'), /rivacy/]] as const;
  let answer: (value: unknown) => void;
  beforeEach(() => { mockAnswer.mockImplementation(() => new Promise(resolve => { answer = resolve; })); });

  it.each(lists)('%s stay away: the answer closes the viewer, and the phone still takes touches', async (_name, bringUp, words) => {
    await open(highlight('one', 'me'));
    await takeOut();
    await wait(450);
    await bringUp();
    await wait(250);
    await act(async () => { answer({ ok: true, data: null }); });
    await wait(3 * MOVE_MS);
    expect([sees(words), ...now()]).toEqual([false, 1, 'none', false]);
  });

  it.each(lists)('%s come up again after a refusal', async (_name, bringUp, words) => {
    await open(highlight('one', 'me'));
    await takeOut();
    await act(async () => { answer({ ok: false, data: null, errorKind: 'network_unreachable' }); });
    await bringUp();
    await wait(MOVE_MS + 40);
    expect([sees(words), ...now()]).toEqual([true, 0, 'open', false]);
  });
});

describe('a reply', () => {
  const sent = () => mockSent.mock.calls.map(call => call.slice(0, 3));
  const type = (words: string) => act(async () => { fireEvent.changeText(screen.getByPlaceholderText('Send a reply…'), words); });

  it('goes to the highlight and the person it was written for, however long that took', async () => {
    await open(highlight('one', 'ana'), highlight('two', 'ben'));
    await wait(4000);
    await pressLabel('Reply to this highlight');
    await wait(15_000);
    await type('Lovely!');
    await pressLabel('Send');
    expect(sent()).toEqual([['one', 'ana', 'Lovely!']]);
  });

  it('stays with its highlight when one goes on by hand, and the next one starts empty', async () => {
    await open(highlight('one', 'ana'), highlight('two', 'ben'));
    await pressLabel('Reply to this highlight');
    await type('Only for Ana');
    await pressLabel('Next highlight');
    expect(screen.queryByPlaceholderText('Send a reply…')).toBeNull();
    await pressLabel('Reply to this highlight');
    expect(screen.getByPlaceholderText('Send a reply…').props.value).toBe('');
    await type('For Ben');
    await pressLabel('Send');
    expect(sent()).toEqual([['two', 'ben', 'For Ben']]);
  });

  it.each([
    ['Next on the last one', () => pressLabel('Next highlight'), []],
    ['the way to the person', () => act(async () => { fireEvent.press(screen.getByTestId('highlight-author-identity')); }), ['/u/ana']],
  ] as const)('is not dropped by %s without a question', async (_name, leave, then) => {
    await open(highlight('one', 'ana'));
    await pressLabel('Reply to this highlight');
    await type('Lovely!');
    await leave();
    expect(jest.mocked(Alert.alert).mock.calls.map(([title]) => title)).toEqual(['Stop writing?']);
    expect([screen.getByPlaceholderText('Send a reply…').props.value, ...now()]).toEqual(['Lovely!', 0, 'open', false]);
    await act(async () => { jest.mocked(Alert.alert).mock.calls[0]![2]!.find((b) => b.text === 'Stop')!.onPress!(); });
    await wait(3 * MOVE_MS);
    expect([...now(), ...mockPushed]).toEqual([1, 'none', false, ...then]);
  });

  it('that is not sent yet keeps the viewer open after the last one, also under the question', async () => {
    await open(highlight('one', 'ana'), highlight('two', 'ben'));
    await pressLabel('Reply to this highlight');
    await type('Only for Ana');
    await pressLabel('Next highlight');
    await wait(12_000);
    expect([sees('Caption of two'), ...now()]).toEqual([true, 0, 'open', false]);
    await pressLabel('Next highlight');
    expect(jest.mocked(Alert.alert).mock.calls.map(([title]) => title)).toEqual(['Stop writing?']);
    await wait(12_000);
    expect(now()).toEqual([0, 'open', false]);
    await act(async () => { jest.mocked(Alert.alert).mock.calls[0]![2]!.find((b) => b.text === 'Stop')!.onPress!(); });
    await wait(3 * MOVE_MS);
    expect([sent(), ...now()]).toEqual([[], 1, 'none', false]);
  });

  it('that waits lets the last video play to its end, and holds only the closing', async () => {
    await open(highlight('one', 'ana'), highlight('two', 'ben', 'video/mp4'));
    await pressLabel('Reply to this highlight');
    await type('Only for Ana');
    mockVideo.plays = false;
    await pressLabel('Next highlight');
    await wait(100);
    expect([sees('Caption of two'), mockVideo.plays]).toEqual([true, true]);
    await act(async () => { mockVideo.ends(); });
    await wait(12_000);
    expect([sees('Caption of two'), ...now()]).toEqual([true, 0, 'open', false]);
    await pressLabel('Previous highlight');
    expect(screen.getByPlaceholderText('Send a reply…').props.value).toBe('Only for Ana');
    await pressLabel('Send');
    await wait(3 * MOVE_MS);
    expect([sent(), ...now(), ...mockPushed]).toEqual([[['one', 'ana', 'Only for Ana']], 1, 'none', false, '/messages/thread']);
  });

  it('sent under the last video, whose end had come already, closes the viewer once, also on a page that only goes back', async () => {
    await render(<HighlightViewer visible highlights={[highlight('one', 'ana'), highlight('two', 'ben', 'video/mp4')]} currentUserId="me" onClose={closed} />);
    await wait(MOVE_MS + 40);
    await pressLabel('Next highlight');
    await pressLabel('Reply to this highlight');
    await act(async () => { mockVideo.ends(); }); // it was on the way when the reply was opened
    await type('For Ben');
    await pressLabel('Send');
    await wait(1000);
    expect([sent(), closed.mock.calls.length, ...mockPushed]).toEqual([[['two', 'ben', 'For Ben']], 1, '/messages/thread']);
  });

  it.each([
    ['the end of the video', () => act(async () => { mockVideo.ends(); })],
    ['"Next"', () => pressLabel('Next highlight')],
  ] as const)('sent under the last video, which runs on: %s closes nothing a second time', async (_name, then) => {
    await render(<HighlightViewer visible highlights={[highlight('one', 'ana', 'video/mp4')]} currentUserId="me" onClose={closed} />);
    await wait(MOVE_MS + 40);
    await pressLabel('Reply to this highlight');
    await type('Lovely!');
    await pressLabel('Send');
    await wait(200);
    expect([mockVideo.plays, closed.mock.calls.length]).toEqual([true, 1]);
    await then();
    await wait(1000);
    expect([sent(), closed.mock.calls.length, ...mockPushed]).toEqual([[['one', 'ana', 'Lovely!']], 1, '/messages/thread']);
  });

  it('a viewer that is opened again after a sent reply closes by itself again', async () => {
    await open(highlight('one', 'ana', 'video/mp4'));
    await pressLabel('Reply to this highlight');
    await type('Lovely!');
    await pressLabel('Send');
    await wait(3 * MOVE_MS);
    await act(async () => { show(true); });
    await wait(MOVE_MS + 40);
    await act(async () => { mockVideo.ends(); });
    await wait(3 * MOVE_MS);
    expect(closed.mock.calls.length).toBe(2);
  });
});
