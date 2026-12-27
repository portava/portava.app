import { act, renderHook, waitFor } from '@testing-library/react-native';
import { fetchPlacesFromApi, usePlaceSearch } from '../usePlaceSearch.ts';
import { usePopularCities } from '../usePopularCities.ts';

/**
 * The popular cities and the place search need no account, and the point they are asked with is where the phone is. An
 * address is written down on its way, so it says no more than which square kilometre that is.
 */
const PHONE = { lat: -31.246813, lng: 98.135792 };
const originalFetch = global.fetch;
const asked: URL[] = [];

beforeEach(() => {
  asked.length = 0;
  global.fetch = jest.fn(async (url: string) => {
    asked.push(new URL(url, 'https://api.invalid'));
    return { ok: true, json: async () => ({ places: [] }) } as Response;
  }) as unknown as typeof fetch;
});
afterEach(() => { global.fetch = originalFetch; });

function expectRounded(path: string) {
  expect(asked.map((url) => [url.pathname, url.searchParams.get('lat'), url.searchParams.get('lng')])).toEqual([[path, '-31.25', '98.14']]);
}

it('asks for popular cities with a rounded position', async () => {
  await renderHook(() => usePopularCities({ ...PHONE, limit: 7 }));
  await waitFor(() => expect(asked).toHaveLength(1));
  expectRounded('/api/locations/popular');
});

it('searches for places with a rounded position', async () => {
  await fetchPlacesFromApi('rounded one', PHONE);
  expectRounded('/api/places/search');
});

it('searches for places while typing with a rounded position', async () => {
  jest.useFakeTimers();
  try {
    await renderHook(() => usePlaceSearch('rounded two', PHONE));
    await act(async () => { jest.advanceTimersByTime(350); });
    expectRounded('/api/places/search');
  } finally { jest.useRealTimers(); }
});

it('sends no position when there is none', async () => {
  await fetchPlacesFromApi('rounded three');
  expect(asked[0]!.searchParams.has('lat')).toBe(false);
  expect(asked[0]!.searchParams.has('lng')).toBe(false);
});
