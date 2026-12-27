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

const mockWhere: { at: { lat: number; lng: number } | null; city: string | null } = { at: null, city: null };
// NOTE: intentional stub — where the traveler is: a position that is known, or none yet although it may be asked for.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    locationState: { coords: mockWhere.at, place: null, permissionStatus: 'granted', source: mockWhere.at ? 'gps' : null },
    resolvedLocation: { place: mockWhere.city ? { city: mockWhere.city } : null, coords: mockWhere.at, source: mockWhere.at ? 'gps' : null, freshness: null },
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

type Asked = { city: string | null };
type Pick = (place: object, view: object | null) => void;
const mockBar: { props?: Asked & { onAsk?: () => void; onResults: (found: object[], query: string) => void } } = {};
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
type Card = { onMapRetry?: () => void; mapPartlyRead?: boolean; onIndexChange?: (index: number) => void };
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
  return (at: Point) => act(async () => { answer({ ok: true, json: async () => [{ lat: String(at.lat), lon: String(at.lng), display_name: 'x' }] }); });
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
  Object.assign(mockWhere, { at: null, city: null });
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
    expectArea('Rooftop bar');
    await settle(TOKYO, true);
    expectArea(null);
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
