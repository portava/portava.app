/**
 * Today while somebody is in a layover (census-trips TR425).
 *
 * A layover is one person's. For the person who is in it, it IS the current plan, on every day of the trip and outside its
 * dates, whatever else is under way. For everybody else Today reads exactly as if that layover were not in the plan. When
 * it is over, Today is the trip's again for its owner too.
 *
 * The clock is injected everywhere. The same through the routes on a real database: test/db/layoverToday.db.test.ts.
 *
 * Run: node --import tsx/esm --test src/test/layoverToday.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { buildTripTodayProjection, type TripTodayProjection } from "../domain/trips/projections/TripTodayProjection.js";
import { buildTripHealthProjection } from "../domain/trips/projections/TripHealthProjection.js";
import { buildTripPulseProjection } from "../domain/trips/projections/TripPulseProjection.js";
import { buildTripCompassTodayProjection } from "../domain/trips/projections/TripCompassTodayProjection.js";
import { currentLayover, planForPhaseOf, type PhasePlanItem } from "../domain/trips/services/TripOperationalPhase.js";
import { makeClient, base } from "./tripHealthProjection.test.js";
import { clientFor, fixture, plan as compassPlan, json, itemId, VIEWER, TRIP as COMPASS_TRIP, TODAY as COMPASS_DAY } from "./helpers/tripCompassDayCountFixture.js";

const ANA = "11111111-1111-1111-1111-111111111111";
const BOB = "22222222-2222-2222-2222-222222222222";
const TRIP = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const SESSION = "cccccccc-cccc-4ccc-8ccc-cccccccccc01";
const SECOND = "cccccccc-cccc-4ccc-8ccc-cccccccccc02";
type Row = Record<string, any>;

/** The trip is in Paris from the 12th to the 15th of September (tripHealthProjection.test.ts, base). */
const T = (hhmm: string, day = "13") => `2026-09-${day}T${hhmm}:00.000Z`;
const ms = (hhmm: string, day = "13") => Date.parse(T(hhmm, day));

/** Ana's layover in London from 10:00 to 16:00 on the 13th, as the server writes it into the plan. */
const layover = (over: Row = {}): Row => ({
  id: "lay-ana", trip_id: TRIP, creator_id: ANA, title: "Layover in London (LHR)", category: "layover", status: "confirmed",
  source_type: "layover_session", source_id: SESSION, day_date: "2026-09-13", starts_at: T("10:00"), ends_at: T("16:00"),
  location_name: "Heathrow Airport", lat: null, lng: null, location_is_private: true, plan_scope: "solo", privacy_scope: "crew", removed_at: null, ...over,
});
const on = (day: string, from = "10:00", to = "16:00"): Row => ({ day_date: `2026-09-${day}`, starts_at: T(from, day), ends_at: T(to, day) });
/** A stay across all the days of the trip, with exact times and a place on the map. */
const hotel = (over: Row = {}): Row => ({
  id: "hotel", trip_id: TRIP, creator_id: BOB, title: "Hotel Lutetia", category: "accommodation", status: "confirmed",
  source_type: "opportunity", source_id: null, day_date: "2026-09-12", starts_at: T("13:00", "12"), ends_at: T("09:00", "15"),
  location_name: "Hotel Lutetia", lat: 48.85, lng: 2.32, location_is_private: false, plan_scope: "all_crew", privacy_scope: "crew", removed_at: null, ...over,
});

/** The trip with these plans. The layover sessions behind them have the times of their rows, so those are exact. */
function tables(plans: Row[], over: Record<string, Row[]> = {}): Record<string, Row[]> {
  return {
    ...base(), feature_flags: [...base().feature_flags!, { flag: "airport_mode_enabled", enabled: true }], trip_commitments: [], trip_stages: [], trip_plan_items: plans,
    layover_sessions: plans.filter((p) => p.source_type === "layover_session").map((p) => ({ id: p.source_id, arrival_time: p.starts_at, departure_time: p.ends_at })), ...over,
  };
}
async function today(who: string, now: string, plans: Row[], over: Record<string, Row[]> = {}, unreadable: string[] = []): Promise<TripTodayProjection> {
  const r = await buildTripTodayProjection(makeClient(tables(plans, over), unreadable) as any, TRIP, who, { now: new Date(now) });
  assert.ok(r.ok, JSON.stringify(r));
  return r.projection;
}
/** Everything Today says. Only the number of the decision record is new with every read. */
const all = ({ decisionId: _new, ...rest }: TripTodayProjection) => rest;

