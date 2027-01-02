import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import { once } from "node:events";
import { invoke, type Surface, type Row } from "./helpers/compassCacheRoute.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { feedCacheKey } from "../routes/compass.js";
import { _clearTestClient, _setTestClient, _setTestServiceClient } from "../lib/http.js";
import { _setTestNowUtc, clearUserTimezoneCache } from "../lib/localTime.js";
import { clearCompassProfileCache, getCompassProfile } from "../compass/CompassProfileService.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import {
  captureCacheBuild,
  clearL1Cache,
  getCachedFeed,
  invalidate,
  type CacheEntryType,
} from "../compass/CompassCacheEngine.js";
import { decodeRecommendationToken } from "../compass/CompassExplanationEngine.js";
import { COMPASS_LIVE_CONSTRAINTS_ENV } from "../compass/CompassLiveConstraints.js";
import { forgetReleasedScopes } from "../lib/liveClaimRead.js";
import { recordOutcome, revokeServedRecommendation } from "../compass/CompassOutcomeEngine.js";

type QueryResult = { data: Row | Row[] | null; error: null | { message: string }; count: number };
type Query = { table: string; columns: string; filters: Record<string, unknown> };

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((resolvePromise) => { resolve = resolvePromise; });
  return { promise, resolve };
}

function readBarrier(matches: (query: Query) => boolean) {
  const entered = deferred<void>();
  const released = deferred<void>();
  let used = false;
  return {
    entered: entered.promise,
    release: () => released.resolve(),
    async pause(query: Query) {
      if (used || !matches(query)) return;
      used = true;
      entered.resolve();
      await released.promise;
    },
  };
}

function fakeDatabase(userId: string, barrier: ReturnType<typeof readBarrier>) {
  const tables: Record<string, Row[]> = {
    profiles: [{ id: userId, account_status: "active", user_account_states: [], spoken_languages: ["en"] }],
    feature_flags: [
      { flag: "COMPASS_ENABLED", enabled: true },
      { flag: "COMPASS_FEED_ENABLED", enabled: true },
      { flag: "COMPASS_FALLBACK_MODE_ENABLED", enabled: false }, { flag: "rent_buddy_enabled", enabled: true },
    ],
    compass_feed_cache: [],
    compass_cache_invalidations: [],
  };
  const upserts: Row[] = [];
  const unexpectedMethods: string[] = [];
  const reads: Query[] = [];
  const faults = new Set<string>();

  function from(table: string) {
    const query: Query = { table, columns: "*", filters: {} };
    const predicates: Array<(row: Row) => boolean> = [];
    let operation: "read" | "delete" | "upsert" | "insert" | "update" = "read";
    let values: Row[] = [];
    let conflict: string[] = [], returning = false;
    let executed: Promise<QueryResult> | undefined;
    const execute = (single = false): Promise<QueryResult> => {
      if (executed) return executed;
      executed = (async () => {
        const matching = (tables[table] ?? []).filter((row) => predicates.every((predicate) => predicate(row)));
        if (operation === "read") {
          const snapshot = structuredClone(matching);
          const read = { ...query, filters: { ...query.filters } };
          reads.push(read);
          await barrier.pause(read);
          if (faults.has(table)) return { data: null, error: { message: "private failure" }, count: 0 };
          return { data: single ? snapshot[0] ?? null : snapshot, error: null, count: snapshot.length };
        }
        if (faults.has(`${operation} ${table}`)) return { data: null, error: { message: "private failure" }, count: 0 };
        if (operation === "delete") {
          tables[table] = (tables[table] ?? []).filter((row) => !matching.includes(row));
        } else if (operation === "update") {
          for (const row of matching) Object.assign(row, values[0]);
        } else {
          for (const value of values) {
            if (table === "compass_feed_cache" && operation === "upsert") {
              upserts.push(structuredClone(value));
              tables[table] = tables[table]!.filter((row) => row.user_id !== value.user_id || row.cache_key !== value.cache_key);
            }
            const current = operation === "upsert" && conflict.length
              ? (tables[table] ?? []).find((row) => conflict.every((column) => row[column] === value[column])) : undefined;
            if (current) Object.assign(current, structuredClone(value));
            else (tables[table] ??= []).push(structuredClone(value));
          }
        }
        // An update that ends with a select answers the rows that it changed.
        return { data: operation === "update" && returning ? structuredClone(matching) : null, error: null, count: matching.length };
      })();
      return executed;
    };

    const builder = new Proxy({} as Record<string, unknown>, {
      get(_target, property: string) {
        if (property === "then") return (resolve: (result: QueryResult) => unknown, reject: (error: unknown) => unknown) => execute().then(resolve, reject);
        if (property === "maybeSingle" || property === "single") return () => execute(true);
        if (property === "select") return (columns = "*") => { query.columns = columns; returning = operation !== "read"; return builder; };
        if (property === "eq" || property === "is") return (column: string, value: unknown) => {
          query.filters[column] = value;
          predicates.push((row) => row[column] === value);
          return builder;
        };
        if (property === "neq") return (column: string, value: unknown) => { predicates.push((row) => row[column] !== value); return builder; };
        if (property === "in") return (column: string, values: unknown[]) => { predicates.push((row) => values.includes(row[column])); return builder; };
        if (property === "gt" || property === "gte" || property === "lt" || property === "lte") return (column: string, value: string | number) => {
          predicates.push((row) => {
            const actual = row[column] as string | number;
            if (property === "gt") return actual > value;
            if (property === "gte") return actual >= value;
            if (property === "lt") return actual < value;
            return actual <= value;
          });
          return builder;
        };
        if (property === "not") return (column:string, op:string, value:unknown) => {
          if (op === "eq") predicates.push(row => row[column] !== value);
          return builder;
        };
        if (property === "ilike") return (column: string, pattern: string) => {
          query.filters[column] = pattern;
          return builder;
        };
        if (["like", "order", "limit", "range", "or"].includes(property)) return () => builder;
        if (property === "delete") return () => { operation = "delete"; return builder; };
        if (property === "insert" || property === "upsert" || property === "update") return (value: Row | Row[], options?: { onConflict?: string }) => {
          operation = property;
          conflict = options?.onConflict?.split(",") ?? [];
          values = Array.isArray(value) ? value : [value];
          return builder;
        };
        unexpectedMethods.push(`${table}.${property}`);
        throw new Error(`Unsupported fake query method ${table}.${property}`);
      },
    });
    return builder;
  }

  const db = {
    from,
    rpc: async () => ({ data: [], error: null }),
    auth: {
      getUser: async (token: string) => {
        assert.equal(token, "cache-build-route-token");
        return { data: { user: { id: userId } }, error: null };
      },
    },
  } as unknown as SupabaseClient;
  return { db, tables, upserts, unexpectedMethods, reads, faults };
}

