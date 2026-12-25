/**
 * The other readers of a trip's plan while somebody on the trip has a layover (census-trips TR425).
 *
 * The rule has its own suite (layoverInPlan.test.ts). Here it is asked of the readers that say what somebody is doing now,
 * what comes next, how full a day is, or what is left to do: each must say to a member without a layover, word for word,
 * what it says of the same trip in which nobody has one; and must not lose the layover of the person who is in it.
 *
 * The clock is injected, and the client is the real supabase-js over a table in memory. The same through the routes on a
 * real database, with the readers that only a route has: test/db/layoverOtherReaders.db.test.ts.
 *
 * Run: node --import tsx/esm --test src/test/layoverOtherReaders.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { evaluateSenseSignals } from "../compass/CompassSenseEngine.js";
import { onlyLayoversInTheWay } from "../domain/trips/commands/layoverOverlap.js";
import { buildTripCompassDayCountProjection, withoutOthersLayovers } from "../domain/trips/projections/TripCompassDayCountProjection.js";
import { buildTripCompassDisruptionPlanProjection } from "../domain/trips/projections/TripCompassDisruptionPlanProjection.js";
import { buildTripCompassProjection } from "../domain/trips/projections/TripCompassProjection.js";
import { buildTripCompassRangeProjection } from "../domain/trips/projections/TripCompassRangeProjection.js";
import { buildTripMemoryProjection, readPostTripInputs } from "../domain/trips/projections/TripPostTripProjections.js";
import { buildTripRouteChainProjection } from "../domain/trips/projections/TripRouteChainProjection.js";
import { buildTripTelegraphProjection } from "../domain/trips/projections/TripTelegraphProjection.js";
import { itemTime, NO_ZONES, type ItemTime } from "../domain/trips/services/PlanItemTime.js";
import { runTripCloseout } from "../domain/trips/services/TripCloseoutService.js";
import { buildOfflineBundle, type BundlePlan } from "../domain/trips/services/TripOfflineBundle.js";
import { computeReadiness, fetchPendingAutopilotProposals } from "../domain/trips/services/tripReadiness.js";
import { buildDailyBrief } from "../lib/dailyBriefEngine.js";
import { clientFor, fixture, itemId, OTHER, TRIP, VIEWER, type Row, type Store } from "./helpers/tripCompassDayCountFixture.js";

/** Bob owns the trip and has no layover. Ana and Cy have one each, on the same flights. */
const BOB = VIEWER, ANA = OTHER, CY = "10000000-0000-4000-8000-000000000003";
/** The trip is on UTC from the 1st to the 10th, so an hour typed in its plan is the instant it names. */
const at = (day: number, hhmm: string) => `2026-08-${String(day).padStart(2, "0")}T${hhmm}:00+00:00`;
const ms = (day: number, hhmm: string) => Date.parse(at(day, hhmm));

let made = 0;
const titles = new Map<string, string>();
function item(title: string, day: number, from: string, to: string, over: Row = {}): Row {
  const id = itemId(++made);
  titles.set(id, title);
  return {
    id, trip_id: TRIP, title, category: "activity", status: "confirmed", lock_type: "flexible", source_type: "manual", source_id: null, creator_id: BOB,
    day_date: at(day, from).slice(0, 10), starts_at: at(day, from), ends_at: at(day, to), sort_order: 0, location_name: null, place_id: null, lat: null, lng: null,
    location_is_private: false, plan_scope: "all_crew", privacy_scope: "crew", notes: null, removed_at: null, ...over,
  };
}
/** As the server writes it into the plan (routes/airport.ts, mirrorSessionToTrip). */
const layover = (who: string, day = 5, from = "06:00", to = "16:00", over: Row = {}): Row => item("Layover in Singapore (SIN)", day, from, to, {
  category: "layover", source_type: "layover_session", source_id: itemId(5000 + ++made), creator_id: who, location_name: "Singapore Changi Airport", location_is_private: true, plan_scope: "solo", ...over,
});
const nameOf = (id: string | null | undefined) => (id ? titles.get(id) ?? id : null);

