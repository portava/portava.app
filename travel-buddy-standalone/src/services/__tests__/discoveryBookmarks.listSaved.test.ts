/**
 * Unit tests for listSaved() in discoveryBookmarks.
 *
 * Covers three paths:
 *   1. Unauthenticated / no token  → AsyncStorage fallback
 *   2. Authenticated + fetch ok    → API is authoritative; local cache updated
 *   3. Authenticated + fetch fails → AsyncStorage fallback (network / non-ok)
 *
 * Also verifies that the listId filter is applied correctly in both the API
 * and local-cache code paths.
 *
 * Run via:
 *   node --import tsx/esm --test src/services/__tests__/discoveryBookmarks.listSaved.test.ts
 *
 * Uses _setTestStorage() for fake AsyncStorage and _setTestToken() to control
 * the bearer token without loading the native supabase module.
 * globalThis.fetch is stubbed in suites that exercise the API path.
 */
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  listSaved,
  _setTestStorage,
  _setTestToken,
  type BookmarkedPlace,
} from '../discoveryBookmarks.ts';

const BOOKMARKS_KEY = 'discovery_bookmarks_v1';

// ── Fake storage factory ───────────────────────────────────────────────────────

interface FakeStorage {
  store: Map<string, string>;
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

function fakeStorage(initial: Record<string, string> = {}): FakeStorage {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    store,
    getItem: (key) => Promise.resolve(store.get(key) ?? null),
    setItem: (key, value) => { store.set(key, value); return Promise.resolve(); },
    removeItem: (key) => { store.delete(key); return Promise.resolve(); },
  };
}

// ── Fixtures ───────────────────────────────────────────────────────────────────

function makePlace(id: string, listId = 'global', savedAt = 1000): BookmarkedPlace {
  return {
    id,
    name: `Place ${id}`,
    category: 'food',
    type: null,
    address: null,
    savedAt,
    lat: null,
    lng: null,
    listId,
  };
}

function storeBookmarks(places: BookmarkedPlace[]): Record<string, string> {
  return { [BOOKMARKS_KEY]: JSON.stringify(places) };
}

// ── Fake fetch helpers ─────────────────────────────────────────────────────────

function okFetch(places: BookmarkedPlace[]) {
  return () =>
    Promise.resolve({
      ok: true,
      json: () => Promise.resolve({ places }),
    } as Response);
}

function failFetch(error = 'network error') {
  return () => Promise.reject(new Error(error));
}

function nonOkFetch(status = 500) {
  return () =>
    Promise.resolve({
      ok: false,
      status,
      json: () => Promise.resolve({ error: 'server error' }),
    } as Response);
}

// ── Suite 1: unauthenticated / no token — AsyncStorage fallback ────────────────

describe('listSaved — unauthenticated: falls back to AsyncStorage', () => {
  let storage: FakeStorage;

  beforeEach(() => {
    storage = fakeStorage();
    _setTestStorage(storage);
    _setTestToken(null); // simulate no session / unauthenticated
  });

  afterEach(() => {
    _setTestToken(undefined);
  });

  it('returns all places from AsyncStorage when token is null', async () => {
    const places = [makePlace('p1'), makePlace('p2')];
    storage.store.set(BOOKMARKS_KEY, JSON.stringify(places));

    const result = await listSaved();

    assert.equal(result.length, 2);
    assert.ok(result.some((p) => p.id === 'p1'));
    assert.ok(result.some((p) => p.id === 'p2'));
  });

  it('returns an empty array when AsyncStorage is empty', async () => {
    const result = await listSaved();
    assert.deepEqual(result, []);
  });

  it('applies the listId filter when reading from AsyncStorage', async () => {
    const places = [
      makePlace('p1', 'trip-a'),
      makePlace('p2', 'trip-b'),
      makePlace('p3', 'trip-a'),
    ];
    storage.store.set(BOOKMARKS_KEY, JSON.stringify(places));

    const result = await listSaved('trip-a');

    assert.equal(result.length, 2);
    assert.ok(result.every((p) => p.listId === 'trip-a'));
    assert.ok(result.some((p) => p.id === 'p1'));
    assert.ok(result.some((p) => p.id === 'p3'));
    assert.ok(!result.some((p) => p.id === 'p2'));
  });

  it('treats entries without listId as belonging to the global list', async () => {
    // Legacy v1 entries have no listId field
    const legacy = [
      { id: 'p1', name: 'Legacy', category: 'food', type: null, address: null, savedAt: 1000 },
    ] as BookmarkedPlace[];
    storage.store.set(BOOKMARKS_KEY, JSON.stringify(legacy));

    const globalResult = await listSaved('global');

    assert.equal(globalResult.length, 1, 'legacy entry should be returned for listId=global');
    assert.equal(globalResult[0].id, 'p1');
  });

  it('returns all entries across lists when no listId is specified', async () => {
    const places = [
      makePlace('p1', 'trip-a'),
      makePlace('p2', 'global'),
      makePlace('p3', 'trip-b'),
    ];
    storage.store.set(BOOKMARKS_KEY, JSON.stringify(places));

    const result = await listSaved();

    assert.equal(result.length, 3);
  });

  it('returns results sorted newest-first (by savedAt) from AsyncStorage', async () => {
    const places = [
      makePlace('p1', 'global', 100),
      makePlace('p2', 'global', 300),
      makePlace('p3', 'global', 200),
    ];
    storage.store.set(BOOKMARKS_KEY, JSON.stringify(places));

    const result = await listSaved();

    assert.deepEqual(
      result.map((p) => p.id),
      ['p2', 'p3', 'p1'],
      'should be sorted newest-first by savedAt',
    );
  });
});

