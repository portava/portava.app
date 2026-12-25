/**
 * Trip Detail (app/trip/[id].tsx) — WP-10 collaboration surfaces mounted
 * (census-trips §77): join-request review, ballots, transport policy,
 * lifecycle, shared contents, geofence check-in, post-trip; and "Mark trip as
 * complete" goes through POST /complete (COMPLETE_TRIP), not a status PATCH.
 *
 * Mock setup copied from TripDetail.remindMeEntry.component.test.tsx:
 *
 * Task #3574: trip and saved-place surfaces get a "Remind me" row that
 * pushes into /reminders/new with a preset target so the user never has to
 * re-pick the attachment on the create screen. Pins that:
 *   - the button only renders when authenticated (mirrors the other
 *     owner/auth-gated action-bar buttons already on this screen)
 *   - tapping it pushes exactly one route, to /reminders/new, with
 *     targetType=trip, targetId=<trip id>, and targetLabel=<trip title>
 *
 * Run with: pnpm --dir travel-buddy-standalone run test:component
 */
import React from 'react';
import { render, act, screen, fireEvent } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { speaking } from '../../../src/i18n/testing/speaking.ts';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

// The page reads its timer for the observed login only.
jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));

// ── Safe-area ─────────────────────────────────────────────────────────────────
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// ── expo-router ───────────────────────────────────────────────────────────────
const mockPush = jest.fn(), mockReplace = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: (...args: unknown[]) => mockPush(...args), back: jest.fn(), replace: (...args: unknown[]) => mockReplace(...args) },
  useLocalSearchParams: () => ({ id: 'trip-abc' }),
  useFocusEffect: (cb: () => (() => void) | void) => {
    const React = require('react');
    React.useEffect(() => {
      const cleanup = cb();
      return typeof cleanup === 'function' ? cleanup : undefined;
    }, []);
  },
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => jest.fn(),
  NAV_BAR_FILLER_HEIGHT: 96,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useBottomInset', () => ({
  usePlainBottomInset: () => 130,
  PlainBottomFiller: () => null,
  BOTTOM_BREATHING_ROOM: 24,
  useStickyBarInset: () => ({ inset: 130, onBarLayout: () => {} }),
  useKeyboardVisible: () => false,
  useBottomInset: () => 130,
  useLayoverAwareBottomInset: () => 130,
}));

// ── Session — mutable so both auth states can be exercised ────────────────────
let mockSessionValue: { isAuthed: boolean; configured: boolean; userId: string | null } = {
  isAuthed: true,
  configured: true,
  userId: 'u1',
};
// NOTE: intentional stub — the mutable mockSessionValue is the thing under test.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => mockSessionValue,
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({
  useRentABuddyFlag: () => ({ enabled: false }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/stamps/StampEarnedToast', () => ({
  useStampToast: () => ({ checkForNewStamps: jest.fn() }),
}));