function cacheEntries(surface: Surface, reads: Query[]): Array<{ key: string; type: CacheEntryType }> {
  if (surface === "frontload") return [1, 2, 3].map((tier) => {
    const prefix = `frontload:tier${tier}:wifi:v2:`;
    const key = reads.map(q=>String(q.filters.cache_key)).find(key=>key.startsWith(prefix));
    assert.ok(key && /^[0-9a-f]{64}$/.test(key.slice(prefix.length)), "scoped tier key");
    return { key, type: "frontload" };
  });
  return [{ key: feedCacheKey(surface === "section" ? "section:for_you" : "feed", undefined, 0, 13), type: surface === "section" ? "section" : "feed" }];
}

const settleWrites = () => new Promise<void>((resolve) => setImmediate(resolve));
let networkCalls = 0;

beforeEach(() => {
  clearL1Cache();
  clearCompassProfileCache();
  invalidateFlagsCache();
  clearUserTimezoneCache();
  _setTestNowUtc(new Date("2026-10-16T13:00:00Z"));
  networkCalls = 0;
  mock.method(globalThis, "fetch", async () => { networkCalls += 1; throw new Error("Network is forbidden in cache route tests"); });
});

afterEach(() => {
  mock.restoreAll();
  _clearTestClient();
  _setTestServiceClient(null);
  clearL1Cache();
  clearCompassProfileCache();
  invalidateFlagsCache();
  clearUserTimezoneCache();
  _setTestNowUtc(null);
  assert.equal(networkCalls, 0);
});

describe("Compass real route cache-build provenance", () => {
  const cases: Array<{ surface: Surface; boundary: string; matches: (query: Query) => boolean; earlierWrites?: number }> = [];
  for (const surface of ["feed", "section", "frontload"] as const) {
    cases.push({ surface, boundary: "profile loading", matches: (query) => query.table === "profiles" && query.columns.includes("spoken_languages") });
    cases.push({ surface, boundary: "candidate loading", matches: (query) => query.table === "posts" && query.columns.includes("canonical_place_id") });
  }
  cases.push({ surface: "frontload", boundary: "tier 2 data loading", matches: (query) => query.table === "buddy_profiles", earlierWrites: 1 });
  cases.push({ surface: "frontload", boundary: "tier 3 cache lookup", matches: (query) => query.table === "compass_feed_cache" && String(query.filters.cache_key).startsWith("frontload:tier3:wifi:v2:"), earlierWrites: 2 });

  for (const { surface, boundary, matches, earlierWrites = 0 } of cases) {
    it(`${surface}: invalidation during ${boundary} fences old writes but allows a fresh request`, { timeout: 5_000 }, async () => {
      const userId = randomUUID();
      const barrier = readBarrier(matches);
      const fake = fakeDatabase(userId, barrier);
      _setTestClient(fake.db, true);
      const pending = invoke(surface);
      try {
        await Promise.race([barrier.entered, pending.then(() => { throw new Error(`route completed before reaching ${boundary}`); })]);
        await settleWrites();
        assert.equal(fake.upserts.length, earlierWrites);
        await invalidate(fake.db, userId, "route-build-race");
        assert.notEqual(captureCacheBuild(userId), null, "delete completed; suppression must be generation-based, not a stuck invalidation");
        assert.equal(fake.tables.compass_feed_cache!.length, 0);
        barrier.release();
        await pending;
        await settleWrites();
        assert.equal(fake.upserts.length, earlierWrites, "old build must not start any post-invalidation L2 upsert");
        assert.equal(fake.tables.compass_feed_cache!.length, 0, "old build must not restore L2 rows");
        for (const entry of cacheEntries(surface, fake.reads)) {
          assert.equal(await getCachedFeed(null, userId, entry.key, entry.type), null, `${entry.key} must not repopulate L1`);
        }

        const fresh = await invoke(surface);
        await settleWrites();
        const entries = cacheEntries(surface, fake.reads);
        assert.equal(fake.upserts.length - earlierWrites, entries.length, "a post-invalidation request still reaches every product cache writer");
        assert.deepEqual(fake.tables.compass_feed_cache!.map((row) => row.cache_key).sort(), entries.map((entry) => entry.key).sort());
        for (const [index, entry] of entries.entries()) {
          const expected = surface === "frontload" ? fresh[`tier${index + 1}`] : fresh;
          const cached = await getCachedFeed(null, userId, entry.key, entry.type);
          assert.notEqual(cached, null, `${entry.key} must populate L1 for the fresh request`);
          assert.deepEqual(cached, fake.tables.compass_feed_cache!.find((row) => row.cache_key === entry.key)?.payload);
          if (surface !== "frontload") assert.deepEqual(cached, expected);
        }
        clearL1Cache();
        for (const entry of entries) {
          const cached = await getCachedFeed(fake.db, userId, entry.key, entry.type);
          assert.notEqual(cached, null, `${entry.key} must also be readable from L2`);
          assert.deepEqual(cached, fake.tables.compass_feed_cache!.find((row) => row.cache_key === entry.key)?.payload);
        }
        assert.deepEqual(fake.unexpectedMethods, []);
      } finally {
        barrier.release();
        await pending;
      }
    });
  }
});

describe("Compass decisions retire cached recommendations", () => {
  for (const action of ["settings", "context"] as const) {
    it(`${action} retires the viewer's feed, section and preloads before acknowledgement`, async () => {
      const userId = randomUUID();
      const fake = fakeDatabase(userId, readBarrier(() => false));
      _setTestClient(fake.db, true);
      const surfaces = ["feed", "section", "frontload"] as const;
      for (const surface of surfaces) await invoke(surface);
      await settleWrites();
      const entries = surfaces.flatMap(surface=>cacheEntries(surface, fake.reads));
      assert.equal(fake.tables.compass_feed_cache!.length, entries.length);
      const previous = captureCacheBuild(userId);
      const result = await invoke(action);
      if (action === "context") assert.equal(result.ok, true);
      else assert.equal((result.settings as Row).use_history, false);
      assert.notDeepEqual(captureCacheBuild(userId), previous);
      assert.equal(fake.tables.compass_feed_cache!.length, 0);
      for (const entry of entries) assert.equal(await getCachedFeed(null, userId, entry.key, entry.type), null);
      assert.equal(fake.tables.compass_cache_invalidations!.length, 1);
    });
  }
  it("a late profile read cannot restore ignored items after reset", {timeout:5000}, async () => {
    const userId = randomUUID();
    const barrier = readBarrier(query => query.table === "compass_user_preferences");
    const fake = fakeDatabase(userId, barrier);
    fake.tables.compass_user_preferences = [{user_id:userId, ignored_item_ids:["prior"]}];
    _setTestClient(fake.db, true);
    const pending = getCompassProfile(fake.db, userId);
    try {
      await barrier.entered;
      assert.equal((await invoke("context")).ok, true);
    } finally {
      barrier.release();
    }
    assert.deepEqual((await pending).ignoredItemIds, ["prior"]);
    assert.deepEqual((await getCompassProfile(fake.db,userId)).ignoredItemIds, []);
  });
});