// ── Suite 2: authenticated + fetch succeeds — API is authoritative ─────────────

describe('listSaved — authenticated: API path succeeds', () => {
  let storage: FakeStorage;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    storage = fakeStorage();
    _setTestStorage(storage);
    _setTestToken('valid-bearer-token');
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    _setTestToken(undefined);
  });

  it('returns places from the API response when fetch succeeds', async () => {
    const apiPlaces = [makePlace('api-p1', 'global'), makePlace('api-p2', 'global')];
    (globalThis as { fetch: unknown }).fetch = okFetch(apiPlaces);

    const result = await listSaved();

    assert.equal(result.length, 2);
    assert.ok(result.some((p) => p.id === 'api-p1'));
    assert.ok(result.some((p) => p.id === 'api-p2'));
  });

  it('applies the listId filter to the API response', async () => {
    const apiPlaces = [
      makePlace('api-p1', 'trip-a'),
      makePlace('api-p2', 'trip-b'),
      makePlace('api-p3', 'trip-a'),
    ];
    (globalThis as { fetch: unknown }).fetch = okFetch(apiPlaces);

    const result = await listSaved('trip-a');

    assert.equal(result.length, 2);
    assert.ok(result.every((p) => p.listId === 'trip-a'));
    assert.ok(!result.some((p) => p.id === 'api-p2'));
  });

  it('updates AsyncStorage (local cache) with the full API response', async () => {
    // Seed stale local data that differs from the API
    storage.store.set(BOOKMARKS_KEY, JSON.stringify([makePlace('stale-p1')]));

    const apiPlaces = [makePlace('fresh-p1', 'trip-a'), makePlace('fresh-p2', 'trip-b')];
    (globalThis as { fetch: unknown }).fetch = okFetch(apiPlaces);

    await listSaved();

    const stored = JSON.parse(storage.store.get(BOOKMARKS_KEY) ?? '[]') as BookmarkedPlace[];
    assert.equal(stored.length, 2, 'local cache should be replaced with the full API list');
    assert.ok(stored.some((p) => p.id === 'fresh-p1'));
    assert.ok(stored.some((p) => p.id === 'fresh-p2'));
    assert.ok(!stored.some((p) => p.id === 'stale-p1'), 'stale local entry should be evicted');
  });

  it('stores the full unfiltered API list even when a listId filter is requested', async () => {
    // API returns places from multiple trips
    const apiPlaces = [
      makePlace('p1', 'trip-a'),
      makePlace('p2', 'trip-b'),
    ];
    (globalThis as { fetch: unknown }).fetch = okFetch(apiPlaces);

    // Request only trip-a
    const result = await listSaved('trip-a');

    // Caller gets filtered result
    assert.equal(result.length, 1);
    assert.equal(result[0].id, 'p1');

    // But the full list is persisted in local cache
    const stored = JSON.parse(storage.store.get(BOOKMARKS_KEY) ?? '[]') as BookmarkedPlace[];
    assert.equal(stored.length, 2, 'local cache should hold all places, not just the filtered view');
  });

  it('returns results sorted newest-first from the API response', async () => {
    const apiPlaces = [
      makePlace('p1', 'global', 100),
      makePlace('p2', 'global', 300),
      makePlace('p3', 'global', 200),
    ];
    (globalThis as { fetch: unknown }).fetch = okFetch(apiPlaces);

    const result = await listSaved();

    assert.deepEqual(
      result.map((p) => p.id),
      ['p2', 'p3', 'p1'],
      'API results should be sorted newest-first by savedAt',
    );
  });

  it('treats API entries without listId as belonging to the global list', async () => {
    const apiPlaces = [
      // No listId field — legacy shape
      { id: 'p1', name: 'Legacy', category: 'food', type: null, address: null, savedAt: 1000 } as BookmarkedPlace,
    ];
    (globalThis as { fetch: unknown }).fetch = okFetch(apiPlaces);

    const result = await listSaved('global');

    assert.equal(result.length, 1);
    assert.equal(result[0].id, 'p1');
  });
});

