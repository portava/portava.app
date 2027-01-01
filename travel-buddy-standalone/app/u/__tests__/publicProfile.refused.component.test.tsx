/**
 * What a profile keeps, and what it drops, while it is open.
 *
 * The server says no (somebody blocked the viewer, closed the profile, or is gone): nothing of the person stays, and the
 * page begins again with what the server says then. Nobody answers: that says nothing about the person, and what stands
 * there for this login and this person stays.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, screen, act, fireEvent, cleanup } from '@testing-library/react-native';
import { router } from 'expo-router';

const mockNav = { stack: [] as string[], focused: true, listeners: new Set<() => void>(), name: 'traveler42' };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: {
    push: jest.fn(),
    canGoBack: () => mockNav.stack.length > 1,
    back: jest.fn(() => { if (mockNav.stack.length > 1) mockNav.stack.pop(); }),
    replace: jest.fn((href: string) => { mockNav.stack.splice(-1, 1, href); }),
  },
  useLocalSearchParams: () => ({ username: mockNav.name }),
  useFocusEffect: (cb: () => void) => {
    const R = jest.requireActual('react');
    const focused = R.useSyncExternalStore(
      (fn: () => void) => { mockNav.listeners.add(fn); return () => mockNav.listeners.delete(fn); },
      () => mockNav.focused,
    );
    R.useEffect(() => (focused ? cb() : undefined), [cb, focused]);
  },
}));

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));


// NOTE: intentionally exhaustive — the real hook calls Supabase and network. Its own answers: src/hooks/__tests__.
jest.mock('../../../src/hooks/usePublicPassport', () => ({
  usePublicPassport: jest.fn(),
}));

/** What the server says to the Passport of this person, asked for as long as the page is in front. */
let mockProjection: { data?: unknown; error?: string; refused?: string } = {};
// NOTE: intentionally exhaustive — the real hook calls the network.
jest.mock('../../../src/hooks/usePassportProjection', () => ({
  usePassportProjection: (id: string | null) => (id
    ? { data: mockProjection.data ?? null, error: mockProjection.error ?? null, refused: mockProjection.refused ?? null, loading: false, reload: jest.fn() }
    : { data: null, error: null, refused: null, loading: false, reload: jest.fn() }),
}));
// NOTE: intentional stub — asks again on a timer.
jest.mock('../../../src/hooks/useProjectionKeptFresh', () => ({ useProjectionKeptFresh: () => {} }));

const mockFriend = { status: 'none', remove: jest.fn(async () => ({ ok: true })) };
const mockGetProfileByHandle = jest.fn();
const mockGetPublicShowcase  = jest.fn();

const mockRemoveFriend = jest.fn();
// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../src/services/friends', () => ({
  getProfileByHandle: (...args: unknown[]) => mockGetProfileByHandle(...args),
  removeFriend:       (...args: unknown[]) => mockRemoveFriend(...args),
  getProfileById:     jest.fn().mockResolvedValue({ ok: false }),
}));

// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../src/services/stampShowcase', () => ({
  getPublicShowcase: (...args: unknown[]) => mockGetPublicShowcase(...args),
}));

// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../src/services/blocks', () => ({
  blockUser:      jest.fn(),
  unblockUser:    jest.fn().mockResolvedValue({ ok: true }),
  getBlockStatus: jest.fn().mockResolvedValue({ ok: true, data: { iBlocked: false, theyBlockedMe: false } }),
}));

// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../src/services/mutes', () => ({
  muteUser:      jest.fn().mockResolvedValue({ ok: true }),
  unmuteUser:    jest.fn().mockResolvedValue({ ok: true }),
  getMuteStatus: jest.fn().mockResolvedValue({ ok: true, data: { muted: false } }),
}));

// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../src/services/saves', () => ({
  saveProfile:   jest.fn().mockResolvedValue({ ok: true }),
  unsaveProfile: jest.fn().mockResolvedValue({ ok: true }),
  getSaveStatus: jest.fn().mockResolvedValue({ ok: true, data: { isSaved: false } }),
}));

// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../src/services/reports', () => ({
  submitReport: jest.fn().mockResolvedValue({ ok: true }),
}));

// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../src/services/reviews', () => ({
  getUserReviews: jest.fn().mockResolvedValue({ avgRating: null, reviewCount: 0, reviews: [] }),
}));