for (const surface of ["feed", "section"] as const) {
  it(`${surface} checks settings on hot and persisted hits, including a different writer`, async () => {
    const userId = randomUUID();
    const fake = fakeDatabase(userId, readBarrier(() => false));
    _setTestClient(fake.db, true);
    const stored = {user_id:userId, use_location:true, use_chosen_city:true, use_trip_data:true, use_saved_items:true,
      use_history:true, show_buddy_recommendations:true, show_people_recommendations:true, allow_smart_notifications:true,
      updated_at:"2026-12-15T00:00:00Z"};
    fake.tables.compass_settings = [stored];
    await invoke(surface);
    await settleWrites();
    await invoke(surface);
    await settleWrites();
    assert.equal(fake.upserts.length, 1, "same settings reuse a hot entry");
    stored.show_people_recommendations = false;
    await invoke(surface);
    await settleWrites();
    assert.equal(fake.upserts.length, 2, "another worker can update a setting without touching local memory");
    assert.notEqual(fake.upserts[0]!.cache_key, fake.upserts[1]!.cache_key);
    fake.faults.add("compass_settings");
    for (const disk of [false,true]) {
      if (disk) clearL1Cache();
      const blocked = await invoke(surface,503);
      assert.equal(blocked.sections, undefined);
      assert.doesNotMatch(JSON.stringify(blocked), /private failure/);
    }
    fake.faults.clear();
    fake.tables.compass_settings = [{...stored, use_history:null}];
    await invoke(surface,503);
    assert.equal(fake.upserts.length, 2);
    fake.tables.compass_settings = [stored];
    await invoke(surface);
    await settleWrites();
    assert.equal(fake.upserts.length, 2, "unchanged permission version can use the durable entry");
  });
}

for (const surface of ["feed","section"] as const) {
  it(`${surface} rechecks private hides and temporary dismissals on warm and persisted pages`,async()=>{
    const userId = randomUUID();
    const fake = fakeDatabase(userId, readBarrier(()=>false));
    _setTestClient(fake.db, true);
    const read = async () => { await invoke(surface); await settleWrites(); };
    await read();
    await read();
    assert.equal(fake.upserts.length,1);
    fake.tables.compass_user_preferences=[{user_id:userId,ignored_item_ids:["gem:hidden"]}];
    await read();
    assert.equal(fake.upserts.length,2,"another worker hid a pick");
    const context={user_id:userId,signals:{session_suppressed_ids:["event-a"]},expires_at:new Date(Date.now()+60000).toISOString()};
    fake.tables.compass_recent_context=[context];
    clearL1Cache();
    await read();
    assert.equal(fake.upserts.length,3,"another worker temporarily dismissed a pick");
    for(const field of ['compass_user_preferences','compass_recent_context']) {
      fake.faults.add(field);
      for(const disk of [false,true]) {
        if (disk) clearL1Cache();
        const withheld=await invoke(surface,503);
        assert.equal(withheld.sections,undefined);
      }
      fake.faults.clear();
    }
    context.expires_at=new Date(Date.now()-1000).toISOString();
    await read();
    assert.equal(fake.upserts.length,3,"expired dismissals can reuse the matching permanent-hide scope");
    for(const entry of fake.upserts) assert.doesNotMatch(String(entry.cache_key),/gem:hidden|event-a/);
  });
}

function seedPreviews() {
  const userId = randomUUID();
  const fake = fakeDatabase(userId, readBarrier(() => false));
  _setTestClient(fake.db, true);
  const city = "Lisbon";
  const author = randomUUID();
  fake.tables.user_location_state = [{user_id:userId,city}];
  fake.tables.posts = [{id:"post-a",location_city:city,content:"public caption",status:"active",
    post_status:"published",visibility:"public",author_id:author,created_at:new Date().toISOString()}];
  fake.tables.events = ["public", "private", undefined].map((visibility, i) => ({
    id:`event-${i}`, host_id:author, state:"open", title:`Meetup ${i}`, city, visibility,
    starts_at:new Date(Date.now()+3600000).toISOString(),
  }));
  fake.tables.buddy_profiles = [{user_id:author,city,display_name:"Guide",verified:true,status:"active"}];
  fake.tables.discovery_places = [{id:"cafe",name:"Cafe",submitted_by:userId,city}];
  return {fake,userId,author};
}
function preview(body: Row, name: string, tier = 2): string[] {
  const entry = (body[`tier${tier}`] as Row[]).find(row=>row.type === name);
  assert.ok(entry && Array.isArray(entry.data), `missing preview ${name}`);
  return entry.data.map(item => item.id ?? item.user_id);
}
it("supports a tier zero only request with no previews, cache entries or candidate reads", async () => {
  const {fake} = seedPreviews();
  const result = await invoke("frontload",200,"0");
  assert.deepEqual([result.tier1,result.tier2,result.tier3],[[],[],[]]);
  assert.equal(fake.reads.some(q=>["compass_feed_cache","events","buddy_profiles","posts","notifications"].includes(q.table)),false);
  assert.equal(fake.upserts.length,0);
  assert.equal((result.tier0 as Row[]).some(item=>item.type==="feature_flags"),true);
  await invoke("frontload",400,"99");
});
for (const surface of ["frontload", "preload-manifest", "me/active-reward"] as const) {
  it(`${surface} sends private no-store on a verified response`, async () => {
    seedPreviews();
    const headers: Row = {};
    await invoke(surface,200,"0",headers);
    assert.equal(headers["Cache-Control"],"private, no-store");
  });
}
it("previews require public events and discard private or unpublished sources on hot and persisted hits",async()=>{
  const {fake} = seedPreviews();
  const result = await invoke("frontload");
  assert.deepEqual(preview(result,"top_events"),["event-0"]);
  assert.deepEqual(preview(result,"city_pulse_preview",1),["post-a"]);
  fake.tables.events![0]!.visibility = "private";
  fake.tables.posts![0]!.post_status = "scheduled";
  for (const disk of [false,true]) {
    if (disk) clearL1Cache();
    const withdrawn = await invoke("frontload");
    assert.deepEqual(preview(withdrawn,"top_events"),[]);
    assert.deepEqual(preview(withdrawn,"city_pulse_preview",1),[]);
    assert.doesNotMatch(JSON.stringify(withdrawn),/Meetup 0|public caption/);
  }
});
it("preloads respect permanent hides, temporary dismissals, location and suggestion choices on hot hits",async()=>{
  const {fake,userId,author} = seedPreviews();
  const first = await invoke("frontload");
  assert.deepEqual(preview(first,"top_buddies"),[author]);
  assert.deepEqual(preview(first,"saved_places"),["cafe"]);
  fake.tables.compass_user_preferences = [{user_id:userId,ignored_item_ids:["event-0","place:cafe"]}];
  fake.tables.compass_recent_context = [{user_id:userId,signals:{session_suppressed_ids:["post-a"]},
    expires_at:new Date(Date.now()+60000).toISOString()}];
  const hidden = await invoke("frontload");
  assert.deepEqual(preview(hidden,"city_pulse_preview",1),[]);
  assert.deepEqual(preview(hidden,"top_events"),[]);
  assert.deepEqual(preview(hidden,"saved_places"),[]);
  assert.doesNotMatch(JSON.stringify(hidden),/Meetup 0|public caption/);
  fake.tables.compass_user_preferences = [];
  fake.tables.compass_recent_context = [];
  fake.tables.compass_settings = [{user_id:userId,use_location:false,use_chosen_city:false,use_trip_data:false,
    use_saved_items:false,use_history:false,show_buddy_recommendations:false,show_people_recommendations:false,
    allow_smart_notifications:false,updated_at:"2026-12-16T01:00:00Z"}];
  const restricted = await invoke("frontload");
  assert.deepEqual(preview(restricted,"top_events"),[]);
  assert.deepEqual(preview(restricted,"top_buddies"),[]);
  assert.deepEqual(preview(restricted,"saved_places"),[]);
  assert.deepEqual(preview(restricted,"city_pulse_preview",1),[]);
  // Without the digest at the end: its hexadecimal letters can spell "cafe" by chance.
  for (const entry of fake.upserts) assert.doesNotMatch(String(entry.cache_key).replace(/:v2:[0-9a-f]{64}$/,""),/event-0|post-a|Lisbon|cafe/);
  fake.faults.add("compass_settings");
  await invoke("frontload",503);
});
it("a preload that was built while Rent a Buddy was on offers no Buddy once it is switched off, on a hot and on a persisted hit",async()=>{
  const {fake,author} = seedPreviews();
  assert.deepEqual(preview(await invoke("frontload"),"top_buddies"),[author]);
  fake.tables.feature_flags = fake.tables.feature_flags!.map(row=>row.flag==="rent_buddy_enabled"?{...row,enabled:false}:row);
  for (const disk of [false,true]) {
    if (disk) clearL1Cache();
    const off = await invoke("frontload");
    assert.deepEqual(preview(off,"top_buddies"),[]);
    assert.deepEqual(preview(off,"top_events"),["event-0"],"nothing else goes away");
  }
});
for (const surface of ["feed","section","frontload"] as const) {
  it(`${surface} uses both block directions and mutes with a warm profile and after an L1 eviction`,async()=>{
    const {fake,userId,author} = seedPreviews();
    await invoke(surface);
    await settleWrites();
    const cold = fake.upserts.length;
    assert.ok(cold > 0);
    await invoke(surface);
    await settleWrites();
    assert.equal(fake.upserts.length,cold);
    fake.tables.blocks = [{blocker_id:author,blocked_id:userId}];
    const blocked = await invoke(surface);
    await settleWrites();
    assert.ok(fake.upserts.length > cold,"the old audience must miss");
    if (surface === "frontload") {
      assert.deepEqual(preview(blocked,"top_buddies"),[]);
      assert.equal(((blocked.tier0 as Row[]).find(x=>x.type==="safety_state")!.data as Row).blockerCount,1);
    }
    assert.doesNotMatch(JSON.stringify(blocked),/Meetup 0|public caption/);
    fake.tables.blocks = [];
    fake.tables.user_mutes = [{muter_id:userId,muted_id:author}];
    clearL1Cache();
    const muted = await invoke(surface);
    assert.doesNotMatch(JSON.stringify(muted),/Meetup 0|public caption/);
    if (surface === "frontload") assert.deepEqual(preview(muted,"top_buddies"),[]);
    for (const table of ["blocks","user_mutes"]) {
      fake.faults.add(table);
      if (surface === "frontload") await invoke(surface,503);
      else {
        const safe = await invoke(surface,"safety");
        assert.equal(safe.fallback,true);
        assert.deepEqual(safe.safeItems,[]);
        assert.doesNotMatch(JSON.stringify(safe),/Meetup 0|public caption/);
        if (surface === "feed") assert.deepEqual((safe.sections as Row[]).map(s=>s.name),["safety_tools"]);
      }
      fake.faults.clear();
    }
  });
}

