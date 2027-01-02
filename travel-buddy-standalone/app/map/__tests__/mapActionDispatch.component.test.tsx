// NOTE: this screen fixture is mounted without a navigator; focus is stable here.
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => true }));
/**
 * FullScreenMapScreen — §25 `save`, `share` and `join` actually do something.
 *
 * ## The defect
 *
 * `handleMapAction` handled navigate, contribute, ask_compass, view, meet_here
 * and add_to_trip, and let everything else fall through `default: return`. But
 * `save` and `share` are OFFERED — `livePlaceModel`'s §8 action order lists
 * both, and `clientProjection` puts them on the interaction config of places
 * and gems — and `join` is offered on events. So the §8 sheet and the §25 rail
 * rendered buttons that returned silently when pressed.
 *
 * ## Why these assertions and not a spy on handleMapAction
 *
 * A spy on the dispatcher would have passed against the broken screen: the
 * dispatcher was always called, it just did nothing at the end. So each test
 * asserts the REAL work at the far end — the wishlist picker opening with a
 * payload, the platform share sheet receiving a message, the RSVP endpoint
 * being called with the bare event id.
 *
 * `save` and `share` reuse the flows `MapEntityActionRow` already owns
 * (TripWishlistPicker, and the same text and address, mapPinShare) rather than a
 * third copy, so the assertions here are about the same shapes that file
 * produces.
 */
import React from 'react';
import { render, screen, act, waitFor, fireEvent } from '@testing-library/react-native';
import { setDiscoveryViewerFromSession } from '../../../src/services/discoveryViewerScope.ts';
import { Share, Alert, StyleSheet } from 'react-native';
import FullScreenMapScreen from '../index.tsx';
import { point, MAP_ACTIONS, type MapObject } from '../../../src/types/mapObjects.ts';
import { mapObjectsToEntities } from '../../../src/types/mapTypes.ts';
import { buildCompassMapMode } from '../../../src/features/map/compass/compassMapModel.ts';
import { tripToMapObjects } from '../../../src/features/trips/map/tripMapModel.ts';
import { SHAREABLE_PINS, serverAvailable, serverPages } from '../../../src/__fixtures__/shareablePins.ts';

const EVENT: MapObject = {
  id: 'event:e1',
  kind: 'event',
  geometry: point(14.5, 120.9),
  title: 'Rooftop set',
  privacyClass: 'place_level',
  renderingPriority: 60,
  interaction: {
    actions: ['view', 'join', 'share', 'navigate', 'add_to_trip'],
    detailRoute: '/event/e1',
  },
};

/** An approximate object: §23 says its exact point must not travel onward. */
const ZONE: MapObject = {
  id: 'buddy:b1',
  kind: 'buddy_zone',
  geometry: point(14.7, 121.1),
  title: 'Buddies around Poblacion',
  privacyClass: 'approximate',
  renderingPriority: 20,
  interaction: { actions: ['view', 'save', 'share'], detailRoute: '/buddy/b1' },
};

/**
 * A circle member — §25's four person actions and nothing else. Every one of
 * them was inert before this: opening this object's sheet drew four buttons,
 * all four of which returned silently.
 */
const CREW: MapObject = {
  id: 'crew:u9',
  kind: 'crew_member',
  geometry: point(14.61, 120.99),
  title: 'Ana',
  privacyClass: 'approximate',
  renderingPriority: 40,
  interaction: { actions: ['message', 'follow', 'report', 'block'], opensSheet: true },
  payload: { userId: 'u9', name: 'Ana' },
};

/** A buddy pin. A LISTING — a report about it is not a report about a user. */
const BUDDY: MapObject = {
  id: 'buddy:b7',
  kind: 'buddy_zone',
  geometry: point(14.55, 120.95),
  title: 'Marco',
  privacyClass: 'approximate',
  renderingPriority: 30,
  interaction: {
    actions: ['view', 'book', 'message', 'report'],
    detailRoute: '/(rent-a-buddy)/buddy/b7',
    opensSheet: true,
  },
  payload: { userId: 'u7', id: 'b7' },
};

/** A contributable gem: here `report` means "report what is here", not moderation. */
const GEM: MapObject = {
  id: 'gem:g3',
  kind: 'hidden_gem',
  geometry: point(14.58, 120.97),
  title: 'Rooftop garden',
  privacyClass: 'place_level',
  renderingPriority: 50,
  interaction: {
    actions: ['view', 'report'],
    detailRoute: '/gems/g3',
    opensSheet: true,
    contributable: true,
  },
};

const mockObjects = [EVENT, ZONE];
const mockEntities = mapObjectsToEntities(mockObjects);
let mockArea: string | undefined;
const mockProtect = jest.fn(async (_category: string, _point: { lat: number; lng: number }) => {});
jest.mock('../../../src/services/mapPrivacy.ts', () => ({
  ...jest.requireActual('../../../src/services/mapPrivacy.ts'),
  saveProtectedPlace: (category: string, point: { lat: number; lng: number }) => mockProtect(category, point),
}));
let mockUserId: string | null = 'map-viewer';

jest.mock('../../../src/context/SessionContext', () => ({
  ...jest.requireActual('../../../src/context/SessionContext'),
  useSession: () => ({ userId: mockUserId, isAuthed: mockUserId !== null, loading: false }),
}));

jest.mock('../../../src/services/auth', () => ({
  ...jest.requireActual('../../../src/services/auth'),
  onAuthChange: (listener: (userId: string | null) => void) => {
    listener(mockUserId);
    return () => {};
  },
}));