describe("currentLayover — which layover somebody is in, on the rows as stored", () => {
  const at = (hhmm: string, rows: Row[], who = ANA) => currentLayover(rows, who, ms(hhmm))?.id ?? null;

  it("runs from its first minute up to, but not at, its last", () => {
    assert.deepEqual(["09:59", "10:00", "15:59", "16:00"].map((t) => at(t, [layover()])), [null, "lay-ana", "lay-ana", null]);
  });
  it("is its owner's alone; one whose owner is not known is nobody's; another plan of the owner is none", () => {
    assert.equal(at("12:00", [layover()], BOB), null);
    for (const who of [ANA, BOB]) assert.equal(at("12:00", [layover({ creator_id: null })], who), null);
    assert.equal(at("12:00", [hotel({ creator_id: ANA })]), null);
  });
  it("one that is done, cancelled or skipped is over inside its hours, and one marked as in progress is not one outside them", () => {
    for (const status of ["done", "cancelled", "skipped"]) assert.equal(at("12:00", [layover({ status })]), null, status);
    for (const hour of ["09:00", "17:00"]) assert.equal(at(hour, [layover({ status: "in_progress" })]), null, hour);
  });
  it("of two at once the one that began last, then the one that ends first, then by id, in whatever order they are read", () => {
    const pairs: Array<[Row, Row]> = [
      [layover({ id: "later", starts_at: T("11:00"), ends_at: T("18:00") }), layover({ id: "a" })],
      [layover({ id: "shorter", ends_at: T("15:00") }), layover({ id: "a" })],
      [layover({ id: "a" }), layover({ id: "b" })],
    ];
    for (const [wins, other] of pairs) {
      assert.equal(at("12:00", [wins, other]), wins.id);
      assert.equal(at("12:00", [other, wins]), wins.id);
    }
  });
});

describe("planForPhaseOf — the plan as one person's phase may read it", () => {
  const item = (row: Row, over: Partial<PhasePlanItem> = {}): PhasePlanItem => ({ id: row.id, category: row.category, status: row.status, startsAt: row.starts_at, endsAt: row.ends_at, dayDate: row.day_date, ...over });

  it("puts the layover they are in first, with its stored times also where they could not be confirmed, and leaves the other plans as they are", () => {
    const stored = [hotel(), layover()];
    const items = [item(hotel()), item(layover(), { startsAt: null, endsAt: null })];
    assert.deepEqual(planForPhaseOf(ANA, items, stored, ms("12:00")), [item(layover()), item(hotel())]);
  });
  it("reads no other layover: not somebody else's, and none of their own that is over, skipped or still ahead", () => {
    const items = [item(layover()), item(hotel())];
    assert.deepEqual(planForPhaseOf(BOB, items, [layover(), hotel()], ms("12:00")).map((p) => p.id), ["hotel"]);
    for (const [now, over] of [["17:00", { status: "in_progress" }], ["12:00", { status: "skipped" }], ["09:00", {}]] as const) {
      assert.deepEqual(planForPhaseOf(ANA, items, [layover(over), hotel()], ms(now)).map((p) => p.id), ["hotel"], JSON.stringify(over));
    }
  });
});