it("a second process withdraws settings during a read with the reader's local caches still hot", {timeout:30000}, async()=>{
  const {userId, fake, author} = seedPreviews();
  const headers: Row = {};
  const context = await invoke("me/context",200,undefined,headers);
  assert.equal((context.profile as Row).currentCity,"Lisbon");
  for (const surface of ["feed","section","frontload"] as const) await invoke(surface);
  await settleWrites();
  assert.deepEqual(preview(await invoke("frontload"),"top_buddies"),[author]);
  const entries = fake.tables.compass_feed_cache!.map(row=>String(row.cache_key)).sort();
  assert.equal(entries.length,5);
  const reader = captureCacheBuild(userId);
  // Pause a second frontload after reading settings, before it can respond.
  const barrier = readBarrier(q=>q.table==="rent_buddy_bookings");
  const delayed = fakeDatabase(userId,barrier);
  Object.assign(delayed.tables, fake.tables);
  _setTestClient(delayed.db,true);
  const loading = invoke("frontload",503);
  const child = fork(new URL("./helpers/compassCacheWorker.ts",import.meta.url),[],{
    execArgv:["--import","tsx/esm"],env:{...process.env,NODE_TEST_CONTEXT:undefined},
  });
  const exit = once(child,"exit");
  let committed = false;
  const methods = new Set(["select","eq","is","in","maybeSingle","single","delete","insert","upsert","limit","order"]);
  try {
    await Promise.race([barrier.entered,loading.then(()=>{throw new Error("read never paused");})]);
    child.on("message",async (msg:any)=>{
      if (msg.done) {
        assert.notEqual(msg.pid,process.pid);
        assert.equal(msg.result.settings.use_location,false);
        committed = true;
        return;
      }
      assert.ok(["profiles","compass_settings","compass_feed_cache","compass_cache_invalidations"].includes(msg.table));
      let query: any = delayed.db.from(msg.table);
      for (const [method,...args] of msg.calls) {
        assert.ok(methods.has(method),method);
        query = query[method](...args);
      }
      child.send({id:msg.id,result:await query});
    });
    child.send(userId);
    assert.deepEqual(await exit,[0,null]);
    assert.ok(committed);
    assert.deepEqual(delayed.tables.compass_cache_invalidations![0]!.affected_keys instanceof Array
      ? [...delayed.tables.compass_cache_invalidations![0]!.affected_keys as string[]].sort() : [], entries);
    assert.equal(delayed.tables.compass_feed_cache!.length,0);
    assert.deepEqual(captureCacheBuild(userId),reader,"the other process cannot evict the reader's L1");
  } finally {
    if (child.exitCode === null) child.kill();
    barrier.release();
    await loading;
  }
  const fresh = await invoke("me/context");
  assert.equal(headers["Cache-Control"],"private, no-store");
  assert.equal((fresh.profile as Row).currentCity,null);
  for (const disk of [false,true]) {
    if (disk) clearL1Cache();
    for (const surface of ["feed","section","frontload"] as const) {
      const body = await invoke(surface);
      if (surface==="frontload") {
        assert.deepEqual(preview(body,"top_buddies"),[]);
        assert.deepEqual(preview(body,"top_events"),[]);
        assert.deepEqual(preview(body,"saved_places"),[]);
      }
    }
    await settleWrites();
    assert.ok(delayed.upserts.filter(row=>!entries.includes(String(row.cache_key))).length >= 5);
  }
});

