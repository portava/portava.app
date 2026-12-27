import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react-native';
import * as ExpoLocation from 'expo-location';
import { GlobalPlacePicker } from '../../components/selectors/GlobalPlacePicker.tsx';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { getCurrentGps } from '../../services/location.ts';
import { fetchPlacesFromApi, usePlaceSearch } from '../usePlaceSearch.ts';
import { usePopularCities } from '../usePopularCities.ts';

// NOTE: intentionally exhaustive, the real one reads the native safe area.
jest.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
// NOTE: intentionally exhaustive, the real module needs the native one.
jest.mock('expo-location', () => ({ getForegroundPermissionsAsync: jest.fn(), getLastKnownPositionAsync: jest.fn() }));
// NOTE: intentionally exhaustive, the phone's position; the picker asks this module for nothing else.
jest.mock('../../services/location.ts', () => ({ getCurrentGps: jest.fn() }));

/**
 * The popular cities, the place search and the question which town a point is in need no account, and the point they are
 * asked with is where the phone is. An address is written down on its way, so it says no more than which square kilometre
 * that is.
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

describe('the place picker asks which town the phone is in with a rounded position', () => {
  const reverse = () => asked.filter((url) => url.pathname === '/api/places/reverse').map((url) => url.search);
  /** Every address with a finer point, whichever question it belongs to. */
  const exact = () => asked.map(String).filter((url) => /\d\.\d{3}/.test(url));

  it('as soon as it opens', async () => {
    jest.mocked(ExpoLocation.getForegroundPermissionsAsync).mockResolvedValue({ granted: true } as never);
    jest.mocked(ExpoLocation.getLastKnownPositionAsync).mockResolvedValue({ coords: { latitude: PHONE.lat, longitude: PHONE.lng } } as never);
    await render(<GlobalPlacePicker visible allowGPS={false} onSelect={jest.fn()} onClose={jest.fn()} />);
    await waitFor(() => expect(reverse()).toHaveLength(1));
    expect(reverse()).toEqual(['?lat=-31.25&lng=98.14']);
    expect(exact()).toEqual([]);
  });

  it('when the person presses "Use my current location"; a choice without a town keeps the exact point', async () => {
    jest.mocked(ExpoLocation.getForegroundPermissionsAsync).mockResolvedValue({ granted: false } as never);
    jest.mocked(getCurrentGps).mockResolvedValue({ granted: true, ...PHONE, accuracyMeters: 5 });
    setDiscoveryViewerFromSession(null);
    const onSelect = jest.fn();
    await render(<GlobalPlacePicker visible onSelect={onSelect} onClose={jest.fn()} />);
    await fireEvent.press(screen.getByText('Use my current location'));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(expect.objectContaining(PHONE)));
    expect(reverse()).toEqual(['?lat=-31.25&lng=98.14']);
    expect(exact()).toEqual([]);
  });
});