// ── Suite 3: authenticated + fetch fails — AsyncStorage fallback ───────────────

describe('listSaved — authenticated: API fails, falls back to AsyncStorage', () => {
  let storage: FakeStorage;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    storage = fakeStorage();
    _setTestStorage(storage);
    _setTestToken('valid-bearer-token');
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    _setTestToken(undefined);
  });

  it('falls back to AsyncStorage when fetch throws a network error', async () => {
    const localPlaces = [makePlace('local-p1', 'trip-a'), makePlace('local-p2', 'trip-a')];
    storage.store.set(BOOKMARKS_KEY, JSON.stringify(localPlaces));
    (globalThis as { fetch: unknown }).fetch = failFetch('connection refused');

    const result = await listSaved();

    assert.equal(result.length, 2, 'should return local data when network fails');
    assert.ok(result.some((p) => p.id === 'local-p1'));
    assert.ok(result.some((p) => p.id === 'local-p2'));
  });

  it('falls back to AsyncStorage when the API returns a non-ok status', async () => {
    const localPlaces = [makePlace('local-p1')];
    storage.store.set(BOOKMARKS_KEY, JSON.stringify(localPlaces));
    (globalThis as { fetch: unknown }).fetch = nonOkFetch(503);

    const result = await listSaved();

    assert.equal(result.length, 1);
    assert.equal(result[0].id, 'local-p1');
  });

  it('applies the listId filter from AsyncStorage on network failure', async () => {
    const localPlaces = [
      makePlace('p1', 'trip-a'),
      makePlace('p2', 'trip-b'),
      makePlace('p3', 'trip-a'),
    ];
    storage.store.set(BOOKMARKS_KEY, JSON.stringify(localPlaces));
    (globalThis as { fetch: unknown }).fetch = failFetch('timeout');

    const result = await listSaved('trip-a');

    assert.equal(result.length, 2, 'listId filter must be applied to AsyncStorage fallback');
    assert.ok(result.every((p) => p.listId === 'trip-a'));
    assert.ok(!result.some((p) => p.id === 'p2'));
  });

  it('does NOT overwrite the local cache when the API fetch fails', async () => {
    const localPlaces = [makePlace('local-p1')];
    storage.store.set(BOOKMARKS_KEY, JSON.stringify(localPlaces));
    (globalThis as { fetch: unknown }).fetch = failFetch('server error');

    await listSaved();

    const stored = JSON.parse(storage.store.get(BOOKMARKS_KEY) ?? '[]') as BookmarkedPlace[];
    assert.equal(stored.length, 1, 'local cache must not be cleared when the API is unavailable');
    assert.equal(stored[0].id, 'local-p1');
  });

  it('does NOT overwrite the local cache when the API returns a non-ok status', async () => {
    const localPlaces = [makePlace('local-p1'), makePlace('local-p2')];
    storage.store.set(BOOKMARKS_KEY, JSON.stringify(localPlaces));
    (globalThis as { fetch: unknown }).fetch = nonOkFetch(500);

    await listSaved();

    const stored = JSON.parse(storage.store.get(BOOKMARKS_KEY) ?? '[]') as BookmarkedPlace[];
    assert.equal(stored.length, 2, 'local cache must be preserved on a non-ok API response');
  });

  it('returns an empty array when both the API fails and AsyncStorage is empty', async () => {
    // No data in local storage and network is down
    (globalThis as { fetch: unknown }).fetch = failFetch('no connection');

    const result = await listSaved();

    assert.deepEqual(result, []);
  });
});

// ── Suite 4: API success keeps local cache consistent ─────────────────────────

