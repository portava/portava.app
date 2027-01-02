/**
 * "Pause sharing", location mode Off and the switch for location sharing hold for the trip crew too: whoever
 * chose one of them looks to the crew like somebody who shares nothing, through every door that hands out the crew's
 * positions, a live share that runs only rests, and the person themself is told what holds.
 *
 * Run: node --import tsx/esm --test src/test/tripCrewSharingPaused.test.ts
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { globalErrorHandler } from "../lib/errorEnvelope.js";
import { _setTestClient } from "../lib/http.js";
import { processExpiredSessions } from "../lib/safeReturnScheduler.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import crewRouter from "../routes/tripCrewLocation.js";
import presenceRouter from "../routes/tripPresence.js";
import settingsRouter from "../routes/locationPreferences.js";
import tripProjectionsRouter from "../server/trips/readRoutes/tripProjections.js";
import { toolGetCrewState } from "../compass/CompassTools.js";
import { readCrewPresenceForPulse } from "../domain/trips/projections/TripPulseCrewPresence.js";
import { readCrewPresenceLayer } from "../domain/trips/projections/TripMapCrewPresence.js";
import { startLiveShare, sweepExpiredLiveShares } from "../domain/trips/services/TripCrewLiveShareService.js";
import { CrewMapUnavailableError, getCrewMap } from "../domain/trips/services/TripCrewLocationService.js";
import { endStrandedShares } from "../domain/trips/services/TripCrewSharingStanding.js";
import { presenceFusion } from "../presence/fusion/store.js";
import { NotificationPrivacyGuard } from "../services/notifications/NotificationPrivacyGuard.js";
import { crewStore, gate, type CrewStore, type Query } from "./helpers/crewStore.js";
import { AREA, RECIPIENT, SESSION, SHARER, ShareApp, T0, clock, iso, seed, session } from "./helpers/safeReturnShareHarness.js";

const TRIP = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222";
const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", OWNER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const SESSIONS = "trip_crew_location_sessions", PREFS = "trip_crew_location_preferences", SETTINGS = "location_preferences", MASTER = "user_privacy_settings";
const MIN = 60_000, HOUR = 60 * MIN, at = (ms: number) => new Date(Date.now() + ms).toISOString();
const PAUSED_TEXT = "Your location sharing is paused in Settings, so nothing can be shared.";

/** The three ways to hide, each as the row that stands for it. */
const HIDDEN: Array<[string, Record<string, any[]>]> = [
  ["sharing is paused", { [SETTINGS]: [{ user_id: ALICE, location_mode: "nearby", sharing_paused: true }] }],
  ["the location mode is Off", { [SETTINGS]: [{ user_id: ALICE, location_mode: "off", sharing_paused: false }] }],
  ["location sharing is switched off", { [MASTER]: [{ user_id: ALICE, allow_location_sharing: false }] }],
];
const ALLOWED: Array<[string, Record<string, any[]>]> = [
  ["no choice was ever made", {}],
  ["sharing is on", { [SETTINGS]: [{ user_id: ALICE, location_mode: "nearby", sharing_paused: false }], [MASTER]: [{ user_id: ALICE, allow_location_sharing: true }] }],
];
const share = (over: object = {}) => ({ id: "s-1", trip_id: TRIP, user_id: ALICE, status: "active", visibility_level: "neighborhood", allowed_member_ids: [BOB], expires_at: at(HOUR), started_at: at(-MIN), created_at: at(-MIN), stopped_at: null, purpose: "live_session_sharing", ...over });
const wants = (over: object = {}) => ({ trip_id: TRIP, user_id: ALICE, default_visibility: "neighborhood", ghost_mode_enabled: false, share_arrival_status: true, share_safe_return_status: true, updated_at: at(-HOUR), ...over });
const checkIn = { user_id: ALICE, trip_id: TRIP, geofence_id: "point-1", status: "arrived", checked_in_at: at(-HOUR), updated_at: at(-HOUR), override_by: null };

function world(over: Record<string, any[]> = {}): CrewStore {
  return crewStore({
    feature_flags: ["trip_crew_map_enabled", "trip_crew_live_share_enabled", "trip_crew_ghost_mode_enabled", "safe_return_enabled"].map((flag) => ({ flag, enabled: true })),
    trips: [TRIP, OTHER].map((id) => ({ id, owner_id: OWNER, status: "active", end_date: null, timezone: null, title: id === TRIP ? "Cebu" : "Bohol" })),
    trip_members: [TRIP, OTHER].flatMap((trip_id) => [ALICE, BOB].map((user_id) => ({ trip_id, user_id, role: "member", status: "accepted" }))),
    profiles: [ALICE, BOB, OWNER].map((id) => ({ id, username: id.slice(0, 5), account_status: "active", user_account_states: [] })),
    user_location_state: [{ user_id: ALICE, city: "Cebu City", district: "IT Park", country: "PH", updated_at: at(-MIN), last_known_at: at(-MIN), source: "gps", accuracy_meters: 10 }, { user_id: BOB, lat: 10.3, lng: 123.9 }],
    plan_geofences: [{ id: "point-1", trip_id: TRIP, plan_item_id: null, check_in_window_start: null }],
    [PREFS]: [wants()], ...over,
  }, { alice: ALICE, bob: BOB });
}
const cardFor = async (store: CrewStore) => (await getCrewMap(store.client, TRIP, BOB)).members.find((m) => m.userId === ALICE)!;
const set = (store: CrewStore, row: object | null) => { store.tables[SETTINGS] = row ? [{ user_id: ALICE, location_mode: "nearby", sharing_paused: false, ...row }] : []; };
const running = (store: CrewStore) => store.tables[SESSIONS]!.filter((row) => row.status === "active").map((row) => row.id);

