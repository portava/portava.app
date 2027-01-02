/**
 * A layover inside a shared trip plan (census-trips TR425): the rule itself, and every reader that compares plans by it.
 *
 *   IT IS ONE PERSON'S  somebody else's layover is never in the way of this person's plans
 *   IT HOLDS PLANS      one's own is in the way only of a plan that overlaps it and does not lie inside it
 *
 * What it means for the trip's rows, through the routes and on a real database: test/db/layoverInPlan.db.test.ts.
 *
 * Run: node --import tsx/esm --test src/test/layoverInPlan.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { detectTimingConflicts, toPlanItem } from "../compass/CompassAutopilotEngine.js";
import { resolveLayoverOverlap } from "../domain/trips/commands/layoverOverlap.js";
import { sendKernelRejection } from "../domain/trips/commands/tripKernel.js";
import { detectPlanOverlaps, type FreedomWindow, type PlanForOverlap, type TemporalConflict } from "../domain/trips/invariants/TripFreedomEngine.js";
import {
  isLayoverRow, isOwnLayover, isOwnLayoverUnderWay, isSomebodyElsesLayover, layoversAmong, layoverStandsInTheWay, liesInside, overlapCounts, overlaps,
  overlapsToTell, storedSpan, type PlanRowForLayover, type Span,
} from "../domain/trips/policies/layoverInPlan.js";
import { previewImpact, type ImpactState, type StatePlan } from "../domain/trips/services/TripImpactPreview.js";
import { replanDay } from "../domain/trips/services/TripReplan.js";
import { computeWarnings } from "../routes/trips.js";

const [ANA, BOB] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
const DAY = "2031-05-10";
/** That hour of the day, in UTC. 25.5 is half past one the next morning. */
const at = (hour: number): string => new Date(Date.parse(`${DAY}T00:00:00Z`) + hour * 3_600_000).toISOString();
const span = (from: number, to: number): Span => ({ startMs: Date.parse(at(from)), endMs: Date.parse(at(to)) });
/** Ana's layover from 6:00 to 16:00, as the server writes it. */
const layover = (over: PlanRowForLayover & { id?: string } = {}) =>
  ({ id: "layover", source_type: "layover_session", source_id: "session", creator_id: ANA, status: "confirmed", starts_at: at(6), ends_at: at(16), ...over });

describe("whose layover a row is", () => {
  it("is its creator's, and somebody else's for everybody else", () => {
    assert.deepEqual([isLayoverRow(layover()), isOwnLayover(layover(), ANA), isSomebodyElsesLayover(layover(), ANA)], [true, true, false]);
    assert.deepEqual([isOwnLayover(layover(), BOB), isSomebodyElsesLayover(layover(), BOB)], [false, true]);
  });
  it("is nobody's own when the owner is not known", () => {
    for (const creator_id of [null, undefined, "", 7]) {
      assert.deepEqual([isOwnLayover(layover({ creator_id }), ANA), isSomebodyElsesLayover(layover({ creator_id }), ANA)], [false, true], String(creator_id));
      assert.equal(layoverStandsInTheWay(layover({ creator_id }), ANA, span(15, 17)), false, String(creator_id));
    }
  });
  it("is asked of layover rows only: a stop made on the layover screen, or a row withheld from the viewer, is none", () => {
    for (const source_type of ["layover_activity", "manual", null, undefined]) {
      assert.deepEqual([isLayoverRow(layover({ source_type })), isOwnLayover(layover({ source_type }), ANA), isSomebodyElsesLayover(layover({ source_type }), BOB)], [false, false, false], String(source_type));
    }
  });
});

