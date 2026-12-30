/**
 * Reviewed venue schedules: exact boundaries, overnight and DST days, changes
 * and withdrawal between listing and acceptance, and unavailable schedules.
 * Claims and limits: docs/qualification/claude-venue-schedules-dec18.md.
 *
 * Run: node --import tsx/esm --test src/test/venueSchedules.test.ts
 */
import { describe, it, before, beforeEach, after, mock } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";

import app from "../app.js";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { buildTripOpportunityProjection, _resetOpportunityPortfolios } from "../domain/trips/projections/TripOpportunityProjection.js";
import { compileExperiences, openMinutesAfterArrival } from "../domain/trips/services/TripExperienceCompiler.js";
import { reviewedVenueHours } from "../domain/trips/services/ReviewedVenueHours.js";
import { _resetTripDecisionLedger } from "../domain/trips/services/TripDecisionLedger.js";
import { makeClient, base } from "./tripHealthProjection.test.js";

type Row = Record<string, any>;
const TRIP = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const OWNER = "11111111-1111-1111-1111-111111111111";
const VENUE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const NEIGHBOUR = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc";
const IDEA = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const T = (hhmm: string, day = "13") => `2026-09-${day}T${hhmm}:00.000Z`;
const NOW = new Date(T("12:00"));
const REVIEWS = "trip_opportunity_place_reviews";
const MIN = 60_000;

const idea = (id: string, over: Row = {}): Row => ({ id, trip_id: TRIP, user_id: OWNER, place_id: VENUE, place_name: id, place_type: "museum", lat: 48.86, lng: 2.36, ...over });
const day = { zone: "UTC", from: T("00:00"), until: T("00:00", "14") };
const schedule = (opensAt: string, closesAt: string) => ({ ...day, windows: [{ opensAt, closesAt }] });
const CLOSED = { ...day, windows: [] };
const review = (opening_hours: unknown, over: Row = {}): Row => ({ place_id: VENUE, verified: [], party: 2, starts_s: 0, ends_s: 2_000_000_000, observed_s: 0, until_s: 2_000_000_000, opening_hours, ...over });
function trip(ideas: Row[], reviews: Row[]): Record<string, Row[]> {
  return { ...base(), trip_stages: [{ id: "st1", trip_id: TRIP, sequence: 1, starts_at: T("00:00", "12"), ends_at: T("23:59", "15") }], trip_saved_places: ideas, [REVIEWS]: reviews };
}
/** Answer one table's read from `answer(ids, call)`; everything else stays the fixture's. */
function override(client: any, table: string, answer: (ids: string[], call: number) => { data: any; error: any }) {
  const from = client.from.bind(client); let calls = 0;
  client.from = (name: string) => {
    if (name !== table) return from(name);
    let ids: string[] = [];
    const q: any = { select: () => q, in: (_c: string, v: string[]) => { ids = v; return q; }, limit: () => Promise.resolve(answer(ids, calls++)) };
    return q;
  };
  return client;
}
async function compileTrip(client: any, now = NOW) {
  const built = await buildTripOpportunityProjection(client, TRIP, OWNER, { now });
  assert.ok(built.ok, JSON.stringify(built));
  const w = built.projection.windows.find((x) => x.windowId === "fw:A:B")!;
  return new Map([...w.executable, ...w.uncertain, ...w.notExecutable].map((e) => [e.candidateId, e]));
}
beforeEach(() => { _resetOpportunityPortfolios(); _resetTripDecisionLedger(); });

