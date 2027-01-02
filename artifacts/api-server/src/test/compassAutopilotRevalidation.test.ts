/**
 * census-compass CCL-13 — "revalidate expiring evidence when an action is
 * taken, rather than treating conversational history as current authority".
 *
 * Before this suite `applyProposal` re-verified the TRIP STATE at confirm —
 * settings, lock type, membership — and executed against whatever EVIDENCE
 * had motivated the proposal when it was created, however long ago. A timing
 * conflict that had already been resolved by hand, a meetup that had been
 * un-cancelled, a forecast that had cleared: the repair for it still ran.
 *
 * The rule pinned here: the issue the proposal repairs is RECOMPUTED at
 * confirm from live inputs, and the proposal executes only if that issue is
 * still present. Evidence that cannot be recomputed (a simulated disruption
 * has no live source) is reported as `not_revalidated`, never dressed up as
 * `holds`.
 *
 * Driven over the shared table-backed fake with the Trip Kernel flag ON and a
 * fake `trip_kernel_execute` (see withKernel below). It used to run with the
 * flag ABSENT, over the legacy direct write; census-compass CT-01 deleted that
 * write, so the kernel path is now the only way a change executes at all and
 * the flag has to be on for these cases to reach their own question. The
 * evidence gate still sits before the kernel gate, so an expired proposal is
 * refused for its evidence either way — pinned below and again in
 * compassAutopilotKernelPath.test.ts.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/compassAutopilotRevalidation.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { applyProposal, computeHeartbeat, runAutopilotCheck } from "../compass/CompassAutopilotEngine.js";
import { makeClient } from "./highlightRouteHarness.js";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TRIP = "11111111-0000-4000-8000-000000000001";
const USER = "22222222-0000-4000-8000-000000000002";
const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const P = "cccccccc-0000-4000-8000-00000000000c";

function item(id: string, title: string, startsAt: string, endsAt: string) {
  return {
    id, trip_id: TRIP, title, category: "activity", status: "planned", lock_type: "flexible",
    day_date: "2026-10-01", starts_at: startsAt, ends_at: endsAt, location_name: null, lat: null, lng: null, location_is_private: false,
    source_type: "manual", source_id: null, sort_order: 0, removed_at: null, privacy_scope: "crew", // census-trips §96: a crew-scoped fixture plan (a scope-excluded plan is now dropped, slot included)
  };
}

/** A (10:00–11:00) overlapped by B (10:30–11:30): the conflict `timing:A:B`, keyed on the proposal as `fix:timing:A:B`. */
function overlapping() {
  return [item(A, "Museum", "2026-10-01T10:00:00.000Z", "2026-10-01T11:00:00.000Z"), item(B, "Lunch", "2026-10-01T10:30:00.000Z", "2026-10-01T11:30:00.000Z")];
}
/** The same two items with B already moved to 13:00 — the conflict is gone. */
function resolved() {
  return [item(A, "Museum", "2026-10-01T10:00:00.000Z", "2026-10-01T11:00:00.000Z"), item(B, "Lunch", "2026-10-01T13:00:00.000Z", "2026-10-01T14:00:00.000Z")];
}

/**
 * census-compass CT-01 removed applyProposal's direct `trip_plan_items` write,
 * so a change now EXECUTES only as a Trip Kernel command. The shared harness
 * does not model `trip_kernel_execute` (`rpc not modelled`), so this suite
 * wraps the client with a fake function that applies the command's patch to the
 * store — which is what the real kernel does, and what these cases need in
 * order to keep asserting that a live issue's repair actually runs. The flag is
 * seeded ON for the same reason: with it off every case below would be refused
 * for the flag and CCL-13's own question would never be reached.
 *
 * The flag-OFF refusal is pinned in compassAutopilotKernelPath.test.ts.
 */
function withKernel(sc: any) {
  sc.rpc = async (name: string, args: any) => {
    if (name !== "trip_kernel_execute") return { data: null, error: { message: "rpc not modelled" } };
    const cmd = args?.p_command ?? {};
    const patch = (cmd.payload?.patch ?? {}) as Record<string, unknown>;
    for (const r of sc._store.trip_plan_items ?? []) if (r.id === cmd.payload?.item_id) Object.assign(r, patch);
    return { data: { ok: true, duplicate: false, version: 2, event_id: "e1", sequence: 1, result: null, contract_version: 2 }, error: null };
  };
  return sc;
}

function state(items: any[]) {
  return {
    feature_flags: [{ flag: "trip_kernel_enabled", enabled: true }],
    trips: [{ id: TRIP, destination_city: null, start_date: "2026-10-01", end_date: "2026-10-03" }],
    trip_plan_items: items, trip_proposals: [], trip_stages: [],
    trip_autopilot_settings: [],
    meetups: [],
  };
}

