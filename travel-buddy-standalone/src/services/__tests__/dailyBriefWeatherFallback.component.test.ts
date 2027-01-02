/**
 * The daily brief's last-known-weather fallback reads where the server writes,
 * and gives a saved summary back only to the person, trip and day it was for.
 *
 * FIRST DEFECT. GET /api/trips/:tripId/daily-brief answers
 * `{ access: "full", brief: { …, weatherSummary } }` (artifacts/api-server/src/
 * routes/dailyBrief.ts). `fetchDailyBrief` looked for `data.weatherSummary` —
 * a key the response never has — so it never saved a summary, and on a day
 * Open-Meteo was down it "restored" one onto the top level, where
 * DailyBriefCard (which reads `brief.weatherSummary`) never looks. The
 * traveller lost the weather line exactly when the fallback existed to keep it.
 *
 * SECOND DEFECT. The summary was saved as bare text under the requested trip
 * id alone. The next account on the phone, the next day's brief, and a brief
 * the server built from a different active trip were all given it, and it
 * stayed on the device after membership or the account was gone.
 *
 * Only `fetch` and the token are faked; AsyncStorage is the official jest mock
 * (jest.config moduleNameMapper).
 *
 * NOTE: named `.component.test.ts` so the jest `test:component` pattern runs it.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

// NOTE: intentionally exhaustive — the service lazy-requires AsyncStorage's `.default`
// (the ESM shape the app bundle gives it); the official jest mock is CommonJS with
// no `.default`, so that same mock object is exposed as the ESM default here.
jest.mock('@react-native-async-storage/async-storage', () => {
  const m = jest.requireActual('@react-native-async-storage/async-storage/jest/async-storage-mock');
  return { __esModule: true, default: m };
});
// NOTE: intentionally exhaustive — the real module builds a Supabase client at
// import time; the service reads only the configured flag.
jest.mock('../../lib/supabase', () => ({ isSupabaseConfigured: true, supabase: null }));
const mockFreshToken = jest.fn<Promise<string | null>, []>();
// NOTE: intentionally exhaustive — the token helper is the only export used.
jest.mock('../apiToken', () => ({ freshToken: () => mockFreshToken() }));

const fetchMock = jest.fn();
let service: typeof import('../intelligence.ts');
let scope: typeof import('../discoveryViewerScope.ts');

/** A token naming `user`, the way a Supabase access token does. */
const tokenFor = (user: string) => `h.${btoa(JSON.stringify({ sub: user }))}.s`;
const signIn = (user: string) => {
  mockFreshToken.mockResolvedValue(tokenFor(user));
  scope.setDiscoveryViewerFromSession(user);
};
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeAll(() => {
  process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';
  service = require('../intelligence.ts');
  scope = require('../discoveryViewerScope.ts');
});
beforeEach(async () => {
  fetchMock.mockReset();
  (globalThis as any).fetch = fetchMock;
  signIn('ann');
  await settle();
  await AsyncStorage.clear();
});

const DAY = '2027-01-01';
const tokyo = { date: DAY, activeTripId: 'trip-1', destination: 'Tokyo', weatherSummary: 'Light rain, 18°C' };
const reply = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
const answer = (brief: Record<string, unknown>) => reply({ access: 'full', brief });
const weatherKeys = async () => (await AsyncStorage.getAllKeys()).filter((k) => k.startsWith('weather_summary:'));
/** Read once with weather, so there is a last known summary. */
async function saved() {
  fetchMock.mockResolvedValue(answer({ ...tokyo }));
  expect((await service.fetchDailyBrief('trip-1', DAY)).ok).toBe(true);
  await settle();
  expect(await weatherKeys()).toHaveLength(1);
}
/** The weather shown when the server answers `over` with no weather of its own. */
async function shownFor(over: Record<string, unknown> = {}, date = DAY) {
  fetchMock.mockResolvedValue(answer({ ...tokyo, weatherSummary: null, ...over }));
  return (await service.fetchDailyBrief('trip-1', date)).data.brief.weatherSummary;
}

