/** The pins of each map of the app, as VoiceOver says them (SpokenMarker.pins.component.test.tsx has the shared layers). */
import React from 'react';
import { Platform, View } from 'react-native';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { SavedPlacesMapView } from '../../SavedPlacesMapView.tsx';
import { RouteMinimapView } from '../../RouteMinimapView.tsx';
import { RouteFullMapModal } from '../../RouteFullMapModal.tsx';
import { MapTab } from '../../MapTab.tsx';
import { GemMapPreview } from '../../discovery/GemMapPreview.tsx';
import { DiscoveryMapView } from '../../discovery/DiscoveryMapView.tsx';
import { MemoriesMapView } from '../../passport/MemoriesMapView.tsx';
import { DestinationsTab } from '../../passport/DestinationsTab.tsx';
import { LocationCheckMapPicker } from '../../trip/LocationCheckMapPicker.tsx';
import { CircleMapSection } from '../../circle/CircleMapSection.tsx';
import { CompassMiniMap } from '../../compass/CompassMiniMap.tsx';
import { ItineraryMapView } from '../../itinerary/MapView.tsx';
import { MediaMapCanvas } from '../../../features/media/components/MediaMapCanvas.tsx';

// The shared double, with a map that draws what is on it.
jest.mock('@maplibre/maplibre-react-native', () => {
  const { View: Box } = jest.requireActual('react-native');
  return { ...jest.requireActual('../../../__mocks__/maplibre-react-native.tsx'), Map: ({ children }: { children?: React.ReactNode }) => <Box>{children}</Box>, Camera: () => null };
});
// NOTE: intentional stub — the real hook asks the server.
jest.mock('../../../hooks/useMapTravelers', () => ({ useMapTravelers: () => ({ travelers: [], loading: false }) }));
// NOTE: intentional stub — the card is never opened here and is not safe under jest.
jest.mock('../../discovery/TravelerPreviewCard', () => ({ TravelerPreviewCard: () => null }));
// NOTE: intentional stub — geocoding asks the network.
jest.mock('../../../services/cityGeocode', () => ({ preloadGeocodeCache: async () => undefined, batchGeocodeCities: async () => new Map([['san francisco|usa', [37.7, -122.4]]]) }));
jest.mock('../../../services/passportStamps.ts', () => ({
  ...jest.requireActual('../../../services/passportStamps.ts'),
  getPassportMap: async () => ({ ok: true, data: { markers: [{ country: 'Japan', city: 'Kyoto', stampCount: 1 }], countries: ['Japan'], cities: ['Kyoto'] } }),
}));
// NOTE: intentional stub — nobody is near.
jest.mock('../../../services/map.ts', () => ({ listNearbyUsers: async () => [] }));

const saved = [{ id: 'a', name: 'Belém Tower', category: 'sights', lat: 38.6, lng: -9.2 }, { id: 'b', name: 'Time Out', category: 'food', lat: 38.7, lng: -9.1 }] as never;
const stop = (id: string, title: string, checkpointStatus: string) => ({ id, title, checkpointStatus, structuredLocation: { lat: 38.7, lng: -9.1 } });
const stops = [stop('1', 'Castle', 'arrived'), stop('2', 'Tram', 'skipped'), stop('3', 'Bakery', 'pending'), stop('4', 'River', 'pending')] as never;
const STOPS = [['Stop 1: Castle', 'Arrived'], ['Stop 2: Tram', 'Skipped'], ['Stop 3: Bakery', 'Next stop'], ['Stop 4: River', undefined]];
const memories = [{ id: 'm', status: 'active', title: 'Sky Bar', city: 'Bangkok', country: 'Thailand', earnedAt: '2026-09-01T00:00:00Z' }] as never;
const trips = [{ id: 't', title: 'West', destinationCity: 'San Francisco', destinationCountry: 'USA', neighborhoods: [], status: 'planning', startDate: '2024-03-01' }] as never;
const place = { id: 'osm:1', name: 'Alfama Café', category: 'food', lat: 38.7, lng: -9.1 };

const pins = () => screen.queryAllByTestId('MLRNPointAnnotation').map(({ props }) => [props.title, props.snippet]);
const nothing = () => {};