/** The trip with these plans, and every read of the plan that names a filter of its own (or=…). */
function world(plans: Row[], over: Store = {}): { sc: any; again: string[] } {
  const again: string[] = [];
  const base = fixture();
  const store: Store = {
    ...base, feature_flags: [...base.feature_flags!, { flag: "trip_operational_projections_enabled", enabled: true }],
    trips: base.trips!.map((t) => ({ ...t, timezone: "UTC", destination_city: null })), // without a city nobody asks a provider for its weather
    trip_members: [...base.trip_members!, { trip_id: TRIP, user_id: CY, role: "member", status: "accepted" }],
    // The session behind a layover has the times of its row, so those are exact.
    layover_sessions: plans.filter((p) => p.source_type === "layover_session").map((p) => ({ id: p.source_id, arrival_time: p.starts_at, departure_time: p.ends_at })),
    ...over, trip_plan_items: plans,
  };
  const { client } = clientFor(store, (url) => {
    store.trip_plan_items = plans;
    const or = url.pathname.endsWith("/trip_plan_items") ? url.searchParams.get("or") : null;
    if (or === null) return undefined;
    const owner = /^\(source_type\.neq\.layover_session,creator_id\.eq\.([0-9a-f-]{36})\)$/.exec(or)?.[1];
    assert.ok(owner, `a filter this suite does not know: ${or}`);
    again.push(owner);
    url.searchParams.delete("or");
    store.trip_plan_items = plans.filter((p) => p.source_type !== "layover_session" || p.creator_id === owner);
    return undefined;
  });
  return { sc: client, again };
}

/** Without what is new with every read. */
const said = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, v) => (["decisionId", "computedAt", "performedAt", "checkedAt"].includes(key) ? undefined : v)));
async function ok<T>(built: Promise<{ ok: true; projection: T } | { ok: false }>): Promise<T> {
  const r = await built;
  assert.ok(r.ok, JSON.stringify(r));
  return r.projection;
}

/** Every reader, as one person at one moment. */
const READERS: Record<string, (sc: any, who: string, now: Date) => Promise<unknown>> = {
  "what a chat is told of the trip": (sc, who, now) => ok(buildTripTelegraphProjection(sc, TRIP, who, [who], { now })),
  "the trip as Compass reads it": (sc, who, now) => ok(buildTripCompassProjection(sc, TRIP, { viewerId: who, now })),
  "how many plans a day has": (sc, who, now) => ok(buildTripCompassDayCountProjection(sc, TRIP, who, "2026-08-05", { now })),
  "what is planned between two days": (sc, who, now) => ok(buildTripCompassRangeProjection(sc, [TRIP], who, { startDate: "2026-08-04", endDate: "2026-08-06" }, { now })),
  "the places whose news concern the day": (sc, who, now) => ok(buildTripCompassDisruptionPlanProjection(sc, TRIP, who, "2026-08-05", { now })),
  "the route of the trip": (sc, who, now) => ok(buildTripRouteChainProjection(sc, TRIP, { viewerId: who, now } as any)),
  "what is asked when the trip is over": async (sc, who, now) => { const r = await runTripCloseout(sc, TRIP, { now, timezone: "UTC", dryRun: true, viewerUserId: who }); return [r.questions, r.steps, r.unread]; },
  "what may become a memory": async (sc, who, now) => { const r = await readPostTripInputs(sc, TRIP, who, { now }); assert.ok(r.ok, JSON.stringify(r)); return buildTripMemoryProjection(r.inputs); },
  "whether there is free time now": async (sc, who, now) => { const r = await evaluateSenseSignals(sc, who, { nowMs: now.getTime(), hourUtc: now.getUTCHours() }); return [r.candidates, r.failedSources]; },
  "how ready the trip is": (sc) => computeReadiness(sc, TRIP),
};

