/**
 * What the trip pages say is live passes the same gates as everywhere else: the live switches, the emergency stop, the
 * list of released scopes and the privacy gate. The pulse and the opportunities are shown to the crew, given to Compass
 * (whose tool results are stored in the conversation) and kept in the decision ledger.
 *
 * Run: node --import tsx/esm --test src/test/tripLiveClaimGates.test.ts
 */
import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { executeCompassTool } from "../compass/CompassTools.js";
import { wrapUgc } from "../compass/CompassStructuredContext.js";
import { buildTripOpportunityProjection, _resetOpportunityPortfolios } from "../domain/trips/projections/TripOpportunityProjection.js";
import { buildTripPulseProjection } from "../domain/trips/projections/TripPulseProjection.js";
import { buildTripTodayProjection } from "../domain/trips/projections/TripTodayProjection.js";
import { _resetTripDecisionLedger } from "../domain/trips/services/TripDecisionLedger.js";
import { liveTimeFor, placesWithDangerousCrowd } from "../domain/trips/services/TripLiveClaims.js";
import { computeMeetingPoint } from "../domain/trips/services/TripReplanService.js";
import { _clearPromotedScopeCache, liveReleaseEndedSince, readLiveClaims } from "../lib/liveClaimRead.js";
import { makeClient, base } from "./tripHealthProjection.test.js";

type Row = Record<string, any>;
const OWNER = "11111111-1111-1111-1111-111111111111";
const TRIP = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const VENUE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const at = (hhmm: string, day = "13") => `2026-09-${day}T${hhmm}:00.000Z`;
const NOW = new Date(at("12:00"));

const LIVE_FLAGS = ["intel_live_label_crowd", "intel_claim_projection_crowd", "intel_capture_quick_signal", "intel_limited_live"];
const flagsOn = (...flags: string[]): Row[] => flags.map((flag) => ({ flag, enabled: true }));
const released = (...claimTypes: string[]): Row[] => claimTypes.map((type) => ({ scope_key: `|${type}`, expires_at: null, withdrawn_at: null }));
const ALL_TYPES = ["crowd.level", "crowd.trajectory", "event.status", "transit.condition", "closure.state", "queue.wait", "access.reservation"];
const claim = (claim_type: string, value: Row, over: Row = {}): Row => ({
  id: `snap-${claim_type}`, subject_id: VENUE, zone_id: "", claim_type, value, confidence: 0.8, source_count: 20, privacy_eligible: true,
  observed_at: at("11:40"), computed_at: at("11:50"), expires_at: at("13:00"), conflict_state: "none", source_class: "firsthand_unverified", ...over,
});

interface World { flags?: Row[]; scopes?: Row[]; claims: Row[]; unreadable?: string[]; tables?: Record<string, Row[]>; warningsUnreadable?: boolean; /** What asks for these reads fails (the warnings ask for the switches as well). */ claimsUnreadable?: boolean; switchUnreadable?: string }
/** The trip with one saved place, and everything the server stores while it answers. */
function world(w: World) {
  const tables: Record<string, Row[]> = {
    ...base(), trip_stages: [{ id: "st1", trip_id: TRIP, sequence: 1, starts_at: at("00:00", "12"), ends_at: at("23:59", "15") }],
    trip_saved_places: [{ id: "idea", trip_id: TRIP, user_id: OWNER, place_id: VENUE, place_name: "Le Bar", place_type: "park", lat: 48.86, lng: 2.36 }],
    intel_state_snapshots: w.claims, intel_live_promoted_scopes: w.scopes ?? released(...ALL_TYPES), ...w.tables,
  };
  tables.feature_flags = [...tables.feature_flags!, ...(w.flags ?? flagsOn(...LIVE_FLAGS))];
  const client = makeClient(tables, w.unreadable) as any;
  const stored: Row[] = [];
  const from = client.from.bind(client);
  client.from = (table: string) => table === "trip_decisions"
    ? Object.assign(from(table), { insert: async (row: Row) => { stored.push(row); return { data: null, error: null }; } })
    : table === "intel_state_snapshots" && (w.warningsUnreadable || w.claimsUnreadable) ? partFails(from(table), w.warningsUnreadable === true)
    : table === "feature_flags" && w.switchUnreadable ? switchFails(from(table), w.switchUnreadable) : from(table);
  return { client, stored };
}
const noAnswer = (): any => { const answer: any = new Proxy({}, { get: (_t, k) => k === "then" ? (done: any) => done({ data: null, error: { message: "no answer" } }) : () => answer }); return answer; };
/** The table as it is, except that the question for the warnings (it names its columns, with subject_id first), or every other one, gets no answer. */
function partFails(table: any, theWarnings: boolean) {
  const select = table.select.bind(table);
  table.select = (columns: string) => columns.startsWith("subject_id") === theWarnings ? noAnswer() : select(columns);
  return table;
}
/** The switches as they are, except that this one cannot be read. */
function switchFails(table: any, flag: string) {
  const eq = table.eq.bind(table);
  table.eq = (column: string, value: unknown) => column === "flag" && value === flag ? noAnswer() : eq(column, value);
  return table;
}
const settled = () => new Promise((done) => setImmediate(done));
async function pulseOf(w: World) {
  const { client, stored } = world(w);
  const r = await buildTripPulseProjection(client, TRIP, OWNER, { now: NOW });
  assert.ok(r.ok, JSON.stringify(r));
  await settled();
  assert.ok(stored.length > 0, "the decision is stored");
  return { pulse: r.projection, stored: JSON.stringify(stored) };
}
async function ideasOf(w: World) {
  const { client, stored } = world(w);
  const r = await buildTripOpportunityProjection(client, TRIP, OWNER, { now: NOW });
  assert.ok(r.ok, JSON.stringify(r));
  await settled();
  assert.ok(stored.length > 0, "the decision is stored");
  return { ideas: r.projection, first: r.projection.windows[0]!, stored: JSON.stringify(stored) };
}
type Window = Awaited<ReturnType<typeof ideasOf>>["first"];
const verdicts = (w: Window) => [...w.executable, ...w.uncertain, ...w.notExecutable].map((e) => [e.candidateId, e.verdict, e.reasonCodes]);
/** The words of `words` that are in the text: a failure names them, and not the whole answer. */
const said = (text: string, words: RegExp) => [...new Set(text.match(words) ?? [])];
/** Rain on the day of a walk: the pulse then looks for a saved place with a roof. */
const RAINY_WALK: Record<string, Row[]> = {
  weather_cache: [{ destination: "Paris", date_key: "2026-09-13", fetched_at: at("11:00"), forecasts_json: [{ date: "2026-09-13", precipMm: 9, weatherCode: 61, summary: "rain" }] }],
  trip_plan_items: [{ id: "walk", trip_id: TRIP, creator_id: OWNER, title: "Walking tour", category: "tour", status: "confirmed", starts_at: at("15:00"), ends_at: at("17:00") }],
  trip_saved_places: [{ id: "idea", trip_id: TRIP, user_id: OWNER, place_id: VENUE, place_name: "Le Musee", place_type: "museum", lat: 48.86, lng: 2.36 }],
};
const fresh = () => { _resetOpportunityPortfolios(); _resetTripDecisionLedger(); };
beforeEach(fresh);