describe('listSaved — local cache is the authoritative offline store', () => {
  let storage: FakeStorage;
  let originalFetch: typeof globalThis.fetch;

  beforeEach(() => {
    storage = fakeStorage();
    _setTestStorage(storage);
    originalFetch = globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    _setTestToken(undefined);
  });

  it('after a successful API fetch, a subsequent unauthenticated call returns the API data', async () => {
    // First call: authenticated, API succeeds
    _setTestToken('valid-token');
    const apiPlaces = [makePlace('api-p1', 'trip-a'), makePlace('api-p2', 'trip-b')];
    (globalThis as { fetch: unknown }).fetch = okFetch(apiPlaces);
    await listSaved();

    // Simulate app restart / token expiry — next call is unauthenticated
    _setTestToken(null);
    globalThis.fetch = originalFetch; // restore real fetch (won't be called)

    const result = await listSaved();

    assert.equal(result.length, 2, 'API data written to cache should survive a token expiry');
    assert.ok(result.some((p) => p.id === 'api-p1'));
    assert.ok(result.some((p) => p.id === 'api-p2'));
  });

  it('after a network failure, the previously cached data is still returned', async () => {
    // Seed local cache with known data (simulates a prior successful API call)
    const cached = [makePlace('cached-p1', 'trip-a'), makePlace('cached-p2', 'trip-a')];
    storage.store.set(BOOKMARKS_KEY, JSON.stringify(cached));

    // Network is now down
    _setTestToken('valid-token');
    (globalThis as { fetch: unknown }).fetch = failFetch('network gone');

    const result = await listSaved();

    assert.equal(result.length, 2);
    assert.ok(result.some((p) => p.id === 'cached-p1'));
    assert.ok(result.some((p) => p.id === 'cached-p2'));
  });
});

describe('offline list reconciliation', () => {
  it('retains a pending add across a stale GET and isolates the queued save by owner', async () => {
    const { toggleSave, pendingPlaceChanges } = await import('../discoveryBookmarks.ts');
    const { setDiscoveryViewerFromSession, _resetDiscoveryViewerScopeForTests } = await import('../discoveryViewerScope.ts');
    const original = global.fetch;
    const owner = 'member-A';
    const token = `e30.${Buffer.from(JSON.stringify({sub:owner})).toString('base64url')}.test`;
    _setTestStorage(fakeStorage()); _setTestToken(token); setDiscoveryViewerFromSession(owner);
    try {
      global.fetch = failFetch();
      assert.deepEqual(await toggleSave(makePlace('node/13','trip-A'),'trip-A'), {added:true,synced:false});
      global.fetch = async (_url,init) => init?.method === 'POST'
        ? {ok:false} as Response : {ok:true,json:async()=>({places:[]})} as Response;
      const rows = await listSaved();
      assert.deepEqual(rows.map(p=>[p.id,p.listId]),[['node/13','trip-A']]);
      assert.equal((await pendingPlaceChanges(owner)).length,1);
      setDiscoveryViewerFromSession('member-B');
      assert.deepEqual(await pendingPlaceChanges(owner),[]);
    } finally {
      global.fetch=original;_setTestToken(undefined);_resetDiscoveryViewerScopeForTests();
    }
  });
});

describe('clearing the saved places of one trip', () => {
  it('removes them here and on the server, and nothing of another list', async () => {
    const { clearAllSaved, toggleSave, pendingPlaceChanges } = await import('../discoveryBookmarks.ts');
    const { setDiscoveryViewerFromSession, _resetDiscoveryViewerScopeForTests } = await import('../discoveryViewerScope.ts');
    const original = global.fetch;
    const owner = 'member-A';
    const storage = fakeStorage(storeBookmarks([makePlace('a', 'trip-A'), makePlace('b', 'trip-A'), makePlace('a', 'trip-B'), makePlace('c')]));
    const kept = () => (JSON.parse(storage.store.get(BOOKMARKS_KEY) ?? '[]') as BookmarkedPlace[]).map((p) => `${p.id}@${p.listId ?? 'global'}`).sort();
    _setTestStorage(storage);
    _setTestToken(`e30.${Buffer.from(JSON.stringify({ sub: owner })).toString('base64url')}.test`);
    setDiscoveryViewerFromSession(owner);
    try {
      global.fetch = failFetch();
      await toggleSave(makePlace('late', 'trip-B'), 'trip-B'); // Waits to be sent.
      const sent: string[] = [];
      global.fetch = (async (url: string, init?: RequestInit) => {
        sent.push(`${init?.method ?? 'GET'} ${url.replace(/.*\/api/, '/api')}`);
        return { ok: init?.method === 'DELETE' };
      }) as unknown as typeof fetch;
      await clearAllSaved('trip-A');
      assert.deepEqual(kept(), ['a@trip-B', 'c@global', 'late@trip-B']);
      assert.deepEqual(sent.filter((s) => s.startsWith('DELETE')).sort(), ['DELETE /api/wishlist/a?list=trip-A', 'DELETE /api/wishlist/b?list=trip-A']);
      const waiting = (await pendingPlaceChanges(owner)).filter((c) => !c.sent).map((c) => [c.place.id, c.place.listId, c.add]);
      assert.deepEqual(waiting, [['late', 'trip-B', true]]); // The removals were told, the save still waits.
      sent.length = 0;
      await listSaved('trip-A');
      assert.deepEqual(sent.filter((s) => s.startsWith('DELETE')), []); // Told once.
    } finally {
      global.fetch = original; _setTestToken(undefined); _resetDiscoveryViewerScopeForTests();
    }
  });

  it('says so when the device cannot be read, and removes nothing', async () => {
    const { clearAllSaved } = await import('../discoveryBookmarks.ts');
    const storage = fakeStorage(storeBookmarks([makePlace('a', 'trip-A')]));
    _setTestStorage({ ...storage, getItem: () => Promise.reject(new Error('storage error')) });
    await assert.rejects(() => clearAllSaved('trip-A'), /storage error/);
    assert.ok(storage.store.has(BOOKMARKS_KEY));
  });
});