describe("Today for the person who is in the layover", () => {
  const isIt = (p: TripTodayProjection, over: Row = {}) => assert.deepEqual(p.currentPlan, {
    id: "lay-ana", title: "Layover in London (LHR)", category: "layover", status: "confirmed", startsAt: T("10:00"), endsAt: T("16:00"),
    locationName: "Heathrow Airport", layoverSessionId: SESSION, ...over,
  });

  it("on a day in the middle of the trip it is the plan under way, and the way into the layover comes along", async () => {
    const p = await today(ANA, T("12:00"), [layover()]);
    isIt(p);
    assert.equal(p.nowState.phase, "ACTIVE_PLAN");
    assert.equal(p.nowState.evidence.activePlanId, "lay-ana");
  });

  for (const [when, day, phase] of [["the trip's first day", "12", "ARRIVAL_DAY"], ["the trip's last day", "15", "DEPARTURE_DAY"], ["the day before the trip", "11", null], ["the day after the trip", "16", null]] as const) {
    it(`on ${when} it is the current plan, and the phase stays ${phase}`, async () => {
      const p = await today(ANA, T("12:00", day), [layover(on(day))]);
      isIt(p, { startsAt: T("10:00", day), endsAt: T("16:00", day) });
      const without = await today(ANA, T("12:00", day), []);
      assert.equal(p.nowState.phase, phase);
      assert.deepEqual(p.nowState, without.nowState, "the phase says what it said before");
      assert.deepEqual(p.sensing, without.sensing);
    });
  }

  it("while the trip is disrupted, or a commitment is due, too", async () => {
    const disrupted = await today(ANA, T("12:00"), [layover()], { trip_risks: [{ id: "r", trip_id: TRIP, likelihood: "low", impact: "low", status: "realised" }] });
    assert.equal(disrupted.nowState.phase, "DISRUPTED");
    isIt(disrupted);
    const due = await today(ANA, T("15:59"), [layover()], { trip_commitments: base().trip_commitments });
    assert.equal(due.nowState.phase, "TRANSIT");
    isIt(due);
  });

  it("a hotel stay across those days does not take its place, and the hotel is not where the person is", async () => {
    for (const plans of [[hotel(), layover()], [layover(), hotel()]]) {
      const p = await today(ANA, T("12:00"), plans);
      isIt(p);
      assert.equal(p.nowState.evidence.activePlanId, "lay-ana");
      const pulse = await buildTripPulseProjection(makeClient(tables(plans)) as any, TRIP, ANA, { now: new Date(T("12:00")) });
      assert.ok(pulse.ok);
      assert.equal(pulse.projection.context.locationBand, null, "the pulse looks around no place in Paris for somebody who is in London");
    }
    const bob = await today(BOB, T("12:00"), [hotel(), layover()]);
    assert.equal(bob.currentPlan?.id, "hotel", "control: for the others the stay is under way");
    assert.equal(bob.currentPlan?.layoverSessionId, null);
  });

  it("a plan of the crew that somebody marked as in progress does not take its place either", async () => {
    isIt(await today(ANA, T("12:00"), [hotel({ id: "tour", category: "activity", status: "in_progress", starts_at: null, ends_at: null }), layover()]));
  });

  it("two layovers of one person: each is the current plan in its own hours, and between them there is none", async () => {
    const home = layover({ id: "lay-back", source_id: SECOND, title: "Layover in Zurich (ZRH)", location_name: "Zurich Airport", ...on("15") });
    const seen = [];
    for (const [hour, day] of [["12:00", "13"], ["12:00", "14"], ["12:00", "15"]]) seen.push((await today(ANA, T(hour, day), [home, layover()])).currentPlan?.layoverSessionId ?? null);
    assert.deepEqual(seen, [SESSION, null, SECOND]);
  });

  it("a session that cannot be read right now leaves its times unsaid, but not the layover", async () => {
    const p = await today(ANA, T("12:00"), [layover(), hotel()], { trips: [{ ...base().trips![0], timezone: null, destination_city: null }] }, ["layover_sessions"]);
    assert.deepEqual([p.currentPlan?.id, p.currentPlan?.layoverSessionId, p.currentPlan?.startsAt], ["lay-ana", SESSION, null]);
    assert.equal(p.nowState.evidence.activePlanId, "lay-ana");
  });

  it("every other plan says that it is no layover, also one that was made from something else and has its id", async () => {
    for (const plan of [hotel(), hotel({ id: "concert", source_type: "event", source_id: SECOND, category: "activity", creator_id: ANA })]) {
      const p = await today(ANA, T("12:00"), [plan], { events: [{ id: SECOND, starts_at: plan.starts_at, ends_at: plan.ends_at }] });
      assert.deepEqual([p.currentPlan?.id, p.currentPlan?.layoverSessionId], [plan.id, null]);
    }
  });

  it("one that ends while Today is being put together is not the current plan any more", async () => {
    // The phase is judged on an earlier read of the plan than the current plan is taken from.
    const ending = (after: Row) => {
      const [first, later] = [[layover()], [layover(after)]].map((plans) => makeClient(tables(plans)) as any);
      let reads = 0;
      return { ...first, from: (table: string) => (table === "trip_plan_items" && ++reads > 1 ? later : first).from(table) };
    };
    for (const after of [{ status: "done" }, { status: "cancelled" }, { ends_at: T("11:30") }]) {
      const r = await buildTripTodayProjection(ending(after) as any, TRIP, ANA, { now: new Date(T("12:00")) });
      assert.ok(r.ok, JSON.stringify(r));
      assert.equal(r.projection.nowState.evidence.activePlanId, "lay-ana", "control: it was under way when the phase was judged");
      assert.equal(r.projection.currentPlan, null, JSON.stringify(after));
    }
  });

  it("with layovers switched off it is a plan like any other: there is no page to lead into, and the first and the last day say nothing of it", async () => {
    const off = { feature_flags: [...base().feature_flags!, { flag: "airport_mode_enabled", enabled: false }] };
    isIt(await today(ANA, T("12:00"), [layover()], off), { layoverSessionId: null });
    for (const day of ["11", "12", "15"]) assert.equal((await today(ANA, T("12:00", day), [layover(on(day))], off)).currentPlan, null, day);
    assert.equal((await today(BOB, T("12:00"), [layover()], off)).currentPlan, null, "and it is still nobody else's");
  });
  it("a switch that cannot be read is not taken for one that is off", async () => {
    const client = makeClient(tables([layover()])) as any;
    const unread = makeClient(tables([layover()]), ["feature_flags"]) as any;
    const flags = (table: string) => {
      if (table !== "feature_flags") return client.from(table);
      const chain: any = { select: () => chain, eq: (column: string, flag: string) => (flag === "airport_mode_enabled" ? unread : client).from("feature_flags").select().eq(column, flag) };
      return chain;
    };
    const r = await buildTripTodayProjection({ ...client, from: flags } as any, TRIP, ANA, { now: new Date(T("12:00")) });
    assert.ok(r.ok, JSON.stringify(r));
    isIt(r.projection);
  });

  it("rain where the trip is does not upset it, whatever its city is called", async () => {
    const rain = { weather_cache: [{ destination: "Paris", date_key: "2026-09-13", fetched_at: T("11:00"), forecasts_json: [{ date: "2026-09-13", precipMm: 12, weatherCode: 61 }] }] };
    const upset = async (plan: Row) => {
      const p = await today(ANA, T("12:00"), [plan], rain);
      assert.equal(p.pulseSignals.status, "ok");
      return [p.pulseSignals.status === "ok" && p.pulseSignals.items.flatMap((s) => s.effects.flatMap((e) => e.subjectIds)), p.riskTriggers.filter((t) => t.fired).map((t) => t.kind)];
    };
    assert.deepEqual(await upset(layover({ title: "Layover in Long Beach (LGB)", location_name: "Long Beach Airport" })), [[], []]);
    assert.deepEqual(await upset(hotel({ id: "swim", category: "activity", title: "A day at the beach", ...on("13") })), [["swim"], ["weather_sensitive"]], "control: a day outside is upset");
  });

  it("when it is over there is no trace of it: done, cancelled, skipped, or its end has passed", async () => {
    for (const plans of [[], [hotel()]]) {
      for (const [now, over] of [["12:00", { status: "done" }], ["12:00", { status: "cancelled" }], ["12:00", { status: "skipped" }], ["16:00", {}], ["17:00", { status: "in_progress" }]] as const) {
        assert.deepEqual(all(await today(ANA, T(now), [layover(over), ...plans])), all(await today(ANA, T(now), plans)), `${now} ${JSON.stringify(over)}`);
      }
      assert.deepEqual(all(await today(ANA, T("12:00"), [layover({ removed_at: T("11:00") }), ...plans])), all(await today(ANA, T("12:00"), plans)), "taken out of the plan");
    }
  });
});

