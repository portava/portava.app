/**
 * Trips spec §13 — the opportunity projection over real reads: candidates
 * from saved ideas, live conditions from intel snapshots and the pulse,
 * windows from the freedom projection; the §13.3 event against the last
 * ledgered portfolio; RECORD_OPPORTUNITY_CHANGE through the kernel when it
 * matters; `GET /trips/:id/opportunities`, `POST …/:experienceId/accept`
 * (ADD_PLAN through the kernel), Compass `get_opportunities`, Today's
 * `opportunities` layer, the map's `liveOpportunities` layer, and §21.1's
 * opportunity_created / accepted / completed.
 * census-trips TR224–TR253, TR263, TR397, TR413.
 *
 * Run: node --import tsx/esm --test src/test/tripOpportunityProjection.test.ts
 */
import { describe, it, beforeEach, after, before, mock } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { Server } from "node:http";

import app from "../app.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { buildTripOpportunityProjection, _resetOpportunityPortfolios } from "../domain/trips/projections/TripOpportunityProjection.js";
import { buildTripTodayProjection } from "../domain/trips/projections/TripTodayProjection.js";
import { buildTripHealthProjection } from "../domain/trips/projections/TripHealthProjection.js";
import { buildTripFreedomProjection } from "../domain/trips/projections/TripFreedomProjection.js";
import { buildTripPulseProjection } from "../domain/trips/projections/TripPulseProjection.js";
import { toolGetOpportunities } from "../compass/CompassTools.js";
import { readTripDecision, listTripDecisions, _resetTripDecisionLedger } from "../domain/trips/services/TripDecisionLedger.js";
import { readTripMetric, _resetTripMetrics } from "../domain/trips/services/tripMetrics.js";
import { makeClient, base } from "./tripHealthProjection.test.js";
import { recordOpportunityCompletion } from "../domain/trips/services/tripOpportunityMetrics.js";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const OWNER_ID  = "11111111-1111-1111-1111-111111111111";
const OTHER_ID  = "33333333-3333-3333-3333-333333333333";
const TRIP_ID   = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const VENUE_ID  = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const T = (hhmm: string, day = "13") => `2026-09-${day}T${hhmm}:00.000Z`;
const NOW = new Date(T("12:00"));
type Row = Record<string, any>;
// base() puts commitment A at 10:00 (ORIGIN) and B's required arrival at 16:00 (DEST); the window between is fw:A:B.
const NEAR_A = { lat: 48.8600, lng: 2.3600 };

/** Live reports are switched on and these scopes are released: tripLiveClaimGates.test.ts has the other cases. */
const LIVE_ON: Row[] = ["intel_live_label_crowd", "intel_claim_projection_crowd", "intel_capture_quick_signal", "intel_limited_live"].map((flag) => ({ flag, enabled: true }));
const RELEASED: Row[] = ["|closure.state", "|queue.wait"].map((scope_key) => ({ scope_key, expires_at: null, withdrawn_at: null }));
function withStages(tables: Record<string, Row[]>): Record<string, Row[]> {
  return { ...tables, feature_flags: [...(tables.feature_flags ?? []), ...LIVE_ON], intel_live_promoted_scopes: RELEASED, trip_stages: tables.trip_stages ?? [{ id: "st1", trip_id: TRIP_ID, sequence: 1, starts_at: T("00:00", "12"), ends_at: T("23:59", "15") }] };
}
const saved = (id: string, o: Row = {}): Row => ({ id, trip_id: TRIP_ID, user_id: OWNER_ID, place_id: null, place_name: id, place_type: "park", lat: NEAR_A.lat, lng: NEAR_A.lng, ...o });
function withRpc(c: any, rpc: (fn: string, args: Row) => Promise<{ data: any; error: any }>) { c.rpc = rpc; return c; }