it("the startup projection reads only feature flags after authorization and refuses to enable on failure",async()=>{
  const {fake} = seedPreviews();
  const initial = await invoke("frontload");
  const fullReads = fake.reads.length;
  fake.reads.length=0;
  const root = await invoke("frontload",200,"0",{},undefined,"feature_flags");
  const flag = (body:Row) => (body.tier0 as Row[]).map(entry=>entry.data);
  assert.deepEqual(flag(root),[{COMPASS_ENABLED:true}]);
  assert.equal(fake.reads.some(q=>!["profiles","feature_flags"].includes(q.table)),false);
  assert.equal(fake.reads.filter(q=>q.table==="feature_flags").length,1);
  const bytes = (body:Row) => Buffer.byteLength(JSON.stringify(body));
  assert.ok(bytes(root) < bytes(initial));
  console.log("Compass fixture reads and JSON bytes", {fullReads,fullBytes:bytes(initial),rootReads:fake.reads.length,rootBytes:bytes(root)});
  fake.faults.add("feature_flags");
  assert.deepEqual(flag(await invoke("frontload",200,"0",{},undefined,"feature_flags")),[{COMPASS_ENABLED:false}]);
});

it("rechecks the current host even when the original public event retained its ID and title", async () => {
  const {fake,userId} = seedPreviews();
  const blocked = randomUUID();
  fake.tables.blocks = [{blocker_id:blocked,blocked_id:userId}];
  assert.deepEqual(preview(await invoke("frontload"),"top_events"),["event-0"]);
  fake.tables.events![0]!.host_id = null;
  assert.deepEqual(preview(await invoke("frontload"),"top_events"),[],"without a host an event is offered to nobody new");
  fake.tables.events![0]!.host_id = blocked;
  assert.deepEqual(preview(await invoke("frontload"),"top_events"),[]);
});
it("withdraws a published post on both served pages without issuing per-card queries",async()=>{
  for (const surface of ["feed","section"] as const) {
    const {fake} = seedPreviews();
    const post = fake.tables.posts![0]!;
    fake.tables.posts = Array.from({length:6},(_,i)=>({...post,id:`post-${i}`,content:`Public post ${i}`}));
    const first = await invoke(surface);
    await settleWrites();
    assert.match(JSON.stringify(first),/Public post/);
    fake.reads.length=0;
    await invoke(surface);
    await settleWrites();
    assert.equal(fake.upserts.length,1,"a valid page still uses the hot cache");
    assert.equal(fake.reads.filter(q=>q.table==="posts").length,1,"one verification batch per source");
    for (const row of fake.tables.posts) row.visibility="private";
    const hidden = await invoke(surface);
    assert.doesNotMatch(JSON.stringify(hidden),/Public post/);
    await settleWrites();
    clearL1Cache();
    assert.doesNotMatch(JSON.stringify(await invoke(surface)),/Public post/);
  }
});

for (const surface of ["feed", "section"] as const) {
  const served = (body: Row) => (body.sections as Array<{ items: Array<{ recommendationId: string }> }>)
    .flatMap(section => section.items.map(item => item.recommendationId));

  it(`${surface} registers a new receipt for every delivery, also from the hot and the persisted cache`, async () => {
    const {fake,userId} = seedPreviews();
    const rows = () => fake.tables.compass_served_recommendations ?? [];
    const deliveries: string[][] = [];
    for (const from of ["build", "hot", "persisted"]) {
      if (from === "persisted") clearL1Cache();
      const ids = served(await invoke(surface));
      // Read before any later tick: the receipt exists when the answer does.
      const registered = rows().filter(row => ids.includes(String(row.recommendation_id)));
      assert.ok(ids.length > 0);
      assert.equal(registered.length, new Set(ids).size, `${from}: every receipt has its own row`);
      for (const row of registered) {
        assert.equal(row.user_id, userId);
        assert.equal(row.revoked_at ?? null, null, `${from}: an earlier withdrawal does not reach a later delivery`);
        assert.equal(row.first_visible_at ?? null, null, `${from}: an earlier sighting does not prove a later delivery`);
        const token = decodeRecommendationToken(String(row.recommendation_id));
        assert.deepEqual([token?.userId, token?.itemId, token?.sectionName], [userId, row.item_id, row.section_name]);
        if (surface === "section") assert.equal(row.section_name, "for_you");
      }
      deliveries.push(ids);
      for (const row of rows()) Object.assign(row, {
        first_visible_at: "2026-10-16T13:00:00Z", revoked_at: "2026-10-16T13:01:00Z", revocation_reason: "user_withdrawn",
      });
      await settleWrites();
      assert.equal(fake.upserts.length, 1, `${from}: the ranked page is built once`);
    }
    const items = deliveries.map(ids => ids.map(id => decodeRecommendationToken(id)!.itemId));
    assert.deepEqual(items[1], items[0]);
    assert.deepEqual(items[2], items[0]);
    assert.equal(new Set(deliveries.flat()).size, 3 * new Set(deliveries[0]).size, "no receipt is ever served twice");
    assert.deepEqual(fake.unexpectedMethods, []);
  });

  it(`${surface} refuses a built, hot or persisted page whose receipts could not be registered`, async () => {
    const {fake} = seedPreviews();
    const refused = async () => {
      const body = await invoke(surface, 503);
      assert.equal(body.error, "degraded_unavailable");
      assert.equal(body.sections, undefined);
      assert.doesNotMatch(JSON.stringify(body), /private failure|Meetup 0|public caption/);
    };
    fake.faults.add("upsert compass_served_recommendations");
    await refused();
    await settleWrites();
    assert.equal(fake.upserts.length, 0, "a refused build is not cached");
    fake.faults.clear();
    assert.ok(served(await invoke(surface)).length > 0);
    await settleWrites();
    const before = fake.tables.compass_served_recommendations!.length;
    fake.faults.add("upsert compass_served_recommendations");
    for (const disk of [false, true]) {
      if (disk) clearL1Cache();
      await refused();
    }
    assert.equal(fake.tables.compass_served_recommendations!.length, before);
    fake.faults.clear();
    assert.ok(served(await invoke(surface)).length > 0, "the cached page is served again once receipts can be written");
    await settleWrites();
    assert.equal(fake.upserts.length, 1);
  });
}

