import { act, renderHook, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useActiveLocation } from '../useActiveLocation.ts';
import { EMPTY_PLACE } from '../activeLocation.state.ts';
import { forgetUnsentCity } from '../activeLocation.unsent.ts';
import { permissionNow, positionGoneFor } from '../positionHeld.ts';
import { getCurrentGps, checkLocationPermission, reverseGeocodeToPlace } from '../../services/location.ts';
import { invalidateDiscoveryCaches, setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
import { freshToken } from '../../services/apiToken.ts';
import { telegraphRealtime, type RealtimeStatus } from '../../services/telegraphRealtimeService.ts';
import {
  seedObservedOwnerSession, disposeObservedOwnerSession, emitObservedAuthEvent, observedOwnerSession,
} from '../../services/__tests__/observedOwnerSessionFixture.ts';

// NOTE: the SDK transport exposes the same subscription to the real session observer and this hook.
jest.mock('../../lib/supabase.ts', () => {
  const listeners = new Set();
  return { isSupabaseConfigured: true, supabase: { auth: {
    listeners, onAuthStateChange: (listener: unknown) => {
      listeners.add(listener);
      return { data: { subscription: { unsubscribe: () => listeners.delete(listener) } } };
    },
  } } };
});
jest.mock('../../services/apiToken.ts', () => ({ ...jest.requireActual('../../services/apiToken.ts'), freshToken: jest.fn() }));
jest.mock('../../lib/cryptoIdentity.ts', () => ({
  ...jest.requireActual('../../lib/cryptoIdentity.ts'), getRegisteredDeviceId: async () => 'fixture-device',
}));
jest.mock('../../services/location.ts', () => ({
  ...jest.requireActual('../../services/location.ts'),
  getCurrentGps: jest.fn(), reverseGeocodeToPlace: jest.fn(), checkLocationPermission: jest.fn(),
}));

const token = jest.mocked(freshToken);
const perm = jest.mocked(checkLocationPermission);
const gps = jest.mocked(getCurrentGps);
const reverse = jest.mocked(reverseGeocodeToPlace);
const fix = { lat: 41, lng: -8, accuracyMeters: 15 };
const city = { ...EMPTY_PLACE, id: 'city', city: 'Test City', name: 'Test City', lat: 7, lng: 10 };
const response = (data: object) => ({ ok: true, status: 200, json: async () => data } as Response);
const writes: Record<string, unknown>[] = [];
let stored: object | null;
/** Everyone who listens, as on a phone: the screen, and a read that is asked again. */
const stateListeners = new Set<(state: AppStateStatus) => void>();
const stateChange = (state: AppStateStatus) => { for (const listener of [...stateListeners]) listener(state); };
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
let offline = false;
let serverDate: string | undefined;
let connection: ((status: RealtimeStatus) => void) | undefined;
/** The clock that only goes forward. Between two tests so much passes that no request of the one can still count in the next. */
const steady = performance.now.bind(performance);
let passed = 0;
performance.now = () => steady() + passed;
afterAll(() => { performance.now = steady; });

beforeEach(async () => {
  passed += 3_600_000;
  await AsyncStorage.clear();
  await forgetUnsentCity('first'); // also what the app remembers of the test before
  offline = false;
  serverDate = undefined;
  connection = undefined;
  jest.spyOn(telegraphRealtime, 'onStatus').mockImplementation(listener => {
    connection = listener;
    listener('idle');
    return () => { connection = undefined; };
  });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://location.invalid';
  stateListeners.clear();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((event, callback) => {
    const listener = callback as (state: AppStateStatus) => void;
    if (event === 'change') stateListeners.add(listener);
    return { remove: () => { stateListeners.delete(listener); } };
  });
  setDiscoveryViewerFromSession('first');
  const session = seedObservedOwnerSession('first', 'one');
  token.mockReset().mockResolvedValue(session.access_token);
  perm.mockReset().mockResolvedValue('granted');
  gps.mockReset().mockResolvedValue({ ...fix, granted: true });
  reverse.mockReset().mockResolvedValue({ ...city, lat: fix.lat, lng: fix.lng });
  writes.length = 0;
  stored = null;
  jest.spyOn(global, 'fetch').mockImplementation(async (url, options) => {
    if (offline) throw new TypeError('Network request failed');
    if (options?.method === 'POST') writes.push(JSON.parse(String(options.body)));
    const answer = response(String(url).endsWith('/location-state') ? { ok: true, locationState: stored } : {});
    return serverDate ? { ...answer, headers: { get: () => serverDate } as unknown as Headers } : answer;
  });
});

afterEach(() => {
  disposeObservedOwnerSession();
  setDiscoveryViewerFromSession(null);
  if (base == null) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = base;
  jest.restoreAllMocks();
});

async function mount() {
  const hook = await renderHook(() => useActiveLocation());
  await act(async () => { emitObservedAuthEvent('INITIAL_SESSION', observedOwnerSession('first', 'one')); });
  await waitFor(() => expect(hook.result.current.locationState.permissionStatus).not.toBe('unknown'));
  return hook;
}

it('drops a restored device fix when permission is withdrawn, including the coordinate on the place', async () => {
  stored = { coords: fix, coordsPrecision: 'precise', place: city };
  const hook = await mount();
  expect(token).toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/api/me/location-state'), expect.anything());
  expect(hook.result.current.locationState.source).toBe('last_known');
  perm.mockResolvedValue('denied');
  await act(async () => { await hook.result.current.refreshLocation(); });
  expect(hook.result.current.locationState).toMatchObject({
    ok: false, source: 'none', coords: null, coordsPrecision: null, permissionStatus: 'denied',
    place: { lat: null, lng: null },
  });
  expect(gps).not.toHaveBeenCalled();
  expect(writes).toEqual([expect.objectContaining({ coords: null, permissionStatus: 'denied' })]);
});

it('never treats a previous GPS fix as the coordinates of a restored manual city', async () => {
  stored = { coords: fix, source: 'manual_city', manualCity: 'Kyoto', manualCountry: 'Japan' };
  perm.mockResolvedValue('denied');
  const hook = await mount();
  expect(hook.result.current.locationState).toMatchObject({
    source: 'manual_city', coords: null, place: { city: 'Kyoto', lat: null, lng: null },
  });
  await act(async () => { await hook.result.current.setManualCity(city); });
  await act(async () => { await hook.result.current.refreshLocation(); });
  expect(hook.result.current.locationState).toMatchObject({ source: 'manual_city', coords: { lat: 7, lng: 10 } });
  await act(async () => { await hook.result.current.clearManualCity(); });
  expect(hook.result.current.locationState).toMatchObject({ ok: false, source: 'none', coords: null });
});

it('rechecks a granted session after background without silently requesting GPS', async () => {
  const hook = await mount();
  await act(async () => { await hook.result.current.requestLocation(); });
  expect(hook.result.current.locationState.coords).toMatchObject(fix);
  perm.mockResolvedValue('denied');
  await act(async () => { stateChange('background'); stateChange('active'); stateChange('active'); });
  expect(hook.result.current.locationState.coords).toBeNull();
  expect(hook.result.current.locationState.place.lat).toBeNull();
  expect(gps).toHaveBeenCalledTimes(1);
  expect(writes.filter(w => w.coords === null)).toHaveLength(1);
});

it('says that a position of the phone is held until it is withdrawn, and not that a chosen city is one', async () => {
  const hook = await mount();
  expect(positionGoneFor()).toBeGreaterThan(0);
  await act(async () => { await hook.result.current.requestLocation(); });
  expect(positionGoneFor()).toBe(0);
  expect(await permissionNow()).toBe('granted');
  perm.mockResolvedValue('denied');
  expect(await permissionNow()).toBe('denied');
  const before = Date.now();
  await act(async () => { stateChange('background'); stateChange('active'); });
  const now = jest.spyOn(Date, 'now').mockReturnValue(before + 10_000);
  expect(positionGoneFor()).toBeGreaterThan(5_000);
  now.mockRestore();
  await act(async () => { await hook.result.current.setManualCity(city); });
  expect(hook.result.current.locationState.coords).toMatchObject({ lat: 7, lng: 10 });
  (jest.spyOn(Date, 'now')).mockReturnValue(before + 10_000);
  expect(positionGoneFor()).toBeGreaterThan(5_000);
});

it.each(['next', 'first'])('drops late GPS after a new login for %s', async viewer => {
  const hook = await mount();
  let resolve!: (data: typeof city) => void;
  reverse.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  let pending!: Promise<void>;
  await act(async () => { pending = hook.result.current.refreshLocation(); });
  expect(reverse).toHaveBeenCalledTimes(1);
  await act(async () => {
    setDiscoveryViewerFromSession(viewer);
    const next = observedOwnerSession(viewer, 'two');
    token.mockResolvedValue(next.access_token);
    emitObservedAuthEvent('SIGNED_IN', next);
    resolve(city);
    await pending;
  });
  expect(hook.result.current.locationState.coords).toBeNull();
  expect(hook.result.current.isLoading).toBe(false);
  expect(writes).toHaveLength(0);
});

it('does not overwrite a city picked while a location request is pending', async () => {
  const hook = await mount();
  let resolve!: (data: typeof city) => void;
  reverse.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  let pending!: Promise<void>;
  await act(async () => { pending = hook.result.current.requestLocation(); });
  await act(async () => { await hook.result.current.setManualCity(city); resolve(city); await pending; });
  expect(hook.result.current.locationState.source).toBe('manual_city');
  expect(writes.map(w => w.source)).toEqual(['manual_city']);
});

it('keeps a single foreground request and persists only a confirmed device fix for this login', async () => {
  const hook = await mount();
  await act(async () => { await Promise.all([hook.result.current.refreshLocation(), hook.result.current.refreshLocation()]); });
  expect(gps).toHaveBeenCalledTimes(1);
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ source: 'gps_fresh', coords: { lat: 41, lng: -8 } });
});