jest.mock('expo-router', () => {
  const React = require('react');
  return {
    router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), navigate: jest.fn(), dismiss: jest.fn(), canGoBack: () => true },
    useRouter:            () => ({ push: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => ({ protectArea: mockArea }),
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

// NOTE: intentional stubs — not under test here.
jest.mock('../../../src/services/passportStamps', () => ({
  getPassportMap: jest.fn().mockResolvedValue({ ok: false }),
  _setTestAuthToken: jest.fn(),
}));
// NOTE: intentionally exhaustive — network service, not under test here.
jest.mock('../../../src/services/discovery', () => ({
  getDiscoveryPlaces: jest.fn().mockResolvedValue({ ok: false }),
}));
// NOTE: intentionally exhaustive — network service, not under test here.
jest.mock('../../../src/services/livePulse', () => ({
  getLivePulseItems: jest.fn().mockResolvedValue({ ok: true, items: [] }),
}));

// §25 `join` resolves to an event RSVP — the implementation that already
// existed and was simply not reachable from the map's own action dispatch.
// NOTE: intentionally exhaustive — rsvpEvent is the far end of `join`, and
// requireActual would issue a real POST.
jest.mock('../../../src/services/events', () => ({
  rsvpEvent: jest.fn(() => Promise.resolve({ ok: true, data: { status: 'going', eventId: 'e1' } })),
}));

// §25 person-subject actions — the far end of `message`, `follow` and `block`.
// Spread requireActual so the rest of each service stays real; only the one
// call each action makes is a double.
jest.mock('../../../src/services/messaging', () => ({
  ...jest.requireActual('../../../src/services/messaging'),
  openDirectThread: jest.fn(() =>
    Promise.resolve({ ok: true, data: { threadId: 't1', created: false } }),
  ),
}));
jest.mock('../../../src/services/follows', () => ({
  ...jest.requireActual('../../../src/services/follows'),
  followUser: jest.fn(() => Promise.resolve({ ok: true, data: { following: true } })),
}));
jest.mock('../../../src/services/blocks', () => ({
  ...jest.requireActual('../../../src/services/blocks'),
  blockUser: jest.fn(() => Promise.resolve({ ok: true })),
}));

// The moderation sheet. Renders its subject so the test can read WHICH queue a
// report was filed into, rather than only that something opened.
jest.mock('../../../src/components/ReportSheet', () => {
  const React = require('react');
  const { View, Text } = require('react-native');
  return {
    ReportSheet: (props: {
      visible: boolean;
      subjectType: string;
      subjectId: string;
      subjectUserId?: string | null;
      subjectName?: string | null;
    }) =>
      props.visible ? (
        <View testID="report-sheet">
          <Text testID="report-subject">
            {JSON.stringify({
              type: props.subjectType,
              id: props.subjectId,
              userId: props.subjectUserId ?? null,
              name: props.subjectName ?? null,
            })}
          </Text>
        </View>
      ) : null,
  };
});

// The contribution sheet — the OTHER thing `report` can mean. Stubbed so the
// two destinations can be told apart.
jest.mock('../../../src/components/map/MapContributionSheet', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    MapContributionSheet: (props: { visible: boolean }) =>
      props.visible ? <View testID="contribution-sheet" /> : null,
  };
});

// §22 capture flags. This file is about WHERE `report` is ROUTED, and routing
// is only about anything while capture is switched on: with the flags off the
// map screen now offers no §22 entry point at all, which is the subject of
// app/map/__tests__/contributionGating.component.test.tsx. Only the two capture
// flags are switched on — every other flag stays false, exactly as it was when
// this file had no flags mock at all.
// NOTE: intentionally exhaustive — the real provider fetches
// /api/feature-flags over the network at mount.
let mockBarOn = false; // the Compass bar of the map
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({
    isEnabled: (flag: string) =>
      (mockBarOn && flag === 'map_search_enabled') || flag === 'map_contributions_enabled' || flag === 'intel_capture_quick_signal',
    isLivePlacesEnabled: () => false,
    loading: false,
  }),
  FeatureFlagsProvider: ({ children }: { children: unknown }) => children,
}));

let mockNowhere = false; // no city and no position
let mockPlace: { city: string } | null = null;
let mockDenied = false; const mockAsk = jest.fn(async () => {});
let mockMapError: string | null = null; const mockRefresh = jest.fn();
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => mockNowhere ? { locationState: { coords: null, place: null, permissionStatus: mockDenied ? 'denied' : 'undetermined', source: null }, resolvedLocation: { place: null, coords: null, source: null, freshness: null }, requireLocation: jest.fn(), requestLocation: mockAsk, refreshLocation: jest.fn(async () => {}) } : ({
    locationState: { coords: { lat: 14.6, lng: 120.98 }, place: null, permissionStatus: 'granted' },
    resolvedLocation: { place: mockPlace, coords: { lat: 14.6, lng: 120.98 }, source: 'home', freshness: 'live' },
    requireLocation: jest.fn(),
  }),
}));