/** The repair a timing conflict produces: move B to 13:00. */
const MOVE_B = [{ itemId: B, title: "Lunch", lockType: "flexible", before: { startsAt: "2026-10-01T10:30:00.000Z" }, after: { startsAt: "2026-10-01T13:00:00.000Z", endsAt: "2026-10-01T14:00:00.000Z" } }];

describe("CCL-13 — the issue a proposal repairs is recomputed at confirm", () => {
  it("POSITIVE CONTROL: the conflict still holds → the change is applied", async () => {
    const sc = withKernel(makeClient(state(overlapping())));
    const r = await applyProposal(sc as any, { id: P, trip_id: TRIP, user_id: USER, issue_type: "timing_conflict", dedupe_key: `fix:timing:${A}:${B}`, changes: MOVE_B });
    assert.equal(r.applied, 1, JSON.stringify(r));
    assert.deepEqual(r.blocked, []);
    assert.equal(r.evidence, "holds");
    assert.equal(sc._store.trip_plan_items.find((i: any) => i.id === B)?.starts_at, "2026-10-01T13:00:00.000Z");
  });

  it("the conflict was resolved by hand since the proposal → NOTHING is applied, and the reason says why", async () => {
    const sc = withKernel(makeClient(state(resolved())));
    const before = JSON.stringify(sc._store.trip_plan_items);
    const r = await applyProposal(sc as any, { id: P, trip_id: TRIP, user_id: USER, issue_type: "timing_conflict", dedupe_key: `fix:timing:${A}:${B}`, changes: MOVE_B });
    assert.equal(r.applied, 0, JSON.stringify(r));
    assert.equal(r.evidence, "expired");
    assert.equal(r.blocked.length, 1);
    assert.match(r.blocked[0]!, /no longer holds/);
    assert.equal(JSON.stringify(sc._store.trip_plan_items), before, "a plan item was written on expired evidence");
  });

  it("a proposal whose evidence has no live source (simulated disruption) executes and SAYS it was not revalidated", async () => {
    const sc = withKernel(makeClient(state(overlapping())));
    const r = await applyProposal(sc as any, { id: P, trip_id: TRIP, user_id: USER, issue_type: "disruption_recovery", dedupe_key: `fix:cancelled:${A}`, changes: MOVE_B });
    assert.equal(r.applied, 1, JSON.stringify(r));
    assert.equal(r.evidence, "not_revalidated");
  });

  it("a proposal row written before the key existed (no dedupe_key) is not revalidated, and says so rather than pretending", async () => {
    const sc = withKernel(makeClient(state(resolved())));
    const r = await applyProposal(sc as any, { id: P, trip_id: TRIP, user_id: USER, issue_type: "timing_conflict", changes: MOVE_B });
    assert.equal(r.evidence, "not_revalidated");
  });

  it("the confirm route selects the key the revalidation needs and puts the verdict on the wire", () => {
    const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const route = strip(readFileSync(join(SRC, "routes", "compassAutopilot.ts"), "utf8"));
    assert.match(route, /select\("id, trip_id, user_id, issue_type, reason, changes, status, dedupe_key"\)/);
    assert.match(route, /evidence/);
  });
});

/*
 * ── MUTATION LOG (2026-09-19) ────────────────────────────────────────────────
 * Before the gate: 0 pass / 5 fail. After: 5 / 0, and compass-autopilot.test.ts
 * (which drives the same confirm route end to end) 12 / 0. Each applied alone:
 *   M1 the `expired` early-return removed .......... 1 red
 *   M2 every proposal reads as `holds` ............. 2 red
 *   M3 presence never recomputed (always true) ..... 1 red
 *   M4 the `fix:` prefix not stripped .............. 3 red (incl. the route suite's confirm)
 */

const clientOver = (store: Record<string, any[]>, unreadable: string[] = []) =>
  withKernel(makeClient(store, { errors: Object.fromEntries(unreadable.map((table) => [table, { message: `${table} unreadable` }])) }));
const planOf = (sc: any) => sc._store.trip_plan_items.map((i: any) => [i.title, i.status, i.starts_at.slice(11, 16)]);
/** What the check itself stored, read back as the confirm route reads it. */
const stored = (sc: any) => ({ id: P, trip_id: TRIP, user_id: USER, ...sc._store.trip_autopilot_proposals[0] });

