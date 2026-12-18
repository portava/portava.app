// NOTE: this screen fixture is mounted without a navigator; control focus explicitly.
let mockMapFocused = true;
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => mockMapFocused }));
/**
 * FullScreenMapScreen — §11 trip context and the §30 capability gates.
 *
 * ## The two defects this covers
 *
 * 1. `params.tripId` was a dead query parameter. The shell read it and gated
 *    the trip objects, the §11 Optimize Today chip and the §12 Locate My
 *    Friends group scope on it, but no navigation passed it. Optimize Today
 *    could never render and `startLocateFriendsSession` had no reachable
 *    caller. (The other half — the navigation that now sends it — is in
 *    src/components/__tests__/tripMapNavigationContext.component.test.tsx.)
 *
 * 2. `DEFAULT_MAP_CAPABILITIES` hardcoded three surfaces closed and nothing
 *    ever called `setMapCapabilities`, so `canEnterMode` refused them forever.
 *
 * ## Why the assertions look like this
 *
 * Capabilities are internal machine state, so asserting them directly would
 * only prove a value was written. These tests read the OBSERVABLE consequence
 * instead: a mode that `canEnterMode` refuses leaves the machine in LIVE, so
 * the surface's own affordance never appears. That is the difference a user
 * experiences, and it is the thing that was broken.
 */
import React from 'react';
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react-native';
import FullScreenMapScreen from '../index.tsx';

// Mutable per-test knobs, read lazily by the mock factories below.
const knobs: {
  params: Record<string, string>;
  flags: Record<string, boolean>;
  userId: string | null;
  tripStops: unknown[];
  /** useMapEntities source — 'gateway' means the projection (and its temporal
   *  sibling) answered, which is what opens §15 Time Machine. */
  entitiesSource: 'gateway' | 'legacy' | 'mixed';
  /** The objects the PROJECTION RESPONSE carried. §30's CROWD_FLOW capability
   *  is derived from these and nothing else — see the M221 block at the foot
   *  of this file for why that distinction is the whole requirement. */
  objects: { kind: string; id: string }[];
  /** What GET /api/map/projection/temporal answers the §15 session probe.
   *  'enabled'  — the producer is reachable.
   *  'refused'  — the flag-off envelope: ok, but `enabled: false`.
   *  'error'    — the request did not complete at all. */
  temporalProducer: 'enabled' | 'refused' | 'error';
} = {
  params: {}, flags: {}, userId: null, tripStops: [], entitiesSource: 'legacy',
  objects: [], temporalProducer: 'refused',
};

/** Written by the LayersSheet stub on every render; read after a deep link. */
const layerContextHolder: { mode?: string } = {};
const mockAuthListeners = new Set<(userId: string | null) => void>();

jest.mock('../../../src/services/auth', () => ({
  ...jest.requireActual('../../../src/services/auth'),
  onAuthChange: (listener: (userId: string | null) => void) => {
    mockAuthListeners.add(listener);
    listener(knobs.userId);
    return () => { mockAuthListeners.delete(listener); };
  },
}));

jest.mock('expo-router', () => {
  const React = require('react');
  return {
    router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), navigate: jest.fn(), dismiss: jest.fn() },
    useRouter:            () => ({ push: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => knobs.params,
    usePathname:          () => '/',
    useSegments:          () => [],
    useFocusEffect: (cb: () => (() => void) | void) => {
      React.useEffect(() => {
        const cleanup = cb();
        return typeof cleanup === 'function' ? cleanup : undefined;
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
    },
    useNavigation: () => ({
      navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn(),
      addListener: (_e: unknown, _cb: unknown) => () => {},
    }),
    Link:     ({ children }: { children: React.ReactNode }) => children as any,
    Redirect: () => null,
    Stack:    { Screen: () => null },
    Tabs:     { Screen: () => null },
  };
});

// NOTE: intentional stub — not under test here.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/passportStamps', () => ({
  getPassportMap: jest.fn().mockResolvedValue({ ok: false }),
  _setTestAuthToken: jest.fn(),
}));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/discovery', () => ({
  getDiscoveryPlaces: jest.fn().mockResolvedValue({ ok: false }),
}));