// NOTE: intentional stubs — not under test here.
jest.mock('../../../src/components/map/MapFilterSheet', () => ({
  MapFilterSheet: () => null,
  loadEnabledLayers: jest.fn().mockResolvedValue(['buddies', 'events', 'gems', 'trips', 'friends']),
}));
// NOTE: intentionally exhaustive — reads AsyncStorage at import.
jest.mock('../../../src/components/map/LayersSheet', () => ({
  LayersSheet: () => null,
  loadLayerPreferences: jest.fn().mockResolvedValue({}),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/map/MapTopControls', () => { const holder: { shown?: object } = {}; return { __holder: holder, MapTopControls: (props: object) => { holder.shown = props; return null; } }; });
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/map/AskCompassBar', () => { const holder: { askNow?: number } = {}; return { __holder: holder, AskCompassBar: (p: { askNow?: number }) => { holder.askNow = p.askNow; return null; } }; });
// NOTE: intentional stub — the rail is the dispatch surface under test.
jest.mock('../../../src/components/map/LivePlaceSheet', () => ({ LivePlaceSheet: () => null }));
// NOTE: intentional stub — passport mode is not exercised here.
jest.mock('../../../src/lib/countryCentroids', () => ({ COUNTRY_CENTROIDS: {} }));

// The wishlist picker `save` must open. Renders what it was handed so the
// payload can be read out of the tree rather than off a call record.
jest.mock('../../../src/components/discovery/TripWishlistPicker', () => {
  const React = require('react');
  const { View, Text } = require('react-native');
  return {
    TripWishlistPicker: (props: { visible: boolean; place: unknown }) =>
      props.visible ? (
        <View testID="wishlist-picker">
          <Text testID="wishlist-payload">{JSON.stringify(props.place)}</Text>
        </View>
      ) : null,
  };
});

// The §25 rail — exposes onAction so a button press can be delivered without
// reimplementing the rail's own availability rules here.
jest.mock('../../../src/components/map/MapBottomActions', () => {
  const React = require('react');
  const { View } = require('react-native');
  const actual = jest.requireActual('../../../src/components/map/MapBottomActions');
  const holder: { onAction?: (a: string, o: unknown) => void } = {};
  return {
    ...actual,
    __holder: holder,
    MapBottomActions: (props: { onAction?: (a: string, o: unknown) => void }) => {
      holder.onAction = props.onAction;
      return <View testID="map-bottom-actions" />;
    },
  };
});

// DiscoveryMapView — exposes onSelectEntity so a marker tap can establish the
// selection the rail acts on.
type MapCallbacks = {
  onSelectEntity?: (e: unknown) => void;
  onCameraChange?: (camera: { zoom: number; center: { lat: number; lng: number } }) => void;
  onCameraUnsettled?: () => void; allowWorldView?: boolean; externalCameraRef?: { current: unknown };
};
jest.mock('../../../src/components/discovery/DiscoveryMapView', () => {
  const React = require('react');
  const { View } = require('react-native');
  const holder: MapCallbacks = {};
  return {
    __holder: holder,
    DiscoveryMapView: (props: MapCallbacks) => {
      holder.onSelectEntity = props.onSelectEntity;
      holder.onCameraChange = props.onCameraChange;
      holder.onCameraUnsettled = props.onCameraUnsettled; holder.allowWorldView = props.allowWorldView; holder.externalCameraRef = props.externalCameraRef;
      return <View testID="map-view" />;
    },
  };
});

// NOTE: intentional stub — the picker asks its providers; the page only opens it and is told the choice.
jest.mock('../../../src/components/map/MapCityPicker', () => {
  const holder = {};
  return { __holder: holder, MapCityPicker: (props: object) => { Object.assign(holder, props); return null; } };
});
jest.mock('../../../src/components/map/MapCarousel', () => {
  const React = require('react');
  const { View } = require('react-native');
  const MapCarousel = React.forwardRef((p: { style?: unknown }, ref: React.Ref<unknown>) => { (MapCarousel as unknown as { shown: unknown }).shown = p;
    React.useImperativeHandle(ref, () => ({ scrollToIndex: jest.fn() }));
    return <View testID="map-carousel" />;
  });
  MapCarousel.displayName = 'MapCarousel';
  return { MapCarousel };
});

// NOTE: intentionally exhaustive — the hook is the object/entity SOURCE under
// test here; requireActual would fetch over the network.
jest.mock('../../../src/hooks/useMapEntities', () => ({
  useMapEntities: () => ({
    entities: mockEntities, objects: mockObjects, liveEnrichment: null,
    loading: false, error: mockMapError, refresh: mockRefresh, source: 'gateway',
  }),
}));

// §35 emits. Everything else in the module (describeMapObject, countBucket, the
// transport installers) is kept real, so only the recording point is a double.
jest.mock('../../../src/features/map/telemetry/mapTelemetry', () => ({
  ...jest.requireActual('../../../src/features/map/telemetry/mapTelemetry'),
  emitMapEvent: jest.fn(),
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

let shareSpy: jest.SpyInstance;
let alertSpy: jest.SpyInstance;

function rsvp() {
  return jest.requireMock('../../../src/services/events').rsvpEvent as jest.Mock;
}

function openThread() {
  return jest.requireMock('../../../src/services/messaging').openDirectThread as jest.Mock;
}

function follow() {
  return jest.requireMock('../../../src/services/follows').followUser as jest.Mock;
}

function block() {
  return jest.requireMock('../../../src/services/blocks').blockUser as jest.Mock;
}

function push() {
  return jest.requireMock('expo-router').router.push as jest.Mock;
}

function emitSpy() {
  return jest.requireMock('../../../src/features/map/telemetry/mapTelemetry')
    .emitMapEvent as jest.Mock;
}

/** Payloads emitted for one §35 event name, in order. */
function emitted(name: string): Record<string, unknown>[] {
  return emitSpy().mock.calls
    .filter((c: unknown[]) => c[0] === name)
    .map((c: unknown[]) => c[1] as Record<string, unknown>);
}

/** The text and the address handed to the phone's share sheet. */
function sent(): { text: string; address: string } {
  const { message, url } = shareSpy.mock.calls[0][0] as { message: string; url?: string };
  const lines = message.split('\n');
  const address = url ?? lines.pop()!;
  return { text: lines.join('\n'), address };
}

/** Tap a marker so the rail has a subject, then hand back its onAction. */
async function selectAndGetAction(entityId: string) {
  await render(<FullScreenMapScreen />);
  await waitFor(() => expect(screen.getByTestId('map-view')).toBeTruthy());

  const mapMock = jest.requireMock('../../../src/components/discovery/DiscoveryMapView') as {
    __holder: { onSelectEntity?: (e: unknown) => void };
  };
  const entity = mockEntities.find((e) => e.id === entityId)!;
  await act(async () => { mapMock.__holder.onSelectEntity!(entity); });

  await waitFor(() => expect(screen.getByTestId('map-bottom-actions')).toBeTruthy());
  const railMock = jest.requireMock('../../../src/components/map/MapBottomActions') as {
    __holder: { onAction?: (a: string, o: unknown) => void };
  };
  return railMock.__holder.onAction!;
}

beforeEach(() => {
  mockUserId = 'map-viewer';
  jest.requireActual('../../../src/features/map/telemetry/mapTelemetry')._resetMapTelemetryForTests();
  shareSpy = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  rsvp().mockClear();
  emitSpy().mockClear();
  openThread().mockClear();
  follow().mockClear();
  block().mockClear();
  push().mockClear();
});

afterEach(() => {
  shareSpy.mockRestore();
  alertSpy.mockRestore();
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('§25 rail — ask Compass', () => {
  afterEach(() => { mockBarOn = false; });
  it('opens the page of Compass while the bar of the map is switched off', async () => {
    const onAction = await selectAndGetAction('event:e1');
    push().mockClear();
    await act(async () => { onAction('ask_compass', EVENT); });
    expect(push().mock.calls).toEqual([['/(tabs)/ai']]);
  });
  it('opens the question field: a change of mode alone showed nothing', async () => {
    mockBarOn = true;
    const askNow = () => (jest.requireMock('../../../src/components/map/AskCompassBar') as { __holder: { askNow?: number } }).__holder.askNow ?? 0;
    const onAction = await selectAndGetAction('event:e1');
    const before = askNow();
    await act(async () => { onAction('ask_compass', EVENT); });
    expect(askNow()).toBe(before + 1);
    expect(push()).not.toHaveBeenCalledWith('/(tabs)/ai');
  });
  it.each([false, true])('asks about the gem that was chosen; the bar of the map (switched on: %s) only finds pins', async (bar) => {
    mockBarOn = bar;
    const onAction = await selectAndGetAction('event:e1');
    push().mockClear();
    await act(async () => { onAction('ask_compass', { ...GEM, title: 'Lab Secret Spring', payload: { city: 'Da Nang' } }); });
    expect(push().mock.calls).toEqual([[{ pathname: '/(tabs)/ai', params: { prefillMessage: 'What can you tell me about Lab Secret Spring in Da Nang, and is it a good fit for me?' } }]]);
  });
});

describe('FullScreenMapScreen — §25 save', () => {
  it('opens the wishlist picker with the object as its subject', async () => {
    // Pre-fix: `save` hit `default: return` and the button did nothing at all.
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('save', EVENT); });

    await waitFor(() => expect(screen.getByTestId('wishlist-picker')).toBeTruthy());
    const payload = JSON.parse(screen.getByTestId('wishlist-payload').props.children as string);
    // The BARE id — every projector prefixes with its own slug, and the save
    // path wants the canonical row id, not `event:e1`.
    expect(payload.id).toBe('e1');
    expect(payload.name).toBe('Rooftop set');
    expect(payload.lat).toBeCloseTo(14.5);
    expect(payload.lng).toBeCloseTo(120.9);
  });

  it('files a Compass place under the id every other card uses for it', async () => {
    // A pick carries no Discovery id. Under its bare uuid the trip list held the
    // same place twice. A pick whose id is no community place keeps its bare id.
    const uuid = 'aaaaaaaa-0000-4000-8000-000000000001';
    const event = 'eeeeeeee-0000-4000-8000-000000000002';
    const at = { lat: 14.5, lng: 120.9 };
    const { objects } = buildCompassMapMode([
      { id: uuid, title: 'Noodles', kind: 'place', ...at },
      { id: 'editorial-1', title: 'Market', kind: 'place', ...at },
      { id: event, title: 'Night show', kind: 'event', ...at },
    ]);
    const onAction = await selectAndGetAction('event:e1');
    const savedAs: Record<string, string> = {};
    for (const pick of objects) {
      await act(async () => { onAction('save', pick); });
      const payload = JSON.parse(screen.getByTestId('wishlist-payload').props.children as string);
      savedAs[payload.name] = payload.id;
    }
    expect(savedAs).toEqual({ Noodles: `db/${uuid}`, Market: 'editorial-1', 'Night show': event });
  });

  it('keeps the id a saved idea has on the trip map, which may be an event or a gem', async () => {
    // The trip map draws every saved idea and Compass alternative as a place. An
    // event filed as `db/<its id>` would name a community place that does not exist.
    const event = 'eeeeeeee-0000-4000-8000-000000000002';
    const place = 'aaaaaaaa-0000-4000-8000-000000000001';
    const at = { lat: 14.5, lng: 120.9 };
    const ideas = tripToMapObjects({
      tripId: 't1',
      savedIdeas: [{ id: event, title: 'Night show', ...at }, { id: `db/${place}`, title: 'Noodles', ...at }],
      compassAlternatives: [{ id: event, title: 'Late show', ...at }],
    });
    expect(ideas.map((o) => o.kind)).toEqual(['place', 'place', 'place']);
    const onAction = await selectAndGetAction('event:e1');
    const savedAs: Record<string, string> = {};
    for (const idea of ideas) {
      await act(async () => { onAction('save', idea); });
      const payload = JSON.parse(screen.getByTestId('wishlist-payload').props.children as string);
      savedAs[payload.name] = payload.id;
    }
    expect(savedAs).toEqual({ 'Night show': event, Noodles: `db/${place}`, 'Late show': event });
  });

  it('withholds coordinates for an approximate object', async () => {
    // TripWishlistPicker's contract: "callers MUST set lat/lng to null for any
    // source whose coordinates are protected or approximate". A buddy_zone is
    // deliberately imprecise (§23), so saving it must not persist a point
    // nobody published.
    const onAction = await selectAndGetAction('buddy:b1');

    await act(async () => { onAction('save', ZONE); });

    await waitFor(() => expect(screen.getByTestId('wishlist-picker')).toBeTruthy());
    const payload = JSON.parse(screen.getByTestId('wishlist-payload').props.children as string);
    expect(payload.id).toBe('b1');
    expect(payload.lat).toBeNull();
    expect(payload.lng).toBeNull();
  });

  it('keeps the picker closed until save is pressed', async () => {
    await selectAndGetAction('event:e1');

    expect(screen.queryByTestId('wishlist-picker')).toBeNull();
  });
});

describe('FullScreenMapScreen — §25 share', () => {
  it('opens the platform share sheet with the object title and canonical link', async () => {
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('share', EVENT); });

    await waitFor(() => expect(shareSpy).toHaveBeenCalledTimes(1));
    const { text, address } = sent();
    expect(text).toBe('Check out Rooftop set on Rumazi!');
    expect(address).toMatch(/^https:\/\/[^/]+\/event\/e1$/);
  });

  // The card's half of these cases is in src/components/map/__tests__/mapPinShare.component.test.tsx.
  (serverAvailable ? it : it.skip).each(SHAREABLE_PINS)('sends an address the server has a page for: %s', async (_name, pin, id) => {
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('share', pin); });

    await waitFor(() => expect(shareSpy).toHaveBeenCalledTimes(1));
    const { text, address } = sent();
    const [, page, ...rest] = new URL(address).pathname.split('/');
    expect(serverPages()).toContain(page);
    expect(rest).toEqual([id]);
    expect(text).toBe(`Check out ${pin.title} on Rumazi!${pin.kind === 'meeting_point' ? '\nOnly people on this trip can open it.' : ''}`);
  });
});

describe('FullScreenMapScreen — §25 join', () => {
  it('asks a signed-out viewer to sign in without issuing an RSVP', async () => {
    mockUserId = null;
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('join', EVENT); });

    expect(rsvp()).not.toHaveBeenCalled();
    expect(alertSpy).toHaveBeenCalledWith('Sign in required', 'Sign in to join this event.');
    expect(emitted('plan_joined')).toHaveLength(0);
  });

  it('RSVPs to the event with its bare id', async () => {
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('join', EVENT); });

    await waitFor(() => expect(rsvp()).toHaveBeenCalledWith('e1', 'going'));
    expect(alertSpy).toHaveBeenCalled();
  });

  it('does nothing for a kind that cannot be joined', async () => {
    // `join` means an event RSVP and nothing else. Reporting success against a
    // buddy zone would be worse than the button being inert.
    const onAction = await selectAndGetAction('buddy:b1');

    await act(async () => { onAction('join', ZONE); });

    expect(rsvp()).not.toHaveBeenCalled();
  });

  it('emits §35 plan_joined on the confirmed branch', async () => {
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('join', EVENT); });

    await waitFor(() => expect(emitted('plan_joined').length).toBe(1));
    const payload = emitted('plan_joined')[0];
    expect(payload.planKind).toBe('event');
    // 'map' rather than 'compass' — no Compass query is active in this test.
    expect(payload.discovery).toBe('map');
  });

  it('reports a waitlist placement rather than claiming a confirmed join', async () => {
    rsvp().mockResolvedValueOnce({ ok: true, data: { status: 'waitlisted', position: 4 } });
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('join', EVENT); });

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    const [title, body] = alertSpy.mock.calls[0] as [string, string];
    expect(title).toContain('waitlist');
    expect(body).toContain('#4');
    // A waitlist placement is NOT a join. Emitting here would inflate the §35
    // funnel with people who never got in.
    expect(emitted('plan_joined')).toHaveLength(0);
  });

  it('surfaces a failed RSVP instead of failing silently', async () => {
    rsvp().mockResolvedValueOnce({ ok: false, message: 'Event is closed' });
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('join', EVENT); });

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][1]).toBe('Event is closed');
  });
});