describe("a member without a layover", () => {
  const plans = [
    item("Shrine walk", 4, "10:00", "12:00", { lat: 1.3, lng: 103.8, location_name: "Shrine", status: "done" }), item("Museum", 5, "09:00", "11:00", { creator_id: ANA, place_id: itemId(9001), lat: 1.31, lng: 103.81 }),
    item("Dinner", 5, "19:00", "21:00", { category: "dining", place_id: itemId(9002), lat: 1.32, lng: 103.82 }), item("Tour", 6, "10:00", "12:00"),
  ];
  const others = [layover(ANA), layover(CY), layover(CY, 7, "06:00", "09:00")];
  for (const [name, read] of Object.entries(READERS)) {
    it(`${name}: exactly what is said of the same trip without any layover`, async () => {
      let theirs = 0;
      for (const [when, over] of [[[4, "12:30"], {}], [[5, "05:00"], {}], [[5, "12:00"], {}], [[5, "16:30"], { status: "done" }], [[12, "12:00"], {}], [[12, "12:00"], { status: "done" }]] as const) {
        const now = new Date(ms(...(when as [number, string])));
        // First and last in the list, because no reader may go by what is read first.
        for (const mixed of [[...others, ...plans], [...plans, ...others]].map((rows) => rows.map((p) => (p.source_type === "layover_session" ? { ...p, ...over } : p)))) {
          const without = said(await read(world(plans).sc, BOB, now));
          assert.deepEqual(said(await read(world(mixed).sc, BOB, now)), without, `${when.join(" ")} ${JSON.stringify(over)}`);
          if (JSON.stringify(said(await read(world(mixed).sc, CY, now))) !== JSON.stringify(said(await read(world(plans).sc, CY, now)))) theirs++;
        }
      }
      // Readiness is one answer for the whole trip. Everything else knows of the layover when its owner asks.
      if (name === "how ready the trip is") assert.equal(theirs, 0, "it is the same for the traveller");
      else if (name !== "the places whose news concern the day") assert.ok(theirs > 0, "CONTROL: the traveller is told of their own");
    });
  }
});

describe("what a chat is told of the trip", () => {
  const told = async (who: string, when: [number, string], plans: Row[]) => {
    const p = await ok(buildTripTelegraphProjection(world(plans).sc, TRIP, who, [who], { now: new Date(ms(...when)) }));
    return [nameOf(p.currentPlan?.id), nameOf(p.nextPlan?.id)];
  };
  const mine = "Layover in Singapore (SIN)";
  const hotel = item("Hotel", 1, "15:00", "16:00", { category: "accommodation", ends_at: at(10, "11:00") });
  const dinner = item("Dinner", 5, "19:00", "21:00");

  it("the traveller is in the layover while it lasts, whatever else is under way and whatever is read first", async () => {
    const tour = item("Tour", 5, "07:00", "15:00", { status: "in_progress" });
    for (const plans of [[hotel, tour, layover(ANA), dinner], [layover(ANA), dinner, tour, hotel]]) {
      assert.deepEqual(await told(ANA, [5, "12:00"], plans), [mine, "Dinner"]);
      assert.deepEqual(await told(BOB, [5, "12:00"], plans), ["Tour", "Dinner"]);
    }
  });
  it("it comes next until it begins, and is over at its last minute, when it ended early, and when it was only marked as running", async () => {
    const plans = [hotel, layover(ANA), dinner];
    assert.deepEqual(await told(ANA, [5, "05:59"], plans), ["Hotel", mine]);
    assert.deepEqual(await told(ANA, [5, "06:00"], plans), [mine, "Dinner"]);
    assert.deepEqual(await told(ANA, [5, "16:00"], plans), ["Hotel", "Dinner"]);
    assert.deepEqual(await told(ANA, [5, "12:00"], [hotel, layover(ANA, 5, "06:00", "16:00", { status: "done" }), dinner]), ["Hotel", "Dinner"]);
    assert.deepEqual(await told(ANA, [5, "17:00"], [layover(ANA, 5, "06:00", "16:00", { status: "in_progress" }), dinner]), [null, "Dinner"]);
    assert.deepEqual(await told(ANA, [5, "05:00"], [layover(ANA, 5, "06:00", "16:00", { status: "skipped" }), dinner]), [null, "Dinner"]);
  });
  it("its times are the stored ones, also while nothing confirms them on a trip with more than one clock", async () => {
    const plans = [layover(ANA), dinner], trip_stages = [{ trip_id: TRIP, timezone: "Asia/Tokyo", state: "planned", starts_at: at(6, "00:00"), ends_at: null }];
    const unconfirmed = async (when: [number, string]) => {
      const p = await ok(buildTripTelegraphProjection(world(plans, { layover_sessions: [], trip_stages }).sc, TRIP, ANA, [ANA], { now: new Date(ms(...when)) }));
      return [nameOf(p.currentPlan?.id), nameOf(p.nextPlan?.id)];
    };
    assert.deepEqual([await unconfirmed([5, "05:00"]), await unconfirmed([5, "12:00"])], [[null, mine], [mine, null]], "nobody knows on which of them the dinner is");
  });
});

