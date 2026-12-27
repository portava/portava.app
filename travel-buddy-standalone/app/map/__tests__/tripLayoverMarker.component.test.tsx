/**
 * The viewer's own layover on the map of their trip (census-trips TR425, "Layover nested in journey").
 *
 * `/map?tripId=…` is the map a person sees when they tap "See this trip on the map" on the trip page. It draws one pin at
 * the destination of every trip, and what is near. The layover comes from the trip's map projection, as a point at its
 * airport. Pinned here, on the real map component and the real markers: that it reads and opens, that it NEVER decides
 * where the map opens, that it follows the switches the other pins of the present follow, that a failed read is said, and
 * that with an older server the screen is what it was.
 */
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import FullScreenMapScreen from '../index.tsx';
import { comeBack, leave } from '../../../src/features/trips/layover/__tests__/pageFocus.ts';
import type { ProjectionRead } from '../../../src/features/trips/map/tripMapProjection.ts';
import { mapObjectsToEntities } from '../../../src/types/mapTypes.ts';
import { point, type MapObject } from '../../../src/types/mapObjects.ts';

const SESSION = '50000000-0000-4000-8000-000000000001';
const TITLE = 'Your layover in London (LHR)';
const HEATHROW: [number, number] = [-0.4543, 51.47];
const TOKYO: [number, number] = [139.76, 35.68];
const H = 3_600_000;

/** The trip's own pin, as the map gateway serves it: one per trip, at its destination. */
const TRIP_PIN: MapObject = { id: 'trip:t1', kind: 'trip_stop', title: 'Tokyo in June', geometry: point(TOKYO[1], TOKYO[0]), privacyClass: 'place_level', renderingPriority: 80, interaction: { actions: ['view'], detailRoute: '/trip/t1' }, payload: { visibility: 'members' } };
/** Something near the viewer, who is in Paris. */
const NEAR: MapObject = { id: 'event:louvre', kind: 'event', title: 'Late opening', geometry: point(48.86, 2.34), privacyClass: 'place_level', renderingPriority: 60, payload: { hasStarted: false } };

const point0 = (over: Record<string, unknown> = {}) => ({
  id: SESSION, kind: 'layover', lat: HEATHROW[1], lng: HEATHROW[0], label: 'London (LHR)',
  meta: { sessionId: SESSION, startsAt: new Date(Date.now() + H).toISOString(), endsAt: new Date(Date.now() + 7 * H).toISOString(), underWay: false, iata: 'LHR' }, ...over,
});
/** The projection with this safety / logistics layer. `list` is what the server names as not drawn; an older one leaves it out. */
const answer = (safetyPoints: unknown, list?: unknown[]): ProjectionRead => ({ state: 'ok', projection: { tripId: 't1', safetyPoints, ...(list ? { layoversNotDrawn: list } : {}) } as never });
const WITH_LAYOVER = () => answer({ status: 'ok', items: [point0()] }, []);
const OLDER_SERVER = () => answer({ status: 'ok', items: [] });

const mockKnobs: {
  params: Record<string, string>; objects: MapObject[]; entities: unknown[]; gps: { lat: number; lng: number } | null; layers: string[];
  flags: Record<string, boolean>; read: jest.Mock; easeTo: jest.Mock; push: jest.Mock; ask?: (entities: unknown[], query: string) => void;
} = { params: {}, objects: [], entities: [], gps: null, layers: [], flags: {}, read: jest.fn(), easeTo: jest.fn(), push: jest.fn() };

jest.mock('@react-navigation/native', () => ({ ...jest.requireActual('@react-navigation/native'), useIsFocused: () => true }));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { push: (href: unknown) => mockKnobs.push(href), back: jest.fn(), replace: jest.fn(), navigate: jest.fn(), dismiss: jest.fn() },
  useLocalSearchParams: () => mockKnobs.params,
  useFocusEffect: (effect: () => void) => jest.requireActual('../../../src/features/trips/layover/__tests__/pageFocus.ts').useFocusEffect(effect),
}));
jest.mock('react-native-safe-area-context', () => ({ ...jest.requireActual('react-native-safe-area-context'), useSafeAreaInsets: () => ({ top: 44, bottom: 34, left: 0, right: 0 }) }));

// The one read under test.
jest.mock('../../../src/features/trips/map/tripMapProjection.ts', () => ({
  ...jest.requireActual('../../../src/features/trips/map/tripMapProjection.ts'),
  fetchTripMapProjection: (tripId: string) => mockKnobs.read(tripId),
}));