it('never publishes GPS if permission is withdrawn during geocoding', async () => {
  const hook = await mount();
  reverse.mockImplementationOnce(async () => { perm.mockResolvedValue('denied'); return city; });
  await act(async () => { await hook.result.current.refreshLocation(); });
  expect(gps).toHaveBeenCalledWith({ prompt: false });
  expect(hook.result.current.locationState).toMatchObject({ permissionStatus: 'denied', coords: null });
  expect(writes).toEqual([expect.objectContaining({ coords: null, permissionStatus: 'denied' })]);
});

it('does not send a location using credentials for another login', async () => {
  const hook = await mount();
  token.mockResolvedValue(observedOwnerSession('other', 'two').access_token);
  await act(async () => { await hook.result.current.setManualCity(city); });
  expect(writes).toEqual([]);
});

it('discards a late location read after another owner has restored their city', async () => {
  let resolve!: (data: Response) => void;
  jest.mocked(fetch).mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const hook = await renderHook(() => useActiveLocation());
  await act(async () => { emitObservedAuthEvent('INITIAL_SESSION', observedOwnerSession('first', 'one')); });
  await waitFor(() => expect(resolve).toBeDefined());
  stored = { manualCity: 'Kyoto' };
  await act(async () => {
    setDiscoveryViewerFromSession('next');
    const next = observedOwnerSession('next', 'two');
    token.mockResolvedValue(next.access_token);
    emitObservedAuthEvent('SIGNED_IN', next);
  });
  await waitFor(() => expect(hook.result.current.locationState.place.city).toBe('Kyoto'));
  await act(async () => { resolve(response({ locationState: { coords: fix, place: city } })); });
  expect(hook.result.current.locationState.place.city).toBe('Kyoto');
  expect(hook.result.current.locationState.coords).toBeNull();
});