let server: http.Server, base = "";
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use("/api", crewRouter, presenceRouter, settingsRouter, tripProjectionsRouter);
  app.use(globalErrorHandler as express.ErrorRequestHandler);
  await new Promise<void>((ok) => { server = app.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${(server.address() as any).port}/api`; ok(); }); });
});
after(() => new Promise<void>((ok) => server.close(() => ok())));
async function ask(store: CrewStore, who: "alice" | "bob", method: string, path: string, body?: object): Promise<{ status: number; body: any }> {
  _setTestClient(store.client, true); _setTestServiceClient(store.client);
  const res = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: `Bearer ${who}` }, body: body && JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const crew = `/trips/${TRIP}/crew`, START = { duration: "1h", allowedMemberIds: [BOB] };

describe("the crew map", () => {
  /** What Alice chose for this trip, or runs there: each would show something, and each would show it differently. */
  const CHOICES: Array<[string, Record<string, any[]>, string]> = [
    ["the crew may see the neighborhood", {}, "neighborhood"],
    ["a live share runs", { [SESSIONS]: [share()] }, "live_sharing_active"],
    ["a live share runs, and the crew sees nothing else", { [PREFS]: [wants({ default_visibility: "hidden" })], [SESSIONS]: [share()] }, "live_sharing_active"],
    ["'Arrived only' after an own check-in", { [PREFS]: [wants({ default_visibility: "arrived_only" })], plan_checkins: [checkIn] }, "arrived"],
    ["a Safe Return that is shared with the crew", { safe_return_sessions: [{ id: "r", user_id: ALICE, trip_id: TRIP, status: "active" }] }, "safe_return_active"],
  ];
  for (const [choice, rows, label] of CHOICES) {
    for (const [why, how] of ALLOWED) it(`${choice}, ${why}: shown as before`, async () => {
      assert.equal((await cardFor(world({ ...rows, ...how }))).statusLabel, label);
    });
    for (const [why, how] of HIDDEN) it(`${choice}, but ${why}: the card of somebody who shares nothing, to the last field`, async () => {
      const card = await cardFor(world({ ...rows, ...how }));
      const hidden = await cardFor(world({ [PREFS]: [wants({ default_visibility: "hidden", share_safe_return_status: false })] }));
      assert.equal(card.statusLabel, "not_shared");
      assert.deepEqual(card, hidden);
      assert.doesNotMatch(JSON.stringify(card), /IT Park|Cebu|pause/i);
    });
    for (const table of [SETTINGS, MASTER]) it(`${choice}, and ${table} cannot be read: nobody is shown, and it says so`, async () => {
      for (const way of ["fails", "silent"] as const) {
        const store = world({ ...rows });
        store[way] = (q: Query) => q.table === table;
        await assert.rejects(getCrewMap(store.client, TRIP, BOB), (err: any) => err instanceof CrewMapUnavailableError && err.code === "degraded_unavailable", way);
        const answer = await ask(store, "bob", "GET", `${crew}/map`);
        assert.deepEqual([answer.status, answer.body.error, answer.body.retryable], [503, "degraded_unavailable", true]);
        assert.doesNotMatch(JSON.stringify(answer.body), /IT Park|Cebu/);
      }
    });
  }

  it("Ghost Mode shows the same card before the pause, during it and after it", async () => {
    const store = world({ [PREFS]: [wants({ ghost_mode_enabled: true })], [SESSIONS]: [share()] }), before = await cardFor(store);
    assert.equal(before.statusLabel, "location_hidden");
    set(store, { sharing_paused: true });
    assert.deepEqual(await cardFor(store), before);
  });

  it("a pause concerns one person: somebody else stays as they are", async () => {
    const store = world({ [SETTINGS]: [{ user_id: BOB, location_mode: "off", sharing_paused: true }] });
    assert.equal((await cardFor(store)).statusLabel, "neighborhood", "and Bob, who paused, still sees Alice");
  });
});

describe("a live share that runs while its owner is paused", () => {
  it("it rests, and shows again afterwards until the end that was told; the end does not move", async () => {
    const end = at(HOUR), store = world({ [SESSIONS]: [share({ expires_at: end })] });
    const seen = async () => ({ card: (await cardFor(store)).liveShareExpiresAt, list: (await ask(store, "bob", "GET", `${crew}/live-shares`)).body.liveShares.map((s: any) => s.expiresAt) });
    assert.deepEqual(await seen(), { card: end, list: [end] });
    for (const hidden of [{ sharing_paused: true }, { location_mode: "off" }]) {
      set(store, hidden);
      assert.deepEqual(await seen(), { card: null, list: [] });
      assert.equal(await endStrandedShares(store.client), 0, "nor does the sweep end it");
      set(store, null);
      assert.deepEqual(await seen(), { card: end, list: [end] });
    }
  });

  it("it ends at its time, although the pause is still on", async () => {
    const store = world({ [SESSIONS]: [share({ expires_at: at(-1) })], [SETTINGS]: [{ user_id: ALICE, sharing_paused: true }] });
    assert.deepEqual((await ask(store, "alice", "GET", `${crew}/live-shares`)).body.liveShares, []);
    assert.equal(await sweepExpiredLiveShares(store.client), 1);
    set(store, null);
    assert.equal((await cardFor(store)).liveShareActive, false);
  });

  for (const [why, how] of HIDDEN) it(`Stop ends it while ${why}, and nothing comes back`, async () => {
    const store = world({ [SESSIONS]: [share()], ...how });
    const stop = await ask(store, "alice", "POST", `${crew}/live-share/stop`);
    assert.deepEqual([stop.status, stop.body], [200, { ok: true }]);
    assert.deepEqual(running(store), []);
    store.tables[SETTINGS] = []; store.tables[MASTER] = [];
    assert.equal((await cardFor(store)).liveShareActive, false);
  });

  it("the person keeps their own share in view, to stop it, and is told whether it is hidden", async () => {
    for (const [, how] of HIDDEN) {
      const { body } = await ask(world({ [SESSIONS]: [share()], ...how }), "alice", "GET", `${crew}/live-shares`);
      assert.deepEqual([body.liveShares.length, body.liveShares[0].allowedMemberIds, body.sharingPaused], [1, [BOB], true]);
    }
    assert.equal((await ask(world({ [SESSIONS]: [share()] }), "alice", "GET", `${crew}/live-shares`)).body.sharingPaused, false);
    const unread = world({ [SESSIONS]: [share()] }); unread.fails = (q) => q.table === SETTINGS;
    const { status, body } = await ask(unread, "alice", "GET", `${crew}/live-shares`);
    assert.deepEqual([status, body.liveShares.length, body.sharingPaused], [200, 1, null], "not 'false': it could not be checked");
  });

  it("nobody else is told that somebody paused", async () => {
    const { body } = await ask(world({ [SESSIONS]: [share()], ...HIDDEN[0]![1] }), "bob", "GET", `${crew}/live-shares`);
    assert.deepEqual([body.liveShares, body.sharingPaused], [[], false], "the field is about the reader");
  });

  it("when it cannot be read, the shares of others are not listed as none", async () => {
    for (const way of ["fails", "silent"] as const) for (const table of [SETTINGS, MASTER]) {
      const store = world({ [SESSIONS]: [share()] }); store[way] = (q) => q.table === table;
      const { status, body } = await ask(store, "bob", "GET", `${crew}/live-shares`);
      assert.deepEqual([status, body.error, body.liveShares], [503, "degraded_unavailable", undefined], `${way} ${table}`);
    }
  });
});

describe("a new live share", () => {
  for (const [why, how] of HIDDEN) it(`is refused while ${why}, in the words of the layover route, and leaves the running share alone`, async () => {
    const store = world({ [SESSIONS]: [share()], ...how });
    const { status, body } = await ask(store, "alice", "POST", `${crew}/live-share/start`, START);
    assert.deepEqual([status, body], [409, { error: "conflict", message: PAUSED_TEXT, reason: "sharing_paused" }]);
    assert.deepEqual(running(store), ["s-1"]);
    assert.deepEqual(store.tables[SESSIONS]!.filter((row) => row.stopped_at === null).map((row) => row.id), ["s-1"], "and nothing is left on its way");
  });

  it("is not started when that cannot be read", async () => {
    for (const way of ["fails", "silent"] as const) for (const table of [SETTINGS, MASTER]) {
      const store = world(); store[way] = (q) => q.table === table;
      const { status, body } = await ask(store, "alice", "POST", `${crew}/live-share/start`, START);
      assert.deepEqual([status, body.error, body.retryable, body.reason], [503, "degraded_unavailable", true, "not_started"], `${way} ${table}`);
      assert.match(body.message, /nothing was started\. Please try again\./);
      assert.deepEqual(running(store), []);
    }
  });

  it("starts as before for somebody who did not pause", async () => {
    for (const [, how] of ALLOWED) assert.equal((await ask(world(how), "alice", "POST", `${crew}/live-share/start`, START)).status, 201);
  });

  for (const [when, held] of [
    ["before the last check", (q: Query) => q.table === SESSIONS && q.op === "insert"],
    ["after the last check", (q: Query) => q.table === SESSIONS && q.op === "update" && q.row.status === "active"],
  ] as const) it(`a pause that is saved ${when} of a start leaves nothing in view`, async () => {
    const store = world(), reached = gate(), released = gate();
    store.before = (q) => { if (!held(q)) return; reached.open(); return released.opened; };
    const starting = startLiveShare(store.client, { tripId: TRIP, userId: ALICE, duration: "1h", allowedMemberIds: [BOB] });
    await reached.opened;
    set(store, { sharing_paused: true });
    released.open();
    const answer = await starting;
    assert.equal(answer.ok, when === "after the last check");
    assert.equal((await cardFor(store)).statusLabel, "not_shared");
    assert.deepEqual((await ask(store, "bob", "GET", `${crew}/live-shares`)).body.liveShares, []);
  });
});

describe("what the person changes", () => {
  it("a choice for the trip is stored during a pause, and counts after it", async () => {
    const store = world({ [SETTINGS]: [{ user_id: ALICE, sharing_paused: true }] });
    assert.equal((await ask(store, "alice", "PUT", `${crew}/location-preferences`, { defaultVisibility: "city_only" })).status, 200);
    assert.equal((await ask(store, "alice", "GET", `${crew}/location-preferences`)).body.defaultVisibility, "city_only");
    assert.equal((await cardFor(store)).statusLabel, "not_shared");
    set(store, null);
    assert.equal((await cardFor(store)).statusLabel, "city_only");
  });

  const patch = (store: CrewStore, body: object) => ask(store, "alice", "PATCH", "/me/location-preferences", body);
  const paused = (over: Record<string, any[]> = {}, how: object = { sharing_paused: true }) => world({ [SESSIONS]: [share()], [SETTINGS]: [{ user_id: ALICE, location_mode: "nearby", sharing_paused: false, ...how }], ...over });

  for (const [what, how, body] of [
    ["the pause goes off", { sharing_paused: true }, { sharingPaused: false }],
    ["the mode goes from Off to another", { location_mode: "off" }, { locationMode: "city_only" }],
  ] as const) it(`${what}, and the answer names every share that is in view again, with its end`, async () => {
    const store = paused({ [SESSIONS]: [share(), share({ id: "s-2", trip_id: OTHER, expires_at: at(2 * HOUR) }), share({ id: "over", trip_id: OTHER, expires_at: at(-1) }), share({ id: "bobs", user_id: BOB })] }, how);
    const { status, body: said } = await patch(store, body);
    assert.equal(status, 200);
    assert.deepEqual(said.crewSharesInView.map((s: any) => [s.tripId, s.tripTitle, s.expiresAt]), store.tables[SESSIONS]!.slice(0, 2).map((row) => [row.trip_id, row.trip_id === TRIP ? "Cebu" : "Bohol", row.expires_at]));
    assert.ok(said.crewSharesInView[0].secondsRemaining > 3500 && said.crewSharesInView[0].secondsRemaining <= 3600);
    assert.equal((await cardFor(store)).liveShareActive, true, "and it is so");
  });

  const NOT_IN_VIEW: Array<[string, () => CrewStore]> = [
    ["nothing runs", () => paused({ [SESSIONS]: [] })],
    ["the location mode is still Off", () => paused({}, { sharing_paused: true, location_mode: "off" })],
    ["location sharing is still switched off", () => paused({ [MASTER]: [{ user_id: ALICE, allow_location_sharing: false }] })],
    ["Ghost Mode still hides it", () => paused({ [PREFS]: [wants({ ghost_mode_enabled: true })] })],
    ["the trip is over", () => paused({ trips: [{ id: TRIP, owner_id: OWNER, status: "completed" }] })],
    ["the person is not on the trip any more", () => paused({ trip_members: [] })],
    ["it is the share of a Safe Return", () => paused({ [SESSIONS]: [share({ purpose: "safe_return" })] })],
  ];
  for (const [why, make] of NOT_IN_VIEW) it(`no share is named when ${why}`, async () => {
    const store = make();
    assert.deepEqual((await patch(store, { sharingPaused: false })).body, { ok: true, crewSharesInView: [] });
  });

  it("when it cannot be found out, the answer says that and not 'none', and the change is saved", async () => {
    for (const way of ["fails", "silent"] as const) for (const table of way === "fails" ? [SETTINGS, MASTER, SESSIONS, PREFS, "trip_members"] : [SETTINGS, MASTER, SESSIONS, PREFS]) {
      const store = paused(); store[way] = (q) => q.table === table && q.op === "select";
      assert.deepEqual((await patch(store, { sharingPaused: false })).body, { ok: true, crewSharesInView: null }, `${way} ${table}`);
      assert.equal(store.tables[SETTINGS]![0]!.sharing_paused, false);
    }
  });

  it("a pause says nothing of the kind, and drops what this process still held of the crew map", async () => {
    const revoked: unknown[][] = [], kept = presenceFusion.revokeSubject;
    presenceFusion.revokeSubject = ((...args: unknown[]) => { revoked.push(args); return 0; }) as any;
    try {
      assert.deepEqual((await patch(world(), { sharingPaused: true })).body, { ok: true });
      assert.deepEqual((await patch(world(), { locationMode: "off" })).body, { ok: true });
      assert.deepEqual((await patch(world(), { hotelBlurEnabled: true })).body, { ok: true });
    } finally { presenceFusion.revokeSubject = kept; }
    assert.deepEqual(revoked, [[ALICE, "trip_crew"], [ALICE, "trip_crew"]]);
  });
});

describe("the other doors", () => {
  const log = { warn() {} };
  const DOORS: Array<[string, (store: CrewStore) => Promise<unknown>]> = [
    ["Compass, get_crew_state", (store) => toolGetCrewState(store.client, BOB, { tripId: TRIP })],
    ["the trip pulse", async (store) => (await readCrewPresenceForPulse(store.client, TRIP, BOB, Date.now())).source.detail],
    ["the trip map", (store) => readCrewPresenceLayer(store.client, TRIP, BOB, log)],
    ["GET /trips/:id/crew", async (store) => (await ask(store, "bob", "GET", crew)).body],
  ];
  for (const [door, read] of DOORS) it(`${door} says of a paused member what it says of one who shares nothing`, async () => {
    const asked = async (over: Record<string, any[]>) => JSON.stringify(await read(world({ [SESSIONS]: [share()], ...over }))).replace(/"\d{4}-\d\d-\d\dT[^"]*"/g, '"t"');
    const nothing = await asked({ [SESSIONS]: [], [PREFS]: [wants({ default_visibility: "hidden" })] });
    assert.notEqual(await asked({}), nothing, "control: the running share shows here");
    for (const [why, how] of HIDDEN) assert.equal(await asked(how), nothing, why);
  });

  for (const path of [crew, `${crew}/map`]) it(`GET ${path.replace(TRIP, ":id")} tells somebody who is only invited who is coming, and not where anybody is`, async () => {
    for (const seat of [{ role: "invited", status: "invited" }, { role: "member", status: "invited" }]) {
      const store = world({ [SESSIONS]: [share()] }), look = async () => (await ask(store, "bob", "GET", path)), bob = store.tables.trip_members!.find((row) => row.user_id === BOB)!, was = { ...bob };
      assert.match(JSON.stringify((await look()).body), /IT Park/, "control: a member sees the area");
      Object.assign(bob, seat);
      const { status, body } = await look(), card = body.members.find((m: any) => m.userId === ALICE);
      assert.deepEqual([status, card.statusLabel, card.areaLabel, card.liveShareActive], [200, "location_hidden", null, false]);
      assert.doesNotMatch(JSON.stringify(body), /IT Park|Cebu/);
      Object.assign(bob, was);
      assert.match(JSON.stringify((await look()).body), /IT Park/, "and once they have accepted, they see it");
    }
  });

  const presence = (user_id: string) => ({ trip_id: TRIP, user_id, presence_state: "at_plan", visibility: "crew", source: "explicit", confidence: 0.9, observed_at: at(-MIN), expires_at: at(HOUR), freshness: "live", expired: false, observed_seconds_ago: 60 });
  const states = { trip_presence_current: [presence(ALICE), presence(BOB)] };
  it("GET /trips/:id/presence leaves a paused member out, as it does a private state; their own stays, and they are told", async () => {
    for (const [why, how] of HIDDEN) {
      const store = world({ ...states, ...how }), bob = (await ask(store, "bob", "GET", `/trips/${TRIP}/presence`)).body, alice = (await ask(store, "alice", "GET", `/trips/${TRIP}/presence`)).body;
      assert.deepEqual([bob.presence.map((p: any) => p.userId), bob.noPresence.includes(ALICE), bob.sharingPaused], [[BOB], true, false], why);
      assert.deepEqual([alice.presence.map((p: any) => p.userId), alice.sharingPaused], [[ALICE, BOB], true], why);
    }
    const { body } = await ask(world(states), "bob", "GET", `/trips/${TRIP}/presence`);
    assert.deepEqual([body.presence.length, body.sharingPaused], [2, false]);
  });
  const BLOCKED = [{ blocker_id: ALICE, blocked_id: BOB }, { blocker_id: BOB, blocked_id: ALICE }].map((row): readonly [string, Record<string, any[]>] => ["across a block", { blocks: [row] }]);
  const GONE: Array<readonly [string, Record<string, any[]>]> = [...BLOCKED,
    ["who left the trip", { trip_members: [{ trip_id: TRIP, user_id: ALICE, role: "member", status: "left" }, { trip_id: TRIP, user_id: BOB, role: "member", status: "accepted" }] }],
    ["who was removed", { trip_members: [{ trip_id: TRIP, user_id: BOB, role: "member", status: "accepted" }] }],
    ["who is banned", { profiles: [{ id: ALICE, account_status: "active", user_account_states: [{ state: "banned", expires_at: null }] }, { id: BOB, account_status: "active", user_account_states: [] }] }],
    ["who asked for deletion", { profiles: [{ id: ALICE, account_status: "deactivated", user_account_states: [] }, { id: BOB, account_status: "active", user_account_states: [] }] }],
  ];
  for (const [who, how] of GONE) it(`GET /trips/:id/presence does not say where somebody is ${who}; the reader's own row stays`, async () => {
    const { status, body } = await ask(world({ ...states, ...how }), "bob", "GET", `/trips/${TRIP}/presence`);
    assert.deepEqual([status, body.presence.map((p: any) => p.userId), body.sharingPaused], [200, [BOB], false]);
  });
  it("GET /trips/:id/presence asks to try again when it cannot be read who may be shown, and needs no such read for the own row", async () => {
    for (const table of ["blocks", "profiles"]) {
      const store = world(states), own = world({ trip_presence_current: [presence(BOB)] });
      for (const one of [store, own]) one.fails = (q) => q.table === table && !(table === "profiles" && one === own);
      assert.equal((await ask(store, "bob", "GET", `/trips/${TRIP}/presence`)).status, 503, table);
      assert.equal((await ask(own, "bob", "GET", `/trips/${TRIP}/presence`)).status, 200, table);
    }
  });
  // An active session on a plan of the trip that the crew may see. `level` is who is alerted, chosen when it was made.
  const POINT = { id: "plan-1", trip_id: TRIP, creator_id: OWNER, title: "IT Park", category: "activity", status: "planned", lat: 10.33, lng: 123.9, location_is_private: false, privacy_scope: "crew", removed_at: null };
  const way = (over: object = {}) => ({ id: "r-1", trip_id: TRIP, user_id: ALICE, plan_item_id: "plan-1", status: "active", escalation_level: 0, timer_start_at: at(-HOUR), timer_end_at: at(HOUR), notify_trip_crew_enabled: false, closed_at: null, updated_at: at(-HOUR), ...over });
  const steady = (body: unknown) => JSON.parse(JSON.stringify(body).replace(/("generatedAt"):"[^"]*"/g, '$1:"now"'));
  const said = async (store: CrewStore, who: "alice" | "bob", path: string) => { const { status, body } = await ask(store, who, "GET", `/trips/${TRIP}/${path}`); assert.equal(status, 200, JSON.stringify(body)); return steady(body); };
  const NOTIFIES = { notify_trip_crew_enabled: true, escalation_level: 3 }; // what the app sends for "Notify trip crew"
  const NOT_HELP: Array<[string, object]> = [["on the way", {}], ["on the way, with alerts to the crew chosen", { escalation_level: 3 }], ["on the way without an end", { escalation_level: 3, timer_end_at: null }], ["back, half an hour ago", { status: "safe", closed_at: at(-HOUR / 2) }]];

  for (const [what, over] of NOT_HELP) it(`GET /trips/:id/safety says of somebody hidden who is ${what} what it says of one who shares nothing; they see their own`, async () => {
    const quiet = { [PREFS]: [wants({ share_safe_return_status: false })] };
    for (const [choice, chosen, prefs] of [["the standing choice", {}, {}], ["the choice for this session", NOTIFIES, quiet]] as const) {
      const rows = { safe_return_sessions: [way({ ...chosen, ...over })], ...prefs };
      const nothing = await said(world({ ...rows, safe_return_sessions: [way({ ...over })], ...quiet }), "bob", "safety");
      assert.deepEqual([nothing.members, nothing.withheld, nothing.needsHelpCount], [[], 1, 0], "counted, without a name");
      assert.equal((await said(world(rows), "bob", "safety")).members[0]?.userId, ALICE, `control: ${choice} shows them without a pause`);
      for (const [why, how] of HIDDEN) {
        assert.deepEqual(await said(world({ ...rows, ...how }), "bob", "safety"), nothing, `${choice}, ${why}`);
        assert.deepEqual(await said(world({ ...rows, ...how }), "alice", "safety"), await said(world(rows), "alice", "safety"), "the own view");
      }
    }
  });

  const HELP: Array<[string, object]> = [["the check-in was missed", { status: "missed", timer_end_at: at(-HOUR / 2) }], ["the time is over and nothing has marked it yet", { escalation_level: 3, timer_end_at: at(-MIN) }]];
  for (const [when, over] of HELP) it(`GET /trips/:id/safety keeps a call for help in the crew's view (${when}), also when nobody can say who paused`, async () => {
    const rows = { safe_return_sessions: [way({ notify_trip_crew_enabled: true, ...over })] }, before = await said(world(rows), "bob", "safety");
    assert.deepEqual([before.members.map((m: any) => [m.userId, m.state]), before.withheld, before.needsHelpCount], [[[ALICE, "NEEDS_HELP"]], 0, 1]);
    for (const [why, how] of HIDDEN) assert.deepEqual(await said(world({ ...rows, ...how }), "bob", "safety"), before, why);
    for (const table of [SETTINGS, MASTER]) { const store = world(rows); store.fails = (q) => q.table === table; assert.deepEqual(await said(store, "bob", "safety"), before, table); }
    const unasked = { safe_return_sessions: [way(over)], [PREFS]: [wants({ share_safe_return_status: false })] };
    for (const [, how] of HIDDEN) assert.deepEqual((await said(world({ ...unasked, ...how }), "bob", "safety")).members, [], "a crew that was not chosen is not told");
  });

  it("GET /trips/:id/safety asks to try again when who paused cannot be read, and the person still sees their own", async () => {
    for (const kind of ["fails", "silent"] as const) for (const table of [SETTINGS, MASTER]) {
      const store = world({ safe_return_sessions: [way()] }); store[kind] = (q) => q.table === table;
      const { status, body } = await ask(store, "bob", "GET", `/trips/${TRIP}/safety`);
      assert.deepEqual([status, body.reason, body.members], [503, "TRIP_PROJECTION_UNAVAILABLE", undefined], `${kind} ${table}`);
      assert.equal((await said(store, "alice", "safety")).members[0].state, "RETURNING");
    }
  });

  it("GET /trips/:id/map, the whole answer: a hidden person's Safe Return is as if it was not shared; they see their own", async () => {
    for (const over of [{}, { status: "pending" }, { timer_end_at: at(-MIN) }]) {
      const rows = { trip_plan_items: [POINT], [SESSIONS]: [share()], safe_return_sessions: [way({ ...NOTIFIES, ...over })] };
      const nothing = await said(world({ ...rows, [SESSIONS]: [], [PREFS]: [wants({ default_visibility: "hidden" })], safe_return_sessions: [way(over)] }), "bob", "map");
      assert.deepEqual([nothing.safetyPoints.status, nothing.safetyPoints.items, nothing.activePlans.items.length], ["ok", [], 1]);
      const control = (await said(world(rows), "bob", "map")).safetyPoints.items;
      assert.deepEqual([control.length, control[0].lat, control[0].meta.planItemId], [1, 10.33, "plan-1"], "control: it is drawn without a pause");
      for (const [why, how] of HIDDEN) {
        assert.deepEqual(await said(world({ ...rows, ...how }), "bob", "map"), nothing, why);
        assert.equal((await said(world({ ...rows, ...how }), "alice", "map")).safetyPoints.items[0]?.meta.own, true, why);
      }
    }
  });
  it("GET /trips/:id/map: when who paused cannot be read, that layer is unread and names nobody; the plans stay", async () => {
    for (const kind of ["fails", "silent"] as const) for (const table of [SETTINGS, MASTER]) {
      const store = world({ trip_plan_items: [POINT], safe_return_sessions: [way(NOTIFIES)] }); store[kind] = (q) => q.table === table;
      const body = await said(store, "bob", "map");
      assert.deepEqual([body.safetyPoints.status, body.safetyPoints.items, body.activePlans.status], ["unread", undefined, "ok"], `${kind} ${table}`);
      assert.doesNotMatch(JSON.stringify(body), /r-1/);
    }
  });

  it("GET /trips/:id/presence refuses when that cannot be read", async () => {
    for (const way of ["fails", "silent"] as const) for (const table of [SETTINGS, MASTER]) {
      const store = world(states); store[way] = (q) => q.table === table;
      const { status, body } = await ask(store, "bob", "GET", `/trips/${TRIP}/presence`);
      assert.deepEqual([status, body.error, body.presence], [503, "degraded_unavailable", undefined]);
    }
  });
});

