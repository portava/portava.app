/**
 * A trip that is over by its dates gives its people the completion stamps, the credit for taking part and the question
 * "How was the trip?" — once, without storing `completed` and without ending a running location share
 * (services/passport/tripEndAwards.ts, called by the hourly reminder scheduler). Whoever is asked can then send the
 * review: POST /reviews goes by the dates too (routes/reviews.ts).
 *
 * The store below keeps the three unique rules of the database that "once" rests on: the award's idempotency key, the
 * credit's (person, event, source), and the guarded insert of a notice inside its one-day window. That the real database
 * has them is not shown here.
 *
 * Run: node --import tsx/esm --test src/test/tripEndAwards.test.ts
 */
import { after, afterEach, before, beforeEach, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _setTestFetch } from "../lib/push.js";
import { _resetTripPushBudget } from "../domain/trips/policies/tripPush.js";
import { checkEligibility, awardStamp } from "../services/passport/StampAwardEngine.js";
import { tripStampProgress } from "../services/passport/tripStampProgress.js";
import { countEvidencedCompletedTrips } from "../services/passport/tripCompletionPresence.js";
import { runTripEndAwards, _forgetSettledTrips, TRIP_END_LOOK_BACK_MS, TRIP_END_MAX_PER_RUN } from "../services/passport/tripEndAwards.js";
import { pollOnce, _setTestNow } from "../server/trips/projectionWorkers/tripReminderScheduler.js";
import tripsRouter from "../routes/trips.js";
import reviewsRouter from "../routes/reviews.js";
import { todayInTimezone } from "../domain/trips/invariants/tripStatus.js";

type Row = Record<string, any>;
const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const ANA = id(1), BEN = id(2), CAM = id(3), TRIP = id(100);
const HOUR = 3_600_000, LAST_DAY = "2026-03-10";
/** Ten in the morning of the day after LAST_DAY, in UTC. */
const MORNING = new Date("2026-03-11T10:00:00Z");
const SLUGS = ["first_trip_completed", "long_haul", "weekend_wanderer", "international_voyager", "solo_traveler", "group_tripper", "good_host", "road_warrior", "frequent_flyer"];

