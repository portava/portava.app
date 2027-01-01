// NOTE: this screen fixture is mounted without a navigator; focus is stable here.
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => true }));
/**
 * FullScreenMapScreen — the §25 long-press menu's four dead rows.
 *
 * ## The defect
 *
 * `MapLongPressMenu`'s `onSelect` handled `report`, `meet_here` and
 * `ask_compass`, and let the other four §25 actions fall out of the handler.
 * They were not inert in the MENU: `resolveLongPressActions` returned an
 * enabled entry for `save` and `add_to_trip` at any place-level-or-better
 * target and an enabled `share` carrying a §37 bound on its second line, so
 * three rows rendered bright, tappable, and did nothing at all.
 *
 * ## What is asserted, and why each is the interesting assertion
 *
 * As in `mapActionDispatch.component.test.tsx`, a spy on the handler would have
 * passed against the broken screen — the handler ran, it just ended. So every
 * test below asserts the REAL far end: the picker mounting with a payload, the
 * detail route being pushed, the position endpoint being called.
 *
 * The `share` tests are the most important here. §25's `share` is "Share
 * permitted location" — a §23-bounded share of the pressed point that expires,
 * opened on the live §12 session (the bounded, revocable channel). §8's `share`,
 * which this screen also owns, sends a PERMANENT link to a place. They collide
 * on one slug, so the cheap wrong "fix" is to route this row to `shareMapObject`
 * and answer a bounded location share with a permanent link. So the tests assert
 * BOTH ends: with a live session the row reaches `sharePermittedLocation`, and
 * `Share.share` is never reached from this menu whether or not a session exists.
 */
import React from 'react';
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react-native';
import { Share, Alert } from 'react-native';
import FullScreenMapScreen from '../index.tsx';
import { point, type MapObject } from '../../../src/types/mapObjects.ts';
import { mapObjectsToEntities } from '../../../src/types/mapTypes.ts'; import { buddyBubbles } from '../../../src/components/map/EntityMarkers.tsx'; import { buddyObject, safetyNoticeObject } from '../../../src/__fixtures__/mapEntities.ts';
import {
  coordinateTarget,
  objectTarget,
  type LongPressContext,
  type LongPressTarget,
} from '../../../src/features/map/interaction/longPress.ts';
import type { MapAction } from '../../../src/types/mapObjects.ts';
import { supabase } from '../../../src/lib/supabase.ts';
import { _resetMapTelemetryForTests } from '../../../src/features/map/telemetry/mapTelemetry.ts';
import {
  disposeObservedOwnerSession,
  seedObservedOwnerSession,
} from '../../../src/services/__tests__/observedOwnerSessionFixture.ts';

/** A place-level event with its own page — everything §25 can offer is legal. */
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

let mockObjects = [EVENT];
let mockEntities = mapObjectsToEntities(mockObjects);

const OBJECT_TARGET: LongPressTarget = objectTarget(EVENT);
const COORD_TARGET: LongPressTarget = coordinateTarget(14.55, 120.95);

jest.mock('expo-router', () => {
  const React = require('react');
  return {
    router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), navigate: jest.fn(), dismiss: jest.fn() },
    useRouter:            () => ({ push: jest.fn(), back: jest.fn() }),
    // §12 is group-scoped and the only scope this screen can name is the trip
    // it was opened for — without it Locate My Friends cannot be entered, and
    // the checkpoint row has no session to drop into.
    useLocalSearchParams: () => ({ tripId: 'trip-1' }),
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

// NOTE: intentionally exhaustive — the screen reads only `isEnabled` from this
// context, and §30 LOCATE_FRIENDS opens on flag + group scope + viewer identity.
let mockBarOn = false; // the Compass bar, for the one row that opens it
// Only that one flag is on: turning them all on would mount unrelated surfaces.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  useFeatureFlags: () => ({
    isEnabled: (flag: string) => flag === 'locate_friends_enabled' || (mockBarOn && flag === 'map_search_enabled'),
    isLivePlacesEnabled: () => false,
    loading: false,
  }),
}));

// NOTE: intentional stub — a signed-in viewer is the third LOCATE_FRIENDS input.
jest.mock('../../../src/context/SessionContext', () => ({
  useSession: () => ({
    userId: 'viewer-1', isAuthed: true, loading: false, configured: true,
    signOut: async () => {}, role: null, roleLoaded: true,
    accountStatus: null, accountStatusLoaded: true, deletionScheduledAt: null,
    refreshAccountStatus: async () => {},
  }),
}));