// NOTE: intentionally exhaustive — the native map. Marker renders its children and says where it stands; Camera records where it is sent.
jest.mock('@maplibre/maplibre-react-native', () => {
  const R = jest.requireActual('react'); const RN = jest.requireActual('react-native');
  return {
    Map: ({ children }: { children?: React.ReactNode }) => <RN.View testID="map">{children}</RN.View>,
    Camera: R.forwardRef((_p: unknown, ref: React.Ref<unknown>) => { R.useImperativeHandle(ref, (): Partial<import('@maplibre/maplibre-react-native').CameraRef> => ({ easeTo: mockKnobs.easeTo, fitBounds: mockKnobs.easeTo })); return null; }),
    Marker: ({ lngLat, offset, children }: { lngLat: [number, number]; offset?: [number, number]; children?: React.ReactNode }) => <RN.View testID={`at:${lngLat.join(',')}${offset ? ` and ${offset[1]} px below` : ''}`}>{children}</RN.View>,
    GeoJSONSource: () => null, Layer: () => null,
  };
});
// NOTE: intentional stubs — other people's pins and the stored filter of the place list, not under test.
jest.mock('../../../src/hooks/useMapTravelers', () => ({ useMapTravelers: () => ({ travelers: [], loading: false }) }));
// NOTE: intentionally exhaustive — a thin persistence module whose memory cache would leak between cases.
jest.mock('../../../src/components/discovery/discoverMapFilterStorage', () => ({ loadMapFilter: jest.fn().mockResolvedValue('all'), saveMapFilter: jest.fn(), removeMapFilter: jest.fn(), getCachedFilter: () => null }));

// The cards, by id, each with the swipe that brings it up.
jest.mock('../../../src/components/map/MapCarousel', () => {
  const R = jest.requireActual('react'); const RN = jest.requireActual('react-native');
  const MapCarousel = R.forwardRef((p: { entities: { id: string }[]; activeIndex: number; onIndexChange: (i: number) => void }, ref: React.Ref<unknown>) => {
    R.useImperativeHandle(ref, () => ({ scrollToIndex: (i: number) => { if (i >= p.entities.length) throw new Error(`scrollToIndex ${i} of ${p.entities.length}`); } }));
    return (
      <RN.View>
        <RN.Text testID="cards">{p.entities.map((e) => e.id).join(',') || 'none'}</RN.Text>
        <RN.Text testID="active-card">{p.entities[p.activeIndex]?.id ?? 'none'}</RN.Text>
        {p.entities.map((e, i) => <RN.Pressable key={e.id} testID={`swipe:${e.id}`} onPress={() => p.onIndexChange(i)} />)}
      </RN.View>
    );
  });
  MapCarousel.displayName = 'MapCarousel';
  return { ...jest.requireActual('../../../src/components/map/MapCarousel'), MapCarousel };
});

// NOTE: intentionally exhaustive — what is on the map besides is an input here; the real hook would fetch it.
jest.mock('../../../src/hooks/useMapEntities', () => ({
  useMapEntities: () => ({ entities: mockKnobs.entities, objects: mockKnobs.objects, liveEnrichment: null, loading: false, error: null, refresh: () => {}, source: 'gateway', stage: 'complete', staleness: null, unreadLayers: [] }),
}));
// NOTE: intentionally exhaustive — where the viewer is, is an input here.
jest.mock('../../../src/context/LocationContext', () => ({
  useLocationContext: () => ({
    locationState: { coords: mockKnobs.gps, place: null, permissionStatus: 'granted', source: 'gps' },
    resolvedLocation: { place: null, coords: { lat: 48.85, lng: 2.35 }, source: 'home', freshness: 'live' }, requireLocation: jest.fn(),
  }),
}));
// NOTE: intentionally exhaustive — the switches are inputs here.
jest.mock('../../../src/context/FeatureFlagsContext', () => ({ useFeatureFlags: () => ({ isEnabled: (k: string) => mockKnobs.flags[k] === true, isLivePlacesEnabled: () => false, loading: false }) }));
// NOTE: intentionally exhaustive — requireActual pulls the Supabase client.
jest.mock('../../../src/context/SessionContext', () => ({ useSession: () => ({ userId: 'user-1', isAuthed: true, loading: false }) }));
// NOTE: intentionally exhaustive — the Trips layer's own switch is an input here.
jest.mock('../../../src/components/map/MapFilterSheet', () => ({ MapFilterSheet: () => null, loadEnabledLayers: () => Promise.resolve(mockKnobs.layers) }));
// NOTE: intentionally exhaustive — reads AsyncStorage at import.
jest.mock('../../../src/components/map/LayersSheet', () => ({ LayersSheet: () => null, loadLayerPreferences: jest.fn().mockResolvedValue({}) }));
// NOTE: intentional stub — hands its results to the screen as the real bar does.
jest.mock('../../../src/components/map/AskCompassBar', () => ({ AskCompassBar: (p: { onResults: (e: unknown[], q: string) => void }) => { mockKnobs.ask = p.onResults; return null; } }));
// NOTE: intentional stub — not under test here.
jest.mock('../../../src/components/map/MapTopControls', () => ({ MapTopControls: () => null }));

