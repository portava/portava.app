/**
 * Trip Detail (app/trip/[id].tsx): a running Safe Return stays in reach when the trip does not.
 *
 * A crew member in a block with the host gets "Trip not found", and this page is the only place in
 * the app to answer a missed check-in. So whatever the page says instead of the trip, the person's
 * own timer is there with working buttons. The Safe Return service, card and prompt are the real
 * ones; only the network below them is played. The other stubs are those of wp10Surfaces.
 *
 * Run with: pnpm --dir travel-buddy-standalone run test:component
 */
import React from 'react';
import { Alert } from 'react-native';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react-native';
import { openDiscoveryLease, setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { disposeObservedOwnerSession, emitObservedAuthEvent, seedObservedOwnerSession, observedOwnerAccessToken, observedOwnerSession } from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

jest.mock('../../../src/lib/supabase.ts', () => require('../../../src/services/__tests__/observedAuthStub.ts'));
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
  useFocusEffect: (cb: () => (() => void) | void) => {
    const React = require('react');
    React.useEffect(() => {
      let stop = cb();
      const entry = {
        blur: () => { if (typeof stop === 'function') stop(); stop = undefined; },
        focus: () => { stop = cb(); },
      };
      mockFocused.add(entry);
      return () => { mockFocused.delete(entry); entry.blur(); };
    }, []);
  },
}));
const mockFocused = new Set<{ blur: () => void; focus: () => void }>();
/** The page goes behind another one, or comes back. */
const pageFocus = (now: 'blur' | 'focus') => act(async () => { mockFocused.forEach(effect => effect[now]()); });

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
// ── Backend hooks ─────────────────────────────────────────────────────────────
let mockTripRead: 'visible' | 'pending' | 'gone' | 'error' = 'gone';
const mockReloadTrip = jest.fn().mockResolvedValue(undefined);
// The real useTrip delivers a new read as hook state. The compiled screen skips a
// re-render with unchanged props, so tests must deliver it the same way.
const mockTripReaders = new Set<() => void>();
const deliverTripRead = () => act(async () => { mockTripReaders.forEach(notify => notify()); });
// NOTE: intentional stub — what the trip read answered is the input of every case here.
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
        title: 'Secret Lisbon week',
        destinationCity: 'Lisbon',
        destinationCountry: 'Portugal',
        neighborhoods: [],
        startDate: '2026-09-01',
        endDate: '2026-09-10',
        status: 'planning',
        visibility: 'public',
        travelStyle: 'balanced',
        openToMeet: true,
        ownerId: 'host',
        coverUrl: null,
        coverMediaType: null,
        progress: 0,
        tripNotes: null,
      },
      loading: mockTripRead === 'pending',
      error: mockTripRead === 'error' ? 'offline' : null,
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
jest.mock('../../../src/components/safeReturn/SafeReturnSetupSheet',  () => ({ SafeReturnSetupSheet:   () => null }));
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
import { OwnSafeReturnTimer } from '../../../src/components/safeReturn/OwnSafeReturnTimer.tsx';
import { useTripSafeReturn } from '../../../src/features/trips/planning/useTripSafeReturn.ts';

