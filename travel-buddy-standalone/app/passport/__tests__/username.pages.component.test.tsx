/**
 * Public passport screen: the pages around the passport, and the story in it.
 *
 * A passport that is waiting, private, closed to the viewer, unknown or unread has a page of its own, and none of
 * them shows more than its state allows. The story is told only from what this viewer was sent.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// ── expo-router — intentionally exhaustive ────────────────────────────────────
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: {
    push:     jest.fn(),
    replace:  jest.fn(),
    back:     jest.fn(),
    canGoBack: jest.fn(() => false),
    navigate: jest.fn(),
  },
  useLocalSearchParams: () => ({ username: 'traveler42' }),
  usePathname:          () => '/',
  useSegments:          () => [],
  useFocusEffect: (cb: () => (() => void) | void) => {
    require('react').useEffect(() => {
      const cleanup = cb();
      return typeof cleanup === 'function' ? cleanup : undefined;
    }, []);
  },
}));

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// ── useSession — mutable so each test can set isAuthed independently ──────────
// NOTE: intentionally exhaustive — imports Supabase + native-incompatible modules.
const mockUseSession = jest.fn();
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: (...args: unknown[]) => mockUseSession(...args),
}));

// ── usePublicPassport — returns a resolved public profile ─────────────────────
// NOTE: intentionally exhaustive — calls Supabase and full network stack.
jest.mock('../../../src/hooks/usePublicPassport', () => ({
  usePublicPassport: jest.fn(),
}));

// ── the observed login — only its end matters here ────────────────────────────
let mockLoginStays = true;
jest.mock('../../../src/services/observedOwnerSnapshot.ts', () => ({
  ...jest.requireActual('../../../src/services/observedOwnerSnapshot.ts'),
  captureObservedOwnerSnapshot: () => ({ isCurrent: () => mockLoginStays }),
}));

// ── useFeatureFlags ───────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — fetches from /api/feature-flags on mount.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({ isEnabled: () => false, loading: false }),
}));

// ── useFollow ─────────────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — calls Supabase for follow state.
jest.mock('../../../src/hooks/useFollow', () => ({
  useFollow: () => ({
    isFollowing: false, followsYou: false, loading: false,
    toggling: false, toggle: jest.fn(), followersCount: 0,
  }),
}));

// ── useHighlightRingState ─────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — calls Supabase realtime subscriptions.
jest.mock('../../../src/hooks/useHighlightRingState', () => ({
  useHighlightRingState: () => null,
}));

// ── Services ──────────────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — all import Supabase.
jest.mock('../../../src/services/stampShowcase', () => ({
  getPublicShowcase: jest.fn().mockResolvedValue([]),
}));

// NOTE: intentionally exhaustive — this test never calls blockUser; only its
// presence as an importable module matters for the menu-gating check.
jest.mock('../../../src/services/blocks', () => ({
  blockUser: jest.fn().mockResolvedValue({ ok: true }),
}));

// NOTE: intentionally exhaustive — same as above, unrelated to menu gating.
jest.mock('../../../src/services/messaging', () => ({
  openDirectThread: jest.fn().mockResolvedValue({ ok: false }),
}));

// NOTE: intentionally exhaustive — same as above, unrelated to menu gating.
jest.mock('../../../src/services/reports', () => ({
  submitReport: jest.fn().mockResolvedValue({ ok: true }),
}));

// ── Hooks ─────────────────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — accesses native scroll metrics.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => () => {},
  NavBarFiller:           () => null,
}));

// NOTE: intentionally exhaustive — accesses native inset metrics.
jest.mock('../../../src/hooks/useBottomInset', () => ({
  usePlainBottomInset: () => 0,
}));

// NOTE: intentionally exhaustive — the server's projection; null offers no action, as before it has loaded.
let mockProjection: unknown = null, mockProjectionError: string | null = null, mockRefused: string | null = null;
const mockReloadProjection = jest.fn();
jest.mock('../../../src/hooks/usePassportProjection.ts', () => ({
  usePassportProjection: () => ({ data: mockProjection, loading: false, error: mockProjectionError, refused: mockRefused, reload: mockReloadProjection }),
}));

// ── Lib ───────────────────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — re-exports from context files pulling Zustand.
jest.mock('../../../src/lib/availabilityChip', () => ({
  resolveAvailabilityChip: () => null,
}));

// ── passport utilities ────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — transitively imports RN components needing native modules.
jest.mock('../../../src/components/passport/passportTabs', () => ({
  resolveTabOrder: () => ['postcards', 'map'],
  TAB_LABELS: { postcards: 'Postcards', map: 'Map' },
}));

// ── Sub-component stubs ───────────────────────────────────────────────────────
const Null = () => null;

// NOTE: intentional stub — not under test; pulls heavy SVG / native-image deps.
jest.mock('../../../src/components/passport/PassportIdentityCard', () => ({
  PassportIdentityCard: ({ profile, onMessagePress }: { profile: { displayName: string }; onMessagePress?: () => void }) => require('react').createElement(require('react-native').View, null, require('react').createElement(require('react-native').Text, null, profile.displayName),
    onMessagePress ? require('react').createElement(require('react-native').Text, { onPress: onMessagePress }, 'Message') : null),
  PassportStatsRow: ({ overrideStats }: { overrideStats: { n: number | string; label: string }[] }) => require('react').createElement(require('react-native').Text, { testID: 'stats' }, overrideStats.map((x) => `${x.n} ${x.label}`).join(', ')),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportDivider', () => ({
  PassportDivider: Null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/profile/CircleSection', () => ({
  CircleSection: Null,
}));

// NOTE: intentional stub — isUuidParam must return false so the screen renders
// the full PassportDocumentScreenInner branch (not the UUID redirect).
jest.mock('../../../src/components/profile/UuidHandleRedirect', () => ({
  UuidHandleRedirect: Null,
  isUuidParam: (_s: unknown) => false,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/passport/PassportStampShowcase.tsx', () => ({
  PassportStampShowcase: Null,
}));

// NOTE: the request itself is covered by its own tests; here it only has to stand on the page of a private passport.
jest.mock('../../../src/components/ui/PrivateRequestButton.tsx', () => ({
  PrivateRequestButton: ({ userId, initialPending }: { userId: string; initialPending: boolean }) => require('react').createElement(require('react-native').Text, { testID: 'request' }, `${userId} ${initialPending ? 'pending' : 'open'}`),
}));

// NOTE: intentional stub — not under test here; pulls native video modules.
jest.mock('../../../src/components/HighlightViewer', () => ({
  HighlightViewer: Null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PostcardsTab', () => ({ PostcardsTab: Null }));
jest.mock('../../../src/components/StampsTab',    () => ({ StampsTab:    Null }));
jest.mock('../../../src/components/MemoriesTab',  () => ({ MemoriesTab:  Null }));
jest.mock('../../../src/components/TripsTab',     () => ({ TripsTab:     Null }));
// NOTE: intentional stub — MapTab pulls maplibre native modules.
jest.mock('../../../src/components/MapTab', () => ({ MapTab: Null }));

// ── Typed mock refs ───────────────────────────────────────────────────────────

const { usePublicPassport } = require('../../../src/hooks/usePublicPassport.ts');
const mockUsePublicPassport = usePublicPassport as jest.Mock;

// ── Shared profile fixture ────────────────────────────────────────────────────

const MOCK_PUBLIC_PROFILE = {
  id:                'user-pub-1',
  username:          'traveler42',
  displayName:       'Traveler 42',
  bio:               null,
  avatarUrl:         null,
  homeCity:          null,
  homeCountry:       null,
  travelStyle:       null,
  interests:         [],
  verified:          false,
  verificationStatus: 'unverified',
  verifiedAt:        null,
  passportVisibility: 'public',
  passportTabOrder:  null,
  openToMeet:        false,
  quickStatus:       null,
  createdAt:         null,
} as any;

const BASE_PASSPORT_STATE = {
  profile:              MOCK_PUBLIC_PROFILE,
  postcards:            [],
  loading:              false,
  error:                null,
  isPrivate:            false,
  isFriend:             true,
  friendRequestPending: false,
  previewProfile:       null,
  privateProfileId:     null,
  notFound:             false,
  isBlocked:            false,
  postcardSentinel:     null,
};

import PassportDeepLinkScreen from '../[username].tsx';

const POSTCARD = { id: 'c1', userId: 'user-pub-1', mediaUrl: null, media: [], caption: null, locationName: null, locationCity: 'Kamakura', locationCountry: 'Japan', createdAt: '2026-12-02T10:00:00Z', postId: 'post-1', pinnedAt: null };

// ── Tests ─────────────────────────────────────────────────────────────────────

const VIEWER = { isAuthed: true, userId: 'viewer-user-99' };
const { router } = jest.requireMock('expo-router');
const open = async (state: object, session: object = VIEWER) => {
  mockUseSession.mockReturnValue(session);
  mockUsePublicPassport.mockReturnValue({ ...BASE_PASSPORT_STATE, reload: jest.fn(), ...state });
  const ui = await render(<PassportDeepLinkScreen />);
  await act(async () => {});
  return ui;
};

beforeEach(() => {
  jest.clearAllMocks();
  router.canGoBack.mockReturnValue(true);
  mockProjection = null;
  mockProjectionError = null;
  mockRefused = null;
  mockLoginStays = true;
});

describe('the pages around a passport', () => {
  it('waits with the cover and a way back', async () => {
    await open({ profile: null, loading: true });
    expect(screen.getByLabelText('Loading passport')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(router.back).toHaveBeenCalledTimes(1);
  });

  it('says when nobody has that name', async () => {
    await open({ profile: null, notFound: true });
    expect(screen.getByText("@traveler42 doesn't exist.")).toBeTruthy();
    await fireEvent.press(screen.getByText('Go home'));
    expect(router.replace).toHaveBeenCalledWith('/(tabs)/');
  });

  it.each([[false, 'Send a friend request to view this Passport.', 'priv-1 open'], [true, 'Your request is pending. The owner must accept before you can view their Passport.', 'priv-1 pending']])(
    'keeps a private passport sealed (request pending: %s)', async (friendRequestPending, words, request) => {
      // Even when something slipped through, the page of a private passport draws none of it.
      await open({ profile: null, isPrivate: true, isFriend: false, friendRequestPending, privateProfileId: 'priv-1', previewProfile: { id: 'priv-1', handle: 'quiet.one', displayName: 'Sana Qureshi', avatarUrl: null }, postcards: [POSTCARD] });
      expect(screen.getByText('Sana Qureshi')).toBeTruthy();
      expect(screen.getByText('Private account')).toBeTruthy();
      expect(screen.getByText(words)).toBeTruthy();
      expect(screen.getByTestId('request').props.children).toBe(request);
      expect(screen.queryByTestId('passport-story')).toBeNull();
      expect(screen.queryByText('Kamakura')).toBeNull();
      expect(screen.queryByLabelText('More options')).toBeNull();
    });

  it('tells a blocked viewer nothing but that it is unavailable', async () => {
    await open({ isBlocked: true, postcards: [POSTCARD] });
    expect(screen.getByText("This profile isn't available to you.")).toBeTruthy();
    expect(screen.queryByText('Traveler 42')).toBeNull();
    expect(screen.queryByTestId('passport-story')).toBeNull();
    expect(screen.queryByText('Try again')).toBeNull();
  });

  it('offers to try again after a failed read', async () => {
    const reload = jest.fn();
    await open({ profile: null, error: 'offline', reload });
    await fireEvent.press(screen.getByText('Try again'));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('a no that comes while the passport is open', () => {
  const YES = { userId: MOCK_PUBLIC_PROFILE.id, identity: { userId: MOCK_PUBLIC_PROFILE.id }, restricted: false, viewerContext: 'follower', travelerState: null, availability: null, trust: null, sharedContext: null, actions: {}, stats: { stamps: 0 }, memories: [], upcomingPlans: [], recentStamps: [] };
  /** What the server gives each time the page is opened or begins again. */
  let now: object, reads = 0;
  const said = async (page: Awaited<ReturnType<typeof render>>, projection: { data?: unknown; error?: string; refused?: string }) => {
    mockProjection = projection.data ?? null; mockProjectionError = projection.error ?? null; mockRefused = projection.refused ?? null;
    await page.rerender(<PassportDeepLinkScreen />);
    await act(async () => {});
  };
  const NO = { error: 'Could not verify this Passport. Try again.', refused: 'blocked' };
  const read = async (first: unknown = YES) => {
    reads = 0;
    now = { ...BASE_PASSPORT_STATE, postcards: [POSTCARD] };
    mockUseSession.mockReturnValue(VIEWER);
    // Every mount reads for itself, like the real hook.
    mockUsePublicPassport.mockImplementation(() => ({ ...React.useState(() => { reads += 1; return now; })[0], reload: jest.fn() }));
    mockProjection = first;
    const page = await render(<PassportDeepLinkScreen />);
    await act(async () => {});
    expect(screen.getAllByText('Traveler 42').length).toBeGreaterThan(0);
    expect(reads).toBe(1);
    return page;
  };
  const nothingLeft = () => { for (const gone of ['Traveler 42', 'Kamakura']) expect(screen.queryAllByText(gone)).toHaveLength(0); expect(screen.queryByLabelText('More options')).toBeNull(); };
  const SHUT = { ...BASE_PASSPORT_STATE, profile: null, isFriend: false, postcards: [] };

  it.each([
    ['blocked', { ...SHUT, isBlocked: true }, "This profile isn't available to you."],
    ['the account is gone', { ...SHUT, notFound: true }, "@traveler42 doesn't exist."],
    ['private now', { ...SHUT, isPrivate: true, privateProfileId: 'user-pub-1' }, 'Private account'],
    ['no answer to that', { ...SHUT, error: 'Failed to load passport' }, 'Check your connection.'],
  ])('%s: the name, the photo and the postcards go too', async (_what, then, words) => {
    const page = await read();
    now = then;
    await said(page, NO);
    expect(reads).toBe(2);
    expect(screen.getByText(words)).toBeTruthy();
    nothingLeft();
  });

  it('while the server is asked nothing of the person stands there', async () => {
    const page = await read();
    now = { ...SHUT, loading: true };
    await said(page, NO);
    expect(screen.getByLabelText('Loading passport')).toBeTruthy();
    nothingLeft();
  });

  it('an open menu goes with it', async () => {
    const page = await read();
    await fireEvent.press(screen.getByLabelText('More options'));
    expect(screen.getByRole('button', { name: 'Block' })).toBeTruthy();
    now = { ...SHUT, isBlocked: true };
    await said(page, NO);
    expect(screen.queryByRole('button', { name: 'Block' })).toBeNull();
  });

  it('a Passport for friends beside a public page is not drawn twice at every visit, and a block after that still counts', async () => {
    const page = await read(null);
    await said(page, { ...NO, refused: 'private' });
    expect(reads).toBe(1);
    expect(screen.getAllByText('Traveler 42').length).toBeGreaterThan(0);
    now = { ...SHUT, isBlocked: true };
    await said(page, { data: null }); // the quiet reading asks again
    await said(page, NO);
    expect(reads).toBe(2);
    nothingLeft();
  });

  it('when the server still gives the public page it stays, and is not read in circles', async () => {
    const page = await read();
    await said(page, NO);
    expect(reads).toBe(2);
    expect(screen.getAllByText('Traveler 42').length).toBeGreaterThan(0);
    expect(screen.getByText('Part of the story did not load.')).toBeTruthy();
    await said(page, { data: null });
    await said(page, NO);
    expect(reads).toBe(2);
    // Read again since then, and refused after that: a new no.
    await said(page, { data: YES });
    now = { ...SHUT, isBlocked: true };
    await said(page, NO);
    expect(reads).toBe(3);
    nothingLeft();
  });

  it('a server that is broken or was not reached says no to nobody: the page stays as it is', async () => {
    const page = await read();
    await said(page, { error: 'Could not verify this Passport. Try again.' });
    expect(reads).toBe(1);
    expect(screen.getAllByText('Traveler 42').length).toBeGreaterThan(0);
    expect(screen.getByText('Part of the story did not load.')).toBeTruthy();
  });

  it.each([['the same login', true, 1], ['another login', false, 0]])('a block that was being confirmed still goes through: %s', async (_who, stays, times) => {
    const { blockUser } = require('../../../src/services/blocks.ts');
    const native = require('react-native'), os = native.Platform.OS, alert = jest.spyOn(native.Alert, 'alert').mockImplementation(() => {});
    native.Platform.OS = 'android'; // the question comes at once there; an iPhone waits until the menu has closed
    const page = await read();
    await fireEvent.press(screen.getByLabelText('More options'));
    await fireEvent.press(screen.getByRole('button', { name: 'Block' }));
    const confirm = (alert.mock.calls[0]![2] as { style: string; onPress: () => Promise<void> }[]).find((one) => one.style === 'destructive')!.onPress;
    now = { ...SHUT, isBlocked: true };
    await said(page, NO);
    mockLoginStays = stays;
    await act(async () => { await confirm(); });
    expect(blockUser).toHaveBeenCalledTimes(times);
    expect(router.back).not.toHaveBeenCalled(); // the page that asked is gone; the new one says how it is
    alert.mockRestore(); native.Platform.OS = os;
  });
});

