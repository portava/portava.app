/**
 * The whole profile with its real hooks: the Passport's public address, the Passport itself and who the two are to each
 * other answer as the server does, one after the other. What stands there, and how often the server is asked.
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


const mockAuth = { listeners: new Set<(e: string, s: unknown) => void>(), onAuthStateChange: (fn: any) => { mockAuth.listeners.add(fn); setTimeout(() => fn('INITIAL_SESSION', null), 5); return { data: { subscription: { unsubscribe: () => { mockAuth.listeners.delete(fn); } } } }; } };
// NOTE: intentionally exhaustive — the real module builds a client from env; only its login events are needed here.
jest.mock('../../../src/lib/supabase.ts', () => ({ get supabase() { return { auth: mockAuth }; }, isSupabaseConfigured: true }));
const mockGetPublicPassport = jest.fn(), mockGetPublicPostcards = jest.fn(), mockGetPassportProjection = jest.fn();
jest.mock('../../../src/services/apiToken.ts', () => ({ ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: async () => 'tok' }));
// NOTE: intentionally exhaustive — the two reads of the Passport's public address, answered as the server does.
jest.mock('../../../src/services/profile.ts', () => ({ getPublicPassport: (...a: unknown[]) => mockGetPublicPassport(...a), getPublicPostcards: (...a: unknown[]) => mockGetPublicPostcards(...a) }));
jest.mock('../../../src/services/passportProjection.ts', () => ({ ...jest.requireActual('../../../src/services/passportProjection.ts'), getPassportProjection: (...a: unknown[]) => mockGetPassportProjection(...a) }));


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
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { __clearMemoryCache } from '../../../src/hooks/passportProjectionCache.ts';

const ID = 'user-pub-1', FULL = { id: ID, username: 'traveler42', displayName: 'Mara Lindholm', bio: 'Slow trains', homeCity: 'Gothenburg', avatarUrl: 'https://photo/mara' };
const SOCIAL = { id: ID, handle: 'traveler42', name: 'Mara Lindholm', isPrivate: false, isOwnProfile: false, reason: null };
const VIEW = { userId: ID, identity: { userId: ID, name: 'Mara Lindholm', handle: 'traveler42' }, viewerContext: 'public', travelerState: null, availability: null, sharedContext: null, trust: null, actions: {}, restricted: false };
/** The answers of artifacts/api-server, as the services hand them on: the public address, by handle, the Passport. */
const SERVER = {
  open: [{ ok: true, data: { ...FULL, viewer: { is_friend: false } } }, { ok: true, data: SOCIAL }, { ok: true, data: VIEW }],
  blocked: [{ ok: true, data: { blocked: true, targetId: ID } }, { ok: true, data: { unavailable: true, reason: 'blocked', isBlocker: false } }, { ok: false, message: 'x', refused: 'blocked' }],
  private: [{ ok: true, data: { visibility: 'private', id: ID, username: 'traveler42', displayName: 'Mara Lindholm', avatarUrl: 'https://photo/mara' } }, { ok: true, data: { ...SOCIAL, isPrivate: true } }, { ok: false, message: 'x', refused: 'private' }],
  gone: [{ ok: true, data: { unavailable: true } }, { ok: false, data: null, errorKind: 'db_error', message: 'API 404' }, { ok: false, message: 'x', refused: 'gone' }],
} as const;
type Says = keyof typeof SERVER;
let passport: Says, social: Says;
const says = (now: Says) => { passport = now; social = now; };

const observer = Symbol.for('portava.messagingOwnerRequest.observer'), world = globalThis as any;
const LOGIN = { auth: mockAuth, active: true, observed: true, revision: 1, identity: { ownerId: 'me', sessionId: 's' } };
let before: unknown;
const settle = async (ms = 100) => { await act(async () => { await jest.advanceTimersByTimeAsync(ms); }); };
const open = async () => { await render(<PublicPassportScreen />); await settle(); };
const comeBack = async () => {
  for (const focused of [false, true]) await act(async () => { mockNav.focused = focused; mockNav.listeners.forEach((fn) => fn()); });
  await settle();
};
const reads = () => mockGetPublicPassport.mock.calls.length;
const title = (words: string) => screen.queryAllByRole('header', { name: words }).length;
const name = () => screen.queryAllByText('Mara Lindholm').length;

