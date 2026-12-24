/**
 * Public passport screen — ⋯ button absent for unauthenticated visitors
 *
 * Confirms that the "More options" (⋯) button in the nav header of
 * app/passport/[username].tsx is:
 *   • NOT rendered when viewed by an unauthenticated user (isAuthed=false)
 *   • IS rendered when viewed by an authenticated, non-owner user (isAuthed=true, !isOwner)
 *
 * The gate is the ternary on line 348:
 *   {isAuthed && !isOwner ? <Pressable accessibilityLabel="More options" …> : <View …>}
 *
 * Purely client-side: the flag is set by useSession().isAuthed — no server call
 * is needed to drive the assertion.
 *
 * Run with: pnpm test:component
 */

import React from 'react';
import { submitReport } from '../../../src/services/reports';
import { blockUser } from '../../../src/services/blocks';
import { Alert, Platform } from 'react-native';
import { moveAccessibilityFocusTo } from '../../../src/platform/input-assistance/components/a11yFocus.ts';

// NOTE: replace only the native focus bridge.
jest.mock('../../../src/platform/input-assistance/components/a11yFocus.ts', () => ({
  ...jest.requireActual('../../../src/platform/input-assistance/components/a11yFocus.ts'),
  moveAccessibilityFocusTo: jest.fn(() => true),
}));

const mockMoreModal = jest.fn();
// NOTE: expose actual dismissal timing instead of relying on a timer in the renderer.
jest.mock('react-native', () => {
  const rn = jest.requireActual('react-native');
  return new Proxy(rn, { get(target, property, receiver) {
    if (property === 'Modal') return (props: any) => {
      if (props.testID === 'passport-actions') mockMoreModal(props);
      return props.visible ? require('react').createElement(target.View, null, props.children) : null;
    };
    return Reflect.get(target, property, receiver);
  } });
});
async function finishMenuDismissal() {
  // Android waits for its window to settle; iOS reports the dismissal.
  if (Platform.OS !== 'ios') { await act(async () => { jest.advanceTimersByTime(5000); }); return; }
  const dismiss = mockMoreModal.mock.calls.at(-1)![0].onDismiss;
  await act(async () => { dismiss(); dismiss(); });
}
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
let mockProjection: unknown = null;
jest.mock('../../../src/hooks/usePassportProjection.ts', () => ({
  usePassportProjection: () => ({ data: mockProjection, loading: false, error: null }),
}));

// ── Lib ───────────────────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — re-exports from context files pulling Zustand.
jest.mock('../../../src/lib/availabilityChip', () => ({
  resolveAvailabilityChip: () => null,
}));

// ── passport utilities ────────────────────────────────────────────────────────
// NOTE: intentionally exhaustive — transitively imports RN components needing native modules.
jest.mock('../../../src/components/passport/passportTabs', () => ({
  resolveTabOrder: () => ['postcards'],
  TAB_LABELS: { postcards: 'Postcards' },
}));

// ── Sub-component stubs ───────────────────────────────────────────────────────
const Null = () => null;