describe('fetchDailyBrief — weather fallback', () => {
  it('restores the last known summary INTO the brief when the same brief has none', async () => {
    await saved();
    expect(await shownFor()).toBe('Light rain, 18°C');
  });

  it('never gives one account the summary saved for another', async () => {
    await saved();
    // A cold start: what Ann saved is still on the phone, no account change was seen, and only the token says who asks.
    const left = await AsyncStorage.getItem('weather_summary:trip-1');
    scope._resetDiscoveryViewerScopeForTests();
    await settle();
    await AsyncStorage.setItem('weather_summary:trip-1', left!);
    mockFreshToken.mockResolvedValue(tokenFor('bob'));
    expect(await shownFor()).toBeNull();
  });

  it('never shows one day\'s weather on another day', async () => {
    await saved();
    expect(await shownFor({ date: '2027-01-02' }, '2027-01-02')).toBeNull();
  });

  it('never shows the weather of a trip the server no longer selects, or of an old destination', async () => {
    await saved();
    expect(await shownFor({ activeTripId: 'trip-2', destination: 'Hanoi' })).toBeNull();
    expect(await shownFor({ destination: 'Osaka' })).toBeNull();
    expect(await shownFor()).toBe('Light rain, 18°C'); // a miss does not destroy the right day's value
  });

  it('discards a value saved before summaries named their owner', async () => {
    await AsyncStorage.setItem('weather_summary:trip-1', 'Sunny, 24°C');
    expect(await shownFor()).toBeNull();
    await settle();
    expect(await weatherKeys()).toEqual([]);
  });
});

describe('retiring saved weather', () => {
  it.each([
    ['GET', { access: 'access_denied', denialReason: 'not_a_member', brief: null }, () => service.fetchDailyBrief('trip-1', DAY)],
    ['refresh', { access: 'access_denied', brief: null }, () => service.refreshDailyBrief('trip-1', DAY)],
  ])('a refusal on %s removes this trip\'s summary and nothing else', async (_name, body, ask) => {
    await saved();
    await AsyncStorage.setItem('weather_summary:trip-9', 'kept');
    await AsyncStorage.setItem('unrelated', 'kept');
    fetchMock.mockResolvedValue(reply(body));
    await ask();
    await settle();
    expect([...(await AsyncStorage.getAllKeys())].sort()).toEqual(['unrelated', 'weather_summary:trip-9']);
  });

  it.each(['db_error', 'unexpected_error'])('an unreadable membership (%s) keeps it', async (denialReason) => {
    await saved();
    fetchMock.mockResolvedValue(reply({ access: 'access_denied', denialReason, brief: null }));
    await service.fetchDailyBrief('trip-1', DAY);
    await settle();
    expect(await weatherKeys()).toHaveLength(1);
  });

  it('a success that was already on its way cannot save again after a refusal', async () => {
    let finish!: (r: unknown) => void;
    fetchMock.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    const older = service.fetchDailyBrief('trip-1', DAY);
    await settle();
    fetchMock.mockResolvedValue(reply({ access: 'access_denied', denialReason: 'not_a_member', brief: null }));
    await service.fetchDailyBrief('trip-1', DAY);
    finish(answer({ ...tokyo }));
    await older;
    await settle();
    expect(await weatherKeys()).toEqual([]);
  });

  it('an account change removes every trip\'s summary, leaves other storage, and refuses a late save', async () => {
    await saved();
    await AsyncStorage.setItem('unrelated', 'kept');
    let finish!: (r: unknown) => void;
    fetchMock.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    const older = service.fetchDailyBrief('trip-2', DAY);
    await settle();
    signIn('bob');
    finish(answer({ ...tokyo }));
    expect(await older).toEqual(expect.objectContaining({ ok: false, error: 'viewer_changed' }));
    await settle();
    expect(await AsyncStorage.getAllKeys()).toEqual(['unrelated']);
  });

  it('a block or dismissal by the same account keeps it', async () => {
    await saved();
    scope.invalidateDiscoveryCaches();
    await settle();
    expect(await shownFor()).toBe('Light rain, 18°C');
  });
});

describe('whose request it is', () => {
  it('a tap made by one account is never sent with the next account\'s token', async () => {
    let giveToken!: (t: string) => void;
    mockFreshToken.mockReturnValueOnce(new Promise((r) => { giveToken = r; }));
    const tap = service.dismissBriefRecommendation('trip-1', 'rec_culture', 'culture');
    signIn('bob');
    giveToken(tokenFor('bob'));
    expect((await tap).ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