interface Store { db: Record<string, Row[]>; client: any; fails: Set<string>; empty: Set<string>; writes: string[] }
function store(over: Record<string, Row[]> = {}): Store {
  const db: Record<string, Row[]> = {
    trips: [trip(TRIP)],
    trip_members: [seat(TRIP, ANA, "owner"), seat(TRIP, BEN, "member")],
    plan_checkins: [checkin(TRIP, ANA), checkin(TRIP, BEN)],
    feature_flags: ["stamp_system_v2_enabled", "passport_contribution_events_enabled", "push_notifications_enabled"].map((flag) => ({ flag, enabled: true })),
    stamp_definitions: SLUGS.map((slug, i) => ({ id: id(900 + i), slug, name: slug, stamp_type: "trip", is_active: true, is_repeatable: !/first|road|frequent/.test(slug), max_awards_per_user: null, visibility_default: "public", criteria: null })),
    profiles: [ANA, BEN, CAM].map((p) => ({ id: p, home_country: "US", account_status: "active", expo_push_token: `ExponentPushToken[${p}]` })),
    ...over,
  };
  const s: Store = { db, client: null, fails: new Set(), empty: new Set(), writes: [] };
  let n = 0;
  const val = (r: Row, col: string) => { const m = /^(\w+)->>(\w+)$/.exec(col); return m ? r[m[1]!]?.[m[2]!] : r[col]; };
  const insert = (table: string, given: Row): Row | null => {
    const rows = (db[table] ??= []);
    if (table === "stamp_award_events" && rows.some((r) => r.idempotency_key === given.idempotency_key)) return null;
    if (table === "passport_contribution_events" && rows.some((r) => r.user_id === given.user_id && r.event_type === given.event_type && r.source_id === given.source_id)) return null;
    const row = { id: `${table}-${++n}`, created_at: new Date().toISOString(), read_at: null, dismissed_at: null, ...given };
    rows.push(row); s.writes.push(table);
    return row;
  };
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let op = "select", given: any, head = false, max = Infinity, sort = "", one = false, cols: string[] | null = null;
    const run = async () => {
      await new Promise((ok) => setImmediate(ok)); // every query lets the other run go on
      if (s.fails.has(table)) return { data: null, error: { message: `${table} did not answer` }, count: null };
      if (s.empty.has(table)) return { data: null, error: null, count: null }; // what supabase-js makes of a 404 without a body
      if (op === "insert") {
        const made = [given].flat().map((r: Row) => insert(table, r));
        if (made.includes(null)) return { data: null, error: { code: "23505", message: "duplicate key" } };
        return { data: one ? made[0] : made, error: null };
      }
      let hit = (db[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (op === "update") { hit.forEach((r) => Object.assign(r, given)); if (hit.length) s.writes.push(table); }
      if (op === "delete") db[table] = (db[table] ?? []).filter((r) => !hit.includes(r));
      const count = hit.length;
      if (sort) hit = [...hit].sort((a, b) => String(a[sort]).localeCompare(String(b[sort])));
      const data = hit.slice(0, max).map((r) => (cols ? Object.fromEntries(cols.map((c) => [c, r[c]])) : { ...r })); // only what was asked for
      return { data: head ? null : one ? data[0] ?? null : data, error: null, count };
    };
    const b: any = {
      select: (c?: string, o?: any) => { head = !!o?.head; cols = c && /^[\w, ]+$/.test(c) ? c.split(",").map((x) => x.trim()) : null; return b; },
      eq: (c: string, v: any) => { filters.push((r) => val(r, c) === v); return b; }, neq: (c: string, v: any) => { filters.push((r) => val(r, c) !== v); return b; },
      in: (c: string, vs: any[]) => { filters.push((r) => vs.includes(val(r, c))); return b; }, is: (c: string, v: any) => { filters.push((r) => (val(r, c) ?? null) === v); return b; },
      gt: (c: string, v: any) => { filters.push((r) => val(r, c) > v); return b; }, gte: (c: string, v: any) => { filters.push((r) => val(r, c) >= v); return b; },
      lt: (c: string, v: any) => { filters.push((r) => val(r, c) < v); return b; }, lte: (c: string, v: any) => { filters.push((r) => val(r, c) <= v); return b; },
      or: () => b, not: () => b, range: () => b, order: (c: string) => { sort ||= c; return b; }, limit: (k: number) => { max = k; return b; },
      insert: (r: any) => { op = "insert"; given = r; return b; }, upsert: (r: any) => { op = "insert"; given = r; return b; },
      update: (r: any) => { op = "update"; given = r; return b; }, delete: () => { op = "delete"; return b; },
      single: () => { one = true; return run(); }, maybeSingle: () => { one = true; return run(); },
      then: (yes: any, no: any) => run().then(yes, no),
    };
    return b;
  };
  s.client = {
    from,
    rpc: async (name: string, a: any) => {
      if (name !== "notification_insert_unless_duplicate") return { data: null, error: null };
      const told = (db.notifications ?? []).some((r) => r.user_id === a.p_row.user_id && a.p_fence.some((f: Row) => f.rule === "causal" && f.causal_event_id === r.metadata?.causal_event_id && r.created_at > f.since));
      return { data: told ? { outcome: "duplicate", reason: "causal_duplicate" } : { outcome: "created", row: insert("notifications", a.p_row) }, error: null };
    },
    auth: { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) },
  };
  return s;
}
function trip(tripId: string, over: Row = {}): Row {
  return { id: tripId, owner_id: ANA, title: "Paris in March", destination_city: "Paris", destination_country: "France", start_date: "2026-03-02", end_date: LAST_DAY, status: "active", timezone: null, visibility: "private", ...over };
}
function seat(trip_id: string, user_id: string, role: string, status = "accepted"): Row { return { trip_id, user_id, role, status }; }
function checkin(trip_id: string, user_id: string): Row { return { trip_id, user_id, status: "arrived", checked_in_at: "2026-03-03T10:00:00Z" }; }