describe('after a start without a server', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });
  const wait = (ms: number) => act(async () => { await jest.advanceTimersByTimeAsync(ms); });
  const reads = () => jest.mocked(fetch).mock.calls.filter(([url, options]) => String(url).endsWith('/location-state') && options?.method !== 'POST').length;
  const start = async () => {
    const hook = await renderHook(() => useActiveLocation());
    await act(async () => { emitObservedAuthEvent('INITIAL_SESSION', observedOwnerSession('first', 'one')); });
    await wait(1_000);
    return hook;
  };

  it.each([
    ['the server cannot be reached', () => { jest.mocked(fetch).mockRejectedValue(new TypeError('Network request failed')); }],
    ['the login cannot be renewed', () => { token.mockResolvedValue(null); }],
    ['another page answers in place of the server', () => { jest.mocked(fetch).mockResolvedValue({ ok: true, status: 200, json: async () => { throw new SyntaxError('<html>'); } } as unknown as Response); }],
  ])('restores the saved city by itself, although at first %s', async (_what, fail) => {
    const works = jest.mocked(fetch).getMockImplementation()!;
    fail();
    const hook = await start();
    expect(hook.result.current.locationState).toMatchObject({ source: 'none', permissionStatus: 'granted' });
    stored = { manualCity: 'Kyoto' };
    jest.mocked(fetch).mockImplementation(works);
    token.mockResolvedValue(observedOwnerSession('first', 'one').access_token);
    await wait(1_000);
    expect(hook.result.current.locationState).toMatchObject({ source: 'manual_city', place: { city: 'Kyoto' } });
    const settled = reads();
    await wait(300_000);
    expect(reads()).toBe(settled);
    expect(gps).not.toHaveBeenCalled();
  });

  it('does not put the saved city over one that was picked meanwhile', async () => {
    const works = jest.mocked(fetch).getMockImplementation()!;
    jest.mocked(fetch).mockRejectedValue(new TypeError('Network request failed'));
    const hook = await start();
    await act(async () => { await hook.result.current.setManualCity(city); });
    stored = { manualCity: 'Kyoto' };
    jest.mocked(fetch).mockImplementation(works);
    const before = reads();
    await wait(300_000);
    expect(hook.result.current.locationState.place.city).toBe('Test City');
    expect(reads()).toBe(before);
  });

  it('asks nothing more once the person has signed out', async () => {
    jest.mocked(fetch).mockRejectedValue(new TypeError('Network request failed'));
    await start();
    await act(async () => { setDiscoveryViewerFromSession(null); emitObservedAuthEvent('SIGNED_OUT', null); });
    const before = jest.mocked(fetch).mock.calls.length;
    await wait(300_000);
    expect(fetch).toHaveBeenCalledTimes(before);
  });
});

it('preserves the actual observation time on a cached reading and on restore after a later metadata edit', async () => {
  const observed = new Date(Date.now() - 90 * 60 * 1000).toISOString();
  stored = { coords: fix, coordsPrecision: 'precise', lastKnownAt: observed, updatedAt: new Date().toISOString() };
  const hook = await mount();
  expect(hook.result.current.locationState).toMatchObject({ freshness: 'stale', lastUpdatedAt: observed });
  const measured = Date.now() - 100000;
  gps.mockResolvedValueOnce({ ...fix, granted: true, cached: true, observedAtMs: measured });
  await act(async () => { await hook.result.current.refreshLocation(); });
  const at = new Date(measured).toISOString();
  expect(hook.result.current.locationState).toMatchObject({ lastUpdatedAt: at, source: 'gps_cached' });
  expect(writes[0]).toMatchObject({ coords: { observedAt: at } });
});

it('tells how long ago it asked for the position, also when finding it took a while and the measurement is older', async () => {
  const hook = await mount();
  const clock = jest.spyOn(Date, 'now'); const start = Date.now();
  gps.mockImplementationOnce(async () => { clock.mockReturnValue(start + 7_000); return { ...fix, granted: true, cached: true, observedAtMs: start - 60_000 }; });
  clock.mockReturnValue(start);
  try { await act(async () => { await hook.result.current.refreshLocation(); }); } finally { clock.mockRestore(); }
  expect(writes[0]).toMatchObject({ manualCity: null, coords: { askedAgoMs: 7_000, observedAt: new Date(start - 60_000).toISOString() } });
});

it('counts from the moment the permission was given, so that an older withdrawal that arrives meanwhile does not take the position', async () => {
  const hook = await mount();
  const clock = jest.spyOn(Date, 'now'); const start = Date.now();
  // The question stands for five seconds, and finding the position takes two more.
  gps.mockImplementationOnce(async () => { clock.mockReturnValue(start + 7_000); return { ...fix, granted: true, grantedAtMs: start + 5_000, observedAtMs: start + 6_000 }; });
  clock.mockReturnValue(start);
  try { await act(async () => { await hook.result.current.requestLocation(); }); } finally { clock.mockRestore(); }
  expect(writes[0]).toMatchObject({ coords: { askedAgoMs: 2_000 } });
});