// ── §25 dispatch completeness ─────────────────────────────────────────────────

describe('FullScreenMapScreen — §25 dispatch completeness', () => {
  /**
   * The rail draws four FIXED slots, but the §8 Live Place sheet renders
   * `orderedActions(obj)` — whatever the projection declared. So an action the
   * union offers and `handleMapAction` omits is not inert-but-invisible: it is
   * a rendered, labelled button that does nothing when pressed. That was true
   * of six actions at once, and of `join` before them.
   *
   * Reads the SOURCE rather than driving all fifteen: a behavioural test can
   * only cover the actions someone remembered to write a case for, which is
   * exactly the thing being guarded against.
   */
  it('handles every action in MAP_ACTIONS — none may fall through `default`', () => {
    const { readFileSync } = require('node:fs');
    const { resolve } = require('node:path');
    const src: string = readFileSync(resolve(__dirname, '..', 'index.tsx'), 'utf8');

    const start = src.indexOf('const handleMapAction = useCallback');
    expect(start).toBeGreaterThan(0);
    const end = src.indexOf('/** Called when the user taps a marker', start);
    expect(end).toBeGreaterThan(start);

    const handled = new Set(
      [...src.slice(start, end).matchAll(/case '([a-z_]+)'/g)].map((m) => m[1]),
    );
    const missing = MAP_ACTIONS.filter((a) => !handled.has(a));

    expect(missing).toEqual([]);
  });
});