describe('the numbers on the cover', () => {
  it.each([
    ['one postcard', { postcards: [POSTCARD] }, '1 Postcards, 1 Countries, 1 Cities'],
    ['an empty wall', {}, '0 Postcards, 0 Countries, 0 Cities'],
    // Not read is not nothing.
    ['a wall that failed', { postcardSentinel: 'load_failed' }, '— Postcards, — Countries, — Cities'],
    ['a wall for somebody else', { postcardSentinel: 'unavailable' }, '— Postcards, — Countries, — Cities'],
    ['a wall that is still being read', { postcardsLoading: true }, '— Postcards, — Countries, — Cities'],
  ])('for %s', async (_what, state, words) => {
    await open(state);
    expect(screen.getByTestId('stats').props.children).toContain(words);
  });
});

describe('the travel map', () => {
  // MapTab reads /me/passport/map: the countries and cities of whoever is looking.
  it('is not offered on somebody else\'s passport', async () => {
    await open({ postcards: [POSTCARD] });
    expect(screen.getByRole('tab', { name: 'Postcards' })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Map' })).toBeNull();
  });

  it('is offered to the owner who looks at their public passport', async () => {
    await open({ postcards: [POSTCARD] }, { isAuthed: true, userId: MOCK_PUBLIC_PROFILE.id });
    expect(screen.getByRole('tab', { name: 'Map' })).toBeTruthy();
  });
});

describe('the story in it', () => {
  it('is told from the postcards and from what the projection allows this viewer', async () => {
    mockProjection = { userId: MOCK_PUBLIC_PROFILE.id, identity: { userId: MOCK_PUBLIC_PROFILE.id }, restricted: false, viewerContext: 'follower', travelerState: null, availability: null, trust: null, sharedContext: null, actions: {}, stats: { stamps: 4 }, memories: [], upcomingPlans: [], featuredJourney: null,
      recentStamps: [{ name: 'Seoul', city: 'Seoul', country: 'South Korea', earnedAt: '2026-09-02T10:00:00Z', verification: 'verified', artworkUrl: null }] };
    await open({ postcards: [POSTCARD] });
    expect(screen.getByText('Kamakura')).toBeTruthy();
    expect(screen.getByLabelText('Seoul stamp, Verified')).toBeTruthy();
    expect(screen.getByText('3 earlier stamps are in the collection below.')).toBeTruthy();
  });

  it('does not say that there is nothing while the postcards are still being read', async () => {
    mockProjection = { userId: MOCK_PUBLIC_PROFILE.id, identity: { userId: MOCK_PUBLIC_PROFILE.id }, restricted: false, viewerContext: 'follower', travelerState: null, availability: null, trust: null, sharedContext: null, actions: {}, stats: { stamps: 0 }, memories: [], upcomingPlans: [], featuredJourney: null, recentStamps: [], interests: [] };
    const page = await open({ postcardsLoading: true });
    expect(screen.queryByText('Nothing to read yet')).toBeNull();
    expect(screen.getByLabelText('Loading the story')).toBeTruthy();
    mockUsePublicPassport.mockReturnValue({ ...BASE_PASSPORT_STATE, reload: jest.fn() });
    await page.rerender(<PassportDeepLinkScreen />);
    expect(screen.getByText('Nothing to read yet')).toBeTruthy();
  });

  it('says that a part is missing when the projection could not be read, and reads it again', async () => {
    mockProjectionError = 'Could not verify this Passport. Try again.';
    await open({ postcards: [POSTCARD] });
    expect(screen.getByText('Part of the story did not load.')).toBeTruthy();
    expect(screen.getByText('Kamakura')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again, load the story' }));
    expect(mockReloadProjection).toHaveBeenCalledTimes(1);
  });

  it('asks at once what may still be offered when the server refuses a chat, and not when it was not reached', async () => {
    const { openDirectThread } = require('../../../src/services/messaging.ts');
    mockProjection = { userId: MOCK_PUBLIC_PROFILE.id, identity: { userId: MOCK_PUBLIC_PROFILE.id }, restricted: false, viewerContext: 'follower', travelerState: null, availability: null, trust: null, sharedContext: null, actions: { can_message: true }, stats: { stamps: 0 }, memories: [], upcomingPlans: [], featuredJourney: null, recentStamps: [], interests: [] };
    await open({ postcards: [POSTCARD] });
    const press = () => act(async () => { fireEvent.press(screen.getByText('Message')); });
    openDirectThread.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'network_unreachable' });
    await press();
    expect(mockReloadProjection).not.toHaveBeenCalled();
    openDirectThread.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'forbidden', message: 'no' });
    await press();
    expect(mockReloadProjection).toHaveBeenCalledTimes(1);
  });

  it('closes an open memory with the reading it came from, and does not open it again by itself', async () => {
    const memory = { id: 'm1', title: 'Night market', city: 'Seoul', country: 'South Korea', category: null, photoUrl: null, earnedAt: '2026-09-02T10:00:00Z', tripId: null };
    const read = { userId: MOCK_PUBLIC_PROFILE.id, identity: { userId: MOCK_PUBLIC_PROFILE.id }, restricted: false, viewerContext: 'follower', travelerState: null, availability: null, trust: null, sharedContext: null, actions: {}, stats: { stamps: 0 }, memories: [memory], upcomingPlans: [], featuredJourney: null, recentStamps: [], interests: [] };
    mockProjection = read;
    const page = await open({ postcards: [POSTCARD] });
    const again = async (data: unknown) => { mockProjection = data; await page.rerender(<PassportDeepLinkScreen />); await act(async () => {}); };
    await fireEvent.press(screen.getByText('Night market'));
    expect(screen.getByTestId('passport-memory-detail')).toBeTruthy();
    await again({ ...read, travelerState: null }); // the quiet reading of every half minute leaves it open
    expect(screen.getByTestId('passport-memory-detail')).toBeTruthy();
    await again(null);
    expect(screen.queryByTestId('passport-memory-detail')).toBeNull();
    await again(read);
    expect(screen.getByText('Night market')).toBeTruthy();
    expect(screen.queryByTestId('passport-memory-detail')).toBeNull();
    await fireEvent.press(screen.getByText('Night market'));
    expect(screen.getByTestId('passport-memory-detail')).toBeTruthy();
  });

  it('does not tell a signed-out visitor that there is nothing, because they may only read postcards', async () => {
    mockProjectionError = 'Sign in to see this Passport.';
    await open({}, { isAuthed: false, userId: null });
    expect(screen.queryByTestId('passport-story')).toBeNull();
    expect(screen.queryByText('Part of the story did not load.')).toBeNull();
  });
});
