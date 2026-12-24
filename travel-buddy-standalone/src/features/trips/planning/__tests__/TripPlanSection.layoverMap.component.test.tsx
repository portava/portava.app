/**
 * The viewer's own layover on the map of the plan (census-trips TR425): the real section, its real reads of the shared
 * map and the real map component. Only the native map, the network and the sheets are stand-ins.
 *
 * The trip is in Tokyo. The layover is in London, on the way there.
 */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import type { TripPlanItem } from '../../../../types/models.ts';
import type { ProjectionRead } from '../../map/tripMapProjection.ts';

jest.mock('@maplibre/maplibre-react-native', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    Map: ({ children }: any) => R.createElement(View, { testID: 'map' }, children),
    // Like the real one it is placed once, when it is mounted. Another `initialViewState` later on moves nothing.
    Camera: ({ initialViewState }: any) => { const [first] = R.useState(initialViewState); return R.createElement(View, { testID: 'camera', accessibilityValue: { text: JSON.stringify(first) } }); },
    Marker: ({ lngLat, children }: any) => R.createElement(View, { testID: `marker ${lngLat.join(',')}` }, children),
  };
});
const mockPush = jest.fn();
jest.mock('expo-router', () => {
  const actual = jest.requireActual('expo-router');
  const router = { ...actual.router, push: (...a: unknown[]) => mockPush(...a) };
  return { ...actual, router, useRouter: () => router };
});
let mockPlan: TripPlanItem[] = [];
jest.mock('../tripPlan.ts', () => ({
  ...jest.requireActual('../tripPlan.ts'),
  fetchTripPlan: jest.fn(async () => ({ items: mockPlan, canEdit: true, tripZones: null })),
  // What the server puts on the shared map: places that are public. Never a layover, which has none.
  fetchTripPlanMap: jest.fn(async () => mockPlan.filter((i) => i.locationIsPrivate === false && i.lat !== null)),
}));
const mockProjection = jest.fn<Promise<ProjectionRead>, [string]>();
jest.mock('../../map/tripMapProjection.ts', () => ({ ...jest.requireActual('../../map/tripMapProjection.ts'), fetchTripMapProjection: (id: string) => mockProjection(id) }));
// NOTE: intentional stub — no poll in this suite.
jest.mock('../../../../hooks/usePlanSync.ts', () => ({ usePlanSync: () => ({ syncNow: async () => {} }) }));
jest.mock('../../../../services/safeReturn.ts', () => ({ ...jest.requireActual('../../../../services/safeReturn.ts'), getSuggestion: jest.fn(async () => ({ suggest: false })) }));
// NOTE: intentional stubs — the sheets of the section are not under test.
jest.mock('../../../../components/safeReturn/SafeReturnSetupSheet.tsx', () => ({ SafeReturnSetupSheet: () => null }));
// NOTE: intentional stub, as above.
jest.mock('../../../../components/RouteBuilderSheet.tsx', () => ({ RouteBuilderSheet: () => null }));
// NOTE: intentional stub, as above.
jest.mock('../../../../components/AddToPlanSheet.tsx', () => ({ AddToPlanSheet: () => null }));
// NOTE: intentional stub, as above.
jest.mock('../TripPlanSettingsSheet.tsx', () => ({ TripPlanSettingsSheet: () => null }));
// NOTE: intentional stub, as above.
jest.mock('../../../../components/itinerary/PlanItemSheet.tsx', () => ({ PlanItemSheet: () => null }));

import { ItineraryMapView as WebMapView } from '../../../../components/itinerary/MapView.web.tsx';
import { TripPlanSection } from '../TripPlanSection.tsx';