const MAPS: Array<[what: string, drawn: React.ReactElement, says: Array<Array<string | undefined>>]> = [
  ['a stop of a route on the small map', <RouteMinimapView routePlan={{ stops } as never} />, STOPS],
  ['and on the full map', <RouteFullMapModal visible stops={stops} legs={[]} onClose={nothing} />, STOPS],
  ['a gem', <GemMapPreview lat={38.7} lng={-9.1} coordsPrecision="exact" />, [['Hidden gem', undefined]]],
  ['a gem that is only near there', <GemMapPreview lat={38.7} lng={-9.1} coordsPrecision="approximate" locationLabel="Alfama" />, [['Hidden gem, approximate location', undefined]]],
  ['a meeting point', <CircleMapSection members={[]} meetingPoint={{ lat: 38.7, lng: -9.1, label: 'North gate' }} />, [['Meeting point: North gate', undefined]]],
  ['a meeting point without a name', <CircleMapSection members={[]} meetingPoint={{ lat: 38.7, lng: -9.1, label: 'Meeting point' }} />, [['Meeting point', undefined]]],
  ['the places of an answer', <CompassMiniMap points={[{ id: 'a', label: 'Belém', lat: 38.6, lng: -9.2 }, { id: 'b', label: 'Alfama', lat: 38.7, lng: -9.1 }]} />, [['1. Belém', undefined], ['2. Alfama', undefined]]],
  ['a stop of the plan', <ItineraryMapView items={[{ id: 'i', title: 'Dinner', category: 'dining', dayDate: '2031-05-10', lat: 38.7, lng: -9.1 }] as never} onItemPress={nothing} selectedDay="2031-05-10" />, [['Dinner', 'Dining']]],
  ['perspectives and a gem of the media map', <MediaMapCanvas center={{ lat: 38.7, lng: -9.1 }} clusters={[{ placeId: 'p', label: 'Alfama', perspectiveCount: 2, lat: 38.7, lng: -9.1 }, { placeId: 'q', label: 'Belém', perspectiveCount: 1, lat: 38.6, lng: -9.2 }] as never} gemZones={[{ gemId: 'g', label: 'Stairwell', treatment: 'contour_marker', lat: 38.7, lng: -9.1 }] as never} selectedPlaceId="p" />,
    [['Hidden gem: Stairwell', undefined], ['Alfama: 2 perspectives', 'selected'], ['Belém: 1 perspective', undefined]]],
  ['a place of Discovery', <DiscoveryMapView places={[place] as never} onSelectPlace={nothing} fallbackLat={38.7} fallbackLng={-9.1} />, [['Alfama Café', 'Food & Drink']]],
];

afterEach(() => { jest.restoreAllMocks(); });

it.each(MAPS)('on iOS: %s', async (_what, drawn, says) => {
  await render(drawn);
  await waitFor(() => expect(pins()).toEqual(says));
});

it.each(MAPS)('on Android the marker gets neither: %s', async (_what, drawn, says) => {
  jest.replaceProperty(Platform, 'OS', 'android');
  await render(drawn);
  const markers = await screen.findAllByTestId('MLRNMarkerView');
  expect(markers).toHaveLength(says.length);
  for (const { props } of markers) for (const prop of ['title', 'snippet', 'name', 'value', 'selected']) expect(props).not.toHaveProperty(prop);
});

describe('on iOS a pin that is tapped says that it is selected', () => {
  it.each([
    ['a saved place', <SavedPlacesMapView places={saved} onPlanRoute={nothing} />, 'Belém Tower', 2],
    ['a place to check in', <LocationCheckMapPicker places={saved} selectedId={null} onSelect={nothing} />, 'Belém Tower', 2],
    ['a city with memories', <MemoriesMapView memories={memories} />, 'Bangkok, 1 memory', 1],
    ['a country of the travel map', <MapTab postcards={[]} currentCity={null} currentUserId={null} />, 'Japan, 1 stamp', 1],
  ] as Array<[string, React.ReactElement, string, number]>)('%s', async (_what, drawn, name, count) => {
    await render(<View>{drawn}</View>);
    await waitFor(() => expect(pins()).toHaveLength(count));
    expect(pins()[0]).toEqual([name, undefined]);
    await fireEvent.press(screen.getAllByLabelText(name)[1]!); // [0] is the native element, [1] the button in it
    expect(pins()[0]).toEqual([name, 'selected']);
  });

  it('a destination, whose name is cut short on the pin', async () => {
    await render(<DestinationsTab memories={[]} stamps={[]} postcards={[]} trips={trips} />);
    await fireEvent.press(await screen.findByText('Map'));
    await waitFor(() => expect(pins()).toEqual([['San Francisco', undefined]]));
    await fireEvent.press(screen.getAllByLabelText('San Francisco')[1]!);
    expect(pins()).toEqual([['San Francisco', 'selected']]);
  });
});
