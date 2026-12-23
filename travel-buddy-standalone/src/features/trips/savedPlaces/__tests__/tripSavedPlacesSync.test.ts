/**
 * TRIP-F25 — trip saved places synced to /api/trips/:id/saved-places, and the
 * WP10-D1 merge rule for saves that exist only on this device.
 * Run: node --import tsx/esm --test src/features/trips/savedPlaces/__tests__/tripSavedPlacesSync.test.ts
 */
import { describe, it, before, beforeEach, after, mock } from 'node:test';
import assert from 'node:assert/strict';

process.env.EXPO_PUBLIC_SUPABASE_URL ??= 'https://test.supabase.co';
process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ??= 'test-anon-key';
process.env.EXPO_PUBLIC_API_BASE_URL = 'http://api.test';

type Mod = typeof import('../tripSavedPlacesSync.ts');
let mod: Mod;
let calls: { url: string; method: string; body: any }[] = [];
let server: any[] = [];
let failPostFor = new Set<string>();
let failGet = false;
let failDelete = false;
let failDeleteOf = '';
/** What happens while the next POST is on its way. */
let duringPost: (() => unknown) | null = null;
let beforeFailure: (() => unknown) | null = null;
/** When set, GET answers this list instead of `server` (a read that lags a write). */
let getOverride: any[] | null = null;
const realFetch = globalThis.fetch;
let nextId = 100;

globalThis.fetch = (async (url: string, init?: RequestInit) => {
  const method = init?.method ?? 'GET';
  const body = init?.body ? JSON.parse(String(init.body)) : null;
  calls.push({ url: String(url), method, body });
  const path = String(url).replace('http://api.test', '');
  if (method === 'GET') {
    if (failGet) return new Response(JSON.stringify({ error: 'db_error', message: 'down' }), { status: 500 });
    return new Response(JSON.stringify({ savedPlaces: getOverride ?? server }), { status: 200 });
  }
  if (method === 'POST') {
    if (failPostFor.has(body.placeId)) { beforeFailure?.(); throw new Error('offline'); }
    if (server.some((r) => r.user_id === 'me' && r.place_id === body.placeId)) {
      return new Response(JSON.stringify({ error: 'duplicate', message: 'This place is already saved to the trip' }), { status: 409 });
    }
    const row = { id: `e${nextId++}`, place_id: body.placeId, place_name: body.placeName, place_type: body.placeType ?? null, lat: body.lat ?? null, lng: body.lng ?? null, notes: null, user_id: 'me', saved_at: '2026-09-29T00:00:00Z' };
    server.push(row);
    const meanwhile = duringPost;
    duringPost = null;
    await meanwhile?.();
    return new Response(JSON.stringify(row), { status: 201 });
  }
  if (method === 'DELETE') {
    if (failDelete) return new Response(JSON.stringify({ error: 'db_error', message: 'nope' }), { status: 500 });
    const id = path.split('/').pop()!;
    if (id === failDeleteOf) return new Response(JSON.stringify({ error: 'db_error', message: 'nope' }), { status: 500 });
    if (!server.some((r) => r.id === id)) return new Response(JSON.stringify({ error: 'not_found', message: 'Saved place not found' }), { status: 404 });
    server = server.filter((r) => r.id !== id);
    return new Response(null, { status: 204 });
  }
  return new Response('{}', { status: 500 });
}) as typeof fetch;
after(() => { globalThis.fetch = realFetch; });

const store = new Map<string, string>();
let removedLocal: string[] = [];
let readdedLocal: string[] = [];
const local = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `Place ${id}`, category: 'food', type: null, address: null, savedAt: 1000, listId: 't1', ...extra });
const row = (id: string, placeId: string, user: string) => ({ id, place_id: placeId, place_name: `Place ${placeId}`, place_type: 'food', lat: null, lng: null, notes: null, user_id: user, saved_at: '2026-09-20T00:00:00Z' });