const safeReturn = { session: null, asking: false, failed: false, reading: false, answers: 0, layoverFailed: false, update: jest.fn(), dismiss: jest.fn(), refresh: jest.fn(), recheck: jest.fn() };
const row = (id: string, over: Partial<TripPlanItem>): TripPlanItem => ({
  id, tripId: 't1', creatorId: 'me', title: id, category: 'dining', status: 'confirmed', sourceType: 'manual', sourceId: null, dayDate: '2031-05-11',
  startsAt: null, endsAt: null, locationName: null, notes: null, sortOrder: 1, visibility: 'members', lat: null, lng: null, locationIsPrivate: false, lockType: 'flexible', warnings: [],
  createdAt: '2031-01-01T00:00:00Z', updatedAt: '2031-01-01T00:00:00Z', ...over,
});
const SUSHI = row('Sushi', { lat: 35.66, lng: 139.7 });
const MUSEUM = row('Museum', { category: 'activity', lat: 35.71, lng: 139.77 });
/** As the plan keeps it: without a place, and in a category and with a source that the app's types do not list. */
const LAYOVER = row('row-1', { title: 'Layover in London (LHR)', category: 'layover' as never, sourceType: 'layover_session' as never, sourceId: 's1', dayDate: '2031-05-10', locationName: 'Heathrow Airport', locationIsPrivate: true });
const POINT = { id: 's1', kind: 'layover', lat: 51.47, lng: -0.4543, label: 'London (LHR)', meta: { sessionId: 's1', startsAt: '2031-05-10T11:00:00.000Z', endsAt: '2031-05-10T17:00:00.000Z', underWay: false, iata: 'LHR' } };
const knows = (over: Record<string, unknown> = {}): ProjectionRead => ({ state: 'ok', projection: { safetyPoints: { status: 'ok', items: [POINT] }, ...over } as never });
const OLDER_SERVER = knows({ safetyPoints: { status: 'ok', items: [] } });
const LONDON = 'marker -0.4543,51.47';

const showMap = async (plan: TripPlanItem[]) => {
  mockPlan = plan;
  await render(<TripPlanSection tripId="t1" currentUserId="me" isOwner safeReturn={safeReturn} />);
  await act(async () => {});
  await act(async () => { fireEvent.press(screen.getByText('Map')); });
  await act(async () => {});
};
const markers = () => screen.queryAllByTestId(/^marker /).map((m) => m.props.testID);
const camera = () => JSON.parse(screen.getByTestId('camera').props.accessibilityValue.text) as { center: [number, number]; zoom: number };
const pick = (chip: string) => act(async () => { fireEvent.press(screen.getAllByText(chip)[0]!); });

beforeEach(() => { mockPush.mockClear(); mockProjection.mockReset().mockResolvedValue(knows()); });

it('draws it at its airport, saying what it is, and opens it; the map opens on the trip as if it were not there', async () => {
  await showMap([LAYOVER, SUSHI, MUSEUM]);
  expect(markers()).toEqual(['marker 139.7,35.66', 'marker 139.77,35.71', LONDON]);
  expect(mockProjection.mock.calls).toEqual([['t1']]);
  await fireEvent.press(screen.getByRole('button', { name: 'Your layover in London (LHR)' }));
  expect(mockPush.mock.calls).toEqual([['/layover/s1']]);
  const withIt = camera();
  expect(withIt.center[0]).toBeCloseTo(139.735, 3);
  expect(withIt.zoom).toBeGreaterThan(9); // the two stops, 8 km apart, are two dots and not one

  await screen.unmount();
  await showMap([SUSHI, MUSEUM]);
  expect(camera()).toEqual(withIt);
});

it('says it in words under the map, where the marker is out of sight, and that line opens it too', async () => {
  await showMap([LAYOVER, SUSHI]);
  expect(screen.getByText('On the map at its airport.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Your layover in London (LHR), on the map at its airport. Open layover' }));
  expect(mockPush.mock.calls).toEqual([['/layover/s1']]);
});