// NOTE: intentional stub — not under test; pulls heavy SVG / native-image deps.
jest.mock('../../../src/components/passport/PassportIdentityCard', () => ({
  PassportIdentityCard: ({ onMessagePress }: { onMessagePress?: () => void }) => onMessagePress
    ? require('react').createElement(require('react-native').Pressable, { testID: 'message', onPress: onMessagePress }) : null,
  PassportStatsRow:     Null,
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
jest.mock('../../../src/components/stamps/PublicStampShowcaseSection', () => ({
  PublicStampShowcaseSection: Null,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/privacy/PrivateProfileWall', () => ({
  PrivateProfileWall: Null,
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

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('Public passport screen — ⋯ button visibility for unauthenticated visitor', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUsePublicPassport.mockReturnValue(BASE_PASSPORT_STATE);
  });

  afterEach(async () => {
    await act(async () => {});
  });

  it.each([true, false])('returns from a missing passport with prior history = %s and keeps Go home distinct', async warm => {
    const { router } = jest.requireMock('expo-router');
    router.canGoBack.mockReturnValue(warm);
    mockUseSession.mockReturnValue({ isAuthed: false, userId: null });
    mockUsePublicPassport.mockReturnValue({ ...BASE_PASSPORT_STATE, profile: null, notFound: true });
    await render(<PassportDeepLinkScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Back' }));
    if (warm) {
      expect(router.back).toHaveBeenCalledTimes(1);
      expect(router.replace).not.toHaveBeenCalled();
    } else {
      expect(router.replace).toHaveBeenCalledWith('/(tabs)/');
      expect(router.back).not.toHaveBeenCalled();
    }
    jest.clearAllMocks();
    await fireEvent.press(screen.getByText('Go home'));
    expect(router.replace).toHaveBeenCalledWith('/(tabs)/');
    expect(router.back).not.toHaveBeenCalled();
  });

  it('does NOT render the ⋯ button when the visitor is unauthenticated (isAuthed=false)', async () => {
    // Anonymous visitor: no session, no userId.
    mockUseSession.mockReturnValue({ isAuthed: false, userId: null });

    await render(<PassportDeepLinkScreen />);
    await act(async () => {});

    // The "More options" button must be completely absent — not just disabled.
    expect(screen.queryByLabelText('More options')).toBeNull();
  });

  it('renders the ⋯ button when the visitor is authenticated and is NOT the owner', async () => {
    // Authenticated visitor viewing someone else's passport.
    mockUseSession.mockReturnValue({ isAuthed: true, userId: 'viewer-user-99' });

    await render(<PassportDeepLinkScreen />);
    await act(async () => {});

    // The profile.id ('user-pub-1') !== viewerUserId ('viewer-user-99') so
    // isOwner=false, meaning the button should appear.
    expect(screen.getByLabelText('More options')).toBeTruthy();
  });

  it('exposes the report picker, a safe way to exit both levels and the original reasons', async () => {
    mockUseSession.mockReturnValue({ isAuthed: true, userId: 'viewer-user-99' });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const press = (name: string) => fireEvent.press(screen.getByRole('button', { name }));
    try {
      await render(<PassportDeepLinkScreen />);
      await press('More options');
      await press('Cancel');
      await press('More options');
      expect(screen.getByRole('button', {name:'Block'})).toBeTruthy();
      await press('Report');
      await press('Cancel');
      expect(submitReport).not.toHaveBeenCalled();
      await press('More options');
      await press('Report');
      await press('Harassment');
      if (Platform.OS === 'ios') expect(submitReport).not.toHaveBeenCalled();
      await finishMenuDismissal();
      expect(submitReport).toHaveBeenCalledTimes(1);
      expect(submitReport).toHaveBeenCalledWith({ targetUserId: MOCK_PUBLIC_PROFILE.id, reason: 'harassment' });
      expect(blockUser).not.toHaveBeenCalled();
    } finally { alert.mockRestore(); }
  });

  it('requires the existing destructive confirmation and ignores it after the profile closes', async () => {
    mockUseSession.mockReturnValue({ isAuthed: true, userId: 'viewer-user-99' });
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    try {
      const ui = await render(<PassportDeepLinkScreen />);
      await fireEvent.press(screen.getByRole('button', { name: 'More options' }));
      await fireEvent.press(screen.getByRole('button', { name: 'Block' }));
      if (Platform.OS === 'ios') expect(alert).not.toHaveBeenCalled();
      await finishMenuDismissal();
      expect(alert).toHaveBeenCalledTimes(1);
      const confirm = alert.mock.calls[0][2]?.find(b => b.style === 'destructive');
      expect(confirm?.text).toBe('Block');
      expect(blockUser).not.toHaveBeenCalled();
      await ui.unmount();
      await act(async () => { await confirm!.onPress!(); });
      expect(blockUser).not.toHaveBeenCalled();
    } finally { alert.mockRestore(); }
  });

  it('does NOT render the ⋯ button when the authenticated viewer IS the owner', async () => {
    // The viewer's userId matches the profile id — they are the owner.
    mockUseSession.mockReturnValue({ isAuthed: true, userId: 'user-pub-1' });

    await render(<PassportDeepLinkScreen />);
    await act(async () => {});

    // Owner view: no block/report options, button absent.
    expect(screen.queryByLabelText('More options')).toBeNull();
  });
});

describe('Public passport menu — focus return and refused actions', () => {
  const native = Platform.OS;
  const { router } = jest.requireMock('expo-router');
  const button = (name: string) => screen.getByRole('button', { name });
  let alert: jest.SpyInstance;
  beforeEach(() => {
    jest.clearAllMocks();
    router.canGoBack.mockReturnValue(true);
    mockUsePublicPassport.mockReturnValue(BASE_PASSPORT_STATE);
    mockUseSession.mockReturnValue({ isAuthed: true, userId: 'viewer-user-99' });
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(async () => { await act(async () => {}); alert.mockRestore(); Platform.OS = native; });
  const confirmBlock = async () => {
    await fireEvent.press(button('More options'));
    await fireEvent.press(button('Block'));
    await finishMenuDismissal();
    return alert.mock.calls[0][2].find((b: { style: string }) => b.style === 'destructive').onPress as () => Promise<void>;
  };

  describe.each(['ios', 'android'] as const)('on %s', os => {
    beforeEach(() => { jest.useFakeTimers(); });
    afterEach(() => { jest.useRealTimers(); });
    it.each(['Cancel', 'Cancel from the report reasons', 'escape', 'system back'])('returns focus to the opener once after %s', async exit => {
      Platform.OS = os;
      await render(<PassportDeepLinkScreen />);
      await fireEvent.press(button('More options'));
      if (exit === 'Cancel from the report reasons') await fireEvent.press(button('Report'));
      if (exit === 'escape') await fireEvent(screen.getByTestId('passport-actions-content'), 'accessibilityEscape');
      else if (exit === 'system back') await act(async () => { mockMoreModal.mock.lastCall![0].onRequestClose(); });
      else await fireEvent.press(button('Cancel'));
      expect(screen.queryByText('Cancel')).toBeNull();
      expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
      await finishMenuDismissal();
      expect(moveAccessibilityFocusTo).toHaveBeenCalledTimes(1);
      expect((moveAccessibilityFocusTo as jest.Mock).mock.calls[0][0]).toBeTruthy();
    });

    it('leaves focus to the confirmation when Block is chosen', async () => {
      Platform.OS = os;
      await render(<PassportDeepLinkScreen />);
      await confirmBlock();
      expect(alert).toHaveBeenCalledTimes(1);
      await finishMenuDismissal();
      expect(moveAccessibilityFocusTo).not.toHaveBeenCalled();
    });
  });

  it.each(['refused', 'thrown'])('reports a %s report and keeps the menu usable', async kind => {
    if (kind === 'refused') (submitReport as jest.Mock).mockResolvedValueOnce({ ok: false, error: 'Offline' });
    else (submitReport as jest.Mock).mockRejectedValueOnce(new Error('offline'));
    await render(<PassportDeepLinkScreen />);
    await fireEvent.press(button('More options'));
    await fireEvent.press(button('Report'));
    await fireEvent.press(button('Spam'));
    await finishMenuDismissal();
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith('Could not submit report', kind === 'refused' ? 'Check your connection and try again.' : 'Please try again.');
    await fireEvent.press(button('More options'));
    expect(button('Report')).toBeTruthy();
  });

  it.each(['refused', 'thrown'])('reports a %s block and stays on the passport', async kind => {
    if (kind === 'refused') (blockUser as jest.Mock).mockResolvedValueOnce({ ok: false, error: 'Offline' });
    else (blockUser as jest.Mock).mockRejectedValueOnce(new Error('offline'));
    await render(<PassportDeepLinkScreen />);
    const confirm = await confirmBlock();
    await act(async () => { await confirm(); });
    expect(alert).toHaveBeenLastCalledWith('Error', kind === 'refused' ? 'Could not block user. Check your connection.' : 'Could not block user');
    expect(router.back).not.toHaveBeenCalled();
  });

  it('does not navigate away from a later screen when a block finishes after leaving', async () => {
    let finish!: (result: { ok: boolean }) => void;
    (blockUser as jest.Mock).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const ui = await render(<PassportDeepLinkScreen />);
    const confirm = await confirmBlock();
    await act(async () => { void confirm(); });
    await ui.unmount();
    await act(async () => { finish({ ok: true }); });
    expect(router.back).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('still leaves the passport after a confirmed block on the current screen', async () => {
    await render(<PassportDeepLinkScreen />);
    const confirm = await confirmBlock();
    await act(async () => { await confirm(); });
    expect(blockUser).toHaveBeenCalledTimes(1);
    expect(router.back).toHaveBeenCalledTimes(1);
  });
});

describe('Public passport screen: Message, when no chat can be opened', () => {
  const { openDirectThread } = jest.requireMock('../../../src/services/messaging');
  const { router } = jest.requireMock('expo-router');
  let alert: jest.SpyInstance;
  beforeEach(() => {
    jest.clearAllMocks();
    mockUsePublicPassport.mockReturnValue(BASE_PASSPORT_STATE);
    mockUseSession.mockReturnValue({ isAuthed: true, userId: 'viewer-user-99' });
    mockProjection = { actions: { can_message: true } };
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => { mockProjection = null; alert.mockRestore(); });

  const no = { ok: false, data: null, errorKind: 'forbidden', refused: true };
  const OLD_CHAT = ' If you already have a chat with them, use that one.';
  // The words of the share sheets (chatNotOpened.ts).
  it.each([
    ['a message request comes first', { ...no, reason: 'message_request_required', message: 'This user requires a message request first. Use POST /api/users/:userId/message-request.' },
      'This person takes a message request before a new chat, so nothing was sent. You can send one from their profile.' + OLD_CHAT],
    ['every other no', { ...no, message: 'Cannot message this user' }, "You can't start a new chat with this person, so nothing was sent." + OLD_CHAT],
    ['CONTROL: a failure that can pass', { ok: false, data: null, errorKind: 'network_unreachable' }, 'Could not open a chat with this person. Please try again.'],
  ])('%s: the words say what is possible', async (_name, result, words) => {
    openDirectThread.mockResolvedValueOnce(result);
    await render(<PassportDeepLinkScreen />);
    await fireEvent.press(screen.getByTestId('message'));
    await act(async () => {});
    expect(alert.mock.calls).toEqual([["Couldn't start conversation", words]]);
    expect(router.push).not.toHaveBeenCalled();
  });

  it('CONTROL: a chat that opens is opened, also an old one', async () => {
    openDirectThread.mockResolvedValueOnce({ ok: true, data: { threadId: 'dm', created: false } });
    await render(<PassportDeepLinkScreen />);
    await fireEvent.press(screen.getByTestId('message'));
    await act(async () => {});
    expect(router.push).toHaveBeenCalledWith(expect.stringMatching(/^\/messages\/dm\?/));
    expect(alert).not.toHaveBeenCalled();
  });
});