// The trip's other sources fail or are empty: none of them may hold the layover back. NOTE: network edges, exhaustive on purpose.
jest.mock('../../../src/features/trips/planning/tripPlan', () => ({ fetchTripPlanMap: () => Promise.reject(new Error('offline')) }));
jest.mock('../../../src/features/trips/crew/tripCrewLocation.ts', () => ({ ...jest.requireActual('../../../src/features/trips/crew/tripCrewLocation.ts'), getCrewMap: async () => ({ ok: false, error: 'unavailable' }) }));
jest.mock('../../../src/services/compass', () => ({ ...jest.requireActual('../../../src/services/compass'), fetchCompassRecommendations: () => new Promise(() => {}) }));
// NOTE: network edges, exhaustive on purpose.
jest.mock('../../../src/services/livePulse', () => ({ ...jest.requireActual('../../../src/services/livePulse'), getLivePulseItems: jest.fn().mockResolvedValue({ ok: true, items: [] }) }));
jest.mock('../../../src/services/mapTemporal', () => ({ ...jest.requireActual('../../../src/services/mapTemporal'), fetchMapTemporal: jest.fn(async () => ({ ok: false, error: 'offline' })) }));
jest.mock('../../../src/services/mapCompassCommands', () => ({ ...jest.requireActual('../../../src/services/mapCompassCommands'), flyToCompassQuery: jest.fn(async () => {}) }));

const cards = () => (screen.getByTestId('cards').props.children as string).split(',');
const activeCard = () => screen.getByTestId('active-card').props.children as string;
/** Every place the camera was sent to, each once, in order. (The screen sends it again on every render that finds the same list.) */
const sentTo = () => [...new Set(mockKnobs.easeTo.mock.calls.map(([c]) => JSON.stringify([c.center, c.zoom])))].map((s) => JSON.parse(s));

/** The camera shows the point in the free part above the buttons, so its own middle lies a little to the south, at most half a screen. */
const lastShows = ([lng, lat]: number[]) => {
  const [center, zoom] = sentTo().at(-1);
  expect([center[0], zoom]).toEqual([lng, 10]);
  expect(center[1]).toBeLessThan(lat);
  expect(center[1]).toBeGreaterThan(lat - 0.1);
};

async function open(read: () => ProjectionRead | Promise<ProjectionRead>, on: MapObject[] = [TRIP_PIN]) {
  mockKnobs.read.mockImplementation(async () => read());
  mockKnobs.objects = on;
  mockKnobs.entities = mapObjectsToEntities(on);
  await render(<FullScreenMapScreen />);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}

beforeEach(() => {
  comeBack();
  mockKnobs.params = { entityTypes: 'trips', entry: 'trip', tripId: 't1' };
  mockKnobs.gps = { lat: 48.8566, lng: 2.3522 };
  mockKnobs.layers = ['buddies', 'events', 'gems', 'trips', 'friends'];
  mockKnobs.flags = {};
  mockKnobs.read.mockReset(); mockKnobs.easeTo.mockReset(); mockKnobs.push.mockReset();
});