describe("spans", () => {
  it("are read only when both ends can be, and the end is not before the start", () => {
    assert.deepEqual(storedSpan(layover()), span(6, 16));
    assert.deepEqual(storedSpan({ starts_at: "2031-05-10T06:00:00+00:00", ends_at: "2031-05-10T18:00:00+02:00" }), span(6, 16), "as PostgREST writes them, with any offset");
    assert.deepEqual(storedSpan({ starts_at: at(6), ends_at: at(6) }), span(6, 6), "no length is a length");
    for (const [starts_at, ends_at] of [[null, at(16)], [at(6), null], [undefined, undefined], ["soon", at(16)], [at(6), "later"], [at(16), at(6)], [6, 16]]) {
      assert.equal(storedSpan({ starts_at, ends_at }), null, `${starts_at} ${ends_at}`);
    }
  });
  it("lie inside with their edges touching, and overlap only by more than an edge", () => {
    const cases: Array<[string, Span, boolean, boolean]> = [
      ["the same hours", span(6, 16), true, true], ["from the first minute", span(6, 8), true, true], ["to the last", span(14, 16), true, true], ["in the middle", span(9, 10), true, true],
      ["a minute past the end", span(14, 16 + 1 / 60), false, true], ["a minute before it", span(6 - 1 / 60, 8), false, true], ["around it", span(5, 17), false, true],
      ["until it begins", span(4, 6), false, false], ["from its end", span(16, 18), false, false], ["elsewhere", span(20, 21), false, false],
    ];
    for (const [what, plan, inside, over] of cases) assert.deepEqual([liesInside(plan, span(6, 16)), overlaps(plan, span(6, 16))], [inside, over], what);
  });
  it("without a length count at their start", () => {
    for (const [hour, inside, over] of [[6, true, true], [9, true, true], [16, true, false], [5, false, false], [17, false, false]] as const) {
      const point = span(hour, hour);
      assert.deepEqual([liesInside(point, span(6, 16)), overlaps(point, span(6, 16)), overlaps(span(6, 16), point)], [inside, over, over], `at ${hour}`);
    }
    assert.equal(overlaps(span(9, 9), span(9, 9)), false);
  });
});

describe("does a layover stand in the way of a plan", () => {
  const plans: Array<[string, Span, boolean]> = [
    ["inside", span(9, 10), false], ["at its first minute", span(6, 7), false], ["at its last", span(15, 16), false], ["for the whole of it", span(6, 16), false], ["a moment inside", span(9, 9), false],
    ["past its end", span(15, 17), true], ["from before it", span(5, 7), true], ["around it", span(5, 17), true],
    ["until it begins", span(4, 6), false], ["from its end", span(16, 18), false],
  ];
  it("one's own, of what overlaps it and does not lie inside", () => {
    for (const [what, plan, inTheWay] of plans) assert.equal(layoverStandsInTheWay(layover(), ANA, plan), inTheWay, what);
  });
  it("somebody else's never, whatever its hours are", () => {
    for (const [what, plan] of plans) assert.equal(layoverStandsInTheWay(layover(), BOB, plan), false, what);
    assert.equal(layoverStandsInTheWay(layover({ ends_at: "later" }), BOB, span(9, 10)), false, "not when they cannot be read either");
  });
  it("one's own whose hours cannot be read does, for then nobody knows that the plan fits", () => {
    for (const over of [{ starts_at: null }, { ends_at: null }, { ends_at: "later" }, { ends_at: at(5) }]) assert.equal(layoverStandsInTheWay(layover(over), ANA, span(9, 10)), true, JSON.stringify(over));
  });
  it("is under way from its first minute up to its last, for its traveller, unless it is over", () => {
    const now = (hour: number) => Date.parse(at(hour));
    assert.deepEqual([5.99, 6, 15.99, 16].map((h) => isOwnLayoverUnderWay(layover(), ANA, now(h))), [false, true, true, false]);
    assert.equal(isOwnLayoverUnderWay(layover(), BOB, now(9)), false);
    for (const status of ["done", "cancelled", "skipped"]) assert.equal(isOwnLayoverUnderWay(layover({ status }), ANA, now(9)), false, status);
  });
});

/** Items as the timeline compares them: moments, on the day each stands on. */
const item = (id: string, from: number, to: number, dayDate: string | null = at(from).slice(0, 10)): PlanForOverlap => ({ id, dayDate, startsAt: at(from), endsAt: at(to) });
const pairs = (items: PlanForOverlap[], layovers: ReadonlyMap<string, boolean>) => overlapsToTell(items, layovers).map((c) => c.planIds.join("+")).sort();
const [OWN, OTHERS] = [new Map([["layover", true]]), new Map([["layover", false]])];

