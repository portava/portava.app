import { wakeStagingApi, stagingStartup } from '../../lib/stagingWake.ts';
import { getDiscoveryPlaces, getDiscoveryCategoryCounts, getCommunityPlaces, _setDiscoveryTokenSourceForTests, DISCOVERY_FEED_TIMEOUT_MS } from '../discovery.ts';
import { _resetDiscoveryViewerScopeForTests } from '../discoveryViewerScope.ts';

const realFetch = globalThis.fetch;
const realBase = process.env.EXPO_PUBLIC_API_BASE_URL;
beforeEach(() => {
  jest.useFakeTimers();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://api.test';
  _resetDiscoveryViewerScopeForTests();
  _setDiscoveryTokenSourceForTests(async () => null);
});
afterEach(() => {
  jest.useRealTimers(); globalThis.fetch = realFetch;
  _setDiscoveryTokenSourceForTests(null);
  if (realBase === undefined) delete process.env.EXPO_PUBLIC_API_BASE_URL;
  else process.env.EXPO_PUBLIC_API_BASE_URL = realBase;
});

const reads = {
  places: () => getDiscoveryPlaces('Da Nang', 'for_you', { radiusKm: 25, openNow: false, minRating: null }),
  community: () => getCommunityPlaces('Da Nang'),
};
for (const [name, read] of Object.entries(reads)) {
  it.each(['token', 'headers', 'body'])(`${name}: a stalled %s stops loading and can be retried`, async stage => {
    let finishToken!: (value: null) => void;
    if (stage === 'token') _setDiscoveryTokenSourceForTests(() => new Promise(resolve => { finishToken = resolve; }));
    globalThis.fetch = jest.fn(stage === 'headers' ? () => new Promise<Response>(() => {}) : async () => ({
      ok: true, json: () => new Promise(() => {}),
    } as Response));
    const pending = read();
    await jest.advanceTimersByTimeAsync(DISCOVERY_FEED_TIMEOUT_MS + 1);
    expect(await pending).toEqual({ ok: false, error: 'Places took too long to load. Try again.' });
    if (stage === 'token') {
      finishToken(null); await Promise.resolve(); await Promise.resolve();
      expect(fetch).not.toHaveBeenCalled();
    } else expect(jest.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true);
    _setDiscoveryTokenSourceForTests(async () => null);
    globalThis.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ places: [], items: [], city: 'Da Nang', total: 0 }) } as Response));
    expect((await read()).ok).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });
}

const filters = { radiusKm: 10, openNow: false, minRating: null };
function visibleFood(controller = new AbortController()) {
  return getDiscoveryPlaces('Melbourne', 'food', filters, 1, 'in_city', 'any', null, null,
    -37.81, 144.96, null, null, false, 'start', { foreground: true, signal: controller.signal });
}
const page = (places: unknown[] = [{ id: 'node/1' }], refusal?: unknown) =>
  ({ ok: true, status: 200, json: async () => ({ places, total: places.length, refusal }) } as Response);
const unavailable = { class: 'upstream_unavailable', code: 'overpass_unavailable', coverage: 'partial' };

it('gives the visible page priority, limits background reads to two and cancels stale city counts', async () => {
  const stop = new AbortController();
  let show!: (res: Response) => void;
  globalThis.fetch = jest.fn(() => new Promise<Response>(() => {}))
    .mockImplementationOnce(() => new Promise<Response>(resolve => { show = resolve; }));
  const food = visibleFood();
  const badges = getDiscoveryCategoryCounts('Melbourne', filters, 'near_me', 'any', null, null,
    -37.81, 144.96, stop.signal);
  await jest.advanceTimersByTimeAsync(100);
  expect(fetch).toHaveBeenCalledTimes(1);
  show(page());
  expect((await food).ok).toBe(true);
  await jest.advanceTimersByTimeAsync(100);
  expect(fetch).toHaveBeenCalledTimes(3);
  stop.abort();
  expect(await badges).toEqual({});
  expect(fetch).toHaveBeenCalledTimes(3);
  for (const [, init] of jest.mocked(fetch).mock.calls.slice(1)) expect(init?.signal?.aborted).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});

it('recovers from a stalled Melbourne first page before the original deadline', async () => {
  globalThis.fetch = jest.fn(async () => page()).mockImplementationOnce(() => new Promise<Response>(() => {}));
  const result = visibleFood();
  await jest.advanceTimersByTimeAsync(10_001);
  expect(await result).toMatchObject({ ok: true, data: { total: 1 } });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(jest.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});

it('keeps both attempts inside the original deadline', async () => {
  globalThis.fetch = jest.fn(() => new Promise<Response>(() => {}));
  const result = visibleFood();
  await jest.advanceTimersByTimeAsync(DISCOVERY_FEED_TIMEOUT_MS + 1);
  expect(await result).toMatchObject({ ok: false, error: expect.stringContaining('too long') });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(jest.getTimerCount()).toBe(0);
});

it('does not retry after a city change', async () => {
  const controller = new AbortController();
  globalThis.fetch = jest.fn(() => new Promise<Response>(() => {}));
  const result = visibleFood(controller);
  await jest.advanceTimersByTimeAsync(50);
  controller.abort();
  expect((await result).ok).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

it('retries an empty upstream failure once but preserves real results and non-retryable responses', async () => {
  globalThis.fetch = jest.fn(async () => page()).mockResolvedValueOnce(page([], unavailable));
  expect(await visibleFood()).toMatchObject({ ok: true, data: { total: 1 } });
  expect(fetch).toHaveBeenCalledTimes(2);
  for (const response of [page([]), page([{ id: 'node/2' }], unavailable),
    { ok: false, status: 403 } as Response, { ok: false, status: 429 } as Response]) {
    globalThis.fetch = jest.fn(async () => response);
    await visibleFood();
    expect(fetch).toHaveBeenCalledTimes(1);
  }
});

it('shares one staging wake-up, cancels stale screens, and leaves the normal deadline for the list', async () => {
  // Start from a non-staging test URL.
  expect(wakeStagingApi()).toBeUndefined();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://rumazi-staging.onrender.com';
  let wake!: (res: Response) => void;
  globalThis.fetch = jest.fn(async () => page()).mockImplementationOnce(() => new Promise<Response>(ok => { wake = ok; }));
  const ready = wakeStagingApi();
  expect(wakeStagingApi()).toBe(ready);
  const stop = new AbortController();
  const old = stagingStartup(stop.signal);
  stop.abort();
  await old;
  const result = visibleFood();
  await jest.advanceTimersByTimeAsync(76_000);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(jest.mocked(fetch).mock.calls[0][0]).toBe('https://rumazi-staging.onrender.com/api/healthz');
  wake({ ok: true, json: async () => ({ status: 'ok' }) } as Response);
  expect((await result).ok).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(wakeStagingApi()).toBeUndefined();
  expect(jest.getTimerCount()).toBe(0);
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://rumazi-production-api.onrender.com';
  await jest.advanceTimersByTimeAsync(901_000);
  expect(wakeStagingApi()).toBeUndefined();
  process.env.EXPO_PUBLIC_API_BASE_URL = 'https://rumazi-staging.onrender.com';
  globalThis.fetch = jest.fn(() => new Promise<Response>(() => {}));
  const stalled = wakeStagingApi();
  await jest.advanceTimersByTimeAsync(105_001);
  await stalled;
  expect(jest.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});