const BUSY = [claim("crowd.level", { level: "busy" }), claim("crowd.trajectory", { trajectory: "building" })];
const BUSY_WORDS = /crowd_rising|busy|building/g;
const CLOSED = [claim("closure.state", { state: "temporarily_closed" })];
const CLOSED_WORDS = /temporarily_closed|CLOSED_LIVE/g;
/** One way each in which a claim may not be shown. The claims are the same; only the gate differs. */
const NOT_SHOWN: Array<[string, (claims: Row[]) => World]> = [
  ["the privacy gate held it back (one contributor)", (claims) => ({ claims: claims.map((c) => ({ ...c, privacy_eligible: false, source_count: 1 })) })],
  ["its scope was never released", (claims) => ({ claims, scopes: [] })],
  ["its scope was withdrawn", (claims) => ({ claims, scopes: released(...ALL_TYPES).map((s) => ({ ...s, withdrawn_at: at("11:59") })) })],
  ["its release has ended", (claims) => ({ claims, scopes: released(...ALL_TYPES).map((s) => ({ ...s, expires_at: at("11:59") })) })],
  ["the live switches are off", (claims) => ({ claims, flags: [] })],
  ["the emergency stop is on", (claims) => ({ claims, flags: flagsOn(...LIVE_FLAGS, "disable_intel_live_labels") })],
];