describe("the copy of the trip that a phone keeps for later", () => {
  const plan = (p: Row): BundlePlan => ({ id: p.id as string, title: p.title as string, status: p.status as string, dayDate: p.day_date as string, startsAt: p.starts_at as string, endsAt: p.ends_at as string, locationName: p.location_name as string | null });
  /** What somebody else's private item is by then (policies/privateAnchorAccess.ts). */
  const slot = (p: Row): BundlePlan => ({ ...plan(p), title: "Private plan", locationName: null });
  function copy(who: string, when: [number, string], stored: Row[], seen = stored.map((p) => (p.creator_id === who || p.location_is_private === false ? plan(p) : slot(p)))) {
    const { contents } = buildOfflineBundle({ tripId: TRIP, sourceTripVersion: 1, commitments: [], plans: seen, reservations: [], viewerId: who, storedPlans: stored } as any, ms(...when));
    return { active: nameOf(contents.activePlan?.id), plans: contents.plans.length, addresses: contents.criticalAddresses.map((a) => nameOf(a.id)) };
  }
  const dinner = item("Dinner", 5, "19:00", "21:00", { location_name: "Harbour" });
  const mine = "Layover in Singapore (SIN)";

  it("somebody else's layover is neither the plan they are in nor the next one; the slot stays in the list of plans", () => {
    for (const when of [[4, "12:00"], [5, "12:00"], [5, "17:00"]] as Array<[number, string]>) {
      const alone = copy(BOB, when, [dinner]);
      for (const stored of [[layover(ANA), dinner], [dinner, layover(CY)]]) {
        assert.deepEqual(copy(BOB, when, stored), { ...alone, plans: 2 }, when.join(" "));
      }
      assert.equal(alone.active, "Dinner");
    }
  });
  it("not even one whose place was shared with them", () => {
    const hers = layover(ANA);
    assert.deepEqual(copy(BOB, [5, "05:00"], [hers, dinner], [plan(hers), plan(dinner)]), { active: "Dinner", plans: 2, addresses: ["Dinner"] });
  });
  it("the traveller's is the next one until it begins, the one they are in while it lasts, before anything else that is under way, and then no longer", () => {
    const tour = item("Tour", 5, "07:00", "15:00", { status: "in_progress" });
    const stored = [dinner, layover(ANA)];
    assert.deepEqual([[4, "12:00"], [5, "06:00"], [5, "15:59"], [5, "16:00"]].map((when) => copy(ANA, when as [number, string], stored).active), [mine, mine, mine, "Dinner"]);
    assert.equal(copy(ANA, [5, "12:00"], [tour, dinner, layover(ANA)]).active, mine);
    assert.equal(copy(BOB, [5, "12:00"], [tour, dinner, layover(ANA)]).active, "Tour");
    for (const status of ["done", "skipped"]) assert.equal(copy(ANA, [5, "12:00"], [dinner, layover(ANA, 5, "06:00", "16:00", { status })]).active, "Dinner", status);
    assert.equal(copy(ANA, [5, "17:00"], [dinner, layover(ANA, 5, "06:00", "16:00", { status: "in_progress" })]).active, "Dinner", "marked as running, and its flight has left");
  });
  it("the airport is an address to keep for as long as the layover is still ahead", () => {
    assert.deepEqual([copy(ANA, [5, "05:00"], [layover(ANA), dinner]).addresses, copy(ANA, [5, "05:00"], [layover(ANA, 5, "06:00", "16:00", { status: "skipped" }), dinner]).addresses], [[mine, "Dinner"], ["Dinner"]]);
  });
  it("one hour in the plan's own reading of the clock does not move it: its times are true moments as they are stored", () => {
    const hers = layover(ANA), lunch = item("Lunch", 5, "10:00", "11:00");
    const nobodyKnows = { ...itemTime("moment", hers, NO_ZONES), order: ms(5, "18:00") } as ItemTime;
    const { contents } = buildOfflineBundle({ tripId: TRIP, sourceTripVersion: 1, commitments: [], plans: [lunch, hers].map(plan), reservations: [], viewerId: ANA, storedPlans: [lunch, hers], planTimes: new Map([[hers.id as string, nobodyKnows]]) } as any, ms(5, "05:00"));
    assert.equal(nameOf(contents.activePlan?.id), mine);
  });
  it("a caller that does not say for whom the copy is gets what it got", () => {
    const { contents } = buildOfflineBundle({ tripId: TRIP, sourceTripVersion: 1, commitments: [], plans: [plan(dinner)], reservations: [] }, ms(5, "12:00"));
    assert.equal(nameOf(contents.activePlan?.id), "Dinner");
  });
});