describe("a dated schedule is judged on exact instants", () => {
  /** A visit arriving at `at` with no travel: 30 min minimum, 60 ideal, 15 min queue. */
  function visit(hours: unknown, at: string, over: Row = {}) {
    const w: any = { id: "w", position: "between", beginsAt: at, endsAt: new Date(Date.parse(at) + 6 * 60 * MIN).toISOString(), durationMinutes: 360, origin: null, requiredDestination: null, participants: ["me"], hardConstraints: [], confidence: "HIGH", certified: true, reservedMinutes: 0 };
    return compileExperiences({
      now: Date.parse(at), window: w, origin: { lat: 0, lng: 0 }, participants: [{ userId: "me" }], liveSignals: [], goals: [], preferences: {}, nextCommitment: null,
      travel: { minutes: () => ({ minutes: 0, mode: "walk" }) },
      candidates: [{ id: "c", placeId: VENUE, name: "Venue", placeType: "museum", point: { lat: 0, lng: 0 }, source: "test", reviewedHours: reviewedVenueHours.parse(hours), liveConditions: { queueWaitMinutes: 15 }, properties: { minimumMinutes: 30, idealMinutes: 60 }, ...over }],
    }).experiences[0]!;
  }
  const at = (ms: number) => new Date(ms).toISOString();
  it("uses the dated holiday hours, then restores ordinary hours and retires a withdrawn listing", () => {
    // A synthetic winter listing. The reviewer supplies dated openings, including
    // the short day and omitting the closed day, all within the 64-window limit.
    const from = "2026-12-28T00:00:00-07:00", until = "2027-03-01T00:00:00-07:00";
    const windows = [];
    for (let t = Date.parse(from); t < Date.parse(until); t += 1440 * MIN) {
      const date = at(t).slice(0, 10);
      if (date === "2027-01-01") continue;
      const close = date === "2026-12-31" ? "13:00" : "16:30";
      windows.push({ opensAt: date + "T09:00:00-07:00", closesAt: date + "T" + close + ":00-07:00" });
    }
    const hours = reviewedVenueHours.parse({ zone: "America/Denver", from, until, windows });
    assert.equal(hours.windows.length, 62);
    assert.equal(reviewedVenueHours.safeParse({ ...hours, from: from.replace("-07:", "-06:") }).success, false);
    // Independent minute grid starting on Monday, December 28. This interval has no DST change.
    for (let day = 0; day < 63; day++) {
      const end = day === 3 ? 780 : day === 4 ? 0 : 990;
      for (let m = 0; m < 1440; m++) {
        const time = Date.parse(from) + (day * 1440 + m) * MIN;
        assert.equal(openMinutesAfterArrival(hours.windows, time), m >= 540 && m < end ? end - m : 0,
          `day ${day}, minute ${m}`);
      }
    }
    const check = (time: string) => visit(hours, time + ":00-07:00");
    assert.equal(check("2026-12-31T12:15").verdict, "EXECUTABLE");
    assert.ok(check("2026-12-31T12:16").reasonCodes.includes("EXPERIENCE_CLOSES_DURING_STAY"));
    for (const time of ["2026-12-31T13:00", "2027-01-01T12:00"]) {
      assert.ok(check(time).reasonCodes.includes("EXPERIENCE_CLOSED_BEFORE_ARRIVAL"));
    }
    const normal = "2027-01-02T15:45:00-07:00";
    // Even a park, normally eligible without a schedule, loses eligibility after withdrawal.
    const park = { placeType: "park", name: "Synthetic garden" };
    assert.equal(visit(hours, normal, park).verdict, "EXECUTABLE");
    const withdrawn = visit(hours, normal, { ...park, reviewedHours: undefined, reviewLapsed: true });
    assert.equal(withdrawn.verdict, "UNCERTAIN");
    assert.ok(withdrawn.reasonCodes.includes("EXPERIENCE_HOURS_UNKNOWN"));
  });
  it("open is inclusive, close is exclusive, and the queue plus the minimum stay must fit to the second", () => {
    const open = Date.parse(T("10:00")), close = Date.parse(T("18:00"));
    const h = schedule(at(open), at(close));
    assert.equal(visit(h, at(open)).verdict, "EXECUTABLE");
    assert.equal(visit(h, at(open - 1000)).reasonCodes[0], "EXPERIENCE_CLOSED_BEFORE_ARRIVAL");
    const last = visit(h, at(close - 45 * MIN));
    assert.equal(last.verdict, "EXECUTABLE"); assert.equal(last.stayMinutes, 30); assert.equal(last.leaveBy, at(close));
    assert.ok(visit(h, at(close - 45 * MIN + 1000)).reasonCodes.includes("EXPERIENCE_CLOSES_DURING_STAY"));
    assert.ok(visit(h, at(close)).reasonCodes.includes("EXPERIENCE_CLOSED_BEFORE_ARRIVAL"));
  });
  it("the review's own edges are unknown, not closed: before it, at its end, and a visit its end cuts off", () => {
    const h = { zone: "UTC", from: T("09:00"), until: T("18:00"), windows: [{ opensAt: T("09:00"), closesAt: T("18:00") }] };
    for (const arrive of [T("08:59"), T("18:00"), T("17:16")]) {
      const e = visit(h, arrive);
      assert.equal(e.verdict, "UNCERTAIN", arrive); assert.ok(e.reasonCodes.includes("EXPERIENCE_HOURS_UNKNOWN"), arrive);
    }
    assert.equal(visit(h, T("17:15")).verdict, "EXECUTABLE");
  });
  it("a lunch gap closes the venue; touching windows do not", () => {
    const split = (reopen: string) => ({ ...day, windows: [{ opensAt: T("14:00"), closesAt: T("18:00") }, { opensAt: T("09:00"), closesAt: reopen }] });
    assert.ok(visit(split(T("12:00")), T("11:30")).reasonCodes.includes("EXPERIENCE_CLOSES_DURING_STAY"));
    assert.ok(visit(split(T("12:00")), T("12:30")).reasonCodes.includes("EXPERIENCE_CLOSED_BEFORE_ARRIVAL"));
    assert.equal(visit(split(T("14:00")), T("13:30")).stayMinutes, 60);
  });
  it("an overnight opening across the spring gap is an hour shorter, and across the fall fold an hour longer", () => {
    const night = (from: string, until: string, opensAt: string, closesAt: string) => ({ zone: "America/New_York", from, until, windows: [{ opensAt, closesAt }] });
    // 23:00 EST to 04:00 EDT is four hours, not five.
    const spring = night("2026-03-07T12:00:00-05:00", "2026-03-08T12:00:00-04:00", "2026-03-07T23:00:00-05:00", "2026-03-08T04:00:00-04:00");
    assert.equal(visit(spring, "2026-03-08T07:15:00.000Z").verdict, "EXECUTABLE"); // 03:15 EDT, 45 min left
    assert.equal(visit(spring, "2026-03-08T08:00:00.000Z").verdict, "NOT_EXECUTABLE"); // 04:00 EDT
    // 23:00 EDT to 01:30 EST is three and a half hours; both 01:15s are inside, each by its own offset.
    const fall = night("2026-10-31T12:00:00-04:00", "2026-11-01T12:00:00-05:00", "2026-10-31T23:00:00-04:00", "2026-11-01T01:30:00-05:00");
    assert.equal(visit(fall, "2026-11-01T05:15:00.000Z").stayMinutes, 60); // first 01:15
    assert.equal(visit(fall, "2026-11-01T06:15:00.000Z").verdict, "NOT_EXECUTABLE"); // second 01:15: 15 min left
    // A half-hour shift: 02:15 does not exist on Lord Howe Island that night.
    const howe = { zone: "Australia/Lord_Howe", from: "2026-10-03T12:00:00+10:30", until: "2026-10-04T12:00:00+11:00" };
    assert.equal(reviewedVenueHours.safeParse({ ...howe, windows: [{ opensAt: "2026-10-04T02:15:00+10:30", closesAt: "2026-10-04T05:00:00+11:00" }] }).success, false);
    assert.equal(reviewedVenueHours.safeParse({ ...howe, windows: [{ opensAt: "2026-10-04T02:30:00+11:00", closesAt: "2026-10-04T05:00:00+11:00" }] }).success, true);
  });
});

