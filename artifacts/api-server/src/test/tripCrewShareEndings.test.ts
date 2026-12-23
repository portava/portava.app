/**
 * Every route that ends a trip or an account ends the live shares that belong to it, before it answers, also when it is
 * asked a second time; and a share that cannot be ended does not hold the route up.
 *
 * Run: node --import tsx/esm --test src/test/tripCrewShareEndings.test.ts
 */
import { after, before, beforeEach, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js"; import { _setTestFetch } from "../lib/push.js"; import { _resetTripPushBudget } from "../domain/trips/policies/tripPush.js";
import profileRouter from "../routes/profile.js";
import tripsRouter from "../routes/trips.js";
import tripsExpansionRouter from "../routes/trips-expansion.js";
import { statusAfterEdit } from "../domain/trips/invariants/tripStatus.js";
import { crewStore, type CrewStore } from "./helpers/crewStore.js";

const ME = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", BEN = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TRIP = "11111111-1111-4111-8111-111111111111", OTHER_TRIP = "22222222-2222-4222-8222-222222222222";
const SESSIONS = "trip_crew_location_sessions";
const share = (id: string, trip_id: string, user_id: string) => ({ id, trip_id, user_id, status: "active", stopped_at: null, started_at: "2026-12-01T00:00:00.000Z", allowed_member_ids: [ME, BEN], expires_at: new Date(Date.now() + 3_600_000).toISOString() });

function world(status: string, trip: object = {}): CrewStore {
  const store = crewStore({
    trips: [{ id: TRIP, owner_id: ME, status, title: "Cebu", destination_city: "Cebu City", start_date: "2026-12-01", end_date: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10), timezone: "UTC", ...trip }],
    trip_members: [{ trip_id: TRIP, user_id: BEN, role: "member", status: "accepted" }],
    profiles: [ME, BEN].map((id) => ({ id, account_status: "active", user_account_states: [] })),
    [SESSIONS]: [share("mine", TRIP, ME), share("bens", TRIP, BEN), share("mine-elsewhere", OTHER_TRIP, ME), share("bens-elsewhere", OTHER_TRIP, BEN)],
  }, { me: ME });
  store.client.rpc = async (name: string) => ({ data: ["set_account_self_deactivation", "request_recoverable_account_deletion"].includes(name) ? { ok: true } : null, error: null });
  return store;
}