// ── §25 person-subject actions ────────────────────────────────────────────────

describe('FullScreenMapScreen — §25 message', () => {
  it('opens the direct thread and navigates to it', async () => {
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('message', CREW); });

    await waitFor(() => expect(openThread()).toHaveBeenCalledWith('u9'));
    // The SAME route and params MapEntityActionRow pushes — one thread screen,
    // not two that drift.
    const route = push().mock.calls.at(-1)?.[0] as string;
    expect(route).toContain('/messages/t1');
    expect(route).toContain('threadType=direct');
    expect(route).toContain('otherUserId=u9');
  });

  it('surfaces a failed thread open instead of navigating nowhere', async () => {
    openThread().mockResolvedValueOnce({ ok: false, data: null });
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('message', CREW); });

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toContain('Could not open conversation');
    expect(push()).not.toHaveBeenCalled();
  });

  it('explains a chat that could not be opened in the words of the app, not of the server', async () => {
    openThread().mockResolvedValueOnce({ ok: false, data: null, errorKind: 'forbidden', message: 'This user requires a message request first. Use POST /api/users/:userId/message-request.' });
    const onAction = await selectAndGetAction('event:e1');
    await act(async () => { onAction('message', CREW); });
    await waitFor(() => expect(alertSpy).toHaveBeenCalledWith('Could not open conversation', 'This person takes a message request before a new chat, so nothing was sent. You can send one from their profile. If you already have a chat with them, use that one.'));
    expect(push()).not.toHaveBeenCalled();
  });

  it('does nothing for an object that is not a person', async () => {
    // A place has no user behind it. Falling back to the object id would open a
    // thread against a row that is not a user.
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('message', GEM); });

    expect(openThread()).not.toHaveBeenCalled();
  });
});