// NOTE: intentionally exhaustive — the real module calls external buddy API.
jest.mock('../../../src/services/rentABuddy', () => ({
  getBuddyProfileByUserId: jest.fn().mockResolvedValue({ ok: false }),
}));

// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../src/services/follows', () => ({
  followUser: jest.fn().mockResolvedValue({ ok: true }),
  getMutualFollows: jest.fn().mockResolvedValue([]),
}));

// NOTE: intentionally exhaustive — the real module calls Supabase messaging.
jest.mock('../../../src/services/messaging', () => ({
  openDirectThread: jest.fn().mockResolvedValue({ ok: false }),
}));

// NOTE: intentionally exhaustive — imports Supabase + native-incompatible modules.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: 'current-user-1', isAuthed: true }),
}));

// NOTE: intentionally exhaustive — calls Supabase realtime subscriptions.
jest.mock('../../../src/hooks/useHighlightRingState', () => ({
  useHighlightRingState: (id: string | null) => (id ? { hasActive: true, allViewed: false, highlights: [{ id: 'h-1' }] } : null),
  viewedHighlightIds:    new Set<string>(),
}));

// NOTE: intentionally exhaustive — calls Supabase for follow state.
jest.mock('../../../src/hooks/useFollow', () => ({
  useFollow: () => ({
    isFollowing: false, followsYou: false, loading: false, toggling: false, toggle: jest.fn(),
    followersCount: 12, followingCount: 3,
  }),
}));

// NOTE: intentionally exhaustive — calls Supabase for friend status.
jest.mock('../../../src/hooks/useFriends', () => ({
  useFriendStatus: () => ({
    status: mockFriend.status, loading: false,
    send: jest.fn(), accept: jest.fn(), decline: jest.fn(), cancel: jest.fn(), remove: mockFriend.remove,
  }),
}));

// NOTE: intentionally exhaustive — calls Supabase for message permission.
jest.mock('../../../src/hooks/useMessaging', () => ({
  useMessagePermission: () => ({ verdict: 'allowed', loading: false, isCurrent: () => true }),
}));

// NOTE: intentionally exhaustive — accesses native scroll state.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => () => {},
  NavBarFiller:           () => null,
}));

const mockMilestone = jest.fn(() => ({
  activeMilestone: null, sparkle: false, inkRing: false,
  confetti: false, onDismiss: jest.fn(),
}));
// NOTE: intentionally exhaustive — calls stamps analytics service; the spy records the count it is fed.
jest.mock('../../../src/hooks/useMilestoneCelebration', () => ({
  useMilestoneCelebration: (...args: unknown[]) => mockMilestone(...(args as [])),
}));

const Null = () => null;

