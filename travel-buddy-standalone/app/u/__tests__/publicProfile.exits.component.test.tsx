/**
 * Every state of the public profile has a working Back, with and without
 * history, and an acknowledged block leaves the profile exactly once. A profile
 * opened from a shared /u link is the only screen in the stack, where a plain
 * router.back() does nothing.
 *
 * Run with: pnpm test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { render, screen, act, fireEvent } from '@testing-library/react-native';
import { router } from 'expo-router';

const mockNav = { stack: [] as string[], focused: true, listeners: new Set<() => void>() };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: {
    push: jest.fn(),
    canGoBack: () => mockNav.stack.length > 1,
    back: jest.fn(() => { if (mockNav.stack.length > 1) mockNav.stack.pop(); }),
    replace: jest.fn((href: string) => { mockNav.stack.splice(-1, 1, href); }),
  },
  useLocalSearchParams: () => ({ username: 'traveler42' }),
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


// NOTE: intentionally exhaustive — the real hook calls Supabase and network.
jest.mock('../../../src/hooks/usePublicPassport', () => ({
  usePublicPassport: jest.fn(),
}));

const mockFriend = { status: 'none', remove: jest.fn(async () => ({ ok: true })) };
const mockGetProfileByHandle = jest.fn();
const mockGetPublicShowcase  = jest.fn();

// NOTE: intentionally exhaustive — the real module imports Supabase.
jest.mock('../../../src/services/friends', () => ({
  getProfileByHandle: (...args: unknown[]) => mockGetProfileByHandle(...args),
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
  useHighlightRingState: () => null,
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
jest.mock('../../../src/components/PassportHero', () => ({ PassportHero: ({ children }: { children?: React.ReactNode }) => children ?? null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/HighlightViewer', () => ({ HighlightViewer: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/PostcardsTab', () => ({ PostcardsTab: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/StampsTab', () => ({ StampsTab: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/stamps/StampButton', () => ({ StampButton: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/AboutTab', () => ({ AboutTab: Null }));
// NOTE: intentional stub — not under test here; real MapTab pulls maplibre native modules.
jest.mock('../../../src/components/MapTab', () => ({ MapTab: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ReportSheet', () => ({ ReportSheet: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/TenKStampsBadge', () => ({ TenKStampsBadge: Null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/privacy/PrivateProfileWall', () => ({ PrivateProfileWall: Null }));

import PublicPassportScreen from '../[username].tsx';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
const { usePublicPassport } = jest.requireMock('../../../src/hooks/usePublicPassport.ts');
const mockUsePublicPassport  = usePublicPassport as jest.Mock;

function profile(extra: Record<string, unknown>) {
  return {
    id: 'user-pub-1', handle: 'traveler42', name: 'Traveler 42',
    displayName: 'Traveler 42', avatarUrl: null, coverUrl: null,
    bio: null, homeCity: null, isPrivate: false, isOwnProfile: false,
    openToMeet: false, spokenLanguages: [], travelStyles: [],
    verificationLevel: 'none', ...extra,
  };
}

function hookState(p: ReturnType<typeof profile> | null, extra: Record<string, unknown> = {}) {
  return {
    profile: p, postcards: [], loading: false, error: null, isPrivate: false,
    previewProfile: null, isFriend: false, friendRequestPending: false,
    privateProfileId: null, notFound: false, isBlocked: false, blockedTargetId: null,
    postcardSentinel: null, reload: jest.fn(), ...extra,
  };
}

const SOCIAL = {
  id: 'user-pub-1', handle: 'traveler42', name: 'Traveler 42', openToMeet: false,
  isPrivate: false, isOwnProfile: false, spokenLanguages: [], travelStyles: [],
};

jest.setTimeout(20000);

const HERE = '/u/traveler42';
const STACKS = {
  'with history': { before: ['/wall', '/search', HERE], after: ['/wall', '/search'] },
  'on an empty stack': { before: [HERE], after: ['/(tabs)'] },
};
type Opened = keyof typeof STACKS;
const opened = Object.keys(STACKS) as Opened[];

const STATES: Record<string, () => Record<string, unknown>> = {
  loading: () => hookState(null, { loading: true }),
  normal: () => hookState(profile({})),
  private: () => hookState(null, { isPrivate: true, privateProfileId: 'user-pub-1' }),
  'private for a friend without a passport': () => hookState(null, { isPrivate: true, isFriend: true }),
  unavailable: () => hookState(null, { notFound: true }),
  blocked: () => hookState(null, { isBlocked: true }),
  'failed to load': () => hookState(null, { error: 'Failed to load passport' }),
};

const { blockUser } = jest.requireMock('../../../src/services/blocks');
const block = blockUser as jest.Mock;
let alertSpy: jest.SpyInstance;
beforeEach(() => {
  jest.clearAllMocks();
  block.mockReset();
  mockNav.focused = true;
  mockGetPublicShowcase.mockResolvedValue([]);
  mockGetProfileByHandle.mockResolvedValue({ ok: true, data: SOCIAL });
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});
afterEach(() => alertSpy.mockRestore());

async function setFocused(value: boolean) {
  await act(async () => { mockNav.focused = value; mockNav.listeners.forEach((fn) => fn()); });
}

/** Opens the menu and answers the confirmation; does not wait for the server. */
async function answerBlock(answer: 'Block' | 'Cancel') {
  mockUsePublicPassport.mockReturnValue(hookState(profile({})));
  const view = await render(<PublicPassportScreen />);
  await fireEvent.press(await screen.findByRole('button', { name: 'More options' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Block user' }));
  const buttons = alertSpy.mock.calls.find((c) => c[0] === 'Block user')![2] as Array<{ text: string; onPress?: () => void }>;
  await act(async () => { void buttons.find((b) => b.text === answer)!.onPress?.(); });
  return view;
}

describe.each(opened)('opened %s', (how) => {
  const { before, after } = STACKS[how];
  beforeEach(() => { mockNav.stack = [...before]; });

  it.each(Object.keys(STATES))('Back leaves the profile once: %s', async (name) => {
    mockUsePublicPassport.mockReturnValue(STATES[name]());
    await render(<PublicPassportScreen />);
    await act(async () => {});
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    expect(mockNav.stack).toEqual(after);
  });

  it('a block exits once, and only after it is acknowledged', async () => {
    let acknowledge!: (value: unknown) => void;
    block.mockReturnValue(new Promise((resolve) => { acknowledge = resolve; }));
    await answerBlock('Block');
    expect(block).toHaveBeenCalledWith('user-pub-1');
    expect(mockNav.stack).toEqual(before);
    await act(async () => { acknowledge({ ok: true }); });
    expect(mockNav.stack).toEqual(after);
  });

  it('a failed block stays and says so', async () => {
    block.mockResolvedValue({ ok: false, error: 'Failed to block user' });
    await answerBlock('Block');
    expect(alertSpy).toHaveBeenCalledWith('There was a problem', expect.any(String));
    expect(mockNav.stack).toEqual(before);
  });

  it('a cancelled block stays and sends nothing', async () => {
    await answerBlock('Cancel');
    expect(block).not.toHaveBeenCalled();
    expect(mockNav.stack).toEqual(before);
  });
});

it('a block acknowledged after the person already left does not go back again', async () => {
  mockNav.stack = ['/wall', '/search', HERE];
  let acknowledge!: (value: unknown) => void;
  block.mockReturnValue(new Promise((resolve) => { acknowledge = resolve; }));
  const view = await answerBlock('Block');
  await act(async () => { router.back(); });
  await view.unmount();
  await act(async () => { acknowledge({ ok: true }); });
  expect(mockNav.stack).toEqual(['/wall', '/search']);
});

it('a block acknowledged under another screen exits only when the profile is in front again', async () => {
  mockNav.stack = ['/wall', '/search', HERE];
  let acknowledge!: (value: unknown) => void;
  block.mockReturnValue(new Promise((resolve) => { acknowledge = resolve; }));
  await answerBlock('Block');
  mockNav.stack.push('/followers');
  await setFocused(false);
  await act(async () => { acknowledge({ ok: true }); });
  expect(mockNav.stack).toEqual(['/wall', '/search', HERE, '/followers']);
  mockNav.stack.pop();
  await setFocused(true);
  expect(mockNav.stack).toEqual(['/wall', '/search']);
});

it('a chat that could not be opened is explained in the words of the app, not of the server', async () => {
  mockNav.stack = [HERE];
  const { openDirectThread } = jest.requireMock('../../../src/services/messaging');
  openDirectThread.mockResolvedValueOnce({ ok: false, data: null, errorKind: 'forbidden', message: 'This user requires a message request first. Use POST /api/users/:userId/message-request.' });
  mockUsePublicPassport.mockReturnValue(hookState(profile({})));
  await render(<PublicPassportScreen />);
  await fireEvent.press(await screen.findByText('Message'));
  expect(alertSpy).toHaveBeenCalledWith("Couldn't start conversation", 'This person takes a message request before a new chat, so nothing was sent. You can send one from their profile. If you already have a chat with them, use that one.');
});

describe('a question that is still open when somebody else has signed in', () => {
  const { getMuteStatus, unmuteUser } = jest.requireMock('../../../src/services/mutes');
  beforeEach(() => { mockNav.stack = [HERE]; mockUsePublicPassport.mockReturnValue(hookState(profile({}))); setDiscoveryViewerFromSession('me'); });
  afterEach(() => { mockFriend.status = 'none'; getMuteStatus.mockResolvedValue({ ok: true, data: { muted: false } }); setDiscoveryViewerFromSession(null); });

  const QUESTIONS = [
    ['Block', async () => {
      await fireEvent.press(await screen.findByRole('button', { name: 'More options' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Block user' }));
    }, block],
    ['Unfriend', async () => { await fireEvent.press((await screen.findAllByText('Friends')).at(-1)!); }, mockFriend.remove],
    ['Unmute', async () => { await fireEvent.press(await screen.findByText(/^Muted/)); }, unmuteUser],
  ] as const;
  async function ask(button: string, open: () => Promise<void>) {
    mockFriend.status = button === 'Unfriend' ? 'friends' : 'none';
    getMuteStatus.mockResolvedValue({ ok: true, data: { muted: button === 'Unmute' } });
    await render(<PublicPassportScreen />);
    await open();
    const buttons = alertSpy.mock.calls[0]![2] as Array<{ text: string; onPress?: () => unknown }>;
    return () => act(async () => { await buttons.find((b) => b.text === button)!.onPress!(); });
  }

  it.each(QUESTIONS)('%s changes nothing', async (button, open, request) => {
    block.mockResolvedValue({ ok: true });
    const press = await ask(button, open);
    setDiscoveryViewerFromSession('other');
    await press();
    expect(request).not.toHaveBeenCalled();
    expect(mockNav.stack).toEqual([HERE]);
  });

  it.each(QUESTIONS)('CONTROL: %s from the account that was asked is sent', async (button, open, request) => {
    block.mockResolvedValue({ ok: true });
    await (await ask(button, open))();
    expect(request).toHaveBeenCalledTimes(1);
  });
});

it('the menu offers Unmute for a muted person, as the server answers it', async () => {
  const { getMuteStatus } = jest.requireMock('../../../src/services/mutes');
  mockNav.stack = [HERE];
  mockUsePublicPassport.mockReturnValue(hookState(profile({})));
  getMuteStatus.mockResolvedValue({ ok: true, data: { userId: 'user-pub-1', muted: true, muteTypes: ['all'] } });
  await render(<PublicPassportScreen />);
  await fireEvent.press(await screen.findByRole('button', { name: 'More options' }));
  expect(await screen.findByText('Unmute')).toBeTruthy();
  getMuteStatus.mockResolvedValue({ ok: true, data: { muted: false } });
});

it('the map of a journey is a tab of one\'s own page only: it draws the travels of whoever looks at it', async () => {
  mockNav.stack = [HERE];
  mockUsePublicPassport.mockReturnValue(hookState(profile({})));
  await render(<PublicPassportScreen />);
  await act(async () => {});
  expect(screen.getByRole('tab', { name: 'About' })).toBeTruthy();
  expect(screen.queryByRole('tab', { name: 'Map' })).toBeNull();
});
