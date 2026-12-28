/**
 * The order of a person's choices about the crew's view of them holds, whatever overtakes what on the way to the
 * database, and a share ends with the membership, the trip and the account.
 *
 * Each request below is held at a chosen query while the next one is answered, as two server processes would run them:
 * nothing but the database tells them of each other.
 *
 * Run: node --import tsx/esm --test src/test/tripCrewShareOrder.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import crewRouter from "../routes/tripCrewLocation.js";
import { applyAccountRestriction } from "../lib/accountModeration.js";
import { getActiveLiveShares, revokeAccessForMember, startLiveShare, stopLiveShare } from "../domain/trips/services/TripCrewLiveShareService.js";
import { CrewMapUnavailableError, getCrewMap, setGhostMode, upsertCrewPreferences } from "../domain/trips/services/TripCrewLocationService.js";
import { crewSharingIsOver, endLiveShares, endSharesIfOver, endStrandedShares } from "../domain/trips/services/TripCrewSharingStanding.js";
import { tripHasEnded } from "../domain/trips/invariants/tripStatus.js";
import { tickOnce } from "../server/trips/projectionWorkers/tripCrewLiveShareScheduler.js";
import { crewStore, gate, type CrewStore, type Query } from "./helpers/crewStore.js";

const TRIP = "trip-1", ALICE = "alice", BOB = "bob", CAROL = "carol", OWNER = "owner";
const SESSIONS = "trip_crew_location_sessions", EVENTS = "trip_crew_location_events", PREFS = "trip_crew_location_preferences";
const HOUR = 3_600_000, soon = () => new Date(Date.now() + HOUR).toISOString(), ago = (ms: number) => new Date(Date.now() - ms).toISOString();

function world(over: Record<string, any[]> = {}): CrewStore {
  return crewStore({
    feature_flags: ["trip_crew_map_enabled", "trip_crew_live_share_enabled", "trip_crew_ghost_mode_enabled"].map((flag) => ({ flag, enabled: true })),
    trips: [{ id: TRIP, owner_id: OWNER, status: "active", end_date: null, timezone: null }],
    trip_members: [ALICE, BOB, CAROL].map((user_id) => ({ trip_id: TRIP, user_id, role: "member", status: "accepted" })),
    profiles: [ALICE, BOB, CAROL, OWNER].map((id) => ({ id, username: id, account_status: "active", user_account_states: [] })),
    user_location_state: [{ user_id: ALICE, city: "Cebu City", district: "IT Park", country: "PH", updated_at: ago(60_000), last_known_at: ago(60_000), source: "gps", accuracy_meters: 10 }],
    [SESSIONS]: [], [EVENTS]: [], [PREFS]: [], blocks: [], ...over,
  }, { alice: ALICE, bob: BOB });
}
const share = (over: object = {}) => ({ id: "s-1", trip_id: TRIP, user_id: ALICE, status: "active", visibility_level: "neighborhood", allowed_member_ids: [BOB], expires_at: soon(), started_at: ago(60_000), created_at: ago(60_000), stopped_at: null, purpose: "live_session_sharing", ...over });
const running = (store: CrewStore) => store.tables[SESSIONS]!.filter((row) => row.status === "active");
const start = (store: CrewStore, to: string[] = [BOB], arrivedAt = Date.now()) => startLiveShare(store.client, { tripId: TRIP, userId: ALICE, duration: "1h", allowedMemberIds: to }, () => true, arrivedAt);
/** Holds the first query that `at` picks; says when it is reached. */
function hold(store: CrewStore, at: (q: Query) => boolean) {
  const reached = gate(), released = gate();
  let done = false;
  store.before = (q) => { if (done || !at(q)) return; done = true; reached.open(); return released.opened; };
  return { reached: reached.opened, release: released.open };
}
const later = (ms = 3) => new Promise((ok) => setTimeout(ok, ms));
const cardFor = async (store: CrewStore, viewer = BOB) => (await getCrewMap(store.client, TRIP, viewer)).members.find((m) => m.userId === ALICE);

let server: http.Server, base = "";
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use("/api", crewRouter);
  app.use(globalErrorHandler as express.ErrorRequestHandler);
  await new Promise<void>((ok) => { server = app.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${(server.address() as any).port}/api/trips/${TRIP}/crew/`; ok(); }); });
});
after(() => new Promise<void>((ok) => server.close(() => ok())));
function ask(store: CrewStore, method: string, path: string, body?: unknown, token = "alice"): Promise<{ status: number; body: any }> {
  _setTestClient(store.client, true); _setTestServiceClient(store.client);
  return new Promise((ok, bad) => {
    const r = http.request(new URL(path, base), { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` } }, (res) => {
      let text = ""; res.on("data", (c) => (text += c)); res.on("end", () => ok({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : null }));
    });
    r.on("error", bad); r.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