describe("Safe Return goes on", () => {
  const hiddenSharer = (how: Record<string, any[]>) => Object.fromEntries(Object.entries(how).map(([table, rows]) => [table, rows.map((row) => ({ ...row, user_id: SHARER }))]));
  const missed = async (how: Record<string, any[]>) => {
    clock.start();
    try {
      const store = seed({ safe_return_sessions: [session({ timer_end_at: iso(T0 - 1000), escalation_level: 1, trusted_circle_enabled: true })], ...hiddenSharer(how) });
      store.rows("feature_flags").push({ flag: "safe_return_trusted_circle_alerts_enabled", enabled: true });
      await processExpiredSessions(store as any);
      const app = await ShareApp.start(store), view = await app.view();
      await app.close();
      return { status: store.row("safe_return_sessions", SESSION).status, area: view.body.share?.approximateArea, told: store.rows("notifications").map((n) => [n.user_id, n.event_type, n.body]) };
    } finally { clock.stop(); }
  };
  for (const [why, how] of HIDDEN) it(`while ${why}: the timer runs out, the chosen contacts are told, and their Safe Return share shows the area`, async () => {
    const outcome = await missed(how);
    assert.deepEqual([outcome.status, outcome.area], ["missed", AREA]);
    assert.ok(outcome.told.some(([to]) => to === RECIPIENT), JSON.stringify(outcome.told));
    assert.deepEqual(outcome, await missed({}), "the same as without a pause");
  });
  it("'I need help' is not held back because its sender paused", async () => {
    for (const [, how] of HIDDEN) {
      const guard = new NotificationPrivacyGuard(world(how).client);
      const said = await guard.sanitise("Alice needs help", "Open the trip.", { recipientId: BOB, senderId: ALICE, category: "safe_return", eventType: "circle.need_help_host_alert" } as any);
      assert.deepEqual([said.blocked, said.title], [false, "Alice needs help"]);
    }
  });
});