// NOTE: intentional stub — pulls the passport document design (heavy SVG + fonts).
jest.mock('../../passport/[username]', () => ({ __esModule: true, default: Null }));
// NOTE: intentional stub — not under test; real component pulls native image/maps.
jest.mock('../../../src/components/PassportHero', () => {
  const { Text, Pressable } = jest.requireActual('react-native');
  return { PassportHero: ({ profile, onHighlightRingPress, children }: any) => (
    <>
      <Text>{profile.displayName}</Text><Text>{profile.bio}</Text><Text>{profile.homeCity}</Text><Text>{profile.avatarUrl}</Text>
      {onHighlightRingPress ? <Pressable accessibilityRole="button" accessibilityLabel="Open highlight" onPress={onHighlightRingPress} /> : null}
      {children}
    </>
  ) };
});
// NOTE: intentional stub — the real one plays video.
jest.mock('../../../src/components/HighlightViewer', () => {
  const { Text } = jest.requireActual('react-native');
  return { HighlightViewer: ({ visible }: { visible: boolean }) => (visible ? <Text>an open highlight</Text> : null) };
});
// NOTE: intentional stub — real component pulls native images.
jest.mock('../../../src/components/PostcardsTab', () => {
  const { Text } = jest.requireActual('react-native');
  return { PostcardsTab: ({ postcards }: any) => postcards.map((card: any) => <Text key={card.id}>{card.locationCity}</Text>) };
});
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/StampsTab', () => ({ StampsTab: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/stamps/StampButton', () => ({ StampButton: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/AboutTab', () => { const { Text } = jest.requireActual('react-native'); return { AboutTab: () => <Text>about this person</Text> }; });
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/profile/CircleSection', () => ({ CircleSection: Null }));
// NOTE: intentional stub — not under test here; real MapTab pulls maplibre native modules.
jest.mock('../../../src/components/MapTab', () => ({ MapTab: Null }));
// NOTE: intentional stub with words of its own: whoever unmounts it loses them, like the real sheet.
jest.mock('../../../src/components/ReportSheet', () => {
  const R = jest.requireActual('react'), { Text, TextInput } = jest.requireActual('react-native');
  return { ReportSheet: ({ visible, subjectName, subjectUserId }: any) => {
    const [words, setWords] = R.useState('');
    return visible ? <><Text>{`Report ${subjectName ?? 'this person'} (${subjectUserId})`}</Text><TextInput accessibilityLabel="What happened" value={words} onChangeText={setWords} /></> : null;
  } };
});
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/TenKStampsBadge', () => ({ TenKStampsBadge: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/privacy/PrivateProfileWall', () => ({ PrivateProfileWall: Null }));

import PublicPassportScreen from '../[username].tsx';
import { invalidateDiscoveryCaches, noteDiscoveryViewer, setDiscoveryViewerFromSession, _resetDiscoveryViewerScopeForTests } from '../../../src/services/discoveryViewerScope.ts';
import { noteShareSheet } from '../../../src/hooks/useUnderShareSheet.ts';
const { usePublicPassport } = jest.requireMock('../../../src/hooks/usePublicPassport.ts');
const mockUsePublicPassport = usePublicPassport as jest.Mock;
const { blockUser, unblockUser, getBlockStatus } = jest.requireMock('../../../src/services/blocks');
const { getBuddyProfileByUserId } = jest.requireMock('../../../src/services/rentABuddy');

const HERE = '/u/traveler42';
const PERSON = {
  id: 'user-pub-1', username: 'traveler42', handle: 'traveler42', displayName: 'Mara Lindholm', bio: 'Slow trains and long lunches',
  homeCity: 'Gothenburg', avatarUrl: 'https://photo/mara', isOwnProfile: false,
};
const OPEN = {
  profile: PERSON, postcards: [{ id: 'pc-1', locationCity: 'Kamakura', locationCountry: 'Japan' }], postcardsLoading: false, loading: false, reading: false,
  error: null, notRefreshed: false, isPrivate: false, previewProfile: null, isFriend: false, friendRequestPending: false, privateProfileId: null,
  notFound: false, isBlocked: false, blockedTargetId: null, postcardSentinel: null,
};
const SHUT = { ...OPEN, profile: null, postcards: [] };
const SOCIAL = {
  id: 'user-pub-1', handle: 'traveler42', name: 'Mara Lindholm', openToMeet: false, isPrivate: false, isOwnProfile: false,
  spokenLanguages: [], travelStyles: [], reason: 'You both love Lisbon',
};
const BLOCKED_ME = { ok: true, data: { unavailable: true, reason: 'blocked', isBlocker: false } };
const I_BLOCKED = { ok: true, data: { unavailable: true, reason: 'blocked', isBlocker: true } };
const YES = { data: { identity: {}, travelerState: null } };
const NO = { error: 'Could not verify this Passport. Try again.', refused: 'blocked' };
const NO_ANSWER = { ok: false, data: null, errorKind: 'network_unreachable' };

/** What the server gives each time the page is opened or begins again. */
let now: object, reads = 0;
const reload = jest.fn();
let alertSpy: jest.SpyInstance;

const settle = () => act(async () => {});
async function open() {
  const page = await render(<PublicPassportScreen />);
  await settle();
  return page;
}
const again = async (page: Awaited<ReturnType<typeof open>>) => { await page.rerender(<PublicPassportScreen />); await settle(); };
/** The answer to the Passport, which is asked for while the page is in front. */
const said = async (page: Awaited<ReturnType<typeof open>>, projection: typeof mockProjection) => { mockProjection = projection; await again(page); };
async function comeBack() {
  await act(async () => { mockNav.focused = false; mockNav.listeners.forEach((fn) => fn()); });
  await act(async () => { mockNav.focused = true; mockNav.listeners.forEach((fn) => fn()); });
  await settle();
}
const OF_THEM = ['Mara Lindholm', 'Slow trains and long lunches', 'Gothenburg', 'https://photo/mara', 'Kamakura', 'You both love Lisbon', 'an open highlight'];
const nothingLeft = () => {
  for (const gone of OF_THEM) expect(screen.queryAllByText(gone)).toHaveLength(0);
  expect(screen.queryByLabelText('More options')).toBeNull();
};
const stillThere = () => { for (const here of OF_THEM.slice(0, 6)) expect(screen.getAllByText(here).length).toBeGreaterThan(0); };
const press = async (name: string) => { await fireEvent.press(screen.getByRole('button', { name })); await settle(); };
const title = (words: string) => screen.getByRole('header', { name: words });
const answers = (question: string) => alertSpy.mock.calls.find((call) => call[0] === question)![2] as Array<{ text: string; onPress: () => Promise<void> }>;

jest.setTimeout(20000);
beforeEach(() => {
  jest.clearAllMocks();
  Object.assign(mockNav, { stack: ['/wall', HERE], focused: true, name: 'traveler42' });
  now = OPEN; reads = 0; mockProjection = YES; mockFriend.status = 'none';
  // Every page reads for itself, like the real hook.
  mockUsePublicPassport.mockImplementation(() => { const mine = React.useState(() => { reads += 1; return now; })[0]; return { ...mine, reload }; });
  mockGetPublicShowcase.mockResolvedValue([]);
  mockGetProfileByHandle.mockResolvedValue({ ok: true, data: SOCIAL });
  getBlockStatus.mockResolvedValue({ ok: true, data: { iBlocked: false, theyBlockedMe: false } });
  getBuddyProfileByUserId.mockResolvedValue({ ok: false });
  mockRemoveFriend.mockResolvedValue({ ok: true });
  blockUser.mockResolvedValue({ ok: true });
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  setDiscoveryViewerFromSession('me');
});
afterEach(async () => { await cleanup(); alertSpy.mockRestore(); noteShareSheet(false); _resetDiscoveryViewerScopeForTests(); });

describe('a no that comes while the profile is open', () => {
  it.each([
    ['blocked', { ...SHUT, isBlocked: true }, 'This user is unavailable'],
    ['the account is gone', { ...SHUT, notFound: true }, 'Profile not available'],
    ['private now', { ...SHUT, isPrivate: true, privateProfileId: 'user-pub-1' }, null],
    ['no answer to that', { ...SHUT, error: 'Failed to load passport' }, "Couldn't load Passport"],
  ])('from the Passport, %s: the name, the photo, the words and the postcards go too', async (_what, then, words) => {
    const page = await open();
    stillThere();
    await press('Open highlight');
    expect(screen.getByText('an open highlight')).toBeTruthy();
    now = then;
    mockGetProfileByHandle.mockResolvedValue(NO_ANSWER);
    await said(page, NO);
    expect(reads).toBe(2);
    nothingLeft();
    if (words) expect(title(words)).toBeTruthy();
  });

  it('somebody who blocked the viewer meanwhile is gone when the viewer comes back to the page', async () => {
    await open();
    await press('Open highlight');
    now = { ...SHUT, isBlocked: true };
    mockGetProfileByHandle.mockResolvedValue(BLOCKED_ME);
    await comeBack();
    expect(reads).toBe(2);
    nothingLeft();
    expect(title('This user is unavailable')).toBeTruthy();
    expect(screen.queryByText('Unblock')).toBeNull(); // it was not the viewer who blocked
  });

  it('somebody who closed the profile meanwhile is read again, and what the server shows now stands there', async () => {
    await open();
    now = { ...SHUT, isPrivate: true, privateProfileId: 'user-pub-1' };
    mockGetProfileByHandle.mockResolvedValue({ ok: true, data: { ...SOCIAL, isPrivate: true, reason: null } });
    await comeBack();
    expect(reads).toBe(2);
    nothingLeft();
  });

  it('while the server is asked, nothing of the person stands there', async () => {
    const page = await open();
    now = { ...SHUT, loading: true };
    mockGetProfileByHandle.mockReturnValue(new Promise(() => {}));
    await said(page, NO);
    nothingLeft();
    expect(screen.queryByRole('header', { name: 'This user is unavailable' })).toBeNull();
  });

  it('a server that is broken, busy or silent says no to nobody: the page stays as it is', async () => {
    const page = await open();
    await said(page, { error: 'Could not verify this Passport. Try again.' });
    mockGetProfileByHandle.mockResolvedValue({ ok: false, data: null, errorKind: 'db_error' });
    await comeBack();
    mockGetProfileByHandle.mockResolvedValue(NO_ANSWER);
    await comeBack();
    expect(reads).toBe(1);
    stillThere();
  });
});

describe('it is not read in circles', () => {
  it('when the server still gives the page after the no, it stays; a no after it was open again is a new one', async () => {
    const page = await open();
    await said(page, NO);
    expect(reads).toBe(2);
    stillThere();
    await said(page, {}); await said(page, NO);
    expect(reads).toBe(2);
    await said(page, YES);
    now = { ...SHUT, isBlocked: true };
    await said(page, NO);
    expect(reads).toBe(3);
    nothingLeft();
  });

  it('a server that wavers between two reasons, and gives the page all the while, is asked once for each', async () => {
    const page = await open();
    await said(page, NO);
    await said(page, { ...NO, refused: 'gone' });
    expect(reads).toBe(3);
    await said(page, NO); await said(page, { ...NO, refused: 'gone' });
    expect(reads).toBe(3);
  });

  it('a page for followers of a private person, and a Passport for friends beside a public page, are drawn once', async () => {
    mockGetProfileByHandle.mockResolvedValue({ ok: true, data: { ...SOCIAL, isPrivate: true } });
    await open(); await comeBack();
    expect(reads).toBe(1);
    expect(screen.getAllByText('Mara Lindholm').length).toBeGreaterThan(0);
    await cleanup();

    reads = 0; mockProjection = { ...NO, refused: 'private' };
    mockGetProfileByHandle.mockResolvedValue({ ok: true, data: SOCIAL });
    await open(); await comeBack();
    expect(reads).toBe(1);
    stillThere();
  });

  it('a visit asks once who the two are to each other', async () => {
    await open();
    expect(mockGetProfileByHandle).toHaveBeenCalledTimes(1);
    await comeBack();
    expect(mockGetProfileByHandle).toHaveBeenCalledTimes(2);
  });
});

describe("the viewer's own block", () => {
  it('made while the page is in front: the page says it, offers Unblock, and knows whom', async () => {
    const page = await open();
    now = { ...SHUT, isBlocked: true };
    mockGetProfileByHandle.mockResolvedValue(I_BLOCKED);
    // The report sheet blocks as well. Discovery then begins anew, and the real hook reads the passport again.
    await act(async () => { invalidateDiscoveryCaches(); });
    await said(page, {});
    nothingLeft();
    expect(title('This user is unavailable')).toBeTruthy();
    await press('Unblock');
    expect(unblockUser).toHaveBeenCalledWith('user-pub-1');
  });
});

describe('what the viewer is doing when the page begins again', () => {
  const refused = async (page: Awaited<ReturnType<typeof open>>) => { now = { ...SHUT, isBlocked: true }; mockGetProfileByHandle.mockResolvedValue(BLOCKED_ME); await said(page, NO); nothingLeft(); };

  it('a report that is being written keeps its words, and loses the name', async () => {
    const page = await open();
    await press('More options'); await press('Report');
    expect(await screen.findByText('Report Mara Lindholm (user-pub-1)')).toBeTruthy(); // once the menu has closed
    await fireEvent.changeText(screen.getByLabelText('What happened'), 'They followed me');
    await refused(page);
    expect(screen.getByLabelText('What happened').props.value).toBe('They followed me');
    expect(screen.getByText('Report this person (user-pub-1)')).toBeTruthy();
  });

  it.each([['the same login', 'me', 1, ['/wall']], ['another login', 'other', 0, ['/wall', HERE]]] as const)('a block that is confirmed only then is still sent and leaves the page: %s', async (_who, login, times, stack) => {
    const page = await open();
    await press('More options'); await press('Block user');
    const { onPress } = answers('Block user').find((one) => one.text === 'Block')!;
    await refused(page);
    if (login !== 'me') await act(async () => { setDiscoveryViewerFromSession(login); });
    await act(async () => { await onPress(); });
    expect(blockUser).toHaveBeenCalledTimes(times);
    expect(mockNav.stack).toEqual(stack);
  });

  it('"Unfriend" that is confirmed only then is still sent, and says so when it failed', async () => {
    mockFriend.status = 'friends';
    const page = await open();
    await press('Friends');
    const { onPress } = answers('Remove friend').find((one) => one.text === 'Unfriend')!;
    await refused(page);
    mockRemoveFriend.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable' });
    await act(async () => { await onPress(); });
    expect(mockRemoveFriend).toHaveBeenCalledWith('user-pub-1');
    expect(alertSpy).toHaveBeenLastCalledWith('Could not update friendship', 'Please try again.');
  });

  it('a request that was sent before says nothing wrong when its answer comes to a page that has begun again', async () => {
    mockFriend.status = 'friends';
    let finish!: (value: unknown) => void;
    mockFriend.remove.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }) as any);
    const page = await open();
    await press('Friends');
    await act(async () => { void answers('Remove friend').find((one) => one.text === 'Unfriend')!.onPress(); });
    await refused(page);
    alertSpy.mockClear();
    await act(async () => { finish({ ok: false, message: 'The profile or account changed.' }); });
    expect(alertSpy).not.toHaveBeenCalled();
  });

  it('under the share sheet of the phone the page waits, and begins again when that has closed', async () => {
    const page = await open();
    await act(async () => { noteShareSheet(true); });
    now = { ...SHUT, isBlocked: true };
    await said(page, NO);
    expect(reads).toBe(1);
    await act(async () => { noteShareSheet(false); });
    expect(reads).toBe(2);
    nothingLeft();
  });
});