describe("the overlaps to tell somebody of", () => {
  it("knows the layovers among the rows, and of whom each is", () => {
    const rows = [layover(), layover({ id: "other", creator_id: BOB }), layover({ id: "unknown", creator_id: null }), layover({ id: "over", status: "cancelled" }), layover({ id: "done", status: "done" }), layover({ id: "moved", status: "moved" }), { ...layover({ id: "lunch" }), source_type: "manual" }];
    assert.deepEqual([...layoversAmong(rows, ANA)], [["layover", true], ["other", false], ["unknown", false], ["over", false], ["done", false], ["moved", true]]);
    assert.deepEqual([...layoversAmong(rows, "").values()], Array(6).fill(false), "nobody's own when nobody asks");
  });
  it("is the search as it was where there is no layover", () => {
    const items = [item("a", 9, 12), item("b", 11, 13), item("c", 12.5, 14), item("d", 9, 10, "2031-05-11")];
    assert.deepEqual(overlapsToTell(items, new Map()), detectPlanOverlaps(items));
    assert.equal(overlapsToTell(items, new Map()).length, 2);
  });
  it("leaves somebody else's layover out, also as the neighbour that hides an overlap", () => {
    const items = [item("a", 9, 12), item("layover", 10, 20), item("b", 11, 13)];
    assert.deepEqual(detectPlanOverlaps(items).map((c) => c.planIds.join("+")).sort(), ["a+layover", "layover+b"], "what the neighbours alone would say");
    assert.deepEqual(pairs(items, OTHERS), ["a+b"]);
    assert.deepEqual(pairs([item("layover", 6, 16), item("a", 15, 17)], OTHERS), []);
  });
  it("tells of one's own layover with what overlaps it and does not lie inside, and of plans inside that overlap each other", () => {
    const items = [item("layover", 6, 16), item("gardens", 6, 8), item("lunch", 12, 13), item("shops", 12.5, 14), item("late", 15, 17), item("early", 5, 6.5), item("after", 17, 18)];
    assert.deepEqual(pairs(items, OWN), ["early+gardens", "early+layover", "layover+late", "lunch+shops"]);
  });
  it("says it in the same words, with the minutes that overlap", () => {
    const [conflict, ...rest] = overlapsToTell([item("late", 15, 17), item("layover", 6, 16)], OWN);
    assert.deepEqual(rest, []);
    assert.deepEqual(conflict, { reason: "TRIP_TEMPORAL_CONFLICT", kind: "PLAN_OVERLAP", commitmentIds: [], planIds: ["layover", "late"], shortfallMinutes: 60, overridden: false, detail: `plan items overlap by 60 min on ${DAY}` });
    assert.deepEqual(overlapsToTell([item("early", 5, 7), item("layover", 6, 16)], OWN).map((c) => [c.planIds, c.shortfallMinutes]), [[["early", "layover"], 60]]);
  });
  it("follows a layover past midnight", () => {
    const items = [item("layover", 20, 32), item("breakfast", 31, 34), item("sunrise", 29, 30)];
    assert.deepEqual(overlapsToTell(items, OWN).map((c) => [c.planIds, c.detail]), [[["layover", "breakfast"], "plan items overlap by 60 min on 2031-05-11"]]);
  });
  it("tells of a layover and a plan once, however many days both stand on", () => {
    const on = (id: string, from: number, to: number) => Array.from({ length: 31 }, (_, d) => item(id, from, to, at(24 * d).slice(0, 10)));
    const two = new Map([["layover", true], ["second", true]]);
    assert.deepEqual(overlapsToTell([...on("layover", 6, 50), ...on("second", 40, 80), ...on("tour", 45, 700)], two).map((c) => [c.planIds.join("+"), c.detail.slice(-10)]), [["layover+tour", DAY], ["layover+second", DAY], ["second+tour", DAY]]);
  });
  it("does not let two layovers of one person overlap, unless one holds the other", () => {
    const two = (from: number, to: number) => pairs([item("layover", 6, 16), item("second", from, to)], new Map([["layover", true], ["second", true]]));
    assert.deepEqual([two(15, 20), two(4, 7), two(8, 12), two(5, 17), two(16, 18)], [["layover+second"], ["second+layover"], [], [], []]);
    assert.deepEqual(pairs([item("layover", 6, 16), item("second", 15, 20)], new Map([["layover", true], ["second", false]])), []);
  });
  it("claims nothing of an item without a day, an end or hours that can be read", () => {
    for (const broken of [item("late", 15, 17, null), { ...item("late", 15, 17), endsAt: null }, { ...item("late", 15, 17), startsAt: "soon" }]) assert.deepEqual(pairs([item("layover", 6, 16), broken], OWN), [], JSON.stringify(broken));
    assert.deepEqual(pairs([{ ...item("layover", 6, 16), endsAt: null }, item("late", 15, 17)], OWN), []);
  });
  it("judges a pair alike in either order, and an item without an end at its start", () => {
    const layoverItem = { id: "layover", start: Date.parse(at(6)), end: Date.parse(at(16)) };
    const plan = (from: number, to: number | null) => ({ id: "plan", start: Date.parse(at(from)), end: to === null ? null : Date.parse(at(to)) });
    for (const [p, own] of [[plan(9, 10), false], [plan(15, 17), true], [plan(15.5, null), false], [plan(6, null), false]] as const) {
      assert.deepEqual([overlapCounts(OWN, layoverItem, p), overlapCounts(OWN, p, layoverItem)], [own, own], JSON.stringify(p));
      assert.deepEqual([overlapCounts(OTHERS, layoverItem, p), overlapCounts(OTHERS, p, layoverItem)], [false, false], JSON.stringify(p));
      assert.equal(overlapCounts(new Map(), layoverItem, p), true, "two ordinary items are left to whoever found them");
    }
  });
});