describe("a Stop beats every start that reached the server before it", () => {
  const PLACES: Array<[string, (q: Query) => boolean]> = [
    ["before anything is written", (q) => q.table === "trip_members"],
    ["at the update that ends the older share", (q) => q.table === SESSIONS && q.op === "update"],
    ["at its insert", (q) => q.table === SESSIONS && q.op === "insert"],
    ["while it looks for a newer Stop", (q) => q.table === EVENTS && q.op === "select"],
    ["when it is switched on", (q) => q.table === SESSIONS && q.op === "update" && q.row.status === "active"],
  ];
  for (const [where, at] of PLACES) it(`the start is held ${where}`, async () => {
    const store = world(), held = hold(store, at);
    const starting = ask(store, "POST", "live-share/start", { duration: "1h", allowedMemberIds: [BOB] });
    await held.reached; await later();
    const stop = await ask(store, "POST", "live-share/stop");
    assert.deepEqual([stop.status, stop.body], [200, { ok: true }]);
    held.release();
    const answer = await starting;
    assert.deepEqual([answer.status, answer.body.error], [409, "conflict"], JSON.stringify(answer.body));
    assert.deepEqual(running(store), []);
    assert.equal((await cardFor(store))!.liveShareActive, false);
  });

  it("a Stop that is itself held while the start looks still ends it", async () => {
    // The Stop found nothing; its mark is not written yet when the start looks, so the start goes on.
    const store = world(), held = hold(store, (q) => q.table === EVENTS && q.op === "insert" && q.row.event_type === "live_share_stopped");
    const arrivedAt = Date.now(); await later();
    const stopping = stopLiveShare(store.client, TRIP, ALICE);
    await held.reached;
    assert.equal((await start(store, [BOB], arrivedAt)).ok, true);
    held.release();
    assert.equal((await stopping).ok, true);
    assert.deepEqual(running(store), []);
  });

  it("a start after the Stop works", async () => {
    const store = world();
    await stopLiveShare(store.client, TRIP, ALICE); await later();
    assert.equal((await start(store)).ok, true);
    assert.equal(running(store).length, 1);
  });

  it("when it cannot be read whether a Stop came, nothing is switched on", async () => {
    for (const table of [EVENTS, SESSIONS, "trips", "trip_members", "profiles"]) {
      const store = world(); store.fails = (q) => q.table === table && q.op === "select";
      const answer = await start(store);
      assert.deepEqual([answer.ok, answer.code], [false, "degraded_unavailable"], table);
      assert.deepEqual(running(store), [], table);
    }
  });

  it("a Stop that could not be put on the record is not confirmed, and still ends what runs", async () => {
    const empty = world(); empty.fails = (q) => q.table === EVENTS;
    assert.equal((await stopLiveShare(empty.client, TRIP, ALICE)).ok, false);
    const one = world({ [SESSIONS]: [share()] }); one.fails = (q) => q.table === EVENTS;
    assert.equal((await stopLiveShare(one.client, TRIP, ALICE)).ok, true);
    assert.deepEqual(running(one), []);
  });

  it("of two starts the later one counts, whichever is written last", async () => {
    for (const at of [(q: Query) => q.table === SESSIONS && q.op === "insert", (q: Query) => q.table === SESSIONS && q.op === "update" && q.row.status === "active", (q: Query) => q.table === SESSIONS && q.op === "update"]) {
      const store = world(), held = hold(store, at), now = Date.now();
      const wide = start(store, [BOB, CAROL], now - 10);
      await held.reached;
      assert.equal((await start(store, [BOB], now)).ok, true);
      held.release();
      const older = await wide;
      assert.deepEqual([older.ok, older.code], [false, "conflict"]);
      assert.deepEqual(running(store).map((row) => row.allowed_member_ids), [[BOB]]);
    }
  });

  it("a healthy start replaces the running share", async () => {
    const store = world({ [SESSIONS]: [share({ allowed_member_ids: [BOB, CAROL] })] });
    assert.equal((await start(store)).ok, true);
    assert.deepEqual(running(store).map((row) => row.allowed_member_ids), [[BOB]]);
  });
});

describe("an older change of the settings does not overwrite a newer one", () => {
  it("writes every provided preference, including false, and omits controls a later change did not name", async () => {
    const store = world(), now = Date.now(), sent: any[] = [];
    store.before = (q) => { if (q.table === PREFS && q.op === "update") sent.push(q.row); };
    assert.deepEqual(await upsertCrewPreferences(store.client, TRIP, ALICE, {
      defaultVisibility: "city_only", ghostModeEnabled: false, shareArrivalStatus: false, shareSafeReturnStatus: true,
    }, undefined, now), { ok: true });
    assert.deepEqual(sent, [{
      trip_id: TRIP, user_id: ALICE, updated_at: new Date(now).toISOString(),
      default_visibility: "city_only", ghost_mode_enabled: false, share_arrival_status: false, share_safe_return_status: true,
    }]);
    sent.length = 0;
    assert.deepEqual(await setGhostMode(store.client, TRIP, ALICE, true, undefined, now + 10), { ok: true });
    assert.deepEqual(sent, [{ trip_id: TRIP, user_id: ALICE, updated_at: new Date(now + 10).toISOString(), ghost_mode_enabled: true }]);
    assert.deepEqual(store.tables[PREFS]!.map(row => [row.default_visibility, row.share_arrival_status, row.share_safe_return_status]), [["city_only", false, true]]);
  });

  const held: Array<[string, { method: string; path: string; body?: object }]> = [
    ["Ghost Mode off", { method: "POST", path: "ghost-mode/disable" }],
    ["a wider visibility", { method: "PUT", path: "location-preferences", body: { defaultVisibility: "nearby" } }],
  ];
  for (const [name, change] of held) for (const at of ["upsert", "update"] as const) it(`${name}, held at its ${at}, after Ghost Mode on and Hidden`, async () => {
    const store = world({ [PREFS]: [{ trip_id: TRIP, user_id: ALICE, default_visibility: "city_only", ghost_mode_enabled: true, updated_at: ago(HOUR) }] });
    const wait = hold(store, (q) => q.table === PREFS && q.op === at);
    const older = ask(store, change.method, change.path, change.body);
    await wait.reached; await later();
    assert.equal((await ask(store, "POST", "ghost-mode/enable")).status, 200); await later();
    assert.equal((await ask(store, "PUT", "location-preferences", { defaultVisibility: "hidden" })).status, 200);
    wait.release();
    const answer = await older;
    assert.deepEqual([answer.status, answer.body.error], [409, "conflict"], JSON.stringify(answer.body));
    assert.deepEqual(store.tables[PREFS]!.map((row) => [row.ghost_mode_enabled, row.default_visibility]), [[true, "hidden"]]);
  });

  it("a choice to hide is saved even when a newer change was, and does not turn the order back", async () => {
    const store = world(), now = Date.now();
    await upsertCrewPreferences(store.client, TRIP, ALICE, { defaultVisibility: "nearby" }, undefined, now);
    const sent: any[] = [];
    store.before = (q) => { if (q.table === PREFS && q.op === "update") sent.push(q.row); };
    assert.deepEqual(await setGhostMode(store.client, TRIP, ALICE, true, undefined, now - 50), { ok: true });
    assert.deepEqual(sent, [
      { trip_id: TRIP, user_id: ALICE, updated_at: new Date(now - 50).toISOString(), ghost_mode_enabled: true },
      { trip_id: TRIP, user_id: ALICE, ghost_mode_enabled: true },
    ], "the hide-over-newer write omits updated_at and all other controls rather than nulling them");
    assert.equal(store.tables[PREFS]![0]!.updated_at, new Date(now).toISOString());
    assert.equal((await setGhostMode(store.client, TRIP, ALICE, false, undefined, now - 20)).newer, true);
    assert.equal((await setGhostMode(store.client, TRIP, ALICE, false, undefined, now)).newer, true, "of one instant: the order is unknown, so hiding stays");
    assert.equal(store.tables[PREFS]![0]!.ghost_mode_enabled, true);
    assert.deepEqual(await setGhostMode(store.client, TRIP, ALICE, false, undefined, now + 5), { ok: true });
    assert.equal(store.tables[PREFS]![0]!.ghost_mode_enabled, false);
  });

  it("the first change of all is saved, and leaves the rest hidden", async () => {
    const store = world();
    assert.equal((await ask(store, "POST", "ghost-mode/disable")).status, 200);
    assert.equal(store.tables[PREFS]![0]!.default_visibility, "hidden");
  });
});