describe("the trip pulse shows and stores only live claims that may be shown", () => {
  for (const [why, given] of NOT_SHOWN) {
    it(`nothing of a claim when ${why}`, async () => {
      const { pulse, stored } = await pulseOf(given(BUSY));
      assert.deepEqual(said(JSON.stringify([pulse.signals, pulse.dropped]), BUSY_WORDS), []);
      assert.deepEqual(said(stored, BUSY_WORDS), []);
    });
  }
  it("a quiet place is told in the reason for leaving it out, so that is gated as well", async () => {
    const { pulse, stored } = await pulseOf({ claims: [claim("crowd.level", { level: "quiet" }, { privacy_eligible: false, source_count: 1 })] });
    assert.deepEqual(said(JSON.stringify(pulse.dropped), /quiet/g), []);
    assert.deepEqual(said(stored, /quiet/g), []);
  });
  it("a claim that may be shown is there and stored, at its own confidence: 'none' is no conflict", async () => {
    const { pulse, stored } = await pulseOf({ claims: BUSY });
    assert.deepEqual(pulse.signals.map((s) => [s.kind, s.effects[0]!.subjectIds]), [["crowd_rising", ["idea"]]]);
    assert.equal(pulse.signals[0]!.estimate.confidence, 0.8);
    assert.equal(pulse.sources.find((s) => s.name === "intel_state_snapshots")!.status, "ok");
    assert.deepEqual(said(stored, /crowd_rising/g), ["crowd_rising"]);
  });
  it("a withdrawal counts at once, not when the short memory of the released scopes runs out: the answer is stored", async () => {
    assert.equal((await pulseOf({ claims: BUSY })).pulse.signals.length, 1);
    const { pulse, stored } = await pulseOf({ claims: BUSY, scopes: [] });
    assert.equal(pulse.signals.length, 0);
    assert.deepEqual(said(stored, BUSY_WORDS), []);
  });
  it("a reviewed warning of a dangerous crowd never recommends the place, whatever the crowd does", async () => {
    const danger = claim("crowd.level", { level: "unsafe_density" });
    for (const claims of [[danger], [danger, claim("crowd.trajectory", { trajectory: "building" })]]) {
      const { pulse } = await pulseOf({ claims });
      assert.deepEqual(pulse.signals, []);
      assert.deepEqual(said(JSON.stringify(pulse), /better now/g), []);
    }
  });
  it("nor does another report of the place, when the warning is not released, is from another zone or is less sure", async () => {
    const danger = (over: Row = {}) => claim("crowd.level", { level: "unsafe_density" }, { id: "danger", ...over });
    const busyElsewhere = claim("crowd.level", { level: "busy" }, { id: "z2", zone_id: "z2", confidence: 0.95 });
    const both = [...released(...ALL_TYPES), { scope_key: "z2|crowd.level", expires_at: null, withdrawn_at: null }];
    for (const [why, w] of [
      ["only the trajectory is released", { claims: [danger(), claim("crowd.trajectory", { trajectory: "building" })], scopes: released("crowd.trajectory") }],
      ["the warning is from a zone that is not released", { claims: [danger({ zone_id: "z9" }), ...BUSY] }],
      ["the busy report is surer", { claims: [danger(), busyElsewhere], scopes: both }],
    ] as Array<[string, World]>) {
      fresh();
      const { pulse } = await pulseOf(w);
      assert.deepEqual(pulse.signals, [], why);
      assert.deepEqual(said(JSON.stringify(pulse), /better now/g), [], why);
      fresh();
      const { first } = await ideasOf(w);
      assert.deepEqual(said(JSON.stringify(first), /EXPERIENCE_UNSAFE_DENSITY|EXPERIENCE_BETTER_NOW/g), ["EXPERIENCE_UNSAFE_DENSITY"], `${why}: one reason, and not its opposite as well`);
    }
    assert.equal((await pulseOf({ claims: [danger({ privacy_eligible: false, source_count: 1 }), ...BUSY.slice(1)] })).pulse.signals.length, 1, "a warning that the privacy gate holds back changes nothing");
  });
  it("a place with such a warning is no shelter from the rain either", async () => {
    const shelter = async (claims: Row[], over: Partial<World> = {}) => {
      fresh();
      const { pulse } = await pulseOf({ claims, tables: RAINY_WALK, ...over });
      return pulse.signals.flatMap((s) => s.effects).filter((e) => e.kind === "fallback_opportunity").map((e) => e.subjectIds);
    };
    assert.deepEqual(await shelter([]), [["idea"]]);
    assert.deepEqual(await shelter([claim("crowd.level", { level: "unsafe_density" })]), [[]]);
    // Whatever could not be read: the place may have such a warning, or has one that is told although the other reports are not.
    assert.deepEqual(await shelter([], { warningsUnreadable: true }), [[]], "the warnings");
    assert.deepEqual(await shelter([claim("crowd.level", { level: "unsafe_density" })], { claimsUnreadable: true }), [[]], "the other reports");
    assert.deepEqual(await shelter([], { claimsUnreadable: true }), [["idea"]], "the other reports, and there is no warning");
    for (const flag of LIVE_FLAGS) {
      assert.deepEqual(await shelter([], { switchUnreadable: flag }), [[]], `the switch ${flag}`);
      assert.equal((await pulseOf({ claims: [], switchUnreadable: flag })).pulse.sources.find((s) => s.name === "intel_state_snapshots")!.status, "unread", flag);
    }
    assert.deepEqual(await shelter([], { switchUnreadable: "disable_intel_live_labels" }), [["idea"]], "a stop that cannot be read counts as pulled, as everywhere");
    assert.deepEqual(await shelter([claim("crowd.level", { level: "unsafe_density" })], { flags: [] }), [["idea"]], "live reports are off: nothing is asked");
    // A place saved from Discovery has the number of its community page. Which place of the catalog it is has to be read.
    const fromDiscovery = { ...RAINY_WALK, trip_saved_places: [{ ...RAINY_WALK.trip_saved_places![0]!, place_id: `db/${VENUE}` }] };
    assert.deepEqual(await shelter([], { tables: fromDiscovery }), [["idea"]]);
    assert.deepEqual(await shelter([], { tables: fromDiscovery, unreadable: ["discovery_places"] }), [[]], "which place it is");
  });
  it("warnings that cannot be read are UNREAD, and no crowd recommends a place meanwhile", async () => {
    const { pulse } = await pulseOf({ claims: BUSY, warningsUnreadable: true });
    assert.deepEqual(pulse.signals, []);
    assert.equal(pulse.sources.find((s) => s.name === "intel_state_snapshots")!.status, "unread");
  });
  it("what is said about taxis names the place, and not its number", async () => {
    const { pulse } = await pulseOf({ claims: [claim("transit.condition", { condition: "disrupted" })], tables: { trip_commitments: [{ id: "c1", trip_id: TRIP, type: "dinner", status: "confirmed", starts_at: at("15:00"), required_arrival_at: at("15:00"), title: "Dinner" }] } });
    assert.deepEqual(pulse.signals.map((s) => s.kind), ["taxi_demand_high"]);
    assert.match(pulse.signals[0]!.effects[0]!.detail, /Le Bar/);
    assert.deepEqual(said(JSON.stringify(pulse.signals.map((s) => s.effects.map((e) => e.detail))), new RegExp(VENUE, "g")), []);
  });
  it("a conflict lowers the confidence", async () => {
    const { pulse } = await pulseOf({ claims: BUSY.map((c) => ({ ...c, conflict_state: "contextualized" })) });
    assert.equal(pulse.signals[0]!.estimate.confidence, 0.4);
  });
  it("switched off is said as such; claims or a list of scopes that cannot be read are UNREAD", async () => {
    const status = async (w: World) => (await pulseOf(w)).pulse.sources.find((s) => s.name === "intel_state_snapshots")!.status;
    assert.equal(await status({ claims: BUSY, flags: [] }), "no_source");
    assert.equal(await status({ claims: BUSY, unreadable: ["intel_state_snapshots"] }), "unread");
    assert.equal(await status({ claims: BUSY, unreadable: ["intel_live_promoted_scopes"] }), "unread");
  });
});