describe("the warnings on the items of a plan", () => {
  const row = (id: string, from: number, to: number | null) => ({ id, day_date: DAY, starts_at: at(from), ends_at: to === null ? null : at(to) });
  const warned = (rows: any[], layovers?: ReadonlyMap<string, boolean>) => [...computeWarnings(rows, null, null, new Set(), layovers)].filter(([, w]) => w.includes("time_overlap")).map(([id]) => id).sort();
  const rows = [row("layover", 6, 16), row("lunch", 12, 13), row("shops", 12.5, 14), row("stop", 15.5, null), row("late", 15, 17)];
  it("say nothing of somebody else's layover", () => {
    assert.deepEqual(warned(rows, OTHERS), ["late", "lunch", "shops", "stop"], "lunch with shops, and the stop with the late plan");
    assert.deepEqual(warned([row("layover", 6, 16), row("museum", 9, 11)], OTHERS), []);
  });
  it("mark one's own only with a plan that runs out of it; a stop without an end is not said to last", () => {
    assert.deepEqual(warned([rows[0], rows[1], rows[3]], OWN), []);
    assert.deepEqual(warned([rows[0], rows[1], rows[4]], OWN), ["late", "layover"]);
  });
  it("follow one's own layover past midnight, as the timeline does", () => {
    const next = "2031-05-11", past = (id: string, from: number, to: number) => ({ ...row(id, from, to), day_date: next });
    const night = [row("layover", 22, 34), row("bed", 23, 24), past("breakfast", 30, 31), past("market", 33, 36), past("lunch", 36, 37)];
    assert.deepEqual(warned(night, OWN), ["layover", "market"], "the market runs past its end the next morning");
    assert.deepEqual(warned(night, OTHERS), []);
    assert.deepEqual(warned([row("party", 22, 34), past("market", 33, 36)], new Map()), [], "a plan whose shown end is not known is compared on its first day");
  });
  it("are found by one look at each two plans, however many days they share", () => {
    const looks = (lastDay: string): number => {
      let read = 0;
      const [start, end] = [6, 16].map((hour) => ({ earliest: Date.parse(at(hour)), latest: Date.parse(at(hour)) }));
      const time = { kind: "moment", endKind: "moment", zone: "UTC", day: DAY, shownStart: `${DAY}T06:00:00`, shownEnd: `${lastDay}T16:00:00`, start, end, order: start.earliest };
      const rows = ["a", "b", "c", "d"].map((id) => ({ id, category: "activity", starts_at: at(6), ends_at: at(16), get plan_time() { read += 1; return time; } }));
      assert.deepEqual(warned(rows), ["a", "b", "c", "d"], lastDay);
      return read;
    };
    assert.equal(looks("2031-06-09"), looks(DAY));
  });
  it("are as they were for whoever does not name the layovers", () => {
    assert.deepEqual(warned([row("layover", 6, 16), row("lunch", 12, 13)]), ["layover", "lunch"]);
  });
});