const asked = (s: Store) => (s.db.notifications ?? []).filter((r) => r.event_type === "trip.review_prompt").map((r) => r.user_id).sort();
const credited = (s: Store) => (s.db.passport_contribution_events ?? []).map((r) => r.user_id).sort();
const stamps = (s: Store, who: string) => (s.db.user_stamps ?? []).filter((r) => r.user_id === who).map((r) => SLUGS[s.db.stamp_definitions!.findIndex((d) => d.id === r.stamp_definition_id)]).sort();
const everything = (s: Store) => ({ asked: asked(s), credited: credited(s), ana: stamps(s, ANA), ben: stamps(s, BEN) });
const ALL = { asked: [ANA, BEN], credited: [ANA, BEN], ana: ["first_trip_completed", "good_host", "international_voyager"], ben: ["first_trip_completed", "international_voyager"] };
const NOTHING = { asked: [], credited: [], ana: [], ben: [] };
const run = (s: Store, now = MORNING) => runTripEndAwards(s.client, now);
/** The notices were written two days ago, so the one-day window of the causal key has passed. */
const twoDaysPass = (s: Store) => s.db.notifications!.forEach((r) => { r.created_at = new Date(Date.now() - 48 * HOUR).toISOString(); });

let pushes: Row[] = [], server: http.Server, base = "";
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use("/api", tripsRouter);
  app.use("/api", reviewsRouter);
  await new Promise<void>((ok) => { server = app.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${(server.address() as any).port}/api`; ok(); }); });
});
after(() => new Promise<void>((ok) => server.close(() => ok())));
beforeEach(() => {
  _forgetSettledTrips(); _resetTripPushBudget(); pushes = [];
  _setTestFetch((async (_url: unknown, init: any) => { const sent = JSON.parse(init.body); pushes.push(...[sent].flat()); return { ok: true, status: 200, json: async () => ({ data: [sent].flat().map(() => ({ status: "ok", id: "t" })) }) }; }) as any);
});
afterEach(() => { _setTestFetch(null); _setTestServiceClient(null); _setTestNow(null); });

async function patch(s: Store, body: object): Promise<void> {
  _setTestClient(s.client, true); _setTestServiceClient(s.client);
  const res = await fetch(`${base}/trips/${TRIP}`, { method: "PATCH", headers: { "content-type": "application/json", authorization: `Bearer ${ANA}` }, body: JSON.stringify(body) });
  assert.equal(res.status, 200, await res.text());
  await new Promise((ok) => setTimeout(ok, 400)); // what the route starts and does not wait for
}

it("trip progress counts only checked-in trips and removes already awarded one-shot goals", async () => {
  const s = store({ trips: [trip(TRIP), trip(id(101))] });
  const goals = await tripStampProgress(s.client, ANA);
  assert.deepEqual(goals.map(g => [g.progress_count, g.progress_target]), [[1, 5], [1, 10]]);
  s.db.user_stamps = [{ user_id: ANA, stamp_definition_id: goals[0]!.stamp_definition_id, is_revoked: true }];
  assert.deepEqual((await tripStampProgress(s.client, ANA)).map(g => g.progress_target), [10]);
  s.fails.add("plan_checkins");
  assert.deepEqual(await tripStampProgress(s.client, ANA), []);
});

it("the international preview and direct award require the same trip, arrival and known countries", async () => {
  const s = store({ plan_checkins: [], trips: [trip(TRIP, { status: "completed" })] });
  const input = { userId: ANA, definitionSlug: "international_voyager", sourceType: "trips", sourceId: TRIP };
  const preview = () => checkEligibility(s.client, ANA, input.definitionSlug, "trips", TRIP);
  assert.equal((await preview()).reason, "trip_checkin_required");
  assert.equal((await awardStamp(s.client, input)).reason, "trip_checkin_required");
  s.db.plan_checkins!.push(checkin(TRIP, ANA));
  s.fails.add("profiles");
  assert.equal((await preview()).reason, "home_country_unreadable");
  s.fails.clear();
  assert.equal((await preview()).eligible, true);
  assert.equal((await awardStamp(s.client, { ...input, country: "Canada" })).awarded, false);
  assert.deepEqual(stamps(s, ANA), []);
});

it("International Voyager is personal to each checked-in member and compares country aliases", async () => {
  const s = store();
  s.db.profiles![0]!.home_country = " fr ";
  await run(s);
  assert.deepEqual(stamps(s, ANA), ["first_trip_completed", "good_host"]);
  assert.deepEqual(stamps(s, BEN), ["first_trip_completed", "international_voyager"]);
});

it("an unknown home or destination never earns International Voyager or prevents the other awards", async () => {
  const s = store();
  s.db.profiles![0]!.home_country = null;
  s.db.profiles![1]!.home_country = "Atlantis";
  await run(s);
  assert.deepEqual(stamps(s, ANA), ["first_trip_completed", "good_host"]);
  assert.deepEqual(stamps(s, BEN), ["first_trip_completed"]);
  _forgetSettledTrips();
  const missing = store({ trips: [trip(TRIP, { destination_country: "XX" })] });
  await run(missing);
  assert.deepEqual(stamps(missing, ANA), ["first_trip_completed", "good_host"]);
});

it("the last day is over: everybody accepted is credited and asked, who checked in gets the stamps", async () => {
  const s = store();
  await run(s);
  assert.deepEqual(everything(s), ALL);
  assert.equal(s.db.notifications!.find((r) => r.event_type === "trip.review_prompt")!.actor_id, null, "nobody ended the trip"); assert.deepEqual(s.db.notifications!.filter((r) => r.event_type === "trip.review_prompt").map((r) => r.action_url), [`/review/trip/${TRIP}`, `/review/trip/${TRIP}`], "a tap opens the review");
});

it("once: not by the next run, not after a restart, and not when the one-day window of the notice has passed", async () => {
  const s = store();
  await run(s);
  const writes = s.writes.length;
  await run(s, new Date(MORNING.getTime() + HOUR));
  _forgetSettledTrips();
  await run(s, new Date(MORNING.getTime() + 2 * HOUR));
  twoDaysPass(s); _forgetSettledTrips();
  await run(s, new Date(MORNING.getTime() + 48 * HOUR));
  assert.deepEqual(everything(s), ALL);
  assert.equal(s.writes.length, writes, "nothing is written again");
});

it("two servers at the same moment give nothing twice", async () => {
  const s = store();
  await Promise.all([run(s), run(s)]);
  assert.deepEqual(everything(s), ALL);
});

for (const body of [{ status: "completed" }, { endDate: "2026-03-09" }]) it(`together with PATCH ${JSON.stringify(body)}: nothing twice, whichever comes first`, async () => {
  const first = store();
  await patch(first, body);
  assert.equal(first.db.trips![0]!.status, "completed");
  assert.deepEqual(everything(first), ALL, "the PATCH still gives everything");
  twoDaysPass(first);
  await run(first);
  assert.deepEqual(everything(first), ALL);

  _forgetSettledTrips();
  const later = store();
  await run(later);
  twoDaysPass(later);
  await patch(later, body);
  assert.deepEqual(everything(later), ALL);
});

it("no status is stored and a running share goes on", async () => {
  const share = { id: "share", trip_id: TRIP, user_id: BEN, status: "active", stopped_at: null, expires_at: "2026-03-11T12:00:00Z" };
  const s = store({ trip_crew_location_sessions: [{ ...share }] });
  await run(s);
  assert.deepEqual(everything(s), ALL);
  assert.deepEqual(s.db.trips, [trip(TRIP)]);
  assert.deepEqual(s.db.trip_crew_location_sessions, [share]);
  assert.deepEqual(s.writes.filter((t) => /^trip/.test(t)), []);
});

// The last day ends at midnight in the trip's zone; the run comes nine hours later.
for (const [zone, over] of [["Pacific/Kiritimati", "2026-03-10T10:00:00Z"], ["Pacific/Pago_Pago", "2026-03-11T11:00:00Z"], [null, "2026-03-11T00:00:00Z"], ["No/Such_Zone", "2026-03-11T00:00:00Z"]] as const) {
  it(`the day ends in the trip's own zone: ${zone ?? "none stored, so UTC"}`, async () => {
    const s = store({ trips: [trip(TRIP, { timezone: zone })] });
    const end = Date.parse(over);
    for (const at of [end - 60_000, end, end + 9 * HOUR - 60_000]) { await run(s, new Date(at)); assert.deepEqual(everything(s), NOTHING, new Date(at).toISOString()); }
    await run(s, new Date(end + 9 * HOUR));
    assert.deepEqual(everything(s), ALL);
  });
}