let server: http.Server, base = "";
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use("/api", tripsRouter, tripsExpansionRouter, profileRouter);
  await new Promise<void>((ok) => { server = app.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${(server.address() as any).port}/api`; ok(); }); });
});
after(() => new Promise<void>((ok) => server.close(() => ok())));

async function ask(store: CrewStore, method: string, path: string, body?: object): Promise<number> {
  _setTestClient(store.client, true); _setTestServiceClient(store.client);
  const res = await fetch(base + path, { method, headers: { "content-type": "application/json", authorization: "Bearer me" }, body: body && JSON.stringify(body) });
  await res.text();
  return res.status;
}
const running = (store: CrewStore) => store.tables[SESSIONS]!.filter((row) => row.status === "active").map((row) => row.id);

const yesterday = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
const elsewhere = ["mine-elsewhere", "bens-elsewhere"], bens = ["bens", "bens-elsewhere"], all = ["mine", "bens", ...elsewhere];
const WAYS: Array<[string, string, string, object | undefined, string[]]> = [
  ["active", "POST", `/trips/${TRIP}/cancel`, undefined, elsewhere], ["cancelled", "POST", `/trips/${TRIP}/cancel`, undefined, elsewhere],
  ["active", "POST", `/trips/${TRIP}/archive`, undefined, elsewhere], ["archived", "POST", `/trips/${TRIP}/archive`, undefined, elsewhere],
  ["active", "POST", `/trips/${TRIP}/complete`, undefined, elsewhere], ["completed", "POST", `/trips/${TRIP}/complete`, undefined, elsewhere],
  ["active", "DELETE", `/trips/${TRIP}`, undefined, elsewhere], ["archived", "DELETE", `/trips/${TRIP}`, undefined, elsewhere],
  ["active", "PATCH", `/trips/${TRIP}`, { endDate: yesterday }, elsewhere], ["active", "PATCH", `/trips/${TRIP}/settings`, { endDate: yesterday }, elsewhere],
  ["active", "PATCH", `/trips/${TRIP}`, { title: "Bohol" }, all], ["active", "PATCH", `/trips/${TRIP}/settings`, { title: "Bohol" }, all],
  ["active", "POST", "/me/deactivate", undefined, bens], ["active", "POST", "/me/delete-request", undefined, bens],
];
for (const [status, method, path, body, left] of WAYS) {
  it(`${method} ${path.replace(TRIP, ":id")} ${JSON.stringify(body ?? {})} on a trip that is ${status}`, async () => {
    const store = world(status);
    const answer = await ask(store, method, path, body);
    assert.ok(answer < 300, String(answer));
    assert.deepEqual(running(store), left);

    const failing = world(status);
    failing.fails = (q) => q.table === SESSIONS;
    assert.equal(await ask(failing, method, path, body), answer, "a share that cannot be ended does not hold it up");
    assert.deepEqual(running(failing), all);
  });
}

// The last day is over, nobody ended the trip, and somebody is still walking home.
const PATHS = [`/trips/${TRIP}`, `/trips/${TRIP}/settings`], OVER = { start_date: "2026-12-01", end_date: yesterday };
const UNRELATED: Array<[string, object]> = [
  ["the title", { title: "Bohol" }],
  ["the time zone", { timezone: "Pacific/Honolulu" }],
  ["a form that sends every field as it is stored", { title: "Bohol", destinationCity: "Cebu City", startDate: "2026-12-01", endDate: yesterday, visibility: "private" }],
  ["a form that sends the stored status too", { title: "Bohol", startDate: "2026-12-01", endDate: yesterday, status: "active" }],
];
for (const path of PATHS) {
  const route = `PATCH ${path.replace(TRIP, ":id")}, after the last day`;
  for (const [what, body] of UNRELATED) it(`${route}: ${what} does not end the trip or a share`, async () => {
    const store = world("active", OVER);
    assert.equal(await ask(store, "PATCH", path, body), 200);
    assert.equal(store.tables.trips![0]!.status, "active");
    assert.deepEqual(running(store), all);
    assert.equal(await ask(store, "PATCH", path, { title: "Bohol again" }), 200, "nor does the next edit");
    assert.deepEqual(running(store), all);
  });
  for (const [what, body] of [["a status is set", { status: "completed" }], ["a date is changed", { startDate: "2026-12-02" }], ["the last day is changed", { endDate: "2026-12-03" }]] as const) it(`${route}: ${what}, and it is completed as before`, async () => {
    const store = world("active", OVER);
    assert.equal(await ask(store, "PATCH", path, body), 200);
    assert.equal(store.tables.trips![0]!.status, "completed");
    assert.deepEqual(running(store), elsewhere);
  });
}

it("what an edit stores: only 'completed' is held back, and a draft that is complete now is no draft", () => {
  const stored = { status: "planning", start_date: "2026-12-01", end_date: "2026-12-05" };
  assert.equal(statusAfterEdit("completed", stored, {}), "planning");
  assert.equal(statusAfterEdit("completed", stored, { startDate: "2026-12-01T00:00:00Z", endDate: "2026-12-05" }), "planning", "the same day, written with an hour");
  assert.equal(statusAfterEdit("completed", stored, { endDate: "2026-12-04" }), "completed");
  assert.equal(statusAfterEdit("completed", { ...stored, status: "completed" }, {}), "completed");
  assert.equal(statusAfterEdit("completed", { ...stored, status: "draft" }, {}), "active");
  for (const computed of ["draft", "planning", "upcoming", "active", "cancelled", "archived"]) assert.equal(statusAfterEdit(computed, stored, {}), computed);
});

// ── What the people who were sharing are told ────────────────────────────────
const CAM = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", pushed: any[] = [];
const told = (store: CrewStore) => (store.tables.notifications ?? []).filter((n) => n.event_type === "trip.live_share_ended").map((n) => [n.user_id, n.source_id]).sort();
/** Cam is on the trip too and shares nothing. */
function sharing(status: string, trip: object = {}): CrewStore {
  const store = world(status, trip);
  store.tables.trip_members!.push({ trip_id: TRIP, user_id: CAM, role: "member", status: "accepted" });
  store.tables.profiles = [ME, BEN, CAM].map((id) => ({ id, account_status: "active", user_account_states: [], expo_push_token: `ExponentPushToken[${id[0]}]` }));
  store.tables.feature_flags = [{ flag: "push_notifications_enabled", enabled: true }];
  const others = store.client.rpc;
  store.client.rpc = async (name: string, args: any) => { // the database stores a notice in a function of its own
    if (name !== "notification_insert_unless_duplicate") return others(name, args);
    const { data, error } = await store.client.from("notifications").insert(args.p_row).select("*").single();
    return { data: error ? null : { outcome: "created", row: { created_at: new Date().toISOString(), ...data } }, error };
  };
  return store;
}
const settled = () => new Promise((ok) => setTimeout(ok, 25));
before(() => _setTestFetch((async (_url: unknown, init: RequestInit) => {
  const sent = [JSON.parse(String(init.body))].flat(); pushed.push(...sent);
  return new Response(JSON.stringify({ data: sent.map(() => ({ status: "ok", id: "ticket" })) }), { status: 200 });
}) as typeof fetch));
after(() => _setTestFetch(null));
beforeEach(() => { pushed.length = 0; _resetTripPushBudget(); });

for (const [status, method, path, body, left] of WAYS.filter(([was]) => was === "active")) {
  const ends = left === elsewhere;
  it(`${method} ${path.replace(TRIP, ":id")} ${JSON.stringify(body ?? {})}: ${ends ? "each of the two who were sharing is told once, nobody else" : "nobody is told"}`, async () => {
    const store = sharing(status), expected = ends ? [[ME, "mine"], [BEN, "bens"]] : [];
    for (let time = 0; time < 2; time++) { // the second time there is nothing left to end
      const answer = await ask(store, method, path, body);
      if (time === 0) assert.ok(answer < 300, String(answer));
      await settled();
      assert.deepEqual(told(store), expected);
      assert.deepEqual(pushed.filter((p) => p.data.type === "trip_share_ended").map((p) => [p.to, p.data.tripId]).sort(), expected.map(([id]) => [`ExponentPushToken[${id![0]}]`, TRIP]));
    }
    for (const notice of store.tables.notifications?.filter((n) => n.event_type === "trip.live_share_ended") ?? []) assert.match(notice.body, /^Cebu has ended, so your location share with the crew stopped early\.$/);
  });
}
it("a notice that cannot be stored holds nothing up, and the push still goes", async () => {
  const store = sharing("active");
  store.fails = (q) => q.table === "notifications";
  assert.ok(await ask(store, "POST", `/trips/${TRIP}/cancel`) < 300);
  await settled();
  assert.deepEqual(running(store), elsewhere);
  assert.equal(pushed.filter((p) => p.data.type === "trip_share_ended").length, 2);
});

// ── A trip that was completed before its last day ─────────────────────────────
for (const path of PATHS) {
  const route = `PATCH ${path.replace(TRIP, ":id")}, completed before the last day`;
  it(`${route}: a new title does not open it again`, async () => {
    for (const body of [{ title: "Bohol" }, { title: "Bohol", status: "completed" }]) {
      const store = world("completed");
      assert.equal(await ask(store, "PATCH", path, body), 200);
      assert.deepEqual([store.tables.trips![0]!.status, store.tables.trips![0]!.title], ["completed", "Bohol"]);
    }
  });
  it(`${route}: a changed last day decides as before`, async () => {
    const store = world("completed"), day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    assert.equal(await ask(store, "PATCH", path, { endDate: day(9) }), 200);
    assert.notEqual(store.tables.trips![0]!.status, "completed");
  });
}
it("what an edit stores for a completed trip: 'completed', unless a status or a date is changed", () => {
  const stored = { status: "completed", start_date: "2026-12-01", end_date: "2026-12-30" };
  for (const computed of ["planning", "upcoming", "active", "completed"]) {
    assert.equal(statusAfterEdit(computed, stored, {}), "completed");
    assert.equal(statusAfterEdit(computed, stored, { startDate: "2026-12-01", endDate: "2026-12-30", status: "completed" }), "completed", "the form sends what is stored");
    assert.equal(statusAfterEdit(computed, stored, { endDate: "2026-12-31" }), computed);
  }
  assert.equal(statusAfterEdit("active", stored, { status: "active" }), "active");
});