describe("the impact of a change", () => {
  const plan = (id: string, from: number, to: number, over: Partial<StatePlan> = {}): StatePlan => ({ id, title: id, status: "confirmed", startsAt: at(from), endsAt: at(to), dayDate: at(from).slice(0, 10), participantIds: [ANA], planScope: "solo", confirmed: true, ...over });
  const state = (...plans: StatePlan[]): ImpactState => ({ plans, reservations: [], transport: [], commitments: [], safeReturnActiveFor: [], crewIds: [ANA, BOB] });
  const add = (from: number, to: number, s: ImpactState) => previewImpact({ kind: "add_plan", targetId: null, startsAt: at(from), endsAt: at(to), title: "New" }, s, 0).commitmentConflicts.map((c) => c.planIds.join("+")).sort();
  it("names no overlap with somebody else's layover, and still names every other one", () => {
    assert.deepEqual(add(9, 11, state(plan("layover", 6, 16, { layover: false }))), []);
    assert.deepEqual(add(11, 13, state(plan("a", 9, 12), plan("layover", 10, 20, { layover: false }))), ["a+proposed"], "the layover between the two does not hide it");
    assert.deepEqual(add(9, 11, state(plan("private", 6, 16))), ["private+proposed"], "a private plan that is no layover");
  });
  it("names the reader's own layover only for what runs out of it, also when it began the day before", () => {
    assert.deepEqual([add(9, 11, state(plan("layover", 6, 16, { layover: true }))), add(15, 17, state(plan("layover", 6, 16, { layover: true })))], [[], ["layover+proposed"]]);
    assert.deepEqual([add(29, 30, state(plan("layover", 20, 32, { layover: true }))), add(31, 34, state(plan("layover", 20, 32, { layover: true })))], [[], ["layover+proposed"]]);
  });
  it("checks the proposed time against earlier and later days without reporting unrelated days", () => {
    assert.deepEqual(add(31, 34, state(plan("flight", 20, 32))), ["flight+proposed"]);
    assert.deepEqual(add(20, 32, state(plan("tour", 31, 34))), ["proposed+tour"]);
    assert.deepEqual(add(20, 32, state(plan("next", 32, 34), plan("old", 10, 20), plan("gone", 31, 34, { status: "cancelled" }))), []);
    assert.deepEqual(add(20, 32, state(plan("one", 33, 39), plan("two", 34, 36))), []);
  });
  it("checks every plan against a long proposed slot once, even when a shorter plan lies between", () => {
    const s = state(plan("festival", 0, 120), plan("meal", 28, 29), plan("tour", 36, 37));
    const pairs = add(27, 38, s).filter(pair => pair.includes("proposed"));
    assert.deepEqual(pairs, ["festival+proposed", "proposed+meal", "proposed+tour"]);
  });
  it("preserves duration across midnight when a plan is moved without an explicit end", () => {
    const s = state(plan("dinner", 10, 13), plan("bus", 25, 27));
    const preview = previewImpact({ kind: "move_plan", targetId: "dinner", startsAt: at(23) }, s, 0);
    assert.deepEqual(preview.commitmentConflicts.map(c => c.planIds), [["dinner", "bus"]]);
  });
  it("names no overlap of the reader's layovers on a day that the change does not touch", () => {
    const [one, other] = [plan("layover", 54, 64, { layover: true }), plan("second", 54.5, 64.5, { layover: true })];
    assert.deepEqual(add(9, 11, state(one, other)), [], "a day without any plan is not said to be in conflict");
    assert.deepEqual(add(63, 66, state(one, other)), ["layover+proposed", "layover+second", "second+proposed"], "on their own day they are named, as every overlap of that day is");
  });
  it("lets a layover that is moved keep the stops inside it", () => {
    const s = state(plan("layover", 6, 16, { layover: true }), plan("lunch", 12, 13));
    const moved = (from: number, to: number) => previewImpact({ kind: "move_plan", targetId: "layover", startsAt: at(from), endsAt: at(to) }, s, 0).commitmentConflicts.map((c) => c.planIds.join("+"));
    assert.deepEqual([moved(7, 17), moved(12.5, 20)], [[], ["lunch+layover"]]);
  });
});