type Timer = { status: string; tripId?: string | null; layover?: { id: string; live: boolean } | null };
const PATH = '/api/me/safe-return/sessions';
const originalFetch = global.fetch, originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
let timer: Timer | null;
let refuse: boolean;
/** The server's refusal of a confirmation or an extension, with its reason. */
let refusal: [number, string] | null = null;
/** What the server says about the viewer's own location share on this trip; null: it is not asked about here. */
let crew: 'member' | 'not a member' | null = null, sharing = false;
const share = () => ({ sessionId: 'share', userId: 'u1', visibilityLevel: 'nearby', startedAt: '', allowedMemberIds: ['host'], expiresAt: new Date(Date.now() + 1_800_000).toISOString() });
const requests: string[] = [];
const session = ({ status, tripId = 'trip-abc' }: Timer) => ({
  id: 'timer', status, escalationLevel: 1, timerStartAt: '2026-12-19T08:00:00Z',
  timerEndAt: status === 'missed' ? '2026-12-19T09:00:00Z' : new Date(Date.now() + 3_600_000).toISOString(),
  trustedCircleEnabled: true, liveShareEnabled: false, notifyHostEnabled: true, notifyTripCrewEnabled: true,
  planItemId: null, tripId, triggerReason: null, emergencyNote: null, closedAt: status === 'safe' || status === 'cancelled' ? '2026-12-19T09:05:00Z' : null,
  createdAt: '2026-12-19T08:00:00Z', updatedAt: '2026-12-19T08:00:00Z',
});
const PROMPT = "We couldn't confirm you're safe";
const CARD = 'Check-in missed';
const press = async (text: string) => { await act(async () => { await fireEvent.press(screen.getByText(text)); }); };
/** A button of the question. The card below it can carry the same words, so the question's is the last one. */
const inQuestion = (text: string) => { expect(screen.getByText(PROMPT)).toBeTruthy(); return screen.getAllByText(text).at(-1)!; };
const answer = async (text: string) => { await act(async () => { await fireEvent.press(inQuestion(text)); }); };
/** Open the page and let the trip, preview and timer answers arrive. */
async function open(read: typeof mockTripRead, preview: () => Promise<unknown> = async () => null) {
  mockTripRead = read; mockPreview.mockImplementation(preview);
  const view = await render(<TripDetail />);
  await act(async () => {}); await act(async () => {});
  return view;
}

const PAGES: Array<[string, () => Promise<unknown>, string | null]> = [
  ['not found', () => open('gone'), 'Trip not found'],
  ['private', () => open('gone', async () => ({ isPrivate: true, id: 'trip-abc', title: null })), null],
  ['the trip could not be read', () => open('error'), "Couldn't load this trip"],
  ['the preview could not be read', () => open('gone', async () => { throw new Error('offline'); }), "Couldn't load this trip"],
  ['loading that does not end', () => open('pending'), null],
  ['a preview that does not answer', () => open('gone', () => new Promise(() => {})), null],
];