describe("a share ends with the account and with the trip", () => {
  it("a ban and a suspension end the person's shares on every trip, and nobody else's", async () => {
    for (const kind of ["banned", "suspended"] as const) {
      const store = world({ [SESSIONS]: [share(), share({ id: "s-2", trip_id: "trip-2" }), share({ id: "s-3", user_id: BOB })], user_account_states: [] });
      const done = await applyAccountRestriction(store.client, { userId: ALICE, kind, reason: "test", expiresAt: kind === "banned" ? null : soon(), actorId: OWNER });
      assert.equal(done.ok, true);
      assert.deepEqual(running(store).map((row) => row.id), ["s-3"]);
      assert.deepEqual(store.tables[EVENTS]!.map((e) => [e.user_id, e.trip_id, e.event_type]), [[ALICE, TRIP, "live_share_stopped"], [ALICE, "trip-2", "live_share_stopped"]]);
    }
  });

  it("a share that could not be ended does not hold up the restriction, and nobody sees it", async () => {
    const store = world({ [SESSIONS]: [share()], user_account_states: [], [PREFS]: [{ trip_id: TRIP, user_id: ALICE, default_visibility: "neighborhood" }] });
    store.fails = (q) => q.table === SESSIONS && q.op === "update";
    assert.equal((await applyAccountRestriction(store.client, { userId: ALICE, kind: "banned", reason: null, expiresAt: null, actorId: OWNER })).ok, true);
    store.tables.profiles![0]!.user_account_states = [{ state: "banned", expires_at: null }];
    const card = (await cardFor(store))!;
    assert.deepEqual([card.statusLabel, card.areaLabel, card.liveShareActive, card.updatedAt], ["not_shared", null, false, null]);
    assert.deepEqual(await getActiveLiveShares(store.client, TRIP, BOB), []);
    store.fails = () => false;
    assert.equal(await endStrandedShares(store.client), 1, "the sweep tries again");
    assert.deepEqual(running(store), []);
  });

  const visible = () => world({ [SESSIONS]: [share()], [PREFS]: [{ trip_id: TRIP, user_id: ALICE, default_visibility: "neighborhood", share_safe_return_status: true }], safe_return_sessions: [{ user_id: ALICE, trip_id: TRIP, status: "active" }] });
  const WITHHELD: Array<[string, (store: CrewStore) => void]> = [
    ...["deactivated", "pending_deletion", "deleted", "banned"].map((state): [string, (store: CrewStore) => void] => [`the account is ${state}`, (store) => { store.tables.profiles![0]!.account_status = state; }]),
    ["the account is suspended", (store) => { store.tables.profiles![0]!.user_account_states = [{ state: "suspended", expires_at: soon() }]; }],
    ...["cancelled", "archived", "completed"].map((state): [string, (store: CrewStore) => void] => [`the trip is ${state}`, (store) => { store.tables.trips![0]!.status = state; }]),
  ];
  it("control: the area and the share are on the card of an active member of a running trip", async () => {
    const card = (await cardFor(visible()))!;
    assert.deepEqual([card.liveShareActive, card.areaLabel], [true, "IT Park, Cebu City"]);
  });
  for (const [why, change] of WITHHELD) it(`${why}: no area, no share, no new start, and the running one is swept`, async () => {
    const store = visible(); change(store);
    const card = (await cardFor(store))!;
    assert.deepEqual([card.statusLabel, card.areaLabel, card.liveShareActive, card.safeReturnActive, card.updatedAt, card.freshnessClass], ["not_shared", null, false, false, null, "OFFLINE"]);
    assert.deepEqual(await getActiveLiveShares(store.client, TRIP, BOB), []);
    assert.equal((await getActiveLiveShares(store.client, TRIP, ALICE)).length, 1, "their own stays in their own list, so that they can stop it");
    const answer = await start(store);
    assert.equal(answer.ok, false);
    assert.ok(["conflict", "forbidden"].includes(answer.code!), answer.code);
    assert.deepEqual(running(store).map((row) => row.id), ["s-1"], "the refused start ends nothing");
    assert.equal(await endStrandedShares(store.client), 1);
    assert.deepEqual(running(store), []);
  });

  // Of the evening after the last day: over in the trip's zone, whether that is ahead of the reader or behind.
  for (const [zone, end] of [["Pacific/Kiritimati", 1], ["Pacific/Pago_Pago", 2], [null, 3]] as const) it(`the last day is over (${zone ?? "no zone"}): the share and the Safe Return run on, and a new share can start`, async () => {
    const store = visible();
    Object.assign(store.tables.trips![0]!, { timezone: zone, end_date: ago(end * 24 * HOUR).slice(0, 10) });
    assert.equal(tripHasEnded(store.tables.trips![0]! as any), true, "control: for everything else this trip has ended");
    const card = (await cardFor(store))!;
    assert.deepEqual([card.liveShareActive, card.areaLabel, card.safeReturnActive], [true, "IT Park, Cebu City", true]);
    assert.equal((await getActiveLiveShares(store.client, TRIP, BOB)).length, 1);
    assert.equal(await endStrandedShares(store.client), 0);
    assert.equal((await start(store)).ok, true);
    assert.equal(running(store).length, 1);
  });

  it("an account state that cannot be read refuses the map: not 'nobody shares, and nobody has a Safe Return'", async () => {
    const store = visible(); let reads = 0;
    store.fails = (q) => q.table === "profiles" && ++reads > 1; // the names were read, the state was not
    await assert.rejects(getCrewMap(store.client, TRIP, BOB), (err: any) => err instanceof CrewMapUnavailableError && err.status === 503 && err.table === "profiles");
    assert.ok(reads > 1);
  });

  it("a block list that cannot be read refuses the map too: not 'nobody is here'", async () => {
    const store = visible();
    store.fails = (q) => q.table === "blocks";
    await assert.rejects(getCrewMap(store.client, TRIP, BOB), (err: any) => err instanceof CrewMapUnavailableError && err.status === 503 && err.table === "blocks");
    const answer = await ask(store, "GET", "map", undefined, "bob");
    assert.deepEqual([answer.status, answer.body.error, answer.body.members], [503, "degraded_unavailable", undefined], JSON.stringify(answer.body));
  });

  it("the end of a trip also ends a start that is on its way", async () => {
    const store = world(), held = hold(store, (q) => q.table === SESSIONS && q.op === "update" && q.row.status === "active");
    const starting = start(store);
    await held.reached;
    store.tables.trips![0]!.status = "cancelled";
    assert.equal(await endLiveShares(store.client, { tripId: TRIP }, "trip_cancelled"), true);
    held.release();
    assert.equal((await starting).ok, false);
    assert.deepEqual(running(store), []);
  });

  it("an edit ends the shares only when it stored an end, and a failure is no error for the route", async () => {
    for (const [status, left] of [["active", 1], [undefined, 1], ["completed", 0], ["cancelled", 0], ["archived", 0]] as const) {
      const store = world({ [SESSIONS]: [share()] });
      await endSharesIfOver(store.client, TRIP, status);
      assert.equal(running(store).length, left, String(status));
    }
    assert.equal(await endLiveShares({ from() { throw new Error("down"); } } as any, { userId: ALICE }, "x"), false);
  });

  it("only a stored end, or no trip, is an end", () => {
    assert.deepEqual(["cancelled", "archived", "completed", "active", "planning", "draft", null].map((status) => crewSharingIsOver({ status })), [true, true, true, false, false, false, false]);
    assert.equal(crewSharingIsOver(null), true);
  });
});