describe("a clash between two plans while nothing tells what their hours mean", () => {
  /** Dinner, typed as 19:00 to 21:00 in Bangkok, and a show at an exact moment, 20:30 there. */
  const evening = () => ({
    ...state([{ ...item(A, "Dinner", "2026-10-01T19:00:00.000Z", "2026-10-01T21:00:00.000Z"), category: "dining" },
      { ...item(B, "Show", "2026-10-01T13:30:00.000Z", "2026-10-01T15:00:00.000Z"), source_type: "opportunity" }]),
    trips: [{ id: TRIP, destination_city: null, start_date: "2026-10-01", end_date: "2026-10-03", timezone: "Asia/Bangkok" }], trip_autopilot_proposals: [] as any[],
  });
  const suggestion = async () => { const sc = clientOver(evening()); await runAutopilotCheck(sc as any, TRIP, USER); return stored(sc); };

  it("is found, suggested and repaired while everything can be read", async () => {
    const sc = clientOver(evening()), proposal = await suggestion();
    assert.deepEqual([proposal.issue_type, proposal.dedupe_key], ["timing_conflict", `fix:timing:${A}:${B}`]);
    const beat = await computeHeartbeat(sc as any, TRIP, USER, { nowMs: Date.parse("2026-09-30T00:00:00Z") });
    assert.deepEqual([beat.status, beat.issues.length, beat.unreadSources], ["at_risk", 1, []]);
    const r = await applyProposal(sc as any, proposal);
    assert.deepEqual([r.applied, r.evidence, r.unread], [1, "holds", undefined], JSON.stringify(r));
  });

  for (const table of ["trip_stages", "trips", "trip_proposals"]) {
    it(`${table} cannot be read: the suggestion stays open, and the check and the heartbeat say that they could not look`, async () => {
      const proposal = await suggestion(), sc = clientOver(evening(), [table]), before = planOf(sc);
      const r = await applyProposal(sc as any, proposal);
      assert.deepEqual([r.applied, r.evidence, r.unread, r.blocked], [0, "not_revalidated", true, ["what tells the hours of these plans could not be read, so the clash this proposal repairs could not be re-checked — nothing was changed"]]);
      assert.deepEqual(planOf(sc), before);
      const beat = await computeHeartbeat(sc as any, TRIP, USER, { nowMs: Date.parse("2026-09-30T00:00:00Z") });
      const check = await runAutopilotCheck(sc as any, TRIP, USER);
      for (const { issues, unreadSources } of [beat, check]) assert.deepEqual([issues.length, unreadSources.includes("trip_plan_item_times")], [0, true]);
      assert.equal(beat.status, "unknown");
    });
  }

  it("two typed hours overlap by their digits, whatever clock they are on", async () => {
    const store = evening(); Object.assign(store.trip_plan_items[1], { source_type: "manual", starts_at: "2026-10-01T20:30:00.000Z", ends_at: "2026-10-01T22:00:00.000Z" });
    const sc = clientOver(store, ["trip_stages"]), beat = await computeHeartbeat(sc as any, TRIP, USER);
    assert.deepEqual([beat.status, beat.issues.length], ["at_risk", 1]);
    assert.equal((await applyProposal(sc as any, await suggestion())).evidence, "holds");
  });

  it("is over when one of the two is gone or has no hour any more, whatever else cannot be read", async () => {
    const proposal = await suggestion();
    for (const change of [(plan: any[]) => { plan.pop(); }, (plan: any[]) => { Object.assign(plan[0], { starts_at: null, ends_at: null }); }]) {
      const store = evening(); change(store.trip_plan_items);
      const r = await applyProposal(clientOver(store, ["trip_stages"]) as any, proposal);
      assert.deepEqual([r.applied, r.evidence, r.unread], [0, "expired", undefined], JSON.stringify(r));
    }
  });

  it("a plan without an hour leaves nothing open", async () => {
    const store = evening(); for (const plan of store.trip_plan_items) Object.assign(plan, { starts_at: null, ends_at: null });
    const beat = await computeHeartbeat(clientOver(store, ["trip_stages"]) as any, TRIP, USER);
    assert.deepEqual([beat.status, beat.unreadSources], ["healthy", []]);
  });
});