describe('what the server did not hear', () => {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const kept = async () => (await Promise.all((await AsyncStorage.getAllKeys()).map(key => AsyncStorage.getItem(key)))).join();
  const goAway = () => act(async () => { stateChange('background'); });
  const comeBack = () => act(async () => { stateChange('active'); });
  const connected = () => act(async () => { connection?.('open'); });
  const signIn = (viewer: string, session: string) => act(async () => {
    setDiscoveryViewerFromSession(viewer);
    const next = observedOwnerSession(viewer, session);
    token.mockResolvedValue(next.access_token);
    emitObservedAuthEvent('SIGNED_IN', next);
  });
  const withdrawn = expect.objectContaining({ coords: null, permissionStatus: 'denied' });
  const porto = {
    ...EMPTY_PLACE, id: 'p', name: 'Porto', city: 'Porto', country: 'Portugal', countryCode: 'PT', address: 'Rua Test 1', lat: 41.1, lng: -8.6,
  };

  /** The position is on the server, then the permission goes while the server cannot be reached. */
  async function withdrawOffline() {
    stored = { coords: fix, coordsPrecision: 'approximate', place: city, lastKnownAt: ago(10), updatedAt: ago(10) };
    const hook = await mount();
    offline = true;
    perm.mockResolvedValue('denied');
    await goAway();
    await comeBack();
    expect(hook.result.current.locationState).toMatchObject({ coords: null, permissionStatus: 'denied' });
    expect(writes).toEqual([]);
    return hook;
  }
  async function chooseOffline() {
    const hook = await mount();
    offline = true;
    await act(async () => { await hook.result.current.setManualCity(porto); });
    expect(writes).toEqual([]);
    return hook;
  }

  it('sends a withdrawal again when the app comes back to the front, once', async () => {
    await withdrawOffline();
    offline = false;
    await goAway();
    await comeBack();
    await waitFor(() => expect(writes).toEqual([withdrawn]));
    await goAway();
    await comeBack();
    expect(writes).toHaveLength(1);
    expect(await kept()).toBe('');
  });

  it('sends a withdrawal again when the connection is back', async () => {
    await withdrawOffline();
    offline = false;
    await connected();
    await waitFor(() => expect(writes).toEqual([withdrawn]));
  });

  it('sends a withdrawal again at the next start, and keeps no position for it', async () => {
    const hook = await withdrawOffline();
    expect(await kept()).toMatch(/^\{"withdrawnAt":\d+\}$/);
    await hook.unmount();
    offline = false;
    const next = await mount();
    await waitFor(() => expect(writes).toEqual([withdrawn]));
    expect(next.result.current.locationState.coords).toBeNull();
  });

  it('keeps a withdrawal that the server refused', async () => {
    await withdrawOffline();
    offline = false;
    const answer = jest.mocked(fetch).getMockImplementation()!;
    jest.mocked(fetch).mockImplementation(async (url, options) => (options?.method === 'POST'
      ? { ok: false, status: 503, json: async () => ({}) } as Response : answer(url, options)));
    await goAway();
    await comeBack();
    expect(await kept()).toContain('withdrawnAt');
    jest.mocked(fetch).mockImplementation(answer);
    await connected();
    await waitFor(() => expect(writes).toEqual([withdrawn]));
  });

  it('withdraws the position of this phone at a start that finds the permission gone', async () => {
    stored = { coords: fix, coordsPrecision: 'precise', place: city, lastKnownAt: ago(10) };
    perm.mockResolvedValue('denied');
    await mount();
    await waitFor(() => expect(writes).toEqual([withdrawn]));
  });

  it('leaves the position of another phone alone at a start without permission', async () => {
    stored = { coords: fix, coordsPrecision: 'approximate', place: city, lastKnownAt: ago(10) };
    perm.mockResolvedValue('denied');
    await mount();
    await connected();
    expect(writes).toEqual([]);
  });

  it('lets a newer position of the same account win over an old withdrawal', async () => {
    await withdrawOffline();
    offline = false;
    stored = { coords: fix, coordsPrecision: 'approximate', lastKnownAt: ago(-1), updatedAt: ago(-1) };
    await connected();
    await waitFor(async () => expect(await kept()).toBe(''));
    expect(writes).toEqual([]);
  });

  it('compares by the clock of the server when that of the phone is wrong', async () => {
    await withdrawOffline();
    offline = false;
    // The server is an hour ahead: its position from ten minutes before the withdrawal looks newer than it.
    stored = { coords: fix, coordsPrecision: 'approximate', lastKnownAt: ago(-50), updatedAt: ago(-50) };
    serverDate = new Date(Date.now() + 3_600_000).toUTCString();
    await connected();
    await waitFor(() => expect(writes).toEqual([withdrawn]));
  });

  it('forgets a withdrawal once a new position of this phone was saved', async () => {
    const hook = await withdrawOffline();
    offline = false;
    perm.mockResolvedValue('granted');
    await act(async () => { await hook.result.current.requestLocation(); });
    expect(writes).toEqual([expect.objectContaining({ source: 'gps_fresh' })]);
    await connected();
    expect(writes).toHaveLength(1);
  });

  it('never sends the withdrawal of one account for another, and sends it when the first is back', async () => {
    await withdrawOffline();
    offline = false;
    await signIn('next', 'two');
    await goAway();
    await comeBack();
    await connected();
    expect(writes).toEqual([]);
    await signIn('first', 'three');
    await waitFor(() => expect(writes).toEqual([withdrawn]));
    const post = jest.mocked(fetch).mock.calls.filter(([, options]) => options?.method === 'POST').at(-1);
    expect(post?.[1]?.headers).toMatchObject({ Authorization: `Bearer ${observedOwnerSession('first', 'three').access_token}` });
  });

  it('keeps a withdrawal while a failed token refresh makes the login anonymous', async () => {
    stored = { coords: fix, coordsPrecision: 'approximate', place: city, lastKnownAt: ago(10) };
    await mount();
    setDiscoveryViewerFromSession(null);
    perm.mockResolvedValue('denied');
    await goAway();
    await comeBack();
    expect(writes).toEqual([]);
    setDiscoveryViewerFromSession('first');
    await connected();
    await waitFor(() => expect(writes).toEqual([withdrawn]));
  });

  it('shows a city chosen offline at the next start, and sends it when the connection is back', async () => {
    stored = { manualCity: 'Kyoto', manualCountry: 'Japan', manualSelectedAt: ago(60), updatedAt: ago(60) };
    const hook = await chooseOffline();
    expect(await kept()).not.toMatch(/41\.1|8\.6|Rua/);
    await hook.unmount();
    const next = await mount();
    expect(next.result.current.locationState).toMatchObject({ ok: true, source: 'manual_city', place: { city: 'Porto', country: 'Portugal' } });
    offline = false;
    await connected();
    await waitFor(() => expect(writes).toEqual([expect.objectContaining({ source: 'manual_city', manualCity: 'Porto', manualCountry: 'Portugal' })]));
    expect(writes[0]).not.toHaveProperty('coords');
    expect(await kept()).toBe('');
  });

  it('prefers the kept city to the older state of the server at a start with a connection', async () => {
    stored = { manualCity: 'Kyoto', manualCountry: 'Japan', manualSelectedAt: ago(60), updatedAt: ago(60) };
    const hook = await chooseOffline();
    await hook.unmount();
    offline = false;
    const next = await mount();
    expect(next.result.current.locationState.place.city).toBe('Porto');
    await waitFor(() => expect(writes).toEqual([expect.objectContaining({ manualCity: 'Porto' })]));
  });

  it.each([
    ['another city', () => ({ manualCity: 'Lima', manualSelectedAt: ago(-1), updatedAt: ago(-1) }), 'Lima'],
    ['no city any more', () => ({ manualCity: null, manualSelectedAt: ago(60), updatedAt: ago(-1) }), null],
  ])('does not overwrite a later choice on the server: %s', async (_what, later, shown) => {
    const hook = await chooseOffline();
    offline = false;
    stored = later();
    await connected();
    await waitFor(() => expect(hook.result.current.locationState.place.city).toBe(shown));
    expect(writes).toEqual([]);
    expect(await kept()).toBe('');
    await hook.unmount();
    const next = await mount();
    expect(next.result.current.locationState.place.city).toBe(shown);
    expect(writes).toEqual([]);
  });

  it('does not bring a city back that was cleared offline', async () => {
    stored = { manualCity: 'Kyoto', manualSelectedAt: ago(60), updatedAt: ago(60) };
    const hook = await mount();
    offline = true;
    await act(async () => { await hook.result.current.clearManualCity(); });
    await hook.unmount();
    offline = false;
    const next = await mount();
    expect(next.result.current.locationState.source).toBe('none');
    await waitFor(() => expect(writes).toEqual([{ manualCity: null, manualCountry: null }]));
  });

  it('sends a city chosen after an unsent withdrawal together with it, so that neither undoes the other', async () => {
    const hook = await withdrawOffline();
    offline = false;
    await act(async () => { await hook.result.current.setManualCity(porto); });
    expect(writes).toEqual([expect.objectContaining({ source: 'manual_city', manualCity: 'Porto', coords: null, permissionStatus: 'denied' })]);
    expect(await kept()).toBe('');
  });

  it('withdraws a position without touching a city that was chosen elsewhere', async () => {
    await withdrawOffline();
    offline = false;
    stored = { coords: fix, manualCity: 'Lima', manualSelectedAt: ago(-1), lastKnownAt: ago(10), updatedAt: ago(-1) };
    await connected();
    await waitFor(() => expect(writes).toEqual([{ coords: null, permissionStatus: 'denied', switchedOffAgoMs: expect.any(Number) }]));
  });

  it('forgets a kept city once the phone was located, also when that could not be saved', async () => {
    const hook = await chooseOffline();
    expect(await kept()).toContain('Porto');
    await act(async () => { await hook.result.current.requestLocation(); });
    expect(await kept()).toMatch(/^\{"positionAt":\d+\}$/);
  });

  /** Holds back the first request that `which` picks. The answer is what the server held when it was asked. */
  function holdFirst(which: 'GET' | 'POST') {
    const answer = jest.mocked(fetch).getMockImplementation()!;
    let release: (() => void) | undefined;
    jest.mocked(fetch).mockImplementation(async (url, options) => {
      const now = await answer(url, options);
      if ((options?.method ?? 'GET') === which && !release) await new Promise<void>(done => { release = done; });
      return now;
    });
    return { held: () => waitFor(() => expect(release).toBeDefined()), release: () => act(async () => { release?.(); }) };
  }
  /** A second screen with its own copy of the hook. `retry` is what the return of the connection starts in the first. */
  async function secondScreen() {
    const first = connection;
    const screen = await renderHook(() => useActiveLocation());
    await act(async () => { emitObservedAuthEvent('TOKEN_REFRESHED', observedOwnerSession('first', 'one')); });
    await waitFor(() => expect(screen.result.current.locationState.permissionStatus).not.toBe('unknown'));
    return { screen, retry: () => act(async () => { first?.('open'); }) };
  }
  const braga = { ...porto, id: 'b', name: 'Braga', city: 'Braga', lat: 41.5, lng: -8.4 };
  const chosenThere = (manualCity: string, manualCountry: string) => (
    { source: 'manual_city', manualCity, manualCountry, manualSelectedAt: ago(-1), updatedAt: ago(-1) });

  it.each([8, 60, 240])('withdraws its own position when the clock of the phone is %d seconds fast', async seconds => {
    await withdrawOffline();
    offline = false;
    perm.mockResolvedValue('granted');
    // The position carries the time of this phone, not that of the server.
    stored = { coords: fix, coordsPrecision: 'approximate', lastKnownAt: new Date(Date.now() - 1_000).toISOString(), updatedAt: ago(5) };
    serverDate = new Date(Date.now() - seconds * 1_000).toUTCString();
    await connected();
    await waitFor(() => expect(writes).toEqual([expect.objectContaining({ coords: null })]));
    expect(await kept()).toBe('');
  });

  it('withdraws its own position when the clock of the phone was set back after it was measured', async () => {
    const hook = await mount();
    const measured = Date.now() + 120_000;
    gps.mockResolvedValueOnce({ ...fix, granted: true, observedAtMs: measured });
    await act(async () => { await hook.result.current.requestLocation(); });
    writes.length = 0;
    offline = true;
    perm.mockResolvedValue('denied');
    await goAway();
    await comeBack();
    offline = false;
    stored = { coords: fix, coordsPrecision: 'approximate', lastKnownAt: new Date(measured).toISOString(), updatedAt: ago(1) };
    await connected();
    await waitFor(() => expect(writes).toEqual([withdrawn]));
  });

  it('withdraws what the server knows as the position of this phone, whatever its time', async () => {
    await withdrawOffline();
    offline = false;
    stored = { coords: fix, coordsPrecision: 'precise', lastKnownAt: ago(-3), updatedAt: ago(-3) };
    await connected();
    await waitFor(() => expect(writes).toEqual([withdrawn]));
  });

  it('does not withdraw a position that another screen saved while the retry was still reading', async () => {
    await withdrawOffline();
    const { screen, retry } = await secondScreen();
    offline = false;
    perm.mockResolvedValue('granted');
    const reading = holdFirst('GET');
    await retry();
    await reading.held();
    await act(async () => { await screen.result.current.requestLocation(); });
    expect(await kept()).toMatch(/^\{"positionAt":\d+\}$/);
    await reading.release();
    await act(async () => { await new Promise(done => { setTimeout(done, 50); }); });
    expect(writes).toEqual([expect.objectContaining({ source: 'gps_fresh' })]);
  });

  it('does not send the city from before the one that another screen saved while the retry was still reading', async () => {
    await chooseOffline();
    const { screen, retry } = await secondScreen();
    offline = false;
    const reading = holdFirst('GET');
    await retry();
    await reading.held();
    await act(async () => { await screen.result.current.setManualCity(braga); });
    await reading.release();
    await act(async () => { await new Promise(done => { setTimeout(done, 50); }); });
    expect(writes).toEqual([expect.objectContaining({ manualCity: 'Braga' })]);
  });

  it('lets a new choice wait for a retry that another screen has under way', async () => {
    await withdrawOffline();
    const { screen, retry } = await secondScreen();
    offline = false;
    const sending = holdFirst('POST');
    await retry();
    await sending.held();
    let choice!: Promise<void>;
    await act(async () => { choice = screen.result.current.setManualCity(porto); });
    await act(async () => { await new Promise(done => { setTimeout(done, 50); }); });
    expect(writes).toEqual([withdrawn]);
    await sending.release();
    await act(async () => { await choice; });
    expect(writes).toHaveLength(2);
    expect(writes[1]).toMatchObject({ manualCity: 'Porto' });
    expect(writes[1]).not.toHaveProperty('coords');
    expect(await kept()).toBe('');
  });

  it('sends nothing that waited for its turn once another account is signed in, and does not hold that account up', async () => {
    await withdrawOffline();
    const { screen, retry } = await secondScreen();
    offline = false;
    const sending = holdFirst('POST');
    await retry();
    await sending.held();
    let choice!: Promise<void>;
    await act(async () => { choice = screen.result.current.setManualCity(porto); });
    await signIn('next', 'two');
    await act(async () => { await screen.result.current.setManualCity(braga); });
    await sending.release();
    await act(async () => { await choice; });
    expect(writes).toEqual([withdrawn, expect.objectContaining({ manualCity: 'Braga' })]);
    const post = jest.mocked(fetch).mock.calls.filter(([, options]) => options?.method === 'POST').at(-1);
    expect(post?.[1]?.headers).toMatchObject({ Authorization: `Bearer ${observedOwnerSession('next', 'two').access_token}` });
  });

  it('takes its own choice for delivered when only the answer was lost', async () => {
    const hook = await chooseOffline();
    const shown = hook.result.current.locationState;
    expect(shown).toMatchObject({ coords: { lat: 41.1, lng: -8.6 }, place: { id: 'p', countryCode: 'PT' } });
    offline = false;
    stored = chosenThere('Porto', 'Portugal');
    await connected();
    await waitFor(async () => expect(await kept()).toBe(''));
    expect(hook.result.current.locationState).toEqual(shown);
    expect(writes).toEqual([]);
  });

  it.each(['the same run', 'a later start'])('sends the later choice when an earlier one of this phone arrives late: %s', async when => {
    const hook = await chooseOffline();
    await act(async () => { await hook.result.current.setManualCity(braga); });
    offline = false;
    stored = chosenThere('Porto', 'Portugal');
    let shown = hook;
    if (when === 'a later start') { await hook.unmount(); shown = await mount(); } else await connected();
    await waitFor(() => expect(writes).toEqual([expect.objectContaining({ manualCity: 'Braga' })]));
    expect(shown.result.current.locationState.place.city).toBe('Braga');
    expect(await kept()).toBe('');
  });

  it('still gives way to another phone after two choices that the server did not hear', async () => {
    const hook = await chooseOffline();
    await act(async () => { await hook.result.current.setManualCity(braga); });
    offline = false;
    stored = chosenThere('Lima', 'Peru');
    await connected();
    await waitFor(() => expect(hook.result.current.locationState.place.city).toBe('Lima'));
    expect(writes).toEqual([]);
    expect(await kept()).toBe('');
  });

  it('sends a city when an older position arrives late, and gives way to a newer one', async () => {
    const hook = await chooseOffline();
    offline = false;
    const late = { source: 'gps_fresh', coords: fix, coordsPrecision: 'approximate', manualCity: null, updatedAt: ago(-1) };
    stored = { ...late, lastKnownAt: ago(5) };
    await connected();
    await waitFor(() => expect(writes).toEqual([expect.objectContaining({ manualCity: 'Porto' })]));
    offline = true;
    await act(async () => { await hook.result.current.setManualCity(braga); });
    offline = false;
    stored = { ...late, lastKnownAt: ago(-1) };
    await connected();
    await waitFor(() => expect(hook.result.current.locationState.source).toBe('last_known'));
    expect(writes).toHaveLength(1);
  });

  it('sends a city when the withdrawal before it arrives late', async () => {
    const hook = await withdrawOffline();
    await act(async () => { await hook.result.current.setManualCity(porto); });
    offline = false;
    stored = { source: 'none', coords: null, manualCity: null, lastKnownAt: ago(10), updatedAt: ago(-1) };
    await connected();
    await waitFor(() => expect(writes).toEqual([expect.objectContaining({ manualCity: 'Porto' })]));
  });

  it.each([1, 2])('does not lose a kept withdrawal when the storage cannot be read %d times', async times => {
    const hook = await withdrawOffline();
    for (let i = 0; i < times; i++) jest.mocked(AsyncStorage.getItem).mockRejectedValueOnce(new Error('storage unavailable'));
    await act(async () => { await hook.result.current.setManualCity(porto); });
    expect(await kept()).toContain('withdrawnAt');
    offline = false;
    await connected();
    await waitFor(() => expect(writes).toEqual([expect.objectContaining({ manualCity: 'Porto', coords: null, permissionStatus: 'denied' })]));
    expect(await kept()).toBe('');
  });

  it('still sends what the storage could not take', async () => {
    const hook = await mount();
    offline = true;
    jest.mocked(AsyncStorage.setItem).mockRejectedValueOnce(new Error('storage unavailable'));
    await act(async () => { await hook.result.current.setManualCity(porto); });
    offline = false;
    await connected();
    await waitFor(() => expect(writes).toEqual([expect.objectContaining({ manualCity: 'Porto' })]));
  });

  describe('a position that waits for a save of another screen', () => {
    /** The city of the first screen is on its way when the second is located. `end` may come before the turn of the position. */
    async function waiting(end: (screen: Awaited<ReturnType<typeof secondScreen>>['screen'], first: Awaited<ReturnType<typeof mount>>) => unknown) {
      const first = await mount();
      const { screen } = await secondScreen();
      const sending = holdFirst('POST');
      const pending: unknown[] = [];
      await act(async () => { pending.push(first.result.current.setManualCity(porto)); });
      await sending.held();
      await act(async () => { pending.push(screen.result.current.requestLocation()); });
      await act(async () => { await new Promise(done => { setTimeout(done, 20); }); }); // two decisions never have the same time
      expect(await kept()).not.toContain('Porto');
      await end(screen, first);
      await act(async () => { await new Promise(done => { setTimeout(done, 20); }); });
      await sending.release();
      await act(async () => { await Promise.all(pending); await new Promise(done => { setTimeout(done, 20); }); });
      return writes.slice(1);
    }

    it('is saved although its screen closes', async () => {
      expect(await waiting(screen => screen.unmount())).toEqual([expect.objectContaining({ source: 'gps_fresh' })]);
    });

    it('is saved although the Discover lists start anew', async () => {
      expect(await waiting(() => invalidateDiscoveryCaches())).toEqual([expect.objectContaining({ source: 'gps_fresh' })]);
    });

    it('is not saved for a login that has ended', async () => {
      expect(await waiting(() => signIn('next', 'two'))).toEqual([]);
    });

    it('is not saved once another screen has chosen a city', async () => {
      expect(await waiting((_screen, first) => act(async () => { void first.result.current.setManualCity(braga); })))
        .toEqual([expect.objectContaining({ manualCity: 'Braga' })]);
    });

    it('is not saved once the permission is gone', async () => {
      expect(await waiting(async () => { perm.mockResolvedValue('denied'); await goAway(); await comeBack(); })).toEqual([withdrawn]);
    });
  });

  describe('a position from before the last withdrawal is not sent after it', () => {
    const pause = () => act(async () => { await new Promise(done => { setTimeout(done, 20); }); });
    const allow = (permission: 'granted' | 'denied') => { perm.mockResolvedValue(permission); };

    it('when the request of an earlier withdrawal has delivered the last one', async () => {
      const hook = await mount();
      const sending = holdFirst('POST');
      const pending: unknown[] = [];
      const locate = () => act(async () => { pending.push(hook.result.current.requestLocation()); });
      const deny = async () => { allow('denied'); await goAway(); await comeBack(); await pause(); };
      await locate();
      await sending.held();
      await deny();
      allow('granted');
      await locate();
      await pause();
      await deny();
      await sending.release();
      await act(async () => { await Promise.all(pending); });
      await pause();
      expect(writes.map(({ source }) => source)).toEqual(['gps_fresh', 'none']);
      expect(await kept()).not.toContain('withdrawnAt');
      // Located again after it, the position goes out as always.
      allow('granted');
      await act(async () => { await hook.result.current.requestLocation(); });
      expect(writes.slice(2)).toEqual([expect.objectContaining({ source: 'gps_fresh' })]);
    });

    it('when the retry of another screen has delivered the last one', async () => {
      await withdrawOffline();
      const { screen, retry } = await secondScreen();
      offline = false;
      const sending = holdFirst('POST');
      await retry();
      await sending.held();
      await connected();
      await pause();
      allow('granted');
      let located!: Promise<void>;
      await act(async () => { located = screen.result.current.requestLocation(); });
      await pause();
      allow('denied');
      await goAway();
      await comeBack();
      await pause();
      await sending.release();
      await act(async () => { await located; });
      await pause();
      expect(writes.map(({ source }) => source)).toEqual(['none', 'none']);
      expect(await kept()).not.toContain('withdrawnAt');
    });
  });

  describe('tells how long ago the permission went, so that a position asked for since then counts', () => {
    const pause = () => act(async () => { await new Promise(done => { setTimeout(done, 20); }); });
    const deny = async () => { perm.mockResolvedValue('denied'); await goAway(); await comeBack(); await pause(); };
    const goneFor = (at = 0) => (writes[at] as { switchedOffAgoMs?: number }).switchedOffAgoMs;

    it('when the withdrawal was kept and the permission is back', async () => {
      const hook = await withdrawOffline();
      passed += 40_000;
      perm.mockResolvedValue('granted');
      offline = false;
      await connected();
      await act(async () => { await hook.result.current.requestLocation(); });
      expect(writes).toEqual([
        expect.objectContaining({ coords: null, permissionStatus: 'granted' }), expect.objectContaining({ source: 'gps_fresh' })]);
      expect(goneFor()).toBeGreaterThanOrEqual(40_000);
      expect(goneFor()).toBeLessThan(60_000);
      expect((writes[1].coords as { askedAgoMs: number }).askedAgoMs).toBeLessThan(20_000);
    });

    it('when the withdrawal waited for a save before it', async () => {
      const hook = await mount();
      const sending = holdFirst('POST');
      let choice!: Promise<void>;
      await act(async () => { choice = hook.result.current.setManualCity(porto); });
      await sending.held();
      await act(async () => { void hook.result.current.refreshLocation(); perm.mockResolvedValue('denied'); });
      await pause();
      passed += 8_000;
      await sending.release();
      await act(async () => { await choice; });
      await waitFor(() => expect(writes).toHaveLength(2));
      expect(writes[1]).toMatchObject({ coords: null, permissionStatus: 'denied' });
      expect(goneFor(1)).toBeGreaterThanOrEqual(8_000);
    });

    it('but not from before the answer to a position that was on its way then', async () => {
      const hook = await mount();
      const sending = holdFirst('POST');
      let located!: Promise<void>;
      await act(async () => { located = hook.result.current.requestLocation(); });
      await sending.held();
      await deny();
      passed += 8_000; // it can have reached the server only now
      await sending.release();
      await act(async () => { await located; });
      await waitFor(() => expect(writes).toHaveLength(2));
      expect(writes[1]).toEqual(withdrawn);
      expect(goneFor(1)).toBeLessThan(8_000);
    });

    it('nor while a position from before it that got no answer can still arrive', async () => {
      const hook = await mount();
      offline = true;
      await act(async () => { await hook.result.current.requestLocation(); });
      await deny();
      passed += 60_000;
      const answer = jest.mocked(fetch).getMockImplementation()!;
      jest.mocked(fetch).mockImplementation(async (url, options) => {
        const said = await answer(url, options);
        return options?.method === 'POST' ? { ok: false, status: 503, json: async () => ({}) } as Response : said;
      });
      offline = false;
      await connected();
      await waitFor(() => expect(writes).toEqual([withdrawn]));
      expect(writes[0]).not.toHaveProperty('switchedOffAgoMs');
      await pause();
      passed += 90_000;
      await connected();
      await waitFor(() => expect(writes).toHaveLength(2));
      expect(goneFor(1)).toBeGreaterThanOrEqual(30_000);
      expect(goneFor(1)).toBeLessThan(60_000);
    });

    it('whatever the clock of the phone is set to meanwhile', async () => {
      await withdrawOffline();
      const ahead = Date.now() + 86_400_000;
      offline = false;
      const clock = jest.spyOn(Date, 'now').mockReturnValue(ahead);
      try { await connected(); await waitFor(() => expect(writes).toEqual([withdrawn])); } finally { clock.mockRestore(); }
      expect(goneFor()).toBeLessThan(60_000);
    });
  });

  it.each(['another screen', 'a later start'])('withdraws a position with a time ahead of the clock that this phone saved: %s', async who => {
    const first = await mount();
    const measured = Date.now() + 120_000;
    gps.mockResolvedValueOnce({ ...fix, granted: true, observedAtMs: measured });
    await act(async () => { await first.result.current.requestLocation(); });
    writes.length = 0;
    if (who === 'another screen') await secondScreen();
    offline = true;
    if (who === 'a later start') { await first.unmount(); await mount(); }
    perm.mockResolvedValue('denied');
    await goAway();
    await comeBack();
    offline = false;
    stored = { coords: fix, coordsPrecision: 'approximate', lastKnownAt: new Date(measured).toISOString(), updatedAt: ago(1) };
    await connected();
    await waitFor(() => expect(writes).toEqual([withdrawn]));
  });

  describe('a decision beside another one that is kept, while the server cannot be read', () => {
    /** Only saving works. */
    function noReading() {
      const answer = jest.mocked(fetch).getMockImplementation()!;
      jest.mocked(fetch).mockImplementation(async (url, options) => {
        if (options?.method !== 'POST') throw new TypeError('Network request failed');
        return answer(url, options);
      });
      return () => { jest.mocked(fetch).mockImplementation(answer); };
    }

    it('sends the city that was chosen just now, and keeps the withdrawal', async () => {
      const hook = await withdrawOffline();
      offline = false;
      const readable = noReading();
      await act(async () => { await hook.result.current.setManualCity(porto); });
      expect(writes).toEqual([expect.objectContaining({ source: 'manual_city', manualCity: 'Porto' })]);
      expect(writes[0]).not.toHaveProperty('coords');
      expect(await kept()).toMatch(/^\{"withdrawnAt":\d+\}$/);
      readable();
      await connected();
      await waitFor(() => expect(writes.slice(1)).toEqual([withdrawn]));
    });

    /** The server as this phone's own withdrawal leaves it. */
    const afterWithdrawal = () => ({ source: 'none', coords: null, manualCity: null, lastKnownAt: ago(60), updatedAt: ago(0) });
    it.each([
      ['with no state on the server', 0, () => null],
      ['five minutes after the city, whose time the server then has', 5, afterWithdrawal],
    ])('sends the withdrawal that was decided just now, and keeps the city: %s', async (_what, minutes, left) => {
      const realNow = Date.now;
      const clock = jest.spyOn(Date, 'now').mockImplementation(() => realNow() - minutes * 60_000);
      await chooseOffline();
      clock.mockRestore();
      offline = false;
      const readable = noReading();
      perm.mockResolvedValue('denied');
      await goAway();
      await comeBack();
      await waitFor(() => expect(writes).toEqual([withdrawn]));
      expect(writes[0]).not.toHaveProperty('manualCity');
      expect(await kept()).toContain('Porto');
      expect(await kept()).not.toContain('withdrawnAt');
      stored = left();
      readable();
      await connected();
      await waitFor(() => expect(writes.slice(1)).toEqual([expect.objectContaining({ manualCity: 'Porto' })]));
    });
  });

  it('gives way to another phone that cleared the city later, also with a withdrawal kept beside it', async () => {
    const hook = await withdrawOffline();
    await act(async () => { await hook.result.current.setManualCity(porto); });
    offline = false;
    stored = { source: 'none', coords: null, manualCity: null, manualSelectedAt: ago(60), lastKnownAt: ago(10), updatedAt: ago(-5) };
    await connected();
    await waitFor(() => expect(writes).toEqual([{ source: 'none', coords: null, permissionStatus: 'denied', switchedOffAgoMs: expect.any(Number) }]));
    expect(await kept()).toBe('');
  });

  it.each([
    ['another city, with a server an hour ahead', braga, () => ({ source: 'manual_city', manualCity: 'Braga', manualCountry: 'Portugal', manualSelectedAt: ago(-60), updatedAt: ago(-60) })],
    ['no city, with a server a minute ahead', null, () => ({ source: 'none', manualCity: null, manualSelectedAt: ago(60), updatedAt: ago(-1) })],
  ])('sends a city chosen after one that the server confirmed, where a browser cannot read the clock of the server: %s', async (_what, before, confirmed) => {
    const hook = await mount();
    await act(async () => { await (before ? hook.result.current.setManualCity(before) : hook.result.current.clearManualCity()); });
    expect(writes).toHaveLength(1);
    expect(await kept()).toBe('');
    offline = true;
    await act(async () => { await hook.result.current.setManualCity(porto); });
    offline = false;
    stored = confirmed();
    await connected();
    await waitFor(() => expect(writes.slice(1)).toEqual([expect.objectContaining({ manualCity: 'Porto' })]));
    expect(hook.result.current.locationState.place.city).toBe('Porto');
  });
});