describe("a share does not outlive the place on the trip", () => {
  it("somebody removed while their start is on its way does not share", async () => {
    for (const at of [(q: Query) => q.table === SESSIONS && q.op === "insert", (q: Query) => q.table === EVENTS && q.op === "select", (q: Query) => q.table === SESSIONS && q.op === "update" && q.row.status === "active"]) {
      const store = world(), held = hold(store, at);
      const starting = start(store);
      await held.reached;
      store.tables.trip_members = store.tables.trip_members!.filter((row) => row.user_id !== ALICE);
      assert.equal((await stopLiveShare(store.client, TRIP, ALICE)).ok, true);
      held.release();
      assert.equal((await starting).ok, false);
      assert.deepEqual(running(store), []);
    }
  });

  it("a share left from before a removal does not come back with an invitation, and is swept", async () => {
    const store = world({ [SESSIONS]: [share()] });
    Object.assign(store.tables.trip_members![0]!, { role: "invited", status: "invited" });
    const card = (await cardFor(store))!;
    assert.deepEqual([card.liveShareActive, card.areaLabel], [false, null]);
    assert.equal(await endStrandedShares(store.client), 1);
    Object.assign(store.tables.trip_members![0]!, { role: "member", status: "accepted" });
    assert.equal((await cardFor(store))!.liveShareActive, false);
  });

  it("the running job makes that second try", async () => {
    const store = world({ [SESSIONS]: [share(), share({ id: "bobs", user_id: BOB })] });
    store.tables.trip_members!.shift();
    await tickOnce({ client: store.client });
    assert.deepEqual(running(store).map((row) => row.id), ["bobs"]);
  });

  it("the sweep leaves the shares of members alone, and those of whom it could not read", async () => {
    const store = world({ [SESSIONS]: [share(), share({ id: "owners", user_id: OWNER })] });
    assert.equal(await endStrandedShares(store.client), 0);
    store.tables.trip_members = []; store.fails = (q) => q.table === "trip_members";
    assert.equal(await endStrandedShares(store.client), 0);
    assert.equal(running(store).length, 2);
  });
});

describe("the list of live shares names only people the viewer may see", () => {
  const names = async (store: CrewStore, viewer: string) => (await getActiveLiveShares(store.client, TRIP, viewer)).map((s) => s.userId);
  it("a member's share, and not after a block in either direction or an ended membership", async () => {
    const world1 = () => world({ [SESSIONS]: [share()] });
    assert.deepEqual(await names(world1(), BOB), [ALICE]);
    const CHANGES: Array<(store: CrewStore) => void> = [
      (store) => store.tables.blocks!.push({ blocker_id: ALICE, blocked_id: BOB }), (store) => store.tables.blocks!.push({ blocker_id: BOB, blocked_id: ALICE }),
      (store) => { store.tables.trip_members!.shift(); }, (store) => { store.tables.trip_members![0]!.status = "removed"; }, (store) => { store.tables.trip_members![0]!.role = "invited"; },
    ];
    for (const change of CHANGES) {
      const store = world1(); change(store);
      assert.deepEqual(await names(store, BOB), [], change.toString());
      assert.deepEqual(await names(store, ALICE), [ALICE], "the sharer's own entry stays");
    }
  });

  it("when it cannot be read who may be shown, the list is refused and not shorter; somebody who only shares themselves is not touched by that", async () => {
    for (const table of ["blocks", "trip_members", "trips", "profiles"]) {
      const store = world({ [SESSIONS]: [share()] }); store.fails = (q) => q.table === table;
      await assert.rejects(names(store, BOB), CrewMapUnavailableError, table);
      assert.deepEqual(await names(store, ALICE), [ALICE], table);
    }
  });

  it("one clock for what still runs and for the seconds left, read after the answer", async (t) => {
    const at = Date.now();
    t.mock.timers.enable({ apis: ["Date"], now: at });
    const store = world({ [SESSIONS]: [share({ expires_at: new Date(at + 10_000).toISOString() }), share({ id: "over", user_id: CAROL, expires_at: new Date(at + 3_000).toISOString() })] });
    store.before = (q) => { if (q.table === SESSIONS) t.mock.timers.setTime(at + 4_000); }; // the database took four seconds
    assert.deepEqual((await getActiveLiveShares(store.client, TRIP, BOB)).map((s) => [s.sessionId, s.secondsRemaining]), [["s-1", 6]]);
  });
});

const switchesOn = (q: Query) => q.table === SESSIONS && q.op === "update" && q.row.status === "active";
const closes = (q: Query) => q.table === SESSIONS && q.op === "update" && q.row.status === "stopped";