describe("the replan of a day", () => {
  const HOUR = 3_600_000;
  const plan = (id: string, from: number, to: number, over: Partial<StatePlan>): StatePlan => ({ id, title: id, status: "confirmed", startsAt: at(from), endsAt: at(to), dayDate: DAY, participantIds: [ANA, BOB], planScope: "all_crew", confirmed: true, ...over });
  /** Where a plan that is in conflict from 9 to 10 is moved to, with somebody else's layover from 6 to 16 told to the reader like any private plan. */
  const movedTo = (over: Partial<StatePlan>, layoverOver: Partial<StatePlan> = {}, inConflict = "walk") => {
    const plans = [plan("private", 6, 16, { layover: false, takesTimeOf: [ANA], crewVisible: false, ...layoverOver }), plan("walk", 9, 10, over)];
    const window: FreedomWindow = {
      id: "w", position: "between", beginsAt: at(6), endsAt: at(22), durationMinutes: 960, origin: null, requiredDestination: null, participants: [ANA, BOB],
      hardConstraints: [], confidence: "HIGH", certified: true, reservedMinutes: 0, afterCommitmentId: null, beforeCommitmentId: null,
    };
    const conflict: TemporalConflict = { reason: "TRIP_TEMPORAL_CONFLICT", kind: "PLAN_OVERLAP", commitmentIds: [], planIds: [inConflict], shortfallMinutes: 1, overridden: false, detail: "" };
    const { entries } = replanDay({ now: Date.parse(at(0)), day: DAY, plans, state: { plans, reservations: [], transport: [], commitments: [], safeReturnActiveFor: [], crewIds: [ANA, BOB] }, conflicts: [conflict], signals: [], triggers: [], windows: [window], opportunities: [], actorUserId: BOB });
    const to = entries.find((e) => e.planId === inConflict)!.to?.startsAt;
    return to ? (Date.parse(to) - Date.parse(at(0))) / HOUR : null;
  };
  it("keeps a layover's hours free of plans that its traveller goes to, and of no others", () => {
    assert.equal(movedTo({ participantIds: [BOB] }), 10, "bob's own walk can be during ana's layover");
    assert.equal(movedTo({}), 16, "a walk of both waits until she is back");
    assert.equal(movedTo({ participantIds: [BOB] }, { layover: undefined, takesTimeOf: undefined }), 16, "a private plan that is no layover counts for the whole crew, as before");
  });
  it("leaves the reader's own layover where the flights have it, although it is in conflict", () => {
    const theirs = { participantIds: [BOB], takesTimeOf: [BOB], startsAt: at(6), endsAt: at(8) };
    assert.equal(movedTo({}, { ...theirs, layover: true }, "private"), 6);
    assert.equal(movedTo({}, { ...theirs, layover: undefined }, "private"), 10, "any other plan of theirs is moved out of the way");
  });
});

describe("the timing conflicts Autopilot finds", () => {
  const plan = (id: string, from: number, to: number | null, over: Record<string, unknown> = {}) => toPlanItem({ id, title: id, category: "activity", status: "confirmed", day_date: DAY, starts_at: at(from), ends_at: to === null ? null : at(to), source_type: "manual", ...over });
  const own = plan("layover", 6, 16, { source_type: "layover_session" });
  const found = (...items: ReturnType<typeof plan>[]) => detectTimingConflicts(items).map((i) => i.dedupeKey).sort();
  it("are none between a layover and the stops inside it, and the plans beside it are compared as if it were not there", () => {
    assert.deepEqual(found(own, plan("lunch", 12, 13), plan("stop", 15.5, null)), []);
    assert.deepEqual(found(own, plan("lunch", 12, 13), plan("shops", 12.5, 14)), ["timing:lunch:shops"]);
    assert.deepEqual(found(plan("a", 4, 7), plan("layover", 5, 20, { source_type: "layover_session" }), plan("b", 6.5, 8)), ["timing:a:b", "timing:a:layover"], "a and b overlap, although the layover begins between them");
  });
  it("still name what runs out of it, and what leaves no time beside it", () => {
    assert.deepEqual(found(own, plan("lunch", 12, 13), plan("late", 15, 17)), ["timing:layover:late"]);
    assert.deepEqual(found(plan("breakfast", 5, 5.95), own, plan("dinner", 16.1, 17)), ["timing:breakfast:layover", "timing:layover:dinner"], "ten minutes are needed between two plans");
    assert.deepEqual(found(plan("breakfast", 4, 5), own, plan("dinner", 17, 18)), []);
  });
  it("are each found once, also when a plan begins together with the layover", () => {
    assert.deepEqual(found(own, plan("before", 5, 7), plan("same", 6, 17)), ["timing:before:layover", "timing:before:same", "timing:layover:same"]);
    assert.deepEqual(found(plan("same", 6, 17), own), ["timing:layover:same"]);
  });
  it("name two layovers of one person that overlap, once, unless one holds the other", () => {
    const second = (from: number, to: number) => plan("second", from, to, { source_type: "layover_session" });
    assert.deepEqual([found(own, second(15, 20)), found(second(15, 20), own), found(second(4, 7), own)], [["timing:layover:second"], ["timing:layover:second"], ["timing:second:layover"]]);
    assert.deepEqual([found(own, second(8, 12)), found(own, second(5, 17)), found(own, second(18, 20))], [[], [], []]);
    assert.deepEqual(found(own, second(15, 20), plan("lunch", 12, 13)), ["timing:layover:second"], "the lunch lies inside the first, and is over before the second");
  });
});