describe("an unavailable schedule is unknown, never open and never closed", () => {
  it("a failed read is not 'no hours': an open-air place stops being offered, and a museum is not called closed", async () => {
    const tables = trip([idea("park", { place_type: "park" }), idea("museum", { place_id: NEIGHBOUR })], []);
    for (const answer of [{ data: null, error: { code: "57014" } }, { data: null, error: { code: "SCHEMA_UNKNOWN" } }, { data: null, error: null }]) {
      const got = await compileTrip(override(makeClient(tables), REVIEWS, () => answer));
      for (const id of ["park", "museum"]) {
        assert.equal(got.get(id)!.verdict, "UNCERTAIN", `${id} ${JSON.stringify(answer)}`);
        assert.ok(got.get(id)!.reasonCodes.includes("EXPERIENCE_HOURS_UNKNOWN"));
        assert.match(got.get(id)!.explanation.join(" "), /could not be read/);
        assert.equal(got.get(id)!.openingWindows, null);
      }
    }
    // Nobody reviewed the park, or 4335 is not there: the recorded open-air exception, with no hours claimed.
    for (const answer of [{ data: [], error: null }, { data: null, error: { code: "PGRST205" } }]) {
      const got = await compileTrip(override(makeClient(tables), REVIEWS, () => answer));
      assert.equal(got.get("park")!.verdict, "EXECUTABLE"); assert.equal(got.get("park")!.openingWindows, null);
      assert.equal(got.get("museum")!.verdict, "UNCERTAIN");
      assert.match(got.get("museum")!.explanation.join(" "), /are not known/);
    }
  });
  it("a schedule that fails validation is unread, not absent", async () => {
    const bad = { ...CLOSED, zone: "Invalid/Zone" };
    const got = await compileTrip(makeClient(trip([idea("park", { place_type: "park" })], [review(bad)])));
    assert.equal(got.get("park")!.verdict, "UNCERTAIN"); assert.match(got.get("park")!.explanation.join(" "), /could not be read/);
  });
  it("every saved place is read, 128 at a time: a reviewed closure past the first batch still closes the place", async () => {
    const id = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const ideas = Array.from({ length: 300 }, (_, i) => idea(`p${i}`, { place_id: id(i), place_type: "park" }));
    const tables = trip(ideas, ideas.map((x) => review(CLOSED, { place_id: x.place_id })));
    const sizes: number[] = [];
    const rowsFor = (ids: string[]) => ({ data: tables[REVIEWS]!.filter((r) => ids.includes(r.place_id)), error: null });
    const all = await compileTrip(override(makeClient(tables), REVIEWS, (ids) => { sizes.push(ids.length); return rowsFor(ids); }));
    assert.deepEqual([...all.values()].filter((e) => e.verdict !== "NOT_EXECUTABLE").map((e) => e.candidateId), []);
    assert.deepEqual(sizes, [128, 128, 44]);
    // One batch fails: only its places are unread, and none of them is offered.
    const part = await compileTrip(override(makeClient(tables), REVIEWS, (ids, call) => call === 1 ? { data: null, error: { code: "57014" } } : rowsFor(ids)));
    const verdicts = (from: number, to: number) => [...new Set(ideas.slice(from, to).map((x) => part.get(x.id)!.verdict))];
    assert.deepEqual([verdicts(0, 128), verdicts(128, 256), verdicts(256, 300)], [["NOT_EXECUTABLE"], ["UNCERTAIN"], ["NOT_EXECUTABLE"]]);
  });
  it("hours belong to one canonical place, whatever case its saved id has; a neighbour's schedule and a bookable slot supply none", async () => {
    const open = schedule(T("08:00"), T("20:00"));
    const tables = trip([idea("museum", { place_id: VENUE.toUpperCase() }), idea("next door", { place_id: NEIGHBOUR })], [review(open)]);
    tables.availability_slots = [{ place_id: NEIGHBOUR, starts_at: T("12:00"), ends_at: T("15:00"), status: "open" }];
    // PostgreSQL compares uuids by value and returns them in lower case.
    const client = override(makeClient(tables), REVIEWS, (ids) => ({ data: ids.some((x) => x.toLowerCase() === VENUE) ? [review(open)] : [], error: null }));
    const got = await compileTrip(client);
    assert.equal(got.get("next door")!.verdict, "UNCERTAIN"); assert.equal(got.get("next door")!.openingWindows, null);
    assert.equal(got.get("museum")!.verdict, "EXECUTABLE");
  });
});