describe("a start whose answer is lost says no more than is known", () => {
  /** The write reaches the database, and its answer does not come back. */
  const loseAnswer = (store: CrewStore, of: (q: Query) => boolean) => {
    const { from } = store.client;
    store.client.from = (table: string) => {
      const b = from(table), run = b.then;
      let q: Query = { table, op: "select" };
      for (const op of ["insert", "update"] as const) { const real = b[op]; b[op] = (row: any, o: any) => { q = { table, op, row }; return real(row, o); }; }
      const lost = (answer: any) => (of(q) ? { data: null, error: { message: "socket hang up" } } : answer);
      const { single } = b;
      b.single = () => single().then(lost);
      b.then = (yes: any, no: any) => run((answer: any) => yes(lost(answer)), no);
      return b;
    };
  };

  it("the switch-on landed: the share is closed again, and only then nothing was started", async () => {
    let losing = true;
    const store = world(); loseAnswer(store, (q) => losing && switchesOn(q));
    const answer = await ask(store, "POST", "live-share/start", { duration: "1h", allowedMemberIds: [BOB] });
    assert.deepEqual([answer.status, answer.body.error], [503, "degraded_unavailable"]);
    assert.match(answer.body.message, /nothing was started/);
    assert.deepEqual(running(store), []);
    assert.ok(store.tables[SESSIONS]!.every((row) => row.stopped_at !== null));
    assert.equal((await cardFor(store))!.liveShareActive, false);
    losing = false;
    assert.equal((await start(store)).ok, true, "and the next try works");
  });

  it("when it cannot be closed either, sharing may be on, and Stop ends it", async () => {
    const store = world(); loseAnswer(store, switchesOn);
    let on = false;
    store.fails = (q) => { if (switchesOn(q)) on = true; return on && closes(q); };
    const answer = await ask(store, "POST", "live-share/start", { duration: "1h", allowedMemberIds: [BOB] });
    assert.deepEqual([answer.status, answer.body.error, answer.body.message], [503, "degraded_unavailable", "We could not confirm this request, so sharing may be on. Press Stop sharing to end it."]);
    assert.equal(running(store).length, 1, "it is on");
    store.fails = () => false;
    assert.equal((await ask(store, "POST", "live-share/stop")).status, 200);
    assert.deepEqual(running(store), []);
  });

  it("the insert landed: its row is closed; when that is not confirmed, the answer does not say that nothing was started", async () => {
    const inserts = (q: Query) => q.table === SESSIONS && q.op === "insert";
    const store = world({ [SESSIONS]: [share()] }); loseAnswer(store, inserts);
    const answer = await ask(store, "POST", "live-share/start", { duration: "1h", allowedMemberIds: [CAROL] });
    assert.deepEqual([answer.status, answer.body.error], [503, "degraded_unavailable"]);
    assert.match(answer.body.message, /nothing was started/);
    assert.deepEqual(store.tables[SESSIONS]!.map((row) => [row.status, row.stopped_at === null]), [["active", true], ["stopped", false]], "the running share is as it was");
    const worse = world(); loseAnswer(worse, inserts); worse.fails = closes;
    assert.match((await start(worse)).error!, /sharing may be on/);
    assert.deepEqual(running(worse), []);
  });

  it("a Stop that came in between keeps its time on the row", async () => {
    const store = world(), held = hold(store, switchesOn);
    const arrivedAt = Date.now(), starting = start(store);
    await held.reached; await later();
    await stopLiveShare(store.client, TRIP, ALICE);
    store.fails = switchesOn;
    held.release();
    assert.equal((await starting).ok, false);
    assert.ok(Date.parse(store.tables[SESSIONS]![0]!.stopped_at) > arrivedAt);
  });
});

describe("a start that is refused leaves the running share as it was", () => {
  const REFUSED: Array<[string, (store: CrewStore) => void]> = [
    ...[EVENTS, SESSIONS, "trips", "trip_members", "profiles"].map((table): [string, (store: CrewStore) => void] => [`${table} cannot be read`, (store) => { store.fails = (q) => q.table === table && q.op === "select"; }]),
    ["the row cannot be written", (store) => { store.fails = (q) => q.table === SESSIONS && q.op === "insert"; }],
    ["the older share cannot be ended", (store) => { store.fails = closes; }],
    ["nobody of the chosen people is on the trip any more", (store) => { store.tables.trip_members = store.tables.trip_members!.filter((row) => row.user_id === ALICE); }],
  ];
  for (const [why, change] of REFUSED) it(why, async () => {
    const before = share(), store = world({ [SESSIONS]: [{ ...before }] }); change(store);
    assert.equal((await start(store, [BOB, CAROL])).ok, false);
    assert.deepEqual(store.tables[SESSIONS]![0], before);
    assert.deepEqual(running(store).map((row) => row.id), ["s-1"]);
  });

  it("the older share ends after every check and directly before the new one goes on", async () => {
    const store = world({ [SESSIONS]: [share()] }), order: string[] = [];
    store.before = (q) => { order.push(closes(q) ? "older ends" : switchesOn(q) ? "on" : `${q.op} ${q.table}`); };
    assert.equal((await start(store)).ok, true);
    const ends = order.indexOf("older ends");
    assert.deepEqual(order.slice(ends), ["older ends", "on", `insert ${EVENTS}`]);
    assert.ok(["trips", "trip_members", "profiles", EVENTS, SESSIONS].every((table) => order.slice(0, ends).includes(`select ${table}`)));
  });

  it("when the switch-on fails after the older share has ended, the answer says so", async () => {
    const store = world({ [SESSIONS]: [share()] }); store.fails = switchesOn;
    const answer = await start(store);
    assert.deepEqual([answer.code, answer.error], ["degraded_unavailable", "We could not check this request, so nothing was started. Your earlier share has ended. Please try again."]);
    assert.deepEqual(running(store), []);

    const worse = world({ [SESSIONS]: [share()] });
    let on = false;
    worse.fails = (q) => { on ||= switchesOn(q); return switchesOn(q) || (on && closes(q)); };
    assert.equal((await start(worse)).error, "We could not confirm this request, so sharing may be on. Your earlier share has ended. Press Stop sharing to end it.");
  });

  it("when it is not known whether the older share has ended, the answer says that; nothing new is on", async () => {
    const store = world({ [SESSIONS]: [share()] });
    let ending = 0;
    store.fails = (q) => closes(q) && ++ending === 1;
    const answer = await start(store, [CAROL]);
    assert.equal(answer.error, "We could not check this request, so nothing was started. Your earlier share may have ended. Please try again.");
    assert.deepEqual(running(store).map((row) => row.id), ["s-1"]);
  });

  it("when the time is over after the older share has ended, the answer says that it has", async () => {
    const store = world({ [SESSIONS]: [share()] });
    let ended = false;
    store.before = (q) => { if (closes(q)) ended = true; };
    const answer = await startLiveShare(store.client, { tripId: TRIP, userId: ALICE, duration: "1h", allowedMemberIds: [BOB] }, () => !ended);
    assert.deepEqual([answer.ok, answer.error], [false, "This took too long, so nothing was started. Your earlier share has ended. Please try again."]);
    assert.deepEqual(running(store), []);
  });

  it("an older share ends however many requests came after it", async () => {
    const store = world({ [SESSIONS]: [...Array.from({ length: 60 }, (_, i) => share({ id: `refused-${i}`, status: "stopped", stopped_at: ago(30_000) })), share({ allowed_member_ids: [BOB, CAROL] })] });
    assert.equal((await start(store)).ok, true);
    assert.deepEqual(running(store).map((row) => row.allowed_member_ids), [[BOB]]);
  });
});

