import { act, renderHook, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useActiveLocation } from '../useActiveLocation.ts';
import { EMPTY_PLACE } from '../activeLocation.state.ts';
import { permissionNow, positionGoneFor } from '../positionHeld.ts';
import { getCurrentGps, checkLocationPermission, reverseGeocodeToPlace } from '../../services/location.ts';
import { setDiscoveryViewerFromSession } from '../../services/discoveryViewerScope.ts';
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
let stateChange: ((state: AppStateStatus) => void) | undefined;
const base = process.env.EXPO_PUBLIC_API_BASE_URL;
let offline = false;
let serverDate: string | undefined;
let connection: ((status: RealtimeStatus) => void) | undefined;

beforeEach(async () => {
  await AsyncStorage.clear();
  offline = false;
  serverDate = undefined;
  connection = undefined;
  jest.spyOn(telegraphRealtime, 'onStatus').mockImplementation(listener => {
    connection = listener;
    listener('idle');
    return () => { connection = undefined; };
  });
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://location.invalid';
  stateChange = undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((event, callback) => {
    if (event === 'change') stateChange = callback as (state: AppStateStatus) => void;
    return { remove: () => {} };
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
  await act(async () => { stateChange?.('background'); stateChange?.('active'); stateChange?.('active'); });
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
  await act(async () => { stateChange?.('background'); stateChange?.('active'); });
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

describe('what the server did not hear', () => {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const kept = async () => (await Promise.all((await AsyncStorage.getAllKeys()).map(key => AsyncStorage.getItem(key)))).join();
  const goAway = () => act(async () => { stateChange?.('background'); });
  const comeBack = () => act(async () => { stateChange?.('active'); });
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
    await waitFor(() => expect(writes).toEqual([{ coords: null, permissionStatus: 'denied' }]));
  });

  it('forgets a kept city once the phone was located, also when that could not be saved', async () => {
    const hook = await chooseOffline();
    expect(await kept()).toContain('Porto');
    await act(async () => { await hook.result.current.requestLocation(); });
    expect(await kept()).toBe('');
  });
});