describe('FullScreenMapScreen — §25 follow', () => {
  it('follows the user behind the object', async () => {
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('follow', CREW); });

    await waitFor(() => expect(follow()).toHaveBeenCalledWith('u9'));
  });

  it('says "Request sent" when the account is private', async () => {
    // A private account answers a follow with a REQUEST. Reporting that as
    // "Following" would claim access the user does not have.
    follow().mockResolvedValueOnce({ ok: true, data: { following: false } });
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('follow', CREW); });

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('Request sent');
  });

  it('does nothing for an object that is not a person', async () => {
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('follow', GEM); });

    expect(follow()).not.toHaveBeenCalled();
  });
});

describe('FullScreenMapScreen — §25 block', () => {
  it('confirms before blocking, and blocks on confirm', async () => {
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('block', CREW); });

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    // Nothing has happened yet — the prompt is the whole action so far.
    expect(block()).not.toHaveBeenCalled();

    const buttons = alertSpy.mock.calls[0][2] as { text: string; onPress?: () => void }[];
    const confirm = buttons.find((b) => b.text === 'Block');
    expect(confirm).toBeTruthy();

    await act(async () => { confirm!.onPress?.(); });

    await waitFor(() => expect(block()).toHaveBeenCalledWith('u9'));
  });

  it('does not block when the confirmation is cancelled', async () => {
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('block', CREW); });

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    const buttons = alertSpy.mock.calls[0][2] as { text: string; onPress?: () => void }[];
    const cancel = buttons.find((b) => b.text === 'Cancel');

    await act(async () => { cancel!.onPress?.(); });

    expect(block()).not.toHaveBeenCalled();
  });

  it('does nothing for an object that is not a person', async () => {
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('block', GEM); });

    expect(alertSpy).not.toHaveBeenCalled();
    expect(block()).not.toHaveBeenCalled();
  });
});

describe('FullScreenMapScreen — §25 book', () => {
  it('navigates to the buddy booking surface', async () => {
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('book', BUDDY); });

    await waitFor(() => expect(push()).toHaveBeenCalledWith('/(rent-a-buddy)/buddy/b7'));
  });
});

// ── §25 report — two meanings, two destinations ───────────────────────────────

describe('FullScreenMapScreen — §25 report', () => {
  it('files a circle member as a USER report', async () => {
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('report', CREW); });

    await waitFor(() => expect(screen.getByTestId('report-sheet')).toBeTruthy());
    const subject = JSON.parse(screen.getByTestId('report-subject').props.children as string);
    expect(subject.type).toBe('user');
    expect(subject.userId).toBe('u9');
    // The BARE id — the moderation queue wants the row id, not `crew:u9`.
    expect(subject.id).toBe('u9');
  });

  it('files a buddy pin as a LISTING, not as a user', async () => {
    // Same button, different queue. Filing a marketplace complaint as a user
    // report — or a harassment report as a listing complaint — sends it to the
    // wrong team.
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('report', BUDDY); });

    await waitFor(() => expect(screen.getByTestId('report-sheet')).toBeTruthy());
    const subject = JSON.parse(screen.getByTestId('report-subject').props.children as string);
    expect(subject.type).toBe('buddy_listing');
    expect(subject.id).toBe('b7');
  });

  it('sends a contributable object to the contribution sheet instead', async () => {
    // On a gem, "Report" means "report what is here" — an observation about a
    // place, which is what the long-press menu has always routed it to. A
    // moderation sheet here would ask the user to accuse a viewpoint of abuse.
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('report', GEM); });

    await waitFor(() => expect(screen.getByTestId('contribution-sheet')).toBeTruthy());
    expect(screen.queryByTestId('report-sheet')).toBeNull();
  });

  it('keeps both sheets closed until report is pressed', async () => {
    await selectAndGetAction('event:e1');

    expect(screen.queryByTestId('report-sheet')).toBeNull();
    expect(screen.queryByTestId('contribution-sheet')).toBeNull();
  });
});