it("the look-back: a trip that ended three days ago is still served, one that ended before that is not", async () => {
  const end = Date.parse("2026-03-11T00:00:00Z");
  const late = store();
  await run(late, new Date(end + TRIP_END_LOOK_BACK_MS));
  assert.deepEqual(everything(late), NOTHING);
  await run(late, new Date(end + TRIP_END_LOOK_BACK_MS + 9 * HOUR));
  assert.deepEqual(everything(late), NOTHING);
  await run(late, new Date(end + TRIP_END_LOOK_BACK_MS - 2 * HOUR - 60_000)); // 21:59, the last minute of the third day
  assert.deepEqual(everything(late), ALL);
});

// The first deploy, a standstill or a failed read: the trip is served late, and still only while it is day there.
for (const [zone, midnight] of [[null, "2026-03-12T00:00:00Z"], ["Asia/Kolkata", "2026-03-11T18:30:00Z"], ["America/Los_Angeles", "2026-03-12T07:00:00Z"]] as const) {
  it(`served late, but only from 09:00 to 22:00 there: ${zone ?? "none stored, so UTC"}`, async () => {
    const at = (hour: number) => new Date(Date.parse(midnight) + hour * HOUR); // the second day after the last one
    const night = store({ trips: [trip(TRIP, { timezone: zone })] });
    for (const hour of [2, 8.99]) { await run(night, at(hour)); assert.deepEqual(everything(night), NOTHING, `${hour}`); }
    assert.deepEqual(pushes, []);
    await run(night, at(9));
    assert.deepEqual(everything(night), ALL);
    assert.equal(pushes.length, 2, "the stamp of each");

    _forgetSettledTrips(); _resetTripPushBudget(); pushes = [];
    const evening = store({ trips: [trip(TRIP, { timezone: zone })] });
    for (const hour of [22, 22.5, 24 + 2]) { await run(evening, at(hour)); assert.deepEqual(everything(evening), NOTHING, `${hour}`); }
    assert.deepEqual(pushes, []);
    await run(evening, at(24 + 9));
    assert.deepEqual(everything(evening), ALL);
  });
}

