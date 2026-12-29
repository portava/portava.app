/**
 * Trip Detail (app/trip/[id].tsx): both ways to Safe Return end with the form on the screen of an iPhone.
 *
 * The page, the plan, the sheet of a stop, the setup form and its check are the real ones. Only the network
 * is played, and the phone itself: sheets come and go as they do on iOS (iphoneSheets.tsx). There a form
 * that is asked for at the wrong moment is lost without a word, or the whole app stops taking touches.
 */
import React from 'react';
import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, seedObservedOwnerSession, observedOwnerAccessToken } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';
import { MOVE_MS, phone, wait } from '../../../src/components/__tests__/iphoneSheets.tsx';

// NOTE: intentional stub — sheets as an iPhone shows them.
jest.mock('react-native/Libraries/Modal/Modal', () => ({ __esModule: true, default: require('../../../src/components/__tests__/iphoneSheets.tsx').IphoneModal }));

// NOTE: intentionally exhaustive — controlled SDK events for the real login observer.
jest.mock('../../../src/lib/supabase.ts', () => ({ ...require('../../../src/services/__tests__/observedAuthStub.ts'), isSupabaseConfigured: true }));
jest.mock('../../../src/services/apiToken.ts', () => ({
  ...jest.requireActual('../../../src/services/apiToken.ts'), freshToken: async () => mockToken,
}));
let mockToken = '';

// ── Safe-area ─────────────────────────────────────────────────────────────────
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// ── expo-router ───────────────────────────────────────────────────────────────
const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: (...args: unknown[]) => mockPush(...args), back: jest.fn() },
  useLocalSearchParams: () => ({ id: 'trip-abc' }),
  useFocusEffect: (cb: () => (() => void) | void) => { const R = require('react'); R.useEffect(() => cb(), [cb]); },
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

// NOTE: intentional stub — one signed-in person, the traveller.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ isAuthed: true, configured: true, userId: 'u1' }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/hooks/useRentABuddyFlag', () => ({
  useRentABuddyFlag: () => ({ enabled: false }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/stamps/StampEarnedToast', () => ({
  useStampToast: () => ({ checkForNewStamps: mockCheckStamps }),
}));