describe('FullScreenMapScreen — §25 create_checkpoint', () => {
  it('explains itself when no group map is active rather than failing silently', async () => {
    // §12: a checkpoint is a position report INTO a group map. With no session
    // there is nobody to tell. The long-press menu disables the row with this
    // reason; the sheet has no disabled state, so it must be said out loud.
    const onAction = await selectAndGetAction('event:e1');

    await act(async () => { onAction('create_checkpoint', EVENT); });

    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(alertSpy.mock.calls[0][0]).toBe('No group map active');
  });
});

describe('Protected places on the map', () => {
  const center = { lat: 41.52, lng: -71.54 };
  const map = () => jest.requireMock('../../../src/components/discovery/DiscoveryMapView').__holder as MapCallbacks;
  const back = jest.requireMock('expo-router').router.back as jest.Mock;
  const settle = async (point = center) => {
    await act(async () => { map().onCameraChange!({ zoom: 14, center: point }); });
  };
  const confirm = async () => {
    await fireEvent.press(screen.getByRole('button', { name: 'Protect this area' }));
    const buttons = alertSpy.mock.calls.filter(([title]) => title === 'Protect this area?').pop()?.[2];
    const save = buttons?.find((b: { text: string }) => b.text === 'Protect')?.onPress;
    expect(save).toBeDefined();
    return save as () => void;
  };
  beforeEach(() => {
    mockArea = 'home';
    setDiscoveryViewerFromSession(mockUserId);
    mockProtect.mockReset().mockResolvedValue(undefined);
    back.mockClear();
  });
  afterEach(async () => {
    mockArea = undefined; mockNowhere = false;
    await act(async () => { setDiscoveryViewerFromSession(null); });
  });

  it.each(['home','work','school'])('opens %s without a pin and saves only after confirmation', async category => {
    mockArea = category;
    await render(<FullScreenMapScreen />);
    expect(screen.getByText('Protect your ' + category + ' area')).toBeTruthy();
    expect(screen.getByLabelText('Protect this area')).toBeDisabled();
    await settle();
    const save = await confirm();
    expect(mockProtect).not.toHaveBeenCalled();
    await act(async () => { save(); save(); });
    expect(mockProtect).toHaveBeenCalledTimes(1);
    expect(mockProtect).toHaveBeenCalledWith(category, center);
    expect(back).toHaveBeenCalledTimes(1);
  });
  it('protects the settled center, not an event that is tapped; and that brings no buttons of its own over the dot', async () => {
    await render(<FullScreenMapScreen />);
    await act(async () => { map().onSelectEntity!(mockEntities.find(e => e.id === 'event:e1')); });
    expect(screen.queryByTestId('map-bottom-actions')).toBeNull();
    await settle();
    const save = await confirm();
    await act(async () => { save(); });
    expect(mockProtect).toHaveBeenCalledWith('home', center);
  });
  it('invalidates a confirmation on movement and rejects unusable coordinates', async () => {
    await render(<FullScreenMapScreen />);
    await settle();
    const save = await confirm();
    await act(async () => { map().onCameraUnsettled!(); });
    expect(screen.getByLabelText('Protect this area')).toBeDisabled();
    for (const point of [{ lat: NaN, lng: 5 }, { lat: 0, lng: 181 }, { lat: -91, lng: 0 }]) {
      await settle(point);
      expect(screen.getByLabelText('Protect this area')).toBeDisabled();
    }
    await settle({ lat: 0, lng: 0 });
    await act(async () => { save(); });
    expect(mockProtect).not.toHaveBeenCalled();
    const fresh = await confirm();
    await act(async () => { fresh(); });
    expect(mockProtect).toHaveBeenCalledWith('home', { lat: 0, lng: 0 });
  });
  it('invalidates an old alert on account change, even when the viewer returns', async () => {
    await render(<FullScreenMapScreen />);
    await settle();
    const save = await confirm();
    await act(async () => {
      setDiscoveryViewerFromSession('someone-else');
      setDiscoveryViewerFromSession(mockUserId);
      save();
    });
    expect(mockProtect).not.toHaveBeenCalled();
    expect(back).not.toHaveBeenCalled();
  });
  it('does not submit the previous category after a route change or unmount', async () => {
    const view = await render(<FullScreenMapScreen />);
    await settle();
    const old = await confirm();
    mockArea = 'work';
    await view.rerender(<FullScreenMapScreen />);
    await act(async () => { old(); });
    const current = await confirm();
    await view.unmount();
    await act(async () => { current(); });
    expect(mockProtect).not.toHaveBeenCalled();
  });
  it('offers a fresh confirmation after failure and ignores a late success for another viewer', async () => {
    mockProtect.mockRejectedValueOnce(new Error('offline'));
    await render(<FullScreenMapScreen />);
    await settle();
    const first = await confirm();
    await act(async () => { first(); });
    expect(alertSpy.mock.calls.some(([title]) => title === 'Protection not confirmed')).toBe(true);
    expect(back).not.toHaveBeenCalled();
    const retry = await confirm();
    await act(async () => { retry(); setDiscoveryViewerFromSession('someone-else'); });
    expect(mockProtect).toHaveBeenCalledTimes(2);
    expect(back).not.toHaveBeenCalled();
  });
  const card = () => StyleSheet.flatten((jest.requireMock('../../../src/components/map/MapCarousel').MapCarousel.shown as { style: object }).style) as { opacity?: number; pointerEvents?: string };
  it('takes the card of nearby places away while an area is chosen, so that nothing lies under the panel', async () => {
    const view = await render(<FullScreenMapScreen />);
    expect(card()).toMatchObject({ opacity: 0, pointerEvents: 'none' });
    mockArea = undefined;
    await view.rerender(<FullScreenMapScreen />);
    expect(card().opacity).toBeUndefined();
  });
  it('gives somebody without a location the whole world to choose from, and says what to do', async () => {
    mockNowhere = true;
    await render(<FullScreenMapScreen />);
    expect(map().allowWorldView).toBe(true);
    await act(async () => { map().onCameraUnsettled!(); }); // the map itself moves while it opens
    expect(screen.getByText('Move the map first')).toBeTruthy();
    await settle();
    expect(screen.queryByText('Move the map first')).toBeNull();
  });
  it('does not protect a point of a whole country: the person has to come closer first', async () => {
    await render(<FullScreenMapScreen />);
    await act(async () => { map().onCameraChange!({ zoom: 9.9, center }); });
    expect(screen.getByText('Zoom in closer')).toBeTruthy();
    expect(screen.getByLabelText('Protect this area')).toBeDisabled();
    expect(screen.getByLabelText('Protect this area').props.accessibilityHint).toBe('Zoom in closer');
    await act(async () => { map().onCameraChange!({ zoom: 10, center }); });
    expect(screen.queryByText('Zoom in closer')).toBeNull();
    expect(screen.getByLabelText('Protect this area')).not.toBeDisabled();
  });
  it('leaves normal map actions alone for unknown categories', async () => {
    mockArea = 'other';
    await render(<FullScreenMapScreen />);
    await settle();
    expect(screen.queryByLabelText('Protect this area')).toBeNull();
    expect(map().onCameraUnsettled).toBeUndefined();
  });
});