// ── Backend hooks ─────────────────────────────────────────────────────────────
let mockTripOwner = 'u1';
let mockTripNamed = true;
let mockTripRead: 'visible' | 'pending' | 'private' = 'visible';
const mockReloadTrip = jest.fn().mockResolvedValue(undefined);
// The real useTrip delivers a new read as hook state. The compiled screen skips a
// re-render with unchanged props, so tests must deliver it the same way.
const mockTripReaders = new Set<() => void>();
const deliverTripRead = () => act(async () => { mockTripReaders.forEach(notify => notify()); });
// NOTE: intentional stub — fixed trip fixture; not under test here.
jest.mock('../../../src/hooks/useBackend', () => ({
  useTrip: () => {
    const { useEffect, useReducer } = require('react');
    const [accessRevision, notify] = useReducer((n: number) => n + 1, 0);
    useEffect(() => {
      mockTripReaders.add(notify);
      return () => { mockTripReaders.delete(notify); };
    }, []);
    return {
      accessRevision,
      data: mockTripRead !== 'visible' ? null : {
        id: 'trip-abc',
        title: mockTripNamed ? 'Remind Me Test Trip' : null,
        destinationCity: mockTripNamed ? 'Lisbon' : null,
        destinationCountry: 'Portugal',
        neighborhoods: [],
        startDate: '2026-09-01',
        endDate: '2026-09-10',
        status: 'planning',
        visibility: 'public',
        travelStyle: 'balanced',
        openToMeet: true,
        ownerId: mockTripOwner,
        coverUrl: null,
        coverMediaType: null,
        progress: 0,
        tripNotes: null,
      },
      loading: mockTripRead === 'pending',
      error: null,
      reload: mockReloadTrip,
    };
  },
  usePendingTripInvites: () => ({ invites: [] }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/tripIntel', () => ({
  ...jest.requireActual('../../../src/services/tripIntel'),
  fetchTripReadiness: jest.fn().mockResolvedValue({ state: 'off' }),
}));
// NOTE: intentional stub — not under test here.
const mockActiveSession = jest.fn();
jest.mock('../../../src/services/safeReturn', () => ({
  getActiveSession: () => mockActiveSession(),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/messaging',  () => ({ openTripChat:      jest.fn() }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/memories',   () => ({
  getTripMemory:    jest.fn().mockResolvedValue({ ok: false }),
  createTripMemory: jest.fn(),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/events',     () => ({
  getEventsNearTrip: jest.fn().mockResolvedValue({ ok: false }),
}));
// The role read is mutable so the co-host's review queue can be exercised (census-trips §79).
const mockGetTripMemberRole = jest.fn().mockResolvedValue(null);
const mockCreateInviteLink = jest.fn();
// NOTE: intentional stub — not under test here.
const mockPreview = jest.fn();
jest.mock('../../../src/services/trips',      () => ({
  fetchTripPrivatePreview: (id: string) => mockPreview(id),
  updateTrip:           jest.fn(),
  createInviteLink:     (...a: unknown[]) => mockCreateInviteLink(...a),
  getTripMemberRole:    (...a: unknown[]) => mockGetTripMemberRole(...a),
}));

// NOTE: intentional stub — not under test here.
jest.mock('@/components/ScreenErrorBoundary', () => ({
  ScreenErrorBoundary: ({ children }: any) => children,
}));

// ── Heavy sub-components — null stubs ─────────────────────────────────────────
// NOTE: intentional stubs — these render null so the "Remind me" action bar
// (which lives in TripDetail's own JSX, not any of these sub-components) is
// the only thing under test. Deliberately exhaustive per-name replacements.
jest.mock('../../../src/components/TripPage', () => ({
  TripHero:                  () => null,
  TodayNextUp:               () => null,
  SavedIdeas:                () => null,
  TripSavedPlacesSection:    () => null,
  CompassTripBrief:          () => null,
  CompassBriefErrorBoundary: ({ children }: any) => children,
  TripStamps:                () => null,
  TripPostsSection:          () => null,
  TripCrewSection:           () => null,
  TripCircle:                () => null,
  TripMapPreview:            () => null,
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/safeReturn/ActiveSafeReturnCard',  () => ({ ActiveSafeReturnCard: mockMarker('active-safe-return') }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/safeReturn/SafeReturnSetupSheet',  () => ({ SafeReturnSetupSheet:   () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/safeReturn/MissedCheckinPrompt',   () => ({ MissedCheckinPrompt:    () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/features/trips/planning/TripPlanSection',                  () => ({ TripPlanSection:         () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/TripAvailabilitySection',          () => ({ TripAvailabilitySection: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ReviewsSection',                   () => ({ ReviewsSection:          () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/DailyBriefCard',                   () => ({ DailyBriefCard:          () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ConciergeCommandBar',              () => ({
  ConciergeCommandBar: require('react').forwardRef((_p: any, _r: any) => null),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/MeetupCreationSheet',   () => ({ MeetupCreationSheet:   () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/TripInviteSheet',       () => ({ TripInviteSheet:       () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/TripInviteLinksSheet',  () => ({ TripInviteLinksSheet:  () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet: () => null }));


// ── WP-10 cards: marker stubs that echo the props the screen passes ─────────
function mockMarker(id: string) {
  const { Text } = jest.requireActual('react-native');
  return (props: Record<string, unknown>) => <Text testID={id}>{JSON.stringify(props, (k, v) => (typeof v === 'function' ? 'fn' : v))}</Text>;
}
// NOTE: intentional stub — a marker component echoing its props; the card has its own suite.
jest.mock('../../../src/features/trips/planning/TripBallotsCard.tsx', () => ({ TripBallotsCard: mockMarker('wp10-ballots') }));
// NOTE: intentional stub — a marker component echoing its props; the card has its own suite.
jest.mock('../../../src/features/trips/planning/TripTransportPolicyCard.tsx', () => ({ TripTransportPolicyCard: mockMarker('wp10-transport') }));
// NOTE: intentional stub — a marker component echoing its props; the card has its own suite.
jest.mock('../../../src/features/trips/lifecycle/TripLifecycleCard.tsx', () => ({ TripLifecycleCard: (p: any) => {
  const { Text } = jest.requireActual('react-native'), rest = { ...p };
  return <Text testID="wp10-lifecycle" {...{ onLeft: () => p.onChanged('leave') }}>{JSON.stringify(rest, (_k, v) => (typeof v === 'function' ? 'fn' : v))}</Text>;
} }));
// NOTE: intentional stub — a marker component echoing its props; the card has its own suite.
jest.mock('../../../src/features/trips/joinRequests/JoinRequestsList.tsx', () => ({ JoinRequestsList: mockMarker('wp10-join') }));
// NOTE: intentional stub — a marker component echoing its props; the card has its own suite.
jest.mock('../../../src/features/trips/sharedContent/TripSharedContentSection.tsx', () => ({ TripSharedContentSection: mockMarker('wp10-shared') }));
// NOTE: intentional stub — a marker component echoing its props; the card has its own suite.
jest.mock('../../../src/features/trips/crew/TripGeofenceCard.tsx', () => ({ TripGeofenceCard: mockMarker('wp10-geofence') }));
// NOTE: intentional stub — a marker component echoing its props; the card has its own suite.
jest.mock('../../../src/features/trips/layover/TripLayoverConnectionsCard.tsx', () => ({ TripLayoverConnectionsCard: mockMarker('wp10-layovers') }));
// NOTE: intentional stub — a marker component echoing its props; the card has its own suite.
jest.mock('../../../src/features/trips/closeout/TripPostTripCard.tsx', () => ({ TripPostTripCard: mockMarker('wp10-posttrip') }));
const mockRunLifecycleAction = jest.fn(), mockReadTripPlace = jest.fn(), mockForgetTripCopy = jest.fn();
jest.mock('../../../src/features/trips/offline/tripOffline.ts', () => ({
  ...jest.requireActual('../../../src/features/trips/offline/tripOffline.ts'),
  forgetTripCopy: (...a: unknown[]) => mockForgetTripCopy(...a),
}));
jest.mock('../../../src/features/trips/lifecycle/tripLifecycle.ts', () => ({
  ...jest.requireActual('../../../src/features/trips/lifecycle/tripLifecycle.ts'),
  runLifecycleAction: (...a: unknown[]) => mockRunLifecycleAction(...a),
  readTripPlace: (...a: unknown[]) => mockReadTripPlace(...a),
}));

import TripDetail from '../[id].tsx';

const props = (id: string) => JSON.parse(String(screen.getByTestId(id).props.children));

describe('Trip Detail — WP-10 surfaces', () => {
  beforeEach(() => {
    mockTripRead = 'visible'; mockTripOwner = 'u1'; mockTripNamed = true;
    mockReplace.mockReset(); mockForgetTripCopy.mockReset().mockResolvedValue(undefined);
    mockReadTripPlace.mockReset().mockResolvedValue({ state: 'unavailable', detail: 'HTTP 503' });
    mockSessionValue = { isAuthed: true, configured: true, userId: 'u1' };
    mockRunLifecycleAction.mockReset();
    mockActiveSession.mockReset().mockResolvedValue({ session: null });
    mockGetTripMemberRole.mockReset().mockResolvedValue(null);
    mockCreateInviteLink.mockReset();
    mockPreview.mockReset().mockImplementation(async (id: string) => ({ isPrivate: true, id, title: null }));
  });

  it('leaving is offered to somebody on the trip when the server allows it, and then the copy goes and Trips opens', async () => {
    mockTripOwner = 'somebody-else';
    mockGetTripMemberRole.mockResolvedValue('member');
    mockReadTripPlace.mockResolvedValue({ state: 'ok', data: { member: true, canLeave: true } });
    // The dates of the shared fixture passed. The trip has to be open for this.
    jest.useFakeTimers({ now: new Date('2026-08-20T12:00:00Z'), doNotFake: ['setTimeout', 'setInterval', 'setImmediate', 'nextTick', 'queueMicrotask', 'clearTimeout', 'clearInterval', 'clearImmediate', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    try {
      await render(<TripDetail />);
      expect(props('wp10-lifecycle')).toMatchObject({ isOwner: false, canLeave: true });
      await act(async () => { screen.getByTestId('wp10-lifecycle').props.onLeft(); });
      expect(mockForgetTripCopy).toHaveBeenCalledWith('trip-abc');
      expect(mockReplace).toHaveBeenCalledWith('/(tabs)/trips');
    } finally { jest.useRealTimers(); }
  });

  it('Leave trip stays while the trip refreshes, and goes only when the server says so', async () => {
    mockTripOwner = 'somebody-else';
    mockGetTripMemberRole.mockResolvedValue('member');
    mockReadTripPlace.mockResolvedValue({ state: 'ok', data: { member: true, canLeave: true } });
    jest.useFakeTimers({ now: new Date('2026-08-20T12:00:00Z'), doNotFake: ['setTimeout', 'setInterval', 'setImmediate', 'nextTick', 'queueMicrotask', 'clearTimeout', 'clearInterval', 'clearImmediate', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
    try {
      await render(<TripDetail />);
      const offered = () => props('wp10-lifecycle').canLeave;
      expect(offered()).toBe(true);
      let role!: (value: unknown) => void, place!: (value: unknown) => void;
      mockGetTripMemberRole.mockReturnValueOnce(new Promise(resolve => { role = resolve; }));
      mockReadTripPlace.mockReturnValueOnce(new Promise(resolve => { place = resolve; }));
      await deliverTripRead();
      expect(offered()).toBe(true);
      await act(async () => { role('member'); });
      expect(offered()).toBe(true);
      await act(async () => { place({ state: 'unavailable', detail: 'HTTP 503' }); });
      expect(offered()).toBe(true);
      mockGetTripMemberRole.mockRejectedValueOnce(new Error('offline'));
      await deliverTripRead();
      expect(offered()).toBe(true);
      mockReadTripPlace.mockResolvedValue({ state: 'ok', data: { member: true, canLeave: false } });
      await deliverTripRead();
      expect(offered()).toBe(false);
    } finally { jest.useRealTimers(); }
  });

  it('a co-host who left is no co-host any more, and one the server could not answer for still is', async () => {
    mockTripOwner = 'somebody-else';
    mockGetTripMemberRole.mockResolvedValue('co_host');
    const first = await render(<TripDetail />);
    expect(screen.queryByTestId('wp10-join')).toBeTruthy();
    await first.unmount();
    mockReadTripPlace.mockResolvedValue({ state: 'ok', data: { member: false, canLeave: false } });
    await render(<TripDetail />);
    expect(screen.queryByTestId('wp10-join')).toBeNull();
    expect(props('wp10-lifecycle')).toMatchObject({ canLeave: false });
  });

  it('a trip this person is not on: open, not there, not readable — and nothing claimed before the answer', async () => {
    mockTripRead = 'private';
    let answer!: (value: unknown) => void;
    mockPreview.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
    const waiting = await render(<TripDetail />);
    expect(screen.queryByText('Trip not found')).toBeNull();
    await act(async () => { answer({ isPrivate: false, id: 'trip-abc', title: 'Da Nang weekend', visitor: { destination: 'Da Nang', startDate: null, endDate: null, openToMeet: false, allowJoinRequests: true } }); });
    expect(screen.getByText('Da Nang weekend')).toBeTruthy();
    expect(screen.queryByText(/private/i)).toBeNull();
    await waiting.unmount();

    mockPreview.mockResolvedValueOnce(null);
    const missing = await render(<TripDetail />);
    expect(screen.getByText('Trip not found')).toBeTruthy();
    await missing.unmount();

    mockPreview.mockRejectedValueOnce(new Error('offline'));
    await render(<TripDetail />);
    expect(screen.getByText("Couldn't load this trip")).toBeTruthy();
    expect(screen.queryByText('Trip not found')).toBeNull();
  });

  it('keeps the active Safe Return card through both kinds of read failure until a confirmed empty read', async () => {
    setDiscoveryViewerFromSession('u1'); seedObservedOwnerSession('u1', 'session-u1');
    jest.useFakeTimers();
    try {
      const session = { id: 'active', tripId: 'trip-abc', status: 'active' };
      mockActiveSession.mockResolvedValueOnce({ session })
        .mockResolvedValueOnce({ unavailable: true, session: null })
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce({ session: null });
      const view = await render(<TripDetail />);
      const poll = () => act(async () => { await jest.advanceTimersByTimeAsync(60_000); });
      expect(props('active-safe-return').session).toEqual(session);
      await poll();
      expect(props('active-safe-return').session).toEqual(session);
      await poll();
      expect(props('active-safe-return').session).toEqual(session);
      await poll();
      expect(screen.queryByTestId('active-safe-return')).toBeNull();
      expect(mockActiveSession).toHaveBeenCalledTimes(4);
      await view.unmount();
    } finally { jest.useRealTimers(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); }
  });

  it('mounts every collaboration surface for the owner, with the owner flag set', async () => {
    await render(<TripDetail />);
    await act(async () => {});
    for (const id of ['wp10-ballots', 'wp10-transport', 'wp10-lifecycle', 'wp10-join', 'wp10-shared', 'wp10-geofence']) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
    expect(props('wp10-ballots')).toEqual({ tripId: 'trip-abc', isOwner: true, load: 'fn' });
    expect(props('wp10-transport').load).toBe('fn');
    expect(props('wp10-join').tripId).toBe('trip-abc');
    expect(props('wp10-lifecycle')).toMatchObject({ tripId: 'trip-abc', isOwner: true, storedStatus: 'planning', exclude: ['complete'] });
    expect(props('wp10-shared')).toEqual({ tripId: 'trip-abc', isHost: true });
    expect(props('wp10-geofence')).toMatchObject({ isOwner: true, isMember: true });
    // The fixture trip ended 2026-09-10, so the post-trip card mounts beside the closeout.
    expect(props('wp10-posttrip')).toEqual({ tripId: 'trip-abc' });
  });

  it('a crew member gets no owner review queue', async () => {
    mockSessionValue = { isAuthed: true, configured: true, userId: 'someone-else' };
    await render(<TripDetail />);
    await act(async () => {});
    expect(screen.queryByTestId('wp10-join')).toBeNull();
    expect(props('wp10-ballots').isOwner).toBe(false);
  });

  it('an accepted co-host gets the review queue — the approve route already accepts them (TRIP-F06, §79)', async () => {
    mockSessionValue = { isAuthed: true, configured: true, userId: 'someone-else' };
    mockGetTripMemberRole.mockResolvedValue('co_host');
    await render(<TripDetail />);
    await act(async () => {});
    expect(props('wp10-join').tripId).toBe('trip-abc');
  });

  it('withdraws co-host actions while a continuously visible trip rechecks the same viewer', async () => {
    mockSessionValue = { isAuthed: true, configured: true, userId: 'someone-else' };
    let finish!: (role: string) => void;
    const next = new Promise<string>(resolve => { finish = resolve; });
    mockGetTripMemberRole.mockResolvedValueOnce('co_host').mockReturnValueOnce(next);
    await render(<TripDetail />);
    expect(props('wp10-join').tripId).toBe('trip-abc');
    await deliverTripRead();
    expect(screen.queryByTestId('wp10-join')).toBeNull();
    expect(props('wp10-shared').isHost).toBe(false);
    await act(async () => { finish('member'); });
    expect(props('wp10-geofence').isMember).toBe(true);
    expect(screen.queryByTestId('wp10-join')).toBeNull();
    expect(mockGetTripMemberRole).toHaveBeenCalledTimes(2);
  });

  it('what a co-host may change about the flights does not come and go while the same role is read again', async () => {
    mockSessionValue = { isAuthed: true, configured: true, userId: 'someone-else' };
    let finish!: (role: string) => void;
    mockGetTripMemberRole.mockResolvedValueOnce('co_host').mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve; })).mockResolvedValue('member');
    await render(<TripDetail />);
    expect(props('wp10-layovers').isHost).toBe(true);
    await deliverTripRead();
    expect(props('wp10-layovers').isHost).toBe(true);
    await act(async () => { finish('co_host'); });
    expect(props('wp10-layovers').isHost).toBe(true);
    await deliverTripRead(); // no longer one: it goes with that answer
    expect(props('wp10-layovers').isHost).toBe(false);
  });

  it('withholds a removed co-host’s controls during a recheck, in the private preview and after a member-only return', async () => {
    mockSessionValue = { isAuthed: true, configured: true, userId: 'someone-else' };
    mockGetTripMemberRole.mockResolvedValueOnce('co_host').mockResolvedValue('member');
    await render(<TripDetail />);
    expect(props('wp10-join').tripId).toBe('trip-abc');
    mockTripRead = 'pending';
    await deliverTripRead();
    expect(screen.queryByTestId('wp10-join')).toBeNull();
    mockTripRead = 'private';
    await deliverTripRead();
    expect(screen.getByLabelText('Request access to this trip')).toBeTruthy();
    expect(screen.queryByTestId('wp10-shared')).toBeNull();
    expect(screen.queryByTestId('wp10-join')).toBeNull();
    mockTripRead = 'visible';
    await deliverTripRead();
    expect(screen.queryByTestId('wp10-join')).toBeNull();
    expect(props('wp10-geofence').isMember).toBe(true);
    expect(mockGetTripMemberRole).toHaveBeenCalledTimes(2);
  });

  it('ignores a late co-host role from the visit before access was rechecked', async () => {
    mockSessionValue = { isAuthed: true, configured: true, userId: 'someone-else' };
    let finish!: (role: string) => void;
    const previous = new Promise<string>(resolve => { finish = resolve; });
    mockGetTripMemberRole.mockReturnValueOnce(previous).mockResolvedValue(null);
    await render(<TripDetail />);
    mockTripRead = 'pending';
    await deliverTripRead();
    mockTripRead = 'visible';
    await deliverTripRead();
    await act(async () => { finish('co_host'); });
    expect(mockGetTripMemberRole).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('wp10-join')).toBeNull();
    expect(props('wp10-geofence').isMember).toBe(false);
  });

  it('a plain member still gets no review queue', async () => {
    mockSessionValue = { isAuthed: true, configured: true, userId: 'someone-else' };
    mockGetTripMemberRole.mockResolvedValue('member');
    await render(<TripDetail />);
    await act(async () => {});
    expect(screen.queryByTestId('wp10-join')).toBeNull();
  });

  // §79: the owner's "Share Trip" is an invite. When the invite link could not
  // be created it used to share the trip's public page instead, silently — a
  // link a friend cannot join a private trip through.
  it('owner: a failed invite-link creation shares nothing and says so', async () => {
    const { Share } = require('react-native');
    const shareSpy = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as any);
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockCreateInviteLink.mockResolvedValue(null);
    await render(<TripDetail />);
    await act(async () => {});
    await act(async () => { fireEvent.press(screen.getByText('Share Trip')); });
    await act(async () => {});
    expect(shareSpy).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledWith('Could not create an invite link', expect.stringMatching(/nothing was shared/i));
    shareSpy.mockRestore(); alertSpy.mockRestore();
  });

  it('owner: a created invite link is what is shared', async () => {
    const { Share } = require('react-native');
    const shareSpy = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as any);
    mockCreateInviteLink.mockResolvedValue({ id: 'l1', token: 'tok123', maxUses: null, expiresAt: null, createdAt: 'x', url: '/x' });
    await render(<TripDetail />);
    await act(async () => {});
    await act(async () => { fireEvent.press(screen.getByText('Share Trip')); });
    await act(async () => {});
    // A web link (universal link, or a page with an Open in Portava button), not travelbuddy://.
    const { canonicalUrl } = require('../../../src/constants/canonicalUrl');
    // Once: an iPhone sends the link beside the message.
    expect(shareSpy).toHaveBeenCalledWith(expect.objectContaining({ url: canonicalUrl('/invite/tok123'), message: expect.not.stringContaining('/invite/') }));
    expect(canonicalUrl('/invite/tok123')).toMatch(/^https:\/\/[^/]+\/invite\/tok123$/);
    shareSpy.mockRestore();
  });

  it.each([
    ['en', true, 'Join my trip — Remind Me Test Trip!', "I'm planning Remind Me Test Trip and I'd love for you to join!"],
    ['vi', true, 'Tham gia chuyến đi của mình nhé — Remind Me Test Trip!', 'Mình đang lên kế hoạch cho Remind Me Test Trip và rất mong bạn tham gia cùng!'],
    ['ar', true, 'دعوة للانضمام إلى رحلتي — Remind Me Test Trip!', 'أخطط لرحلة Remind Me Test Trip ويسعدني انضمامك إليّ!'],
    ['en', false, 'Join my trip!', "I'm planning a trip and I'd love for you to join!"],
    ['vi', false, 'Tham gia chuyến đi của mình nhé!', 'Mình đang lên kế hoạch cho một chuyến đi và rất mong bạn tham gia cùng!'],
  ] as const)('owner: the invitation is in the language of the person who sends it (%s, named: %s)', async (locale, named, title, text) => {
    mockTripNamed = named;
    const { Share } = require('react-native');
    const shareSpy = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as any);
    mockCreateInviteLink.mockResolvedValue({ id: 'l1', token: 'tok123', maxUses: null, expiresAt: null, createdAt: 'x', url: '/x' });
    await render(<TripDetail />);
    await act(async () => {});
    await speaking(locale, () => act(async () => { fireEvent.press(screen.getByText('Share Trip')); }));
    // The link goes beside the text (lib/shareLink.ts), which has no marks around a name in Arabic.
    const url = require('../../../src/constants/canonicalUrl').canonicalUrl('/invite/tok123');
    expect(shareSpy).toHaveBeenCalledWith({ title, message: text, url });
    shareSpy.mockRestore();
  });

  it('"Mark trip as complete" is POST /complete through the lifecycle client with an intent key, then re-reads the trip', async () => {
    mockRunLifecycleAction.mockResolvedValue({ state: 'done', data: {}, status: 200 });
    const spy = jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => { (buttons as any[])?.find((b) => b.text === 'Mark complete')?.onPress?.(); });
    await render(<TripDetail />);
    await act(async () => {});
    await act(async () => { fireEvent.press(screen.getByText('Mark trip as complete')); });
    await act(async () => {});
    expect(mockRunLifecycleAction).toHaveBeenCalledWith('trip-abc', 'complete', expect.stringMatching(/^trip-complete:trip-abc:/));
    expect(mockReloadTrip).toHaveBeenCalled();
    spy.mockRestore();
  });
});