describe("the trip's ideas follow only live claims that may be shown", () => {
  for (const [why, given] of NOT_SHOWN) {
    it(`a closure changes nothing when ${why}`, async () => {
      const { first, stored } = await ideasOf(given(CLOSED));
      assert.deepEqual(said(JSON.stringify(first) + stored, CLOSED_WORDS), []);
      fresh();
      assert.deepEqual(verdicts(first), verdicts((await ideasOf({ claims: [] })).first), "as if nobody had said it");
    });
  }
  it("a released closure takes the place out", async () => {
    const { first, ideas } = await ideasOf({ claims: CLOSED });
    assert.deepEqual(first.notExecutable.map((e) => [e.candidateId, e.reasonCodes.includes("EXPERIENCE_CLOSED_LIVE")]), [["idea", true]]);
    assert.equal(ideas.sources.intelSnapshots, "ok");
  });
  it("of two zones that disagree, the claim with the higher confidence counts, in either order", async () => {
    const zones = [claim("closure.state", { state: "temporarily_closed" }), claim("closure.state", { state: "open" }, { id: "z2", zone_id: "z2", confidence: 0.95 })];
    const scopes = [...released(...ALL_TYPES), { scope_key: "z2|closure.state", expires_at: null, withdrawn_at: null }];
    for (const claims of [zones, [...zones].reverse()]) {
      fresh();
      assert.deepEqual(said(JSON.stringify((await ideasOf({ claims, scopes })).first), CLOSED_WORDS), []);
    }
  });
  it("a reviewed warning of a dangerous crowd takes the place out also where live reports are not released, as on the map", async () => {
    const danger = claim("crowd.level", { level: "unsafe_density" });
    const out = async (w: World) => { fresh(); return (await ideasOf(w)).first.notExecutable.some((e) => e.reasonCodes.includes("EXPERIENCE_UNSAFE_DENSITY")); };
    assert.equal(await out({ claims: [danger], scopes: [] }), true);
    assert.equal(await out({ claims: [danger] }), true);
    assert.equal(await out({ claims: [{ ...danger, zone_id: "z9" }, claim("crowd.level", { level: "quiet" }, { confidence: 0.99 })] }), true, "a calmer report from another zone does not cancel it");
    assert.equal(await out({ claims: [{ ...danger, privacy_eligible: false, source_count: 1 }], scopes: [] }), false, "held back by the privacy gate");
    assert.equal(await out({ claims: [{ ...danger, expires_at: at("11:59") }], scopes: [] }), false, "out of date");
    assert.equal(await out({ claims: [danger], flags: [] }), false, "live reports are off");
    assert.equal(await out({ claims: [danger], flags: flagsOn(...LIVE_FLAGS, "disable_intel_live_labels") }), false, "the emergency stop is on");
    assert.equal(await out({ claims: [claim("crowd.level", { level: "packed" })], scopes: [] }), false, "only the warning passes the list");
  });
  it("a queue and a reservation are read under the names that they are stored with", async () => {
    const codes = async (type: string, value: Row) => { fresh(); return (await ideasOf({ claims: [claim(type, value)] })).first.notExecutable.flatMap((e) => e.reasonCodes); };
    assert.ok((await codes("queue.wait", { minMinutes: 600, maxMinutes: 700 })).includes("EXPERIENCE_QUEUE_EXCEEDS_WINDOW"));
    assert.ok((await codes("queue.wait", { minMinutes: 0, maxMinutes: 600 })).includes("EXPERIENCE_QUEUE_EXCEEDS_WINDOW"), "the longer end counts: the visit has to fit");
    assert.ok((await codes("queue.wait", { minMinutes: 600, maxMinutes: null })).includes("EXPERIENCE_QUEUE_EXCEEDS_WINDOW"), "an open end counts from its beginning");
    assert.deepEqual(await codes("queue.wait", { minMinutes: 0, maxMinutes: 0 }), []);
    assert.ok((await codes("access.reservation", { reservation: "required" })).includes("EXPERIENCE_RESERVATION_REQUIRED"));
    for (const reservation of ["recommended", "not_needed", "unknown"]) assert.deepEqual(await codes("access.reservation", { reservation }), [], reservation);
  });
  it("a report whose value cannot be read takes back nothing that another one says", async () => {
    const scopes = [...released(...ALL_TYPES), ...["closure.state", "queue.wait", "access.reservation"].map((type) => ({ scope_key: `z2|${type}`, expires_at: null, withdrawn_at: null }))];
    for (const [type, value, code] of [["closure.state", { state: "temporarily_closed" }, "EXPERIENCE_CLOSED_LIVE"], ["queue.wait", { minMinutes: 600, maxMinutes: 700 }, "EXPERIENCE_QUEUE_EXCEEDS_WINDOW"], ["access.reservation", { reservation: "required" }, "EXPERIENCE_RESERVATION_REQUIRED"]] as const) {
      fresh();
      const { first } = await ideasOf({ scopes, claims: [claim(type, value), claim(type, { unknown_name: 1 }, { id: "z2", zone_id: "z2", confidence: 0.95 })] });
      assert.ok(first.notExecutable[0]?.reasonCodes.includes(code), `${type}: ${JSON.stringify(verdicts(first))}`);
    }
  });
  it("claims that cannot be read are UNREAD", async () => {
    assert.equal((await ideasOf({ claims: CLOSED, unreadable: ["intel_state_snapshots"] })).ideas.sources.intelSnapshots, "unread");
  });
  it("no idea is offered as good while it is not known whether a dangerous crowd was reported there", async () => {
    // Its opening hours are reviewed: without them the place would be uncertain anyway.
    const open = [{ place_id: VENUE, verified: [], party: 2, starts_s: 0, ends_s: 2_000_000_000, observed_s: 0, until_s: 2_000_000_000, opening_hours: { zone: "UTC", from: at("00:00", "12"), until: at("00:00", "16"), windows: [{ opensAt: at("00:00", "12"), closesAt: at("23:59", "15") }] } }];
    const offered = async ({ tables, ...over }: Partial<World>) => { fresh(); const { ideas, first } = await ideasOf({ claims: [], tables: { trip_opportunity_place_reviews: open, ...tables }, ...over }); return [first.executable.length, first.uncertain.map((e) => e.reasonCodes.includes("EXPERIENCE_CROWD_UNKNOWN")), ideas.sources.intelSnapshots]; };
    assert.deepEqual(await offered({}), [1, [], "ok"]);
    assert.deepEqual(await offered({ warningsUnreadable: true }), [0, [true], "unread"]);
    for (const flag of LIVE_FLAGS) assert.deepEqual(await offered({ switchUnreadable: flag }), [0, [true], "unread"], flag);
    assert.deepEqual(await offered({ switchUnreadable: "disable_intel_live_labels" }), [1, [], "none"], "a stop that cannot be read counts as pulled, as everywhere");
    assert.deepEqual(await offered({ warningsUnreadable: true, tables: { trip_saved_places: [{ id: "own", trip_id: TRIP, user_id: OWNER, place_id: null, place_name: "Our corner", place_type: "park", lat: 48.86, lng: 2.36 }] } }), [1, [], "none"], "nobody can report about a place that is in no catalog");
    const own = { id: "own", trip_id: TRIP, user_id: OWNER, place_id: null, place_name: "Our corner", place_type: "park", lat: 48.86, lng: 2.36 }, listed = { ...own, id: "idea", place_id: VENUE };
    assert.deepEqual(await offered({ warningsUnreadable: true, tables: { trip_saved_places: [own, listed] } }), [1, [true], "unread"], "and it stays one beside a place that is in the catalog");
    assert.deepEqual(await offered({ flags: [], warningsUnreadable: true }), [1, [], "none"], "live reports are off");
    for (const off of LIVE_FLAGS) assert.deepEqual(await offered({ flags: flagsOn(...LIVE_FLAGS.filter((f) => f !== off)), switchUnreadable: LIVE_FLAGS.find((f) => f !== off) }), [1, [], "none"], `${off} is off, so live reports are off whatever another switch says`);
  });
  it("an answer with as many warnings as one answer can hold may have been cut off, so the places are asked for in small groups", async () => {
    const full = (n: number) => Array.from({ length: n }, (_, i) => claim("crowd.level", { level: "busy" }, { id: `r${i}` }));
    assert.deepEqual(await placesWithDangerousCrowd(world({ claims: full(999) }).client, [VENUE], NOW), new Set());
    assert.equal(await placesWithDangerousCrowd(world({ claims: full(1000) }).client, [VENUE], NOW), null);
    const places = Array.from({ length: 60 }, (_, i) => `place-${i}`), asked: number[] = [];
    const { client } = world({ claims: places.map((id) => claim("crowd.level", { level: "unsafe_density" }, { id, subject_id: id })) });
    const from = client.from.bind(client);
    client.from = (table: string) => { const t = from(table); const within = t.in.bind(t); t.in = (column: string, ids: string[]) => { if (table === "intel_state_snapshots") asked.push(ids.length); return within(column, ids); }; return t; };
    assert.deepEqual(await placesWithDangerousCrowd(client, places, NOW), new Set(places));
    assert.deepEqual(asked, [25, 25, 10]);
  });
  it("one read that failed is told to nobody as a change, and Today names what is missing", async () => {
    const good = (await ideasOf({ claims: [] })).ideas;
    assert.equal(good.event?.trigger, "initial");
    for (const failed of [{ warningsUnreadable: true }, { claimsUnreadable: true }]) {
      const { ideas, stored } = await ideasOf({ claims: [], ...failed });
      assert.equal(ideas.event, null);
      assert.match(ideas.notify.reason, /could not be read/);
      assert.deepEqual(said(stored, /opportunity_portfolio/g), [], "and it is not what the next answer is compared with");
    }
    const again = (await ideasOf({ claims: [] })).ideas;
    assert.deepEqual([again.event?.trigger, again.event?.significance], ["recompute", "none"]);
    const today = async (w: World) => { fresh(); const r = await buildTripTodayProjection(world(w).client, TRIP, OWNER, { now: NOW }); assert.ok(r.ok, JSON.stringify(r)); return r.projection.unreadSources; };
    assert.deepEqual(await today({ claims: [] }), []);
    assert.deepEqual(await today({ claims: [], warningsUnreadable: true }), ["intel_state_snapshots"]);
  });
  it("a question about another moment is not kept as the answer that the next one is compared with", async () => {
    const { client, stored } = world({ claims: [] });
    const ask = async (day: string, keep?: boolean) => { const r = await buildTripOpportunityProjection(client, TRIP, OWNER, { now: new Date(at("12:00", day)), keep }); assert.ok(r.ok, JSON.stringify(r)); await settled(); return r.projection; };
    const kept = () => stored.filter((r) => JSON.stringify(r).includes("opportunity_portfolio")).length;
    assert.equal((await ask("14", false)).event, null);
    assert.equal(kept(), 0);
    assert.equal((await ask("13")).event?.trigger, "initial", "the first answer that counts");
    assert.equal(kept(), 1);
  });
  it("a direct future preview cannot replace the current portfolio when keep is omitted", async () => {
    mock.timers.enable({ apis: ["Date"], now: NOW.getTime() });
    try {
      const { client, stored } = world({ claims: CLOSED });
      const project = async (now: Date) => {
        const result = await buildTripOpportunityProjection(client, TRIP, OWNER, { now, liveNow: liveTimeFor(now) });
        assert.ok(result.ok, JSON.stringify(result));
        await settled();
        return result.projection;
      };
      const saved = () => stored.filter((r) => r.decision_type === "opportunity_portfolio").length;
      assert.equal((await project(NOW)).event?.trigger, "initial");
      assert.equal(saved(), 1);
      mock.timers.tick(1000);
      const preview = await project(new Date(at("13:30"))); // The closure expires at 13:00.
      assert.equal(preview.event, null);
      assert.equal(preview.notify.wouldNotify, false);
      assert.equal(saved(), 1);
      mock.timers.tick(1000);
      assert.equal((await project(new Date())).event?.significance, "none");
      assert.equal(saved(), 2);
    } finally {
      mock.timers.reset();
    }
  });
  it("a meeting point is not where a dangerous crowd was reported, and says when that could not be read", async () => {
    const meet = async (w: World) => {
      fresh();
      const r = await computeMeetingPoint(world(w).client, TRIP, OWNER, { now: NOW });
      assert.ok(r.ok, JSON.stringify(r));
      const refused = (why: "VENUE_UNSAFE_DENSITY" | "VENUE_CROWD_UNKNOWN") => r.result.refused.filter((o) => o.refusals.includes(why)).map((o) => o.candidateId);
      return { refused: refused("VENUE_UNSAFE_DENSITY"), doubted: refused("VENUE_CROWD_UNKNOWN"), unread: r.unread.includes("intel_state_snapshots") };
    };
    mock.timers.enable({ apis: ["Date"], now: NOW.getTime() });
    try {
      const danger = claim("crowd.level", { level: "unsafe_density" });
      assert.deepEqual(await meet({ claims: [] }), { refused: [], doubted: [], unread: false });
      assert.deepEqual(await meet({ claims: [danger] }), { refused: ["saved:idea"], doubted: [], unread: false });
      assert.deepEqual(await meet({ claims: [danger], scopes: [] }), { refused: ["saved:idea"], doubted: [], unread: false }, "not released, as on the map");
      assert.deepEqual(await meet({ claims: [{ ...danger, privacy_eligible: false }] }), { refused: [], doubted: [], unread: false }, "held back by the privacy gate");
      assert.deepEqual(await meet({ claims: [danger], warningsUnreadable: true }), { refused: [], doubted: ["saved:idea"], unread: true });
      assert.deepEqual(await meet({ claims: [danger], unreadable: ["discovery_places"], tables: { trip_saved_places: [{ id: "idea", trip_id: TRIP, user_id: OWNER, place_id: `db/${VENUE}`, place_name: "Le Bar", place_type: "park", lat: 48.86, lng: 2.36 }] } }), { refused: [], doubted: ["saved:idea"], unread: true }, "which place of the catalog it is could not be read");
      // A plan at the very same spot is that place; one elsewhere is not. A place that is in no catalog cannot have a warning.
      const spots = { trip_saved_places: [{ id: "idea", trip_id: TRIP, user_id: OWNER, place_id: VENUE, place_name: "Le Bar", place_type: "park", lat: 48.86, lng: 2.36 }, { id: "own", trip_id: TRIP, user_id: OWNER, place_id: null, place_name: "Our corner", place_type: "park", lat: 48.87, lng: 2.37 }],
        trip_plan_items: [["same", 48.86, 2.36], ["corner", 48.87, 2.37]].map(([id, lat, lng]) => ({ id, trip_id: TRIP, creator_id: OWNER, title: "Drinks", category: "meeting_point", status: "confirmed", lat, lng })) };
      assert.deepEqual(await meet({ claims: [danger], tables: spots }), { refused: ["plan:same", "saved:idea"], doubted: [], unread: false });
      assert.deepEqual(await meet({ claims: [], warningsUnreadable: true, tables: spots }), { refused: [], doubted: ["plan:same", "saved:idea"], unread: true });
      assert.deepEqual(await meet({ claims: [], tables: spots }), { refused: [], doubted: [], unread: false });
      const twice = { ...spots, trip_saved_places: [...spots.trip_saved_places, { ...spots.trip_saved_places[1]!, id: "mine", lat: 48.86, lng: 2.36 }, { ...spots.trip_saved_places[1]!, id: "east", lat: 48.86, lng: 2.38 }] };
      assert.deepEqual(await meet({ claims: [danger], tables: twice }), { refused: ["plan:same", "saved:idea", "saved:mine"], doubted: [], unread: false }, "saved by hand at that spot, after the other one; the place further east is another one");
    } finally { mock.timers.reset(); }
  });
});