describe('a traveler without a place, who has not refused their location', () => {
  type Card = { onChooseCity?: () => void; onMapRetry?: () => void };
  const map = () => jest.requireMock('../../../src/components/discovery/DiscoveryMapView').__holder as MapCallbacks;
  const card = () => jest.requireMock('../../../src/components/map/MapCarousel').MapCarousel.shown as Card;
  afterEach(() => { mockNowhere = false; mockMapError = null; mockPlace = null; mockDenied = false; mockAsk.mockClear(); });
  it('gets the world map, because a city that is chosen needs a map to show it, and the card asks for a city', async () => {
    mockNowhere = true;
    await render(<FullScreenMapScreen />);
    expect(map().allowWorldView).toBe(true);
    expect(card().onChooseCity).toBeDefined();
    await act(async () => { map().onCameraChange!({ zoom: 11, center: { lat: 13.75, lng: 100.5 } }); });
    expect(card().onChooseCity).toBeUndefined(); // now it says what it found there
  });
  it('goes to the city that is chosen, and says its name; the map search has no position for a city', async () => {
    mockNowhere = true;
    await render(<FullScreenMapScreen />);
    const easeTo = jest.fn();
    map().externalCameraRef!.current = { easeTo };
    const picker = jest.requireMock('../../../src/components/map/MapCityPicker').__holder as { visible: boolean; onPick: (place: object, view: object | null) => void; onClose: () => void };
    expect(picker.visible).toBe(false);
    await fireEvent.press(screen.getByLabelText('Choose a city or area'));
    expect(picker.visible).toBe(true);
    await act(async () => { picker.onClose(); picker.onPick({ type: 'city', name: 'Bangkok', city: 'Bangkok', displayName: 'Bangkok, Thailand' }, { center: [100.5, 13.75], zoom: 11, duration: 700 }); });
    expect(picker.visible).toBe(false);
    expect(easeTo).toHaveBeenCalledWith({ center: [100.5, 13.75], zoom: 11, duration: 700 });
    expect(screen.getByLabelText('Current area: Bangkok. Change city or area')).toBeTruthy();
  });
  it('hears from the card, too, that the map was not read, and can ask again there', async () => {
    const view = await render(<FullScreenMapScreen />);
    expect(card().onMapRetry).toBeUndefined();
    mockMapError = 'unreadable';
    await view.rerender(<FullScreenMapScreen />);
    mockRefresh.mockClear();
    await act(async () => { card().onMapRetry!(); });
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });
  it('can still ask where they are after browsing without it, and shows the way to Settings when the phone refuses', async () => {
    mockNowhere = true;
    mockDenied = true;
    await render(<FullScreenMapScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Browse without location' }));
    expect(screen.queryByRole('header', { name: 'Explore the map' })).toBeNull();
    const controls = jest.requireMock('../../../src/components/map/MapTopControls').__holder.shown as { onFindMe: () => void };
    await act(async () => { controls.onFindMe(); });
    expect(mockAsk).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Open location settings' })).toBeTruthy();
  });
  it('reads the name of the city the map opened on, when that is known', async () => {
    mockPlace = { city: 'Manila' };
    await render(<FullScreenMapScreen />);
    expect(screen.getByLabelText('Current area: Manila. Change city or area')).toBeTruthy();
  });
  it('gets nothing of this with a place', async () => {
    await render(<FullScreenMapScreen />);
    expect(map().allowWorldView).toBe(false);
    expect(card().onChooseCity).toBeUndefined();
  });
});