describe("a read of the plan that stops after a few rows", () => {
  /** That many people of the crew, with a layover each on the 5th. */
  const crew = (n: number) => Array.from({ length: n }, (_, i) => layover(`10000000-0000-4000-8000-${String(100 + i).padStart(12, "0")}`));
  const dinner = item("Dinner", 5, "19:00", "21:00", { place_id: itemId(9003) });
  const CAPPED: Array<[string, number, (sc: any) => Promise<unknown>, unknown]> = [
    ["how many plans a day has", 50, async (sc) => (await ok(buildTripCompassDayCountProjection(sc, TRIP, BOB, "2026-08-05"))).visibleCount, 1],
    ["what is planned between two days", 20, async (sc) => (await ok(buildTripCompassRangeProjection(sc, [TRIP], BOB, { startDate: "2026-08-05", endDate: "2026-08-05" }))).items.map((i) => i.title), ["Dinner"]],
    ["the places whose news concern the day", 5, async (sc) => (await ok(buildTripCompassDisruptionPlanProjection(sc, TRIP, BOB, "2026-08-05"))).items.map((i) => i.title), ["Dinner"]],
  ];
  for (const [name, limit, read, expected] of CAPPED) {
    it(`${name}: the layovers of a crew do not take the ${limit} places of this person's own plans`, async () => {
      const full = world([...crew(limit), dinner]);
      assert.deepEqual([await read(full.sc), full.again], [expected, [BOB]], "asked once more, without them");
      const almost = world([...crew(limit - 2), dinner]);
      assert.deepEqual([await read(almost.sc), almost.again], [expected, []], "nothing was cut");
    });
  }
  it("one that was cut by ordinary plans is not made again, and one that fails is a failure", async () => {
    const asked: boolean[] = [];
    const read = (rows: Row[] | null) => async (again: boolean) => { asked.push(again); return rows; };
    const three = [dinner, item("Tour", 5, "10:00", "12:00"), layover(BOB)];
    assert.deepEqual(await withoutOthersLayovers(BOB, 3, read(three)), three, "his own layover is one of his plans");
    assert.deepEqual(asked, [false]);
    assert.equal(await withoutOthersLayovers(BOB, 3, read(null)), null);
    let reads = 0;
    assert.equal(await withoutOthersLayovers(BOB, 1, async () => (reads++ ? null : [layover(ANA)])), null, "nor is half of it an answer");
  });
});