beforeEach(() => {
  jest.clearAllMocks(); jest.useFakeTimers(); __clearMemoryCache();
  Object.assign(mockNav, { stack: ['/wall', '/u/traveler42'], focused: true, name: 'traveler42' });
  before = world[observer]; world[observer] = { ...LOGIN }; setDiscoveryViewerFromSession('me');
  says('open');
  mockGetPublicPassport.mockImplementation(async () => SERVER[passport][0]);
  mockGetPublicPostcards.mockImplementation(async () => ({ ok: true, data: [{ id: 'pc', locationCity: 'Kamakura', locationCountry: 'Japan' }] }));
  mockGetProfileByHandle.mockImplementation(async () => SERVER[social][1]);
  mockGetPassportProjection.mockImplementation(async () => SERVER[passport][2]);
  mockGetPublicShowcase.mockResolvedValue([]);
});
afterEach(async () => { await cleanup(); jest.useRealTimers(); _resetDiscoveryViewerScopeForTests(); world[observer] = before; });

describe('a profile that was closed opens again when the viewer comes back to it', () => {
  it.each([['blocked', 'This user is unavailable'], ['private', 'Private account'], ['gone', 'Profile not available']] as const)('%s, and then no longer', async (no, words) => {
    await open();
    says(no); await comeBack();
    expect(title(words)).toBe(1);
    expect(screen.queryByText('Kamakura')).toBeNull();
    says('open'); await comeBack();
    expect(title(words)).toBe(0);
    expect(screen.getByText('Kamakura')).toBeOnTheScreen();
  });

  it('a wall that stood there from the beginning as well', async () => {
    says('private'); await open();
    expect(title('Private account')).toBe(1);
    says('open'); await comeBack();
    expect(screen.getByText('Kamakura')).toBeOnTheScreen();
  });

  it('asks once for each return, and not at all while both say the same', async () => {
    says('blocked'); await open();
    await comeBack(); await comeBack();
    expect(reads()).toBe(1);
    social = 'open'; await comeBack(); // the two do not agree: asked once, and the page says what its own answer is
    await settle(60_000);
    expect(reads()).toBe(2);
    expect(title('This user is unavailable')).toBe(1);
  });
});

describe('an account that is gone', () => {
  it.each([['an open profile', 'open'], ['a private one', 'private']] as const)('leaves no name on %s after the return', async (_what, stood) => {
    says(stood); await open();
    expect(name()).toBeGreaterThan(0);
    says('gone'); await comeBack();
    expect(name()).toBe(0);
    expect(title('Profile not available')).toBe(1);
    await comeBack(); await settle(60_000);
    expect(reads()).toBe(2);
  });

  it('is told apart from a name that could not be looked up, which the server calls "not_found" as well', async () => {
    says('private'); await open();
    mockGetProfileByHandle.mockResolvedValue({ ok: false, data: null, errorKind: 'not_found', message: 'User not found' });
    await comeBack();
    expect(reads()).toBe(1);
    expect(name()).toBeGreaterThan(0);
  });

  it('comes from the real service in the words that the page looks for', async () => {
    const fetched = global.fetch, base = process.env.EXPO_PUBLIC_API_BASE_URL;
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test'; _resetDiscoveryViewerScopeForTests();
    global.fetch = jest.fn(async () => ({ ok: false, status: 404, json: async () => ({ unavailable: true, reason: 'deleted' }) })) as never;
    try {
      expect(await jest.requireActual('../../../src/services/friends').getProfileByHandle('traveler42')).toEqual(SERVER.gone[1]);
    } finally { global.fetch = fetched; if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base; }
  });
});

it('a report whose sheet comes up only after the no has no name on it, and still goes to the right person', async () => {
  await open();
  await act(async () => { fireEvent.press(screen.getByLabelText('More options')); }); await settle();
  await act(async () => { fireEvent.press(screen.getByText('Report')); }); // the sheet follows when the menu has closed
  says('blocked'); await comeBack();
  expect(title('This user is unavailable')).toBe(1);
  await settle(1_000);
  expect(screen.getByText(`Report this person (${ID})`)).toBeOnTheScreen();
  expect(screen.queryByText(/Mara/)).toBeNull();
});

it('CONTROL: without a no the report names the person', async () => {
  await open();
  await act(async () => { fireEvent.press(screen.getByLabelText('More options')); }); await settle();
  await act(async () => { fireEvent.press(screen.getByText('Report')); }); await settle(1_000);
  expect(screen.getByText(`Report Mara Lindholm (${ID})`)).toBeOnTheScreen();
});

describe('how often a visit draws the profile', () => {
  it('once for somebody who is signed in', async () => {
    await open(); await settle(1_000);
    expect(reads()).toBe(1);
  });

  it('for a visitor from a link, who is not signed in, the first word about the login does not begin the page itself again', async () => {
    world[observer] = { ...LOGIN, identity: null }; setDiscoveryViewerFromSession(null);
    await open(); await settle(1_000);
    expect(reads()).toBe(2); // the hook's own second reading (usePrivateSurfaceKey), as before
    expect(screen.getByText('Kamakura')).toBeOnTheScreen();
  });
});
