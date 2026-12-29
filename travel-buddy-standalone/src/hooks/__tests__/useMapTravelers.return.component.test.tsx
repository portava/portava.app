/**
 * Coming back from Settings, where a traveler may just have withdrawn their location: the list of travelers nearby must
 * not be asked for with the position that was theirs a moment ago (roadmap 278).
 */
import React from 'react';
import { AppState, Text } from 'react-native';
import { act, render } from '@testing-library/react-native';
import { checkLocationPermission } from '../../services/locationPermission.ts';
import { useMapTravelers } from '../useMapTravelers.ts';

// NOTE: intentionally exhaustive — the hook reads only the permission.
jest.mock('../../services/locationPermission.ts', () => ({ checkLocationPermission: jest.fn() }));
// NOTE: intentionally exhaustive — the request is what is under test.
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: null }));
// NOTE: intentionally exhaustive — a signed-in traveler.
jest.mock('../../services/apiToken.ts', () => ({ freshToken: async () => 'token', refreshedToken: async () => 'token' }));

const permission = checkLocationPermission as jest.Mock;
const asked: string[] = [];
let change: (state: string) => void = () => {};
function Page({ lat, lng }: { lat: number | null; lng: number | null }) {
  useMapTravelers({ lat, lng, enabled: true });
  return <Text>map</Text>;
}
const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
const away = async () => {
  await act(async () => { change('background'); });
  await wait(60_000);
  asked.length = 0;
};

const base = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  jest.useFakeTimers();
  asked.length = 0;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, listener: (state: string) => void) => {
    change = listener;
    return { remove: () => {} };
  }) as never);
  global.fetch = jest.fn(async (url: string) => { asked.push(url); return { ok: true, json: async () => ({ travelers: [] }) }; }) as never;
});
afterEach(() => {
  if (base === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL; else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('asks with no more than about a kilometer of the position', async () => {
  await render(<Page lat={30.267153} lng={-97.743057} />);
  await wait(0);
  expect(asked).toEqual(['https://api.test/api/map/travelers?lat=30.27&lng=-97.74&radiusKm=50']);
});

it('asks nothing with a position that was withdrawn while away', async () => {
  const view = await render(<Page lat={30.267153} lng={-97.743057} />);
  await wait(0);
  await away();
  permission.mockResolvedValue('denied');
  await act(async () => { change('active'); });
  await wait(0);
  await view.rerender(<Page lat={null} lng={null} />); // LocationContext takes the position away
  await wait(120_000);
  expect(asked).toEqual([]);
});

it('still refreshes at once when the permission stands, and shortly after for a city that was chosen', async () => {
  await render(<Page lat={13.75} lng={100.5} />);
  await wait(0);
  await away();
  permission.mockResolvedValue('granted');
  await act(async () => { change('active'); });
  await wait(0);
  expect(asked).toHaveLength(1);
  await away();
  permission.mockResolvedValue('denied');
  await act(async () => { change('active'); });
  await wait(1_000);
  expect(asked).toHaveLength(1);
});