describe("GET /trips/:id/safety across a block", () => {
  const way = (over: object = {}) => ({ id: "r-1", trip_id: TRIP, user_id: ALICE, status: "active", escalation_level: 0, timer_start_at: at(-HOUR), timer_end_at: at(HOUR), notify_trip_crew_enabled: true, closed_at: null, updated_at: at(-HOUR), ...over });
  const safety = (store: CrewStore, who: "alice" | "bob" = "bob") => ask(store, who, "GET", `/trips/${TRIP}/safety`);
  const BLOCKS = [{ blocker_id: ALICE, blocked_id: BOB }, { blocker_id: BOB, blocked_id: ALICE }];
  for (const [what, over] of [["on the way", {}], ["a missed check-in", { status: "missed", timer_end_at: at(-HOUR / 2) }], ["a session that is not shared", { notify_trip_crew_enabled: false }]] as const) it(`nobody is named or counted: ${what}`, async () => {
    const rows = { safe_return_sessions: [way(over)], [PREFS]: [wants({ share_safe_return_status: false })] };
    const open = (await safety(world(rows))).body;
    assert.equal(open.members.length + open.withheld, 1, "control");
    for (const block of BLOCKS) {
      const { body } = await safety(world({ ...rows, blocks: [block] }));
      assert.deepEqual([body.members, body.withheld, body.needsHelpCount], [[], 0, 0]);
      assert.equal((await safety(world({ ...rows, blocks: [block] }), "alice")).body.members.length, 1, "their own stays");
    }
  });
  it("blocks that cannot be read ask to try again; the own session needs no such question", async () => {
    const store = world({ safe_return_sessions: [way()] }); store.fails = (q) => q.table === "blocks";
    assert.deepEqual([(await safety(store)).status, (await safety(store, "alice")).status], [503, 200]);
  });
});