describe("somebody who is removed while a share with them is on its way does not receive it", () => {
  const remove = async (store: CrewStore, id: string) => {
    store.tables.trip_members = store.tables.trip_members!.filter((row) => row.user_id !== id);
    await revokeAccessForMember(store.client, TRIP, id);
  };
  const PLACES: Array<[string, (q: Query) => boolean]> = [
    ["at its insert", (q) => q.table === SESSIONS && q.op === "insert"],
    ["while it is checked", (q) => q.table === EVENTS && q.op === "select"],
    ["when the older share ends", closes],
    ["when it is switched on", switchesOn],
  ];
  for (const [where, at] of PLACES) it(`the start is held ${where}`, async () => {
    const store = world(), held = hold(store, at), starting = start(store, [BOB, CAROL]);
    await held.reached;
    await remove(store, BOB);
    held.release();
    assert.equal((await starting).ok, true);
    assert.deepEqual(running(store).map((row) => row.allowed_member_ids), [[CAROL]]);
    store.tables.trip_members!.push({ trip_id: TRIP, user_id: BOB, role: "member", status: "accepted" });
    assert.equal((await cardFor(store, BOB))!.liveShareActive, false, "also not after coming back");
    assert.equal((await cardFor(store, CAROL))!.liveShareActive, true);
  });

  it("a second removal while the list is corrected is not turned back", async () => {
    const store = world(), held = hold(store, (q) => q.table === SESSIONS && q.op === "update" && !!q.row.allowed_member_ids);
    store.tables.trip_members!.push({ trip_id: TRIP, user_id: "dan", role: "member", status: "accepted" });
    const starting = start(store, [BOB, CAROL, "dan"]);
    store.tables.trip_members = store.tables.trip_members!.filter((row) => row.user_id !== BOB);
    await held.reached;
    store.tables.trip_members = store.tables.trip_members!.filter((row) => row.user_id !== CAROL);
    held.release();
    assert.equal((await starting).ok, true);
    assert.deepEqual(running(store).map((row) => row.allowed_member_ids), [["dan"]]);
  });

  it("somebody who is only invited receives no share, although they are named on it", async () => {
    for (const seat of [{ role: "invited", status: "invited" }, { role: "member", status: "invited" }]) {
      const store = world({ [SESSIONS]: [share()] });
      assert.equal((await cardFor(store))!.liveShareActive, true);
      Object.assign(store.tables.trip_members![1]!, seat);
      const card = (await cardFor(store))!;
      assert.deepEqual([card.liveShareActive, card.areaLabel], [false, null]);
    }
  });
});

describe("a removal takes the person off every share, whatever else writes the list", () => {
  const names = (q: Query) => q.table === SESSIONS && q.op === "update" && !!q.row.allowed_member_ids;
  const wide = () => world({ [SESSIONS]: [share({ allowed_member_ids: [BOB, CAROL, "dan"] })] });
  const recorded = (store: CrewStore, type: string) => store.tables[EVENTS]!.filter((e) => e.event_type === type);

  it("two at the same time: neither puts the other back", async () => {
    const store = wide();
    assert.deepEqual(await Promise.all([revokeAccessForMember(store.client, TRIP, CAROL), revokeAccessForMember(store.client, TRIP, "dan")]), [{ endedSessionIds: [] }, { endedSessionIds: [] }]);
    assert.deepEqual(running(store).map((row) => row.allowed_member_ids), [[BOB]]);
    assert.deepEqual(recorded(store, "access_revoked").map((e) => e.user_id).sort(), [CAROL, "dan"]);
  });

  it("one that was read before the other and is written after it is finished", async () => {
    const store = wide(), held = hold(store, names), slow = revokeAccessForMember(store.client, TRIP, CAROL);
    await held.reached;
    await revokeAccessForMember(store.client, TRIP, "dan");
    held.release(); await slow;
    assert.deepEqual(running(store).map((row) => row.allowed_member_ids), [[BOB]]);
  });

  it("somebody else writes the name back: it is taken off again before the removal is recorded", async () => {
    const store = wide(); let back = 2;
    store.before = (q) => { if (q.table === EVENTS) assert.ok(!running(store)[0]!.allowed_member_ids.includes(CAROL), "recorded too early"); if (names(q) && back-- > 0) store.tables[SESSIONS]![0]!.allowed_member_ids = [CAROL, "dan", `new-${back}`]; };
    assert.deepEqual(await revokeAccessForMember(store.client, TRIP, CAROL), { endedSessionIds: [] });
    assert.deepEqual(running(store).map((row) => row.allowed_member_ids), [["dan", "new-0"]]);
  });

  it("a write that fails once is made again", async () => {
    const store = wide(); let failures = 1;
    store.fails = (q) => names(q) && failures-- > 0;
    assert.deepEqual(await revokeAccessForMember(store.client, TRIP, CAROL), { endedSessionIds: [] });
    assert.deepEqual(running(store).map((row) => row.allowed_member_ids), [[BOB, "dan"]]);
  });

  it("when the name cannot be taken off, that share ends, and nobody else's; the answer and the record say so", async () => {
    const store = world({ [SESSIONS]: [share({ allowed_member_ids: [BOB, CAROL] }), share({ id: "on-its-way", user_id: "dan", status: "stopped", allowed_member_ids: [CAROL] }), share({ id: "owners", user_id: OWNER })] });
    let tries = 0;
    store.fails = (q) => names(q) && ++tries > 0;
    assert.deepEqual(await revokeAccessForMember(store.client, TRIP, CAROL), { endedSessionIds: ["s-1", "on-its-way"] });
    assert.equal(tries, 6, "a few times at most");
    assert.deepEqual(running(store).map((row) => row.id), ["owners"]);
    assert.ok(store.tables[SESSIONS]!.slice(0, 2).every((row) => row.stopped_at), "a start on its way cannot go on any more");
    assert.deepEqual(recorded(store, "live_share_stopped").map((e) => [e.user_id, e.metadata.reason]), [[ALICE, "removed_member_could_not_be_taken_off"], ["dan", "removed_member_could_not_be_taken_off"]]);
    assert.deepEqual(recorded(store, "access_revoked").map((e) => [e.user_id, e.metadata.endedSessionIds]), [[CAROL, ["s-1", "on-its-way"]]]);
  });

  it("when it cannot be ended either, the removal is not recorded as done", async () => {
    const store = wide(); store.fails = (q) => q.table === SESSIONS && q.op === "update";
    await assert.rejects(revokeAccessForMember(store.client, TRIP, CAROL), /1 live-share session\(s\) still grant access/);
    assert.deepEqual(recorded(store, "access_revoked").map((e) => [e.user_id, e.metadata.failed, e.metadata.failedSessionIds]), [[CAROL, true, ["s-1"]]]);
  });
});