describe("Resetting personalisation also ends the undo of what it removed", () => {
  const receipt = "receipt-before-reset";
  async function lowered() {
    const userId = randomUUID();
    const fake = fakeDatabase(userId, readBarrier(() => false));
    _setTestClient(fake.db, true);
    const other = {id:"other", user_id:randomUUID(), recommendation_id:"other-receipt", item_id:"event-0", item_type:"event", stage:"viewed", weight_nudge:-1};
    fake.tables.compass_served_recommendations = [{user_id:userId, recommendation_id:receipt, item_id:"event-0", item_type:"event",
      ranking_factors:{compassMatch:90}, revoked_at:null, created_at:new Date().toISOString()}];
    fake.tables.compass_user_preferences = [{user_id:userId, category_weights:{}, ignored_item_ids:[], interests:["food"]}];
    fake.tables.compass_outcome_events = [other];
    assert.equal((await recordOutcome(fake.db, userId, {recommendationId:receipt, stage:"viewed"})).weightAdjusted, true);
    const weights = () => fake.tables.compass_user_preferences![0]!.category_weights;
    const own = () => fake.tables.compass_outcome_events!.find(row => row.recommendation_id === receipt);
    assert.deepEqual(weights(), {event:-1});
    assert.equal(own()!.weight_nudge, -1);
    return {fake, userId, weights, own, other};
  }

  it("a later withdrawal does not push the weight the opposite way", async () => {
    const {fake,userId,weights,own,other} = await lowered();
    assert.deepEqual(await invoke("context"), {ok:true});
    assert.deepEqual(weights(), {});
    assert.equal(own()!.weight_nudge, null, "both withdrawal writers read this column");
    assert.equal(own()!.stage, "viewed", "the outcome itself is kept");
    assert.deepEqual(await revokeServedRecommendation(fake.db, userId, receipt, "user_withdrawn"),
      {revoked:true, recommendationId:receipt, outcomesRemoved:1, weightsReversed:{}});
    assert.deepEqual(weights(), {});
    assert.deepEqual(fake.tables.compass_outcome_events, [other], "another person's outcome is untouched");
    assert.equal(other.weight_nudge, -1);
  });

  it("an incomplete reset asks for a retry, and the retry completes it", async () => {
    const {fake,userId,weights,own} = await lowered();
    fake.faults.add("update compass_outcome_events");
    assert.equal((await invoke("context",503)).error, "degraded_unavailable");
    fake.faults.clear();
    assert.deepEqual(await invoke("context"), {ok:true});
    assert.equal(own()!.weight_nudge, null);
    await revokeServedRecommendation(fake.db, userId, receipt, "user_withdrawn");
    assert.deepEqual(weights(), {});
  });
});

describe("Compass place openings", () => {
  function selection(barrier = readBarrier(() => false)) {
    const userId = randomUUID(), id = randomUUID(), author = randomUUID();
    const fake = fakeDatabase(userId, barrier);
    _setTestClient(fake.db, true);
    fake.tables.profiles!.push({id:author, account_status:"active", user_account_states:[]});
    fake.tables.discovery_places = [
      {id:randomUUID(), name:"Unrelated", status:"active"},
      {id, name:"River park", city:"Lisbon", lat:38.7, lng:-9.1, status:"active", submitted_by:author,
        blurb:"Shaded riverside walk", category:"parks", source:"native"},
    ];
    const headers:Row={};
    const open = (expected=200) => invoke("places/:id", expected, undefined, headers, {}, id);
    return {fake, id, author, userId, headers, open};
  }

  it("rereads one active community row and keeps the Discovery ID and current fields", async () => {
    const {fake,id,headers,open} = selection();
    const response = await open();
    assert.equal(headers["Cache-Control"], "private, no-store");
    assert.equal((response.place as Row).id, "db/"+id);
    assert.equal((response.place as Row).description, "Shaded riverside walk");
    assert.equal((response.place as Row).lat, 38.7);
    assert.ok(fake.reads.some(q => q.table==="discovery_places" && q.filters.id===id && q.filters.status==="active"));
    assert.doesNotMatch(JSON.stringify(response), /Unrelated|submitted_by/);
    fake.tables.discovery_places![1]!.status="hidden";
    await open(404);
  });

  for (const reason of ["block", "blocked", "mute", "hide", "temporary", "moderation", "inactive", "fixture"] as const) {
    it("withholds a place after "+reason, async () => {
      const {fake,id,author,userId,open} = selection();
      const tables = fake.tables;
      if (reason==="block") tables.blocks=[{blocker_id:userId,blocked_id:author}];
      if (reason==="blocked") tables.blocks=[{blocker_id:author,blocked_id:userId}];
      if (reason==="mute") tables.user_mutes=[{muter_id:userId,muted_id:author}];
      if (reason==="hide") tables.compass_user_preferences=[{user_id:userId, ignored_item_ids:["place:"+id]}];
      if (reason==="temporary") tables.compass_recent_context=[{user_id:userId,signals:{session_suppressed_ids:[id]},expires_at:"2099-01-01T00:00:00Z"}];
      if (reason==="inactive") tables.profiles![1]!.account_status="suspended";
      if (reason==="fixture") tables.discovery_places![1]!.source="demo";
      if (reason==="moderation") tables.places=[{id, moderation_status:"withheld", merged_into_place_id:null}];
      assert.doesNotMatch(JSON.stringify(await open(404)), /River park|Shaded/);
    });
  }

  it("fails closed on unknown moderation and unreadable membership facts", async () => {
    const {fake,id,open} = selection();
    fake.tables.places=[{id, moderation_status:"unrecognized", merged_into_place_id:null}];
    assert.doesNotMatch(JSON.stringify(await open(503)), /River park|Shaded/);
    fake.tables.places=[];
    fake.faults.add("blocks");
    assert.doesNotMatch(JSON.stringify(await open(503)), /River park|Shaded/);
  });

  it("refuses when the audience changes during the read", async () => {
    const barrier = readBarrier(q => q.table==="discovery_places" && !!q.filters.id);
    const {fake,id,userId,open} = selection(barrier);
    const result = open(503);
    await Promise.race([barrier.entered, result.then(() => assert.fail("expected a place read"))]);
    fake.tables.compass_user_preferences=[{user_id:userId, ignored_item_ids:["place:"+id]}];
    barrier.release();
    assert.doesNotMatch(JSON.stringify(await result), /River park|Shaded/);
  });
});