describe("how ready the trip is", () => {
  const planItems = async (plans: Row[]) => (await computeReadiness(world(plans).sc, TRIP)).items.filter((i) => ["plan", "stay", "transport"].includes(i.category)).map((i) => [i.dedupeKey, i.status, i.title]);
  it("a day on which there is only a layover is an open day, for the traveller too", async () => {
    const days = [1, 2, 3, 4, 6, 7, 8, 9, 10].map((d) => item(`Day ${d}`, d, "10:00", "12:00"));
    const open = await planItems([...days, layover(ANA), layover(BOB)]);
    assert.deepEqual(open, await planItems(days));
    assert.deepEqual(open[0], ["plan:gaps", "action_needed", "1 open day: Aug 5"]);
    assert.ok(!(await planItems([...days, item("Museum", 5, "09:00", "11:00")])).some(([key]) => key === "plan:gaps"), "CONTROL: a plan of the crew covers it");
  });
  it("one that somebody filed under another category is no stay and no transport of the trip", async () => {
    const without = await planItems([]);
    for (const category of ["accommodation", "transport"]) assert.deepEqual(await planItems([layover(ANA, 5, "06:00", "16:00", { category })]), without, category);
    assert.ok(!(await planItems([item("Hotel", 5, "06:00", "16:00", { category: "accommodation" })])).some(([key]) => key === "stay:none"), "CONTROL");
  });
  it("what Compass proposes to one person is named to nobody else", async () => {
    const proposal = (user_id: string, reason: string) => ({ id: itemId(++made), trip_id: TRIP, user_id, issue_type: "timing_conflict", severity: "normal", reason, status: "pending", created_at: at(4, "12:00") });
    const { sc } = world([], { trip_autopilot_proposals: [proposal(ANA, `"Layover in Singapore (SIN)" overlaps "Late lunch"`), proposal(BOB, `"Museum" overlaps "Tour"`)] });
    const reasons = async (who: string) => (await fetchPendingAutopilotProposals(sc, TRIP, who)).map((p) => p.reason);
    assert.deepEqual([await reasons(ANA), await reasons(BOB), await reasons(CY)], [[`"Layover in Singapore (SIN)" overlaps "Late lunch"`], [`"Museum" overlaps "Tour"`], []]);
  });
});

describe("the free time that the daily brief names", () => {
  const free = (who: string, day: number, plans: Row[]) => buildDailyBrief({
    tripId: TRIP, userId: who, date: `2026-08-0${day}`, briefType: "trip_context", destination: "Cebu", tripStartDate: null, tripEndDate: null, planItems: plans as any, meetups: [], recommendations: [], preferenceProfile: null,
  }).openWindows.map((w) => `${w.label} ${w.startTime}-${w.endTime}`);
  const lunch = item("Lunch", 5, "12:00", "13:00"), dinner = item("Dinner", 5, "18:00", "19:00");

  it("begins after the layover and not after a lunch in it", () => {
    assert.deepEqual(free(ANA, 5, [layover(ANA), lunch]), ["Free after your last plan 16:00-22:00"]);
    for (const plans of [[layover(ANA), lunch, dinner], [dinner, lunch, layover(ANA)]]) assert.deepEqual(free(ANA, 5, plans), ["Free window 16:00-18:00", "Free evening 19:00-22:00"]);
    assert.deepEqual(free(ANA, 5, [layover(ANA, 5, "10:30", "21:00"), lunch]), ["Free before first activity 09:00-10:30"], "one hour before ten is no free evening");
  });
  it("a layover through the night holds the breakfast of the next morning as well", () => {
    const night = layover(ANA, 4, "21:00", "21:30", { ends_at: at(5, "11:00") });
    const breakfast = item("Breakfast", 5, "08:00", "09:00");
    assert.deepEqual(free(ANA, 5, [night, breakfast]), ["Free after your last plan 11:00-22:00"]);
    assert.deepEqual(free(ANA, 5, [night]), ["Free after your last plan 11:00-22:00"]);
    assert.deepEqual(free(ANA, 5, [{ ...night, ends_at: at(5, "08:30") }]), ["All day open 09:00-22:00"], "over before the day of the brief begins");
    assert.deepEqual(free(ANA, 4, [night]), ["Free before first activity 09:00-21:00"]);
  });
  it("is not taken by one that is over, or that is somebody else's", () => {
    for (const over of [{ status: "done" }, { status: "skipped" }, { creator_id: CY }, { creator_id: null }]) {
      assert.deepEqual(free(ANA, 5, [layover(ANA, 5, "06:00", "16:00", over), lunch]), ["Free window 09:00-12:00", "Free after your last plan 13:00-22:00"], JSON.stringify(over));
    }
  });
  it("is not taken by a stay of several days, which holds only the hour in which it begins; every other plan holds its time", () => {
    const checkIn = item("Hotel", 5, "15:00", "16:00", { category: "accommodation", ends_at: at(8, "11:00") });
    assert.deepEqual(free(BOB, 5, [checkIn, item("Dinner", 5, "19:00", "20:00")]), ["Free before first activity 09:00-15:00", "Free window 16:00-19:00", "Free evening 20:00-22:00"]);
    assert.deepEqual(free(BOB, 5, [checkIn]), ["Free before first activity 09:00-15:00", "Free after your last plan 16:00-22:00"]);
    assert.deepEqual(free(BOB, 5, [item("Conference", 5, "09:00", "17:00"), lunch]), ["Free evening 17:00-22:00"], "it goes on behind lunch");
    assert.deepEqual(free(BOB, 6, [checkIn]), ["All day open 09:00-22:00"]);
  });
});

