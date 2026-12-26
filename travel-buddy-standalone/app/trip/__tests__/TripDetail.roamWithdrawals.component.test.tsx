/**
 * Trip Detail (app/trip/[id].tsx): withdrawing from Roam outings.
 *
 * The Roam panel on this page goes away when Live Plans are switched off. What
 * the traveler can still withdraw must stay, and must not be listed twice when
 * the panel is there. The panel and the list are the real ones; the network is not.
 *
 * Run with: pnpm --dir travel-buddy-standalone run test:component
 */
import React from 'react';
import { render, act, screen, fireEvent } from '@testing-library/react-native';
import { fetchOwnedApi } from '../../../src/services/ownedApiRequest';

// ── Safe-area ─────────────────────────────────────────────────────────────────
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// ── expo-router ───────────────────────────────────────────────────────────────
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({ id: 'trip-abc' }),
  useFocusEffect: (cb: () => (() => void) | void) => {
    const React = require('react');
    React.useEffect(() => {
      const cleanup = cb();
      return typeof cleanup === 'function' ? cleanup : undefined;
    }, []);
  },
}));

// NOTE: intentional stub, not under test here.
jest.mock('../../../src/hooks/useNavBarCollapse', () => ({
  useNavBarScrollHandler: () => jest.fn(),
  NAV_BAR_FILLER_HEIGHT: 96,
}));

// NOTE: intentional stub, not under test here.
jest.mock('../../../src/hooks/useBottomInset', () => ({
  usePlainBottomInset: () => 130,
  PlainBottomFiller: () => null,
  BOTTOM_BREATHING_ROOM: 24,
  useStickyBarInset: () => ({ inset: 130, onBarLayout: () => {} }),
  useKeyboardVisible: () => false,
  useBottomInset: () => 130,
  useLayoverAwareBottomInset: () => 130,
}));

// ── Session and switches: mutable ────────────────────────────────────────────
let mockSessionValue: { isAuthed: boolean; configured: boolean; userId: string | null } = {
  isAuthed: true,
  configured: true,
  userId: 'u1',
};
// NOTE: intentional stub, the mutable mockSessionValue is the thing under test.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => mockSessionValue,
}));

// NOTE: intentional stub, not under test here.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({
  useRentABuddyFlag: () => ({ enabled: false }),
}));

// NOTE: intentional stub, not under test here.
jest.mock('../../../src/components/stamps/StampEarnedToast', () => ({
  useStampToast: () => ({ checkForNewStamps: jest.fn() }),
}));

// ── Backend hooks ─────────────────────────────────────────────────────────────
const mockReloadTrip = jest.fn().mockResolvedValue(undefined);
// NOTE: intentional stub, fixed trip fixture; not under test here.
jest.mock('../../../src/hooks/useBackend', () => ({
  useTrip: () => ({
    data: {
      id: 'trip-abc',
      title: 'Roam Test Trip',
      destinationCity: 'Lisbon',
      destinationCountry: 'Portugal',
      neighborhoods: [],
      startDate: '2026-09-01',
      endDate: '2026-09-10',
      status: 'planning',
      visibility: 'public',
      travelStyle: 'balanced',
      openToMeet: true,
      ownerId: 'u1',
      coverUrl: null,
      coverMediaType: null,
      progress: 0,
      tripNotes: null,
    },
    loading: false,
    error: null,
    reload: mockReloadTrip,
  }),
  usePendingTripInvites: () => ({ invites: [] }),
}));

// NOTE: intentional stub, not under test here.
jest.mock('../../../src/services/tripIntel', () => ({
  ...jest.requireActual('../../../src/services/tripIntel'),
  fetchTripReadiness: jest.fn().mockResolvedValue({ state: 'off' }),
}));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/services/safeReturn', () => ({
  getActiveSession: jest.fn().mockResolvedValue({ session: null }),
}));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/services/messaging',  () => ({ openTripChat:      jest.fn() }));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/services/memories',   () => ({
  getTripMemory:    jest.fn().mockResolvedValue({ ok: false }),
  createTripMemory: jest.fn(),
}));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/services/events',     () => ({
  getEventsNearTrip: jest.fn().mockResolvedValue({ ok: false }),
}));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/services/trips',      () => ({
  updateTrip:           jest.fn(),
  createInviteLink:     jest.fn(),
  getTripMemberRole:    jest.fn().mockResolvedValue(null),
}));

// NOTE: intentional stub, not under test here.
jest.mock('@/components/ScreenErrorBoundary', () => ({
  ScreenErrorBoundary: ({ children }: any) => children,
}));