function seedPassport(barrier = readBarrier(() => false)) {
  const userId = randomUUID();
  const fake = fakeDatabase(userId, barrier);
  _setTestClient(fake.db, true);
  const city = "Lisbon", author = randomUUID(), placeId = randomUUID();
  // Match the interest and use a recent five-star place so Search clears
  // the real compass_picks threshold without a scoring override.
  fake.tables.profiles![0]!.travel_styles = ["garden"];
  fake.tables.user_location_state = [{user_id:userId,city}];
  fake.tables.discovery_places = [{
    id: placeId, name: "Botanical Park", status: "active", category:"garden",
    submitted_by: author, city, rating: 5, created_at: new Date(Date.now() - 60000).toISOString(),
  }];
  const settings = {user_id:userId, use_location:true, use_chosen_city:true, use_trip_data:true, use_saved_items:true,
    use_history:true, show_buddy_recommendations:true, show_people_recommendations:true, allow_smart_notifications:true,
    updated_at:"2026-12-15T00:00:00Z"};
  fake.tables.compass_settings=[settings];
  return {fake,userId,author,settings,id:"place:"+placeId};
}
function assertScoredButNotServed(tables: Record<string, Row[]>) {
  // A score is diagnostic. Only a returned recommendation may have a serve.
  assert.deepEqual(tables.rank_events?.map(r => [r.outcome, r.event_type]),
    [["analytics", "ranking_item_scored"]]);
}
function passportIds(page: Row): string[] {
  assert.equal(page.surface, "passport");
  assert.ok(Array.isArray(page.recommendations));
  return page.recommendations.map(r=>r.id);
}
it("Passport recommendations honor a temporary dismissal while the profile is cached", async () => {
  const {userId,fake,id}=seedPassport();
  const headers: Row = {};
  assert.deepEqual(passportIds(await invoke("recommendations",200,undefined,headers)),[id]);
  assert.equal(headers["Cache-Control"],"private, no-store");
  await settleWrites();
  assert.deepEqual(fake.tables.rank_events?.filter(r=>r.outcome==="impression").map(r=>r.item_id), [id]);
  const context={user_id:userId,signals:{session_suppressed_ids:[id]},expires_at:new Date(Date.now()+60000).toISOString()};
  fake.tables.compass_recent_context=[context];
  assert.deepEqual(passportIds(await invoke("recommendations")),[]);
  context.expires_at=new Date(Date.now()-1000).toISOString();
  assert.deepEqual(passportIds(await invoke("recommendations")),[id]);
  assert.deepEqual(fake.unexpectedMethods, []);
});
it("Passport recommendations ignore local location when both city settings are off", async () => {
  const {settings}=seedPassport();
  settings.use_chosen_city = settings.use_location = false;
  assert.deepEqual(passportIds(await invoke("recommendations")),[]);
});
it("Passport recommendations reject a page if its audience changes during hydration", {timeout:5000}, async () => {
  const barrier=readBarrier(q=>q.table==="discovery_places");
  const {fake,userId,id}=seedPassport(barrier);
  const pending=invoke("recommendations");
  try {
    await Promise.race([barrier.entered,pending.then(()=>{throw new Error("read never paused")})]);
    fake.tables.compass_user_preferences=[{user_id:userId,ignored_item_ids:[id]}];
  } finally {barrier.release();}
  const result=await pending;
  assert.deepEqual(passportIds(result),[]);
  await settleWrites();
  assertScoredButNotServed(fake.tables);
});

for (const decision of ["hide","block","mute","reverse block"] as const) {
  it(`Passport recommendations apply a remote ${decision} even with a warm profile`, async () => {
    const {userId,fake,id,author}=seedPassport();
    assert.deepEqual(passportIds(await invoke("recommendations")),[id]);
    if (decision==="hide") fake.tables.compass_user_preferences=[{user_id:userId,ignored_item_ids:[id]}];
    if (decision==="block") fake.tables.blocks=[{blocker_id:userId,blocked_id:author}];
    if (decision==="reverse block") fake.tables.blocks=[{blocker_id:author,blocked_id:userId}];
    if (decision==="mute") fake.tables.user_mutes=[{muter_id:userId,muted_id:author}];
    assert.deepEqual(passportIds(await invoke("recommendations")),[]);
    assert.deepEqual(fake.unexpectedMethods, []);
  });
}
for (const field of ["compass_recent_context","compass_settings","compass_user_preferences"]) {
  it(`Passport recommendations refuse unreadable ${field} before hydration`, async () => {
    const {fake}=seedPassport();
    fake.faults.add(field);
    const response=await invoke("recommendations",503);
    assert.equal(response.recommendations,undefined);
    assert.equal(fake.reads.some(q=>q.table==="discovery_places"),false);
  });
}
it("Passport recommendations recheck selected sources before logging a serve", {timeout:5000}, async () => {
  const barrier=readBarrier(q=>q.table==="discovery_places");
  const {fake}=seedPassport(barrier);
  const pending=invoke("recommendations",503);
  try {
    await Promise.race([barrier.entered,pending.then(()=>{throw new Error("read never paused")})]);
    fake.tables.discovery_places![0]!.status="removed";
  } finally {barrier.release();}
  assert.equal((await pending).recommendations,undefined);
  await settleWrites();
  assertScoredButNotServed(fake.tables);
});
for (const name of ["map","search","trip"] as const) {
  it(`Compass shared suggestions apply temporary dismissals on ${name}`, async () => {
    const {fake,userId,id}=seedPassport();
    const ids=async () => {
      const page=await invoke("recommendations",200,undefined,{}, {}, name);
      assert.equal(page.surface,name);
      assert.ok(Array.isArray(page.recommendations));
      return page.recommendations.map(item=>item.id);
    };
    assert.ok((await ids()).includes(id));
    fake.tables.compass_recent_context=[{user_id:userId,signals:{session_suppressed_ids:[id]},expires_at:new Date(Date.now()+60000).toISOString()}];
    assert.ok(!(await ids()).includes(id));
  });
}

it("Passport recommendations discard late city data after a remote settings edit", {timeout:5000}, async () => {
  const barrier = readBarrier(q=>q.table==="discovery_places");
  const { fake, settings } = seedPassport(barrier);
  const pending = invoke("recommendations");
  try {
    await Promise.race([barrier.entered, pending.then(()=>{ throw new Error("read never paused"); })]);
    settings.use_location = settings.use_chosen_city = false;
  } finally { barrier.release(); }
  assert.deepEqual(passportIds(await pending), []);
  await settleWrites();
  assertScoredButNotServed(fake.tables);
});

it("Passport recommendations batch only the chosen places and keep the requested limit", async () => {
  const { fake } = seedPassport();
  const place = fake.tables.discovery_places![0]!;
  fake.tables.discovery_places = Array.from({length: 20}, (_, i) => ({...place,id:randomUUID(),name:"Park "+i}));
  const selected = passportIds(await invoke("recommendations"));
  assert.equal(new Set(selected).size, 8);
  assert.equal(selected.length, 8);
  // Each of the two also asks once, for all of its places together, whether a moderator holds one.
  assert.equal(fake.reads.filter(r=>r.table==="discovery_places" && !r.columns.includes("canonical_location_id")).length, 2, "hydration and one source check");
  assert.equal(fake.reads.filter(r=>r.table==="discovery_places").length, 4, "and one question about holds for each");
  assert.deepEqual(fake.unexpectedMethods, []);
});

