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

  it.each(['fails', 'stalls', 'is left'])('lets the badges go when the page %s', async (how) => {
    const leave = new AbortController();
    const page = pageOnScreen(leave.signal);
    const counts = badges();
    await flush();
    if (how === 'fails') sent[0].answer({ ok: false, status: 503 } as Response);
    if (how === 'stalls') await jest.advanceTimersByTimeAsync(DISCOVERY_FEED_TIMEOUT_MS + 1);
    if (how === 'is left') { leave.abort(); expect(sent[0].signal?.aborted).toBe(true); }
    expect((await page).ok).toBe(false);
    for (let i = 1; i < 8; i++) { await flush(); sent[i].answer(answer(2)); }
    expect(Object.keys(await counts).sort()).toEqual(EVERY_CATEGORY);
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
