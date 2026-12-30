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
import { buildTripOpportunityProjection, _resetOpportunityPortfolios } from "../domain/trips/projections/TripOpportunityProjection.js";
import { buildTripPulseProjection } from "../domain/trips/projections/TripPulseProjection.js";
import { _resetTripDecisionLedger } from "../domain/trips/services/TripDecisionLedger.js";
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

interface World { flags?: Row[]; scopes?: Row[]; claims: Row[]; unreadable?: string[]; tables?: Record<string, Row[]>; warningsUnreadable?: boolean }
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
    : table === "intel_state_snapshots" && w.warningsUnreadable ? warningsFail(from(table)) : from(table);
  return { client, stored };
}
/** The table as it is, except that the question for the warnings (it names its columns, with subject_id first) gets no answer. */
function warningsFail(table: any) {
  const select = table.select.bind(table);
  table.select = (columns: string) => {
    if (!columns.startsWith("subject_id")) return select(columns);
    const answer: any = new Proxy({}, { get: (_t, k) => k === "then" ? (done: any) => done({ data: null, error: { message: "no answer" } }) : () => answer });
    return answer;
  };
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
    const rain = { weather_cache: [{ destination: "Paris", date_key: "2026-09-13", fetched_at: at("11:00"), forecasts_json: [{ date: "2026-09-13", precipMm: 9, weatherCode: 61, summary: "rain" }] }] };
    const walk = { trip_plan_items: [{ id: "walk", trip_id: TRIP, creator_id: OWNER, title: "Walking tour", category: "tour", status: "confirmed", starts_at: at("15:00"), ends_at: at("17:00") }] };
    const shelter = async (claims: Row[]) => {
      fresh();
      const { pulse } = await pulseOf({ claims, tables: { ...rain, ...walk, trip_saved_places: [{ id: "idea", trip_id: TRIP, user_id: OWNER, place_id: VENUE, place_name: "Le Musee", place_type: "museum", lat: 48.86, lng: 2.36 }] } });
      return pulse.signals.flatMap((s) => s.effects).filter((e) => e.kind === "fallback_opportunity").map((e) => e.subjectIds);
    };
    assert.deepEqual(await shelter([]), [["idea"]]);
    assert.deepEqual(await shelter([claim("crowd.level", { level: "unsafe_density" })]), [[]]);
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
  it("claims that cannot be read are UNREAD", async () => {
    assert.equal((await ideasOf({ claims: CLOSED, unreadable: ["intel_state_snapshots"] })).ideas.sources.intelSnapshots, "unread");
  });
});

describe("Compass is given, and so stores, only live claims that may be shown", () => {
  // The tools read the real clock; the trip is in September.
  before(() => { mock.timers.enable({ apis: ["Date"], now: NOW.getTime() }); });
  after(() => { mock.timers.reset(); });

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
});
