/**
 * The published D7 / D28 report and the trial's state (retention upgrade R2, R3), and the two admin reads. What is counted,
 * and for whom, is decided in PostgreSQL: db/retentionTaskReport.db.test.ts and db/notificationAllowance.db.test.ts.
 */
import assert from "node:assert/strict";
import http from "node:http";
import { after, describe, it } from "node:test";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import {
  RETENTION_DEFINITIONS, RETENTION_METRIC_VERSION, RETENTION_OUTCOMES, allocationCheck, exactP, publishRetentionReport, publishTrialReport, sameShare, wilson, type RawRetentionReport, type RawTrialReport, type RetentionOutcome,
} from "../lib/retentionTaskReport.js";
import adminRankingMetricsRouter from "../routes/adminRankingMetrics.js";

type Counts = Partial<Record<RetentionOutcome, number>>;
const horizon = (outcomes: Counts, immature = 0) => {
  const all = Object.fromEntries(RETENTION_OUTCOMES.map((o) => [o, outcomes[o] ?? 0])) as Record<RetentionOutcome, number>;
  const mature = Object.values(all).reduce((a, b) => a + b, 0);
  return { mature, immature, next_matures_at: null, outcomes: all, measured: mature - all.unmeasured, active: all.qualified + all.active_without_task, not_active_and_not_measured: all.unmeasured, stages: {}, qualified_by_served_page_only: 0, late_tasks_not_counted: 0,
    tasks: { participations: 0, unique: 0, by_source: {}, participations_by_evidence: {} } };
};
function trial(t: Counts, c: Counts, over: { status?: string; target?: number; metric?: string; removed?: [number, number]; immature?: number; assigned?: [number, number]; share?: number; gap?: { since: string; hours: number } } = {}): RawRetentionReport {
  const arm = (x: Counts, i: 0 | 1) => { const h = horizon(x, over.immature); return { assigned: over.assigned?.[i] ?? h.mature + h.immature, removed: over.removed?.[i] ?? 0, horizons: { d7: h, d28: h } }; };
  return { metric_version: RETENTION_METRIC_VERSION, cohort: "trial:x", as_of: "2027-01-01T00:00:00Z", anchor: null, lateness_hours: 48,
    trial: { protocol_version: "p1", metric_version: over.metric ?? RETENTION_METRIC_VERSION, policy_version: "v", status: over.status ?? "stopped", treatment_share: over.share ?? 0.5, target_assigned: over.target ?? 2, started_at: "2026-09-01T00:00:00Z", stopped_at: "2026-12-01T00:00:00Z", out_of_effect: { d7: over.gap ?? null, d28: over.gap ?? null } },
    arms: { treatment: arm(t, 0), control: arm(c, 1) }, tasks_shared_across_arms: { d7: 0, d28: 0 }, records_in_period: null };
}