// The §11 itinerary read. Two stops is the minimum Optimize Today needs — a
// single stop has no ordering to propose.
// NOTE: intentionally exhaustive — the itinerary is an INPUT under test;
// requireActual would fetch over the network.
jest.mock('../../../src/features/trips/planning/tripPlan', () => ({
  fetchTripPlanMap: jest.fn(() => Promise.resolve(knobs.tripStops)),
}));

// §12's session start. It had no reachable caller at all before trip context
// arrived, so this spy is the proof it is reachable now.
// NOTE: intentionally exhaustive — requireActual pulls the presence/privacy
// ladder and would POST a real session.
jest.mock('../../../src/services/locateFriends', () => ({
  startLocateFriendsSession: jest.fn(() =>
    Promise.resolve({ ok: true, data: { session: { id: 'sess-1' }, requestedClass: 'approximate' } }),
  ),
  sharePermittedLocation: jest.fn(() =>
    Promise.resolve({ ok: true, data: { enabled: true, stored: true, storedPrecision: 'approximate', refusal: null } }),
  ),
  LOCATE_FRIENDS_PUBLISH_INTERVAL_MS: 30_000,
}));

// NOTE: intentional stub — the panel's own polling is covered elsewhere.
jest.mock('../../../src/components/map/LocateFriendsPanel', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return {
    LocateFriendsPanel: ({ live }: { live: { sessionId: string; viewerMemberId: string } }) => (
      <Text testID="locate-session">{`${live.sessionId}:${live.viewerMemberId}`}</Text>
    ),
  };
});

// One pulse item so LivePulseCard mounts; the item's content is irrelevant
// because the deep link is invoked directly below.
// NOTE: intentionally exhaustive — network service, not under test here.
jest.mock('../../../src/services/livePulse', () => ({
  ...jest.requireActual('../../../src/services/livePulse'),
  getLivePulseItems: jest.fn().mockResolvedValue({ ok: true, items: [{ id: 'pulse-1' }] }),
}));

// LivePulseCard — exposes onDeepLink so a §26 "open this map state" tap can be
// simulated. That deep link is the app's only route into LOCATE_FRIENDS mode,
// so it is also the only way to observe whether the capability gate opened.
jest.mock('../../../src/components/map/LivePulseCard', () => {
  const React = require('react');
  const { View } = require('react-native');
  const holder: { onDeepLink?: (d: { mode?: string }) => void } = {};
  return {
    __holder: holder,
    LivePulseCard: (props: { onDeepLink?: (d: { mode?: string }) => void }) => {
      holder.onDeepLink = props.onDeepLink;
      return <View testID="live-pulse-card" />;
    },
  };
});

// §15's scrubber. Rendered only when the TIME_MACHINE capability is true, which
// is what makes its absence an assertion rather than a stub detail.
jest.mock('../../../src/components/map/TimeMachineControl', () => {
  const React = require('react');
  const { View } = require('react-native');
  return { TimeMachineControl: () => <View testID="time-machine-control" /> };
});

// NOTE: intentionally exhaustive — the flag answer is an INPUT under test, so
// it is driven from `knobs` rather than from a real /api/feature-flags fetch.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({
    isEnabled: (key: string) => knobs.flags[key] === true,
    isLivePlacesEnabled: (key: string) => knobs.flags[key] === true,
    loading: false,
  }),
}));

// NOTE: intentionally exhaustive — the viewer id is an INPUT under test;
// requireActual pulls the Supabase client.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({ userId: knobs.userId, isAuthed: knobs.userId != null, loading: false }),
}));

jest.mock('../../../src/features/trips/crew/tripCrewLocation.ts', () => ({
  ...jest.requireActual('../../../src/features/trips/crew/tripCrewLocation.ts'),
  // This trip is readable without any grant to see other members' locations.
  getCrewMap: async () => ({ ok: false, error: 'unavailable' }),
}));

