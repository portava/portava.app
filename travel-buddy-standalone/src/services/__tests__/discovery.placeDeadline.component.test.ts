import { wakeStagingApi, stagingStartup } from '../../lib/stagingWake.ts';
import { getDiscoveryPlaces, getDiscoveryCategoryCounts, getCommunityPlaces, _setDiscoveryTokenSourceForTests, DISCOVERY_FEED_TIMEOUT_MS } from '../discovery.ts';
import { _resetDiscoveryViewerScopeForTests, setDiscoveryViewerFromSession } from '../discoveryViewerScope.ts';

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

describe('the page on screen goes before the badges', () => {
  const filters = { radiusKm: 10, openNow: false, minRating: null };
  const EVERY_CATEGORY = ['activities', 'beaches', 'events', 'food', 'nightlife', 'places', 'transport'];
  const answer = (total: number) => ({ ok: true, status: 200, json: async () => ({ places: [], total }) } as Response);
  /** Requests in the order they were sent, each answered by the test. */
  let sent: Array<{ url: URL; signal?: AbortSignal | null; answer: (res: Response) => void }>;
  const open = new Set<string>();
  let most = 0;
  const flush = () => jest.advanceTimersByTimeAsync(0);
  const categories = () => sent.map(({ url }) => url.searchParams.get('category'));

  beforeEach(() => {
    sent = []; open.clear(); most = 0;
    globalThis.fetch = jest.fn((input: unknown, init?: RequestInit) => new Promise<Response>((resolve) => {
      const url = new URL(String(input)); const id = `${sent.length}`;
      open.add(id); most = Math.max(most, open.size);
      sent.push({ url, signal: init?.signal, answer: (res) => { open.delete(id); resolve(res); } });
    })) as typeof fetch;
  });

  const pageOnScreen = (signal?: AbortSignal) => getDiscoveryPlaces('Lisbon', 'food', filters, 1, 'near_me', 'any',
    null, null, 38.72, -9.14, null, null, false, 'start', { onScreen: true, signal });
  const badges = (signal?: AbortSignal) => getDiscoveryCategoryCounts('Lisbon', filters, 'near_me', 'any', null, null, 38.72, -9.14, signal);

  it('counts no category while it loads, and then never more than two at once', async () => {
    const page = pageOnScreen();
    const counts = badges();
    await flush();
    expect(categories()).toEqual(['food']);
    sent[0].answer(answer(4));
    expect((await page).ok).toBe(true);
    most = 0;
    for (let i = 1; i <= EVERY_CATEGORY.length; i++) { await flush(); sent[i].answer(answer(i)); }
    expect(Object.keys(await counts).sort()).toEqual(EVERY_CATEGORY);
    expect(most).toBe(2);
    expect(sent).toHaveLength(1 + EVERY_CATEGORY.length);
  });

  it('gives way again to a page that is opened while the badges are being read', async () => {
    const counts = badges();
    await flush();
    expect(sent).toHaveLength(2);
    const page = pageOnScreen();
    await flush();
    sent[0].answer(answer(1)); sent[1].answer(answer(1));
    await flush();
    expect(sent).toHaveLength(3);
    sent[2].answer(answer(1));
    await page;
    for (let i = 3; i < 8; i++) { await flush(); sent[i].answer(answer(1)); }
    expect(Object.keys(await counts).sort()).toEqual(EVERY_CATEGORY);
  });

  it('holds back the single request of a visitor as well, which the server makes a search for each category', async () => {
    const page = pageOnScreen();
    const counts = getDiscoveryCategoryCounts('Lisbon', filters, 'in_city', 'any', null, null, 38.72, -9.14);
    await flush();
    expect(sent.map(({ url }) => url.pathname)).toEqual(['/api/discovery']);
    sent[0].answer(answer(4));
    await page; await flush();
    expect(sent.map(({ url }) => url.pathname)).toEqual(['/api/discovery', '/api/discovery/counts']);
    sent[1].answer({ ok: true, json: async () => ({ counts: { food: 4 } }) } as Response);
    expect(await counts).toEqual({ food: 4 });
  });

  it.each(['fails', 'stalls', 'is left', 'is left during retry'])('lets the badges go when the page %s', async (how) => {
    const leave = new AbortController();
    const page = pageOnScreen(leave.signal);
    const counts = badges();
    await flush();
    expect(categories()).toEqual(['food']);
    const attempts = how === 'is left' ? 1 : 2;
    const unavailable = { ok: false, status: 503 } as Response;
    if (how === 'stalls') {
      await jest.advanceTimersByTimeAsync(DISCOVERY_FEED_TIMEOUT_MS + 1);
      expect(sent[0].signal?.aborted).toBe(true);
      expect(sent[1].signal?.aborted).toBe(true);
    } else {
      if (attempts === 2) {
        sent[0].answer(unavailable);
        await flush();
        expect(categories()).toEqual(['food', 'food']);
        expect(sent[1].url.href).toBe(sent[0].url.href);
      }
      if (how === 'fails') sent[1].answer(unavailable);
      else {
        leave.abort();
        expect(sent[attempts - 1].signal?.aborted).toBe(true);
      }
    }
    expect((await page).ok).toBe(false);
    for (let i = 0; i < EVERY_CATEGORY.length; i++) {
      await flush();
      sent[attempts + i].answer(answer(2));
    }
    expect(Object.keys(await counts).sort()).toEqual(EVERY_CATEGORY);
    expect(sent).toHaveLength(attempts + EVERY_CATEGORY.length);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('stops counting the city that was left: two reads end and the other five are never sent', async () => {
    const leave = new AbortController();
    const counts = badges(leave.signal);
    await flush();
    leave.abort();
    expect(await counts).toEqual({});
    await flush();
    expect(sent).toHaveLength(2);
    for (const { signal } of sent) expect(signal?.aborted).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('hands each count over as it arrives, and none once the city was left or the account changed', async () => {
    for (const end of ['whole', 'left', 'account']) {
      sent = [];
      const leave = new AbortController(); const rows: object[] = [];
      const counts = getDiscoveryCategoryCounts('Lisbon', filters, 'near_me', 'any', null, null, 38.72, -9.14, leave.signal, (some) => { rows.push(some); });
      await flush();
      sent[0].answer(answer(3)); await flush();
      expect(rows).toEqual([{ places: 3 }]);
      sent[1].answer({ ok: false, status: 503 } as Response); await flush();
      expect(rows).toHaveLength(1); // a read that failed adds nothing
      if (end === 'left') leave.abort();
      if (end === 'account') setDiscoveryViewerFromSession('00000000-0000-4000-8000-000000000003');
      for (let i = 2; i < sent.length; i++) { sent[i].answer(answer(i)); await flush(); }
      const row = await counts;
      if (end === 'whole') { expect(rows).toHaveLength(6); expect(rows.at(-1)).toEqual(row); expect(rows[0]).toEqual({ places: 3 }); }
      else { expect(rows).toHaveLength(1); expect(row).toEqual({}); }
    }
  });

  it('never puts the counts of two accounts in one row', async () => {
    const counts = badges();
    await flush();
    sent[0].answer(answer(3)); sent[1].answer(answer(3));
    await flush();
    setDiscoveryViewerFromSession('00000000-0000-4000-8000-000000000002');
    sent[2].answer(answer(9)); sent[3].answer(answer(9));
    expect(await counts).toEqual({});
    expect(sent).toHaveLength(4);
  });
});

const filters = { radiusKm: 10, openNow: false, minRating: null };
function visibleFood(controller = new AbortController()) {
  return getDiscoveryPlaces('Melbourne', 'food', filters, 1, 'in_city', 'any', null, null,
    -37.81, 144.96, null, null, false, 'start', { onScreen: true, signal: controller.signal });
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