describe('a server that does not answer', () => {
  const original = global.fetch;
  let requests: string[];
  /** Moves the clock once the request is out. */
  const wait = async (ms: number) => {
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    mock.timers.tick(ms);
  };
  const stillOpen = async (work: Promise<unknown>) => {
    let open = true;
    void work.then(() => { open = false; });
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    return open;
  };
  beforeEach(() => {
    mock.timers.enable({ apis: ['setTimeout'] });
    requests = [];
    global.fetch = ((url: string, init?: RequestInit) => { requests.push(`${init?.method ?? 'GET'} ${url}`); return new Promise(() => {}); }) as typeof fetch;
    _setTestToken('tok');
  });
  afterEach(() => { mock.timers.reset(); global.fetch = original; _setTestToken(undefined); });

  it('ends the wait of a save after 30 seconds, and lets the next one through', async () => {
    const { toggleSave } = await import('../discoveryBookmarks.ts');
    _setTestStorage(fakeStorage());
    const [first, second] = [toggleSave(makePlace('a'), 'trip-A'), toggleSave(makePlace('b'), 'trip-A')];
    await wait(29_999);
    assert.equal(await stillOpen(first), true);
    mock.timers.tick(1);
    assert.deepEqual(await first, { added: true, synced: false });
    global.fetch = (async () => ({ ok: true })) as unknown as typeof fetch;
    assert.deepEqual(await second, { added: true, synced: true });
  });

  it('shows what the device holds after 15 seconds', async () => {
    _setTestStorage(fakeStorage(storeBookmarks([makePlace('a', 'trip-A')])));
    const read = listSaved('trip-A');
    await wait(15_000);
    assert.deepEqual((await read).map((p) => p.id), ['a']);
  });

  it('ends a removal after 30 seconds, and the place is gone here', async () => {
    const { removeSavedFromList, removeSaved, clearAllSaved } = await import('../discoveryBookmarks.ts');
    const storage = fakeStorage(storeBookmarks(['a', 'b', 'c'].map((id) => makePlace(id, 'trip-A'))));
    _setTestStorage(storage);
    for (const [remove, left] of [
      [() => removeSavedFromList('a', 'trip-A'), ['b', 'c']], [() => removeSaved('b'), ['c']], [() => clearAllSaved('trip-A'), []],
    ] as const) {
      const removal = remove();
      await wait(30_000);
      await removal;
      assert.deepEqual((JSON.parse(storage.store.get(BOOKMARKS_KEY) ?? '[]') as BookmarkedPlace[]).map((p) => p.id), left);
    }
    assert.deepEqual(requests.map((r) => r.replace(/ .*\/api/, ' /api')), ['DELETE /api/wishlist/a?list=trip-A', 'DELETE /api/wishlist/b', 'DELETE /api/wishlist/c?list=trip-A']);
  });

  it('is waited for once when a whole list is cleared, not once for each place', async () => {
    const { clearAllSaved } = await import('../discoveryBookmarks.ts');
    _setTestStorage(fakeStorage(storeBookmarks(['a', 'b', 'c'].map((id) => makePlace(id, 'trip-A')))));
    const clearing = clearAllSaved('trip-A');
    await wait(30_000);
    assert.equal(await stillOpen(clearing), false);
    assert.equal(requests.length, 1);
  });
});