// NOTE: intentional stub — location acquisition is exercised separately.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    locationState: { coords: { lat: 14.6, lng: 120.98 }, place: null, permissionStatus: 'granted' },
    resolvedLocation: { place: null, coords: { lat: 14.6, lng: 120.98 }, source: 'home', freshness: 'live' },
    requireLocation: jest.fn(),
  }),
}));

// NOTE: intentional stubs — not under test here.
jest.mock('../../../src/components/map/MapFilterSheet', () => ({
  MapFilterSheet: () => null,
  loadEnabledLayers: jest.fn().mockResolvedValue(['buddies', 'events', 'gems', 'trips', 'friends']),
}));
// The stub RECORDS its `context` prop rather than discarding it. That prop is
// `layerContext`, which the screen builds from `machine.mode`, so it is the
// screen's own mode as the screen itself reports it to a real child — not a
// test-only hook bolted on to observe internal state. It is what the §30
// capability gates ultimately decide.
//
// NOTE: intentionally exhaustive — reads AsyncStorage at import. (This line
// must stay within four lines of the mock: check-test-mocks.mjs looks back
// exactly NOTE_LOOKBEHIND_LINES for it.)
jest.mock('../../../src/components/map/LayersSheet', () => ({
  LayersSheet: (props: { context?: { mode?: string } }) => {
    layerContextHolder.mode = props?.context?.mode;
    return null;
  },
  loadLayerPreferences: jest.fn().mockResolvedValue({}),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/map/MapTopControls', () => ({ MapTopControls: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/map/AskCompassBar', () => ({ AskCompassBar: () => null }));
// NOTE: intentional stub — passport mode is not exercised here.
jest.mock('../../../src/lib/countryCentroids', () => ({ COUNTRY_CENTROIDS: {} }));

jest.mock('../../../src/components/discovery/DiscoveryMapView', () => {
  const React = require('react');
  const { View } = require('react-native');
  return { DiscoveryMapView: () => <View testID="map-view" /> };
});

jest.mock('../../../src/components/map/MapCarousel', () => {
  const React = require('react');
  const { View } = require('react-native');
  const MapCarousel = React.forwardRef((_p: unknown, ref: React.Ref<unknown>) => {
    React.useImperativeHandle(ref, () => ({ scrollToIndex: jest.fn() }));
    return <View testID="map-carousel" />;
  });
  MapCarousel.displayName = 'MapCarousel';
  return { MapCarousel };
});

// NOTE: intentionally exhaustive — this is the network edge, and the §15
// session probe is the thing under test, so the REAL hook must run against a
// controlled answer rather than being stubbed out.
jest.mock('../../../src/services/mapTemporal', () => ({
  fetchMapTemporal: jest.fn(async () => {
    if (knobs.temporalProducer === 'error') return { ok: false, error: 'Network error' };
    return {
      ok: true,
      data: {
        enabled: knobs.temporalProducer === 'enabled',
        objects: [], sources: [], total: 0, nextCursor: null,
        viewport: null, target: null, aggregation: null, protection: null,
        forecast: null, history: null,
      },
    };
  }),
}));

// NOTE: intentionally exhaustive — the hook is the object/entity SOURCE for
// this screen; requireActual would fetch over the network.
jest.mock('../../../src/hooks/useMapEntities', () => ({
  useMapEntities: () => ({
    entities: [], objects: knobs.objects, liveEnrichment: null,
    loading: false, error: null, refresh: () => {}, source: knobs.entitiesSource,
  }),
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

const STOPS = [
  { id: 's1', title: 'Breakfast', locationName: 'Poblacion', lat: 14.55, lng: 121.0, locationIsPrivate: false, sortOrder: 0, lockType: 'flexible', startsAt: null, endsAt: null },
  { id: 's2', title: 'Museum', locationName: 'Intramuros', lat: 14.59, lng: 120.97, locationIsPrivate: false, sortOrder: 1, lockType: 'flexible', startsAt: null, endsAt: null },
];

async function mount() {
  await render(<FullScreenMapScreen />);
  await waitFor(() => expect(screen.getByTestId('map-view')).toBeTruthy());
}

/** Fire the §26 pulse deep link that asks for a given map mode. */
async function deepLinkTo(mode: string) {
  const { __holder } = jest.requireMock('../../../src/components/map/LivePulseCard') as {
    __holder: { onDeepLink?: (d: { mode?: string }) => void };
  };
  await waitFor(() => expect(typeof __holder.onDeepLink).toBe('function'));
  await act(async () => { __holder.onDeepLink!({ mode }); });
}

function locateSession() {
  return jest.requireMock('../../../src/services/locateFriends')
    .startLocateFriendsSession as jest.Mock;
}

beforeEach(() => {
  jest.requireActual('../../../src/features/map/telemetry/mapTelemetry')._resetMapTelemetryForTests();
  mockAuthListeners.clear();
  mockMapFocused = true;
  knobs.params = {};
  knobs.flags = {};
  knobs.userId = null;
  knobs.tripStops = [];
  knobs.entitiesSource = 'legacy';
  knobs.objects = [];
  knobs.temporalProducer = 'refused';
  delete layerContextHolder.mode;
  locateSession().mockClear();
});

// ── §11 trip context ──────────────────────────────────────────────────────────

describe('FullScreenMapScreen — §11 Optimize Today is reachable', () => {
  it('renders the chip when the navigation named a trip', async () => {
    // Pre-fix this could not happen: TripMapPreview pushed
    // `/map?entityTypes=trips` with no tripId, so `tripId` was always null and
    // the chip's condition was unsatisfiable.
    knobs.params = { entityTypes: 'trips', tripId: 'trip-1' };
    knobs.tripStops = STOPS;
    await mount();

    await waitFor(() => expect(screen.getByText('Optimize today')).toBeTruthy());
  });

  it('does not render the chip when no trip was named', async () => {
    knobs.params = { entityTypes: 'trips' };
    knobs.tripStops = STOPS;
    await mount();

    await waitFor(() => expect(screen.getByTestId('map-carousel')).toBeTruthy());
    expect(screen.queryByText('Optimize today')).toBeNull();
  });

  it('does not render the chip for a trip with only one stop', async () => {
    // §11 proposes an ORDER. One stop has no order to propose, so offering the
    // control would be offering a no-op.
    knobs.params = { entityTypes: 'trips', tripId: 'trip-1' };
    knobs.tripStops = [STOPS[0]];
    await mount();

    await waitFor(() => expect(screen.getByTestId('map-carousel')).toBeTruthy());
    expect(screen.queryByText('Optimize today')).toBeNull();
  });
});

// ── §30 capabilities ──────────────────────────────────────────────────────────

describe('FullScreenMapScreen — §12 Locate My Friends capability', () => {
  it('keeps the new account busy while the previous account request settles', async () => {
    knobs.params = { entityTypes: 'trips', tripId: 'trip-1' };
    knobs.flags = { locate_friends_enabled: true };
    knobs.userId = 'user-1';
    let resolveOld!: (value: unknown) => void;
    let resolveNew!: (value: unknown) => void;
    locateSession()
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveNew = resolve; }));
    await mount();
    await deepLinkTo('LOCATE_FRIENDS');
    await act(async () => { fireEvent.press(await screen.findByLabelText('Start locating friends')); });

    await act(async () => {
      knobs.userId = 'user-2';
      for (const listener of mockAuthListeners) listener('user-2');
    });
    await act(async () => { fireEvent.press(await screen.findByLabelText('Start locating friends')); });
    expect(locateSession()).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolveOld({ ok: true, data: { session: { id: 'old-private-session' }, requestedClass: 'approximate' } });
    });

    expect(screen.queryByTestId('locate-session')).toBeNull();
    expect(screen.getByText('Starting…')).toBeTruthy();
    await act(async () => {
      resolveNew({ ok: true, data: { session: { id: 'new-session' }, requestedClass: 'approximate' } });
    });
    expect((await screen.findByTestId('locate-session')).props.children).toBe('new-session:user-2');
    expect(screen.queryByText('Starting…')).toBeNull();
  });

  for (const nextOwner of ['user-2', 'user-1']) {
    it(`discards a pending session after changing the auth epoch to ${nextOwner}`, async () => {
      knobs.params = { entityTypes: 'trips', tripId: 'trip-1' };
      knobs.flags = { locate_friends_enabled: true };
      knobs.userId = 'user-1';
      let resolveSession!: (value: unknown) => void;
      locateSession().mockImplementationOnce(() => new Promise((resolve) => { resolveSession = resolve; }));
      await mount();
      await deepLinkTo('LOCATE_FRIENDS');
      await act(async () => { fireEvent.press(await screen.findByLabelText('Start locating friends')); });
      expect(locateSession()).toHaveBeenCalledTimes(1);

      await act(async () => {
        for (const listener of mockAuthListeners) listener(null);
        knobs.userId = nextOwner;
        for (const listener of mockAuthListeners) listener(nextOwner);
      });
      await act(async () => {
        resolveSession({ ok: true, data: { session: { id: 'old-private-session' }, requestedClass: 'approximate' } });
      });

      expect(screen.queryByTestId('locate-session')).toBeNull();
      expect(screen.getByLabelText('Start locating friends').props.accessibilityState?.disabled).not.toBe(true);
    });
  }

  it('removes an installed session when its account signs out and back in', async () => {
    knobs.params = { entityTypes: 'trips', tripId: 'trip-1' };
    knobs.flags = { locate_friends_enabled: true };
    knobs.userId = 'user-1';
    await mount();
    await deepLinkTo('LOCATE_FRIENDS');
    await act(async () => { fireEvent.press(await screen.findByLabelText('Start locating friends')); });
    expect(await screen.findByTestId('locate-session')).toBeTruthy();

    await act(async () => {
      for (const listener of mockAuthListeners) listener(null);
      for (const listener of mockAuthListeners) listener('user-1');
    });

    expect(screen.queryByTestId('locate-session')).toBeNull();
  });

  it('lets the mode be entered and the session started when flag, trip and viewer all exist', async () => {
    knobs.params = { entityTypes: 'trips', tripId: 'trip-1' };
    knobs.flags = { locate_friends_enabled: true };
    knobs.userId = 'user-1';
    await mount();

    await deepLinkTo('LOCATE_FRIENDS');

    const start = await screen.findByLabelText('Start locating friends');
    await act(async () => { fireEvent.press(start); });

    // The call that had no reachable caller in the whole app. The lifetime is
    // the chosen one (defaulting to 2h), required on the wire and never absent.
    expect(locateSession()).toHaveBeenCalledWith(
      expect.objectContaining({ groupScopeKind: 'trip', groupScopeId: 'trip-1', ttlMinutes: 120 }),
    );
  });

  it('refuses the mode when the server flag is off', async () => {
    // canEnterMode fails closed, so ENTER_MODE returns the state unchanged and
    // the machine stays in LIVE — the chip never appears.
    knobs.params = { entityTypes: 'trips', tripId: 'trip-1' };
    knobs.flags = {};
    knobs.userId = 'user-1';
    await mount();

    await deepLinkTo('LOCATE_FRIENDS');

    expect(screen.queryByLabelText('Start locating friends')).toBeNull();
    expect(locateSession()).not.toHaveBeenCalled();
  });

  it('refuses the mode when no trip scopes the group', async () => {
    knobs.params = { entityTypes: 'trips' };
    knobs.flags = { locate_friends_enabled: true };
    knobs.userId = 'user-1';
    await mount();

    await deepLinkTo('LOCATE_FRIENDS');

    expect(screen.queryByLabelText('Start locating friends')).toBeNull();
  });

  it('refuses the mode when nobody is signed in', async () => {
    knobs.params = { entityTypes: 'trips', tripId: 'trip-1' };
    knobs.flags = { locate_friends_enabled: true };
    knobs.userId = null;
    await mount();

    await deepLinkTo('LOCATE_FRIENDS');

    expect(screen.queryByLabelText('Start locating friends')).toBeNull();
  });
});