describe("a schedule that changes between display and acceptance", () => {
  let server: Server; let port = 0; let tables: Record<string, Row[]>; let written: Row[] = [];
  before(async () => {
    await new Promise<void>((r) => { server = createServer(app); server.listen(0, "127.0.0.1", () => { port = (server.address() as any).port; r(); }); });
    mock.timers.enable({ apis: ["Date"], now: NOW.getTime() });
  });
  after(() => { mock.timers.reset(); server.close(); });
  function install(client: any = makeClient(tables)) {
    client.rpc = async (fn: string, args: Row) => {
      if (fn !== "trip_kernel_execute") return { data: null, error: null };
      written.push(args.p_command);
      return { data: { ok: true, duplicate: false, version: 10, event_id: 7, sequence: 3, result: { id: "plan" }, contract_version: 2 }, error: null };
    };
    _setTestClient(client, true); _setTestServiceClient(client);
  }
  beforeEach(() => { written = []; });
  async function call(method: string, path: string, body?: unknown) {
    const res = await fetch(`http://127.0.0.1:${port}/api/trips/${TRIP}/${path}`, { method, headers: { Authorization: "Bearer owner-token", "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: await res.json() as any };
  }
  const listed = async () => {
    const menu = await call("GET", "opportunities");
    return menu.body.windows.find((w: Row) => w.windowId === "fw:A:B").executable[0] as Row;
  };
  const accept = (id: string) => call("POST", `opportunities/${encodeURIComponent(id)}/accept`, {});

  it("a closure, an earlier closing, a withdrawn or expired review and a lost view permission all refuse with no write; an accepted visit is cut to the current closing, not the one displayed", async () => {
    tables = trip([idea(IDEA)], [review(schedule(T("08:00"), T("20:00")))]);
    install();
    const shown = await listed();
    for (const [changed, reason] of [
      [[review(CLOSED)], "EXPERIENCE_CLOSED_BEFORE_ARRIVAL"],
      [[review(schedule(T("14:00"), T("20:00")))], "EXPERIENCE_CLOSED_BEFORE_ARRIVAL"],
      [[review(schedule(T("08:00"), T("12:20")))], "EXPERIENCE_CLOSES_DURING_STAY"],
      [[review(null)], "EXPERIENCE_HOURS_UNKNOWN"],
      [[review(schedule(T("08:00"), T("20:00")), { until_s: NOW.getTime() / 1000 })], "EXPERIENCE_HOURS_UNKNOWN"],
      [[], "EXPERIENCE_HOURS_UNKNOWN"], // hidden, merged or deleted: the view no longer returns the row
    ] as const) {
      tables[REVIEWS] = [...changed];
      const refused = await accept(shown.id);
      assert.equal(refused.status, 409, reason); assert.ok(refused.body.reasonCodes.includes(reason), JSON.stringify(refused.body));
    }
    install(override(makeClient(tables), REVIEWS, () => ({ data: null, error: { code: "42501" } })));
    assert.equal((await accept(shown.id)).status, 409);
    assert.equal(written.length, 0, JSON.stringify(written));
    const closes = new Date(Date.parse(shown.arriveAt) + 40 * MIN).toISOString();
    tables[REVIEWS] = [review(schedule(T("08:00"), closes))]; install();
    assert.equal((await accept(shown.id)).status, 201);
    assert.equal(written.length, 1);
    assert.equal(written[0]!.payload.ends_at, closes); assert.notEqual(written[0]!.payload.ends_at, shown.leaveBy);
  });

  it("a park whose review cannot be read at acceptance is refused, not written", async () => {
    tables = trip([idea(IDEA, { place_type: "park" })], []); install();
    const shown = await listed();
    install(override(makeClient(tables), REVIEWS, () => ({ data: null, error: { code: "57014" } })));
    const refused = await accept(shown.id);
    assert.equal(refused.status, 409); assert.deepEqual(written, []);
  });

  it("west of UTC, an accepted visit belongs to the previous local day", async () => {
    mock.timers.setTime(Date.parse(T("10:30")));
    try {
      tables = trip([idea(IDEA)], [review({ zone: "Pacific/Pago_Pago", from: "2026-09-12T12:00:00-11:00", until: "2026-09-13T06:00:00-11:00",
        windows: [{ opensAt: "2026-09-12T20:00:00-11:00", closesAt: "2026-09-13T03:00:00-11:00" }] })]);
      tables.trips![0]!.timezone = "Pacific/Pago_Pago"; install();
      const shown = await listed();
      assert.equal(shown.arriveAt.slice(0, 10), "2026-09-13");
      assert.equal((await accept(shown.id)).status, 201);
      assert.equal(written[0]!.payload.day_date, "2026-09-12");
    } finally { mock.timers.setTime(NOW.getTime()); }
  });

  it("an open-air place is offered and accepted without a review only if it was never reviewed and the registry still lists it (D5-1)", async () => {
    const PROPOSAL = "dddddddd-dddd-4ddd-8ddd-ddddddddddde";
    let n = 0;
    const take = () => call("POST", "commands", { type: "ACCEPT_PROPOSAL", idempotency_key: `park${n++}`, payload: { proposal_id: PROPOSAL } });
    const place = (over: Row = {}): Row => ({ id: VENUE, status: "active", moderation_status: "visible", merged_into_place_id: null, ...over });
    const visit = { kind: "place", object_id: VENUE, place_id: VENUE };
    const setUp = (places: Row[], visits: Row[], reviews: Row[] = []) => {
      tables = trip([idea(IDEA, { place_type: "park" })], reviews);
      Object.assign(tables, { places: [...tables.places!, ...places], discovery_menu_visits: visits, trip_proposals: [{ id: PROPOSAL, trip_id: TRIP, status: "pending",
        payload_json: { source: "replan", op: "add", title: "Park", experienceId: `fw:A:B:${IDEA}`, plan: { title: "Park", starts_at: T("13:00"), ends_at: T("14:30") } } }] });
    };
    for (const [name, places, visits, reviews] of [["never reviewed", [place()], [], []], ["not in the registry", [], [], []], ["only never confirmed", [place({ status: "unverified" })], [], []],
      ["reviewed now, without hours", [place()], [visit], [review(null)]]] as [string, Row[], Row[], Row[]][]) {
      setUp(places, visits, reviews);
      assert.equal((await compileTrip(makeClient(tables))).get(IDEA)?.verdict, "EXECUTABLE", name);
      install(); assert.equal((await take()).status, 200, name);
    }
    written.length = 0;
    for (const [name, places, visits, reviews] of [["closed", [place({ status: "closed" })], [], []], ["closed for now", [place({ status: "temporarily_closed" })], [], []],
      ["withheld", [place({ moderation_status: "withheld" })], [], []], ["merged", [place({ merged_into_place_id: NEIGHBOUR })], [], []],
      ["review withdrawn", [place()], [visit], []], ["review expired", [place()], [visit], [review(null, { until_s: NOW.getTime() / 1000 })]]] as [string, Row[], Row[], Row[]][]) {
      setUp(places, visits, reviews);
      const shown = (await compileTrip(makeClient(tables))).get(IDEA)!;
      assert.notEqual(shown.verdict, "EXECUTABLE", name); assert.ok(shown.reasonCodes.includes("EXPERIENCE_HOURS_UNKNOWN"), name);
      install(); const r = await take();
      assert.equal(r.status, 409, name); assert.equal(r.body.reason, "TRIP_PROPOSAL_VENUE_CHANGED", name);
    }
    for (const table of ["places", "discovery_menu_visits"]) {
      setUp([place()], []); install(makeClient(tables, [table]));
      const r = await take(); assert.equal(r.status, 503, table); assert.equal(r.body.reason, "TRIP_PROPOSAL_VENUE_UNREAD", table);
    }
    assert.deepEqual(written, []);
  });

  it("accepting a replan's fallback rereads its venue: changed, withdrawn and unreadable schedules write nothing", async () => {
    const PROPOSAL = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const proposal = (over: Row = {}, payload: Row = {}) => ({ id: PROPOSAL, trip_id: TRIP, status: "pending", ...over,
      payload_json: { source: "replan", op: "add", title: "Museum", experienceId: `fw:A:B:${IDEA}`, plan: { title: "Museum", starts_at: T("13:00"), ends_at: T("14:30") }, ...payload } });
    let n = 0;
    const take = () => call("POST", "commands", { type: "ACCEPT_PROPOSAL", idempotency_key: `k${n++}`, payload: { proposal_id: PROPOSAL } });
    const open = review(schedule(T("13:00"), T("14:30")));
    tables = trip([idea(IDEA)], [open]); tables.trip_proposals = [proposal()]; install();
    for (const changed of [[review(CLOSED)], [review(schedule(T("13:00"), T("14:29")))], [review(schedule(T("13:01"), T("18:00")))], [review(null)], [],
      [review({ ...schedule(T("13:00"), T("14:00")), until: T("14:00") })]]) {
      tables[REVIEWS] = changed;
      const r = await take();
      assert.equal(r.status, 409, JSON.stringify(r.body)); assert.equal(r.body.reason, "TRIP_PROPOSAL_VENUE_CHANGED");
    }
    tables[REVIEWS] = [open];
    for (const broken of [override(makeClient(tables), REVIEWS, () => ({ data: null, error: { code: "57014" } })), makeClient(tables, ["trip_proposals"])]) {
      install(broken);
      const r = await take();
      assert.equal(r.status, 503); assert.equal(r.body.reason, "TRIP_PROPOSAL_VENUE_UNREAD");
    }
    assert.deepEqual(written, []);
    install();
    assert.equal((await take()).status, 200); assert.equal(written.length, 1);
    // A venue saved from Discovery or Compass is the same venue: its closure counts, and an unread id is not "no review".
    const COMMUNITY = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbd1";
    for (const place_id of [`db/${VENUE}`, `place:${COMMUNITY}`]) {
      tables.trip_saved_places = [idea(IDEA, { place_id, place_type: "park" })];
      tables.discovery_places = [{ id: COMMUNITY, canonical_location_id: VENUE }];
      tables[REVIEWS] = [review(CLOSED)]; install();
      assert.equal((await take()).body.reason, "TRIP_PROPOSAL_VENUE_CHANGED", place_id);
      install(makeClient(tables, ["discovery_places"]));
      assert.equal((await take()).body.reason, "TRIP_PROPOSAL_VENUE_UNREAD", place_id);
    }
    assert.equal(written.length, 1); install();
    // No venue to recheck: an unreviewed open-air place, another kind of proposal, and a replay of one already applied.
    tables[REVIEWS] = [];
    tables.trip_saved_places = [idea(IDEA, { place_type: "park" })]; assert.equal((await take()).status, 200);
    tables.trip_saved_places = [idea(IDEA)];
    for (const other of [proposal({}, { op: "move" }), proposal({}, { source: "crew" }), proposal({ status: "accepted" })]) {
      tables.trip_proposals = [other]; assert.equal((await take()).status, 200);
    }
    assert.equal(written.length, 5);
  });

  it("a hidden gem is not added by a proposal and not named: its plan item would have no source; while it cannot be read nothing is written", async () => {
    const PROPOSAL = "dddddddd-dddd-4ddd-8ddd-dddddddddddf";
    let n = 0;
    const take = () => call("POST", "commands", { type: "ACCEPT_PROPOSAL", idempotency_key: `gem${n++}`, payload: { proposal_id: PROPOSAL } });
    const gem = (over: Row = {}): Row => ({ id: VENUE, submitted_by: NEIGHBOUR, visibility: "public", moderation_status: "approved", status: "active", ...over });
    const setUp = (gems: Row[], place_id: string) => {
      tables = trip([idea(IDEA, { place_name: "Quiet cove", place_id })], [review(schedule(T("13:00"), T("14:30")))]);
      Object.assign(tables, { hidden_gems: gems, trip_proposals: [{ id: PROPOSAL, trip_id: TRIP, status: "pending",
        payload_json: { source: "replan", op: "add", title: "Quiet cove", experienceId: `fw:A:B:${IDEA}`, plan: { title: "Quiet cove", starts_at: T("13:00"), ends_at: T("14:30") } } }] });
    };
    setUp([], VENUE); install(); written.length = 0;
    assert.equal((await take()).status, 200, "CONTROL: an ordinary place that is open");
    for (const place_id of [VENUE, `hidden_gem:${VENUE}`]) {
      for (const over of [{}, { visibility: "private" }, { visibility: "circle_only" }, { status: "hidden" }, { status: "pending" }]) {
        setUp([gem(over)], place_id); install(); written.length = 0;
        const r = await take();
        assert.deepEqual([r.status, r.body.reason, written], [409, "TRIP_PROPOSAL_VENUE_CHANGED", []], JSON.stringify(over));
        assert.doesNotMatch(JSON.stringify(r.body), /Quiet cove|gem/i);
      }
      setUp([gem()], place_id); install(makeClient(tables, ["hidden_gems"])); written.length = 0;
      const r = await take();
      assert.deepEqual([r.status, r.body.reason, written], [503, "TRIP_PROPOSAL_VENUE_UNREAD", []]);
    }
  });
});