describe("Today for everybody else on the trip", () => {
  const without = (who: string, now: string, plans: Row[], over: Record<string, Row[]> = {}) => today(who, now, plans, over).then(all);

  it("reads exactly as if that layover were not in the plan, on every day, alone and beside other plans", async () => {
    for (const day of ["11", "12", "13", "15", "16"]) {
      for (const plans of [[], [hotel()]]) {
        const p = await today(BOB, T("12:00", day), [layover(on(day)), ...plans]);
        assert.deepEqual(all(p), await without(BOB, T("12:00", day), plans), day);
        assert.notEqual(p.currentPlan?.id, "lay-ana");
      }
    }
    const free = await today(BOB, T("12:00"), [layover()]);
    assert.equal(free.nowState.phase, "FREE_TIME");
    assert.deepEqual(free.sensing.reasons, [], "and nobody's phone is asked for its place more often because of it");
  });

  it("two travellers on one connection: each is in their own, whatever is read first", async () => {
    const bobs = layover({ id: "lay-bob", creator_id: BOB, source_id: SECOND });
    for (const plans of [[layover(), bobs], [bobs, layover()]]) {
      const [ana, bob] = [await today(ANA, T("12:00"), plans), await today(BOB, T("12:00"), plans)];
      assert.deepEqual([ana.currentPlan?.id, ana.currentPlan?.layoverSessionId], ["lay-ana", SESSION]);
      assert.deepEqual([bob.currentPlan?.id, bob.currentPlan?.layoverSessionId], ["lay-bob", SECOND]);
      assert.ok(!JSON.stringify(bob).includes(SESSION) && !JSON.stringify(ana).includes(SECOND), "neither hears of the other's");
    }
  });

  it("one whose owner is not known is nobody's", async () => {
    for (const who of [ANA, BOB]) assert.deepEqual(all(await today(who, T("12:00"), [layover({ creator_id: null })])), await without(who, T("12:00"), []));
  });

  it("one whose place the owner shared is seen in the plan, and is still not what the other person is doing", async () => {
    const granted = "aaaaaaaa-0000-4000-8000-000000000001", ana = "11111111-1111-4111-8111-111111111111", bob = "22222222-2222-4222-8222-222222222222";
    const members = [ana, bob].map((user_id) => ({ trip_id: TRIP, user_id, role: "member", status: "accepted" }));
    const shared = { trip_members: members, feature_flags: [...base().feature_flags!, { flag: "trip_private_anchor_sharing_enabled", enabled: true }], trip_private_anchor_shares: [{ trip_id: TRIP, plan_item_id: granted, owner_id: ana, member_id: bob }], blocks: [] };
    const p = await today(bob, T("12:00"), [layover({ id: granted, creator_id: ana })], shared);
    assert.deepEqual(all(p), await without(bob, T("12:00"), [], shared));
    assert.equal((await today(bob, T("12:00"), [hotel({ id: granted, creator_id: ana, location_is_private: true })], shared)).currentPlan?.title, "Hotel Lutetia", "control: the place was really shared");
  });

  it("their pulse does not know of it either, not even of one whose place was shared with them", async () => {
    const granted = "aaaaaaaa-0000-4000-8000-000000000001", ana = "11111111-1111-4111-8111-111111111111", bob = "22222222-2222-4222-8222-222222222222";
    const over = {
      trip_members: [ana, bob].map((user_id) => ({ trip_id: TRIP, user_id, role: "member", status: "accepted" })), blocks: [],
      feature_flags: [...base().feature_flags!, { flag: "trip_private_anchor_sharing_enabled", enabled: true }], trip_private_anchor_shares: [{ trip_id: TRIP, plan_item_id: granted, owner_id: ana, member_id: bob }],
      weather_cache: [{ destination: "Paris", date_key: "2026-09-13", fetched_at: T("11:00"), forecasts_json: [{ date: "2026-09-13", precipMm: 12, weatherCode: 61 }] }],
    };
    const pulse = async (plans: Row[]) => {
      const r = await buildTripPulseProjection(makeClient(tables(plans, over)) as any, TRIP, bob, { now: new Date(T("12:00")) });
      assert.ok(r.ok, JSON.stringify(r));
      const { decisionId: _new, derivedFrom: _from, ...rest } = r.projection;
      return rest;
    };
    const hers = layover({ id: granted, creator_id: ana, title: "Layover in Long Beach (LGB)" });
    assert.deepEqual(await pulse([hers]), await pulse([]));
    assert.deepEqual(all(await today(bob, T("12:00"), [hers], over)), await without(bob, T("12:00"), [], over));
    assert.equal((await pulse([hotel({ id: granted, creator_id: ana, location_is_private: true })])).context.plans, 1, "control: another plan of hers is one of the trip's");
  });

  it("when it cannot be read what was shared, that is not said because of a layover either", async () => {
    const sharing = { feature_flags: [...base().feature_flags!, { flag: "trip_private_anchor_sharing_enabled", enabled: true }] };
    const unread = async (...plans: Row[]) => (await today(BOB, T("12:00"), plans, sharing, ["trip_private_anchor_shares"])).unreadSources;
    assert.deepEqual(await unread(layover()), []);
    assert.deepEqual(await unread(hotel({ creator_id: ANA, location_is_private: true })), ["trip_private_anchor_shares"], "control: it is because of a private place that may have been shared");
  });

  it("it is not one of the plans that a late arrival of theirs would upset", async () => {
    const late = base().trip_commitments!.map((c) => (c.id === "B" ? { ...c, required_arrival_at: T("10:05"), prep_duration: "01:30:00" } : c));
    const tight = async (plans: Row[]) => (await today(BOB, T("09:00"), plans, { trip_commitments: late })).riskTriggers.find((t) => t.kind === "tight_arrival")!;
    const dinner = hotel({ id: "dinner", category: "dining", ...on("13", "19:00", "21:00") });
    const seen = await tight([layover(), dinner]);
    assert.equal(seen.fired, true);
    assert.ok(seen.affectedIds.includes("dinner"), "control: a plan of the crew is");
    assert.ok(!seen.affectedIds.includes("lay-ana"));
  });

  it("GET /health judges the same phase from the same rows", async () => {
    const phaseOf = async (who: string) => {
      const r = await buildTripHealthProjection(makeClient(tables([hotel({ id: "tour", ...on("14") }), layover()])) as any, TRIP, who, { now: new Date(T("12:00")) });
      assert.ok(r.ok);
      return [r.projection.phase.phase, r.projection.phase.evidence.activePlanId];
    };
    assert.deepEqual(await phaseOf(ANA), ["ACTIVE_PLAN", "lay-ana"]);
    assert.deepEqual(await phaseOf(BOB), ["FREE_TIME", null]);
  });
});

