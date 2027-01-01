// NOTE: this screen fixture is mounted without a navigator; focus is stable here.
jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => true }));
/**
 * The full map names, and asks with, only the city that it shows.
 *
 * A chosen city used to stay in the header wherever the map went afterwards, also when the map had never gone there, and
 * everything that asks by city kept the city of the link. The real screen, header and map view run here. Stand-ins: the
 * native map, the place of the traveler, and the parts that ask, which only say what they were given.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';
import { mapObjectsToEntities, type MapEntity } from '../../../src/types/mapTypes.ts';
import { point, type MapObject } from '../../../src/types/mapObjects.ts';
import * as mapCommands from '../../../src/services/mapCompassCommands.ts';
import FullScreenMapScreen from '../index.tsx';

const MANILA = { lat: 14.6, lng: 120.98 };
const BANGKOK = { lat: 13.75, lng: 100.5 };
const TOKYO = { lat: 35.68, lng: 139.76 };

const mockEaseTo = jest.fn();
const mockMap: { settled?: (e: unknown) => void } = {};
// NOTE: intentionally exhaustive — MapLibre's native modules are unavailable under jest.
jest.mock('@maplibre/maplibre-react-native', () => {
  const RN = jest.requireActual('react-native');
  const R = jest.requireActual('react');
  const Pass = ({ children }: { children?: React.ReactNode }) => <RN.View>{children}</RN.View>;
  return {
    Map: (props: { children?: React.ReactNode; onRegionDidChange?: (e: unknown) => void }) => {
      mockMap.settled = props.onRegionDidChange;
      return <RN.View testID="map">{props.children}</RN.View>;
    },
    Camera: ({ ref }: { ref?: React.Ref<unknown> }) => { R.useImperativeHandle(ref, () => ({ easeTo: mockEaseTo, fitBounds: jest.fn(), zoomTo: jest.fn() }), []); return null; },
    Marker: Pass, GeoJSONSource: Pass, Layer: () => null,
  };
});

const mockParams: { current: Record<string, string> } = { current: {} };
jest.mock('expo-router', () => {
  const React = require('react');
  return {
    router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), navigate: jest.fn(), dismiss: jest.fn(), canGoBack: () => true },
    useRouter: () => ({ push: jest.fn(), back: jest.fn() }),
    useLocalSearchParams: () => mockParams.current,
    usePathname: () => '/',
    useSegments: () => [],
    useFocusEffect: (cb: () => (() => void) | void) => {
      React.useEffect(() => {
        const cleanup = cb();
        return typeof cleanup === 'function' ? cleanup : undefined;
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
    },
    useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn(), setOptions: jest.fn(), addListener: () => () => {} }),
    Link: ({ children }: { children: React.ReactNode }) => children as any,
    Redirect: () => null,
    Stack: { Screen: () => null },
    Tabs: { Screen: () => null },
  };
});
// NOTE: intentional stub — not under test here.
jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }),
}));
// NOTE: intentional stub — network service, not under test here.
jest.mock('../../../src/services/passportStamps', () => ({
  getPassportMap: jest.fn().mockResolvedValue({ ok: false }),
  _setTestAuthToken: jest.fn(),
}));
// NOTE: intentional stub — network service, not under test here.
jest.mock('../../../src/services/discovery', () => ({ getDiscoveryPlaces: jest.fn().mockResolvedValue({ ok: false }) }));
// NOTE: intentional stub — network service, not under test here.
jest.mock('../../../src/services/livePulse', () => ({ getLivePulseItems: jest.fn().mockResolvedValue({ ok: true, items: [] }) }));

const mockWhere: { at: { lat: number; lng: number } | null; city: string | null; /** What it is when it is no fresh fix. */ source?: string } = { at: null, city: null };
// NOTE: intentional stub — where the traveler is: a position that is known, or none yet although it may be asked for.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    locationState: { coords: mockWhere.at, place: null, permissionStatus: 'granted', source: mockWhere.source ?? (mockWhere.at ? 'gps' : null) },
    resolvedLocation: { place: mockWhere.city ? { city: mockWhere.city } : null, coords: mockWhere.at, source: mockWhere.source ?? (mockWhere.at ? 'gps' : null), freshness: null },
    requireLocation: async () => {}, requestLocation: async () => {}, refreshLocation: async () => {},
  }),
}));
// NOTE: intentional stub — sheet reads AsyncStorage at import; not under test.
jest.mock('../../../src/components/map/MapFilterSheet', () => ({
  MapFilterSheet: () => null,
  loadEnabledLayers: jest.fn().mockResolvedValue(['events', 'gems']),
}));
// NOTE: intentional stub — sheet reads AsyncStorage at import; not under test.
jest.mock('../../../src/components/map/LayersSheet', () => ({ LayersSheet: () => null, loadLayerPreferences: async () => ({}) }));
jest.mock('../../../src/context/FeatureFlagsContext', () => ({
  ...jest.requireActual('../../../src/context/FeatureFlagsContext'),
  useFeatureFlags: () => ({ isEnabled: (flag: string) => flag === 'map_search_enabled', flags: { map_search_enabled: true }, loading: false, error: null, refresh: () => {} }),
}));
// NOTE: intentional stub — sheet not under test here.
jest.mock('../../../src/components/map/LivePlaceSheet', () => ({ LivePlaceSheet: () => null }));
// NOTE: intentional stub — sheet not under test here.
jest.mock('../../../src/components/map/MapContributionSheet', () => ({ MapContributionSheet: () => null }));
// NOTE: intentional stub — sheet not under test here.
jest.mock('../../../src/components/ReportSheet', () => ({ ReportSheet: () => null }));
// NOTE: intentional stub — a static data table; not under test here.
jest.mock('../../../src/lib/countryCentroids', () => ({ COUNTRY_CENTROIDS: {} }));
// NOTE: intentional stub — picker not under test here.
jest.mock('../../../src/components/discovery/TripWishlistPicker', () => ({ TripWishlistPicker: () => null }));
// NOTE: intentionally exhaustive — both pull Supabase, and nobody else is on this map.
jest.mock('../../../src/hooks/useMapTravelers', () => ({ useMapTravelers: () => ({ travelers: [], loading: false }) }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/discovery/TravelerPreviewCard', () => ({ TravelerPreviewCard: () => null }));

type Asked = { city: string | null; cityUnknown?: boolean };
type Pick = (place: object, view: object | null) => void;
const mockBar: { props?: Asked & { onAsk?: () => void; onResults: (found: object[], query: string, answer?: object) => void } } = {};
// NOTE: intentional stub — only says which city it would ask with, and hands the page an answer.
jest.mock('../../../src/components/map/AskCompassBar', () => ({ AskCompassBar: (props: typeof mockBar.props) => { mockBar.props = props; return null; } }));
const mockSearch: { props?: Asked & { lat: number | null; lng: number | null; onSelect: (result: object, frame: object) => void } } = {};
jest.mock('../../../src/components/map/MapSearchSheet', () => ({
  ...jest.requireActual('../../../src/components/map/MapSearchSheet'),
  MapSearchSheet: (props: typeof mockSearch.props) => { mockSearch.props = props; return null; },
}));
const mockPicker: { props?: { onPick: Pick } } = {};
// NOTE: intentional stub — the picker asks its providers; the page is only told the choice.
jest.mock('../../../src/components/map/MapCityPicker', () => ({ MapCityPicker: (props: { onPick: Pick }) => { mockPicker.props = props; return null; } }));
type Card = { noAnswer?: { title: string; onBack: () => void }; entities?: MapEntity[]; activeIndex?: number; onMapRetry?: () => void; mapPartlyRead?: boolean; onIndexChange?: (index: number) => void };
const mockCard: { props?: Card } = {};
// NOTE: intentional stub — only says what the card of nearby places was given.
jest.mock('../../../src/components/map/MapCarousel', () => {
  const R = require('react');
  return { MapCarousel: R.forwardRef((props: Card, ref: React.Ref<unknown>) => {
    mockCard.props = props;
    R.useImperativeHandle(ref, () => ({ scrollToIndex: () => {} }));
    return null;
  }) };
});
const mockRead: { props?: Asked & { camera: object | null }; error: string | null; unread: string[]; pins: MapEntity[] } = { error: null, unread: [], pins: [] };
// NOTE: exhaustive — the hook is the source of the pins; requireActual would fetch.
jest.mock('../../../src/hooks/useMapEntities', () => ({
  useMapEntities: (props: typeof mockRead.props) => {
    mockRead.props = props;
    return { entities: mockRead.pins, objects: [], liveEnrichment: null, loading: false, error: mockRead.error, unreadLayers: mockRead.unread, refresh: () => {}, source: 'gateway', stage: 'canonical', staleness: null };
  },
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

type Point = { lat: number; lng: number };
/** The map came to rest here. */
const settle = (at: Point, userInteraction = false, zoom = 11) => act(async () => {
  jest.advanceTimersByTime(1000);
  mockMap.settled!({ nativeEvent: { center: [at.lng, at.lat], zoom, bearing: 0, userInteraction } });
});
const bangkok = { type: 'city', name: 'Bangkok', city: 'Bangkok', displayName: 'Bangkok, Thailand' };
const viewOf = (at: Point) => ({ center: [at.lng, at.lat], zoom: 11, duration: 700 });
const pick = (place: object, view: object | null) => act(async () => { mockPicker.props!.onPick(place, view); });
const header = (name: string | null) => (name ? `Current area: ${name}. Change city or area` : 'Choose a city or area');
/** The header and everything that asks by city have the same answer; only a country or a region stands in the header alone. */
const expectArea = (name: string | null, asked = name) => {
  expect(screen.getByLabelText(header(name))).toBeTruthy();
  expect(mockBar.props!.city || null).toBe(asked);
  expect(mockSearch.props!.city ?? null).toBe(asked);
  expect(mockRead.props!.city ?? null).toBe(asked);
};
const search = (at: Point) => act(async () => {
  mockSearch.props!.onSelect({ id: 'p1', type: 'place' }, { kind: 'center', center: at, zoom: 15 });
});
const ask = (query: string) => act(async () => { mockBar.props!.onResults([], query); });
/** The next lookup answers when the test says so. */
const lookup = () => {
  let answer!: (value: unknown) => void;
  mockFetch.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  return (at: Point, addresstype?: string) => act(async () => { answer({ ok: true, json: async () => [{ lat: String(at.lat), lon: String(at.lng), display_name: 'x', addresstype }] }); });
};
/** Where the page sent the map. */
const goes = () => mockEaseTo.mock.calls.map(([to]) => ({ lat: to.center[1], lng: to.center[0] }));
/** The first position of the phone. */
const arrive = async (view: Awaited<ReturnType<typeof render>>) => {
  Object.assign(mockWhere, { at: MANILA, city: 'Manila' });
  await view.rerender(<FullScreenMapScreen />);
};
const mockFetch = jest.fn();
const realFetch = global.fetch;
let say: jest.SpyInstance;

beforeEach(() => {
  jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
  mockParams.current = {};
  Object.assign(mockWhere, { at: null, city: null, source: undefined });
  Object.assign(mockRead, { error: null, unread: [], pins: [] });
  mockEaseTo.mockClear();
  mockFetch.mockReset();
  global.fetch = mockFetch as never;
  say = jest.spyOn(AccessibilityInfo, 'announceForAccessibility').mockImplementation(() => {});
});
afterEach(() => { say.mockRestore(); global.fetch = realFetch; jest.useRealTimers(); });

// ── Tests ─────────────────────────────────────────────────────────────────────

describe('the city in the header is the one on the screen', () => {
  beforeEach(() => { Object.assign(mockWhere, { at: MANILA, city: 'Manila' }); });

  it('everything that asks by city asks for the chosen one, and the search looks around it', async () => {
    await render(<FullScreenMapScreen />);
    expectArea('Manila');
    await pick(bangkok, viewOf(BANGKOK));
    await settle(BANGKOK);
    expectArea('Bangkok');
    expect(mockSearch.props).toMatchObject(BANGKOK);
  });

  it('a chosen city ends when "centre on me" takes the map home', async () => {
    await render(<FullScreenMapScreen />);
    await pick(bangkok, viewOf(BANGKOK));
    await settle(BANGKOK);
    await fireEvent.press(screen.getByLabelText('Recenter map'));
    await settle(MANILA);
    expectArea('Manila');
  });

  it('nothing is named, or asked with, once the map is somewhere else', async () => {
    await render(<FullScreenMapScreen />);
    await settle(TOKYO, true);
    expectArea(null);
  });

  it('is not lost to the spot off Africa that the native map reports while it opens', async () => {
    await render(<FullScreenMapScreen />);
    await settle({ lat: 0, lng: 0 }, false, 0);
    expectArea('Manila');
    expect(mockRead.props!.camera).toMatchObject(MANILA);
  });

  it('stays for a move inside the city', async () => {
    await render(<FullScreenMapScreen />);
    await settle({ lat: 14.7, lng: 121.08 }, true);
    expectArea('Manila');
  });
});

describe('the name that a link gave', () => {
  it('stays near the position of the link, and only there', async () => {
    mockParams.current = { title: 'Bangkok', lat: '13.75', lng: '100.5' };
    await render(<FullScreenMapScreen />);
    await settle({ lat: 13.8, lng: 100.55 }, true);
    expectArea('Bangkok');
    await settle(TOKYO, true);
    expectArea(null);
    await settle(BANGKOK, true);
    expectArea('Bangkok');
  });

  it('without a position belongs to where the map stood before a hand took it away', async () => {
    mockParams.current = { title: 'Rooftop bar', focusId: 'e1' };
    Object.assign(mockWhere, { at: MANILA, city: 'Manila' });
    await render(<FullScreenMapScreen />);
    await settle(BANGKOK); // the map goes to the pin of the link by itself
    expectArea('Rooftop bar', null);
    await settle(TOKYO, true);
    expectArea(null);
  });

  it('of a thing in another city ends with "centre on me", so that the next question is asked here', async () => {
    mockParams.current = { title: 'Ramen Lab', city: 'Tokyo', focusId: 'p1' };
    Object.assign(mockWhere, { at: MANILA, city: 'Manila' });
    await render(<FullScreenMapScreen />);
    await settle(MANILA);
    expectArea('Ramen Lab', 'Tokyo'); // until then it is what the traveler has just opened
    await fireEvent.press(screen.getByLabelText('Recenter map'));
    await settle(MANILA);
    expectArea('Manila');
  });

  it('of a thing in another city ends with the first drag, when its pin was not here', async () => {
    mockParams.current = { title: 'Ramen Lab', city: 'Tokyo', focusId: 'p1' };
    Object.assign(mockWhere, { at: MANILA, city: 'Manila' });
    await render(<FullScreenMapScreen />);
    await settle(MANILA);
    await settle({ lat: MANILA.lat + 0.03, lng: MANILA.lng }, true);
    expectArea('Manila');
  });

  it('does not hold the map back when an answer has the very thing in it', async () => {
    mockParams.current = { title: 'Ramen Lab', city: 'Tokyo', focusId: 'p1' };
    Object.assign(mockWhere, { at: MANILA, city: 'Manila' });
    await render(<FullScreenMapScreen />);
    await settle(MANILA);
    mockEaseTo.mockClear();
    const pin = mapObjectsToEntities([{ id: 'place:p1', kind: 'place', geometry: point(TOKYO.lat, TOKYO.lng), title: 'Ramen Lab', privacyClass: 'place_level', renderingPriority: 50 } as MapObject]);
    await act(async () => { mockBar.props!.onResults(pin, 'ramen', { kinds: [], neverOnMap: [], city: 'Tokyo', cityNamed: false, unknownPlace: null, onlyUnknownWords: false, mayChooseCity: true, everyWord: true, withoutPlace: 0, heldBack: null }); });
    expect(goes()).toEqual([TOKYO]);
  });

  it('of one place or event is no city to ask with, but the city it came with is', async () => {
    mockParams.current = { title: 'Ramen Lab', city: 'Bangkok', focusId: 'p1', lat: '13.75', lng: '100.5' };
    await render(<FullScreenMapScreen />);
    await settle(BANGKOK);
    expectArea('Ramen Lab', 'Bangkok');
  });
});

describe('a choice without a position', () => {
  const typed = { type: 'city', name: 'Bangkokk', city: 'Bangkokk', displayName: 'Bangkokk' };
  const hit = { ok: true, json: async () => [{ lat: '13.75', lon: '100.5', display_name: 'Bangkok' }] };

  it.each([
    ['nothing is found', () => mockFetch.mockResolvedValue({ ok: true, json: async () => [] })],
    ['the service refuses', () => mockFetch.mockResolvedValue({ ok: false, status: 503 })],
    ['the phone is offline', () => mockFetch.mockRejectedValue(new TypeError('Network request failed'))],
  ])('is not named, and says so for a while, when %s', async (_, answer) => {
    answer();
    Object.assign(mockWhere, { at: MANILA, city: 'Manila' });
    await render(<FullScreenMapScreen />);
    await pick(typed, null);
    expectArea('Manila');
    expect(screen.getByText('Could not find “Bangkokk”.')).toBeTruthy();
    expect(say).toHaveBeenCalledWith('Could not find “Bangkokk”.');
    await act(async () => { jest.advanceTimersByTime(8000); });
    expect(screen.queryByText('Could not find “Bangkokk”.')).toBeNull();
  });

  it('is named once the map went there', async () => {
    mockFetch.mockResolvedValue(hit);
    await render(<FullScreenMapScreen />);
    await pick(typed, null);
    expect(mockEaseTo).toHaveBeenCalledWith(viewOf(BANGKOK));
    await settle(BANGKOK);
    expectArea('Bangkokk');
    expect(screen.queryByTestId('map-city-not-found')).toBeNull();
  });

  it('does not take the map from a city that was chosen after it', async () => {
    let answer!: (value: unknown) => void;
    mockFetch.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    await render(<FullScreenMapScreen />);
    await pick(typed, null);
    await pick({ ...bangkok, name: 'Tokyo', city: 'Tokyo' }, viewOf(TOKYO));
    await act(async () => { answer(hit); });
    expect(mockEaseTo.mock.calls).toEqual([[viewOf(TOKYO)]]);
    await settle(TOKYO);
    expectArea('Tokyo');
  });
});

describe('the position of the phone comes after a choice on the world map', () => {
  const lookedUp = { ...bangkok, displayName: 'Bangkok' };

  it('does not take the map from the city, on its way there', async () => {
    const view = await render(<FullScreenMapScreen />);
    await pick(bangkok, viewOf(BANGKOK));
    await arrive(view);
    expect(mockEaseTo.mock.calls).toEqual([[viewOf(BANGKOK)]]);
    expect(mockRead.props!.camera).toBeNull(); // the map did not open there, and has not arrived anywhere yet
    await settle(BANGKOK);
    expectArea('Bangkok');
  });

  it('waits for a city that is being looked up, and has its turn when that one is not found', async () => {
    let answer!: (value: unknown) => void;
    mockFetch.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const view = await render(<FullScreenMapScreen />);
    await pick(lookedUp, null);
    await arrive(view);
    expect(mockEaseTo).not.toHaveBeenCalled();
    await act(async () => { answer({ ok: true, json: async () => [] }); });
    expect(mockEaseTo.mock.calls).toEqual([[{ center: [MANILA.lng, MANILA.lat], zoom: 11, duration: 600 }]]);
  });

  it('leaves the map, its header and its pins with the city it has reached', async () => {
    const view = await render(<FullScreenMapScreen />);
    await pick(bangkok, viewOf(BANGKOK));
    await settle(BANGKOK);
    await arrive(view);
    expectArea('Bangkok');
    expect(mockRead.props!.camera).toMatchObject(BANGKOK);
  });
});

const BOTH_BUTTONS = ['Recenter map', 'Center map on my location'];

describe('a country or a region that is chosen', () => {
  const PHILIPPINES = { lat: 12.75, lng: 122.73 };
  const CEBU = { lat: 10.3, lng: 123.9 };
  const philippines = { type: 'country', name: 'Philippines', city: null, displayName: 'Philippines' };
  const choosePhilippines = async () => {
    await pick(philippines, { ...viewOf(PHILIPPINES), zoom: 4 });
    await settle(PHILIPPINES, false, 4);
  };
  beforeEach(() => { Object.assign(mockWhere, { at: MANILA, city: 'Manila' }); });

  it('stands in the header while the map shows it, and is not asked with as a city', async () => {
    await render(<FullScreenMapScreen />);
    await choosePhilippines();
    expectArea('Philippines', null);
  });

  it.each(BOTH_BUTTONS)('ends with "%s"', async (button) => {
    await render(<FullScreenMapScreen />);
    await choosePhilippines();
    await fireEvent.press(screen.getByLabelText(button));
    await settle(MANILA, false, 14);
    expectArea('Manila');
    await settle(PHILIPPINES, true, 4);
    expectArea(null);
  });

  it.each([
    ['a search result', () => search(CEBU)],
    ['an answer of Compass', async () => { const answer = lookup(); await ask('Cebu'); await answer(CEBU); }],
  ])('ends with %s', async (_, go) => {
    await render(<FullScreenMapScreen />);
    await choosePhilippines();
    await go();
    await settle(CEBU);
    expectArea(null);
    await settle(PHILIPPINES, true, 4);
    expectArea(null);
  });

  it('is not named for a neighbour that the map shows from close by', async () => {
    const SINGAPORE = { lat: 1.35, lng: 103.82 };
    await render(<FullScreenMapScreen />);
    await pick({ ...philippines, name: 'Singapore', city: 'Singapore', displayName: 'Singapore' }, viewOf(SINGAPORE));
    await settle(SINGAPORE);
    expectArea('Singapore', null);
    await settle({ lat: 3.14, lng: 101.69 }, true); // Kuala Lumpur
    expectArea(null);
  });

  it('is known as one, too, when somebody only typed it', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => [{ lat: '12.75', lon: '122.73', display_name: 'Philippines', addresstype: 'country' }] });
    await render(<FullScreenMapScreen />);
    await pick({ type: 'city', name: 'Pilipinas', city: 'Pilipinas', displayName: 'Pilipinas' }, null);
    expect(mockEaseTo).toHaveBeenCalledWith({ ...viewOf(PHILIPPINES), zoom: 4 });
    await settle(PHILIPPINES, false, 4);
    expectArea('Pilipinas', null);
  });

  it('the same for a region', async () => {
    await render(<FullScreenMapScreen />);
    await pick({ ...philippines, type: 'region', name: 'Central Visayas' }, viewOf(CEBU));
    await settle(CEBU);
    expectArea('Central Visayas', null);
    await settle({ lat: 11.3, lng: 123.9 }, true);
    expectArea(null);
  });
});

describe('a move that the traveler asks for ends what they asked for before', () => {
  const typed = { type: 'city', name: 'Bangkokk', city: 'Bangkokk', displayName: 'Bangkokk' };
  const tokyo = { ...typed, name: 'Tokyo', city: 'Tokyo' };

  it.each(BOTH_BUTTONS)('"%s" leaves the place of a link that had no position', async (button) => {
    mockParams.current = { title: 'Rooftop bar', focusId: 'e1' };
    Object.assign(mockWhere, { at: MANILA, city: 'Manila' });
    await render(<FullScreenMapScreen />);
    await settle(BANGKOK);
    await fireEvent.press(screen.getByLabelText(button));
    await settle(MANILA);
    expectArea('Manila');
  });

  it.each(BOTH_BUTTONS)('"%s" calls off a city that is still being looked up', async (button) => {
    Object.assign(mockWhere, { at: MANILA, city: 'Manila' });
    await render(<FullScreenMapScreen />);
    const answer = lookup();
    await pick(typed, null);
    await fireEvent.press(screen.getByLabelText(button));
    await answer(BANGKOK);
    expect(goes()).toEqual([MANILA]);
    await settle(MANILA);
    expectArea('Manila');
    expect(screen.queryByTestId('map-city-not-found')).toBeNull();
  });

  it('so does another card of what is nearby', async () => {
    await render(<FullScreenMapScreen />);
    const answer = lookup();
    await pick(typed, null);
    await act(async () => { mockCard.props!.onIndexChange!(0); });
    await answer(BANGKOK);
    expect(goes()).toEqual([]);
  });

  it('a late answer of Compass does not take the map from a city that was chosen after it', async () => {
    await render(<FullScreenMapScreen />);
    const answer = lookup();
    await ask('beaches in Bangkok');
    await pick(tokyo, viewOf(TOKYO));
    await answer(BANGKOK);
    expect(goes()).toEqual([TOKYO]);
    await settle(TOKYO);
    expectArea('Tokyo');
  });

  describe('while Compass still thinks about "beaches in Bangkok"', () => {
    const home = async () => { Object.assign(mockWhere, { at: MANILA, city: 'Manila' }); await render(<FullScreenMapScreen />); };
    const question = () => act(async () => { mockBar.props!.onAsk?.(); });
    const found = [mapObjectsToEntities([{ id: 'place:p1', kind: 'place', geometry: point(BANGKOK.lat, BANGKOK.lng), title: 'Beach', privacyClass: 'place_level', renderingPriority: 50 } as MapObject])[0]];
    const recommend = () => act(async () => { mockBar.props!.onResults(found, 'beaches in Bangkok'); });

    it.each(BOTH_BUTTONS)('"%s" is the later wish: the answer brings its cards and leaves the map', async (button) => {
      await home();
      await question();
      await fireEvent.press(screen.getByLabelText(button));
      await recommend();
      await act(async () => { jest.advanceTimersByTime(1000); });
      expect(goes()).toEqual([MANILA]);
      expect(mockFetch).not.toHaveBeenCalled();
      expect(screen.getByText('Showing: beaches in Bangkok')).toBeTruthy();
    });

    it('so is a search result', async () => {
      await home();
      await question();
      await search(TOKYO);
      const before = goes();
      await recommend();
      expect(goes()).toEqual(before);
    });

    it('so is a city that is still being looked up: that lookup goes on', async () => {
      await home();
      await question();
      const answer = lookup();
      await pick({ ...typed, name: 'Tokyo', city: 'Tokyo' }, null);
      await recommend();
      await answer(TOKYO);
      expect(goes()).toEqual([TOKYO]);
    });

    it('without a later wish the map goes to the answer', async () => {
      await home();
      await fireEvent.press(screen.getByLabelText('Recenter map')); // before the question
      await question();
      const answer = lookup();
      await recommend();
      await answer(BANGKOK);
      expect(goes().slice(1)).toContainEqual(BANGKOK);
    });
  });

  describe('an answer that says what was understood', () => {
    const understood = { kinds: [], neverOnMap: [], city: 'Manila', cityNamed: false, unknownPlace: null, onlyUnknownWords: false, mayChooseCity: true, everyWord: true, withoutPlace: 0, heldBack: null };
    const places = (count: number, near: Point) => mapObjectsToEntities(Array.from({ length: count }, (_, i) => ({
      id: `place:p${i}`, kind: 'place', geometry: point(near.lat + i / 1000, near.lng), title: `Place ${9 - i}`, privacyClass: 'place_level', renderingPriority: 50,
    } as MapObject)));
    const receive = (found: object[], query: string, more: object = {}) => act(async () => { mockBar.props!.onResults(found, query, { ...understood, ...more }); });
    const asked = () => mockFetch.mock.calls.map(([url]) => new URL(url).searchParams.get('q'));
    const finds = (at: Point, addresstype: string, name = 'x') => mockFetch.mockResolvedValueOnce({ ok: true, json: async () => [{ lat: String(at.lat), lon: String(at.lng), display_name: `${name}, Somewhere`, name, addresstype }] });
    beforeEach(async () => { Object.assign(mockWhere, { at: MANILA, city: 'Manila' }); await render(<FullScreenMapScreen />); mockEaseTo.mockClear(); });

    it('in the city that was named: the map goes to the pins, and the next question asks there', async () => {
      await receive(places(3, TOKYO), 'ramen in Tokyo', { city: 'Tokyo', cityNamed: true });
      await settle(TOKYO);
      expect(goes()).toEqual([TOKYO]);
      expect(asked()).toEqual([]);
      expectArea('Tokyo');
      expect(mockBar.props!.cityUnknown).toBe(false);
    });

    it('nothing in the city that was named: the map goes to the city, and not to a shop that is called like the question', async () => {
      finds(TOKYO, 'city');
      await receive([], 'karaoke in Tokyo', { city: 'Tokyo', cityNamed: true });
      await settle(TOKYO);
      expect(asked()).toEqual(['Tokyo']);
      expect(goes()).toEqual([TOKYO]);
      expectArea('Tokyo');
      expect(mockCard.props!.noAnswer?.title).toBe('Nothing found in Tokyo');
    });

    it('a name that Compass does not know: the map goes to an area with that name and to nothing else', async () => {
      const channel = jest.spyOn(mapCommands, 'flyToCompassQuery'); // the command channel takes a shop as well
      finds(TOKYO, 'amenity');
      await receive([], 'Mandaue', { onlyUnknownWords: true });
      expect(goes()).toEqual([]);
      finds(BANGKOK, 'city');
      await receive([], 'Bangkok', { onlyUnknownWords: true });
      expect(goes()).toEqual([BANGKOK]);
      finds(TOKYO, 'city');
      await receive([], 'events in Tokyo', { kinds: ['event'], unknownPlace: 'Tokyo' });
      expect(goes()).toEqual([BANGKOK, TOKYO]);
      expect(asked()).toEqual(['Mandaue', 'Bangkok', 'Tokyo']);
      expect(channel).not.toHaveBeenCalled();
      await ask('Cebu'); // a server that does not say what it understood
      expect(channel).toHaveBeenCalledTimes(1);
      channel.mockRestore();
    });

    it('a word that Compass knows is no name, also when a town is called like it', async () => {
      await receive([], 'spa');
      expect([asked(), goes()]).toEqual([[], []]);
    });

    it('nothing in the city that the map shows already: the map stays as it is', async () => {
      await receive([], 'karaoke in Manila', { cityNamed: true });
      expect([asked(), goes()]).toEqual([[], []]);
      expectArea('Manila');
    });

    it('the card of a pin that was chosen before does not hold the map back', async () => {
      await receive(places(3, MANILA), 'ramen');
      await act(async () => { mockCard.props!.onIndexChange!(2); });
      mockEaseTo.mockClear();
      await receive(places(3, TOKYO), 'ramen in Tokyo', { city: 'Tokyo', cityNamed: true });
      expect(mockCard.props!.activeIndex).toBe(0);
      expect(goes()).toEqual([TOKYO]);
    });

    it('a place that is still looked up for the answer before, or for one that was put away, takes the map nowhere', async () => {
      const late = lookup();
      await receive([], 'Mandaue', { onlyUnknownWords: true });
      await receive([], 'Events near me', { kinds: ['event'] });
      await late(TOKYO, 'city');
      const later = lookup();
      await receive([], 'Mandaue', { onlyUnknownWords: true });
      await act(async () => { mockCard.props!.noAnswer!.onBack(); });
      await later(TOKYO, 'city');
      expect(goes()).toEqual([]);
    });

    it('but a city that the traveler chose is still looked up', async () => {
      const chosen = lookup();
      await pick(bangkok, null);
      await receive([], 'Events near me', { kinds: ['event'] });
      await act(async () => { mockCard.props!.noAnswer!.onBack(); });
      await chosen(BANGKOK);
      expect(goes()).toEqual([BANGKOK]);
    });

    it('results, or a question for a kind: nothing is looked up, and the map stays in its city', async () => {
      await receive(places(3, MANILA), 'ramen');
      await receive([], 'Events near me', { kinds: ['event'] });
      await receive([], 'Find a Buddy', { neverOnMap: ['buddy'] });
      expect(asked()).toEqual([]);
      expectArea('Manila');
    });

    it('nothing found: the card says so, and leads back to the map', async () => {
      mockRead.pins = places(2, MANILA);
      await receive([], 'Events near me', { kinds: ['event'] });
      expect([mockCard.props!.noAnswer?.title, mockCard.props!.entities?.length]).toEqual(['Nothing found in Manila', 0]);
      expect(screen.getByText('Nothing found: Events near me')).toBeTruthy();
      await act(async () => { mockCard.props!.noAnswer!.onBack(); });
      expect([mockCard.props!.noAnswer, mockCard.props!.entities?.length]).toEqual([undefined, 2]);
    });

    it('only the closest: the line above the bar says that', async () => {
      await receive(places(3, MANILA), 'quiet ramen', { everyWord: false });
      expect(screen.getByText('Closest in Manila: quiet ramen')).toBeTruthy();
    });

    it('in a city that is wide, its name holds at every pin of the answer', async () => {
      const far = { lat: TOKYO.lat - 0.5, lng: TOKYO.lng };
      await receive([...places(1, TOKYO), ...mapObjectsToEntities([{ id: 'place:far', kind: 'place', geometry: point(far.lat, far.lng), title: 'Far', privacyClass: 'place_level', renderingPriority: 50 } as MapObject])], 'sights in Tokyo', { city: 'Tokyo', cityNamed: true });
      await settle(far); // a swipe to the other card
      expectArea('Tokyo');
      await settle(MANILA);
      expectArea('Manila');
    });

    it('a city that the lookup calls a country is still a city: the next question asks there', async () => {
      finds(TOKYO, 'country');
      await receive([], 'karaoke in Singapore', { city: 'Singapore', cityNamed: true });
      expect(mockEaseTo.mock.calls.at(-1)![0].zoom).toBe(11);
      await settle(TOKYO);
      expectArea('Singapore');
    });

    it('away from the traveler the best of the answer comes first, and near them the nearest', async () => {
      await receive(places(12, TOKYO), 'temples in Tokyo', { city: 'Tokyo', cityNamed: true }); // the last one lies nearest to nobody
      expect(mockCard.props!.activeIndex).toBe(0);
      await receive(places(12, { lat: TOKYO.lat - 0.011, lng: TOKYO.lng - 1 }).reverse(), 'temples in Tokyo', { city: 'Tokyo', cityNamed: true });
      expect(mockCard.props!.activeIndex).toBe(0);
      await receive(places(3, MANILA).reverse(), 'coffee near me');
      expect(mockCard.props!.activeIndex).toBe(2);
    });

    it('a place that was looked up for an answer gives the map its name, and only a town is asked about by it', async () => {
      finds(BANGKOK, 'city', 'Florence');
      await receive([], 'firenze', { onlyUnknownWords: true });
      await settle(BANGKOK);
      expectArea('Firenze', 'Florence'); // as Compass knows it
      expect(mockFetch.mock.calls.at(-1)![0]).toContain('accept-language=en');
      finds(TOKYO, 'suburb');
      await receive([], 'bars in Shibuya', { unknownPlace: 'Shibuya' });
      await settle(TOKYO);
      expectArea('Shibuya', null);
    });

    it('where no city is known and the traveler is not, the question says so, so that nobody takes their home for it', async () => {
      const unknown = async () => { await act(async () => {}); return mockBar.props!.cityUnknown; };
      expect(await unknown()).toBe(false);
      await settle(TOKYO, true);
      expectArea(null);
      expect(await unknown()).toBe(true);
      await settle(TOKYO, true, 2); // the traveler is on the screen as well
      expect(await unknown()).toBe(false);
      await settle(MANILA, true);
      expect(await unknown()).toBe(false);
    });

    it.each([['last_known', MANILA], ['manual_city', null]] as const)('also when the place of the traveler is only %s', async (source, at) => {
      await screen.unmount();
      Object.assign(mockWhere, { at, city: 'Manila', source });
      mockParams.current = { focusId: 'p1', lat: String(TOKYO.lat), lng: String(TOKYO.lng) };
      await render(<FullScreenMapScreen />);
      await settle(TOKYO);
      expect([mockBar.props!.city, mockBar.props!.cityUnknown]).toEqual(['', true]);
      await settle(TOKYO, true, 2); // the world, and no place in particular
      expect(mockBar.props!.cityUnknown).toBe(false);
    });

    it('a city that is chosen after "nothing found" shows its own pins', async () => {
      mockRead.pins = places(2, TOKYO);
      await receive([], 'karaoke');
      expect(mockCard.props!.noAnswer?.title).toBe('Nothing found in Manila');
      await pick({ type: 'city', name: 'Tokyo', city: 'Tokyo', displayName: 'Tokyo, Japan' }, viewOf(TOKYO));
      await settle(TOKYO);
      expect([mockCard.props!.noAnswer, mockCard.props!.entities?.length]).toEqual([undefined, 2]);
      expectArea('Tokyo');
    });

    it('"Show me something else" never goes to the card that is in front already', async () => {
      const found = places(7, MANILA); // the sixth lies nearest to the traveler
      Object.assign(found[5]!, { lat: MANILA.lat, lng: MANILA.lng }); Object.assign(found[0]!, { lat: MANILA.lat + 0.02 });
      await receive(found, 'ramen');
      expect(mockCard.props!.activeIndex).toBe(5);
      await fireEvent.press(screen.getByText('Show me something else'));
      expect(mockCard.props!.activeIndex).toBe(6);
    });

    it('a screen reader hears what came of the question', async () => {
      const heard = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
      await receive(places(3, MANILA), 'ramen');
      await receive([], 'karaoke');
      expect(heard.mock.calls.map(([said]) => said)).toEqual(['Showing: ramen', 'Nothing found in Manila. No place, event or hidden gem there matches “karaoke”. Try other words or another city.']);
      heard.mockRestore();
    });

    it('"Show me something else" goes to the next ones of the answer, and asks nobody', async () => {
      await receive(places(7, MANILA), 'ramen');
      await fireEvent.press(screen.getByText('Show me something else'));
      expect(mockCard.props!.activeIndex).toBe(5);
      expect(goes().at(-1)!.lat).toBeCloseTo(MANILA.lat + 5 / 1000, 2);
      await fireEvent.press(screen.getByText('Show me something else'));
      expect(mockCard.props!.activeIndex).toBe(0);
      expect(asked()).toEqual([]);
    });

    it('and is not offered when there is nothing else', async () => {
      await receive(places(5, MANILA), 'ramen');
      expect(screen.queryByText('Show me something else')).toBeNull();
    });
  });

  describe('the pin of a link without a position, when it loads late', () => {
    const pin = () => mapObjectsToEntities([{ id: 'event:e1', kind: 'event', geometry: point(BANGKOK.lat, BANGKOK.lng), title: 'Rooftop bar', privacyClass: 'place_level', renderingPriority: 50 } as MapObject]);
    const open = async () => {
      mockParams.current = { title: 'Rooftop bar', focusId: 'e1' };
      Object.assign(mockWhere, { at: MANILA, city: 'Manila' });
      return render(<FullScreenMapScreen />);
    };
    const load = async (view: Awaited<ReturnType<typeof open>>) => { mockRead.pins = pin(); await view.rerender(<FullScreenMapScreen />); };

    it('takes the map there, when nobody moved it', async () => {
      await load(await open());
      expect(goes()).toEqual([BANGKOK]);
    });
    it.each(BOTH_BUTTONS)('does not after "%s"', async (button) => {
      const view = await open();
      await fireEvent.press(screen.getByLabelText(button));
      await load(view);
      expect(goes()).toEqual([MANILA]);
    });
    it('does not after a chosen city', async () => {
      const view = await open();
      await pick(tokyo, viewOf(TOKYO));
      await load(view);
      expect(goes()).toEqual([TOKYO]);
    });
  });

  it('a position that came during a lookup stays away from the search result that followed', async () => {
    const view = await render(<FullScreenMapScreen />);
    const answer = lookup();
    await pick(typed, null);
    await arrive(view);
    await search(TOKYO);
    await answer(BANGKOK);
    expect(goes()).toEqual([TOKYO]);
  });

  it('a search result inside the chosen city leaves its name, which the map still shows', async () => {
    const near = { lat: 13.8, lng: 100.55 };
    await render(<FullScreenMapScreen />);
    await pick(bangkok, viewOf(BANGKOK));
    await settle(BANGKOK);
    await search(near);
    await settle(near);
    expectArea('Bangkok');
  });

  it('of two cities that are both on the screen the nearer one is named', async () => {
    const QUEZON = { lat: 14.68, lng: 121.05 };
    Object.assign(mockWhere, { at: MANILA, city: 'Manila' });
    await render(<FullScreenMapScreen />);
    await pick({ ...bangkok, name: 'Quezon City', city: 'Quezon City' }, viewOf(QUEZON));
    await settle(QUEZON);
    expectArea('Quezon City');
    await search(MANILA);
    await settle(MANILA);
    expectArea('Manila');
  });

  it('another link on the open map goes to its own place and ends the chosen city', async () => {
    const view = await render(<FullScreenMapScreen />);
    await pick(bangkok, viewOf(BANGKOK));
    await settle(BANGKOK);
    mockEaseTo.mockClear();
    mockParams.current = { title: 'Tokyo', lat: '35.68', lng: '139.76' };
    await view.rerender(<FullScreenMapScreen />);
    expect(goes()).toEqual([TOKYO]);
    await settle(TOKYO);
    expectArea('Tokyo');
  });

  it('a lookup without an answer counts as not found after a few seconds, says so, and the position has its turn', async () => {
    const view = await render(<FullScreenMapScreen />);
    const answer = lookup();
    await pick(typed, null);
    await arrive(view);
    await act(async () => { jest.advanceTimersByTime(3000); });
    expect(goes()).toEqual([]);
    await act(async () => { jest.advanceTimersByTime(4000); });
    expect(screen.getByText('Could not find “Bangkokk”.')).toBeTruthy();
    expect(goes()).toEqual([MANILA]);
    expect((mockFetch.mock.calls[0][1] as { signal: AbortSignal }).signal.aborted).toBe(true);
    await answer(BANGKOK);
    expect(goes()).toEqual([MANILA]); // that was too late
  });
});

describe('"Show my location" on a map that stands somewhere already', () => {
  const chooseThenAsk = async () => {
    const view = await render(<FullScreenMapScreen />);
    await pick(bangkok, viewOf(BANGKOK));
    await settle(BANGKOK);
    mockEaseTo.mockClear();
    await fireEvent.press(screen.getByLabelText('Show my location'));
    return view;
  };

  it('brings the map to the position when that comes, once, and ends the chosen city', async () => {
    const view = await chooseThenAsk();
    await arrive(view);
    expect(goes()).toEqual([MANILA]);
    await settle(MANILA);
    expectArea('Manila');
    mockWhere.at = { lat: 14.61, lng: 120.98 };
    await view.rerender(<FullScreenMapScreen />);
    expect(goes()).toEqual([MANILA]);
  });

  it.each([
    ['a hand', () => settle(TOKYO, true), []],
    ['a search result', () => search(TOKYO), [TOKYO]],
    ['a new choice', () => pick({ ...bangkok, name: 'Tokyo', city: 'Tokyo' }, viewOf(TOKYO)), [TOKYO]],
  ])('does not when %s has moved the map meanwhile', async (_, move, moves) => {
    const view = await chooseThenAsk();
    await move();
    await arrive(view);
    expect(goes()).toEqual(moves);
  });
});

describe('the card of a map that was not read', () => {
  it('does not hear of a part when nothing that was asked for was read', async () => {
    Object.assign(mockWhere, { at: MANILA, city: 'Manila' });
    mockParams.current = { mode: 'circle', entityTypes: 'friends' };
    mockRead.unread = ['friends'];
    await render(<FullScreenMapScreen />);
    expect(mockCard.props!.onMapRetry).toBeDefined();
    expect(mockCard.props!.mapPartlyRead).toBe(false);
  });

  it.each(['', 'circle'])('hears of it in mode "%s"', async (mode) => {
    Object.assign(mockWhere, { at: MANILA, city: 'Manila' });
    mockParams.current = mode ? { mode, entityTypes: 'friends' } : {};
    mockRead.error = 'The map could not be updated.';
    await render(<FullScreenMapScreen />);
    expect(mockCard.props!.onMapRetry).toBeDefined();
    expect(mockCard.props!.mapPartlyRead).toBe(false);
  });

  it('and hears when only a part is missing', async () => {
    Object.assign(mockWhere, { at: MANILA, city: 'Manila' });
    mockRead.unread = ['events'];
    await render(<FullScreenMapScreen />);
    expect(mockCard.props!.onMapRetry).toBeDefined();
    expect(mockCard.props!.mapPartlyRead).toBe(true);
  });
});
