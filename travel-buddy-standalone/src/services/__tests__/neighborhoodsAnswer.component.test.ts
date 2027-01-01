/** The neighborhood requests end without an answer, so that no spinner stands for ever. */
import { freshToken } from '../apiToken.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';
import { fetchCityNeighborhoods, fetchNeighborhoodMatch, runLocationCheck, setTripAreaPreferences } from '../neighborhoods.ts';

// NOTE: intentional stub. The real module builds a Supabase client from env; only the configured flag is read here.
jest.mock('../../lib/supabase.ts', () => ({ isSupabaseConfigured: true, supabase: null }));
jest.mock('../apiToken.ts', () => ({ ...jest.requireActual('../apiToken.ts'), freshToken: jest.fn() }));

const originalFetch = global.fetch, originalBase = process.env.EXPO_PUBLIC_API_BASE_URL;
const mockFetch = jest.fn();
const silent = () => new Promise(() => {});

beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  global.fetch = mockFetch.mockReset();
  jest.mocked(freshToken).mockReset().mockResolvedValue('tok');
});
afterEach(() => { jest.useRealTimers(); });
afterAll(() => {
  global.fetch = originalFetch;
  if (originalBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = originalBase;
});

function watch<T>(asked: Promise<T>) {
  const seen: { answer?: T } = {};
  void asked.then((answer) => { seen.answer = answer; });
  return seen;
}

/** The server asks the map service twice for a city it does not have yet, up to 25 seconds each time. */
const CASES: [string, () => Promise<unknown>, number, unknown][] = [
  ['the areas of a city', () => fetchCityNeighborhoods('Lisbon', 38.7, -9.1), 60, null],
  ['the ranked areas of a trip', () => fetchNeighborhoodMatch('t1'), 60, null],
  ['the wishes for a trip', () => setTripAreaPreferences('t1', { sleepVsPlay: 'close' }), 10, false],
  ['the check of a place', () => runLocationCheck('t1', { lat: 1, lng: 2 }), 10, null],
];

describe.each(CASES)('%s', (_name, ask, seconds, nothing) => {
  it(`waits ${seconds} seconds for a silent server`, async () => {
    mockFetch.mockImplementation(silent);
    const seen = watch(ask());
    await jest.advanceTimersByTimeAsync(seconds * 1_000 - 500);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(seen).not.toHaveProperty('answer');
    await jest.advanceTimersByTimeAsync(1_000);
    expect(seen).toHaveProperty('answer', nothing);
    expect(mockFetch.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it('sends nothing after its time ran out while the sign-in was renewed', async () => {
    let renew!: (token: string) => void;
    jest.mocked(freshToken).mockImplementation(() => new Promise((resolve) => { renew = resolve; }));
    const seen = watch(ask());
    await jest.advanceTimersByTimeAsync(seconds * 1_000 + 500);
    expect(seen).toHaveProperty('answer', nothing);
    renew('tok');
    await jest.advanceTimersByTimeAsync(10);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

it('does not save the wishes of one account for the next one', async () => {
  setDiscoveryViewerFromSession('alice');
  jest.mocked(freshToken).mockImplementation(async () => { setDiscoveryViewerFromSession('bob'); return 'bob-token'; });
  expect(await setTripAreaPreferences('t1', { sleepVsPlay: 'close' })).toBe(false);
  expect(mockFetch).not.toHaveBeenCalled();
  _resetDiscoveryViewerScopeForTests();
});

it('hands on what the server answers, signed with the current token', async () => {
  mockFetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ areas: [] }) });
  expect(await fetchCityNeighborhoods('São Paulo', 1, 2)).toEqual({ areas: [] });
  expect(mockFetch).toHaveBeenCalledWith('https://api.test/api/cities/neighborhoods?city=S%C3%A3o%20Paulo&lat=1&lng=2', expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer tok' }) }));
  expect(await setTripAreaPreferences('t1', { sleepVsPlay: null })).toBe(true);
  expect(mockFetch.mock.calls[1][1]).toMatchObject({ method: 'PUT', body: JSON.stringify({ sleepVsPlay: null }) });
});