describe('FullScreenMapScreen — §15 Time Machine reachability', () => {
  // census-map M223: the gate is the TEMPORAL ROUTE'S OWN `enabled`, not a
  // proxy for it. The screen used to answer `entitiesSource !== 'legacy'` — "the
  // NOW gateway answered" — on the reasoning that both ride
  // map_projection_enabled. These cases hold the gate to the criterion instead:
  // they drive the temporal endpoint directly and leave `entitiesSource` out of
  // it entirely.
  it('stays shut on the refusal envelope (ok, but enabled: false)', async () => {
    knobs.params = { entityTypes: 'trips', tripId: 'trip-1' };
    knobs.flags = { locate_friends_enabled: true, map_crowd_flow_enabled: true, map_search_enabled: true };
    knobs.userId = 'user-1';
    knobs.tripStops = STOPS;
    // THE DISCRIMINATING PART. The NOW gateway answered, so the old proxy
    // (`entitiesSource !== 'legacy'`) says YES here while the producer says NO.
    // Without this line the case passes under either implementation and proves
    // nothing about which one is wired.
    knobs.entitiesSource = 'gateway';
    knobs.temporalProducer = 'refused';
    await mount();

    await waitFor(() => expect(screen.getByTestId('map-carousel')).toBeTruthy());
    expect(screen.queryByTestId('time-machine-control')).toBeNull();
  });

  it('opens the scrubber once the producer answers enabled', async () => {
    // The mode opens even before the user scrubs to an offset with data: an
    // empty offset is an honest empty state, not a closed mode.
    knobs.params = { tripId: 'trip-1' };
    knobs.userId = 'user-1';
    // The mirror of the case above: the NOW gateway did NOT answer, so the old
    // proxy says no while the producer says yes. Between them the two cases
    // pin the gate to the producer in both directions.
    knobs.entitiesSource = 'legacy';
    knobs.temporalProducer = 'enabled';
    await mount();

    await waitFor(() => expect(screen.queryByTestId('time-machine-control')).not.toBeNull());
  });

  it('opens it AT NOW, which is the regression the probe exists to avoid', async () => {
    // useTemporalEntities fetches only while the mode is active AND the offset
    // is not NOW. Feeding its answer into this gate would therefore close Time
    // Machine at NOW — the control would be missing until the user scrubbed,
    // and scrubbing is what the control is for. The screen mounts at NOW, so
    // this case IS that assertion: the probe answered without any scrubbing.
    knobs.params = { tripId: 'trip-1' };
    knobs.userId = 'user-1';
    knobs.temporalProducer = 'enabled';
    await mount();

    await waitFor(() => expect(screen.queryByTestId('time-machine-control')).not.toBeNull());
    // Nothing moved the control off NOW, and the offset the probe asks about is
    // its own — a future one, because the route refuses a target it cannot
    // resolve. The screen is still showing the present.
    expect(screen.queryByTestId('time-machine-control')).not.toBeNull();
  });

  it('stays shut when the probe does not complete', async () => {
    // Fail closed. An unestablished result is not a yes, so the surface does
    // not appear on a network error any more than on a refusal.
    knobs.params = { tripId: 'trip-1' };
    knobs.userId = 'user-1';
    knobs.temporalProducer = 'error';
    await mount();

    await waitFor(() => expect(screen.getByTestId('map-carousel')).toBeTruthy());
    expect(screen.queryByTestId('time-machine-control')).toBeNull();
  });

  it('asks the producer ONCE per map session', async () => {
    // The cost argument for this design is "one request per session". A hook
    // that re-fires as the camera moves would quietly make it one per pan.
    knobs.params = { tripId: 'trip-1' };
    knobs.userId = 'user-1';
    knobs.temporalProducer = 'enabled';
    const fetchTemporal = jest.requireMock('../../../src/services/mapTemporal')
      .fetchMapTemporal as jest.Mock;
    fetchTemporal.mockClear();
    await mount();

    await waitFor(() => expect(screen.queryByTestId('time-machine-control')).not.toBeNull());
    expect(fetchTemporal).toHaveBeenCalledTimes(1);
  });
});