describe('the page read again', () => {
  it('without an answer it stays, says that it may be old, and can be asked for again', async () => {
    now = { ...OPEN, notRefreshed: true };
    await open();
    stillThere();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not refresh this profile. What you see may be out of date.');
    await press('Try again');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('CONTROL: a page that was just read says nothing of that', async () => {
    await open();
    expect(screen.queryByText(/Could not refresh/)).toBeNull();
  });

  it('keeps what is open while the server is asked, also without a connection', async () => {
    getBuddyProfileByUserId.mockResolvedValue({ ok: true, data: { buddy: { id: 'b-1', status: 'active', displayName: 'Mara', tagline: 'Ask me about Kyoto' } } });
    await open();
    await fireEvent.press(screen.getByRole('tab', { name: 'About' }));
    await settle();
    const there = () => { expect(screen.getByText('about this person')).toBeTruthy(); expect(screen.getByText('Ask me about Kyoto')).toBeTruthy(); };
    there();
    let answer!: (value: unknown) => void;
    mockGetProfileByHandle.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    getBuddyProfileByUserId.mockReturnValue(new Promise(() => {}));
    await comeBack();
    await act(async () => { screen.getByTestId('main-scroll').props.refreshControl.props.onRefresh(); });
    there();
    await act(async () => { answer(NO_ANSWER); });
    there();
  });

  it('an answer that was overtaken by a later one changes nothing', async () => {
    await open();
    let late!: (value: unknown) => void;
    mockGetProfileByHandle.mockReturnValueOnce(new Promise((resolve) => { late = resolve; })).mockResolvedValue({ ok: true, data: SOCIAL });
    await comeBack(); await comeBack();
    await act(async () => { late(BLOCKED_ME); });
    expect(reads).toBe(1);
    stillThere();
  });

  it('a server that never answers does not hold the pull to refresh for good', async () => {
    await open();
    jest.useFakeTimers();
    try {
      mockGetProfileByHandle.mockReturnValue(new Promise(() => {}));
      const pulled = () => screen.getByTestId('main-scroll').props.refreshControl.props;
      await act(async () => { pulled().onRefresh(); });
      expect(pulled().refreshing).toBe(true);
      await act(async () => { await jest.advanceTimersByTimeAsync(15_000); });
      expect(pulled().refreshing).toBe(false);
      stillThere();
    } finally { jest.useRealTimers(); }
  });

  it('a token that could not be renewed is no other login: the page is not begun again', async () => {
    const observer = Symbol.for('portava.messagingOwnerRequest.observer'), world = globalThis as any, before = world[observer];
    world[observer] = { active: true, observed: true, revision: 1, identity: { ownerId: 'me', sessionId: 's' } };
    try {
      await open();
      mockGetProfileByHandle.mockResolvedValue({ ok: false, data: null, errorKind: 'unauthenticated' });
      await act(async () => { noteDiscoveryViewer('anon'); });
      await settle();
      expect(reads).toBe(1);
      stillThere();
      await act(async () => { world[observer].identity = { ownerId: 'other', sessionId: 't' }; setDiscoveryViewerFromSession('other'); });
      expect(reads).toBe(2);
      await settle();
    } finally { await cleanup(); world[observer] = before; }
  });

  it('another person is another page: nothing of the first one stays, not even what the two have in common', async () => {
    const page = await open();
    mockNav.name = 'somebody-else';
    now = { ...SHUT, loading: true };
    mockGetProfileByHandle.mockReturnValue(new Promise(() => {}));
    await again(page);
    expect(reads).toBe(2);
    nothingLeft();
  });
});