it('follows the days and kinds the viewer picks, and the map comes back to the trip', async () => {
  const back = { ...POINT, id: 's2', lat: 25.27, lng: 51.61, label: 'Doha (DOH)', meta: { ...POINT.meta, sessionId: 's2', iata: 'DOH' } };
  mockProjection.mockResolvedValue(knows({ safetyPoints: { status: 'ok', items: [POINT, back] } }));
  await showMap([LAYOVER, SUSHI, MUSEUM, { ...LAYOVER, id: 'row-2', title: 'Layover in Doha (DOH)', sourceId: 's2', dayDate: '2031-05-20' }]);
  await pick('May 10');
  expect(markers()).toEqual([LONDON]);
  expect(screen.queryByText(/Doha/)).toBeNull();
  expect(camera().center).toEqual([-0.4543, 51.47]); // nothing of the trip is on that day: the layover is all there is to see
  await pick('All');
  expect(markers()).toHaveLength(4);
  expect(camera().center[0]).toBeCloseTo(139.735, 3);
  await pick('Dining');
  expect(markers()).toEqual(['marker 139.7,35.66']);
  expect(screen.queryByText(/layover/i)).toBeNull();
});

it.each<[string, ProjectionRead]>([
  ['an older server', OLDER_SERVER],
  ['a layover that is over', knows({ safetyPoints: { status: 'ok', items: [] }, layoversNotDrawn: [] })],
  ['a server without this map', { state: 'off' }],
])('%s: the map is what it is without one', async (_name, read) => {
  mockProjection.mockResolvedValue(read);
  await showMap([LAYOVER, SUSHI]);
  expect(markers()).toEqual(['marker 139.7,35.66']);
  expect(screen.queryByText(/layover/i)).toBeNull();
  await pick('May 10');
  expect(screen.getByText('No items for this day')).toBeTruthy();
});

it('one that has no place on the map is said to be missing from it, and a failed read is said and can be repeated', async () => {
  mockProjection.mockResolvedValue(knows({ safetyPoints: { status: 'ok', items: [] }, layoversNotDrawn: [{ id: 's1', label: 'QQQ', iata: 'QQQ', reason: 'airport_has_no_known_position' }] }));
  await showMap([LAYOVER, SUSHI]);
  expect(screen.getByText('Your layover at QQQ is not on the map')).toBeTruthy();
  expect(markers()).toEqual(['marker 139.7,35.66']);
  await screen.unmount();

  mockProjection.mockResolvedValue({ state: 'unavailable', detail: 'HTTP 503' });
  await showMap([LAYOVER, SUSHI]);
  expect(screen.getByText('Your layover could not be placed on the map')).toBeTruthy();
  mockProjection.mockResolvedValue(knows());
  await act(async () => { fireEvent.press(screen.getByRole('button', { name: 'Try to load your layover again' })); });
  expect(markers()).toEqual(['marker 139.7,35.66', LONDON]);
  expect(screen.queryByText('Your layover could not be placed on the map')).toBeNull();
});

it('somebody else\'s layover is none of the viewer\'s, also when its row was shared with them: nothing is asked and nothing is said', async () => {
  for (const theirs of [{ ...LAYOVER, creatorId: 'ben' }, { ...LAYOVER, creatorId: 'ben', title: 'Private plan', sourceType: 'manual' as const, sourceId: null }]) {
    await showMap([theirs, SUSHI]);
    expect(markers()).toEqual(['marker 139.7,35.66']);
    expect(screen.queryByText(/layover/i)).toBeNull();
    await screen.unmount();
  }
  expect(mockProjection).not.toHaveBeenCalled();
});

it('a layover row that its owner gave a public place stays the stop it was', async () => {
  await showMap([{ ...LAYOVER, locationIsPrivate: false, lat: 51.5, lng: -0.1 }, SUSHI]);
  expect(markers()).toEqual(['marker -0.1,51.5', 'marker 139.7,35.66']);
  expect(mockProjection).not.toHaveBeenCalled();
});

it('in the browser, which has no map here, the list says it and opens it', async () => {
  await render(<WebMapView items={[LAYOVER, SUSHI]} onItemPress={jest.fn()} selectedDay="all" />);
  await act(async () => {});
  expect(screen.queryByText(/On the map/)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Your layover in London (LHR). Open layover' }));
  expect(mockPush.mock.calls).toEqual([['/layover/s1']]);
  expect(screen.queryByText('Layover in London (LHR)')).toBeNull(); // once, and not again as a row of the list
});