describe('the marker', () => {
  it('stands at the airport, reads "Your layover in London (LHR)" and opens that layover', async () => {
    await open(WITH_LAYOVER);
    expect(mockKnobs.read).toHaveBeenCalledWith('t1');
    const marker = await screen.findByLabelText(TITLE);
    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(screen.getByTestId(`at:${HEATHROW.join(',')}`)).toBeTruthy();
    await act(async () => { fireEvent.press(marker); });
    expect(mockKnobs.push.mock.calls).toEqual([[`/layover/${SESSION}`]]);
    expect(activeCard()).toBe(`trip_layover:${SESSION}`);
  });

  it('a double tap opens it once, and it opens again after coming back', async () => {
    await open(WITH_LAYOVER);
    const marker = await screen.findByLabelText(TITLE);
    await act(async () => { fireEvent.press(marker); fireEvent.press(marker); });
    expect(mockKnobs.push.mock.calls).toEqual([[`/layover/${SESSION}`]]);
    await act(async () => { leave(); });
    await act(async () => { comeBack(); });
    await act(async () => { fireEvent.press(await screen.findByLabelText(TITLE)); });
    expect(mockKnobs.push).toHaveBeenCalledTimes(2);
  });

  it('through one airport there and back: the one under way is at its place and the other under it, each with its day, its card and its page', async () => {
    const out = point0({ meta: { ...point0().meta, underWay: true, day: '2027-06-02' } });
    const back = point0({ id: 's-back', meta: { ...point0().meta, sessionId: 's-back', day: '2027-06-20' } });
    await open(() => answer({ status: 'ok', items: [out, back] }, []));
    const [first, second] = [await screen.findByLabelText(`${TITLE}, Jun 2`), screen.getByLabelText(`${TITLE}, Jun 20`)];
    const place = `at:${HEATHROW.join(',')}`;
    expect(screen.getAllByTestId(new RegExp(`^${place}`)).map((m) => m.props.testID)).toEqual([place, `${place} and 56 px below`]);
    expect(cards()).toEqual(['trip:t1', `trip_layover:${SESSION}`, 'trip_layover:s-back']);
    await act(async () => { fireEvent.press(second); });
    expect(mockKnobs.push.mock.lastCall).toEqual(['/layover/s-back']);
    await act(async () => { leave(); });
    await act(async () => { comeBack(); });
    await act(async () => { fireEvent.press(first); });
    expect(mockKnobs.push.mock.lastCall).toEqual([`/layover/${SESSION}`]);
  });

  it('is there although the trip\'s other sources failed or have not answered, and beside every pin that was there', async () => {
    await open(WITH_LAYOVER, [NEAR, TRIP_PIN]);
    await screen.findByLabelText(TITLE);
    expect(screen.getByTestId(`at:${TOKYO.join(',')}`)).toBeTruthy();
    expect(cards()).toEqual(['event:louvre', 'trip:t1', `trip_layover:${SESSION}`]);
  });
});

describe('the camera stays with the trip', () => {
  const where = async (read: () => ProjectionRead, on?: MapObject[]) => { await open(read, on); const at = sentTo(); await screen.unmount(); mockKnobs.easeTo.mockReset(); return at; };

  it('the stopover is nearer to the viewer than the destination, and the map still opens on the destination', async () => {
    // Paris to London is 340 km, Paris to Tokyo 9,700.
    const without = await where(OLDER_SERVER);
    expect(without).toEqual([[TOKYO, 10]]);
    expect(await where(WITH_LAYOVER)).toEqual(without);
  });

  it('also for somebody who is at that airport, and for somebody whose position is not known', async () => {
    for (const gps of [{ lat: 51.47, lng: -0.45 }, null]) {
      mockKnobs.gps = gps;
      const without = await where(OLDER_SERVER, [TRIP_PIN, NEAR]);
      expect(await where(WITH_LAYOVER, [TRIP_PIN, NEAR])).toEqual(without);
    }
  });

  it('with nothing else on the map it is not moved at all, and the layover has its card', async () => {
    await open(WITH_LAYOVER, []);
    await screen.findByLabelText(TITLE);
    expect(sentTo()).toEqual([]);
    expect(activeCard()).toBe(`trip_layover:${SESSION}`);
  });

  it('a layover that arrives after the viewer has looked elsewhere does not take the map away from there', async () => {
    let arrive!: (r: ProjectionRead) => void;
    await open(() => new Promise<ProjectionRead>((r) => { arrive = r; }), [NEAR, TRIP_PIN]);
    await act(async () => { fireEvent.press(screen.getByTestId('swipe:trip:t1')); });
    await act(async () => { arrive(WITH_LAYOVER()); });
    await screen.findByLabelText(TITLE);
    expect(activeCard()).toBe('trip:t1');
    lastShows(TOKYO);
    expect(sentTo().map(([center]) => center[0])).not.toContain(HEATHROW[0]);
  });

  it('goes to the airport when the viewer swipes to its card, and stays when the list is read again', async () => {
    await open(WITH_LAYOVER, [NEAR, TRIP_PIN]);
    await screen.findByLabelText(TITLE);
    await act(async () => { fireEvent.press(screen.getByTestId(`swipe:trip_layover:${SESSION}`)); });
    lastShows(HEATHROW);
    mockKnobs.objects = [TRIP_PIN]; mockKnobs.entities = mapObjectsToEntities([TRIP_PIN]);
    await screen.rerender(<FullScreenMapScreen />);
    expect(activeCard()).toBe(`trip_layover:${SESSION}`);
    lastShows(HEATHROW);
  });
});

