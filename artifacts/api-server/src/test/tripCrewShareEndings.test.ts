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
import { endLiveShares, endStrandedShares } from "../domain/trips/services/TripCrewSharingStanding.js"; import { runTripCloseout } from "../domain/trips/services/TripCloseoutService.js";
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

// ── Somebody who is taken off the trip while they share ──────────────────────
const remove = (store: CrewStore, who: string) => ask(store, "DELETE", `/trips/${TRIP}/members/${who}`);
const bodies = (store: CrewStore) => (store.tables.notifications ?? []).filter((n) => n.event_type === "trip.live_share_ended").map((n) => n.body);
const phones = () => pushed.filter((p) => p.data.type === "trip_share_ended").map((p) => p.to);
const change = (store: CrewStore, id: string, to: object) => Object.assign(store.tables[SESSIONS]!.find((row) => row.id === id)!, to);
const rowOf = (store: CrewStore, id: string) => store.tables[SESSIONS]!.find((row) => row.id === id)!;

it("whoever is removed while they share is told once that it ended, and only then", async () => {
  const store = sharing("active");
  assert.equal(await remove(store, BEN), 200); await settled();
  assert.deepEqual(running(store), ["mine", ...elsewhere], "their shares on other trips go on");
  assert.deepEqual([told(store), phones()], [[[BEN, "bens"]], ["ExponentPushToken[b]"]]);
  assert.deepEqual(bodies(store), ["Your location share with the crew of Cebu stopped early."]);
  assert.equal(await remove(store, BEN), 404); await settled();
  assert.deepEqual([told(store), phones()], [[[BEN, "bens"]], ["ExponentPushToken[b]"]], "a second removal tells nobody");

  const quiet = sharing("active"); pushed.length = 0;
  assert.equal(await remove(quiet, CAM), 200); await settled();
  assert.deepEqual([running(quiet), told(quiet), phones()], [all, [], []], "who shares nothing is told nothing");
});
it("a removal whose share could not be ended tells nobody; the sweep ends it and tells them once", async () => {
  const store = sharing("active");
  store.fails = (q) => q.table === SESSIONS;
  assert.equal(await remove(store, BEN), 200); await settled();
  assert.deepEqual([running(store), told(store)], [all, []]);
  store.fails = () => false;
  store.tables[SESSIONS] = store.tables[SESSIONS]!.filter((row) => row.trip_id === TRIP);
  assert.equal(await endStrandedShares(store.client), 1); assert.equal(await endStrandedShares(store.client), 0); await settled();
  assert.deepEqual([running(store), told(store)], [["mine"], [[BEN, "bens"]]]);
});