describe("the time that somebody asks about is not the time by which live reports are judged", () => {
  before(() => { mock.timers.enable({ apis: ["Date"], now: NOW.getTime() }); });
  after(() => { mock.timers.reset(); });

  it("a question about tomorrow does not keep today's released scopes in memory until then", async () => {
    const tomorrow = new Date(at("12:00", "14")), claims = BUSY.map((c) => ({ ...c, expires_at: at("13:00", "14") }));
    for (const now of [undefined, tomorrow]) {
      fresh();
      assert.equal((await readLiveClaims(world({ claims }).client, VENUE, { now: tomorrow })).length, 2);
      mock.timers.tick(31_000);
      assert.deepEqual(await readLiveClaims(world({ claims, scopes: [] }).client, VENUE, { now }), [], "withdrawn by another server meanwhile");
      mock.timers.tick(31_000);
    }
  });
  it("a question about the past shows nobody whose sharing has ended since", async () => {
    const past = new Date(at("11:45"));
    for (const build of [buildTripPulseProjection, buildTripOpportunityProjection]) {
      fresh();
      const { client } = world({ claims: [], flags: flagsOn(...LIVE_FLAGS, "trip_crew_map_enabled") }), asked: string[] = [];
      const from = client.from.bind(client);
      client.from = (table: string) => { const t = from(table); if (table === "trip_crew_location_sessions") { const gt = t.gt.bind(t); t.gt = (column: string, value: string) => { asked.push(value); return gt(column, value); }; } return t; };
      assert.ok((await build(client, TRIP, OWNER, { now: past, liveNow: liveTimeFor(past) })).ok);
      assert.deepEqual([...new Set(asked)], [new Date().toISOString()], "the end of a share is compared with the present");
    }
  });
  it("a list from a time that has not come yet is not used: the clock was put back", async () => {
    fresh(); _clearPromotedScopeCache();
    await readLiveClaims(world({ claims: BUSY }).client, VENUE);
    mock.timers.setTime(Date.now() - 1_000);
    assert.deepEqual(await readLiveClaims(world({ claims: BUSY, scopes: [] }).client, VENUE), []);
    mock.timers.setTime(Date.now() + 1_000);
  });
  it("whether a release has ended is in doubt, and counts as ended, when the list does not say it", async () => {
    const row = { scope_key: "|crowd.level", promoted_at: at("10:00"), expires_at: null, withdrawn_at: null };
    const list = (answer: (columns: string) => { data: Row[] | null; error: object | null }) => ({ from: () => ({ select: async (columns: string) => answer(columns) }) });
    const ended = (answer: Parameters<typeof list>[0], types: string[] | null = ["crowd.level"]) => { _clearPromotedScopeCache(); return liveReleaseEndedSince(list(answer), types, Date.parse(at("11:00"))); };
    assert.equal(await ended(() => ({ data: [row], error: null })), false, "released before, and still");
    assert.equal(await ended(() => ({ data: null, error: { message: "no answer" } })), true, "the list cannot be read");
    assert.equal(await ended((columns) => columns.includes("withdrawn_at") ? { data: null, error: { code: "42703", message: 'column "withdrawn_at" does not exist' } } : { data: [{ scope_key: row.scope_key }], error: null }), true, "a database without the ends");
    assert.equal(await ended(() => ({ data: [], error: null }), null), true, "nothing is released any more");
    assert.equal(await ended(() => ({ data: [row], error: null }), ["crowd.level", "queue.wait"]), true, "one of the two kinds has no release");
    _clearPromotedScopeCache();
  });
  it("a question about the past shows no report and no release that has ended since", async () => {
    const past = new Date(at("11:45"));
    const ended = [["the report", { claims: BUSY.map((c) => ({ ...c, expires_at: at("11:55") })) }], ["the release", { claims: BUSY, scopes: released(...ALL_TYPES).map((s) => ({ ...s, expires_at: at("11:55") })) }]] as const;
    for (const [why, w] of [["nothing", { claims: BUSY }], ...ended] as Array<[string, World]>) {
      fresh();
      const r = await buildTripPulseProjection(world(w).client, TRIP, OWNER, { now: past, liveNow: liveTimeFor(past) });
      assert.ok(r.ok);
      assert.equal(r.projection.signals.length, why === "nothing" ? 1 : 0, `${why} has ended`);
    }
    // Neither does a warning that has ended since keep a place out, in the pulse, the ideas or the meeting point.
    const over = claim("crowd.level", { level: "unsafe_density" }, { expires_at: at("11:55") });
    const seen = async (w: World) => {
      fresh();
      const opts = { now: past, liveNow: liveTimeFor(past) }, { client } = world({ ...w, tables: RAINY_WALK });
      const pulse = await buildTripPulseProjection(client, TRIP, OWNER, opts), ideas = await buildTripOpportunityProjection(client, TRIP, OWNER, opts), meet = await computeMeetingPoint(client, TRIP, OWNER, { now: past });
      assert.ok(pulse.ok && ideas.ok && meet.ok);
      return [pulse.projection.signals.flatMap((s) => s.effects.filter((e) => e.kind === "fallback_opportunity").map((e) => e.subjectIds)), ideas.projection.windows[0]!.notExecutable.length, meet.result.refused.some((o) => o.refusals.includes("VENUE_UNSAFE_DENSITY"))];
    };
    assert.deepEqual(await seen({ claims: [over] }), [[["idea"]], 0, false]);
    assert.deepEqual(await seen({ claims: [{ ...over, expires_at: at("13:00") }] }), [[[]], 1, true], "a warning that still holds");
    assert.equal(liveTimeFor(past).getTime(), Date.now());
    assert.equal(liveTimeFor(new Date(at("12:00", "14"))).toISOString(), at("12:00", "14"), "a later moment sees what lasts until then");
  });
});