// ── §30 CROWD_FLOW, at the SCREEN ────────────────────────────────────────────
//
// census-map M221 reads: with a projection response carrying at least one
// crowd_flow object, CROWD_FLOW is enterable; with zero it is not.
//
// `crowdFlowObjectCount` is pinned in mapMachine.test's own file. THE WIRING
// WAS NOT. Lane A measured the hole and reported it rather than papering over
// it: replacing the screen's `countServedCrowdFlow({ objects: defaultObjects })`
// with `() => 1` — claiming a crowd flow that was never served, which opens a
// mode with nothing in it — left all sixteen map-screen suites green. No test
// anywhere asserted that the screen's CROWD_FLOW capability comes from the
// objects the gateway actually returned.
//
// These two cases close that. The observable is the `mode` the screen hands
// LayersSheet in `layerContext`, which is `machine.mode`: a mode `canEnterMode`
// refuses leaves the machine in LIVE, so a refused deep link is visible as a
// mode that did not change.
//
// Both mutations Lane A left surviving are red against this block:
//   J1  stop passing the served objects to the gate  → the first case fails
//   J2  report a crowd flow that was never served    → the second case fails
describe('FullScreenMapScreen — §30 CROWD_FLOW comes from the served objects', () => {
  it('opens the mode when the projection response carried a crowd_flow object', async () => {
    knobs.flags = { map_crowd_flow_enabled: true };
    knobs.userId = 'user-1';
    knobs.entitiesSource = 'gateway';
    knobs.objects = [{ kind: 'crowd_flow', id: 'flow-1' }];
    await mount();

    await deepLinkTo('CROWD_FLOW');

    await waitFor(() => expect(layerContextHolder.mode).toBe('CROWD_FLOW'));
  });

  it('refuses the mode when the response carried none, however many other objects it carried', async () => {
    // Deliberately NOT an empty response. A gate that counted objects rather
    // than crowd_flow objects would pass an empty-vs-nonempty test and still be
    // wrong; §10's capability is about aggregate movement being present, not
    // about the projection having returned something.
    knobs.flags = { map_crowd_flow_enabled: true };
    knobs.userId = 'user-1';
    knobs.entitiesSource = 'gateway';
    knobs.objects = [
      { kind: 'live_place', id: 'p-1' },
      { kind: 'hidden_gem', id: 'g-1' },
      { kind: 'traveler_flow', id: 't-1' },
    ];
    await mount();

    await deepLinkTo('CROWD_FLOW');

    await waitFor(() => expect(screen.getByTestId('map-carousel')).toBeTruthy());
    expect(layerContextHolder.mode).not.toBe('CROWD_FLOW');
  });
});


it.each(['passport', 'blur'])('retires the previous Pulse batch on %s and requires a fresh serve', async transition => {
  const read = jest.requireMock('../../../src/services/livePulse').getLivePulseItems as jest.Mock;
  await mount();
  await waitFor(() => expect(screen.getByTestId('live-pulse-card')).toBeTruthy());
  const initial = read.mock.calls.length;
  if (transition === 'passport') knobs.params = { mode: 'passport' };
  else mockMapFocused = false;
  await screen.rerender(<FullScreenMapScreen />);
  expect(screen.queryByTestId('live-pulse-card')).toBeNull();
  expect(read).toHaveBeenCalledTimes(initial);
  read.mockResolvedValueOnce({ ok: false, error: 'offline' });
  knobs.params = {};
  mockMapFocused = true;
  await screen.rerender(<FullScreenMapScreen />);
  expect(read).toHaveBeenCalledTimes(initial + 1);
  expect(screen.queryByTestId('live-pulse-card')).toBeNull();
});
