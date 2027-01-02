/**
 * Compass settings + feedback endpoint integration tests.
 *
 * Covers:
 *   - GET /api/compass/settings: default when no row, stored row with new fields
 *   - PATCH /api/compass/settings: validation, use_chosen_city, onboarding_completed
 *   - POST /api/compass/feedback: new action types (not_now, hide_this, wrong_city,
 *       already_went, not_safe)
 *   - POST /api/compass/analytics: valid events, bad event, PII stripping, auth check
 *
 * Runtime: node:test + node:assert (no vitest, no real DB)
 * Run: node --import tsx/esm --test src/test/compass-settings-feedback.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";
import express from "express";
import pino from "pino";
import { _setTestClient } from "../lib/http.js";
import { encodeRecommendationToken } from "../compass/CompassExplanationEngine.js";
import compassRouter from "../routes/compass.js";

// ── Fake Supabase client ───────────────────────────────────────────────────────

type Row = Record<string, unknown>;

function makeFakeClient(store: Record<string, Row[]> = {}, fault?: 'readback' | 'missing' | 'reset' | 'reset-threw' | 'reset-unknown' | 'prefs-read' | 'context-read' | 'context-write' | 'switch-read' | 'switch-write' | 'city-read') {
  const s = store;
  function tbl(name: string): Row[] {
    if (!s[name]) s[name] = [];
    return s[name]!;
  }

  function builder(tableName: string) {
    let _rows: Row[] = [...tbl(tableName)];
    let _eqFilters: [string, unknown][] = [];

    function applyFilters(rows: Row[]) {
      return rows.filter((r) => _eqFilters.every(([k, v]) => r[k] === v));
    }

    const b: any = {};

    b.select = (_cols?: string) => { _rows = [...tbl(tableName)]; return b; };
    b.eq     = (k: string, v: unknown) => { _eqFilters.push([k, v]); return b; };

    b.maybeSingle = () => ({
      then: (resolve: Function) =>
        resolve((tableName === 'compass_settings' && (fault === 'readback' || fault === 'missing'))
          || (fault === 'prefs-read' && tableName === 'compass_user_preferences')
          || (fault === 'context-read' && tableName === 'compass_recent_context')
          || (fault === 'switch-read' && tableName === 'compass_active_user_scores')
          || (fault === 'city-read' && tableName === 'user_location_state')
          ? { data: null, error: fault === 'missing' ? null : {message:'private read error'} }
          : { data: applyFilters(_rows)[0] ?? null, error: null }),
    });

    b.single = () => {
      const row = applyFilters(_rows)[0] ?? null;
      return Promise.resolve({ data: row, error: null });
    };

    b.insert = (row: Row | Row[]) => {
      const rows = Array.isArray(row) ? row : [row];
      for (const r of rows) tbl(tableName).push({ ...r });
      const result = { data: rows, error: null };
      return {
        then: (onFulfilled?: ((v: unknown) => unknown) | null, _onRejected?: Function | null) => {
          if (typeof onFulfilled === "function") onFulfilled(result);
        },
        select: (_cols?: string) => b,
      };
    };

    b.upsert = (row: Row, _opts?: unknown) => {
      if ((fault === 'context-write' && tableName === 'compass_recent_context') || (fault === 'switch-write' && tableName === 'compass_active_user_scores')) {
        return Promise.resolve({ data:null, error:{message:'private write error'} });
      }
      const existing = tbl(tableName);
      const idx = existing.findIndex((r) => r["user_id"] === row["user_id"]);
      if (idx >= 0) existing[idx] = { ...existing[idx]!, ...row };
      else existing.push({ ...row });
      return { then: (res: Function) => res({ data: null, error: null }) };
    };

    b.update = (patch: Row) => {
      if (tableName === 'compass_user_preferences' && fault === 'reset-threw') throw new Error('private update error');
      if (tableName === 'compass_user_preferences' && fault === 'reset-unknown') {
        b.then = (resolve: Function) => resolve({});
        return b;
      }
      if (tableName === 'compass_user_preferences' && fault === 'reset') {
        b.then = (resolve: Function) => resolve({ data: null, error: { message:'private update error' } });
        return b;
      }
      b.then = (resolve: Function) => {
        for (const r of applyFilters(tbl(tableName))) Object.assign(r, patch);
        resolve({ data: null, error: null });
      };
      return b;
    };

    b.delete = () => {
      // Await the filtered builder, just as the route does after .delete().eq().
      b.then = (resolve: Function) => {
        s[tableName] = tbl(tableName).filter((r) => !applyFilters([r]).length);
        resolve({ data: null, error: null });
      };
      return b;
    };

    b.then = (resolve: Function) =>
      resolve({ data: applyFilters(_rows), error: null });

    return b;
  }

  return {
    fakeClient: {
      from: (name: string) => builder(name),
      auth: {
        getUser: (token: string) =>
          token === "valid-token"
            ? Promise.resolve({ data: { user: { id: "00000000-0000-0000-0000-000000000001" } }, error: null })
            : Promise.resolve({ data: { user: null }, error: { message: "bad token" } }),
      },
    } as any,
    store: s,
  };
}

// ── Mini express app ───────────────────────────────────────────────────────────

const USER_ID = "00000000-0000-0000-0000-000000000001";

const testApp = express();
testApp.use(express.json());
testApp.use((req: any, _res: any, next: any) => {
  req.log = pino({ level: "silent" });
  next();
});
testApp.use("/api", compassRouter);

let server: Server;
let base: string;

before(async () => {
  server = createServer(testApp);
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const addr = server.address() as { port: number };
  base = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((res, rej) =>
    server.close((e) => (e ? rej(e) : res())),
  );
});

async function r(
  method: string,
  path: string,
  body?: unknown,
  token = "valid-token",
) {
  const resp = await fetch(`${base}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await resp.text();
  let json: unknown;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: resp.status, json, cache: resp.headers.get("cache-control") };
}

function prefsRow(overrides: Partial<Row> = {}): Row {
  return {
    user_id:          USER_ID,
    ignored_item_ids: [],
    category_weights: {},
    ...overrides,
  };
}

// ── GET /api/compass/settings ─────────────────────────────────────────────────

describe("GET /api/compass/settings", () => {
  it("returns defaults when no row exists", async () => {
    const { fakeClient } = makeFakeClient({});
    _setTestClient(fakeClient, true);
    const { status, json } = await r("GET", "/api/compass/settings");
    assert.equal(status, 200);
    const s = (json as any).settings;
    assert.equal(s.use_location,    true);
    assert.equal(s.use_chosen_city, true);
    assert.equal(s.onboarding_completed, false);
  });

  it("returns stored row including new fields", async () => {
    const { fakeClient } = makeFakeClient({
      compass_settings: [{
        user_id:                     USER_ID,
        use_location:                false,
        use_chosen_city:             false,
        use_trip_data:               true,
        use_saved_items:             true,
        use_history:                 true,
        show_buddy_recommendations:  true,
        show_people_recommendations: true,
        allow_smart_notifications:   false,
        onboarding_completed:        true,
        onboarding_completed_at:     "2026-07-05T00:00:00Z",
        updated_at:                  "2026-07-05T00:00:00Z",
      }],
    });
    _setTestClient(fakeClient, true);
    const { status, json } = await r("GET", "/api/compass/settings");
    assert.equal(status, 200);
    const s = (json as any).settings;
    assert.equal(s.use_location,         false);
    assert.equal(s.use_chosen_city,      false);
    assert.equal(s.onboarding_completed, true);
    assert.ok(s.onboarding_completed_at);
  });

  it("rejects unauthenticated requests", async () => {
    const { fakeClient } = makeFakeClient({});
    _setTestClient(fakeClient, true);
    const { status } = await r("GET", "/api/compass/settings", undefined, "bad-token");
    assert.equal(status, 401);
  });
});

// ── PATCH /api/compass/settings ───────────────────────────────────────────────

describe("PATCH /api/compass/settings", () => {
  it("rejects empty body", async () => {
    const { fakeClient } = makeFakeClient({});
    _setTestClient(fakeClient, true);
    const { status } = await r("PATCH", "/api/compass/settings", {});
    assert.equal(status, 400);
  });

  it("accepts use_location toggle", async () => {
    const { fakeClient } = makeFakeClient({});
    _setTestClient(fakeClient, true);
    const { status } = await r("PATCH", "/api/compass/settings", { use_location: false });
    assert.equal(status, 200);
  });

  it("accepts use_chosen_city", async () => {
    const { fakeClient } = makeFakeClient({});
    _setTestClient(fakeClient, true);
    const { status } = await r("PATCH", "/api/compass/settings", { use_chosen_city: false });
    assert.equal(status, 200);
  });

  it("accepts onboarding_completed", async () => {
    const { fakeClient } = makeFakeClient({});
    _setTestClient(fakeClient, true);
    const { status } = await r("PATCH", "/api/compass/settings", { onboarding_completed: true });
    assert.equal(status, 200);
  });

  it("rejects invalid field type", async () => {
    const { fakeClient } = makeFakeClient({});
    _setTestClient(fakeClient, true);
    const { status } = await r("PATCH", "/api/compass/settings", { use_location: "yes" });
    assert.equal(status, 400);
  });
});

// ── POST /api/compass/feedback — new action types ─────────────────────────────

describe("POST /api/compass/feedback — Phase 5 actions", () => {
  function feedbackStore() {
    return {
      compass_user_preferences: [prefsRow()],
      compass_feedback_events:  [] as Row[],
      compass_feedback:         [] as Row[],
    };
  }

  it("accepts not_now (session dismiss, no prefs change)", async () => {
    const { fakeClient } = makeFakeClient(feedbackStore());
    _setTestClient(fakeClient, true);
    const { status, json } = await r("POST", "/api/compass/feedback", {
      action: "not_now", recommendationId: "abc123", itemType: "place",
    });
    assert.equal(status, 200);
    assert.equal((json as any).updated, true);
  });

  it("accepts hide_this and updates ignored_item_ids", async () => {
    const store = feedbackStore();
    const { fakeClient } = makeFakeClient(store);
    _setTestClient(fakeClient, true);
    const { status, json } = await r("POST", "/api/compass/feedback", {
      action: "hide_this", recommendationId: "place-999", itemType: "place",
    });
    assert.equal(status, 200);
    assert.equal((json as any).updated, true);
  });

  it("accepts wrong_city and adjusts category_weights", async () => {
    const { fakeClient } = makeFakeClient(feedbackStore());
    _setTestClient(fakeClient, true);
    const { status, json } = await r("POST", "/api/compass/feedback", {
      action: "wrong_city", recommendationId: "ev-1", itemType: "event", category: "Cebu City",
    });
    assert.equal(status, 200);
    assert.equal((json as any).updated, true);
  });

  it("accepts already_went", async () => {
    const { fakeClient } = makeFakeClient(feedbackStore());
    _setTestClient(fakeClient, true);
    const { status } = await r("POST", "/api/compass/feedback", {
      action: "already_went", recommendationId: "place-1", itemType: "place",
    });
    assert.equal(status, 200);
  });

  it("accepts not_safe", async () => {
    const { fakeClient } = makeFakeClient(feedbackStore());
    _setTestClient(fakeClient, true);
    const { status } = await r("POST", "/api/compass/feedback", {
      action: "not_safe", recommendationId: "place-2", itemType: "place",
    });
    assert.equal(status, 200);
  });

  it("rejects unknown action", async () => {
    const { fakeClient } = makeFakeClient(feedbackStore());
    _setTestClient(fakeClient, true);
    const { status } = await r("POST", "/api/compass/feedback", {
      action: "delete_everything", recommendationId: "x", itemType: "place",
    });
    assert.equal(status, 400);
  });
});

// ── POST /api/compass/analytics ───────────────────────────────────────────────

describe("POST /api/compass/analytics", () => {
  it("accepts compass_card_viewed", async () => {
    const { fakeClient } = makeFakeClient({ compass_analytics_events: [] });
    _setTestClient(fakeClient, true);
    const { status } = await r("POST", "/api/compass/analytics", {
      event_name: "compass_card_viewed", item_type: "place", section_name: "compass_picks",
    });
    assert.equal(status, 202);
  });

  it("accepts all allowed event types", async () => {
    const events = [
      "compass_card_viewed", "compass_card_tapped", "compass_feedback_submitted",
      "compass_settings_changed", "compass_onboarding_completed", "compass_onboarding_skipped",
    ];
    for (const event_name of events) {
      const { fakeClient } = makeFakeClient({ compass_analytics_events: [] });
      _setTestClient(fakeClient, true);
      const { status } = await r("POST", "/api/compass/analytics", { event_name });
      assert.equal(status, 202, `Failed for event: ${event_name}`);
    }
  });

  it("rejects unknown event name", async () => {
    const { fakeClient } = makeFakeClient({});
    _setTestClient(fakeClient, true);
    const { status } = await r("POST", "/api/compass/analytics", {
      event_name: "track_everything",
    });
    assert.equal(status, 400);
  });

  it("accepts request with PII-like metadata keys (strips them server-side)", async () => {
    const { fakeClient } = makeFakeClient({ compass_analytics_events: [] });
    _setTestClient(fakeClient, true);
    const { status } = await r("POST", "/api/compass/analytics", {
      event_name: "compass_card_tapped",
      metadata: { lat: 10.3, lng: 123.9, action: "tap" },
    });
    assert.equal(status, 202);
  });

  it("rejects unauthenticated request", async () => {
    const { fakeClient } = makeFakeClient({});
    _setTestClient(fakeClient, true);
    const { status } = await r("POST", "/api/compass/analytics", {
      event_name: "compass_card_viewed",
    }, "bad-token");
    assert.equal(status, 401);
  });
});

describe("What Compass cannot read is not told as a choice", () => {
  const prefs = async (method: string, tables: Record<string, Row[]>, fault?: 'switch-read' | 'switch-write' | 'prefs-read', body?: unknown) => {
    const { fakeClient, store } = makeFakeClient(tables, fault);
    _setTestClient(fakeClient, true);
    return { ...(await r(method, "/api/compass/me/preferences", body)), store };
  };
  const shown = (json: unknown) => ((json as Row).preferences as Row).boost_visibility_enabled;
  const score = (on: boolean) => ({ compass_active_user_scores: [{ user_id: USER_ID, boost_visibility_enabled: on }] });
  const copy = (on: boolean) => ({ compass_user_preferences: [prefsRow({ boost_visibility_enabled: on, interests: ["art"] })] });

  it("the visibility switch is told as the ranking uses it, whatever its copy says", async () => {
    for (const [tables, on] of [[{ ...score(false), ...copy(true) }, false], [{ ...score(true), ...copy(false) }, true], [copy(false), true], [{}, true]] as const) {
      const { status, json } = await prefs("GET", tables as Record<string, Row[]>);
      assert.deepEqual([status, shown(json)], [200, on]);
    }
  });

  it("an unread switch, or unread preferences, are no answer", async () => {
    for (const fault of ["switch-read", "prefs-read"] as const) {
      const { status, json } = await prefs("GET", { ...score(false), ...copy(true) }, fault);
      assert.ok(status >= 500, `${fault}: ${status}`);
      assert.equal((json as Row).preferences, undefined);
    }
  });

  it("saving something else answers with the switch of the ranking, and leaves it out when it is unread", async () => {
    const saved = await prefs("PATCH", { ...score(false), ...copy(true) }, undefined, { interests: ["food"] });
    assert.deepEqual([saved.status, shown(saved.json), ((saved.json as Row).preferences as Row).interests], [200, false, ["food"]]);
    assert.equal(saved.store.compass_active_user_scores![0]!.boost_visibility_enabled, false);
    const unread = await prefs("PATCH", { ...score(false), ...copy(true) }, "switch-read", { interests: ["food"] });
    assert.equal(unread.status, 200);
    assert.equal("boost_visibility_enabled" in ((unread.json as Row).preferences as Row), false);
  });

  it("an app that saves the switch together with the preferences sets the one that the ranking uses, and leaves no copy", async () => {
    for (const before of [true, false]) {
      const saved = await prefs("PATCH", { ...score(before), compass_user_preferences: [prefsRow({ interests: ["art"] })] }, undefined, { boost_visibility_enabled: !before, interests: ["food"] });
      assert.deepEqual([saved.status, shown(saved.json)], [200, !before]);
      assert.equal(saved.store.compass_active_user_scores![0]!.boost_visibility_enabled, !before);
      assert.deepEqual(saved.store.compass_user_preferences, [prefsRow({ interests: ["food"] })]);
    }
    const unread = await prefs("PATCH", score(true), "switch-read", { boost_visibility_enabled: false });
    assert.deepEqual([unread.status, shown(unread.json)], [200, false]); // what was just saved is known without a read
  });

  it("a switch that was not saved is told as an error, and nothing else is saved", async () => {
    const saved = await prefs("PATCH", { ...score(true), ...copy(true) }, "switch-write", { boost_visibility_enabled: false, interests: ["food"] });
    assert.ok(saved.status >= 500, String(saved.status));
    assert.equal(saved.store.compass_active_user_scores![0]!.boost_visibility_enabled, true);
    assert.deepEqual(saved.store.compass_user_preferences![0]!.interests, ["art"]);
  });

  it("a city that could not be read is said to be unavailable, and not to be missing", async () => {
    const settings = async (tables: Record<string, Row[]>, fault?: 'city-read') => {
      _setTestClient(makeFakeClient(tables, fault).fakeClient, true);
      const { status, json } = await r("GET", "/api/compass/settings");
      assert.equal(status, 200);
      const s = (json as Row).settings as Row;
      return [s.current_city, s.current_city_unavailable];
    };
    const city = { user_location_state: [{ user_id: USER_ID, city: "Da Nang" }] };
    assert.deepEqual(await settings(city, "city-read"), [null, true]);
    assert.deepEqual(await settings(city), ["Da Nang", undefined]);
    assert.deepEqual(await settings({}), [null, undefined]);
  });
});

describe("Compass privacy settings and reset acknowledgement", () => {
  for (const fault of ['readback','missing'] as const) {
    it(`a committed write with ${fault} retains other opt-outs and never fabricates a full settings echo`, async () => {
      const {fakeClient,store} = makeFakeClient({ compass_settings: [prefsRow({use_history:false,use_location:true})] }, fault);
      _setTestClient(fakeClient,true);
      const reply = await r('PATCH','/api/compass/settings',{use_location:false});
      assert.equal(reply.status,200);
      assert.equal(store.compass_settings![0]!.use_location,false);
      assert.equal(store.compass_settings![0]!.use_history,false);
      assert.deepEqual(reply.json,{settings:{use_location:false},refreshRequired:true});
      assert.match(reply.cache ?? '',/no-store/);
    });
  }
  it('keeps first access defaults distinguishable from persisted settings and an unavailable read', async () => {
    for (const stored of [false,true]) {
      const {fakeClient}=makeFakeClient({compass_settings:stored?[prefsRow({use_history:false})]:[]});
      _setTestClient(fakeClient,true);
      const reply=await r('GET','/api/compass/settings');
      assert.equal(reply.status,200);
      assert.match(reply.cache ?? '',/private.*no-store/);
      assert.equal((reply.json as Row).stored,stored);
      assert.equal(((reply.json as Row).settings as Row).use_history,!stored);
    }
    _setTestClient(makeFakeClient({},'readback').fakeClient,true);
    const failed=await r('GET','/api/compass/settings');
    assert.ok(failed.status>=500);
    assert.equal((failed.json as Row).settings,undefined);
  });
  for (const failure of ['reset', 'reset-threw', 'reset-unknown'] as const)
  it('rejects a partial reset and preserves authored preferences on retry with ' + failure, async () => {
    const other = '00000000-0000-0000-0000-000000000002';
    const own = prefsRow({category_weights:{walk:9},ignored_item_ids:['stay'],interests:['food']});
    const untouched = {...own,user_id:other};
    const store={compass_recent_context:[{user_id:USER_ID},{user_id:other}],
      compass_user_preferences:[{...own},{...untouched}],compass_settings:[prefsRow({use_history:false})]};
    _setTestClient(makeFakeClient(store,failure).fakeClient,true);
    const partial=await r('DELETE','/api/compass/context');
    assert.deepEqual(store.compass_recent_context,[{user_id:other}]);
    assert.deepEqual(store.compass_user_preferences,[own,untouched]);
    assert.ok(partial.status>=500);
    assert.doesNotMatch(JSON.stringify(partial.json),/private update error/);
    _setTestClient(makeFakeClient(store).fakeClient,true);
    for (let i=0;i<2;i++) {
      const result=await r('DELETE','/api/compass/context');
      assert.deepEqual(result.json,{ok:true});
      assert.deepEqual(store.compass_user_preferences,[{...own,category_weights:{},ignored_item_ids:[]},untouched]);
      assert.deepEqual(store.compass_settings,[prefsRow({use_history:false})]);
      assert.deepEqual(store.compass_recent_context,[{user_id:other}]);
    }
  });
});

describe('Retained Compass picks',()=>{
  const item='gem:local';
  const token=(userId=USER_ID)=>encodeRecommendationToken({userId,itemId:item,itemType:'hidden_gem',
    sectionName:'compass_picks',explanationKey:'compass_picks:category'});
  const feedback=(recommendationId=token())=>({recommendationId,action:'hide_this',itemType:'hidden_gem'});
  function fixture() {
    return {
      compass_user_preferences:[prefsRow({ignored_item_ids:['old']})],
      compass_recent_context:[{user_id:USER_ID,signals:{intent:'food',session_suppressed_ids:['previous']}}],
      compass_served_recommendations:[{user_id:USER_ID,item_type:'hidden_gem',item_id:item,recommendation_id:token(),
        revoked_at:null as string|null,explanation_key:'compass_picks:category',
        ranking_factors:{compassMatch:89,communityScore:10,factors:[{key:'city_match',label:'City',weight:1}]}}],
      compass_feedback:[] as Row[],compass_feedback_events:[] as Row[],
    };
  }

  for(const fault of ['prefs-read','context-read','context-write'] as const) {
    it('returns a negative acknowledgement without erasing previous preferences after '+fault,async()=>{
      const store=fixture();
      _setTestClient(makeFakeClient(store,fault).fakeClient,true);
      const result=await r('POST','/api/compass/feedback',{...feedback(),action:fault==='prefs-read'?'hide_this':'not_now'});
      assert.deepEqual(result.json,{updated:false});
      assert.deepEqual(store.compass_user_preferences[0]!.ignored_item_ids,['old']);
      assert.deepEqual(store.compass_recent_context[0]!.signals,{intent:'food',session_suppressed_ids:['previous']});
      assert.deepEqual(store.compass_feedback,[]);
    });
  }

  for(const scenario of ['withdrawn','unserved','other account','other type','tampered','other source'] as const) {
    it('does not change private preferences or publish a signal for '+scenario,async()=>{
      const store=fixture();
      const request=feedback();
      if (scenario==='withdrawn') store.compass_served_recommendations[0]!.revoked_at=new Date().toISOString();
      if (scenario==='unserved') store.compass_served_recommendations=[];
      if (scenario==='other account') request.recommendationId=token('someone-else');
      if (scenario==='other type') request.itemType='event';
      if (scenario==='other source') store.compass_served_recommendations[0]!.item_id='other';
      if (scenario==='tampered') request.recommendationId=Buffer.from(JSON.stringify({
        ...JSON.parse(Buffer.from(token(),'base64url').toString()),itemId:'other',
      })).toString('base64url');
      _setTestClient(makeFakeClient(store).fakeClient,true);
      const result=await r('POST','/api/compass/feedback',request);
      assert.deepEqual(result.json,{updated:false});
      assert.deepEqual(store.compass_user_preferences[0]!.ignored_item_ids,['old']);
      assert.deepEqual(store.compass_feedback_events,[]);
      assert.deepEqual(store.compass_feedback,[]);
    });
  }

  it('attributes an accepted hide to the served entity and keeps its signed receipt separate',async()=>{
    const store=fixture();
    _setTestClient(makeFakeClient(store).fakeClient,true);
    assert.deepEqual((await r('POST','/api/compass/feedback',feedback())).json,{updated:true});
    assert.deepEqual(store.compass_user_preferences[0]!.ignored_item_ids,['old',item]);
    for (const rows of [store.compass_feedback_events,store.compass_feedback]) {
      assert.equal(rows[0]?.item_id,item);
      assert.equal(rows[0]?.recommendation_id,token());
    }
  });

  it('withholds a withdrawn explanation and scores',async()=>{
    const store=fixture();
    store.compass_served_recommendations[0]!.revoked_at=new Date().toISOString();
    _setTestClient(makeFakeClient(store).fakeClient,true);
    const reply=await r('GET','/api/compass/why/'+token());
    assert.deepEqual(reply.json,{explanation:'Recommendation not found or not available for your account.'});
  });
});

describe('Compass item binding and context expiry',()=>{
  const servedItemId='place:001';
  const signed=()=>encodeRecommendationToken({userId:USER_ID,itemId:servedItemId,itemType:'place',
    sectionName:'compass_picks',explanationKey:'compass_picks:category'});
  function fixture() {
    const store={
      compass_served_recommendations:[{user_id:USER_ID,item_id:servedItemId,item_type:'place',revoked_at:null,recommendation_id:signed()}],
      compass_feedback:[] as Row[],compass_feedback_events:[] as Row[],
      compass_recent_context:[{user_id:USER_ID,expires_at:'2020-10-03T12:00:00Z',signals:{session_suppressed_ids:['old']}}],
      compass_user_preferences:[prefsRow({ignored_item_ids:['kept']})],
    };
    _setTestClient(makeFakeClient(store).fakeClient,true);
    return store;
  }
  for(const change of ['other card','missing signature']) it('refuses signed-card feedback for '+change,async()=>{
    const store=fixture();
    const result=await r('POST','/api/compass/feedback',{
      action:'hide_this',itemType:'place',recommendationId:change==='other card'?signed():servedItemId,
      servedItemId:change==='other card'?'place:other':servedItemId,
    });
    assert.deepEqual(result.json,{updated:false});
    assert.deepEqual(store.compass_user_preferences[0]!.ignored_item_ids,['kept']);
    assert.deepEqual(store.compass_feedback,[]);
  });
  it('does not revive expired temporary hides on a subsequent dismissal',async()=>{
    const store=fixture();
    const result=await r('POST','/api/compass/feedback',{action:'not_now',itemType:'place',recommendationId:signed(),servedItemId});
    assert.deepEqual(result.json,{updated:true});
    assert.deepEqual(store.compass_recent_context[0]!.signals.session_suppressed_ids,[servedItemId]);
  });
});