describe("a plan that is refused", () => {
  it("is answered as a conflict, in words that do not say whose plan is in the way", () => {
    const said: unknown[] = [], logged: unknown[] = [];
    const res = { status(code: number) { said.push(code); return res; }, json(body: unknown) { said.push(body); return res; } };
    sendKernelRejection(res as never, { ok: false, reason: "TRIP_TEMPORAL_CONFLICT", detail: "the new plan overlaps a confirmed plan; resend with override_conflicts: true", contractVersion: 2 }, { error: (...args) => { logged.push(args); } });
    assert.deepEqual(said, [409, { error: "conflict", message: "Something in this trip is already fixed at that time. Choose another time.", reason: "TRIP_TEMPORAL_CONFLICT" }]);
    assert.deepEqual(logged, [], "it is no outage");
  });
});

describe("looking into a refusal", () => {
  const refused = { data: { ok: false, reason: "TRIP_TEMPORAL_CONFLICT", plan_id: "layover", contract_version: 2 }, error: null };
  const command = (over: Record<string, unknown> = {}) => ({ command_id: "c", trip_id: "trip", actor_user_id: ANA as string | null, actor_role: "user", expected_trip_version: null as number | null, idempotency_key: "k", type: "ADD_PLAN", payload: { title: "Lunch", starts_at: at(9), ends_at: at(10) } as Record<string, unknown>, ...over });
  /** Nothing can be read from it, and it knows how often somebody tried. */
  const unreadable = () => { const sc = { reads: 0, from() { sc.reads++; throw new Error("read"); } }; return sc; };
  const never = () => { throw new Error("sent"); };
  /** A trip with these rows in the way; every filter is ignored. */
  const trip = (rows: unknown[], over: Record<string, unknown> = {}) => ({
    from: (table: string) => {
      const answer = table in over ? over[table] : { data: table === "trips" ? { version: 4 } : rows, error: null };
      const query: any = new Proxy({}, { get: (_t, key) => (key === "then" ? (done: (a: unknown) => unknown) => done(answer) : () => query) });
      return query;
    },
  });

  it("leaves every other answer, command and actor alone, without reading anything", async () => {
    const answers = [{ data: { ok: true, result: { id: "p" } }, error: null }, { data: { ok: false, reason: "TRIP_VERSION_CONFLICT" }, error: null }, { data: null, error: { message: "down" } }];
    const sc = unreadable();
    for (const answer of answers) assert.equal(await resolveLayoverOverlap(sc, command(), answer, never), answer);
    for (const over of [{ type: "CONFIRM_PLAN" }, { type: "ADD_COMMITMENT" }, { actor_role: "system" }, { actor_role: "admin" }, { actor_user_id: null }, { payload: { ...command().payload, override_conflicts: true } }]) {
      assert.equal(await resolveLayoverOverlap(sc, command(over), refused, never), refused, JSON.stringify(over));
      assert.equal(sc.reads, 0, JSON.stringify(over));
    }
  });
  it("gives the refusal back when nothing can be read, or not all of it", async () => {
    const sc = unreadable();
    assert.equal(await resolveLayoverOverlap(sc, command(), refused, never), refused);
    assert.equal(sc.reads, 2, "the version of the trip, and whether the request was accepted meanwhile");
    assert.equal(await resolveLayoverOverlap(trip([layover({ creator_id: BOB })], { trips: { data: null, error: null } }), command(), refused, never), refused, "a trip without a version");
    const thousand = Array.from({ length: 1000 }, (_, i) => layover({ id: String(i), creator_id: BOB }));
    assert.equal(await resolveLayoverOverlap(trip(thousand), command(), refused, never), refused, "a list as long as the server answers at most: something may be missing from it");
  });
  it("gives it back when nothing is found in the way, or not only layovers", async () => {
    for (const rows of [[], [layover({ creator_id: BOB }), { ...layover(), source_type: "manual" }], [{ ...layover(), source_type: "layover_activity" }]]) assert.equal(await resolveLayoverOverlap(trip(rows), command(), refused, never), refused, JSON.stringify(rows));
    for (const payload of [{ title: "Lunch", starts_at: at(9) }, { title: "Lunch", starts_at: at(9), ends_at: at(9) }, { title: "Lunch" }, { title: "Lunch", starts_at: "", ends_at: "" }]) {
      assert.equal(await resolveLayoverOverlap(trip([layover({ creator_id: BOB })]), command({ payload }), refused, never), refused, "a plan without a length is in nobody's way in the database");
    }
  });
  it("takes an old row that ends before it starts for what it is in the database, an empty range in nobody's way", async () => {
    const sent: unknown[] = [];
    const inverted = { ...layover({ id: "old" }), source_type: "manual", starts_at: at(9.75), ends_at: at(9.25) };
    const send = async (c: unknown) => { sent.push(c); return { data: { ok: true, result: { id: "p" } }, error: null }; };
    assert.equal((await resolveLayoverOverlap(trip([layover({ creator_id: BOB }), inverted]), command(), refused, send)).data.ok, true);
    assert.equal(sent.length, 1);
    assert.equal(await resolveLayoverOverlap(trip([layover({ creator_id: BOB }), { ...inverted, starts_at: "2031-05-10T09:30:00.2+00:00", ends_at: "2031-05-10T09:30:00.4+00:00" }]), command(), refused, never), refused, "a fifth of a second is a length");
  });
  it("sends the command as it came when the same request was accepted meanwhile, and gives the refusal back when that is not known", async () => {
    const own = { ...layover({ creator_id: BOB }), source_type: "manual" }, receipt = { data: { ok: true, duplicate: true, result: { id: "p", temporal_conflict: { plan_id: "layover" } } }, error: null };
    const sent: unknown[] = [], first = command();
    const answer = await resolveLayoverOverlap(trip([own], { trip_command_receipts: { data: { command_type: "ADD_PLAN" }, error: null } }), first, refused, async (c) => { sent.push(c); return receipt; });
    assert.deepEqual(sent, [first], "without an override: the receipt is looked for before anything is compared");
    assert.deepEqual(answer.data, { ok: true, duplicate: true, result: { id: "p" } });
    for (const unknown of [{ data: null, error: null }, { data: null, error: { message: "down" } }]) assert.equal(await resolveLayoverOverlap(trip([own], { trip_command_receipts: unknown }), command(), refused, never), refused, JSON.stringify(unknown));
  });
  it("sends the same command again, once, with the override and the version it was judged at", async () => {
    const sent: unknown[] = [];
    const first = command({ client_observed_at: "then" });
    const answer = await resolveLayoverOverlap(trip([layover({ creator_id: BOB })]), first, refused, async (c) => { sent.push(c); return { data: { ok: true, version: 5, result: { id: "p", temporal_conflict: { plan_id: "layover" } } }, error: null }; });
    assert.deepEqual(sent, [{ ...first, expected_trip_version: 4, payload: { ...first.payload, override_conflicts: true } }]);
    assert.deepEqual(answer, { data: { ok: true, version: 5, result: { id: "p" } }, error: null }, "and nobody is told of an override");
    assert.equal(first.payload.override_conflicts, undefined, "what the caller holds is not changed");
  });
  it("passes on what the second answer says when it is another refusal, or no answer", async () => {
    const malformed = { data: { ok: false, reason: "TRIP_COMMAND_MALFORMED", detail: "category" }, error: null }, down = { data: null, error: { message: "down" } };
    const look = (send: () => Promise<typeof malformed | typeof down>) => resolveLayoverOverlap(trip([layover({ creator_id: BOB })]), command(), refused, send);
    assert.equal(await look(async () => malformed), malformed);
    assert.equal(await look(async () => down), down);
    assert.match(String((await look(async () => { throw new Error("connection lost"); })).error), /connection lost/);
  });
});