describe('trip saved places sync', () => {
  before(async () => {
    mod = await import('../tripSavedPlacesSync.ts');
    const { _setTestToken } = await import('../../shared/auth.ts');
    _setTestToken(async () => 'tok');
  });
  beforeEach(() => {
    mod._setTestDeps({
      accountId: async () => 'me',
      getItem: async (k) => store.get(k) ?? null,
      setItem: async (k, v) => { store.set(k, v); },
      removeLocal: async (id) => { removedLocal.push(id); },
      ensureLocal: async (p) => { readdedLocal.push(p.id); },
    });
    calls = []; server = []; store.clear(); failPostFor = new Set(); failGet = false; failDelete = false; failDeleteOf = ''; getOverride = null; duringPost = null; beforeFailure = null; removedLocal = []; readdedLocal = [];
  });

  it('preserves a gem hint only on my exact acknowledged trip save, without overriding server details', async () => {
    server = [row('e1', 'b', 'me'), row('e2', 'x', 'crew'), row('e3', 'y', 'me')];
    const r = await mod.syncTripSavedPlaces('t1', [
      local('b', { type: 'hidden_gem', name: 'Old label' }),
      local('x', { type: 'hidden_gem', listId: 'another' }),
      local('y', { type: 'hidden_gem', listId: 'another' }),
    ]);
    assert.equal(r.state, 'ok');
    if (r.state !== 'ok') return;
    assert.equal(r.places.find(p => p.id === 'b')?.type, 'hidden_gem');
    assert.equal(r.places.find(p => p.id === 'b')?.name, 'Place b');
    assert.equal(r.places.find(p => p.id === 'x')?.type, null);
    assert.equal(r.places.find(p => p.id === 'y')?.type, null);
    assert.equal(calls.filter(c => c.method === 'POST').length, 0);
  });

  it('FIRST SYNC: every device-only save is pushed to the trip (union) and none is lost', async () => {
    server = [row('e1', 'b', 'me'), row('e2', 'x', 'crew')];
    const r = await mod.syncTripSavedPlaces('t1', [local('a'), local('b')]);
    assert.equal(r.state, 'ok');
    if (r.state !== 'ok') return;
    // 'a' was pushed; 'b' was already the member's, so it is acknowledged without a second row.
    assert.deepEqual(calls.filter((c) => c.method === 'POST').map((c) => c.body.placeId), ['a']);
    assert.deepEqual(r.places.map((p) => p.id).sort(), ['a', 'b', 'x']);
    assert.equal(r.pending, 0);
    // The crewmate's save is visible and marked as theirs.
    const x = r.places.find((p) => p.id === 'x')!;
    assert.equal(x.mine, false);
    assert.equal(removedLocal.length, 0, 'the first sync deletes nothing');
  });

  it('a push that fails keeps the save as PENDING — shown, counted, and pushed again next time', async () => {
    failPostFor = new Set(['a']);
    const first = await mod.syncTripSavedPlaces('t1', [local('a')]);
    assert.equal(first.state, 'ok');
    if (first.state === 'ok') {
      assert.equal(first.pending, 1);
      assert.equal(first.places[0]!.pending, true);
    }
    // Re-persisted on the device, so a later rewrite of the device list cannot drop it before it syncs.
    assert.deepEqual(readdedLocal, ['a']);
    failPostFor = new Set();
    calls = [];
    const second = await mod.syncTripSavedPlaces('t1', [local('a')]);
    assert.deepEqual(calls.filter((c) => c.method === 'POST').map((c) => c.body.placeId), ['a']);
    if (second.state === 'ok') assert.equal(second.pending, 0);
  });

  it('a 409 "already saved" is an acknowledgement, not a failure', async () => {
    // The list read does not show the member's row yet, but the server already has it: POST answers 409.
    server = [row('e5', 'a', 'me')];
    getOverride = [];
    const r = await mod.syncTripSavedPlaces('t1', [local('a')]);
    assert.deepEqual(calls.filter((c) => c.method === 'POST').map((c) => c.body.placeId), ['a']);
    assert.equal(r.state, 'ok');
    if (r.state === 'ok') assert.equal(r.pending, 0, '409 is not left pending');
    // And being acknowledged, it is not pushed again once the read catches up and then loses it.
    getOverride = null; server = []; calls = [];
    await mod.syncTripSavedPlaces('t1', [local('a')]);
    assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  });

  it('ONCE ACKNOWLEDGED the server is authoritative: a save removed elsewhere is dropped here, not resurrected', async () => {
    await mod.syncTripSavedPlaces('t1', [local('a')]);
    server = []; // removed on another device, or by the owner
    calls = [];
    const r = await mod.syncTripSavedPlaces('t1', [local('a')]);
    assert.equal(calls.filter((c) => c.method === 'POST').length, 0, 'not pushed back');
    assert.deepEqual(removedLocal, ['a']);
    if (r.state === 'ok') assert.deepEqual(r.places, []);
  });

  it('a crewmate saving the same place does not acknowledge MY save — mine is still pushed, so their removal cannot take mine with it', async () => {
    server = [row('e9', 'a', 'crew')];
    await mod.syncTripSavedPlaces('t1', [local('a')]);
    assert.deepEqual(calls.filter((c) => c.method === 'POST').map((c) => c.body.placeId), ['a']);
  });

  it('an unreadable server list is unavailable — nothing is pushed or dropped on a guess', async () => {
    failGet = true;
    const r = await mod.syncTripSavedPlaces('t1', [local('a')]);
    assert.equal(r.state, 'unavailable');
    assert.equal(calls.filter((c) => c.method !== 'GET').length, 0);
    assert.equal(removedLocal.length, 0);
  });

  it('removing: my server entry is DELETEd and the acknowledgement forgotten; a pending one is local only', async () => {
    const s = await mod.syncTripSavedPlaces('t1', [local('a'), local('p')]);
    assert.equal(s.state, 'ok');
    if (s.state !== 'ok') return;
    const a = s.places.find((p) => p.id === 'a')!;
    const rem = await mod.removeTripSavedPlace('t1', a);
    assert.equal(rem.state, 'done');
    assert.ok(calls.some((c) => c.method === 'DELETE' && c.url.endsWith(`/saved-places/${a.entryId}`)));
    const pending = { ...local('q'), entryId: null, pending: true, mine: true, savedBy: 'me' };
    calls = [];
    const r2 = await mod.removeTripSavedPlace('t1', pending as any);
    assert.equal(r2.state, 'done');
    assert.equal(calls.length, 0);
  });

  it('the picker toggle: a save reaches the trip list; an unsave that the server refuses is rolled back locally', async () => {
    const saved = await mod.applyTripSaveToggle('t1', local('z') as any, true);
    assert.equal(saved.state, 'synced');
    assert.ok(server.some((r) => r.place_id === 'z' && r.user_id === 'me'));
    failDelete = true;
    const un = await mod.applyTripSaveToggle('t1', local('z') as any, false);
    assert.equal(un.state, 'failed');
    assert.deepEqual(readdedLocal, ['z']);
    failDelete = false;
    const un2 = await mod.applyTripSaveToggle('t1', local('z') as any, false);
    assert.equal(un2.state, 'synced');
    assert.equal(server.some((r) => r.place_id === 'z'), false);
  });

  describe('while a place is being removed', () => {
    const posts = () => calls.filter((c) => c.method === 'POST').map((c) => c.body.placeId);
    const deletes = () => calls.filter((c) => c.method === 'DELETE').map((c) => c.url.split('/').pop());
    const shown = (r: Awaited<ReturnType<Mod['syncTripSavedPlaces']>>) => (r.state === 'ok' ? r.places.map((p) => p.id) : r.state);
    const acknowledged = () => JSON.parse(store.get('@travel_buddy/trip_saved_places_acked_v1:me:t1') ?? '[]').sort();

    it('it is not pushed, nor from a device list that was read before the end', async () => {
      const readAt = mod.removalsSoFar();
      const end = mod.beginRemoval('t1', ['a']);
      assert.deepEqual(shown(await mod.syncTripSavedPlaces('t1', [local('a'), local('b')], readAt)), ['b']);
      end(true);
      assert.deepEqual(shown(await mod.syncTripSavedPlaces('t1', [local('a')], readAt)), ['b']);
      assert.deepEqual(posts(), ['b']);
      server = [];
      await mod.syncTripSavedPlaces('t2', [local('a', { listId: 't2' })], readAt);
      assert.deepEqual(posts(), ['b', 'a'], 'the same place in another trip is another save');
      server = [];
      await mod.syncTripSavedPlaces('t1', [local('a')]);
      assert.deepEqual(posts(), ['b', 'a', 'a'], 'what the device holds after the end was saved again');
    });

    it('a removal that failed leaves it to be pushed', async () => {
      const readAt = mod.removalsSoFar();
      mod.beginRemoval('t1', ['a'])(false);
      await mod.syncTripSavedPlaces('t1', [local('a')], readAt);
      assert.deepEqual(posts(), ['a']);
    });

    it('a save that was on its way is deleted again, and is shown when that fails', async () => {
      duringPost = () => mod.beginRemoval('t1', ['a'])(true);
      assert.deepEqual(shown(await mod.syncTripSavedPlaces('t1', [local('a')])), []);
      assert.deepEqual([server, deletes().length, acknowledged()], [[], 1, []]);
      failDelete = true;
      duringPost = () => mod.beginRemoval('t1', ['a'])(true);
      assert.deepEqual(shown(await mod.syncTripSavedPlaces('t1', [local('a')])), ['a']);
      assert.deepEqual([server.length, acknowledged()], [1, ['a']]);
    });

    it('a push that fails does not put it back on the device', async () => {
      failPostFor = new Set(['a']);
      beforeFailure = () => mod.beginRemoval('t1', ['a'])(true);
      const r = await mod.syncTripSavedPlaces('t1', [local('a')]);
      assert.deepEqual([shown(r), r.state === 'ok' && r.pending, readdedLocal], [[], 0, []]);
    });

    it('saved again while the first save was on its way, it stays', async () => {
      duringPost = async () => {
        mod.beginRemoval('t1', ['a'])(true);
        assert.equal((await mod.applyTripSaveToggle('t1', local('a') as any, true)).state, 'synced');
      };
      assert.deepEqual(shown(await mod.syncTripSavedPlaces('t1', [local('a')])), ['a']);
      assert.deepEqual([server.map((r) => r.place_id), deletes()], [['a'], []]);
    });

    it('a sync that ends after the removal does not bring back its acknowledgement', async () => {
      server = [row('e1', 'a', 'me')];
      const r = await mod.syncTripSavedPlaces('t1', [local('a')]);
      assert.deepEqual(acknowledged(), ['a']);
      const [line] = r.state === 'ok' ? r.places : [];
      duringPost = async () => { await mod.removeTripSavedPlace('t1', line!); await mod.forgetRemoved('t1', [line!]); };
      await mod.syncTripSavedPlaces('t1', [local('a'), local('b')]);
      assert.deepEqual(acknowledged(), ['b']);
    });

    it('until its copy is gone from the device it stays acknowledged, so that a sync drops the copy and pushes nothing', async () => {
      server = [row('e1', 'a', 'me')];
      const r = await mod.syncTripSavedPlaces('t1', [local('a')]);
      assert.equal((await mod.removeTripSavedPlace('t1', (r.state === 'ok' ? r.places : [])[0]!)).state, 'done');
      assert.deepEqual(shown(await mod.syncTripSavedPlaces('t1', [local('a')])), []);
      assert.deepEqual([posts(), removedLocal], [[], ['a']]);
    });

    it('a new save that has to wait does not count as acknowledged by an earlier one', async () => {
      await mod.applyTripSaveToggle('t1', local('a') as any, true);
      server = []; // Removed on another device. This one has not read the list since.
      failPostFor = new Set(['a']);
      assert.equal((await mod.applyTripSaveToggle('t1', local('a') as any, true)).state, 'pending');
      failPostFor = new Set();
      assert.deepEqual(shown(await mod.syncTripSavedPlaces('t1', [local('a')])), ['a']);
      assert.deepEqual(removedLocal, []);
    });
  });

  describe('one place under several ids', () => {
    const U = '5e000000-0000-4000-8000-0000000000aa';
    const [DB, PLACE] = [`db/${U}`, `place:${U}`];
    const sync = async (device: any[] = []) => {
      const r = await mod.syncTripSavedPlaces('t1', device);
      assert.equal(r.state, 'ok');
      return r.state === 'ok' ? r.places : [];
    };
    const deleted = () => calls.filter((c) => c.method === 'DELETE').map((c) => c.url.split('/').pop());

    it('is shown once, as my save, and removing it leaves the crewmate\'s row and its line', async () => {
      server = [row('crew', PLACE, 'b'), row('mine', DB, 'me'), row('other', `db/${U.replace('aa', 'bb')}`, 'b')];
      const places = await sync();
      assert.deepEqual(places.map((p) => [p.id, p.entryId, p.mine]).sort(), [[`db/${U.replace('aa', 'bb')}`, 'other', false], [DB, 'mine', true]].sort());
      const mine = places.find((p) => p.mine)!;
      assert.equal((await mod.removeTripSavedPlace('t1', mine)).state, 'done');
      assert.deepEqual(deleted(), ['mine']);
      assert.deepEqual(mod.savesLeftAfterRemoval(mine).map((p) => [p.id, p.entryId, p.mine]), [[PLACE, 'crew', false]]);
    });

    it('one removal deletes all my rows, and no pending save hides a line of its own', async () => {
      server = [row('e1', PLACE, 'me'), row('e2', DB, 'me'), row('e3', U, 'me'), row('e4', PLACE, 'b')];
      const places = await sync([local(PLACE), local(DB), local(U)]);
      assert.equal(places.length, 1);
      assert.deepEqual([...mod.heldIds(places[0]!)].sort(), [DB, PLACE, U].sort());
      assert.equal((await mod.removeTripSavedPlace('t1', places[0]!)).state, 'done');
      assert.deepEqual(deleted().sort(), ['e1', 'e2', 'e3']);
      assert.deepEqual(server.map((r) => r.id), ['e4']);
      await mod.forgetRemoved('t1', [places[0]!]);
      assert.deepEqual(JSON.parse([...store.values()][0]!), [], 'every removed id is forgotten, so a later save is pushed again');
    });

    it('a removal that worked in part is not done, resurrects nothing, and can be finished', async () => {
      server = [row('e1', PLACE, 'me'), row('e2', DB, 'me')];
      const device = [local(PLACE), local(DB)];
      const [shown] = await sync(device);
      failDeleteOf = 'e2';
      assert.notEqual((await mod.removeTripSavedPlace('t1', shown!)).state, 'done');
      calls = [];
      const after = await sync(device);
      assert.equal(calls.filter((c) => c.method === 'POST').length, 0, 'the row that is gone is not pushed back');
      assert.deepEqual(after.map((p) => p.entryId), ['e2']);
      failDeleteOf = '';
      assert.equal((await mod.removeTripSavedPlace('t1', shown!)).state, 'done', 'the row already gone does not block a retry of the same line');
      assert.deepEqual(server, []);
    });

    it('my pending save is shown before a crewmate\'s row for the place', async () => {
      server = [row('crew', PLACE, 'b')];
      failPostFor = new Set([DB]);
      const places = await sync([local(DB)]);
      assert.deepEqual(places.map((p) => [p.id, p.pending, p.mine]), [[DB, true, true]]);
      assert.deepEqual(mod.savesLeftAfterRemoval(places[0]!).map((p) => p.entryId), ['crew']);
    });

    it('the picker\'s unsave removes my rows under every id, and fails when one stays', async () => {
      server = [row('e1', PLACE, 'me'), row('e2', DB, 'me'), row('e3', PLACE, 'b')];
      failDeleteOf = 'e2';
      assert.equal((await mod.applyTripSaveToggle('t1', local(DB) as any, false)).state, 'failed');
      assert.deepEqual(readdedLocal, [DB]);
      failDeleteOf = '';
      assert.equal((await mod.applyTripSaveToggle('t1', local(DB) as any, false)).state, 'synced');
      assert.deepEqual(server.map((r) => r.id), ['e3']);
    });

    it('a save made offline after such an unsave stays pending and is not taken for one removed elsewhere', async () => {
      server = [row('e1', PLACE, 'me'), row('e2', DB, 'me')];
      await sync();
      await mod.applyTripSaveToggle('t1', local(PLACE) as any, false);
      failPostFor = new Set([DB]);
      assert.equal((await mod.applyTripSaveToggle('t1', local(DB) as any, true)).state, 'pending');
      assert.deepEqual((await sync([local(DB)])).map((p) => [p.id, p.pending]), [[DB, true]]);
      assert.deepEqual(removedLocal, []);
    });
  });

  it('a request that nobody answers ends after a time: the removal fails, a save stays pending, the list is unreadable', async () => {
    const answered = globalThis.fetch;
    const signals: AbortSignal[] = [];
    // Never answers, not even when its request is given up.
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => {});
    }) as typeof fetch;
    const turns = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const mine = { ...local('a'), entryId: 'e-a', savedBy: 'me', mine: true, pending: false };
      const work: Array<[() => Promise<unknown>, number, unknown]> = [
        [() => mod.removeTripSavedPlace('t1', mine), 30_000, { state: 'unavailable', detail: 'no answer' }],
        [() => mod.applyTripSaveToggle('t1', local('b'), true), 30_000, { state: 'pending' }],
        [() => mod.syncTripSavedPlaces('t1', []), 15_000, { state: 'unavailable', detail: 'no answer' }],
      ];
      for (const [start, ms, expected] of work) {
        let answer: unknown = 'waiting';
        void start().then((r) => { answer = r; });
        await turns();
        mock.timers.tick(ms - 1);
        await turns();
        assert.equal(answer, 'waiting');
        mock.timers.tick(1);
        await turns();
        assert.deepEqual(answer, expected);
      }
      assert.deepEqual(signals.map((s) => s.aborted), [true, true]);
    } finally { mock.timers.reset(); globalThis.fetch = answered; }
  });

  it('off when not configured / signed out: the device list is used as before', async () => {
    mod._setTestDeps({ accountId: async () => null, getItem: async () => null, setItem: async () => {}, removeLocal: async () => {}, ensureLocal: async () => {} });
    assert.equal((await mod.syncTripSavedPlaces('t1', [local('a')])).state, 'off');
    assert.equal(calls.length, 0);
  });
});
