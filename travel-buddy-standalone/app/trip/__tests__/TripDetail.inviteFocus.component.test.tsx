/**
 * Live Pulse's "Invite" on a trip you host arrives as /trip/:id?focus=invite
 * (Pulse buttons lab, 2026-12-17). It must open the same Invite sheet as the
 * trip page's own Invite button — owner only, trip not ended — and tell anyone
 * else why there is no invite, instead of landing on the top of the trip.
 *
 * Harness copied from TripDetail.layoverTripLink.component.test.tsx.
 */
import React from 'react';
import { render, act } from '@testing-library/react-native';
import { Alert } from 'react-native';

// ── Safe-area ─────────────────────────────────────────────────────────────────
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// ── expo-router ───────────────────────────────────────────────────────────────
const mockPush = jest.fn();
let mockParams: { id: string; focus?: string } = { id: 'trip-abc' };
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: (...args: unknown[]) => mockPush(...args), back: jest.fn() },
  useLocalSearchParams: () => mockParams,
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
const mockReloadTrip = jest.fn().mockResolvedValue(undefined);
let mockTrip: Record<string, unknown> = {};
const baseTrip = {
  id: 'trip-abc', title: 'Invite Focus Trip', destinationCity: 'Lisbon', destinationCountry: 'Portugal',
  neighborhoods: [], startDate: '2099-09-01', endDate: '2099-09-10', status: 'planning', visibility: 'public',
  travelStyle: 'balanced', openToMeet: true, ownerId: 'u1', coverUrl: null, coverMediaType: null, progress: 0, tripNotes: null,
};
// NOTE: intentional stub — the trip each case sets in mockTrip; the reads are not under test.
jest.mock('../../../src/hooks/useBackend', () => ({
  useTrip: () => ({ data: mockTrip, loading: false, error: null, reload: mockReloadTrip }),
  usePendingTripInvites: () => ({ invites: [] }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/tripIntel', () => ({
  ...jest.requireActual('../../../src/services/tripIntel'),
  fetchTripReadiness: jest.fn().mockResolvedValue({ state: 'off' }),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/safeReturn', () => ({
  getActiveSession: jest.fn().mockResolvedValue({ session: null }),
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
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/trips',      () => ({
  updateTrip:           jest.fn(),
  createInviteLink:     jest.fn(),
  getTripMemberRole:    jest.fn().mockResolvedValue(null),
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
jest.mock('../../../src/components/safeReturn/ActiveSafeReturnCard',  () => ({ ActiveSafeReturnCard:   () => null }));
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
// The sheet is the RECEIVER: every render's props are kept so a case can read
// whether the trip screen opened it.
const mockInviteProps: Array<Record<string, unknown>> = [];
jest.mock('../../../src/components/TripInviteSheet', () => ({
  TripInviteSheet: (props: Record<string, unknown>) => { mockInviteProps.push(props); return null; },
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/TripInviteLinksSheet',  () => ({ TripInviteLinksSheet:  () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet: () => null }));

import TripDetail from '../[id].tsx';

const inviteOpen = () => mockInviteProps.length > 0 && mockInviteProps[mockInviteProps.length - 1].visible === true;

describe('Trip Detail — focus=invite opens the trip\'s Invite sheet', () => {
  let alert: jest.SpyInstance;
  beforeEach(() => {
    mockPush.mockClear();
    mockInviteProps.length = 0;
    mockSessionValue = { isAuthed: true, configured: true, userId: 'u1' };
    mockParams = { id: 'trip-abc' };
    mockTrip = { ...baseTrip };
    alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => alert.mockRestore());

  it('opens the Invite sheet for the trip owner, once', async () => {
    mockParams = { id: 'trip-abc', focus: 'invite' };
    const view = await render(<TripDetail />);
    await act(async () => {});
    expect(inviteOpen()).toBe(true);
    expect(alert).not.toHaveBeenCalled();
    const onDismiss = mockInviteProps[mockInviteProps.length - 1].onDismiss as () => void;
    await act(async () => { onDismiss(); });
    expect(inviteOpen()).toBe(false);
    await view.rerender(<TripDetail />);
    await act(async () => {});
    expect(inviteOpen()).toBe(false);
  });

  it('leaves the sheet closed without focus=invite', async () => {
    await render(<TripDetail />);
    await act(async () => {});
    expect(inviteOpen()).toBe(false);
    expect(alert).not.toHaveBeenCalled();
  });

  it('tells a co-host that only the owner can invite', async () => {
    mockParams = { id: 'trip-abc', focus: 'invite' };
    mockTrip = { ...baseTrip, ownerId: 'someone-else' };
    await render(<TripDetail />);
    await act(async () => {});
    expect(inviteOpen()).toBe(false);
    expect(alert).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledWith('Invite not available', 'Only the trip owner can invite people to this trip.');
  });

  it('tells the owner of an ended trip that it no longer takes invites', async () => {
    mockParams = { id: 'trip-abc', focus: 'invite' };
    mockTrip = { ...baseTrip, startDate: '2020-01-01', endDate: '2020-01-05' };
    await render(<TripDetail />);
    await act(async () => {});
    expect(inviteOpen()).toBe(false);
    expect(alert).toHaveBeenCalledWith('Invite not available', 'This trip has ended, so it no longer takes new invites.');
  });
});