let server: Server; let port: number;
async function start(): Promise<void> {
  await new Promise<void>((r) => { server = createServer(app); server.listen(0, "127.0.0.1", () => { server.unref(); port = (server.address() as any).port; r(); }); });
}
after(() => { server?.close(); });
async function call(method: string, path: string, body?: unknown, token = "owner-token"): Promise<{ status: number; body: any }> {
  const res = await fetch(`http://127.0.0.1:${port}/api/trips/${TRIP_ID}/${path}`, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
}
function install(tables: Record<string, Row[]>, errorOn: string[] = [], rpc?: (fn: string, args: Row) => Promise<{ data: any; error: any }>) {
  const c = makeClient(withStages(tables), errorOn);
  if (rpc) withRpc(c, rpc);
  _setTestClient(c as any, true); _setTestServiceClient(c as any);
  return c;
}
beforeEach(async () => { if (!server) await start(); _resetTripMetrics(); _resetOpportunityPortfolios(); _resetTripDecisionLedger(); });

const ORIGIN_COORDS = () => { const p = (base().places as any[]); return { a: p[0], b: p[1] }; };

describe("§13 buildTripOpportunityProjection — the eight inputs from the trip", () => {
  it("no saved ideas: one window, an empty portfolio, an 'initial' event of low significance, nothing recorded (kernel flag off), sources named", async () => {
    const r = await buildTripOpportunityProjection(makeClient(withStages(base())) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, JSON.stringify(r));
    const p = r.projection;
    assert.equal(p.sourceTripVersion, 9); assert.equal(p.windows[0].windowId, "fw:A:B", "current-or-next first; the after_last window follows");
    assert.equal(p.windows.length, 2);
    assert.deepEqual(p.windows[0].executable, []); assert.equal(p.windows[0].candidates, 0);
    assert.ok(p.event); assert.equal(p.event.trigger, "initial"); assert.equal(p.event.significance, "low");
    assert.equal(p.notify.wouldNotify, false); assert.equal(p.recorded.skipped, READ_PATH_NOT_ISSUED);
    assert.deepEqual(p.sources, { savedIdeas: 0, intelSnapshots: "none", goals: 0, participants: 2, origin: "window" });
    const d = readTripDecision(p.decisionId); assert.ok(d && d.type === "opportunity_projection");
  });
  it("compiles dated reviewed hours, treats missing coverage as unknown and never substitutes a slot", async () => {
    const tables=base();
    tables.trip_saved_places=[saved("museum",{place_type:"museum",place_id:VENUE_ID})];
    const row={place_id:VENUE_ID,party:2,verified:[],starts_s:0,ends_s:2_000_000_000,
      observed_s:NOW.getTime()/1000-30,until_s:NOW.getTime()/1000+60};
    const hours={zone:"UTC",from:T("00:00"),until:T("00:00","14"),
      windows:[{opensAt:T("11:00"),closesAt:T("15:00")}]};
    async function read(records:Row[]) {
      tables.trip_opportunity_place_reviews=records;
      const built=await buildTripOpportunityProjection(makeClient(withStages(tables)) as any,TRIP_ID,OWNER_ID,{now:NOW});
      assert.ok(built.ok);
      const w=built.projection.windows.find(w=>w.windowId==="fw:A:B")!;
      return [...w.executable,...w.uncertain,...w.notExecutable][0]!;
    }
    const valid={...row,opening_hours:hours};
    const visit=await read([valid]);
    assert.equal(visit.verdict,"EXECUTABLE");
    for (const stale of [
      row,{...valid,place_id:OTHER_ID},{...valid,until_s:NOW.getTime()/1000},
      {...valid,observed_s:NOW.getTime()/1000+1},{...valid,opening_hours:{...hours,zone:"Invalid/Zone"}},
      {...valid,opening_hours:{...hours,from:T("00:00","14"),until:T("00:00","15"),windows:[]}},
    ]) assert.ok((await read([stale])).reasonCodes.includes("EXPERIENCE_HOURS_UNKNOWN"));
    assert.ok((await read([{...valid,opening_hours:{...hours,windows:[]}}])).reasonCodes.includes("EXPERIENCE_CLOSED_BEFORE_ARRIVAL"));
    const exact=Date.parse(visit.arriveAt!)+(visit.properties.minimumMinutes+10)*60000;
    tables.intel_state_snapshots=[{subject_id:VENUE_ID,zone_id:"",claim_type:"queue.wait",value:{minutes:10},privacy_eligible:true,
      confidence:1,observed_at:T("11:59"),expires_at:T("13:00")}];
    const until=(ms:number)=>read([{...valid,opening_hours:{...hours,windows:[{opensAt:T("11:00"),closesAt:new Date(ms).toISOString()}]}}]);
    assert.equal((await until(exact)).leaveBy,new Date(exact).toISOString());
    assert.ok((await until(exact-1000)).reasonCodes.includes("EXPERIENCE_CLOSES_DURING_STAY"));
  });

  it("uses the current party’s authorized access evidence without disclosing a personal requirement", async () => {
    const tables=base();
    tables.trip_saved_places=[saved("park",{place_id:VENUE_ID})];
    const record={place_id:VENUE_ID,observed_s:0,until_s:2_000_000_000,verified:["step_free"],party:2,starts_s:0,ends_s:2_000_000_000};
    const grant={trip:TRIP_ID,viewer:tables.trip_members[1].user_id,starts_s:0,ends_s:2_000_000_000,requirements:["step_free"]};
    tables.trip_opportunity_access=[grant];
    tables.trip_opportunity_place_reviews=[record];
    async function check(expected:"executable"|"notExecutable"|"uncertain") {
      const result=await buildTripOpportunityProjection(makeClient(withStages(tables)) as any,TRIP_ID,OWNER_ID,{now:NOW});
      assert.ok(result.ok);
      assert.doesNotMatch(JSON.stringify(result.projection),/step_free|stairs_only/);
      assert.deepEqual(result.projection.windows[0][expected].map(row=>row.candidateId),["park"]);
    }
    await check("executable");
    record.verified=["stairs_only"];
    await check("notExecutable");
    record.verified.push("step_free");
    await check("notExecutable");
    // Consent for later in the same free window does not apply to this visit.
    grant.starts_s=Date.parse(T("15:50"))/1000;
    await check("executable");
    grant.starts_s=0;
    tables.trip_opportunity_place_reviews=[];
    await check("uncertain");
    tables.trip_opportunity_access=[{...grant,viewer:OTHER_ID}];
    await check("executable");
    tables.trip_opportunity_access=[];
    await check("executable");
  });
  it("a saved park near the origin is EXECUTABLE in the window with a walk each way; a saved museum with unknown hours is UNCERTAIN; a live closure makes a venue NOT_EXECUTABLE", async () => {
    const tables = base();
    tables.trip_saved_places = [saved("park"), saved("museum", { place_type: "museum" }), saved("bar", { place_type: "bar", place_id: VENUE_ID })];
    tables.intel_state_snapshots = [{ subject_id: VENUE_ID, zone_id: "", privacy_eligible: true, claim_type: "closure.state", value: { state: "temporarily_closed" }, confidence: 0.9, observed_at: T("11:50"), expires_at: T("13:00") }];
    const r = await buildTripOpportunityProjection(makeClient(withStages(tables)) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, JSON.stringify(r));
    const w = r.projection.windows[0];
    assert.deepEqual(w.executable.map((e) => e.candidateId), ["park"]);
    assert.equal(w.executable[0].primitive, "WALK"); assert.equal(w.executable[0].travel.mode, "walk"); assert.ok(w.executable[0].arriveAt && w.executable[0].leaveBy);
    assert.deepEqual(w.uncertain.map((e) => [e.candidateId, e.reasonCodes.includes("EXPERIENCE_HOURS_UNKNOWN")]), [["museum", true]]);
    assert.deepEqual(w.notExecutable.map((e) => [e.candidateId, e.reasonCodes.includes("EXPERIENCE_CLOSED_LIVE")]), [["bar", true]]);
    assert.equal(r.projection.sources.intelSnapshots, "ok");
    assert.equal(r.projection.event!.significance, "medium", "the first portfolio with an executable option");
    assert.deepEqual(readTripMetric("opportunity_created_total").map((s) => [s.labels.primitive, s.count]), [["WALK", 1]]);
  });
  it("the second computation diffs against the first: unchanged → none; a park invalidated by rain → the rooftop case, HIGH, would notify as plan_invalidated", async () => {
    const tables = base();
    // park: open-air, invalidated by rain; meetup: a MEET primitive, open-air but not weather-bound — the indoor plan that "now fits"
    tables.trip_saved_places = [saved("park"), saved("meetup", { place_type: "meeting_point" })];
    const c = makeClient(withStages(tables));
    const first = await buildTripOpportunityProjection(c as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(first.ok); assert.equal(first.projection.event!.trigger, "initial");
    const same = await buildTripOpportunityProjection(c as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(same.ok); assert.equal(same.projection.event!.significance, "none"); assert.equal(same.projection.recorded.skipped, "no change");
    // rain arrives: the park is open-air and a weather-sensitive plan exists that day
    tables.weather_cache = [{ destination: "Paris", date_key: "2026-09-13:2026-09-15", fetched_at: T("11:00"), forecasts_json: [{ date: "2026-09-13", precipMm: 9, weatherCode: 63, summary: "Rain" }] }];
    tables.trip_plan_items = [{ id: "walk", trip_id: TRIP_ID, title: "Walking tour", category: "activity", status: "planned", starts_at: T("15:00"), ends_at: T("17:00"), lat: null, lng: null, location_name: null, removed_at: null, location_is_private: false, privacy_scope: "crew" }];
    // makeClient copies the table map, so a changed world is a new client; the ledger (the previous portfolio) is in process.
    const rain = await buildTripOpportunityProjection(makeClient(withStages(tables)) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(rain.ok, JSON.stringify(rain));
    const ev = rain.projection.event!;
    assert.deepEqual(ev.opportunitiesRemoved.map((x) => x.candidateId), ["park"]);
    assert.ok(ev.opportunitiesRemoved[0].reasonCodes.includes("EXPERIENCE_WEATHER_INVALIDATED"));
    assert.equal(ev.significance, "high", "a hard removal with an option left standing");
    assert.deepEqual(rain.projection.windows[0].executable.map((e) => e.candidateId), ["meetup"]);
    assert.equal(rain.projection.notify.kind, "plan_invalidated"); assert.equal(rain.projection.notify.wouldNotify, true); assert.equal(rain.projection.notify.level, "NOTIFY");
  });
  it("with trip_kernel_enabled on, the BUILD issues no kernel command at all (a read must not move trips.version); the change is reported, and recordOpportunityChange records it with a diff-derived key, a duplicate on the same diff, a refusal reported", async () => {
    const tables = base(); tables.trip_saved_places = [saved("park")];
    tables.feature_flags = [...tables.feature_flags, { flag: "trip_kernel_enabled", enabled: true }];
    const calls: Row[] = [];
    // Follow-up hotfix (2026-10-24): neither this projection nor the freedom
    // projection under it issues anything from a build, so a fake that counts
    // every rpc must see none. The issuer is then called directly.
    const seen = new Set<string>();
    const c = withRpc(makeClient(withStages(tables)), async (fn, args) => {
      if (fn !== "trip_kernel_execute") return { data: null, error: null };
      const cmd = (args as any).p_command;
      calls.push({ fn, cmd });
      const dup = seen.has(cmd.idempotency_key); seen.add(cmd.idempotency_key);
      return { data: { ok: true, duplicate: dup, version: 10, event_id: 1, sequence: 1, result: {}, contract_version: 2 }, error: null };
    });
    const opp = () => calls.filter((x) => x.cmd.type === "RECORD_OPPORTUNITY_CHANGE");
    const r1 = await buildTripOpportunityProjection(c as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r1.ok, JSON.stringify(r1));
    assert.deepEqual(r1.projection.recorded, { issued: false, duplicate: false, skipped: READ_PATH_NOT_ISSUED, failed: null });
    assert.equal(calls.length, 0, `a read issued ${calls.map((x) => x.cmd.type).join(", ")}`);
    const w1 = await recordOpportunityChange(c, TRIP_ID, r1.projection.event!, NOW.toISOString()); assert.deepEqual(w1, { issued: true, duplicate: false, skipped: null, failed: null }); const cmd = opp()[0].cmd;
    assert.match(cmd.idempotency_key, /^engine:opportunity:aaaaaaaa/); assert.equal(cmd.actor_role, "system"); assert.equal(cmd.actor_user_id, null);
    assert.equal(cmd.payload.significance, "medium"); assert.equal(cmd.payload.window_id, "fw:A:B"); assert.equal(cmd.payload.added.length, 1);
    // the same diff recorded again is a duplicate at the receipt, not a second event
    const w2 = await recordOpportunityChange(c, TRIP_ID, r1.projection.event!, NOW.toISOString());
    assert.deepEqual([w2.issued, w2.duplicate], [false, true]); assert.equal(opp().length, 2); const r2 = await buildTripOpportunityProjection(c as any, TRIP_ID, OWNER_ID, { now: NOW }); assert.ok(r2.ok); assert.equal(r2.projection.recorded.skipped, "no change", "a second build on an unchanged portfolio reports no change (restored, fix to #803)"); assert.equal(calls.length, 2, "and issues nothing");
    _resetOpportunityPortfolios(); _resetTripDecisionLedger();
    const refusing = withRpc(makeClient(withStages(tables)), async () => ({ data: { ok: false, reason: "TRIP_COMMAND_UNKNOWN_TYPE", contract_version: 2 }, error: null }));
    const w3 = await recordOpportunityChange(refusing, TRIP_ID, r1.projection.event!, NOW.toISOString());
    assert.equal(w3.failed, "TRIP_COMMAND_UNKNOWN_TYPE");
  });
  it("§17.2: a major disruption suppresses the executable list, by name, and nothing would be notified", async () => {
    const tables = base(); tables.trip_saved_places = [saved("park")];
    tables.trip_disruptions = [{ id: "d1", trip_id: TRIP_ID, kind: "transport", severity: "major", state: "active" }];
    const r = await buildTripOpportunityProjection(makeClient(withStages(tables)) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.projection.attention.mode, "AT_RISK");
    assert.deepEqual(r.projection.windows[0].executable, []);
    assert.match(r.projection.notify.reason, /^TRIP_DISRUPTION_SUPPRESSED/);
  });
  it("saved ideas unreadable → refused; intel unreadable → served with intelSnapshots 'unread'", async () => {
    const tables = base(); tables.trip_saved_places = [saved("bar", { place_type: "bar", place_id: VENUE_ID })];
    const refused = await buildTripOpportunityProjection(makeClient(withStages(tables), ["trip_saved_places"]) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(!refused.ok && refused.reason === "TRIP_PROJECTION_UNAVAILABLE");
    const served = await buildTripOpportunityProjection(makeClient(withStages(tables), ["intel_state_snapshots"]) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(served.ok); assert.equal(served.projection.sources.intelSnapshots, "unread");
  });
});

describe("routes, Compass, Today and the map", () => {
  // THE CLOCK IS FROZEN HERE, and this suite was a time bomb until it was.
  //
  // The direct projection calls above pass `{ now: NOW }`, so they are pinned.
  // These go through HTTP, and the production routes call
  // `buildTripOpportunityProjection(sc, tripId, user.id)` with NO `now` — which
  // is CORRECT for production: a route must read the real clock. The fixture,
  // however, pins the trip's window to a literal 2026-09-13 10:00–16:00, so
  // whether a candidate is still executable depended on what time of day the
  // suite happened to run.
  //
  // Measured, not guessed: at 13:00 UTC this file is 18/18; at 14:26 UTC on the
  // same tree, same commit, it is 16/2 — "Cannot read properties of undefined
  // (reading 'candidateId')" and a 0-versus-1 count, because the window the
  // fixture describes had closed underneath it. CI passed at ~13:5x and would
  // have failed on the next run a couple of hours later, for no diff.
  //
  // Freezing `Date` is the fix that keeps the route path honest: the route
  // still reads the clock, the clock is just made a fixture like every other
  // input. Production is unchanged, and adding a `now` parameter to the route
  // to make a test pass would have been changing the shape of the thing being
  // tested.
  before(() => { mock.timers.enable({ apis: ["Date"], now: NOW.getTime() }); });
  after(() => { mock.timers.reset(); });

  it("rechecks a changed venue at acceptance and writes the trip-local day, not the UTC prefix", async () => {
    const tables=base();
    tables.trips[0].timezone="Pacific/Kiritimati";
    tables.trip_saved_places=[saved("museum",{place_type:"museum",place_id:VENUE_ID})];
    const schedule={zone:"Pacific/Kiritimati",
      from:"2026-09-13T23:00:00+14:00",until:"2026-09-14T06:00:00+14:00",
      windows:[{opensAt:"2026-09-13T23:45:00+14:00",closesAt:"2026-09-14T05:00:00+14:00"}]};
    const current={place_id:VENUE_ID,verified:[],party:2,starts_s:0,ends_s:2_000_000_000,
      observed_s:0,until_s:2_000_000_000,opening_hours:schedule};
    const rows:Row[]=[current];
    tables.trip_opportunity_place_reviews=rows;
    const calls:Row[]=[];
    install(tables,[],async(fn,args)=>{
      if(fn!=="trip_kernel_execute") return {data:null,error:null};
      calls.push(args);
      return {data:{ok:true,duplicate:false,version:10,event_id:7,sequence:3,result:{id:"plan-2"},contract_version:2},error:null};
    });
    const menu=await call("GET","opportunities");
    const entry=menu.body.windows.find((w:Row)=>w.windowId==="fw:A:B").executable[0];
    assert.equal(entry.arriveAt.slice(0,10),"2026-09-13");
    const path="opportunities/"+encodeURIComponent(entry.id)+"/accept";
    rows.length=0;
    assert.equal((await call("POST",path,{})).status,409);
    rows.push({...current,opening_hours:{...schedule,windows:[]}});
    assert.equal((await call("POST",path,{})).status,409);
    assert.equal(calls.length,0);
    rows[0]=current;
    assert.equal((await call("POST",path,{},"other-token")).status,403);
    assert.equal((await call("POST",path,{})).status,201);
    assert.equal(calls.length,1);
    assert.match(JSON.stringify(calls[0]),/"day_date":"2026-09-14"/);
  });

  it("GET /opportunities serves a member and refuses a stranger; POST accept writes ADD_PLAN through the kernel once (source_type opportunity), counts accepted, and refuses a non-executable one by reason", async () => {
    const tables = base(); tables.trip_saved_places = [saved("park"), saved("museum", { place_type: "museum" })];
    const calls: Row[] = [];
    install(tables, [], async (fn, args) => {
      if (fn !== "trip_kernel_execute") return { data: null, error: null };
      calls.push({ fn, args }); return { data: { ok: true, duplicate: calls.length > 1, version: 10, event_id: 7, sequence: 3, result: { id: "plan-1" }, contract_version: 2 }, error: null };
    });
    const r = await call("GET", "opportunities");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // the route runs on the real clock, so the window is found by id, not position
    const fw = r.body.windows.find((w: any) => w.windowId === "fw:A:B");
    assert.ok(fw, JSON.stringify(r.body.windows.map((w: any) => w.windowId)));
    assert.equal(fw.executable[0].candidateId, "park");
    assert.equal((await call("GET", "opportunities", undefined, "other-token")).status, 403);
    const id = fw.executable[0].id;
    const a = await call("POST", `opportunities/${encodeURIComponent(id)}/accept`, {});
    assert.equal(a.status, 201, JSON.stringify(a.body)); assert.equal(a.body.ok, true); assert.equal(a.body.experienceId, id);
    const sent = JSON.stringify(calls[0].args);
    assert.match(sent, /"notes":"Added from the ideas for your free time\."/, "the crew reads this note on the plan");
    assert.match(sent, /"type":"ADD_PLAN"/); assert.match(sent, /"source_type":"opportunity"/); assert.match(sent, new RegExp(`opportunity:accept:${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.deepEqual(readTripMetric("opportunity_accepted_total").map((s) => s.count), [1]);
    const again = await call("POST", `opportunities/${encodeURIComponent(id)}/accept`, {});
    assert.equal(again.status, 200); assert.equal(again.body.duplicate, true);
    assert.deepEqual(readTripMetric("opportunity_accepted_total").map((s) => s.count), [1], "a duplicate is not a second acceptance");
    const museumId = fw.uncertain[0].id;
    const nope = await call("POST", `opportunities/${encodeURIComponent(museumId)}/accept`, {});
    assert.equal(nope.status, 409); assert.equal(nope.body.reason, "UNCERTAIN"); assert.ok(nope.body.reasonCodes.includes("EXPERIENCE_HOURS_UNKNOWN"));
    assert.equal((await call("POST", "opportunities/nope/accept", {})).status, 404);
  });
  it("§21.1 opportunity_completed_total: a COMPLETE_ACTIVITY whose result row came from an opportunity counts once; a duplicate, another command or another source does not; the plan PATCH cutover calls it", () => {
    assert.equal(recordOpportunityCompletion("COMPLETE_ACTIVITY", { id: "p1", source_type: "opportunity", category: "activity" }, TRIP_ID, false), true);
    assert.equal(recordOpportunityCompletion("COMPLETE_ACTIVITY", { id: "p1", source_type: "opportunity", category: "activity" }, TRIP_ID, true), false, "a replay is not a second completion");
    assert.equal(recordOpportunityCompletion("CONFIRM_PLAN", { id: "p1", source_type: "opportunity" }, TRIP_ID, false), false);
    assert.equal(recordOpportunityCompletion("COMPLETE_ACTIVITY", { id: "p2", source_type: "manual" }, TRIP_ID, false), false);
    assert.equal(recordOpportunityCompletion("COMPLETE_ACTIVITY", null, TRIP_ID, false), false);
    assert.deepEqual(readTripMetric("opportunity_completed_total").map((s) => [s.labels.trip, s.count]), [[TRIP_ID, 1]]);
    // the kernel path of PATCH /trips/:id/plan/items/:itemId is where COMPLETE_ACTIVITY is issued (the commands endpoint gates it), and it calls this
    const trips = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../routes/trips.ts"), "utf8");
    const at = trips.indexOf("recordOpportunityCompletion(planCommandTypeForPatch(patch), r.result, tripId, r.duplicate)");
    assert.ok(at > 0, "the plan PATCH cutover does not record completions");
    const sent = trips.lastIndexOf("type: planCommandTypeForPatch(patch),", at); // in the same `if (kernel) {` block, however long it is
    assert.ok(sent > 0 && !trips.slice(sent, at).includes("\n  }\n"), "the call is not on the kernel path");
  });
  it("Compass get_opportunities returns the accepted portfolio with names wrapped; Today carries the executable list as its opportunities layer; the map's liveOpportunities layer has the point", async () => {
    const tables = base(); tables.trip_saved_places = [saved("park")];
    const c = install(tables);
    const out: any = await toolGetOpportunities(c as any, OWNER_ID, { tripId: TRIP_ID });
    assert.equal(out.opportunities.tripId, TRIP_ID);
    const fw = out.opportunities.windows.find((w: any) => w.windowId === "fw:A:B");
    assert.equal(fw.executable.length, 1); assert.match(fw.executable[0].name, /park/);
    assert.equal(out.opportunities.event.trigger, "initial");
    const stranger: any = await toolGetOpportunities(c as any, OTHER_ID, { tripId: TRIP_ID });
    assert.equal(stranger.opportunities, null);
    const today = await buildTripTodayProjection(c as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(today.ok, JSON.stringify(today));
    assert.equal(today.projection.opportunities.status, "ok"); assert.equal((today.projection.opportunities as any).items[0].candidateId, "park");
    const d = readTripDecision(today.projection.decisionId)!; assert.equal(typeof (d.inputs as any).opportunityDecisionId, "string");
    const map = await call("GET", "map-projection");
    assert.equal(map.status, 200, JSON.stringify(map.body));
    assert.equal(map.body.liveOpportunities.status, "ok");
    assert.deepEqual(map.body.liveOpportunities.items.map((p: any) => [p.kind, p.label, p.lat]), [["opportunity", "park", NEAR_A.lat]]);
  });
});

/**
 * §13.1 "+ transport" — census-trips TR229. Until now the projection handed
 * the compiler `straightLineEstimator` and nothing else, so a crew that had
 * BOOKED the leg had its own booking ignored. 2782's `trip_transport_segments`
 * is in no database, which is why the row stays W; what these tests pin is the
 * half that is code — that the segments are READ, that a committed one is
 * consulted, that an uncommitted or cancelled one is not, and that a read that
 * FAILS is a refusal rather than "no bookings".
 */
describe("§13 opportunity — committed transport segments are consulted for the leg (TR229)", () => {
  const seg = (o: Row = {}): Row => ({
    id: "seg-1", trip_id: TRIP_ID, mode: "metro", state: "booked",
    from_place_id: null, to_place_id: null,
    planned_departure_at: T("12:00"), planned_arrival_at: T("12:12"), ...o,
  });

  it("a booked segment between the window's origin place and a saved idea replaces the straight-line walk", async () => {
    const tables = base();
    const { a } = ORIGIN_COORDS();
    tables.trip_saved_places = [saved("park", { place_id: VENUE_ID })];
    tables.trip_transport_segments = [seg({ from_place_id: a.id, to_place_id: VENUE_ID })];
    const r = await buildTripOpportunityProjection(makeClient(withStages(tables)) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, JSON.stringify(r));
    const e = r.projection.windows[0].executable.find((x) => x.candidateId === "park");
    assert.ok(e, "the park is still executable");
    assert.equal(e.travel.mode, "metro", "the booked mode, not the estimator's invented 'walk'");
    assert.equal(e.travel.toMinutes, 12, "planned_arrival_at - planned_departure_at");
  });

  it("the RETURN leg is consulted too: a booked segment from the idea to the next commitment's place", async () => {
    const tables = base();
    const { b } = ORIGIN_COORDS();
    tables.trip_saved_places = [saved("park", { place_id: VENUE_ID })];
    tables.trip_transport_segments = [seg({ id: "seg-back", from_place_id: VENUE_ID, to_place_id: b.id, mode: "tram", planned_departure_at: T("15:00"), planned_arrival_at: T("15:07") })];
    const r = await buildTripOpportunityProjection(makeClient(withStages(tables)) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, JSON.stringify(r));
    const e = r.projection.windows[0].executable.find((x) => x.candidateId === "park");
    assert.ok(e, "the park is still executable");
    assert.equal(e.travel.backMinutes, 7, "the booked 7-minute tram back, not the straight-line walk");
  });

  it("a CANCELLED segment is not a booking and is not consulted", async () => {
    const tables = base();
    const { a } = ORIGIN_COORDS();
    tables.trip_saved_places = [saved("park", { place_id: VENUE_ID })];
    tables.trip_transport_segments = [seg({ from_place_id: a.id, to_place_id: VENUE_ID, state: "cancelled" })];
    const r = await buildTripOpportunityProjection(makeClient(withStages(tables)) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, JSON.stringify(r));
    const e = r.projection.windows[0].executable.find((x) => x.candidateId === "park");
    assert.equal(e?.travel.mode, "walk", "a cancelled leg must not displace the estimate");
  });

  it("two committed segments over the same pair: the SHORTEST wins, and the order of the read cannot change the answer", async () => {
    const { a } = ORIGIN_COORDS();
    const rows = [
      seg({ id: "seg-slow", from_place_id: a.id, to_place_id: VENUE_ID, mode: "bus", planned_departure_at: T("12:00"), planned_arrival_at: T("12:40") }),
      seg({ id: "seg-fast", from_place_id: a.id, to_place_id: VENUE_ID, mode: "metro", planned_departure_at: T("12:00"), planned_arrival_at: T("12:12") }),
    ];
    for (const order of [rows, [...rows].reverse()]) {
      const tables = base();
      tables.trip_saved_places = [saved("park", { place_id: VENUE_ID })];
      tables.trip_transport_segments = order;
      _resetOpportunityPortfolios(); _resetTripDecisionLedger();
      const r = await buildTripOpportunityProjection(makeClient(withStages(tables)) as any, TRIP_ID, OWNER_ID, { now: NOW });
      assert.ok(r.ok, JSON.stringify(r));
      const e = r.projection.windows[0].executable.find((x) => x.candidateId === "park");
      assert.equal(e?.travel.toMinutes, 12, "the 12-minute metro, not the 40-minute bus");
      assert.equal(e?.travel.mode, "metro");
    }
  });

  it("a PLANNED segment is an intention, not a booking, and is not consulted", async () => {
    const tables = base();
    const { a } = ORIGIN_COORDS();
    tables.trip_saved_places = [saved("park", { place_id: VENUE_ID })];
    tables.trip_transport_segments = [seg({ from_place_id: a.id, to_place_id: VENUE_ID, state: "planned" })];
    const r = await buildTripOpportunityProjection(makeClient(withStages(tables)) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.projection.windows[0].executable.find((x) => x.candidateId === "park")?.travel.mode, "walk");
  });

  it("the portfolio decision states whether a booking was used, so an answer that leaned on one says so", async () => {
    const { a } = ORIGIN_COORDS();
    const run = async (segments: Row[]) => {
      const tables = base();
      tables.trip_saved_places = [saved("park", { place_id: VENUE_ID })];
      tables.trip_transport_segments = segments;
      _resetOpportunityPortfolios(); _resetTripDecisionLedger();
      const r = await buildTripOpportunityProjection(makeClient(withStages(tables)) as any, TRIP_ID, OWNER_ID, { now: NOW });
      assert.ok(r.ok, JSON.stringify(r));
      const pd = listTripDecisions(TRIP_ID).find((d) => d.type === "opportunity_portfolio");
      assert.ok(pd, "the portfolio decision is ledgered");
      return pd.assumptions.join(" | ");
    };
    assert.match(await run([seg({ from_place_id: a.id, to_place_id: VENUE_ID })]), /1 committed transport segment\(s\) consulted/);
    assert.match(await run([]), /no committed transport segment on this trip/);
  });

  it("an UNREADABLE trip_transport_segments is THIS projection's own refusal, never a portfolio computed as if nothing were booked", async () => {
    // The upstream pulse projection reads the same table and refuses too, so a
    // plain erroring client would pass this test against a projection that
    // swallowed the error itself. The three upstream projections are therefore
    // supplied pre-built, from a client that CAN read: the only read left that
    // touches trip_transport_segments is the one under test. A mutation that
    // drops the refusal below turns this test red and nothing else.
    const tables = base();
    tables.trip_saved_places = [saved("park", { place_id: VENUE_ID })];
    const good = makeClient(withStages(tables)) as any;
    const h = await buildTripHealthProjection(good, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(h.ok, JSON.stringify(h));
    const f = await buildTripFreedomProjection(good, TRIP_ID, { now: NOW });
    assert.ok(f.ok, JSON.stringify(f));
    const pl = await buildTripPulseProjection(good, TRIP_ID, OWNER_ID, { now: NOW, health: h.projection });
    assert.ok(pl.ok, JSON.stringify(pl));

    _resetOpportunityPortfolios(); _resetTripDecisionLedger();
    const r = await buildTripOpportunityProjection(
      makeClient(withStages(tables), ["trip_transport_segments"]) as any,
      TRIP_ID, OWNER_ID,
      { now: NOW, health: h.projection, freedom: f.projection, pulse: pl.projection },
    );
    assert.equal(r.ok, false, "an unreadable segment table must not read as 'nothing is booked'");
    assert.equal((r as any).reason, "TRIP_PROJECTION_UNAVAILABLE");
    assert.match((r as any).message, /transport segments/i);
  });
});

// census-trips TR139 (2783): another member's personal goal never weighs on this
// viewer's opportunities; the viewer's own does.
describe("2783 — opportunities read the viewer's goals: shared, and their own personal ones", () => {
  it("sources.goals counts shared + own personal; another member's personal goal and an unread scope are not read", async () => {
    const tables = base();
    tables.trip_goals = [
      { id: "g1", trip_id: TRIP_ID, type: "social", scope: "shared", owner_user_id: null, status: "open", priority: "normal", weight: null },
      { id: "g2", trip_id: TRIP_ID, type: "rest", scope: "personal", owner_user_id: OWNER_ID, status: "open", priority: "high", weight: 0.8 },
      { id: "g3", trip_id: TRIP_ID, type: "experience", scope: "personal", owner_user_id: "22222222-2222-2222-2222-222222222222", status: "open", priority: "high", weight: 0.8 },
      { id: "g4", trip_id: TRIP_ID, type: "budget", status: "open", priority: "normal", weight: null },
    ];
    const owner = await buildTripOpportunityProjection(makeClient(withStages(tables)) as any, TRIP_ID, OWNER_ID, { now: NOW });
    assert.ok(owner.ok, JSON.stringify(owner));
    assert.equal(owner.projection.sources.goals, 2);
    const member = await buildTripOpportunityProjection(makeClient(withStages(tables)) as any, TRIP_ID, "22222222-2222-2222-2222-222222222222", { now: NOW });
    assert.ok(member.ok, JSON.stringify(member));
    assert.equal(member.projection.sources.goals, 2);
  });
});
// follow-up hotfix 2026-10-24 — appended so no cited line above moves; ESM hoists the imports.
import { recordOpportunityChange } from "../domain/trips/projections/TripOpportunityProjection.js";
import { READ_PATH_NOT_ISSUED } from "../domain/trips/events/tripDerivedEvents.js";

it("a current review of access and availability cannot prove general museum opening hours",async()=>{
  const tables=base();
  tables.trip_saved_places=[saved("museum",{place_type:"museum",place_id:VENUE_ID})];
  tables.trip_opportunity_access=[{trip:TRIP_ID,viewer:tables.trip_members[1].user_id,
    starts_s:0,ends_s:2_000_000_000,requirements:["step_free"]}];
  tables.trip_opportunity_place_reviews=[{place_id:VENUE_ID,observed_s:0,until_s:2_000_000_000,verified:["step_free"],party:2,starts_s:0,ends_s:2_000_000_000}];
  const result=await buildTripOpportunityProjection(makeClient(withStages(tables)) as any,TRIP_ID,OWNER_ID,{now:NOW});
  assert.ok(result.ok);
  const entries=result.projection.windows[0];
  assert.equal(entries.executable.length,0);
  assert.deepEqual(entries.uncertain.map(x=>x.candidateId),["museum"]);
  assert.ok(entries.uncertain[0].reasonCodes.includes("EXPERIENCE_HOURS_UNKNOWN"));
  assert.ok(!entries.uncertain[0].reasonCodes.includes("EXPERIENCE_ACCESSIBILITY_UNMET"));
});

it("retains verified access during the hours rollout without inferring a schedule or bypassing a refusal", async () => {
  const tables=base();
  tables.trip_saved_places=[saved("museum",{place_type:"museum",place_id:VENUE_ID})];
  tables.trip_opportunity_access=[{trip:TRIP_ID,viewer:tables.trip_members[1].user_id,starts_s:0,
    ends_s:2_000_000_000,requirements:["step_free"]}];
  tables.trip_opportunity_place_access=[{place_id:VENUE_ID,verified:["step_free"],party:2,starts_s:0,ends_s:2_000_000_000}];
  for (const code of ["SCHEMA_MISSING","42501"]) {
    const client=makeClient(withStages(tables));
    const from=client.from.bind(client);
    let reviews=0, legacy=0;
    client.from=(table:string)=>{
      if (table==="trip_opportunity_place_access") legacy++;
      if (table!=="trip_opportunity_place_reviews") return from(table);
      reviews++;
      const unavailable:any={select:()=>unavailable,in:()=>unavailable,limit:()=>({data:null,error:{code}})};
      return unavailable;
    };
    const result=await buildTripOpportunityProjection(client as any,TRIP_ID,OWNER_ID,{now:NOW});
    assert.ok(result.ok);
    const visit=result.projection.windows[0].uncertain[0];
    assert.ok(visit.reasonCodes.includes("EXPERIENCE_HOURS_UNKNOWN"));
    assert.equal(visit.reasonCodes.includes("EXPERIENCE_ACCESSIBILITY_UNMET"),code==="42501");
    assert.equal(reviews,1);
    assert.equal(legacy,code==="SCHEMA_MISSING"?1:0);
  }
});

describe("§13 the opportunity projection reads ids from Discovery and Compass", () => {
  it("a closure reaches an idea saved from Discovery or Compass, through the table its id names", async () => {
    const COMMUNITY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbd1", UNLINKED = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbd2";
    const tables = base();
    tables.trip_saved_places = [saved("served", { place_id: `db/${VENUE_ID}` }), saved("compass", { place_id: `place:${COMMUNITY}` }), saved("unlinked", { place_id: `db/${UNLINKED}` })];
    tables.discovery_places = [{ id: COMMUNITY, canonical_location_id: VENUE_ID }, { id: UNLINKED, canonical_location_id: null }];
    const closed = (subject_id: string) => ({ subject_id, zone_id: "", privacy_eligible: true, claim_type: "closure.state", value: { state: "temporarily_closed" }, confidence: 0.9, observed_at: T("11:50"), expires_at: T("13:00") });
    // A fact about a catalog row that only shares its uuid with a community place says nothing about that place.
    tables.intel_state_snapshots = [closed(VENUE_ID), closed(UNLINKED)];
    const read = async (errorOn: string[] = []) => {
      const r = await buildTripOpportunityProjection(makeClient(withStages(tables), errorOn) as any, TRIP_ID, OWNER_ID, { now: NOW });
      assert.ok(r.ok, JSON.stringify(r));
      return r.projection;
    };
    const p = await read();
    assert.deepEqual(p.windows[0].notExecutable.map((e) => [e.candidateId, e.placeId, e.reasonCodes.includes("EXPERIENCE_CLOSED_LIVE")]).sort(), [["compass", VENUE_ID, true], ["served", VENUE_ID, true]]);
    assert.deepEqual(p.windows[0].executable.map((e) => [e.candidateId, e.placeId]), [["unlinked", `db/${UNLINKED}`]]);
    const unread = await read(["discovery_places"]);
    assert.equal(unread.sources.intelSnapshots, "unread");
    assert.deepEqual(unread.windows[0].executable, [], "a place whose id could not be read is not offered as one that nobody reviewed");
    assert.deepEqual(unread.windows[0].uncertain.map((e) => e.reasonCodes.includes("EXPERIENCE_HOURS_UNKNOWN")), [true, true, true]);
  });
});

describe("an opportunity at a hidden gem", () => {
  // The routes read the real clock, so it is frozen here as well.
  before(() => { mock.timers.enable({ apis: ["Date"], now: NOW.getTime() }); });
  after(() => { mock.timers.reset(); });

  it("a hidden gem that is accepted keeps its own id in the plan, so that the item closes with the gem; one that closed or cannot be read is not added", async () => {
    const GEM = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", SAVED = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const gem = (over: Row = {}): Row => ({ id: GEM, submitted_by: "44444444-4444-4444-8444-444444444444", visibility: "public", moderation_status: "approved", status: "active", ...over });
    for (const [name, place_id, gems, copyOf] of [
      ["marked", `hidden_gem:${GEM}`, [gem()], `hidden_gem:${GEM}`], ["stored before the mark", GEM, [gem()], `hidden_gem:${GEM}`], ["as Compass writes it", `gem:${GEM}`, [gem()], `hidden_gem:${GEM}`], ["an ordinary place", GEM, [], "no_gem"],
    ] as Array<[string, string, Row[], string]>) {
      const tables = base(); tables.trip_saved_places = [saved(SAVED, { place_id })]; tables.hidden_gems = gems;
      const calls: Row[] = [];
      const kernel = async (fn: string, args: Row) => {
        if (fn !== "trip_kernel_execute") return { data: null, error: null };
        calls.push(args.p_command); return { data: { ok: true, duplicate: false, version: 10, event_id: 7, sequence: 3, result: { id: "plan-1", ...args.p_command.payload }, contract_version: 2 }, error: null };
      };
      install(tables, [], kernel);
      const id = (await call("GET", "opportunities")).body.windows.find((w: any) => w.windowId === "fw:A:B").executable[0].id;
      const accept = () => call("POST", `opportunities/${encodeURIComponent(id)}/accept`, {});
      const added = await accept();
      assert.equal(added.status, 201, `${name}: ${JSON.stringify(added.body)}`);
      assert.deepEqual([calls[0].payload.source_type, calls[0].payload.source_id, calls[0].idempotency_key], ["opportunity", `${id}:${copyOf}`, `opportunity:accept:${id}`], name);
      assert.doesNotMatch(JSON.stringify(added.body), /hidden_gem|no_gem/, "the mark stays on the server");
      assert.equal(added.body.planItem.source_id, id, "the app gets the id it knows");
      if (copyOf === "no_gem") continue;
      tables.hidden_gems = [gem({ visibility: "private" })]; install(tables, [], kernel);
      assert.equal((await accept()).status, 404, name);
      tables.hidden_gems = [gem()];
      install(tables, ["hidden_gems"], kernel);
      assert.equal((await accept()).status, 503, name);
      assert.equal(calls.length, 1, "nothing was added");
    }
  });

  it("a hidden gem that closes between the list and the plan is not added", async () => {
    const GEM = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", row: Row = { id: GEM, submitted_by: OTHER_ID, visibility: "public", moderation_status: "approved", status: "active" };
    const tables = base(); tables.trip_saved_places = [saved("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", { place_id: GEM })]; tables.hidden_gems = [row];
    let added = 0, reads = 0, closesAt = 0;
    const client = install(tables, [], async (fn: string, args: Row) => {
      if (fn === "trip_kernel_execute") added++;
      return { data: { ok: true, duplicate: false, version: 10, event_id: 7, sequence: 3, result: { id: "plan-1", ...args.p_command?.payload }, contract_version: 2 }, error: null };
    }) as any;
    const from = client.from;
    client.from = (table: string) => { if (table === "hidden_gems" && ++reads === closesAt) row.visibility = "private"; return from(table); };
    const id = (await call("GET", "opportunities")).body.windows.find((w: any) => w.windowId === "fw:A:B").executable[0].id;
    const accept = async () => { reads = 0; return (await call("POST", `opportunities/${encodeURIComponent(id)}/accept`, {})).status; };
    assert.deepEqual([await accept(), added], [201, 1], "CONTROL");
    closesAt = reads; // the last question about the gem: may it be added
    assert.deepEqual([await accept(), added], [404, 1]);
  });

  it("an opportunity whose place has left the list is not named again as one that is gone", async () => {
    const GEM = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const tables = base(); tables.trip_saved_places = [saved("Quiet cove", { place_id: GEM })];
    tables.hidden_gems = [{ id: GEM, submitted_by: OTHER_ID, visibility: "public", moderation_status: "approved", status: "active" }];
    install(tables);
    assert.match(JSON.stringify((await call("GET", "opportunities")).body), /Quiet cove/, "CONTROL");
    tables.hidden_gems[0]!.visibility = "private";
    const { body } = await call("GET", "opportunities");
    assert.deepEqual(body.event.opportunitiesRemoved.map((r: Row) => [r.name, r.verdictNow]), [["A place that is no longer on the list", "GONE"]]);
  });
});