const mockCheckStamps = jest.fn();
/** The year these dates lie in: always 5 years ahead, so that none of them is ever over. */
const mockYear = new Date().getFullYear() + 5;
const mockTrip = {
  id: 'trip-abc', title: 'Lisbon week', destinationCity: 'Lisbon', destinationCountry: 'Portugal', neighborhoods: [], startDate: `${mockYear}-05-01`, endDate: `${mockYear}-05-20`,
  status: 'planning', visibility: 'public', travelStyle: 'balanced', openToMeet: true, ownerId: 'u1', coverUrl: null, coverMediaType: null, progress: 0, tripNotes: null,
};
const mockReloadTrip = jest.fn().mockResolvedValue(undefined);
// NOTE: intentional stub — the trip is read, and belongs to the viewer.
jest.mock('../../../src/hooks/useBackend', () => ({
  useTrip: () => ({ accessRevision: 0, data: mockTrip, loading: false, error: null, reload: mockReloadTrip }),
  usePendingTripInvites: () => ({ invites: [] }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/tripIntel', () => ({
  ...jest.requireActual('../../../src/services/tripIntel'),
  fetchTripReadiness: jest.fn().mockResolvedValue({ state: 'off' }),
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
jest.mock('../../../src/services/trips', () => ({
  fetchTripPrivatePreview: async () => null, updateTrip: jest.fn(), createInviteLink: jest.fn(), getTripMemberRole: async () => 'owner',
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
// NOTE: intentional stub — the sheets of the plan that are not under test.
jest.mock('../../../src/components/RouteBuilderSheet.tsx', () => ({ RouteBuilderSheet: () => null }));
// NOTE: intentional stub — same reason.
jest.mock('../../../src/components/AddToPlanSheet.tsx', () => ({ AddToPlanSheet: () => null }));
// NOTE: intentional stub — same reason.
jest.mock('../../../src/features/trips/planning/TripPlanSettingsSheet.tsx', () => ({ TripPlanSettingsSheet: () => null }));
// NOTE: intentional stub — pulls in the native map.
jest.mock('../../../src/components/itinerary/MapView', () => ({ ItineraryMapView: () => null }));
// NOTE: intentional stub — the plan is read once per case, without a poll.
jest.mock('../../../src/hooks/usePlanSync.ts', () => ({ usePlanSync: () => ({ syncNow: async () => {} }) }));
/** A sheet of the page, empty but for its name: what it holds is not under test here, only that it is a sheet. */
function mockSheet(name: string) {
  const { Modal, Text } = jest.requireActual('react-native');
  return ({ visible = true }: { visible?: boolean }) => <Modal visible={visible}><Text>{name}</Text></Modal>;
}
// NOTE: intentional stub — its way to a meetup is a button of the page; the grid has its own suite.
jest.mock('../../../src/components/TripAvailabilitySection',          () => ({ TripAvailabilitySection: ({ onPlanMeetup }: { onPlanMeetup: (day: string) => void }) => {
  const { Text } = jest.requireActual('react-native');
  return <Text onPress={() => onPlanMeetup(`${mockYear}-05-10`)}>Plan a meetup</Text>;
} }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ReviewsSection',                   () => ({ ReviewsSection:          () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/DailyBriefCard',                   () => ({ DailyBriefCard:          () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/ConciergeCommandBar',              () => ({
  ConciergeCommandBar: require('react').forwardRef((_p: any, _r: any) => null),
}));
// NOTE: intentional stub — see mockSheet.
jest.mock('../../../src/components/MeetupCreationSheet',   () => ({ MeetupCreationSheet:   mockSheet('Sheet of the meetup') }));
// NOTE: intentional stub — see mockSheet.
jest.mock('../../../src/components/TripInviteSheet',       () => ({ TripInviteSheet:       mockSheet('Sheet of the invites') }));
// NOTE: intentional stub — see mockSheet.
jest.mock('../../../src/components/TripInviteLinksSheet',  () => ({ TripInviteLinksSheet:  mockSheet('Sheet of the links') }));
// NOTE: intentional stub — see mockSheet.
jest.mock('../../../src/components/layover/LayoverModeSheet', () => ({ LayoverModeSheet: mockSheet('Sheet of the layover') }));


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
jest.mock('../../../src/features/trips/lifecycle/TripLifecycleCard.tsx', () => ({ TripLifecycleCard: mockMarker('wp10-lifecycle') }));
// NOTE: intentional stub — a marker component echoing its props; the card has its own suite.
jest.mock('../../../src/features/trips/joinRequests/JoinRequestsList.tsx', () => ({ JoinRequestsList: mockMarker('wp10-join') }));
// NOTE: intentional stub — a marker component echoing its props; the card has its own suite.
jest.mock('../../../src/features/trips/sharedContent/TripSharedContentSection.tsx', () => ({ TripSharedContentSection: mockMarker('wp10-shared') }));
// NOTE: intentional stub — a marker component echoing its props; the card has its own suite.
jest.mock('../../../src/features/trips/crew/TripGeofenceCard.tsx', () => ({ TripGeofenceCard: mockMarker('wp10-geofence') }));
// NOTE: intentional stub — a marker component echoing its props; the card has its own suite.
jest.mock('../../../src/features/trips/closeout/TripPostTripCard.tsx', () => ({ TripPostTripCard: mockMarker('wp10-posttrip') }));

import TripDetail from '../[id].tsx';

const originalFetch = global.fetch, originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const stop = (id: string) => ({
  id, tripId: 'trip-abc', creatorId: 'u1', title: id, category: 'activity', status: 'tentative', sourceType: 'place', sourceId: null, dayDate: `${mockYear}-05-10`,
  startsAt: null, endsAt: `${mockYear}-05-10T18:00:00Z`, locationName: null, notes: null, sortOrder: 1, visibility: 'members', lat: null, lng: null,
  locationIsPrivate: false, lockType: 'flexible', warnings: [], createdAt: `${mockYear}-01-01T00:00:00Z`, updatedAt: `${mockYear}-01-01T00:00:00Z`,
});
const timer = (tripId: string, status = 'active') => ({
  id: 'timer', status, escalationLevel: 0, timerStartAt: new Date().toISOString(), timerEndAt: new Date(Date.now() + 3_600_000).toISOString(),
  trustedCircleEnabled: false, liveShareEnabled: false, notifyHostEnabled: false, notifyTripCrewEnabled: false, planItemId: null, tripId, triggerReason: null,
  emergencyNote: null, closedAt: null, createdAt: `${mockYear}-01-01T00:00:00Z`, updatedAt: `${mockYear}-01-01T00:00:00Z`, layover: null,
});
/** What the server knows. `slow`: how long its answer about a timer takes. */
let server: { slow: number; running: ReturnType<typeof timer> | null; suggest: boolean };
let checks: number, started: Array<Record<string, unknown>>;
const later = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const press = (name: string) => act(async () => { fireEvent.press(screen.getByText(name)); });
const alerts = () => jest.mocked(Alert.alert).mock.calls.map(([title]) => title);
/** Only what is drawn in a sheet that is really on the screen is found. */
const form = () => screen.queryByText('Start Safe Return') !== null;
const sheetInTheWay = () => phone.page.up?.state ?? 'none';
const sign = () => screen.queryByText(/^(Checking Safe Return|Still checking)/) !== null;
const FROM_PAGE = 'Set up Safe Return', FROM_STOP = 'Set up Safe Return for this activity';

beforeEach(async () => {
  jest.useFakeTimers();
  phone.reset();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockPush.mockReset();
  mockToken = observedOwnerAccessToken('u1', 'session-u1');
  setDiscoveryViewerFromSession('u1'); seedObservedOwnerSession('u1', 'session-u1');
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  server = { slow: 0, running: null, suggest: false }; checks = 0; started = [];
  global.fetch = jest.fn(async (url: unknown, init: RequestInit = {}) => {
    const path = new URL(String(url), 'https://api.test').pathname;
    const answer = (body: unknown, status = 200) => ({ status, ok: status < 300, headers: new Map(), json: async () => body, text: async () => JSON.stringify(body) });
    if (path === '/api/me/safe-return/sessions/active') { checks += 1; await later(server.slow); return answer({ session: server.running, featureEnabled: true }); }
    if (path === '/api/me/safe-return/trusted-contacts') return answer({ contacts: [] });
    if (path.startsWith('/api/me/safe-return/suggest/')) return answer({ suggest: server.suggest });
    if (path === '/api/me/safe-return/sessions') { started.push(JSON.parse(String(init.body))); return answer({ ok: true, session: timer('trip-abc', 'pending') }, 201); }
    if (path === '/api/me/safe-return/sessions/timer/start') { server.running = timer('trip-abc'); return answer({ ok: true, session: server.running }); }
    if (path === '/api/trips/trip-abc/plan') return answer({ items: [stop('Museum'), stop('Harbour')], canEdit: true });
    return answer({ error: 'not_played' }, 404);
  }) as unknown as typeof fetch;
  await render(<TripDetail />);
  await wait(50);
  checks = 0;
});
afterEach(async () => {
  await cleanup();
  await jest.runOnlyPendingTimersAsync();
  jest.useRealTimers();
  await AsyncStorage.clear();
  disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
  global.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
  jest.restoreAllMocks();
});

/** In the plan: a card further down names the stops as well. */
const pressStop = (name: string) => act(async () => { fireEvent.press(screen.getAllByText(name)[0]!); });
/** The stop's sheet is open and at rest. */
async function openStop(name = 'Museum') {
  await pressStop(name);
  await wait(MOVE_MS + 100);
  expect(screen.getByText(FROM_STOP)).toBeTruthy();
}

describe.each([20, 250, 600, 1500])('with an answer after %i ms', slow => {
  beforeEach(() => { server.slow = slow; });

  it('the button of the page brings the form up', async () => {
    await press(FROM_PAGE);
    expect(sign()).toBe(true);
    await wait(slow + MOVE_MS + 50);
    expect(form()).toBe(true);
    expect(sign()).toBe(false);
    expect([checks, phone.frozen, alerts()]).toEqual([1, false, []]);
  });

  it('the button in the sheet of a stop brings the form up, for that stop', async () => {
    await openStop();
    await press(FROM_STOP);
    await wait(slow + 3 * MOVE_MS);
    expect(form()).toBe(true);
    expect(sign()).toBe(false);
    expect([checks, phone.frozen, alerts()]).toEqual([1, false, []]);
    await press('Start Safe Return');
    await wait(1000);
    expect(started).toEqual([expect.objectContaining({ planItemId: 'Museum', tripId: 'trip-abc' })]);
  });

  it('closing a stop that the server suggests it for brings the form up, and no touch is lost afterwards', async () => {
    server.suggest = true;
    await openStop();
    await act(async () => { fireEvent.press(screen.getByLabelText('Close plan item')); });
    await wait(slow + 3 * MOVE_MS);
    expect(form()).toBe(true);
    expect([checks, phone.frozen]).toEqual([1, false]);
    await act(async () => { fireEvent.press(screen.getByLabelText('Close Safe Return setup')); });
    await wait(MOVE_MS + 50);
    await openStop('Harbour');
  });
});

it('says over the page that it checks, wherever the button was, and blocks nothing with it', async () => {
  server.slow = 7000;
  await openStop();
  await press(FROM_STOP);
  await wait(MOVE_MS + 50);
  expect(screen.getByText('Checking Safe Return…')).toBeTruthy();
  expect(sheetInTheWay()).toBe('none');
  await wait(5000);
  expect(screen.getByText('Still checking…')).toBeTruthy();
  expect(sheetInTheWay()).toBe('none');
  await wait(1500 + MOVE_MS);
  expect(sign()).toBe(false);
  expect(form()).toBe(true);
});

it('a form that the phone refused does not leave a dead button behind: the next press checks again and brings it up', async () => {
  phone.refuseNext = true;
  await press(FROM_PAGE);
  await wait(1000);
  expect([checks, form()]).toEqual([1, false]);
  await press(FROM_PAGE);
  await wait(1000);
  expect(checks).toBe(2);
  expect(form()).toBe(true);
});

it.each([[FROM_PAGE, async () => {}], [FROM_STOP, () => openStop()]] as const)('"%s": opening a stop while it checks calls it off, and the stop stays on the screen', async (button, before) => {
  server.slow = 900;
  await before();
  await press(button);
  await wait(MOVE_MS + 50);
  expect(sign()).toBe(true);
  await pressStop('Harbour');
  await wait(50);
  expect(sign()).toBe(false); // at once, and not only when the answer is there
  await wait(3000);
  expect(screen.getByText(FROM_STOP)).toBeTruthy();
  expect([form(), sign(), phone.frozen]).toEqual([false, false, false]);
  // Asked for again, it comes.
  await press(FROM_STOP);
  await wait(3000);
  expect(form()).toBe(true);
});

it.each([
  ['Layover at this destination?', 'Sheet of the layover'], ['Links', 'Sheet of the links'],
  ['Invite', 'Sheet of the invites'], ['Plan a meetup', 'Sheet of the meetup'],
])('"%s" opened while it checks calls it off, instead of losing the form beside that sheet', async (button, sheet) => {
  server.slow = 900;
  await press(FROM_PAGE);
  await wait(300);
  expect(sign()).toBe(true);
  await press(button);
  await wait(50);
  expect(sign()).toBe(false);
  await wait(3000);
  expect([screen.queryByText(sheet) !== null, form(), phone.frozen, alerts()]).toEqual([true, false, false, []]);
});

it('a stop opened at once, before the check has begun, calls it off as well', async () => {
  await openStop();
  await press(FROM_STOP);
  await wait(200);
  await pressStop('Harbour');
  await wait(3000);
  expect(checks).toBe(0);
  expect(screen.getByText(FROM_STOP)).toBeTruthy();
});

describe('a timer that runs already', () => {
  it.each([FROM_PAGE, FROM_STOP])('"%s" says so, with a way to it, and the page shows it', async button => {
    if (button === FROM_STOP) await openStop();
    server.running = timer('trip-abc');
    await press(button);
    await wait(1500);
    expect(form()).toBe(false);
    expect(alerts()).toEqual(['You already have a Safe Return timer']);
    expect(screen.getByText('Cancel Safe Return')).toBeTruthy();
    const view = jest.mocked(Alert.alert).mock.calls[0]![2]!.find(b => b.text === 'View timer')!;
    await act(async () => { view.onPress!(); });
    expect(mockPush.mock.calls).toEqual([['/safety-history']]);
  });

  it('closing a stop suggests nothing then, and says nothing', async () => {
    server.suggest = true;
    server.running = timer('trip-abc');
    await press(FROM_PAGE);
    await wait(1500);
    jest.mocked(Alert.alert).mockClear(); checks = 0;
    await openStop();
    await act(async () => { fireEvent.press(screen.getByLabelText('Close plan item')); });
    await wait(1500);
    expect([checks, alerts(), form()]).toEqual([0, [], false]);
  });
});

it('a timer that was just started is on the page, without a dialog about it', async () => {
  await press(FROM_PAGE);
  await wait(1000);
  await press('Start Safe Return');
  await wait(1500);
  expect(screen.getByText('Cancel Safe Return')).toBeTruthy();
  expect([form(), alerts(), started.length]).toEqual([false, [], 1]);
});
