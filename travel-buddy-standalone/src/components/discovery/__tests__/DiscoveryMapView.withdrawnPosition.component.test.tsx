/**
 * The map inside Discover keeps the last camera centre. When that is where the phone was, and the traveler has
 * withdrawn their location, the travelers search must not go on with it (roadmap 278). The search hook is real.
 */
import React from 'react';
import { AppState } from 'react-native';
import { act, render } from '@testing-library/react-native';
import { answerPermissionWith } from '../../../hooks/positionHeld.ts';
import { getMapTravelers } from '../../../services/mapTravelers.ts';

// NOTE: the native map; `Map` keeps its props so that a camera report can be sent.
jest.mock('@maplibre/maplibre-react-native', () => {
  const RN = jest.requireActual('react-native');
  const holder: { onRegionDidChange?: (e: unknown) => void } = {};
  const Map = (props: { children?: React.ReactNode; onRegionDidChange?: (e: unknown) => void }) => {
    holder.onRegionDidChange = props.onRegionDidChange;
    return <RN.View>{props.children}</RN.View>;
  };
  return { Map, Camera: () => null, Marker: () => null, __holder: holder };
});
// NOTE: intentionally exhaustive — the request is what is under test.
jest.mock('../../../services/mapTravelers.ts', () => ({ getMapTravelers: jest.fn() }));
// NOTE: intentionally exhaustive — native markers, not under test.
jest.mock('../TravelerMapLayer', () => ({ TravelerClusterMarkers: () => null }));
// NOTE: intentionally exhaustive — native card, not under test.
jest.mock('../TravelerPreviewCard', () => ({ TravelerPreviewCard: () => null }));

import { DiscoveryMapView } from '../DiscoveryMapView';

/** The phone's answer, which useActiveLocation passes on. */
const permission = jest.fn();
const search = getMapTravelers as jest.Mock;
const HERE = { userLat: 30.267153, userLng: -97.743057 };
const NOWHERE = { userLat: null, userLng: null };
/** The middle of the city, some kilometers away from the phone. */
const CITY = { fallbackLat: 30.4, fallbackLng: -97.9 };

let apps: ((state: string) => void)[] = [];
const app = (state: string) => act(async () => { for (const tell of [...apps]) tell(state); });
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const camera = (lng: number, lat: number) => act(async () => {
  jest.requireMock('@maplibre/maplibre-react-native').__holder.onRegionDidChange({ nativeEvent: { zoom: 14, center: [lng, lat] } });
});
const map = (user: { userLat: number | null; userLng: number | null }) =>
  <DiscoveryMapView places={[]} onSelectPlace={() => {}} {...CITY} {...user} />;
const sent = () => search.mock.calls.map(([lat, lng]) => [lat, lng]);

beforeEach(() => {
  jest.useFakeTimers();
  apps = [];
  answerPermissionWith(permission);
  permission.mockReset().mockResolvedValue('granted');
  search.mockReset().mockResolvedValue({ ok: true, data: [] });
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((type: string, listener: (state: string) => void) => {
    if (type === 'change') apps.push(listener);
    return { remove: () => { apps = apps.filter((other) => other !== listener); } };
  }) as never);
});
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

/** "Center map on my location", then Settings, where the location is set to Never, and back. */
async function withdraw() {
  const view = await render(map(HERE));
  await wait(0);
  await camera(HERE.userLng, HERE.userLat);
  await wait(50_000);
  expect(sent()).toContainEqual([30.27, -97.74]);
  await app('background');
  await wait(60_000);
  search.mockClear();
  permission.mockResolvedValue('denied');
  await app('active');
  await view.rerender(map(NOWHERE));
}

it('searches around the city, not where the phone was, once the location is withdrawn', async () => {
  await withdraw();
  await wait(120_000);
  expect(sent().length).toBeGreaterThan(0);
  expect(new Set(sent().map(String))).toEqual(new Set([`${CITY.fallbackLat},${CITY.fallbackLng}`]));
  // The map reports the same camera again, for instance after it was resized.
  search.mockClear();
  await camera(HERE.userLng, HERE.userLat);
  await wait(60_000);
  expect(new Set(sent().map(String))).toEqual(new Set([`${CITY.fallbackLat},${CITY.fallbackLng}`]));
});

it('follows the map again when the traveler moves it somewhere else', async () => {
  await withdraw();
  await camera(-97.6, 30.5);
  await wait(60_000);
  expect(sent()).toContainEqual([30.5, -97.6]);
});