describe("GET /me/location-preferences?crewShares=1, which the app asks before it logs out", () => {
  const PATH = "/me/location-preferences", asks = (store: CrewStore, path = `${PATH}?crewShares=1`) => ask(store, "alice", "GET", path);
  const shares = () => [share(), share({ id: "s-2", trip_id: OTHER, expires_at: at(2 * HOUR) }), share({ id: "bobs", user_id: BOB })];
  for (const [who, row] of [["with", { location_mode: "nearby", sharing_paused: false }], ["without", null]] as const) it(`names the own running shares for somebody ${who} saved settings, beside the settings, and only when asked`, async () => {
    const store = world({ [SESSIONS]: shares() }); set(store, row);
    const { status, body: { crewSharesInView, ...rest } } = await asks(store), plain = (await asks(store, PATH)).body;
    assert.deepEqual([status, crewSharesInView.map((s: any) => [s.tripId, s.tripTitle])], [200, [[TRIP, "Cebu"], [OTHER, "Bohol"]]]);
    assert.deepEqual(rest, plain, "the settings are the same, and unasked no share is read");
    assert.equal("crewSharesInView" in plain, false);
  });
  it("names none while a pause hides them, and none after they have ended", async () => {
    for (const [why, how] of HIDDEN) assert.deepEqual((await asks(world({ [SESSIONS]: shares(), ...how }))).body.crewSharesInView, [], why);
    assert.deepEqual((await asks(world({ [SESSIONS]: [share({ expires_at: at(-1) }), share({ id: "s-2", status: "ended" })] }))).body.crewSharesInView, []);
  });
  it("says that it does not know when they cannot be read", async () => {
    const store = world({ [SESSIONS]: shares() }); store.fails = (q) => q.table === SESSIONS;
    const { status, body } = await asks(store);
    assert.deepEqual([status, body.crewSharesInView], [200, null]);
  });
});