describe("a share on which nobody is left ends, and its sharer is told", () => {
  const notices = (store: CrewStore) => (store.tables.notifications ?? []).map((n) => [n.user_id, n.event_type, n.source_id]);
  const one = [[ALICE, "trip.live_share_ended", "s-1"]];
  const reasons = (store: CrewStore) => store.tables[EVENTS]!.filter((e) => e.event_type === "live_share_stopped").map((e) => [e.user_id, e.metadata.reason]);

  it("when the last person on it is removed", async () => {
    const store = world({ [SESSIONS]: [share(), share({ id: "owners", user_id: OWNER, allowed_member_ids: [BOB, CAROL] })] });
    assert.deepEqual(await revokeAccessForMember(store.client, TRIP, BOB), { endedSessionIds: ["s-1"] });
    assert.deepEqual(running(store).map((row) => [row.id, row.allowed_member_ids]), [["owners", [CAROL]]]);
    assert.ok(store.tables[SESSIONS]![0]!.stopped_at);
    assert.deepEqual(reasons(store), [[ALICE, "nobody_left"]]);
    assert.deepEqual(notices(store), one);
    assert.match(store.tables.notifications![0]!.body, /^Nobody you chose is on your trip any more/);
    await revokeAccessForMember(store.client, TRIP, BOB);
    assert.deepEqual(notices(store), one, "a repeated removal tells nobody again");
  });
  it("not while somebody is left on it", async () => {
    const store = world({ [SESSIONS]: [share({ allowed_member_ids: [BOB, CAROL] })] });
    assert.deepEqual(await revokeAccessForMember(store.client, TRIP, CAROL), { endedSessionIds: [] });
    assert.equal(running(store).length, 1);
    assert.deepEqual(notices(store), []);
  });
  it("a start on its way to that person alone does not go on, and nothing is said: it never ran", async () => {
    const store = world({ [SESSIONS]: [share({ status: "stopped" })] });
    assert.deepEqual(await revokeAccessForMember(store.client, TRIP, BOB), { endedSessionIds: ["s-1"] });
    assert.ok(store.tables[SESSIONS]![0]!.stopped_at);
    assert.deepEqual(notices(store), []);
  });
  it("one that the sharer stopped meanwhile is not reported as ended here", async () => {
    const store = world({ [SESSIONS]: [share()] });
    store.before = (q) => { if (q.table === SESSIONS && q.op === "update") Object.assign(store.tables[SESSIONS]![0]!, { status: "stopped", stopped_at: ago(1) }); };
    assert.deepEqual(await revokeAccessForMember(store.client, TRIP, BOB), { endedSessionIds: [] });
    assert.deepEqual([reasons(store), notices(store)], [[], []]);
  });
  it("when the list could not be changed, the sharer is told that they can share again", async () => {
    const store = world({ [SESSIONS]: [share({ allowed_member_ids: [BOB, CAROL] })] });
    store.fails = (q) => q.table === SESSIONS && q.op === "update" && !!q.row.allowed_member_ids;
    assert.deepEqual(await revokeAccessForMember(store.client, TRIP, CAROL), { endedSessionIds: ["s-1"] });
    assert.deepEqual(notices(store), one);
    assert.match(store.tables.notifications![0]!.body, /You can share again\.$/);
  });
  it("the sweep ends one that names nobody, and tells its sharer; one without a list is left alone", async () => {
    const store = world({ [SESSIONS]: [share({ allowed_member_ids: [] }), share({ id: "owners", user_id: OWNER }), share({ id: "bobs", user_id: BOB, allowed_member_ids: null })] });
    assert.equal(await endStrandedShares(store.client), 1);
    assert.deepEqual(running(store).map((row) => row.id), ["owners", "bobs"]);
    assert.deepEqual([reasons(store), notices(store)], [[[ALICE, "nobody_left"]], one]);
    assert.equal(await endStrandedShares(store.client), 0);
    assert.deepEqual(notices(store), one);
  });
  it("the sweep tells somebody who was still sharing although they may not", async () => {
    const store = world({ [SESSIONS]: [share()], trip_members: [BOB].map((user_id) => ({ trip_id: TRIP, user_id, role: "member", status: "accepted" })) });
    assert.equal(await endStrandedShares(store.client), 1);
    assert.deepEqual([reasons(store), notices(store)], [[[ALICE, "not_in_standing"]], one]);
  });
  it("notices that cannot be stored change nothing about the ending", async () => {
    const store = world({ [SESSIONS]: [share()] });
    store.fails = (q) => ["notifications", "trips"].includes(q.table);
    assert.deepEqual(await revokeAccessForMember(store.client, TRIP, BOB), { endedSessionIds: ["s-1"] });
    assert.equal(running(store).length, 0);
  });
});

describe("a Stop that was held up ends a newer share too, and then its sharer is told", () => {
  const notices = (store: CrewStore) => (store.tables.notifications ?? []).map((n) => [n.user_id, n.source_id, n.body]);
  const TOLD = "A Stop that you pressed earlier arrived late and ended your location share with the crew of your trip. You can share again.";
  it("a share that was confirmed on another phone", async () => {
    const store = world({ [SESSIONS]: [share()] }), pressed = Date.now() - 5_000, on = await start(store);
    assert.equal(on.ok, true);
    assert.deepEqual(await stopLiveShare(store.client, TRIP, ALICE, pressed), { ok: true, revokedEstimates: 0 });
    assert.deepEqual(running(store), []);
    assert.deepEqual(notices(store), [[ALICE, on.sessionId, TOLD]]);
  });
  it("also when the Stop found nothing at first", async () => {
    const store = world(), pressed = Date.now() - 5_000, held = hold(store, (q) => q.table === EVENTS && q.op === "insert" && q.row.metadata?.nothingRunning);
    const stopping = stopLiveShare(store.client, TRIP, ALICE, pressed);
    await held.reached;
    const on = await start(store);
    assert.equal(on.ok, true);
    held.release();
    assert.equal((await stopping).ok, true);
    assert.deepEqual([running(store), notices(store)], [[], [[ALICE, on.sessionId, TOLD]]]);
  });
  it("a start that is still on its way is answered itself, and the ordinary Stop tells nobody", async () => {
    const store = world(), held = hold(store, (q) => q.table === SESSIONS && q.op === "update" && q.row.status === "active"), pressed = Date.now() - 5_000;
    const starting = start(store);
    await held.reached;
    assert.equal((await stopLiveShare(store.client, TRIP, ALICE, pressed)).ok, true);
    held.release();
    assert.equal((await starting).ok, false);
    assert.deepEqual(notices(store), []);
    const plain = world();
    assert.equal((await start(plain, [BOB], Date.now() - 50)).ok, true);
    assert.equal((await stopLiveShare(plain.client, TRIP, ALICE)).ok, true);
    assert.deepEqual([running(plain), notices(plain)], [[], []]);
  });
  it("when it cannot be read whether it was confirmed, they are told", async () => {
    const store = world(), pressed = Date.now() - 5_000, on = await start(store);
    store.fails = (q) => q.table === EVENTS && q.op === "select";
    assert.equal((await stopLiveShare(store.client, TRIP, ALICE, pressed)).ok, true);
    assert.deepEqual(notices(store).map((n) => n[1]), [on.sessionId]);
  });
});