// ── Heavy sub-components: null stubs ─────────────────────────────────────────
// NOTE: intentional stubs, these render null so the Roam part of the page is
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
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/components/safeReturn/ActiveSafeReturnCard',  () => ({ ActiveSafeReturnCard:   () => null }));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/components/safeReturn/SafeReturnSetupSheet',  () => ({ SafeReturnSetupSheet:   () => null }));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/components/safeReturn/MissedCheckinPrompt',   () => ({ MissedCheckinPrompt:    () => null }));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/features/trips/planning/TripPlanSection',                  () => ({ TripPlanSection:         () => null }));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/components/TripAvailabilitySection',          () => ({ TripAvailabilitySection: () => null }));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/components/ReviewsSection',                   () => ({ ReviewsSection:          () => null }));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/components/DailyBriefCard',                   () => ({ DailyBriefCard:          () => null }));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/components/ConciergeCommandBar',              () => ({
  ConciergeCommandBar: require('react').forwardRef((_p: any, _r: any) => null),
}));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/components/MeetupCreationSheet',   () => ({ MeetupCreationSheet:   () => null }));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/components/TripInviteSheet',       () => ({ TripInviteSheet:       () => null }));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/components/TripInviteLinksSheet',  () => ({ TripInviteLinksSheet:  () => null }));
// NOTE: intentional stub, not under test here.
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet: () => null }));

// NOTE: intentional stub, the switches are what these cases change.
let mockFlags: string[] = [];
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  ...jest.requireActual('../../../src/context/FeatureFlagsContext'),
  useFeatureFlags: () => ({ isEnabled: (flag: string) => mockFlags.includes(flag), flags: {} }),
}));
// NOTE: intentional stub, the one door to the network for the Roam services.
jest.mock('../../../src/services/ownedApiRequest', () => ({
  ...jest.requireActual('../../../src/services/ownedApiRequest'),
  fetchOwnedApi: jest.fn(),
}));

import TripDetail from '../[id].tsx';
import { dayTime } from '../../../src/lib/dateTime/dayTime.ts';

const startsAt = '2040-01-02T10:00:00Z';
const withdraw = `Withdraw my approval · ${dayTime(startsAt)}`;
const PANEL = 'Review Roam outings for this trip';
let items: unknown[] = [];
const revoked = () => jest.mocked(fetchOwnedApi).mock.calls.filter(([path]) => path === '/api/roam/trip-links/link');

describe('Trip Detail screen: withdrawing from Roam outings', () => {
  beforeEach(() => {
    mockSessionValue = { isAuthed: true, configured: true, userId: 'u1' };
    items = [{ kind: 'consent', id: 'link', outing: 'lake', checkpoint: 1, startsAt }];
    jest.mocked(fetchOwnedApi).mockReset().mockImplementation(async (path) => {
      if (path === '/api/roam/trip-links/link') items = [];
      const status = path.startsWith('/api/roam/') ? 200 : 404;
      return { ok: status === 200, status, json: async () => (path === '/api/roam/my-withdrawals' ? { items } : {}) } as Awaited<ReturnType<typeof fetchOwnedApi>>;
    });
  });

  it.each([[[]], [['shared_moments_enabled']], [['roam_public_live_plans_enabled']]])('keeps the list without the panel while Live Plans are off (on: %s)', async (flags) => {
    mockFlags = flags;
    await render(<TripDetail />);
    await act(async () => {});
    expect(screen.queryByText(PANEL)).toBeNull();
    await act(async () => { fireEvent.press(screen.getByText(withdraw)); });
    expect(revoked()).toHaveLength(1);
    expect(screen.getByText('Your approval was withdrawn.')).toBeTruthy();
    expect(screen.queryByText(withdraw)).toBeNull();
  });

  it('shows the list once, in the panel, while Live Plans are on', async () => {
    mockFlags = ['shared_moments_enabled', 'roam_public_live_plans_enabled'];
    await render(<TripDetail />);
    await act(async () => {});
    expect(screen.getByText(PANEL)).toBeTruthy();
    expect(screen.getAllByText(withdraw)).toHaveLength(1);
  });

  it('adds nothing for someone with nothing to withdraw, and reads nothing when signed out', async () => {
    mockFlags = [];
    items = [];
    const view = await render(<TripDetail />);
    await act(async () => {});
    expect(screen.queryByText(/[Ww]ithdraw/)).toBeNull();
    await view.unmount();
    jest.mocked(fetchOwnedApi).mockClear();
    mockSessionValue = { isAuthed: false, configured: true, userId: null };
    await render(<TripDetail />);
    await act(async () => {});
    expect(jest.mocked(fetchOwnedApi).mock.calls.filter(([path]) => path === '/api/roam/my-withdrawals')).toHaveLength(0);
  });
});