describe('it is a pin of the present like the others', () => {
  it('goes with the Trips layer', async () => {
    mockKnobs.layers = ['events'];
    await open(WITH_LAYOVER, [NEAR]);
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(cards()).toEqual(['event:louvre']);
  });

  it('a chip that asks for something else puts it away, and brings it back', async () => {
    await open(WITH_LAYOVER);
    await screen.findByLabelText(TITLE);
    await act(async () => { fireEvent.press(screen.getByLabelText(/^Events/)); });
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(cards()).toEqual(['trip:t1']);
    await act(async () => { fireEvent.press(screen.getByLabelText(/^For You/)); });
    expect(screen.getByText(TITLE)).toBeTruthy();
  });

  it('leaves the map to an answer of Compass', async () => {
    mockKnobs.flags = { map_search_enabled: true };
    await open(WITH_LAYOVER);
    await screen.findByLabelText(TITLE);
    await act(async () => { mockKnobs.ask!(mapObjectsToEntities([NEAR]), 'museums open late'); });
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(cards()).toEqual(['event:louvre']);
  });

  it('is not asked for without a trip, nor on the passport map', async () => {
    mockKnobs.params = { entityTypes: 'trips', entry: 'trip' };
    await open(WITH_LAYOVER);
    await screen.unmount();
    mockKnobs.params = { mode: 'passport', tripId: 't1' };
    await open(WITH_LAYOVER);
    expect(mockKnobs.read).not.toHaveBeenCalled();
    expect(screen.queryByText(TITLE)).toBeNull();
  });
});

describe('it is read again, and a read that failed is said', () => {
  it('coming back from the layover, which was ended there: the marker and its card are gone, and the map stands', async () => {
    await open(WITH_LAYOVER);
    await act(async () => { fireEvent.press(await screen.findByLabelText(TITLE)); });
    await act(async () => { leave(); });
    mockKnobs.read.mockImplementation(async () => answer({ status: 'ok', items: [] }, []));
    await act(async () => { comeBack(); });
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull());
    expect(cards()).toEqual(['trip:t1']);
    expect(activeCard()).toBe('trip:t1');
    await act(async () => { leave(); });
    await act(async () => { comeBack(); });
    expect(activeCard()).toBe('trip:t1');
  });

  it('"Not loaded: Layovers", and trying again brings it', async () => {
    await open(() => answer({ status: 'unread', reason: 'your layovers on this trip could not be read' }, []));
    expect(await screen.findByText('Not loaded: Layovers.')).toBeTruthy();
    expect(screen.queryByText(TITLE)).toBeNull();
    mockKnobs.read.mockImplementation(async () => WITH_LAYOVER());
    await act(async () => { fireEvent.press(screen.getByLabelText('Try loading the map again')); });
    expect(await screen.findByLabelText(TITLE)).toBeTruthy();
    expect(screen.queryByTestId('map-unread-notice')).toBeNull();
  });
});

describe('an older server, which sends no layover, and a visitor of somebody else\'s trip', () => {
  it('leaves the screen exactly as it was: no marker, no card, no notice', async () => {
    const refused = (): ProjectionRead => ({ state: 'unavailable', detail: 'HTTP 403' });
    for (const read of [OLDER_SERVER, () => answer({ status: 'unread', reason: 'safe_return_sessions could not be read' }), (): ProjectionRead => ({ state: 'off' }), refused]) {
      await open(read, [NEAR, TRIP_PIN]);
      expect(cards()).toEqual(['event:louvre', 'trip:t1']);
      expect(screen.queryByText(/layover/i)).toBeNull();
      expect(screen.queryByTestId('map-unread-notice')).toBeNull();
      await screen.unmount();
    }
  });
});