describe("a name that a removal could not take off a share", () => {
  const seat = (user_id: string, over: object = {}) => ({ trip_id: TRIP, user_id, role: "member", status: "accepted", ...over });
  const lists = (store: CrewStore) => store.tables[SESSIONS]!.map((row) => row.allowed_member_ids);
  it("is taken off by the sweep, so that a new seat does not bring the old share back", async () => {
    for (const gone of [[], [seat(BOB, { status: "removed" })], [seat(BOB, { role: "invited", status: "invited" })]]) {
      const store = world({ [SESSIONS]: [share({ allowed_member_ids: [BOB, CAROL, OWNER] })], trip_members: [seat(ALICE), seat(CAROL), ...gone] });
      store.fails = (q) => q.table === SESSIONS;
      await assert.rejects(revokeAccessForMember(store.client, TRIP, BOB));
      store.fails = () => false;
      assert.equal(await endStrandedShares(store.client), 0);
      assert.deepEqual([lists(store), running(store).length], [[[CAROL, OWNER]], 1], "the others stay, the owner without a seat of their own too");
      store.tables.trip_members = [seat(ALICE), seat(BOB), seat(CAROL)];
      assert.equal((await cardFor(store))!.liveShareActive, false);
      assert.equal((await cardFor(store, CAROL))!.liveShareActive, true);
    }
  });
  it("a share on which nobody is left then ends, and its sharer is told", async () => {
    const store = world({ [SESSIONS]: [share()], trip_members: [seat(ALICE)] });
    assert.equal(await endStrandedShares(store.client), 1);
    assert.deepEqual([running(store), (store.tables.notifications ?? []).map((n) => [n.user_id, n.source_id])], [[], [[ALICE, "s-1"]]]);
  });
  it("who is on the trip is not touched, and nobody when the seats cannot be read", async () => {
    const whole = world({ [SESSIONS]: [share({ allowed_member_ids: [BOB, CAROL] })] });
    assert.equal(await endStrandedShares(whole.client), 0);
    for (const way of ["fails", "silent"] as const) for (const table of ["trips", "trip_members"]) {
      const store = world({ [SESSIONS]: [share()], trip_members: [seat(ALICE)] }); let reads = 0;
      store[way] = (q) => q.table === table && ++reads === 2; // the first one is about the sharer
      await endStrandedShares(store.client);
      assert.deepEqual([lists(store), running(store).length, reads], [[[BOB]], 1, 2], `${way} ${table}`);
    }
    assert.deepEqual([lists(whole), whole.tables[EVENTS]!.length], [[[BOB, CAROL]], 0]);
  });
});

describe("a start that was surely not made says so", () => {
  const START = { duration: "1h", allowedMemberIds: [BOB] };
  const FAILS: Array<[string, (q: Query) => boolean]> = [
    ["the place on the trip", (q) => q.table === "trip_members"], ["the restrictions", (q) => q.table === "trust_restrictions"],
    ["the row", (q) => q.table === SESSIONS && q.op === "insert"], ["the earlier Stops", (q) => q.table === EVENTS && q.op === "select"],
    ["the switch", (q) => q.table === SESSIONS && q.op === "update" && q.row.status === "active"],
  ];
  for (const [what, fails] of FAILS) it(`when ${what} did not answer`, async () => {
    const store = world(); store.fails = fails;
    const { status, body } = await ask(store, "POST", "live-share/start", START);
    assert.deepEqual([status, body.error, body.reason], [503, "degraded_unavailable", "not_started"], JSON.stringify(body));
    assert.deepEqual([running(store), store.tables[SESSIONS]!.filter((row) => row.stopped_at === null)], [[], []]);
  });
  it("but not when its row could not be closed", async () => {
    const store = world(); store.fails = (q) => q.table === SESSIONS && q.op === "update";
    const { status, body } = await ask(store, "POST", "live-share/start", START);
    assert.deepEqual([status, body.reason], [503, undefined]);
    assert.match(body.message, /sharing may be on/);
  });
});

it("an arrival without a position says nothing about the age of one, for apps that would write 'Offline'", async () => {
  const arrived = { plan_checkins: [{ user_id: ALICE, trip_id: TRIP, geofence_id: "p", status: "arrived", checked_in_at: ago(60_000), updated_at: ago(60_000) }], plan_geofences: [{ id: "p", trip_id: TRIP, plan_item_id: null, check_in_window_start: null }] };
  const said = async (default_visibility: string, over: Record<string, any[]>) => {
    const { body } = await ask(world({ [PREFS]: [{ trip_id: TRIP, user_id: ALICE, default_visibility, share_arrival_status: true, share_safe_return_status: true }], ...over }), "GET", "map", undefined, "bob");
    const card = body.members.find((m: any) => m.userId === ALICE);
    return [card.statusLabel, card.freshnessClass];
  };
  assert.deepEqual(await said("arrived_only", arrived), ["arrived", undefined]);
  assert.deepEqual(await said("arrived_only", { safe_return_sessions: [{ user_id: ALICE, trip_id: TRIP, status: "active" }] }), ["safe_return_active", undefined]);
  assert.deepEqual(await said("neighborhood", arrived), ["arrived", "LIVE"]);
  assert.deepEqual([await said("arrived_only", {}), await said("hidden", {})], [["not_shared", "OFFLINE"], ["not_shared", "OFFLINE"]], "nobody can tell the two settings apart");
});