describe("what keeps the plan of a booking out of the trip", () => {
  /** The question that the route asks when the database has refused (routes/tripReservations.ts). */
  const only = (who: string, from: string, to: string, inTheWay: Row[], over: Row = {}, kind: "moment" | "written" = "moment") => {
    const plan = { ...item("Booking", 5, from, to), ...over };
    return onlyLayoversInTheWay(world([...inTheWay]).sc, TRIP, who, plan, itemTime(kind, plan, NO_ZONES));
  };
  it("somebody else's layover, or one's own that holds the whole of it, is no reason to refuse", async () => {
    assert.equal(await only(BOB, "15:00", "17:00", [layover(ANA), layover(CY)]), true);
    assert.equal(await only(ANA, "11:00", "12:00", [layover(ANA)]), true);
    assert.equal(await only(ANA, "06:00", "16:00", [layover(ANA)]), true, "from its first minute to its last");
  });
  it("one's own is where the booking runs out of it, and so is every other plan", async () => {
    assert.equal(await only(ANA, "15:00", "17:00", [layover(ANA)]), false);
    assert.equal(await only(ANA, "11:00", "12:00", [layover(ANA), item("Tour", 5, "11:30", "13:00")]), false);
    assert.equal(await only(BOB, "11:00", "12:00", [item("Tour", 5, "11:30", "13:00")]), false);
  });
  it("with nothing in the way something else was the reason, and that stands", async () => {
    assert.equal(await only(BOB, "11:00", "12:00", []), false);
    assert.equal(await only(BOB, "17:00", "18:00", [layover(ANA)]), false);
    assert.equal(await only(BOB, "11:00", "12:00", [layover(ANA)], { ends_at: null }), false, "without an end it overlaps nothing");
  });
  it("a booking is not in its own way, and an hour that nobody can place is not held against it", async () => {
    const own = item("Booking", 5, "11:00", "12:00");
    assert.equal(await only(BOB, "11:30", "12:30", [own, layover(ANA)], { id: own.id }), true);
    assert.equal(await only(ANA, "15:00", "17:00", [layover(ANA)], {}, "written"), true, "digits on a clock that nobody knows");
  });
  it("what cannot be read changes nothing", async () => {
    const plan = item("Booking", 5, "11:00", "12:00");
    const unread = { ...itemTime("moment", plan, NO_ZONES), unread: true as const };
    assert.equal(await onlyLayoversInTheWay(world([layover(ANA)]).sc, TRIP, BOB, plan, unread), false);
    const broken = { from: () => { throw new Error("no connection"); } };
    assert.equal(await onlyLayoversInTheWay(broken, TRIP, BOB, plan, itemTime("moment", plan, NO_ZONES)), false);
  });
});

describe("whether there is free time now", () => {
  it("a traveller in the middle of a layover is not told that nothing is planned for the rest of the day", async () => {
    const plans = [layover(ANA, 5, "06:00", "13:00"), item("Breakfast", 5, "08:00", "09:00")];
    const nudge = async (who: string, hhmm: string) => {
      const r = await evaluateSenseSignals(world(plans).sc, who, { nowMs: ms(5, hhmm), hourUtc: Number(hhmm.slice(0, 2)) });
      assert.deepEqual(r.failedSources, []);
      return r.candidates.filter((c) => c.type === "free_time_block").map((c) => c.body);
    };
    const open = "Nothing on your plan for the rest of today — want ideas nearby?";
    assert.deepEqual([await nudge(ANA, "10:00"), await nudge(BOB, "10:00")], [[], [open]]);
    assert.deepEqual(await nudge(ANA, "13:00"), [open], "her flight has left");
  });
});