describe("the published retention report", () => {
  it("rates stand on everybody who is mature, and open results are a bound, not a no", () => {
    const d7 = publishRetentionReport(trial({ qualified: 20, task_without_visit: 5, unmeasured: 10, attendance_unreported: 5, active_without_task: 30, no_activity: 30 }, { no_activity: 100 })).arms.treatment!.horizons.d7;
    assert.deepEqual([d7.mature, d7.task_qualified_return!.rate, d7.task_qualified_return!.upper_bound_if_every_open_result_counted], [100, 0.2, 0.4]);
    assert.deepEqual([d7.coverage.open_results, d7.coverage.open_share, d7.coverage.visit_record_alive], [20, 0.2, 90]);
    assert.deepEqual([d7.app_activity_return!.people, d7.app_activity_return!.rate, d7.app_activity_return!.upper_bound_if_every_open_result_counted], [50, 0.5, 0.6], "being active is its own figure");
  });
  it("nobody mature is no rate, never 0 %", () => {
    const report = publishRetentionReport(trial({}, {}, { immature: 5 })), d7 = report.pooled!.d7!;
    assert.deepEqual([d7.status, d7.task_qualified_return.rate, d7.task_qualified_return.interval_95, d7.coverage.open_share, report.arms.treatment!.horizons.d7.status], ["nobody_mature", null, null, null, "nobody_mature"]);
  });
  it("before the end an arm shows how far it is and not how it is doing; the results stand for both together", () => {
    const half = [{ qualified: 30, no_activity: 70 }, { qualified: 10, no_activity: 90 }] as const;
    for (const [why, over] of [["enrolment_open", { status: "running", target: 2000 }], ["not_everybody_mature", { immature: 5 }]] as const) {
      const r = publishRetentionReport(trial(...half, over));
      assert.deepEqual(r.comparison!.d7, { withheld: why });
      for (const arm of ["treatment", "control"]) {
        const h = r.arms[arm]!.horizons.d7;
        assert.deepEqual([Object.keys(h).sort(), h.status, h.mature], [["coverage", "immature", "mature", "next_matures_at", "status", "withheld_with_the_comparison"], "interim", 100], `${why} ${arm}`);
      }
      assert.deepEqual([r.pooled!.d7!.mature, r.pooled!.d7!.task_qualified_return.rate, r.pooled!.d7!.results.no_activity, r.pooled!.d7!.status], [200, 0.2, 160, "interim"]);
      assert.ok(!/0\.3\b|0\.1\b/.test(JSON.stringify([r.arms, r.pooled, r.comparison])), "no rate of one arm");
    }
    const done = publishRetentionReport(trial(...half));
    assert.deepEqual([done.arms.treatment!.horizons.d7.status, done.arms.treatment!.horizons.d7.task_qualified_return!.rate, done.pooled!.d7!.task_qualified_return.rate], ["complete", 0.3, 0.2]);
    const odd = publishRetentionReport(trial({ qualified: 30, no_activity: 970 }, { qualified: 10, no_activity: 690 }));
    assert.deepEqual([odd.comparison!.d7, odd.arms.control!.horizons.d7.task_qualified_return!.people], [{ withheld: "allocation_mismatch" }, 10], "everybody is mature: the numbers are needed to find the cause");
    assert.equal(publishRetentionReport({ ...trial(...half, { immature: 5 }), trial: null }).pooled, null, "a snapshot has one group");
  });
  it("refuses counts that do not add up, and another contract", () => {
    const wrong = trial({ qualified: 3 }, { qualified: 3 });
    wrong.arms.treatment!.horizons.d7 = { ...wrong.arms.treatment!.horizons.d7, mature: 4 };
    assert.throws(() => publishRetentionReport(wrong), /3 results for 4 mature people/);
    const twice = trial({ qualified: 3 }, { qualified: 3 });
    twice.arms.control!.horizons.d28 = { ...twice.arms.control!.horizons.d28, not_active_and_not_measured: 1 };
    assert.throws(() => publishRetentionReport(twice), /retention report/, "a share above everybody");
    assert.throws(() => publishRetentionReport({ ...trial({}, {}), metric_version: "retention-tasks/v2" }), /this server publishes retention-tasks\/v1/);
  });
  it("compares the arms only when the record is complete and was made alike in both", () => {
    const many = { qualified: 300, no_activity: 700 }, fewer = { qualified: 200, no_activity: 800 };
    const d7 = (r: RawRetentionReport) => publishRetentionReport(r).comparison!.d7;
    const good = d7(trial(many, fewer));
    assert.equal(good.withheld, null);
    assert.ok(good.withheld === null && good.difference === 0.1 && good.interval_95.low > 0.06 && good.interval_95.low < 0.063 && good.interval_95.high > 0.137 && good.interval_95.high < 0.139, JSON.stringify(good));
    for (const [why, r] of [
      ["metric_version_differs", trial(many, fewer, { metric: "retention-tasks/v0" })], ["nobody_mature", trial(many, {})],
      ["enrolment_open", trial(many, fewer, { status: "running", target: 5000 })], ["not_everybody_mature", trial(many, fewer, { immature: 1 })],
      ["allocation_mismatch", trial(many, { qualified: 200, no_activity: 600 })], ["removals_differ", trial(many, fewer, { removed: [60, 10], assigned: [1000, 1000] })],
      ["coverage_differs", trial({ qualified: 300, no_activity: 600, unmeasured: 100 }, { qualified: 300, no_activity: 690, unmeasured: 10 })],
      ["nothing_measured", trial({ unmeasured: 1000 }, { unmeasured: 1000 })],
    ] as const) assert.deepEqual(d7(r), { withheld: why });
    const open = d7(trial({ qualified: 300, no_activity: 650, unmeasured: 50 }, { qualified: 300, no_activity: 650, unmeasured: 50 }));
    assert.ok(open.withheld === null && open.if_open_results_went_against_it === -0.05 && open.if_open_results_went_for_it === 0.05);
    assert.equal(publishRetentionReport({ ...trial(many, fewer), trial: null }).comparison, null, "a snapshot has nothing to compare");
    const gap = { since: "2026-10-01T00:00:00Z", hours: 30 }, paused = d7(trial(many, fewer, { gap }));
    assert.ok(paused.withheld === "not_in_effect_throughout" && "exploratory_only" in paused);
    assert.deepEqual([paused.not_in_effect, paused.exploratory_only.difference], [gap, 0.1], "what it would have said, under its own name");
    assert.deepEqual(d7(trial(many, fewer, { gap, immature: 1 })), { withheld: "not_everybody_mature" }, "and never early");
    const other = publishRetentionReport(trial(many, fewer, { metric: "retention-tasks/v0", immature: 1 }));
    assert.deepEqual([other.comparison!.d7, other.arms.treatment!.horizons.d7.withheld_with_the_comparison, other.arms.treatment!.horizons.d7.task_qualified_return], [{ withheld: "not_everybody_mature" }, true, undefined], "nor for a trial that names another version");
    // 49 of 100 open against 0 of 900: too few for chi-square, and beyond doubt.
    assert.deepEqual(d7(trial({ qualified: 11, no_activity: 40, attendance_unreported: 49 }, { qualified: 180, no_activity: 720 }, { share: 0.1 })), { withheld: "coverage_differs" });
  });
  it("names what it does not measure", () => {
    const text = JSON.stringify(publishRetentionReport(trial({ qualified: 1 }, { qualified: 1 })));
    assert.ok(!text.includes("withdrawn"), "how many withdrew is not told apart from deleted accounts");
    assert.match(text, /App openings are not recorded/);
    assert.match(text, /This is not verified attendance/);
    assert.ok(!/"[a-z_]*verified_attendance|app_open_rate|uplift/.test(text));
    for (const t of Object.values(RETENTION_DEFINITIONS.tasks)) for (const e of t.evidence) assert.ok(e in RETENTION_DEFINITIONS.evidence, e);
  });
  it("calculates what the textbooks calculate", () => {
    const w = wilson(81, 263)!; // Newcombe 1998, table I
    assert.deepEqual([w.low.toFixed(4), w.high.toFixed(4)], ["0.2553", "0.3662"]);
    assert.deepEqual([wilson(0, 20)!.low, wilson(0, 0)], [0, null]);
    assert.deepEqual(allocationCheck(0.5, 500, 500), { status: "ok", expected_treatment: 500, chi_square: 0 });
    assert.equal(allocationCheck(0.5, 551, 449).status, "ok"); // 10.404
    assert.equal(allocationCheck(0.5, 553, 447).status, "mismatch"); // 11.236
    assert.equal(allocationCheck(0.2, 200, 800).status, "ok", "an uneven share is no mismatch when it was asked for");
    assert.equal(allocationCheck(0.5, 4, 4).status, "too_few_to_tell");
    // Fewer than five expected in one arm: the exact chance. 40 of 400 at 1 % is no chance, and neither arm may be the small one by right.
    assert.deepEqual([[0.01, 40, 360], [0.99, 360, 40], [0.1, 20, 20], [0.01, 10, 390], [0.99, 390, 10], [0.01, 13, 387], [0.01, 0, 400], [0.5, 9, 0], [0.5, 0, 0]].map(([share, t, c]) => allocationCheck(share!, t!, c!).status),
      ["mismatch", "mismatch", "mismatch", "too_few_to_tell", "too_few_to_tell", "mismatch", "too_few_to_tell", "too_few_to_tell", "too_few_to_tell"]);
    const uneven = trial({ qualified: 40 }, { qualified: 180, no_activity: 180 }, { share: 0.01 });
    assert.equal(publishRetentionReport(uneven).comparison!.d7!.withheld, "allocation_mismatch");
    assert.deepEqual([sameShare(0, 100, 0, 100), sameShare(30, 1000, 32, 1000), sameShare(30, 1000, 80, 1000), sameShare(1, 10, 3, 10), sameShare(1, 0, 3, 10)], ["same", "same", "differs", "too_few_to_tell", "too_few_to_tell"]);
    assert.deepEqual([exactP(3, 4, 1, 4), exactP(1, 4, 3, 4), exactP(1, 10, 11, 14), exactP(2, 12, 7, 7)].map((p) => p.toFixed(6)), ["0.485714", "0.485714", "0.002759", "0.000714"], "Fisher's tea, both ways round, and two tables of other sizes");
    assert.deepEqual([sameShare(49, 100, 0, 900), sameShare(0, 900, 49, 100), sameShare(9, 12, 0, 12), sameShare(99, 100, 900, 900), sameShare(9, 500, 0, 500), sameShare(1, 10, 0, 1000)], ["differs", "differs", "differs", "too_few_to_tell", "too_few_to_tell", "too_few_to_tell"]);
  });
});

const trialState = (over: Partial<RawTrialReport> = {}, t = {}, c = {}): RawTrialReport => ({
  trial_key: "x", protocol_version: "p1", metric_version: RETENTION_METRIC_VERSION, policy_version: "v", windows: [], treatment_share: 0.5, target_assigned: 2000, status: "running", started_at: null, stopped_at: null, history: [], in_effect: true, first_assigned_at: null, last_assigned_at: null, out_of_effect: null, version_mismatches: 0,
  arms: { treatment: { assigned_now: 1000, removed: 0, evaluated: 400, over_limit: 100, exposures: {}, observed: { reached: 0, not_reached: 0, unknown: 0 }, ...t }, control: { assigned_now: 1000, removed: 0, evaluated: 410, over_limit: 110, exposures: {}, observed: { reached: 0, not_reached: 0, unknown: 0 }, ...c } }, ...over });
describe("the state of the trial", () => {
  it("raises an alarm for each way the record can be wrong, and for none when it is right", () => {
    assert.deepEqual(publishTrialReport(trialState()).alarms, []);
    assert.deepEqual(publishTrialReport(trialState({}, { assigned_now: 900, evaluated: 360 }, { assigned_now: 1100, evaluated: 440 })).alarms, ["allocation_mismatch"]);
    assert.deepEqual(publishTrialReport(trialState({}, { assigned_now: 900, removed: 100, evaluated: 360 }, { assigned_now: 990, removed: 10 })).alarms, ["removals_differ"]);
    assert.deepEqual(publishTrialReport(trialState({}, { evaluated: 300 })).alarms, ["evaluation_differs"]);
    assert.deepEqual(publishTrialReport(trialState({ version_mismatches: 1, metric_version: "other", in_effect: false })).alarms, ["versions_differ", "metric_version_differs", "running_but_switched_off"]);
    assert.deepEqual(publishTrialReport(trialState({ out_of_effect: { since: "2026-10-01T00:00:00Z", hours: 1 } })).alarms, ["not_in_effect_throughout"]);
  });
  it("says nothing about retention", () => assert.ok(!/qualified|d28|return/i.test(JSON.stringify(publishTrialReport(trialState())))));
  it("keeps what was attempted apart from what was observed", () => {
    const r = publishTrialReport(trialState({}, { exposures: { "accepted/within": 5 }, observed: { reached: 3, not_reached: 1, unknown: 1 } }));
    assert.deepEqual([r.arms.treatment.exposures, r.arms.treatment.observed], [{ "accepted/within": 5 }, { reached: 3, not_reached: 1, unknown: 1 }]);
    assert.match(r.reading.observed, /Accepted alone is no proof of delivery/);
  });
});

describe("GET /admin/ranking/retention and /admin/ranking/allowance-trial", () => {
  const ADMIN = "ad000001-1111-4111-8111-111111111111";
  after(() => { _setTestClient(null as never, false); });
  async function ask(path: string, over: { role?: string; token?: string | null; answer?: { data?: unknown; error?: unknown } } = {}) {
    const calls: Array<[string, unknown]> = [], writes: string[] = [];
    const rows = (table: string) => (table === "profiles" ? [{ id: ADMIN, role: over.role ?? "admin", account_status: "active" }] : []);
    const from = (table: string) => { const b: Record<string, unknown> = {}; for (const m of ["select", "eq", "in", "is", "or", "limit", "order", "gte"]) b[m] = () => b; for (const m of ["insert", "update", "upsert", "delete"]) b[m] = () => { writes.push(`${m} ${table}`); return b; };
      b.maybeSingle = async () => ({ data: rows(table)[0] ?? null, error: null }); b.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: rows(table), error: null }).then(ok); return b; };
    _setTestClient({ from, auth: { getUser: async (t: string) => (t === "valid" ? { data: { user: { id: ADMIN } }, error: null } : { data: null, error: { message: "invalid" } }) },
      rpc: async (name: string, args: unknown) => { calls.push([name, args]); return { data: null, error: null, ...over.answer }; } } as never, true);
    const app = express(); app.use("/api", adminRankingMetricsRouter);
    app.use((_e: unknown, _q: unknown, r: express.Response, _n: unknown) => { r.status(500).json({ error: "internal" }); });
    const server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/admin/ranking/${path}`, { headers: over.token === null ? {} : { Authorization: `Bearer ${over.token ?? "valid"}` } });
      return { status: res.status, cache: res.headers.get("cache-control"), body: await res.json().catch(() => ({})) as Record<string, any>, calls, writes };
    } finally { await new Promise<void>((r) => server.close(() => r())); }
  }
  it("are for administrators only, and ask the database nothing for anybody else", async () => {
    for (const path of ["retention?cohort=trial:x", "allowance-trial?trial=x"]) {
      for (const [over, status] of [[{ token: null }, 401], [{ token: "wrong" }, 401], [{ role: "user" }, 403], [{ role: "moderator" }, 403]] as const) {
        const r = await ask(path, over);
        assert.deepEqual([r.status, r.calls], [status, []], `${path} ${JSON.stringify(over)}`);
      }
    }
  });
  it("read one function each, write nothing, and are not cached", async () => {
    const r = await ask("retention?cohort=trial:x", { answer: { data: trial({ qualified: 1 }, { no_activity: 1 }) } });
    assert.deepEqual([r.status, r.cache, r.calls, r.writes], [200, "private, no-store", [["retention_task_report", { p_cohort: "trial:x", p_anchor: null, p_as_of: null }]], []]);
    assert.equal(r.body.arms.treatment.horizons.d7.task_qualified_return.people, 1);
    assert.ok(r.body.pooled.d7 && r.body.comparison.d7.withheld === null);
    const s = await ask("retention?cohort=snapshot&anchor=2026-11-01T00:00:00Z&as_of=2026-12-31T00:00:00%2B01:00", { answer: { data: { ...trial({}, {}), trial: null, arms: { all: trial({}, {}).arms.control } } } });
    assert.deepEqual([s.status, s.calls[0]], [200, ["retention_task_report", { p_cohort: "snapshot", p_anchor: "2026-11-01T00:00:00Z", p_as_of: "2026-12-31T00:00:00+01:00" }]]);
    const t = await ask("allowance-trial?trial=x", { answer: { data: trialState() } });
    assert.deepEqual([t.status, t.calls, t.writes, t.body.allocation.status], [200, [["notification_allowance_trial_report", { p_trial_key: "x" }]], [], "ok"]);
  });
  it("refuse what they cannot read", async () => {
    for (const path of ["retention", "retention?cohort=all", "retention?cohort=snapshot", "retention?cohort=snapshot&anchor=yesterday", "retention?cohort=trial:x&anchor=2026-11-01T00:00:00Z", "retention?cohort=trial:x&as_of=1", "retention?cohort=trial:X%20Y", "allowance-trial", "allowance-trial?trial="]) {
      const r = await ask(path);
      assert.deepEqual([r.status, r.calls], [400, []], path);
    }
    for (const [code, status] of [["PGRST202", 404], ["SCHEMA_MISSING", 404], ["22023", 400], ["22007", 400], ["22008", 400], ["22009", 400], ["SCHEMA_UNKNOWN", 503], ["57014", 503]] as const) assert.equal((await ask("retention?cohort=trial:x", { answer: { error: { code, message: "m" } } })).status, status, code);
    assert.equal((await ask("allowance-trial?trial=x")).status, 404);
    assert.equal((await ask("retention?cohort=trial:x", { answer: { data: { ...trial({}, {}), metric_version: "v9" } } })).status, 500, "counts of another contract are not published");
  });
});