// The signed-in viewer must also be an OBSERVED auth session, not just a name in
// SessionContext: the screen binds its owner (bindMapTelemetryOwner) to the
// Supabase auth listener, and §12 refuses to start a session for an unobserved
// owner. This is an SDK transport stub, not a mock of the owner path: it records
// onAuthStateChange listeners on `auth.listeners` (what
// services/__tests__/observedOwnerSessionFixture.ts drives) and, like the real
// SDK, delivers INITIAL_SESSION with the current session to each new subscriber.
// Plain functions, not jest.fn, so restoring mocks cannot strip them.
jest.mock('@supabase/supabase-js', () => {
  const listeners = new Set<any>();
  const auth: any = {
    currentSession: null,
    listeners,
    getSession: async () => ({ data: { session: auth.currentSession } }),
    refreshSession: async () => ({ data: { session: auth.currentSession } }),
    onAuthStateChange: (listener: any) => {
      listeners.add(listener);
      void Promise.resolve().then(() => {
        if (listeners.has(listener)) listener('INITIAL_SESSION', auth.currentSession);
      });
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  };
  return { ...jest.requireActual('@supabase/supabase-js'), createClient: () => ({ auth }) };
});
jest.mock('../../../src/lib/supabase.ts', () => ({ ...jest.requireActual('../../../src/lib/supabase.ts'), isSupabaseConfigured: true }));

// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/passportStamps', () => ({
  getPassportMap: jest.fn().mockResolvedValue({ ok: false }),
  _setTestAuthToken: jest.fn(),
}));
// NOTE: intentionally exhaustive — network service, not under test here.
jest.mock('../../../src/services/discovery', () => ({
  getDiscoveryPlaces: jest.fn().mockResolvedValue({ ok: false }),
}));
// NOTE: intentionally exhaustive — network service, not under test here. One
// item, so the Live Pulse card mounts and its deep link can enter a mode.
jest.mock('../../../src/services/livePulse', () => ({
  ...jest.requireActual('../../../src/services/livePulse'),
  getLivePulseItems: jest.fn().mockResolvedValue({
    ok: true,
    items: [{ id: 'p1', item_type: 'event', title: 'Something is happening' }],
  }),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/services/events', () => ({ rsvpEvent: jest.fn() }));

// The §12 client. `requireActual` keeps the interval constants the screen
// imports; only the two calls this test drives are replaced, so no socket opens.
jest.mock('../../../src/services/locateFriends', () => ({
  ...jest.requireActual('../../../src/services/locateFriends'),
  startLocateFriendsSession: jest.fn(() =>
    Promise.resolve({
      ok: true,
      data: {
        session: { id: 'session-1', groupScopeKind: 'trip', groupScopeId: 'trip-1' },
        requestedClass: 'approximate',
      },
    }),
  ),
  publishManualCheckpoint: jest.fn(() =>
    Promise.resolve({ ok: true, data: { enabled: true, stored: true } }),
  ),
  sharePermittedLocation: jest.fn(() =>
    Promise.resolve({
      ok: true,
      data: { enabled: true, stored: true, storedPrecision: 'approximate', refusal: null, decision: { publish: true } },
    }),
  ),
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
// NOTE: intentionally exhaustive — reads AsyncStorage at import.
jest.mock('../../../src/components/map/LayersSheet', () => ({
  LayersSheet: () => null,
  loadLayerPreferences: jest.fn().mockResolvedValue({}),
}));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/map/MapTopControls', () => ({ MapTopControls: () => null }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/map/AskCompassBar', () => { const holder: { askNow?: number; onResults?: unknown } = {}; return { __holder: holder, AskCompassBar: (p: { askNow?: number; onResults?: unknown }) => { holder.askNow = p.askNow; holder.onResults = p.onResults; return null; } }; });
// NOTE: intentional stub — the long-press menu is the dispatch surface here.
jest.mock('../../../src/components/map/LivePlaceSheet', () => ({ LivePlaceSheet: () => null }));
// NOTE: intentional stub — the panel owns read/publish polls of its own.
jest.mock('../../../src/components/map/LocateFriendsPanel', () => ({ LocateFriendsPanel: () => null }));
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

// The §25 menu — exposes onSelect and the context it was given, so a row press
// can be delivered without reimplementing the menu's own availability rules,
// plus the target/visibility the screen handed it so the GESTURE that opens it
// can be asserted from the far end rather than off a setState spy.
//
// The probe View renders unconditionally (the real menu returns null until
// visible); `__holder.visible` is what says whether the menu is actually open.
jest.mock('../../../src/components/map/MapLongPressMenu', () => {
  const React = require('react');
  const { View } = require('react-native');
  const holder: {
    onSelect?: (a: string, t: unknown) => void;
    onClose?: () => void;
    context?: unknown;
    visible?: boolean;
    target?: unknown;
    anchor?: unknown;
  } = {};
  return {
    __holder: holder,
    MapLongPressMenu: (props: {
      onSelect?: (a: string, t: unknown) => void;
      onClose?: () => void;
      context?: unknown;
      visible?: boolean;
      target?: unknown;
      anchor?: unknown;
    }) => {
      holder.onSelect = props.onSelect;
      holder.onClose = props.onClose;
      holder.context = props.context;
      holder.visible = props.visible;
      holder.target = props.target;
      holder.anchor = props.anchor;
      return <View testID="map-long-press-menu" />;
    },
  };
});

// The Live Pulse card — its deep link is the one route into a §30 mode that
// does not require driving the real top controls.
jest.mock('../../../src/components/map/LivePulseCard', () => {
  const React = require('react');
  const { View } = require('react-native');
  const holder: { onDeepLink?: (d: unknown) => void } = {};
  return {
    __holder: holder,
    LivePulseCard: (props: { onDeepLink?: (d: unknown) => void }) => {
      holder.onDeepLink = props.onDeepLink;
      return <View testID="live-pulse-card" />;
    },
  };
});

// The map — exposes onLongPressMap so the §25 gesture can be delivered. The
// real component reads it off MapLibre's own press event (covered in
// DiscoveryMapView.longPress.component.test.tsx); here it is the entry point.
jest.mock('../../../src/components/discovery/DiscoveryMapView', () => {
  const React = require('react');
  const { View } = require('react-native');
  const holder: { renders: number; onLongPressMap?: (p: unknown) => void; onCameraChange?: (c: unknown) => void; externalCameraRef?: { current: unknown } } = { renders: 0 };
  return {
    __holder: holder,
    DiscoveryMapView: (props: { onLongPressMap?: (p: unknown) => void; onCameraChange?: (c: unknown) => void; externalCameraRef?: { current: unknown } }) => {
      holder.renders += 1; holder.onLongPressMap = props.onLongPressMap; holder.onCameraChange = props.onCameraChange; holder.externalCameraRef = props.externalCameraRef;
      return <View testID="map-view" />;
    },
  };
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

// NOTE: intentionally exhaustive — the hook is the object SOURCE under test
// here; requireActual would fetch over the network.
jest.mock('../../../src/hooks/useMapEntities', () => ({
  useMapEntities: () => ({
    entities: mockEntities, objects: mockObjects, liveEnrichment: null,
    loading: false, error: null, refresh: () => {}, source: 'gateway',
  }),
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

let shareSpy: jest.SpyInstance;
let alertSpy: jest.SpyInstance;

function menuMock() {
  return jest.requireMock('../../../src/components/map/MapLongPressMenu') as {
    __holder: {
      onSelect?: (a: string, t: unknown) => void;
      onClose?: () => void;
      context?: LongPressContext;
      visible?: boolean;
      target?: LongPressTarget | null;
      anchor?: { x: number; y: number } | null;
    };
  };
}

function mapMock() {
  return jest.requireMock('../../../src/components/discovery/DiscoveryMapView') as {
    __holder: { renders: number;
      onCameraChange?: (c: unknown) => void;
      onLongPressMap?: (p: {
        lat: number;
        lng: number;
        screenX?: number;
        screenY?: number;
      }) => void;
      externalCameraRef?: { current: unknown };
    };
  };
}

function pulseMock() {
  return jest.requireMock('../../../src/components/map/LivePulseCard') as {
    __holder: { onDeepLink?: (d: unknown) => void };
  };
}

function locateMock() {
  return jest.requireMock('../../../src/services/locateFriends') as {
    startLocateFriendsSession: jest.Mock;
    publishManualCheckpoint: jest.Mock;
    sharePermittedLocation: jest.Mock;
  };
}

function pushMock() {
  return (jest.requireMock('expo-router') as { router: { push: jest.Mock } }).router.push;
}

/** Mount the screen and hand back the menu's `onSelect`. */
async function mountAndGetSelect() {
  await render(<FullScreenMapScreen />);
  await waitFor(() => expect(screen.getByTestId('map-long-press-menu')).toBeTruthy());
  return menuMock().__holder.onSelect!;
}

async function select(action: MapAction, target: LongPressTarget) {
  const onSelect = await mountAndGetSelect();
  await act(async () => { onSelect(action, target); });
}

/**
 * Enter §12 and start a session, so the checkpoint row has a group to drop
 * into. This is the same path the user takes: a Live Pulse deep link into
 * LOCATE_FRIENDS, then the start chip the mode renders.
 */
async function startGroupSession() {
  await render(<FullScreenMapScreen />);
  await waitFor(() => expect(screen.getByTestId('live-pulse-card')).toBeTruthy());
  await act(async () => { pulseMock().__holder.onDeepLink!({ mode: 'LOCATE_FRIENDS' }); });

  // §12: the duration is CHOSEN, then Start opens the session. The default
  // selection is two hours, so pressing Start straight away starts a 2h session.
  const chip = await screen.findByLabelText('Start locating friends');
  await act(async () => { await fireEvent.press(chip); });
  await waitFor(() => expect(locateMock().startLocateFriendsSession).toHaveBeenCalled());
  return menuMock().__holder.onSelect!;
}

beforeEach(() => {
  // A fresh owner binding per test, then the SessionContext viewer signed in as
  // an observed SDK session (the stub's INITIAL_SESSION replays it on bind).
  _resetMapTelemetryForTests();
  (supabase.auth as unknown as { currentSession: unknown }).currentSession =
    seedObservedOwnerSession('viewer-1', 'long-press-session');
  shareSpy = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' } as never);
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  locateMock().startLocateFriendsSession.mockClear();
  locateMock().publishManualCheckpoint.mockClear();
  locateMock().sharePermittedLocation.mockClear();
  pushMock().mockClear();
});

afterEach(() => {
  shareSpy.mockRestore();
  alertSpy.mockRestore();
  disposeObservedOwnerSession();
  (supabase.auth as unknown as { currentSession: unknown }).currentSession = null;
});

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('§25 long-press — the gesture that opens the menu', () => {
  /** Long-press the map at a point, the way DiscoveryMapView reports one. */
  async function pressAt(lat: number, lng: number, screenX = 180, screenY = 402) {
    await render(<FullScreenMapScreen />);
    await waitFor(() => expect(mapMock().__holder.onLongPressMap).toBeDefined());
    await act(async () => {
      mapMock().__holder.onLongPressMap!({ lat, lng, screenX, screenY });
    });
  }

  it('is closed until something presses the map', async () => {
    await render(<FullScreenMapScreen />);
    await waitFor(() => expect(screen.getByTestId('map-long-press-menu')).toBeTruthy());
    // The defect this whole file exists for: before the gesture was wired the
    // menu could never leave this state, whatever the user did.
    expect(menuMock().__holder.visible).toBe(false);
    expect(menuMock().__holder.target).toBeNull();
  });

  it('opens on a press over empty map, with that exact coordinate', async () => {
    await pressAt(14.7, 121.1);
    expect(menuMock().__holder.visible).toBe(true);
    const target = menuMock().__holder.target;
    expect(target?.kind).toBe('coordinate');
    if (target?.kind !== 'coordinate') return;
    expect(target.lat).toBeCloseTo(14.7, 6);
    expect(target.lng).toBeCloseTo(121.1, 6);
  });

  it('anchors the menu at the press so it opens under the finger', async () => {
    await pressAt(14.7, 121.1, 88, 640);
    expect(menuMock().__holder.anchor).toEqual({ x: 88, y: 640 });
  });

  it('gives the menu no point when it was opened by an action and not by a finger, so it is centred', async () => {
    await render(<FullScreenMapScreen />);
    await waitFor(() => expect(mapMock().__holder.onLongPressMap).toBeDefined());
    await act(async () => { mapMock().__holder.onLongPressMap!({ lat: 14.7, lng: 121.1 }); });
    expect(menuMock().__holder.visible).toBe(true);
    expect(menuMock().__holder.anchor).toBeNull();
  });

  it('opens on the OBJECT when the press lands on a drawn marker', async () => {
    // EVENT is at exactly this point, so this is a hit at any zoom — what is
    // under a press is decided by pressTarget.ts, which has its own suite for
    // the radius.
    await pressAt(14.5, 120.9);
    const target = menuMock().__holder.target;
    expect(target?.kind).toBe('object');
    if (target?.kind !== 'object') return;
    expect(target.object.id).toBe('event:e1');
  });

  it('opens for the middle of the map from the orientation button too, for whoever cannot press long on an empty spot', async () => {
    await render(<FullScreenMapScreen />);
    await waitFor(() => expect(mapMock().__holder.onCameraChange).toBeDefined());
    const button = () => screen.getByLabelText('Reset orientation to north');
    await act(async () => { mapMock().__holder.onCameraChange!({ zoom: 14, center: { lat: 14.7, lng: 121.1 } }); });
    await waitFor(() => expect(button().props.accessibilityActions).toEqual([{ name: 'longpress', label: 'Actions for the middle of the map' }]));
    await fireEvent(button(), 'accessibilityAction', { nativeEvent: { actionName: 'longpress' } });
    expect(menuMock().__holder.visible).toBe(true);
    expect(menuMock().__holder.anchor).toBeNull();
    expect(menuMock().__holder.target).toMatchObject({ kind: 'coordinate', lat: 14.7, lng: 121.1 });
  });

  it('closes again when the menu asks to close', async () => {
    await pressAt(14.7, 121.1);
    expect(menuMock().__holder.visible).toBe(true);
    await act(async () => { menuMock().__holder.onClose!(); });
    expect(menuMock().__holder.visible).toBe(false);
  });

  it('closes when a row is selected, so the menu cannot outlive its target', async () => {
    await pressAt(14.5, 120.9);
    await act(async () => { menuMock().__holder.onSelect!('save', OBJECT_TARGET); });
    expect(menuMock().__holder.visible).toBe(false);
  });
});

describe('§25 long-press — ask Compass about here', () => {
  const askNow = () => (jest.requireMock('../../../src/components/map/AskCompassBar') as { __holder: { askNow?: number } }).__holder.askNow ?? 0;
  it('opens the question field over the pressed point, and looks nothing up elsewhere', async () => {
    mockBarOn = true;
    const lookUp = jest.spyOn(globalThis, 'fetch');
    await render(<FullScreenMapScreen />);
    await waitFor(() => expect(mapMock().__holder.onLongPressMap).toBeDefined());
    const easeTo = jest.fn();
    mapMock().__holder.externalCameraRef!.current = { easeTo };
    await act(async () => { mapMock().__holder.onLongPressMap!({ lat: 14.7, lng: 121.1, screenX: 180, screenY: 402 }); });
    const before = askNow();
    await act(async () => { menuMock().__holder.onSelect!('ask_compass', menuMock().__holder.target!); });
    expect(askNow()).toBe(before + 1);
    expect(easeTo).toHaveBeenCalledWith(expect.objectContaining({ center: [121.1, 14.7] }));
    expect(lookUp.mock.calls.filter(([url]) => String(url).includes('nominatim'))).toEqual([]);
    lookUp.mockRestore(); mockBarOn = false;
  });
});

describe('§25 long-press — save', () => {
  it('opens the wishlist picker with the pressed object as its subject', async () => {
    await select('save', OBJECT_TARGET);
    await waitFor(() => expect(screen.getByTestId('wishlist-picker')).toBeTruthy());
    const payload = JSON.parse(screen.getByTestId('wishlist-payload').props.children);
    // The bare row id, as MapEntityActionRow and the rail both build it.
    expect(payload.id).toBe('e1');
    expect(payload.name).toBe('Rooftop set');
  });

  it('stays closed until a row is pressed', async () => {
    await mountAndGetSelect();
    expect(screen.queryByTestId('wishlist-picker')).toBeNull();
  });
});

describe('§25 long-press — add to trip', () => {
  it('hands off to the object own detail surface, where the plan picker lives', async () => {
    await select('add_to_trip', OBJECT_TARGET);
    expect(pushMock()).toHaveBeenCalledWith('/event/e1');
  });
});

describe('§25 long-press — share permitted location', () => {
  it('with no live session there is no channel, so nothing is shared', async () => {
    // `select` mounts fresh with no session started, so shareChannelSessionId is
    // null: the row is disabled and, even if selected, the screen opens nothing.
    await select('share', OBJECT_TARGET);
    expect(locateMock().sharePermittedLocation).not.toHaveBeenCalled();
    expect(shareSpy).not.toHaveBeenCalled();
    expect(pushMock()).not.toHaveBeenCalled();
  });

  it('opens a bounded share on the live session — never §8’s permanent link', async () => {
    const onSelect = await startGroupSession();
    await act(async () => { onSelect('share', COORD_TARGET); });
    await waitFor(() => expect(locateMock().sharePermittedLocation).toHaveBeenCalled());
    const arg = locateMock().sharePermittedLocation.mock.calls[0][0];
    // The bounded, expiring, revocable channel is the live §12 session.
    expect(arg.sessionId).toBe('session-1');
    expect(arg.point).toEqual({ lat: 14.55, lng: 120.95 });
    expect(arg.bound.privacyClass).toBeTruthy();
    // §37: the permanent-link share and any route push are never reached.
    expect(shareSpy).not.toHaveBeenCalled();
    expect(pushMock()).not.toHaveBeenCalled();
  });
});

describe('§12 — the session lifetime is chosen, not baked in', () => {
  it('starts with the default 2h when Start is pressed straight away', async () => {
    await render(<FullScreenMapScreen />);
    await waitFor(() => expect(screen.getByTestId('live-pulse-card')).toBeTruthy());
    await act(async () => { pulseMock().__holder.onDeepLink!({ mode: 'LOCATE_FRIENDS' }); });
    const start = await screen.findByLabelText('Start locating friends');
    await act(async () => { await fireEvent.press(start); });
    await waitFor(() => expect(locateMock().startLocateFriendsSession).toHaveBeenCalled());
    expect(locateMock().startLocateFriendsSession).toHaveBeenCalledWith(
      expect.objectContaining({ ttlMinutes: 120 }),
    );
  });

  it('carries the CHOSEN duration to the API, not a frozen constant', async () => {
    await render(<FullScreenMapScreen />);
    await waitFor(() => expect(screen.getByTestId('live-pulse-card')).toBeTruthy());
    await act(async () => { pulseMock().__holder.onDeepLink!({ mode: 'LOCATE_FRIENDS' }); });
    // Pick the 12h ceiling, then Start.
    const twelve = await screen.findByLabelText(
      'Locate my friends for twelve hours, the maximum',
    );
    await act(async () => { await fireEvent.press(twelve); });
    const start = await screen.findByLabelText('Start locating friends');
    await act(async () => { await fireEvent.press(start); });
    await waitFor(() => expect(locateMock().startLocateFriendsSession).toHaveBeenCalled());
    expect(locateMock().startLocateFriendsSession).toHaveBeenCalledWith(
      expect.objectContaining({ ttlMinutes: 720 }),
    );
  });
});

describe('§25 long-press — create checkpoint', () => {
  it('has no group scope to offer until a session is live', async () => {
    await render(<FullScreenMapScreen />);
    await waitFor(() => expect(screen.getByTestId('map-long-press-menu')).toBeTruthy());
    // The menu turns this into "Join a group or event map to drop a checkpoint"
    // rather than an enabled row, which is the honest state with no session.
    expect(menuMock().__holder.context?.checkpointScopeId).toBeNull();
  });

  it('names the live session as the scope once one is started', async () => {
    await startGroupSession();
    await waitFor(() =>
      expect(menuMock().__holder.context?.checkpointScopeId).toBe('session-1'),
    );
  });

  it('publishes the pressed spot name into that session', async () => {
    const onSelect = await startGroupSession();
    await act(async () => { onSelect('create_checkpoint', OBJECT_TARGET); });
    await waitFor(() => expect(locateMock().publishManualCheckpoint).toHaveBeenCalled());
    expect(locateMock().publishManualCheckpoint).toHaveBeenCalledWith({
      sessionId: 'session-1',
      // The name the menu showed in its own header, so the group reads the
      // same words the user pressed.
      label: 'Rooftop set',
    });
  });

  it('carries the coarsened label for a press on bare map, and no coordinate', async () => {
    const onSelect = await startGroupSession();
    await act(async () => { onSelect('create_checkpoint', COORD_TARGET); });
    await waitFor(() => expect(locateMock().publishManualCheckpoint).toHaveBeenCalled());
    const arg = locateMock().publishManualCheckpoint.mock.calls[0][0];
    expect(arg.sessionId).toBe('session-1');
    expect(arg.label).toMatch(/^Near /);
    // A checkpoint is a declaration, not a fix: the pressed point never travels
    // as this device's position.
    expect(arg).not.toHaveProperty('position');
  });

  it('says so when the group never received it', async () => {
    locateMock().publishManualCheckpoint.mockResolvedValueOnce({
      ok: true,
      data: { enabled: true, stored: false },
    });
    const onSelect = await startGroupSession();
    await act(async () => { onSelect('create_checkpoint', OBJECT_TARGET); });
    await waitFor(() => expect(alertSpy).toHaveBeenCalled());
    expect(String(alertSpy.mock.calls[0][0])).toMatch(/could not/i);
  });
});

describe('§25 long-press — where a safety notice stands', () => {
  afterEach(() => { mockObjects = [EVENT]; mockEntities = mapObjectsToEntities(mockObjects); });

  // The chip leaves the event, and the shield is what the map draws there.
  it('opens on the notice under a chip too, and not on the event that gave way to it', async () => {
    mockObjects = [EVENT, safetyNoticeObject({ geometry: EVENT.geometry })];
    mockEntities = mapObjectsToEntities(mockObjects);
    await render(<FullScreenMapScreen />);
    await act(async () => { fireEvent.press(screen.getByRole('button', { name: /^Events(,|$)/ })); });
    await act(async () => { mapMock().__holder.onLongPressMap!({ lat: 14.5, lng: 120.9, screenX: 180, screenY: 402 }); });
    expect(menuMock().__holder.visible).toBe(true);
    expect(menuMock().__holder.target).toMatchObject({ kind: 'object', object: { id: safetyNoticeObject().id } });
  });

  // The middle one overlaps both of its neighbours and is not drawn: a press there opens the nearer one that is.
  it('opens on the one of the drawn notices that is pressed, under a chip too', async () => {
    const right = (px: number) => ({ geometry: point(14.5, 120.9 + (px * 360) / (512 * 2 ** 16)) });
    mockObjects = [safetyNoticeObject({ id: 'safety:z', ...right(0) }), safetyNoticeObject({ id: 'safety:right', ...right(20) }), safetyNoticeObject({ id: 'safety:left', ...right(-40) })];
    mockEntities = mapObjectsToEntities(mockObjects);
    await render(<FullScreenMapScreen />);
    await act(async () => { fireEvent.press(screen.getByRole('button', { name: /^Events(,|$)/ })); });
    await act(async () => { mapMock().__holder.onCameraChange!({ zoom: 16, center: { lat: 14.5, lng: 120.9 } }); });
    for (const o of mockObjects) {
      const [lng, lat] = (o.geometry as { coordinates: [number, number] }).coordinates;
      await act(async () => { mapMock().__holder.onLongPressMap!({ lat, lng, screenX: 180, screenY: 402 }); });
      expect(menuMock().__holder.target).toMatchObject({ kind: 'object', object: { id: o.id === 'safety:z' ? 'safety:right' : o.id } });
    }
  });
});

// Compass may not vouch for what it recommends: its pick says that nothing is to be contributed to it. The pin carries the
// plain result, and the server names an event `x` where the pick is `event:x`, but a place `place:x` in both.
describe('§25 long-press — on a result of Compass', () => {
  afterEach(() => { mockBarOn = false; });

  it.each(['x', 'place:x'])('hands over the pick and not the plain result %s', async (id) => {
    mockBarOn = true;
    const found = (name: string, dx: number): MapObject => ({ ...EVENT, id: name, kind: name.startsWith('place') ? 'place' : 'event', geometry: point(14.5, 120.9 + dx) });
    await render(<FullScreenMapScreen />);
    const bar = (jest.requireMock('../../../src/components/map/AskCompassBar') as { __holder: { onResults: (e: unknown[], q: string) => void } }).__holder;
    const lookUp = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => [] } as never);
    await act(async () => { bar.onResults(mapObjectsToEntities([found(id, 0), found('y', 1), found('z', 2)]), 'music'); });
    await act(async () => { mapMock().__holder.onLongPressMap!({ lat: 14.5, lng: 120.9, screenX: 180, screenY: 402 }); });
    expect(menuMock().__holder.target).toMatchObject({ kind: 'object', object: { id: id === 'x' ? 'event:x' : id, payload: { compassPick: true } } });
    lookUp.mockRestore();
  });

  it('offers on a result after the picks what a pick offers, and leaves every other pin as it is', async () => {
    const own = { actions: ['view', 'report'] as NonNullable<MapObject['interaction']>['actions'], contributable: true };
    mockObjects = [{ ...EVENT, interaction: own }]; mockEntities = mapObjectsToEntities(mockObjects);
    mockBarOn = true;
    await render(<FullScreenMapScreen />);
    const press = async (lng: number) => { await act(async () => { mapMock().__holder.onLongPressMap!({ lat: 14.5, lng, screenX: 180, screenY: 402 }); }); return menuMock().__holder.target as { object: MapObject }; };
    expect((await press(120.9)).object.interaction).toEqual(own);
    const bar = (jest.requireMock('../../../src/components/map/AskCompassBar') as { __holder: { onResults: (e: unknown[], q: string) => void } }).__holder;
    const lookUp = jest.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true, status: 200, json: async () => [] } as never);
    await act(async () => { bar.onResults(mapObjectsToEntities(['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({ ...EVENT, id, title: id, geometry: point(14.5, 121.9 + i) }))), 'music'); });
    const [pick, later] = [(await press(121.9)).object, (await press(126.9)).object];
    expect([pick.payload, later.id, later.payload]).toEqual([expect.objectContaining({ compassPick: true }), 'f', EVENT.payload]);
    expect(later.interaction).toMatchObject({ actions: pick.interaction!.actions, contributable: false });
    lookUp.mockRestore();
    mockObjects = [EVENT]; mockEntities = mapObjectsToEntities(mockObjects);
  });
});

describe('"Show me something else"', () => {
  afterEach(() => { mockBarOn = false; });

  it('makes the next results the picks, and the first ones are plain results again', async () => {
    mockBarOn = true;
    await render(<FullScreenMapScreen />);
    const bar = (jest.requireMock('../../../src/components/map/AskCompassBar') as { __holder: { onResults: (e: unknown[], q: string, answer: object) => void } }).__holder;
    const found = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id, i) => ({ ...EVENT, id, title: id, geometry: point(14.5, 121.9 + i) }));
    await act(async () => { bar.onResults(mapObjectsToEntities(found), 'music', { kinds: [], neverOnMap: [], city: 'Manila', cityNamed: false, unknownPlace: null, onlyUnknownWords: false, mayChooseCity: true, everyWord: true, withoutPlace: 0 }); });
    const isPick = async (lng: number) => {
      await act(async () => { mapMock().__holder.onLongPressMap!({ lat: 14.5, lng, screenX: 180, screenY: 402 }); });
      return ((menuMock().__holder.target as { object: MapObject }).object.payload as { compassPick?: boolean } | undefined)?.compassPick === true;
    };
    expect([await isPick(121.9), await isPick(126.9)]).toEqual([true, false]);
    await fireEvent.press(screen.getByText('Show me something else'));
    expect([await isPick(121.9), await isPick(126.9)]).toEqual([false, true]);
  });
});

describe('§25 long-press — beside a bubble of Buddies', () => {
  afterEach(() => { mockObjects = [EVENT]; mockEntities = mapObjectsToEntities(mockObjects); });

  // The bubble stands in the middle of them, so the one that meets apart has no pin where it meets.
  it('opens on the pressed point, and on a Buddy that stands alone', async () => {
    const pixel = 360 / (512 * 2 ** 14), corner = Math.floor(120.9 / (60 * pixel)) * 60 * pixel; // a bubble gathers one cell of 60 pixels
    const right = (px: number) => corner + (5 + px) * pixel;
    const buddy = (i: number, px: number) => buddyObject({ id: `b${i}`, meetupBaseLat: 14.5, meetupBaseLng: right(px) } as never);
    mockObjects = [buddy(1, 0), buddy(2, 0), buddy(3, 0), buddy(4, 0), buddy(5, 45), buddy(6, 200)];
    expect(buddyBubbles(mockObjects, 14).size).toBe(5);
    mockEntities = mapObjectsToEntities(mockObjects);
    await render(<FullScreenMapScreen />);
    await act(async () => { mapMock().__holder.onCameraChange!({ zoom: 14, center: { lat: 14.5, lng: 120.9 } }); });
    const press = async (px: number) => { await act(async () => { mapMock().__holder.onLongPressMap!({ lat: 14.5, lng: right(px), screenX: 180, screenY: 402 }); }); return menuMock().__holder.target; };
    expect(await press(200)).toMatchObject({ kind: 'object', object: { id: mockObjects[5].id } });
    expect(await press(50)).toMatchObject({ kind: 'coordinate' });
  });
});

describe('the step that resolves overlapping pins', () => {
  // The handler depends on its result, so it is a new one whenever the step has run.
  it('does not run again when nothing has changed', async () => {
    const view = await render(<FullScreenMapScreen />);
    await act(async () => {});
    const before = mapMock().__holder.onLongPressMap;
    const renders = mapMock().__holder.renders;
    await view.rerender(<FullScreenMapScreen />);
    expect(mapMock().__holder.renders).toBeGreaterThan(renders);
    expect(mapMock().__holder.onLongPressMap).toBe(before);
  });
});