describe("Compass is given, and so stores, only live claims that may be shown", () => {
  // The tools read the real clock; the trip is in September.
  before(() => { mock.timers.enable({ apis: ["Date"], now: NOW.getTime() }); });
  after(() => { mock.timers.reset(); });

  it("find_meeting_point says which kind of thing could not be read", async () => {
    const info = async (w: World) => { fresh(); return (await executeCompassTool(world(w).client, OWNER, null, "find_meeting_point", { tripId: TRIP }) as any).info as string | undefined; };
    const crowd = /dangerous crowd was reported.*could not be read, so those places are left out/, places = /Some places of the trip could not be read/;
    const of = async (w: World) => { const said = await info(w); return said === undefined ? null : [crowd.test(said), places.test(said), said.endsWith("Say that to the user.")]; };
    assert.equal(await of({ claims: [] }), null);
    assert.deepEqual(await of({ claims: [], warningsUnreadable: true }), [true, false, true]);
    assert.deepEqual(await of({ claims: [], unreadable: ["trip_saved_places"] }), [false, true, true]);
  });

  for (const [tool, words] of [["get_live_conditions", BUSY_WORDS], ["get_opportunities", CLOSED_WORDS]] as const) {
    it(`${tool} says what a released claim says, and nothing of what one contributor said in an area that was never released`, async () => {
      const ask = async (w: World) => {
        const answer = JSON.stringify(await executeCompassTool(world(w).client, OWNER, null, tool, { tripId: TRIP }));
        return { answered: answer.includes('"decisionId"'), said: said(answer, words) };
      };
      assert.notDeepEqual((await ask({ claims: [...BUSY, ...CLOSED] })).said, []);
      fresh();
      const held = await ask({ claims: [...BUSY, ...CLOSED].map((c) => ({ ...c, privacy_eligible: false, source_count: 1 })), scopes: [], flags: [] });
      assert.deepEqual(held, { answered: true, said: [] });
    });
  }
  it("the name that a member gave a place is marked as somebody's text wherever Compass reads it", async () => {
    const taxi: World = { claims: [claim("transit.condition", { condition: "disrupted" })], tables: { trip_commitments: [{ id: "c1", trip_id: TRIP, type: "dinner", status: "confirmed", starts_at: at("15:00"), required_arrival_at: at("15:00"), title: "Dinner" }] } };
    const answer = await executeCompassTool(world(taxi).client, OWNER, null, "get_live_conditions", { tripId: TRIP }) as any;
    const signal = answer.pulse.signals[0];
    assert.equal(signal.kind, "taxi_demand_high");
    assert.equal(signal.estimate.value.zone, wrapUgc("Le Bar"));
  });
});