for (const [source, permission, gps, chosen, manual, expected] of [
  ["gps_fresh", "granted", false, true, null, null],
  ["gps_cached", "denied", true, true, null, null],
  ["gps_fresh", "granted", true, false, null, "Lisbon"],
  ["manual_city", "denied", false, true, "Porto", "Porto"],
  ["manual_city", "granted", true, false, "Porto", null],
  ["manual_city", "granted", true, true, null, null],
  [null, null, false, true, null, null],
  [null, null, true, true, null, "Lisbon"],
] as const) {
  it(`Compass city choice ${source} permission=${permission} gps=${gps} chosen=${chosen} manual=${manual}`, async () => {
    const {fake,userId,settings,id} = seedPassport();
    // Warm the unfiltered profile before the owner changes preferences.
    assert.equal((await getCompassProfile(fake.db, userId)).currentCity, "Lisbon");
    Object.assign(fake.tables.user_location_state![0]!, {
      source, permission_status: permission, manual_city: manual, manual_country: manual ? "PT" : null,
    });
    settings.use_location = gps;
    settings.use_chosen_city = chosen;
    const context = await invoke("me/context");
    assert.equal((context.profile as Row).currentCity, expected);
    if (expected) fake.tables.discovery_places![0]!.city = expected;
    const page = await invoke("recommendations");
    assert.deepEqual(passportIds(page), expected ? [id] : []);
    const placeReads = fake.reads.filter(q=>q.table==="discovery_places" && "city" in q.filters);
    assert.deepEqual(placeReads.map(q=>q.filters.city), expected ? [expected] : []);
    const locationReads = fake.reads.filter(q=>q.table==="user_location_state");
    assert.ok(locationReads.every(q=>!/(^|,\s*)(lat|lng|latitude|longitude)\b/.test(q.columns)));
    assert.deepEqual(fake.unexpectedMethods, []);
  });
}

for (const surface of ["feed", "section", "frontload"] as const) {
  it(`Compass city choice retires a cached GPS pick on ${surface} without disabling chosen cities`, async () => {
    const { fake, settings } = seedPassport();
    Object.assign(fake.tables.user_location_state![0]!, { source: "gps_cached", permission_status: "granted" });
    const read = async () => {
      const page = await invoke(surface);
      await settleWrites();
      return JSON.stringify(page);
    };
    assert.match(await read(), /Botanical Park/);
    settings.use_location = false;
    assert.doesNotMatch(await read(), /Botanical Park/);
    clearL1Cache();
    assert.doesNotMatch(await read(), /Botanical Park/);
    Object.assign(fake.tables.user_location_state![0]!, { source: "manual_city", manual_city: "Lisbon" });
    assert.match(await read(), /Botanical Park/);
    assert.deepEqual(fake.unexpectedMethods, []);
  });
}

describe("a page that was built with live claims, after an administrator of another server process ended the release", () => {
  const LIVE = /Live: busy right now/;
  const receipts = (fake: ReturnType<typeof fakeDatabase>) => (fake.tables.compass_served_recommendations ?? []).filter((row) => LIVE.test(JSON.stringify(row))).length;
  beforeEach(() => { process.env[COMPASS_LIVE_CONSTRAINTS_ENV] = "true"; forgetReleasedScopes(); });
  afterEach(() => { delete process.env[COMPASS_LIVE_CONSTRAINTS_ENV]; forgetReleasedScopes(); });

  function seedLivePlace() {
    const { fake } = seedPreviews(), place = randomUUID(), canonical = randomUUID(), now = new Date().toISOString(), soon = new Date(Date.now() + 3600_000).toISOString();
    for (const flag of ["intel_live_label_crowd", "intel_claim_projection_crowd", "intel_capture_quick_signal", "intel_limited_live"]) fake.tables.feature_flags!.push({ flag, enabled: true });
    fake.tables.places = [{ id: canonical, name: "City Museum", status: "active", moderation_status: "visible", merged_into_place_id: null }];
    fake.tables.discovery_places = [{ id: place, name: "City Museum", city: "Lisbon", place_type: "museum", category: "museum", status: "active", canonical_location_id: canonical, rating: 4.8, submitted_by: null, created_at: now }];
    fake.tables.intel_state_snapshots = [{ id: "snap-1", subject_id: canonical, zone_id: null, claim_type: "crowd.level", value: { level: "busy" }, confidence: 0.9, source_count: 30,
      observed_at: now, expires_at: soon, privacy_eligible: true, conflict_state: "none", source_class: "firsthand_unverified", computed_at: now }];
    fake.tables.intel_live_promoted_scopes = [{ scope_key: "|crowd.level", expires_at: soon, withdrawn_at: null }];
    return fake;
  }
  const withdraw = (fake: ReturnType<typeof fakeDatabase>) => { fake.tables.intel_live_promoted_scopes![0]!.withdrawn_at = new Date().toISOString(); };
  const openPage = async (surface: Surface) => { const body = JSON.stringify(await invoke(surface)); await settleWrites(); return LIVE.test(body); };

  for (const surface of ["feed", "section", "frontload"] as const) {
    it(`${surface}: the kept page is used while the release stands, and is neither shown nor stored again after it ended`, async () => {
      const fake = seedLivePlace();
      assert.equal(await openPage(surface), true);
      const builds = fake.upserts.length, stored = structuredClone(fake.tables.compass_feed_cache!);
      assert.equal(await openPage(surface), true);
      assert.equal(fake.upserts.length, builds, "the release stands: no new build");
      withdraw(fake);
      const before = receipts(fake);
      assert.equal(await openPage(surface), false, "kept by this process");
      fake.tables.compass_feed_cache = stored;
      clearL1Cache();
      assert.equal(await openPage(surface), false, "kept in the database");
      assert.equal(receipts(fake), before, "no new receipt says live");
      assert.doesNotMatch(JSON.stringify(fake.tables.compass_feed_cache), LIVE);
    });

    it(`${surface}: a kept page does not come back when the scope is released again after a withdrawal`, async () => {
      const fake = seedLivePlace(), row = fake.tables.intel_live_promoted_scopes![0]!;
      row.promoted_at = new Date(Date.now() - 3600_000).toISOString();
      assert.equal(await openPage(surface), true);
      const builds = fake.upserts.length;
      assert.equal(await openPage(surface), true);
      assert.equal(fake.upserts.length, builds, "released before the page was built: no new build");
      await new Promise((done) => setTimeout(done, 5));
      row.promoted_at = new Date().toISOString(); // withdrawn and released again: the row keeps nothing of the withdrawal
      fake.tables.intel_state_snapshots = [];
      assert.equal(await openPage(surface), false, "the page is built again, from what is live now");
    });

    it(`${surface}: a page that is built after the withdrawal does not rest on the remembered release`, async () => {
      const fake = seedLivePlace();
      assert.equal(await openPage(surface), true);
      withdraw(fake);
      fake.tables.compass_feed_cache = [];
      clearL1Cache();
      const before = receipts(fake);
      assert.equal(await openPage(surface), false);
      assert.equal(receipts(fake), before, "no new receipt says live");
      assert.doesNotMatch(JSON.stringify(fake.tables.compass_feed_cache), LIVE);
    });

    it(`${surface}: a kept page is not used when the released scopes cannot be read, or when live labels were stopped`, async () => {
      const fake = seedLivePlace();
      assert.equal(await openPage(surface), true);
      fake.faults.add("intel_live_promoted_scopes");
      assert.equal(await openPage(surface), false, "unread");
      fake.faults.clear();
      fake.tables.compass_feed_cache = [];
      clearL1Cache();
      assert.equal(await openPage(surface), true);
      fake.tables.feature_flags!.push({ flag: "disable_intel_live_labels", enabled: true });
      assert.equal(await openPage(surface), false, "stopped");
    });
  }
});