describe("the suggestion that the check makes for a cancelled meetup", () => {
  const M = "dddddddd-0000-4000-8000-00000000000d";
  const store = (meetup = "cancelled") => ({
    ...state([{ ...item(A, "Hike", "2026-10-01T10:00:00.000Z", "2026-10-01T11:00:00.000Z"), source_type: "meetup", source_id: M }, item(B, "Lunch", "2026-10-01T13:00:00.000Z", "2026-10-01T14:00:00.000Z")]),
    meetups: [{ id: M, status: meetup }], trip_autopilot_proposals: [] as any[],
  });
  const suggestion = async () => { const sc = clientOver(store()); await runAutopilotCheck(sc as any, TRIP, USER); return stored(sc); };
  const UNTOUCHED = [["Hike", "planned", "10:00"], ["Lunch", "planned", "13:00"]];

  it("cancels its plan and moves the next one up while the meetup is still cancelled", async () => {
    const proposal = await suggestion(), sc = clientOver(store());
    assert.deepEqual([proposal.issue_type, proposal.dedupe_key], ["disruption_recovery", `fix:social:${A}:cancelled`]);
    const r = await applyProposal(sc as any, proposal);
    assert.deepEqual([r.applied, r.evidence, r.blocked], [2, "holds", []]);
    assert.deepEqual(planOf(sc), [["Hike", "cancelled", "10:00"], ["Lunch", "planned", "11:00"]]);
  });

  it("is over when the meetup is on again: its plan stays", async () => {
    const sc = clientOver(store("active")), r = await applyProposal(sc as any, await suggestion());
    assert.deepEqual([r.applied, r.evidence, r.unread], [0, "expired", undefined], JSON.stringify(r));
    assert.deepEqual(planOf(sc), UNTOUCHED);
  });

  it("stays open while the meetup cannot be read", async () => {
    const sc = clientOver(store(), ["meetups"]), r = await applyProposal(sc as any, await suggestion());
    assert.deepEqual([r.applied, r.unread], [0, true], JSON.stringify(r));
    assert.deepEqual(planOf(sc), UNTOUCHED);
  });

  it("was carried out in part: the next try does the rest, also while the meetup cannot be read", async () => {
    for (const unreadable of [[], ["meetups"]]) {
      const half = store(); half.trip_plan_items[0]!.status = "cancelled";
      const sc = clientOver(half, unreadable), r = await applyProposal(sc as any, await suggestion());
      assert.deepEqual([r.applied, r.evidence, r.unread, r.blocked], [1, "not_revalidated", undefined, []], JSON.stringify(r));
      assert.deepEqual(planOf(sc), [["Hike", "cancelled", "10:00"], ["Lunch", "planned", "11:00"]]);
    }
  });
});

describe("a suggestion for rain while no forecast is to be had", () => {
  const BOOKING = "eeeeeeee-0000-4000-8000-00000000000e";
  const trip = { id: TRIP, destination_city: "Lisbon", start_date: "2026-10-01", end_date: "2026-10-03", timezone: "Europe/Lisbon" };
  const confirm = async (over: Record<string, unknown> | null, unreadable: string[] = [], bookings: any[] = []) => {
    const realFetch = globalThis.fetch; globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
    try {
      const plan = over ? [{ ...item(B, "Picnic", "2026-10-01T10:30:00.000Z", "2026-10-01T11:30:00.000Z"), ...over }] : [];
      const r = await applyProposal(clientOver({ ...state(plan), trips: [trip], trip_reservations: bookings }, unreadable) as any, {
        id: P, trip_id: TRIP, user_id: USER, issue_type: "weather_clash", dedupe_key: `fix:weather:${B}:2026-10-01`, changes: [{ itemId: B, title: "Picnic", lockType: "flexible", before: { status: "planned" }, after: { status: "tentative" } }],
      });
      assert.equal(r.applied, 0);
      return [r.evidence, r.unread ?? false, r.blocked[0]!.split(" could not be read")[0]];
    } finally { globalThis.fetch = realFetch; }
  };

  it("stays open for a plan that still stands on that day", async () => {
    assert.deepEqual(await confirm({}), ["not_revalidated", true, "the forecast"]);
    assert.deepEqual(await confirm({ day_date: null }), ["not_revalidated", true, "the forecast"], "the day of its hour");
  });

  it("is over for a plan that is gone, on another day, or no longer outdoors: no forecast is needed for that", async () => {
    for (const plan of [null, { day_date: "2026-10-02", starts_at: "2026-10-02T10:30:00.000Z", ends_at: null }, { day_date: "2026-10-02", starts_at: null, ends_at: null }, { category: "dining" }]) {
      assert.deepEqual((await confirm(plan)).slice(0, 2), ["expired", false], JSON.stringify(plan));
    }
    assert.deepEqual((await confirm(null, ["trips"])).slice(0, 2), ["expired", false], "nor is the trip");
  });

  it("stays open while the booking cannot be read that tells the day of its plan", async () => {
    const plan = { source_id: BOOKING, day_date: "2026-09-30", starts_at: "2026-10-01T10:30:00.000Z", ends_at: null };
    const booking = { id: BOOKING, trip_id: TRIP, type: "activity", created_from: "paste", starts_at: plan.starts_at, ends_at: null, extraction: { startsAt: "2026-10-01T10:30", type: "activity" } };
    assert.deepEqual(await confirm(plan, [], [booking]), ["not_revalidated", true, "the forecast"], "its text names 1 October");
    assert.deepEqual(await confirm(plan, ["trip_reservations"], [booking]), ["not_revalidated", true, "what tells the day of this plan"]);
  });
});