// ── A share that was over anyway, never ran, or belongs to an account that ended ─
const ENDINGS: Array<[string, (store: CrewStore) => Promise<unknown>]> = [
  ["the trip is cancelled", (store) => ask(store, "POST", `/trips/${TRIP}/cancel`)], ["the trip is completed", (store) => ask(store, "POST", `/trips/${TRIP}/complete`)],
  ["they are removed", (store) => remove(store, BEN)], ["the last person they chose is removed", (store) => { change(store, "bens", { allowed_member_ids: [CAM] }); return remove(store, CAM); }],
  ["the sweep finds nobody on it", (store) => { change(store, "bens", { allowed_member_ids: [] }); store.tables[SESSIONS] = [rowOf(store, "bens")]; return endStrandedShares(store.client); }],
];
for (const [what, end] of ENDINGS) it(`${what}: "stopped early" is said of a share that ran and had time left`, async () => {
  const about = async (to: object) => {
    const store = sharing("active"); change(store, "bens", to); pushed.length = 0;
    await end(store); await settled();
    assert.ok(rowOf(store, "bens").status !== "active" && rowOf(store, "bens").stopped_at, "it is closed for good");
    return [told(store).filter(([id]) => id === BEN).length, phones().filter((to) => to === "ExponentPushToken[b]").length];
  };
  assert.deepEqual(await about({}), [1, 1], "control");
  assert.deepEqual(await about({ expires_at: new Date(Date.now() - 1_000).toISOString() }), [0, 0], "its time was over");
  if (!what.startsWith("the sweep")) assert.deepEqual(await about({ status: "stopped", stopped_at: null }), [0, 0], "it never went on");
});
it("the sweep ends the share of an account that ended and tells it nothing; when the account cannot be read, it tells", async () => {
  for (const ended of ["deactivated", "pending_deletion"]) {
    const store = sharing("active");
    Object.assign(store.tables.profiles!.find((p) => p.id === BEN)!, { account_status: ended });
    store.tables[SESSIONS] = [rowOf(store, "bens")];
    assert.equal(await endStrandedShares(store.client), 1); await settled();
    assert.deepEqual([running(store), told(store), phones()], [[], [], []], ended);
  }
  const store = sharing("active"); let reads = 0;
  change(store, "bens", { allowed_member_ids: [] }); store.tables[SESSIONS] = [rowOf(store, "bens")];
  store.fails = (q) => q.table === "profiles" && ++reads === 2; // the sweep reads it first, then the notice
  assert.equal(await endStrandedShares(store.client), 1); await settled();
  assert.deepEqual(told(store), [[BEN, "bens"]]);
});
it("one of the two writes that end a trip's shares fails: the other still counts, and the failure is not hidden", async () => {
  for (const [broken, left, heard] of [["starts", elsewhere, [[ME, "mine"], [BEN, "bens"]]], ["running", all, []]] as const) {
    const store = sharing("active"); let writes = 0;
    store.fails = (q) => q.table === SESSIONS && ++writes === (broken === "starts" ? 1 : 2);
    assert.equal(await endLiveShares(store.client, { tripId: TRIP }, "trip_cancelled"), false); await settled();
    assert.deepEqual([running(store), told(store)], [[...left], heard]);
  }
});
it("the closing of a trip asks for the end of each share, and judges it by its own time", async () => {
  /** The shares come back with the columns that were asked for, and no others, as from the database. */
  const asAsked = (store: CrewStore): CrewStore => {
    const from = store.client.from;
    store.client.from = (table: string) => {
      const query = from(table);
      if (table !== SESSIONS) return query;
      let only: string[] | null = null;
      const q: any = new Proxy(query, { get: (t, k) => {
        if (k === "then") return (done: any, failed: any) => t.then((r: any) => ({ ...r, data: only && Array.isArray(r.data) ? r.data.map((row: any) => Object.fromEntries(only!.map((c) => [c, row[c]]))) : r.data })).then(done, failed);
        return (...a: any[]) => { if (k === "select" && /^[\w, ]+$/.test(a[0] ?? "")) only = a[0].split(",").map((c: string) => c.trim()); const r = t[k](...a); return r === query ? q : r; };
      } });
      return q;
    };
    return store;
  };
  const MINUTE = 60_000, close = async (minutesLeft: number, minutesLater: number) => {
    const store = asAsked(sharing("completed")); change(store, "bens", { expires_at: new Date(Date.now() + minutesLeft * MINUTE).toISOString() });
    await runTripCloseout(store.client, TRIP, { now: new Date(Date.now() + minutesLater * MINUTE) }); await settled();
    assert.deepEqual(running(store), elsewhere);
    return told(store).filter(([id]) => id === BEN).length;
  };
  assert.deepEqual([await close(30, 0), await close(-1, 0), await close(30, 60)], [1, 0, 0]);
});

it("a removal that could not take the person off the shares of others says so; the sweep does it later", async () => {
  const body = async (store: CrewStore) => {
    _setTestClient(store.client, true); _setTestServiceClient(store.client);
    const res = await fetch(`${base}/trips/${TRIP}/members/${BEN}`, { method: "DELETE", headers: { authorization: "Bearer me" } });
    return { status: res.status, ...(await res.json() as object) };
  };
  const done = { status: 200, tripId: TRIP, userId: BEN };
  assert.deepEqual(await body(sharing("active")), { ...done, status: "removed" });
  const store = sharing("active"); store.fails = (q) => q.table === SESSIONS && q.op === "update";
  assert.deepEqual(await body(store), { ...done, status: "removed", accessRevoked: false });
  assert.ok(rowOf(store, "mine").allowed_member_ids.includes(BEN), "control: the name is still there");
  store.fails = () => false;
  await endStrandedShares(store.client); await settled();
  assert.deepEqual([rowOf(store, "mine").allowed_member_ids.includes(BEN), rowOf(store, "mine").status], [false, "active"]);
});