describe('Trip Detail — Safe Return without the trip', () => {
  beforeEach(() => {
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockToken = observedOwnerAccessToken('u1', 'session-u1');
    setDiscoveryViewerFromSession('u1'); seedObservedOwnerSession('u1', 'session-u1');
    process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
    requests.length = 0; mockCheckStamps.mockReset(); mockPreview.mockReset(); mockPush.mockReset(); refuse = false; refusal = null; crew = null; sharing = false;
    timer = { status: 'missed' };
    global.fetch = jest.fn(async (url: unknown, init: RequestInit = {}) => {
      const path = new URL(String(url), 'https://api.test').pathname;
      const answer = (body: unknown, status = 200) => ({ status, ok: status < 300, json: async () => body });
      if (path === '/api/trips/trip-abc/crew/live-shares' && crew) return crew === 'member' ? answer({ liveShares: sharing ? [share()] : [] }) : answer({ error: 'not_member', ownShare: sharing ? share() : null }, 403);
      if (path === '/api/trips/trip-abc/crew/live-share/stop' && crew) { sharing = false; requests.push('stop sharing'); return answer({ ok: true }); }
      if (path === '/api/airport/sessions/layover-1/checkpoints') { requests.push('arrival'); timer = null; return answer({ ok: true, safeReturn: { ok: true, closed: true } }); }
      if (!path.startsWith(PATH)) return answer({ error: 'not_played' }, 404);
      requests.push(`${init.method ?? 'GET'} ${path.slice(PATH.length)}`);
      if (path === `${PATH}/active`) return answer({ session: timer && { ...session(timer), ...(timer.layover !== undefined && { layover: timer.layover }) } });
      if (refusal && /confirm|extend/.test(path)) return answer({ error: refusal[1], reason: refusal[1], message: 'x' }, refusal[0]);
      if (refuse) return answer({ error: 'degraded_unavailable' }, 503);
      const next = { confirm: 'safe', extend: 'active', cancel: 'cancelled' }[path.split('/').at(-1)!];
      if (!next || !path.startsWith(`${PATH}/timer/`)) return answer({ error: 'not_found' }, 404);
      const saved = session({ ...timer!, status: next });
      timer = next === 'active' ? { ...timer!, status: next } : null;
      return answer({ ok: true, session: saved });
    }) as unknown as typeof fetch;
  });
  afterEach(async () => {
    await cleanup(); disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null);
    global.fetch = originalFetch;
    if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
    jest.restoreAllMocks();
  });

  it.each(PAGES)('%s: the missed check-in is asked, and "I\'m Safe" ends it', async (_name, show, says) => {
    await show();
    if (says) expect(screen.getByLabelText(says)).toBeTruthy();
    expect(screen.getByText(PROMPT)).toBeTruthy();
    expect(screen.getByText(CARD)).toBeTruthy();
    expect(screen.queryByText(/Lisbon/)).toBeNull();
    await answer("I'm Safe");
    expect(requests).toEqual(['GET /active', 'POST /timer/confirm']);
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect(screen.queryByText(CARD)).toBeNull();
    if (says) expect(screen.getByLabelText(says)).toBeTruthy();
    expect(mockCheckStamps).toHaveBeenCalledTimes(1);
  });

  it.each(PAGES)('%s: with the question closed, the card still extends and ends the timer', async (_name, show) => {
    await show();
    await press('Extend 15 minutes');
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect(screen.getByText('Active')).toBeTruthy();
    await press('+15 min');
    await press('Cancel Safe Return');
    const confirm = jest.mocked(Alert.alert).mock.calls.at(-1)?.[2]?.find((b) => b.style === 'destructive')?.onPress;
    await act(async () => { await confirm?.(); });
    expect(screen.queryByText('Cancel Safe Return')).toBeNull();
    expect(requests).toEqual(['GET /active', 'POST /timer/extend', 'POST /timer/extend', 'POST /timer/cancel']);
  });

  it('a failed token refresh leaves the question and the card, also when the timer cannot be read then', async () => {
    await open('gone');
    const played = global.fetch;
    global.fetch = jest.fn(async () => { throw new TypeError('Network request failed'); }) as unknown as typeof fetch;
    await act(async () => { openDiscoveryLease(null); });
    await act(async () => {});
    expect(screen.getByText(PROMPT)).toBeTruthy();
    expect(screen.getByText(CARD)).toBeTruthy();
    global.fetch = played;
    await answer("I'm Safe");
    expect(requests).toEqual(['GET /active', 'POST /timer/confirm']);
    expect(screen.queryByText(CARD)).toBeNull();
  });

  it('the timer of a running layover is closed by the arrival: in the question and on the card (no "I\'m Safe", no extension)', async () => {
    for (const where of ['question', 'card']) {
      timer = { status: 'missed', tripId: null, layover: { id: 'layover-1', live: true } };
      const view = await open('gone');
      if (where === 'card') await press('Dismiss for now');
      expect(screen.queryByText(/I'm Safe/)).toBeNull();
      expect(screen.queryByText(/\+15 min|Extend 15 minutes/)).toBeNull();
      expect(screen.getAllByText('Open your layover')).toHaveLength(where === 'question' ? 2 : 1);
      await (where === 'question' ? answer : press)("I'm back at the airport");
      expect(requests).toEqual(['GET /active', 'arrival']);
      expect(screen.queryByText(PROMPT)).toBeNull();
      expect(screen.queryByText(CARD)).toBeNull();
      await view.unmount(); requests.length = 0;
    }
  });

  it('the question leads to the layover', async () => {
    timer = { status: 'missed', tripId: null, layover: { id: 'layover-1', live: true } };
    await open('gone');
    await act(async () => { await fireEvent.press(screen.getAllByText('Open your layover').at(-1)!); });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 400)); });
    expect(mockPush).toHaveBeenCalledWith('/layover/layover-1');
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect(screen.getByText(CARD)).toBeTruthy();
  });

  it('the timer of an ended layover is closed by "I\'m Safe" and offers no extension', async () => {
    timer = { status: 'missed', tripId: null, layover: { id: 'layover-1', live: false } };
    await open('gone');
    expect(screen.queryByText(/\+15 min|Extend 15 minutes/)).toBeNull();
    await answer("I'm Safe");
    expect(requests).toEqual(['GET /active', 'POST /timer/confirm']);
    expect(screen.queryByText(CARD)).toBeNull();
  });

  it.each([
    [403, 'record_airport_arrival_on_layover', 'Timer not closed', /belongs to your layover.*back at the airport/],
    [503, 'layover_unavailable', 'Timer not closed', /could not check the layover/],
    [503, 'airport_presence_unavailable', 'Timer not closed', /could not check the layover/],
    [503, 'layover_safe_return_unavailable', 'Timer not closed', /could not check the layover/],
  ] as const)('a refusal (%s %s) is told with its reason, in the question and on the card, and the timer stays', async (status, reason, title, body) => {
    refusal = [status, reason];
    await open('gone');
    for (const where of ['question', 'card']) {
      if (where === 'card') await press('Dismiss for now');
      jest.mocked(Alert.alert).mockClear();
      await (where === 'question' ? answer : press)("I'm Safe");
      expect(Alert.alert).toHaveBeenCalledTimes(1);
      expect(Alert.alert).toHaveBeenCalledWith(title, expect.stringMatching(body));
      expect(screen.getByText(CARD)).toBeTruthy();
    }
  });

  it('what the refusal has shown changes the buttons: the arrival takes the place of "I\'m Safe"', async () => {
    timer = { status: 'missed', tripId: null };
    refusal = [403, 'record_airport_arrival_on_layover'];
    await open('gone');
    timer = { ...timer, layover: { id: 'layover-1', live: true } };
    await answer("I'm Safe");
    expect(screen.queryByText(/I'm Safe/)).toBeNull();
    expect(screen.getAllByText("I'm back at the airport")).toHaveLength(2); // in the question and on the card
  });

  /** Another page of the app with the same timer, as /safety-history over this one. */
  function OtherPage({ viewer = 'u1' }: { viewer?: string }) {
    const other = useTripSafeReturn(viewer, null);
    return <OwnSafeReturnTimer timer={other} />;
  }
  it.each([["I'm Safe", null], ['+15 min', 'Active'], ['Cancel Safe Return', null]] as const)('an answer to "%s" on another page counts here at once', async (button, left) => {
    timer = { status: button === 'Cancel Safe Return' ? 'active' : 'missed' };
    mockTripRead = 'gone'; mockPreview.mockResolvedValue(null);
    await render(<><TripDetail /><OtherPage /></>);
    await act(async () => {});
    const onOther = () => screen.getAllByText(button).at(-1)!;
    await act(async () => { await fireEvent.press(onOther()); });
    if (button === 'Cancel Safe Return') await act(async () => { await jest.mocked(Alert.alert).mock.calls.at(-1)?.[2]?.find((b) => b.style === 'destructive')?.onPress?.(); });
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect(screen.queryAllByText(CARD)).toHaveLength(0);
    expect(screen.queryAllByText('Active')).toHaveLength(left ? 2 : 0);
  });

  it('an answer in the question here counts on the other page at once', async () => {
    mockTripRead = 'gone'; mockPreview.mockResolvedValue(null);
    await render(<><TripDetail /><OtherPage /></>);
    await act(async () => {});
    expect(screen.getAllByText(CARD)).toHaveLength(2);
    await answer("I'm Safe");
    expect(screen.queryAllByText(CARD)).toHaveLength(0);
    expect(screen.queryByText('Your own Safe Return timer')).toBeNull();
  });

  it('reads the timer again when the page comes back to the front', async () => {
    await open('gone');
    await pageFocus('blur');
    timer = null; // answered on another phone
    expect(screen.getByText(CARD)).toBeTruthy();
    await pageFocus('focus');
    expect(requests).toEqual(['GET /active', 'GET /active']);
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect(screen.queryByText(CARD)).toBeNull();
  });

  it.each(['question', 'card'])('a timer that is closed already is called closed, without a warning about contacts (%s)', async where => {
    await open('gone');
    if (where === 'card') await press('Dismiss for now');
    timer = null; refusal = [404, 'x'];
    await (where === 'question' ? answer : press)("I'm Safe");
    expect(jest.mocked(Alert.alert).mock.calls).toEqual([['Timer closed', expect.not.stringMatching(/contacts/)]]);
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect(screen.queryByText(CARD)).toBeNull();
  });

  it('"I\'m Safe" that is confirmed after the question was put away still ends the timer on the page', async () => {
    await open('gone');
    const played = global.fetch as unknown as (url: string, init?: RequestInit) => Promise<Response>;
    let confirmed!: () => void;
    const held = new Promise<void>(resolve => { confirmed = resolve; });
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => { if (String(url).endsWith('/confirm')) await held; return played(url, init); }) as unknown as typeof fetch;
    await act(async () => { void fireEvent.press(inQuestion("I'm Safe")); }); // not awaited: it ends with the answer
    await press('Dismiss for now');
    expect(screen.getByText(CARD)).toBeTruthy();
    await act(async () => { confirmed(); await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(screen.queryByText(CARD)).toBeNull();
    expect(requests).toEqual(['GET /active', 'POST /timer/confirm']);
    expect(mockCheckStamps).toHaveBeenCalledTimes(1);
  });

  it('another login takes both away at once, although the page is still the old one', async () => {
    await open('gone');
    await act(async () => { setDiscoveryViewerFromSession('u2'); emitObservedAuthEvent('SIGNED_IN', observedOwnerSession('u2', 'session-u2')); });
    expect(screen.queryByText(PROMPT)).toBeNull();
    expect(screen.queryByText(CARD)).toBeNull();
    expect(requests).toEqual(['GET /active']);
  });

  it.each(PAGES.filter(([name]) => !name.startsWith('loading') && !name.startsWith('a preview')))('%s: a location share that still runs is shown and can be stopped', async (_name, show) => {
    timer = null;
    for (const who of ['not a member', 'member'] as const) {
      crew = who; sharing = true;
      await show();
      expect(await screen.findByText(who === 'member' ? 'Temporary location sharing' : /You are not a member of this trip, but your location share is still running/)).toBeTruthy();
      expect(screen.queryByText('Share location temporarily')).toBeNull();
      expect(screen.queryByLabelText('Ghost Mode')).toBeNull();
      await press('Stop sharing');
      expect(requests.filter((r) => r === 'stop sharing')).toHaveLength(1);
      expect(sharing).toBe(false);
      expect(screen.queryByText('Stop sharing')).toBeNull();
      await cleanup(); requests.length = 0;
      disposeObservedOwnerSession(); setDiscoveryViewerFromSession(null); setDiscoveryViewerFromSession('u1'); seedObservedOwnerSession('u1', 'session-u1');
      await show(); // nothing runs any more
      expect(screen.queryByText(/location shar/i)).toBeNull();
      expect(screen.queryByText('Stop sharing')).toBeNull();
      await cleanup(); requests.length = 0;
    }
  });

  it('an answer that did not arrive leaves the question and the card', async () => {
    refuse = true;
    await open('gone');
    await answer("I'm Safe");
    expect(screen.getByText(PROMPT)).toBeTruthy();
    expect(screen.getByText(CARD)).toBeTruthy();
  });

  it('shows nothing for a timer of another trip, or without a timer', async () => {
    for (const other of [{ status: 'missed', tripId: 'another-trip' }, null]) {
      timer = other;
      const view = await open('gone');
      expect(screen.getByLabelText('Trip not found')).toBeTruthy();
      expect(screen.queryByText(PROMPT)).toBeNull();
      expect(screen.queryByText(CARD)).toBeNull();
      await view.unmount();
    }
  });

  it('a trip that arrives neither asks twice nor again, and the card moves to its place on the page', async () => {
    for (const closed of [false, true]) {
      const view = await open('pending');
      if (closed) await press('Dismiss for now');
      mockTripRead = 'visible';
      await deliverTripRead();
      expect(screen.getByTestId('trip-detail-scroll')).toBeTruthy();
      expect(screen.queryAllByText(PROMPT)).toHaveLength(closed ? 0 : 1);
      expect(screen.getAllByText(CARD)).toHaveLength(1);
      await view.unmount();
    }
  });
});