async function review(s: Store, who: string): Promise<{ status: number; error?: string }> {
  _setTestClient(s.client, true); _setTestServiceClient(s.client);
  const res = await fetch(`${base}/reviews`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${who}` }, body: JSON.stringify({ entityType: "trip", entityId: TRIP, rating: 5 }) });
  const text = await res.text();
  return { status: res.status, ...(res.status === 201 ? {} : { error: /review_not_eligible/.exec(text)?.[0] }) };
}
const REFUSED = { status: 403, error: "review_not_eligible" };

it("who was asked can send the review, though the trip is stored as active; nobody else can", async () => {
  for (const status of ["active", "upcoming", "planning", "completed"]) {
    _forgetSettledTrips();
    const s = store({ trips: [trip(TRIP, { status })] });
    await run(s);
    assert.deepEqual(asked(s), [ANA, BEN]);
    for (const who of asked(s)) assert.deepEqual(await review(s, who), { status: 201 }, `${status} ${who}`);
    assert.deepEqual(await review(s, CAM), REFUSED, "not on the trip");
    assert.equal(s.db.trips![0]!.status, status, "nothing is stored");
  }
  for (const seatOfBen of [seat(TRIP, BEN, "member", "invited"), seat(TRIP, BEN, "member", "left"), seat(TRIP, BEN, "member", "removed"), seat(TRIP, BEN, "invited")]) {
    assert.deepEqual(await review(store({ trip_members: [seat(TRIP, ANA, "owner"), seatOfBen] }), BEN), REFUSED, JSON.stringify(seatOfBen));
  }
});

it("no review before the last day is over in the trip's zone, nor for a cancelled, archived or unfinished trip", async () => {
  const today = todayInTimezone("Pacific/Pago_Pago");
  assert.deepEqual(await review(store({ trips: [trip(TRIP, { end_date: today, timezone: "Pacific/Pago_Pago" })] }), BEN), REFUSED);
  assert.deepEqual(await review(store({ trips: [trip(TRIP, { end_date: today, timezone: "Pacific/Kiritimati" })] }), BEN), { status: 201 }, "there the same day is over");
  for (const over of [{ status: "cancelled" }, { status: "archived" }, { status: "draft" }, { end_date: null }]) {
    assert.deepEqual(await review(store({ trips: [trip(TRIP, over)] }), BEN), REFUSED, JSON.stringify(over));
  }
});

it("a trip or a place on it that cannot be read is 'try again', not 'you were not there'", async () => {
  for (const table of ["trips", "trip_members"]) {
    const s = store();
    s.fails.add(table);
    assert.equal((await review(s, BEN)).status, 503, table);
    assert.equal(s.db.reviews, undefined);
  }
  const s = store();
  s.empty.add("trips");
  assert.equal((await review(s, BEN)).status, 503, "no error and no data");
});

it("switching it on asks nobody about old trips, and a trip without a last day or still running gives nothing", async () => {
  const trips = [trip(id(101), { end_date: "2025-03-10" }), trip(id(102), { end_date: "2026-03-07" }), trip(id(103), { end_date: null }), trip(id(104), { end_date: "2026-03-11" }), trip(id(105), { end_date: "2025-01-01", status: "completed" })];
  const s = store({ trips, trip_members: trips.map((t) => seat(t.id, ANA, "owner")), plan_checkins: trips.map((t) => checkin(t.id, ANA)) });
  await run(s);
  assert.deepEqual(everything(s), NOTHING);
});

for (const status of ["draft", "cancelled", "archived"]) it(`a trip that is ${status} gives nothing`, async () => {
  const s = store({ trips: [trip(TRIP, { status })] });
  await run(s);
  assert.deepEqual(everything(s), NOTHING);
});

for (const status of ["planning", "upcoming", "completed"]) it(`a stored '${status}' is served like 'active'`, async () => {
  const s = store({ trips: [trip(TRIP, { status })] });
  await run(s);
  assert.deepEqual(everything(s), ALL);
});

it("only accepted people: invited, left and removed ones get nothing, though they checked in", async () => {
  for (const status of ["invited", "left", "removed", "declined"]) {
    _forgetSettledTrips();
    const s = store({ trip_members: [seat(TRIP, ANA, "owner"), seat(TRIP, BEN, "member", status)] });
    await run(s);
    assert.deepEqual([asked(s), credited(s), stamps(s, BEN)], [[ANA], [ANA], []], status);
    assert.ok(stamps(s, ANA).includes("solo_traveler"), status);
  }
});

it("without a check-in there is no stamp; the credit and the question come as before", async () => {
  const s = store({ plan_checkins: [checkin(TRIP, ANA), checkin(id(555), BEN)] });
  await run(s);
  assert.deepEqual(everything(s), { ...ALL, ben: [] });
});

it("a trip that was written down after its last day gives no credit; one from its last day does", async () => {
  // Ten in the morning in UTC on the 11th: still the 10th in Pago Pago, and the 12th already for a day that ended there.
  for (const [created_at, timezone, counts] of [
    ["2026-03-11T00:00:00Z", null, false], ["2026-03-10T23:59:59Z", null, true], ["2026-01-05T08:00:00Z", null, true],
    ["2026-03-10T10:00:00Z", "Pacific/Kiritimati", false], ["2026-03-10T09:59:59Z", "Pacific/Kiritimati", true],
    ["2026-03-11T10:59:59Z", "Pacific/Pago_Pago", true], ["2026-03-11T11:00:00Z", "Pacific/Pago_Pago", false],
  ] as const) {
    _forgetSettledTrips();
    const s = store({ trips: [trip(TRIP, { created_at, timezone })] });
    await run(s, new Date("2026-03-12T10:00:00Z")); // 23:00 the evening before in Pago Pago: not served
    await run(s, new Date("2026-03-12T21:00:00Z"));
    assert.deepEqual(everything(s), counts ? ALL : { ...ALL, credited: [] }, `${created_at} ${timezone}`);
  }
});

it("thirty trips written down today for yesterday make nobody a contributor", async () => {
  const trips = Array.from({ length: 30 }, (_, i) => trip(id(200 + i), { created_at: "2026-03-11T08:00:00Z", status: "completed" }));
  const s = store({ trips, trip_members: trips.map((t) => seat(t.id, ANA, "owner")), plan_checkins: [] });
  await run(s);
  assert.deepEqual([credited(s), stamps(s, ANA)], [[], []]);
  await run(s, new Date(MORNING.getTime() + HOUR));
  assert.deepEqual(credited(s), []);
});

it("the PATCH that ends a trip by hand follows the same rule", async () => {
  for (const [created_at, expected] of [["2026-03-11T08:00:00Z", []], ["2026-03-01T08:00:00Z", [ANA, BEN]]] as const) {
    const s = store({ trips: [trip(TRIP, { created_at })] });
    await patch(s, { status: "completed" });
    assert.deepEqual([asked(s), credited(s)], [[ANA, BEN], expected], created_at);
  }
});

it("trips or members that cannot be read give nothing, and the next run gives everything", async () => {
  for (const table of ["trips", "trip_members"]) {
    _forgetSettledTrips();
    const s = store();
    s.fails.add(table);
    await run(s);
    assert.deepEqual(everything(s), NOTHING, table);
    s.fails.clear();
    await run(s);
    assert.deepEqual(everything(s), ALL, table);
  }
});

it("unknown who has the question or the credit: nobody is asked or credited until it can be read", async () => {
  for (const table of ["notifications", "passport_contribution_events"]) {
    _forgetSettledTrips();
    const s = store();
    s.fails.add(table);
    await run(s);
    assert.deepEqual([asked(s), credited(s)], [[], []], table);
    s.fails.clear();
    await run(s);
    assert.deepEqual(everything(s), ALL, table);
  }
});

it("a check-in or a stamp table that cannot be read gives no stamp, and the next run gives it", async () => {
  for (const table of ["plan_checkins", "stamp_award_events", "stamp_definitions"]) {
    _forgetSettledTrips();
    const s = store();
    s.fails.add(table);
    await run(s);
    assert.deepEqual([stamps(s, ANA), stamps(s, BEN)], [[], []], table);
    s.fails.clear();
    await run(s);
    assert.deepEqual(everything(s), ALL, table);
  }
});

it("an answer without an error and without data gives nothing from that table, and the next run gives everything once", async () => {
  for (const table of ["trips", "trip_members", "notifications", "passport_contribution_events", "plan_checkins", "passport_stamps", "stamp_definitions", "feature_flags"]) {
    _forgetSettledTrips();
    const s = store();
    s.empty.add(table);
    await run(s);
    if (["trips", "trip_members"].includes(table)) assert.deepEqual(everything(s), NOTHING, table);
    if (["notifications", "passport_contribution_events"].includes(table)) assert.deepEqual([asked(s), credited(s)], [[], []], table);
    if (["plan_checkins", "stamp_definitions", "feature_flags"].includes(table)) assert.deepEqual([stamps(s, ANA), stamps(s, BEN)], [[], []], table);
    s.empty.clear();
    for (const hours of [1, 2]) { await run(s, new Date(MORNING.getTime() + hours * HOUR)); assert.deepEqual(everything(s), ALL, table); }
  }
});

it("one run has a limit; the rest follows, and nobody is passed over", async () => {
  const trips = Array.from({ length: 510 }, (_, i) => trip(id(1000 + i)));
  const s = store({ trips, trip_members: trips.map((t) => seat(t.id, ANA, "owner")), plan_checkins: [] });
  for (const total of [TRIP_END_MAX_PER_RUN, 2 * TRIP_END_MAX_PER_RUN, 510]) { await run(s); assert.equal(asked(s).length, total); }
  assert.equal(new Set(s.db.notifications!.map((r) => r.source_id)).size, 510);
});

it("trips that fail every time do not keep the others out of the limit", async () => {
  const trips = Array.from({ length: TRIP_END_MAX_PER_RUN + 1 }, (_, i) => trip(id(1000 + i), i === TRIP_END_MAX_PER_RUN ? {} : { end_date: "2026-03-09" }));
  const s = store({ trips, trip_members: trips.map((t) => seat(t.id, ANA, "owner")), plan_checkins: [], feature_flags: [] });
  await run(s); await run(s); // the switch of the credits is off, so no trip ever has everything
  assert.deepEqual([asked(s).length, credited(s).length], [TRIP_END_MAX_PER_RUN + 1, 0]);
});

it("the milestones count trips that are over by their dates, with a check-in", async () => {
  const more = [201, 202, 203, 204].map((n) => trip(id(n), { end_date: "2025-05-05" }));
  const milestone = async (over: Record<string, Row[]>) => { _forgetSettledTrips(); const s = store({ trips: [trip(TRIP), ...more], ...over }); await run(s); return stamps(s, ANA).includes("road_warrior"); };
  const taken = [trip(TRIP), ...more].map((t) => checkin(t.id, ANA));
  assert.equal(await milestone({ plan_checkins: taken }), true, "five trips, none stored as completed");
  assert.equal(await milestone({ plan_checkins: taken.slice(0, 4) }), false, "one of the five without a check-in");
  for (const last of [{ end_date: "2099-01-01" }, { end_date: null }, { status: "cancelled" }, { status: "archived" }, { status: "draft" }]) {
    assert.equal(await milestone({ plan_checkins: taken, trips: [trip(TRIP), ...more.slice(1), { ...more[0]!, ...last }] }), false, JSON.stringify(last));
  }
  const s = store({ trips: [trip(TRIP), { ...more[0]!, status: "completed", end_date: null }], plan_checkins: taken });
  assert.deepEqual(await countEvidencedCompletedTrips(s.client, ANA), { count: 2, error: null }, "a stored 'completed' counts as before");
});

it("the question is never pushed; the push for a stamp respects the person's quiet hours", async () => {
  const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
  const nowMs = Date.now();
  const quiet = { user_id: ANA, quiet_hours_enabled: true, quiet_start: hhmm(nowMs - 2 * HOUR), quiet_end: hhmm(nowMs + 2 * HOUR), timezone: "UTC" };
  const s = store({ notification_preferences: [quiet] });
  await run(s);
  assert.deepEqual(everything(s), ALL);
  assert.deepEqual(pushes.map((p) => p.to), [`ExponentPushToken[${BEN}]`], JSON.stringify(pushes));
  assert.notEqual(pushes[0]!.title, "How was the trip?");
});

it("the hourly reminder scheduler runs it, also when the reminders fail", async () => {
  const s = store();
  const from = s.client.from;
  let reads = 0;
  s.client.from = (table: string) => { if (table === "trips" && ++reads <= 1) throw new Error("the reminders broke"); return from(table); };
  _setTestServiceClient(s.client); _setTestNow(MORNING.getTime());
  await pollOnce();
  assert.deepEqual(everything(s), ALL);
});

it("a co-host took part like everybody else, and whoever travelled with one did not travel alone", async () => {
  const s = store({ trip_members: [seat(TRIP, ANA, "owner"), seat(TRIP, BEN, "co_host")] });
  await run(s);
  assert.deepEqual(everything(s), ALL);
});

it("a viewer only watches the trip: not counted, credited or asked, and whoever travelled alone travelled alone", async () => {
  const s = store({ trip_members: [seat(TRIP, ANA, "owner"), seat(TRIP, BEN, "viewer"), seat(TRIP, CAM, "viewer")] });
  await run(s);
  assert.deepEqual(everything(s), { asked: [ANA], credited: [ANA], ana: ["first_trip_completed", "international_voyager", "solo_traveler"], ben: [] });
  _forgetSettledTrips();
  const byHand = store({ trip_members: [seat(TRIP, ANA, "owner"), seat(TRIP, BEN, "viewer")] });
  await patch(byHand, { status: "completed" });
  assert.deepEqual(everything(byHand), { asked: [ANA], credited: [ANA], ana: ["first_trip_completed", "international_voyager", "solo_traveler"], ben: [] });
});

it("who was removed and got only the record of the trip back is neither counted, credited nor asked", async () => {
  const s = store({ trip_members: [seat(TRIP, ANA, "owner"), { ...seat(TRIP, BEN, "member"), permissions: { access: "retained_record_only" } }] });
  await run(s);
  assert.deepEqual(everything(s), { asked: [ANA], credited: [ANA], ana: ["first_trip_completed", "international_voyager", "solo_traveler"], ben: [] });
});

it("an invitation nobody answered is stored as accepted and gives nothing", async () => {
  const s = store({ trip_members: [seat(TRIP, ANA, "owner"), seat(TRIP, BEN, "invited")] });
  await run(s);
  assert.deepEqual(everything(s), { asked: [ANA], credited: [ANA], ana: ["first_trip_completed", "international_voyager", "solo_traveler"], ben: [] });
});