describe("the day that Compass is told about", () => {
  /** Five other people of the crew. */
  const crew = Array.from({ length: 5 }, (_, i) => `10000000-0000-4000-8000-00000000001${i}`);
  const theirs = (i: number, creator_id: string) => compassPlan(300 + i, {
    title: "Layover in London (LHR)", category: "layover", source_type: "layover_session", source_id: itemId(700 + i), creator_id, location_is_private: true,
    day_date: COMPASS_DAY, starts_at: `${COMPASS_DAY}T10:00:00Z`, ends_at: `${COMPASS_DAY}T16:00:00Z`, sort_order: i,
  });
  const dinner = compassPlan(400, { title: "Dinner at the harbour", creator_id: VIEWER, source_type: "manual", day_date: COMPASS_DAY, starts_at: `${COMPASS_DAY}T19:00:00Z`, sort_order: 0 });

  /** The titles, and the filter of every read of the plan beyond the plain one of five rows. */
  async function day(plans: Row[]): Promise<{ titles: string[]; more: string[] }> {
    const store = { ...fixture(), trip_plan_items: plans };
    const more: string[] = [];
    const { client } = clientFor(store, (url) => {
      const or = url.pathname.endsWith("/trip_plan_items") ? url.searchParams.get("or") : null;
      if (or === null) return undefined;
      more.push(or);
      assert.deepEqual([url.searchParams.get("limit"), url.searchParams.get("order"), url.searchParams.get("status")], ["5", "starts_at.asc,sort_order.asc", "neq.cancelled"], "the same read otherwise");
      return json(plans.filter((p) => p.source_type !== "layover_session" || p.creator_id === VIEWER).slice(0, 5));
    });
    const r = await buildTripCompassTodayProjection(client, COMPASS_TRIP, VIEWER, COMPASS_DAY);
    assert.ok(r.ok, JSON.stringify(r));
    return { titles: r.projection.items.map((i) => i.title), more };
  }

  it("has the viewer's own layover in it and nobody else's", async () => {
    assert.deepEqual(await day([theirs(0, crew[0]!), theirs(1, VIEWER), dinner]), { titles: ["Layover in London (LHR)", "Dinner at the harbour"], more: [] });
  });
  it("does not lose the viewer's own plans to the layovers of a crew on the same flights: only five rows are read", async () => {
    const seen = await day([...crew.map((who, i) => theirs(i, who)), dinner]);
    assert.deepEqual(seen.titles, ["Dinner at the harbour"]);
    assert.deepEqual(seen.more, [`(source_type.neq.layover_session,creator_id.eq.${VIEWER})`], "asked once more, without them");
  });
  it("another member's private place stays the slot it was", async () => {
    assert.deepEqual((await day([{ ...theirs(0, crew[0]!), source_type: "manual", source_id: null, category: "accommodation" }, dinner])).titles, ["Private plan", "Dinner at the harbour"]);
  });
});
