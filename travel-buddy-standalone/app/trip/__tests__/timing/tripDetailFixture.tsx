/**
 * Trip Detail fixture for the timing benchmark: the workload of
 * TripDetail.readinessRefresh, whose readiness case the earlier runs timed.
 *
 * Mocks are registered at run time and only for modules that exist, so the
 * same file also measures the older revisions the driver is pointed at.
 */
import { jest } from '@jest/globals';
import type { ComponentType } from 'react';
import { timedHook } from './timingProbe.tsx';

const SRC = '../../../../src';
const exists = (path: string) => { try { require.resolve(path); return true; } catch { return false; } };
const stub = (path: string, factory: () => object) => {
  if (exists(`${SRC}/${path}`)) jest.doMock(`${SRC}/${path}`, factory);
};
const none = () => null;

export const fetchTripReadiness = jest.fn<(...args: any[]) => any>();
export const reloadTrip = jest.fn<(...args: any[]) => any>();

const TRIP = {
  id: 'trip-abc', title: 'Readiness Test Trip', destinationCity: 'Tokyo', destinationCountry: 'Japan',
  neighborhoods: [], startDate: '2026-09-01', endDate: '2026-09-10', status: 'planning', visibility: 'public',
  travelStyle: 'balanced', openToMeet: true, ownerId: 'u1', coverUrl: null, coverMediaType: null, progress: 0, tripNotes: null,
};

/** The screen's own hooks that stay real, and are timed. */
const HOOKS: [path: string, name: string][] = [
  ['features/trips/shared/useTripClock.ts', 'useTripClock'],
  ['hooks/useScreenTiming', 'useScreenTiming'],
  ['hooks/useNextBestAction', 'useNextBestAction'],
  ['features/trips/planning/useTripPlanFocus', 'useTripPlanFocus'],
  ['context/FeatureFlagsContext.tsx', 'useFeatureFlags'],
  ['platform/input-assistance/hooks/useInputAccountEpoch', 'useInputAccountEpoch'],
  ['services/eventMenuRevision.ts', 'useEventMenuRevision'],
  ['features/eventMenu/useVisibleEvent', 'useVisibleEvent'],
  ['hooks/useScreenFocused', 'useScreenFocused'],
];

export function loadTripDetail(): ComponentType {
  jest.doMock('react-native-safe-area-context', () => ({
    ...jest.requireActual<object>('react-native-safe-area-context'),
    useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
  }));
  jest.doMock('expo-router', () => ({
    ...jest.requireActual<object>('expo-router'),
    router: { push: jest.fn(), back: jest.fn(), canGoBack: jest.fn(), replace: jest.fn() },
    useLocalSearchParams: () => ({ id: 'trip-abc' }),
    useFocusEffect: (callback: () => (() => void) | void) => { require('react').useEffect(() => callback(), []); },
  }));
  stub('services/messagingOwnerRequest.ts', () => ({ captureMessagingOwnerRequest: () => null }));
  stub('services/ownedApiRequest.ts', () => ({ fetchOwnedApi: jest.fn() }));
  stub('features/roam/InterruptedRoamActions.tsx', () => ({ InterruptedRoamActions: none }));
  stub('hooks/useNavBarCollapse', () => ({ useNavBarScrollHandler: () => none, NAV_BAR_FILLER_HEIGHT: 96 }));
  stub('hooks/useBottomInset', () => ({
    usePlainBottomInset: () => 130, PlainBottomFiller: none, BOTTOM_BREATHING_ROOM: 24, useKeyboardVisible: () => false,
    useStickyBarInset: () => ({ inset: 130, onBarLayout: none }), useBottomInset: () => 130, useLayoverAwareBottomInset: () => 130,
  }));
  stub('context/SessionContext', () => ({ useSession: () => ({ configured: true, isAuthed: true, userId: 'u1' }) }));
  stub('hooks/useRentABuddyFlag', () => ({ useRentABuddyFlag: () => ({ enabled: false }) }));
  stub('components/stamps/StampEarnedToast', () => ({ useStampToast: () => ({ checkForNewStamps: none }) }));
  stub('components/privacy/PrivateTripCard', () => ({ PrivateTripCard: none }));
  stub('hooks/useBackend', () => ({
    useTrip: () => ({ data: TRIP, loading: false, error: null, reload: reloadTrip }),
    usePendingTripInvites: () => ({ invites: [] }),
  }));
  stub('services/tripIntel', () => ({ ...jest.requireActual<object>(`${SRC}/services/tripIntel`), fetchTripReadiness }));
  stub('services/safeReturn', () => ({ getActiveSession: async () => ({ session: null }) }));
  stub('services/messaging', () => ({ openTripChat: jest.fn() }));
  stub('services/memories', () => ({ getTripMemory: async () => ({ ok: false }), createTripMemory: jest.fn() }));
  stub('services/events', () => ({ getEventsNearTrip: async () => ({ ok: false }) }));
  stub('services/trips', () => ({
    updateTrip: jest.fn(), createInviteLink: jest.fn(), getTripMemberRole: async () => null, fetchTripPrivatePreview: async () => null,
  }));
  stub('components/ScreenErrorBoundary', () => ({ ScreenErrorBoundary: ({ children }: { children: unknown }) => children }));
  stub('components/TripPage', () => ({
    TripHero: none, TodayNextUp: none, SavedIdeas: none, TripSavedPlacesSection: none, CompassTripBrief: none, TripStamps: none,
    CompassBriefErrorBoundary: ({ children }: { children: unknown }) => children,
    TripPostsSection: none, TripCrewSection: none, TripCircle: none, TripMapPreview: none,
  }));
  for (const [path, name] of [
    ['components/safeReturn/ActiveSafeReturnCard', 'ActiveSafeReturnCard'], ['components/safeReturn/SafeReturnSetupSheet', 'SafeReturnSetupSheet'],
    ['components/safeReturn/MissedCheckinPrompt', 'MissedCheckinPrompt'], ['features/trips/planning/TripPlanSection', 'TripPlanSection'],
    ['components/TripAvailabilitySection', 'TripAvailabilitySection'], ['components/ReviewsSection', 'ReviewsSection'],
    ['components/DailyBriefCard', 'DailyBriefCard'], ['components/MeetupCreationSheet', 'MeetupCreationSheet'],
    ['components/TripInviteSheet', 'TripInviteSheet'], ['components/TripInviteLinksSheet', 'TripInviteLinksSheet'],
    ['components/layover/LayoverModeSheet', 'LayoverModeSheet'],
  ] as const) stub(path, () => ({ [name]: none }));
  stub('components/ConciergeCommandBar', () => ({ ConciergeCommandBar: require('react').forwardRef(none) }));

  for (const [path, name] of HOOKS) {
    if (!exists(`${SRC}/${path}`)) continue;
    const actual = jest.requireActual<Record<string, any>>(`${SRC}/${path}`);
    jest.doMock(`${SRC}/${path}`, () => ({ ...actual, [name]: timedHook(actual[name]) }));
  }
  return require('../../[id].tsx').default;
}
