/**
 * IG §12 historical pattern learning — the pure aggregator + the scheduler pass.
 *
 * Proves: the minimums are a hard floor (a below-minimum bucket yields NO pattern);
 * the typical value is the one most PEOPLE reported last; the rolling window
 * excludes stale observations; the number of people comes from the database or not
 * at all; a published confidence does not name its own fraction; invalidation tombstones fire on retracted/superseded
 * source claims and are self-healing (skipped when a fresh pattern replaces the
 * scope this pass); the producer is flag-gated (intel_pattern_learning) and
 * fail-closed.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  collectPatternGroups,
  derivePatterns,
  deriveInvalidations,
  publishedConfidence,
  scopeKeysOf,
  PATTERN_KINDS,
  PATTERN_MINIMUMS,
  type DerivedPattern,
  type FinalizedObservation,
  type ExistingPattern,
} from "../lib/intelPatternLearning.js";
import { readPatternCohorts, type GroupReport } from "../lib/intelConsent.js";
import { confidenceBand, PRIVACY_THRESHOLD_V1 } from "../lib/intelContracts.js";
import { runPatternLearningPass } from "../lib/intelPatternScheduler.js";
import { countCohorts, type CohortArgs } from "./helpers/storedContributors.js";

const NOW = new Date("2026-09-04T20:00:00.000Z");
const NOW_MS = NOW.getTime();
const DAY = 24 * 60 * 60 * 1000;

const K = PRIVACY_THRESHOLD_V1.minUniqueActors;

/**
 * A crowd.level observation by `person` `weeksAgo` weeks back, hour 20 UTC.
 * Stepping in WEEKS keeps every point in the SAME (weekday × hour) bucket — which
 * is exactly what "typical crowd by weekday/hour" aggregates — while giving each a
 * distinct calendar date.
 */
function obs(person: string, weeksAgo: number, level: string, extra: Partial<FinalizedObservation> = {}): FinalizedObservation {
  const d = new Date(NOW_MS - weeksAgo * 7 * DAY);
  d.setUTCHours(20, 0, 0, 0);
  return { subjectId: "p1", zoneId: "z1", claimType: "crowd.level", value: { level }, observedAt: d.toISOString(), contributorId: person, ...extra };
}
/** `n` people, one visit each, over `dates` weeks. */
const people = (n: number, dates: number, level = "busy", extra: Partial<FinalizedObservation> = {}) =>
  Array.from({ length: n }, (_, i) => obs(`a${i}`, (i % dates) + 1, level, extra));

/** A database that counts as migration 4424's function does. Here every contributor id is one consenting person. */
const counting = { rpc: async (_fn: string, args: CohortArgs) => ({ data: countCohorts(args, (id) => id), error: null }) };
async function derive(observations: FinalizedObservation[], client: unknown = counting): Promise<DerivedPattern[]> {
  const counted = await readPatternCohorts(client, collectPatternGroups(observations, { now: NOW }));
  assert.ok(counted.ok);
  return derivePatterns(counted.cohorts);
}

// ── collectPatternGroups + derivePatterns ─────────────────────────────────────
describe("derivePatterns — the minimum is a hard floor", () => {
  it("asks for the readers' number of people, for every kind", () => {
    for (const kind of PATTERN_KINDS) assert.equal(PATTERN_MINIMUMS[kind].minContributors, K, kind);
  });

  it("emits NOTHING with one person too few, and a pattern with enough", async () => {
    assert.deepEqual(await derive(people(K - 1, 8)), []);
    const [p, ...more] = await derive(people(K, 8));
    assert.deepEqual(more, []);
    assert.deepEqual([p!.patternKind, p!.timeBand, p!.valueJson], ["typical_crowd_by_weekday_hour", "hour_20", { level: "busy" }]);
    assert.deepEqual([p!.cohortSize, p!.distinctContributors, p!.distinctDates, p!.windowDays], [K, K, 8, 120]);
    assert.ok(p!.confidence > 0 && p!.confidence <= 1);
  });

  it("emits NOTHING on one date too few (crowd → 4 dates, queue → 5)", async () => {
    const queue = { claimType: "queue.wait", value: { wait: "short" } };
    assert.deepEqual([(await derive(people(K, 3))).length, (await derive(people(K, 4))).length], [0, 1]);
    assert.deepEqual([(await derive(people(K, 4, "", queue))).length, (await derive(people(K, 5, "", queue))).length], [0, 1]);
  });

  it("decides on what the database counted, not on what was sent", async () => {
    // Enough people on three dates, and one who has withdrawn on a fourth.
    const reports = [...people(K, 3), obs("gone", 4, "busy")];
    const withoutGone = { rpc: async (_fn: string, args: CohortArgs) => ({ data: countCohorts(args, (id) => (id === "gone" ? undefined : id)), error: null }) };
    assert.deepEqual([(await derive(reports)).length, (await derive(reports, withoutGone)).length], [1, 0]);
    // The job keeps its own minimum, should the database's function ever answer about fewer people.
    const [group] = collectPatternGroups(people(K, 4), { now: NOW });
    const count = (n: number) => derivePatterns(new Map([[group!, { people: n, visits: 40, reports: 40, dates: 8, value: 0, votes: n }]])).length;
    assert.deepEqual([count(K - 1), count(K)], [0, 1]);
  });

  it("takes the value most people reported last, and its share as confidence, however often one person reports", async () => {
    // Nine say busy once. Six say quiet, one of them on eight more dates.
    const p = await derive([...people(9, 4), ...Array.from({ length: 6 }, (_, i) => obs(`b${i}`, 1, "quiet")), ...Array.from({ length: 8 }, (_, i) => obs("b0", i + 2, "quiet"))]);
    assert.deepEqual(p.map((x) => [x.valueJson, x.cohortSize, x.confidence]), [[{ level: "busy" }, 23, 9 / K]]);
    // A tie goes to the same value whatever order the reports came in.
    const tie = [...people(8, 4, "packed"), ...Array.from({ length: 8 }, (_, i) => obs(`b${i}`, (i % 4) + 1, "busy"))];
    for (const order of [tie, [...tie].reverse()]) assert.deepEqual((await derive(order))[0]!.valueJson, { level: "busy" });
  });

  it("excludes observations outside the kind's rolling window (crowd = 120d)", async () => {
    const weeks = Math.ceil(PATTERN_MINIMUMS.typical_crowd_by_weekday_hour.windowDays / 7);
    assert.deepEqual(await derive(people(K, 8).map((o, i) => ({ ...o, observedAt: obs("", weeks + (i % 8), "").observedAt }))), []);
  });

  it("crowd.mix needs no number of dates", async () => {
    const p = await derive(people(K, 1, "", { claimType: "crowd.mix", value: { band: "mixed" } }));
    assert.deepEqual(p.map((x) => [x.patternKind, x.distinctDates]), [["typical_crowd_mix", 1]]);
  });

  it("ignores claim types with no observation-derived pattern kind", async () => {
    assert.deepEqual(await derive(people(20, 8, "", { claimType: "music.current", value: { genre: "house" } })), []);
  });
});

describe("readPatternCohorts — what is sent, and which answers are believed", () => {
  const group = (size: number) => ({ reports: Array.from({ length: size }, (_, i): GroupReport => ({ contributorId: `c${i}`, value: 0, at: NOW.toISOString() })) });

  it("sends only groups that can still reach the minimum", async () => {
    // Fifteen visits of one person whose id did not change, and fifteen ids on two dates.
    const few = [...Array.from({ length: K }, (_, i) => obs("solo", i + 1, "busy")), ...people(K, 2, "busy", { zoneId: "z2" })];
    assert.deepEqual(collectPatternGroups(few, { now: NOW }), []);
  });

  it("never splits a group over two calls, because two halves cannot be added", async () => {
    const calls: number[][] = [];
    const sc = { rpc: async (_fn: string, { p_group, p_contributor, p_value, p_at }: CohortArgs) => {
      assert.ok([p_contributor, p_value, p_at].every((list) => list.length === p_group.length));
      calls.push([0, 1, 2, 3].map((g) => p_group.filter((x) => x === g).length));
      return { data: [...new Set(p_group)].map((g) => [g, K + g, 0, 0, 0, 0, 0]), error: null };
    } };
    const groups = [group(30_000), group(30_000), group(10_000), group(60_000)];
    const counted = await readPatternCohorts(sc, groups);
    assert.deepEqual(calls, [[30_000, 0, 0, 0], [0, 30_000, 10_000, 0], [0, 0, 0, 60_000]]);
    assert.ok(counted.ok);
    assert.deepEqual(groups.map((g) => counted.cohorts.get(g)?.people), [K, K + 1, K + 2, K + 3]);
  });

  it("asks nothing about nothing, and gives up on the first call that fails", async () => {
    let calls = 0;
    const sc = { rpc: async () => { calls += 1; return calls === 1 ? { data: [], error: null } : { data: null, error: { code: "57014", message: "timeout" } }; } };
    assert.deepEqual(await readPatternCohorts(sc, []), { ok: true, cohorts: new Map() });
    assert.equal(calls, 0);
    const counted = await readPatternCohorts(sc, [group(30_000), group(30_000), group(30_000)]);
    assert.deepEqual([calls, counted.ok, counted.ok ? "" : counted.reason], [2, false, "count_failed"]);
  });
});

describe("publishedConfidence — a share that does not name its own fraction", () => {
  it("keeps the band, never overstates, and fits several numbers of people", () => {
    const fits = new Map<number, Set<number>>();
    for (let n = K; n < 25; n++) for (let votes = 1; votes <= n; votes++) {
      const shown = publishedConfidence(votes / n)!;
      assert.ok(shown <= votes / n + 1e-9 && votes / n - shown < 0.05, `${votes}/${n}`);
      assert.equal(confidenceBand(shown), confidenceBand(votes / n), `${votes}/${n}`);
      (fits.get(shown) ?? fits.set(shown, new Set()).get(shown)!).add(n);
    }
    for (const [shown, numbers] of fits) assert.ok(numbers.size >= 4, `${shown} fits only ${[...numbers]}`);
    for (let step = 0; step <= 20; step++) assert.equal(publishedConfidence(step / 20), step / 20, "a step stays what it is");
    for (const none of [null, undefined, "0.6", Number.NaN]) assert.equal(publishedConfidence(none), null);
  });
});

// ── deriveInvalidations (pure) ─────────────────────────────────────────────────
describe("deriveInvalidations — tombstones on invalidated provenance", () => {
  const current: ExistingPattern[] = [{
    id: "pat-1", subjectId: "p1", zoneId: "z1", claimFamily: "crowd.level",
    patternKind: "typical_crowd_by_weekday_hour", timeBand: "hour_20", dow: 5,
    computedAt: "2026-08-01T00:00:00.000Z",
  }];

  it("tombstones a current pattern whose source family was retracted", () => {
    const t = deriveInvalidations(
      [{ subjectId: "p1", zoneId: "z1", claimType: "crowd.level", status: "retracted" }],
      current,
    );
    assert.equal(t.length, 1);
    assert.equal(t[0].supersedesId, "pat-1");
    assert.equal(t[0].reason, "source_provenance_invalidated");
    // The tombstone carries the FULL read key — the reader matches on dow too.
    assert.equal(t[0].timeBand, "hour_20");
    assert.equal(t[0].dow, 5);
  });

  it("does NOT tombstone when the scope has a fresh pattern this pass (self-healing)", () => {
    const fresh = scopeKeysOf([{ subjectId: "p1", zoneId: "z1", claimFamily: "crowd.level" } as any]);
    const t = deriveInvalidations(
      [{ subjectId: "p1", zoneId: "z1", claimType: "crowd.level", status: "superseded" }],
      current,
      fresh,
    );
    assert.equal(t.length, 0);
  });

  it("ignores non-invalidating statuses", () => {
    const t = deriveInvalidations(
      [{ subjectId: "p1", zoneId: "z1", claimType: "crowd.level", status: "active" }],
      current,
    );
    assert.equal(t.length, 0);
  });
});

// ── scheduler pass (fake DB) ───────────────────────────────────────────────────
function makeDb(cfg: { flags: Record<string, boolean>; tables: Record<string, any[]> }) {
  const inserted: Record<string, any[]> = {};
  let seq = 0;
  function from(name: string) {
    const st: any = { op: "select", payload: null, filters: {} as Record<string, any>, single: false };
    const b: any = {
      select() { if (st.op === "insert") st.op = "insert_select"; return b; },
      insert(rows: any) { st.op = "insert"; st.payload = rows; return b; },
      eq(k: string, v: any) { st.filters[k] = v; return b; },
      in(k: string, v: any) { st.filters["in:" + k] = v; return b; },
      gte(k: string, v: any) { st.filters["gte:" + k] = v; return b; },
      gt(k: string, v: any) { st.filters["gt:" + k] = v; return b; },
      is(k: string, v: any) { st.filters[k] = v; return b; },
      order() { return b; },
      limit() { return b; },
      maybeSingle() { st.single = true; return Promise.resolve(run()); },
      single() { st.single = true; return Promise.resolve(run()); },
      then(res: (r: any) => any) { return Promise.resolve(run()).then(res); },
    };
    function run() {
      if (name === "feature_flags") {
        return { data: { enabled: Boolean(cfg.flags[st.filters["flag"]]) }, error: null };
      }
      if (st.op === "insert" || st.op === "insert_select") {
        const rows = (Array.isArray(st.payload) ? st.payload : [st.payload]).map((r: any) => ({ id: `row-${++seq}`, ...r }));
        (inserted[name] ??= []).push(...rows);
        return { data: null, error: null };
      }
      let rows = (cfg.tables[name] ?? []).slice();
      for (const [k, v] of Object.entries(st.filters)) {
        if (k.startsWith("in:")) { const c = k.slice(3); rows = rows.filter((r: any) => (v as any[]).includes(r[c])); }
        else if (k.startsWith("gt:")) { const c = k.slice(3); rows = rows.filter((r: any) => String(r[c]) > String(v)); }
        else if (k.startsWith("gte:")) { const c = k.slice(4); rows = rows.filter((r: any) => String(r[c]) >= String(v)); }
        else rows = rows.filter((r: any) => r[k] === v);
      }
      if (st.single) return { data: rows[0] ?? null, error: null };
      return { data: rows, error: null, count: rows.length };
    }
    return b;
  }
  return { from, rpc: counting.rpc, _inserted: inserted };
}

const obsRow = (actor: string, weeksAgo: number, level: string) => {
  const d = new Date(NOW_MS - weeksAgo * 7 * DAY); d.setUTCHours(20, 0, 0, 0); // same weekday × hour bucket
  return { id: `obs-${actor}-${weeksAgo}`, subject_id: "p1", zone_id: "z1", claim_type: "crowd.level", value: { level }, observed_at: d.toISOString(), actor_id: actor, group_key: null, moderation_state: "allowed" };
};

describe("intelPatternScheduler — flag gating (fail-closed)", () => {
  it("is an inert no-op when intel_pattern_learning is off", async () => {
    const rows = Array.from({ length: K }, (_, i) => obsRow(`a${i}`, i + 1, "busy"));
    const db = makeDb({ flags: { intel_pattern_learning: false }, tables: { intel_observations: rows } });
    const r = await runPatternLearningPass({ client: db as any, now: NOW });
    assert.equal(r.skipped, true);
    assert.equal(r.reason, "disabled");
    assert.equal((db._inserted.intel_historical_patterns ?? []).length, 0);
  });

  it("writes qualifying patterns when enabled", async () => {
    const rows = Array.from({ length: K }, (_, i) => obsRow(`a${i}`, i + 1, "busy"));
    const db = makeDb({ flags: { intel_pattern_learning: true }, tables: { intel_observations: rows } });
    const r = await runPatternLearningPass({ client: db as any, now: NOW });
    assert.equal(r.skipped, false);
    assert.equal(r.patternsWritten, 1);
    const written = db._inserted.intel_historical_patterns ?? [];
    assert.equal(written.length, 1);
    assert.equal(written[0].pattern_kind, "typical_crowd_by_weekday_hour");
    assert.equal(written[0].source_label, "historical_pattern");
    assert.equal(written[0].is_invalidation, undefined); // fresh pattern row, not a tombstone
    assert.deepEqual([written[0].cohort_size, written[0].distinct_contributors], [K, K]);
  });

  it("writes nothing (not skipped) when no bucket clears its minimum", async () => {
    const rows = Array.from({ length: 3 }, (_, i) => obsRow(`a${i}`, i + 1, "busy"));
    const db = makeDb({ flags: { intel_pattern_learning: true }, tables: { intel_observations: rows } });
    const r = await runPatternLearningPass({ client: db as any, now: NOW });
    assert.equal(r.skipped, false);
    assert.equal(r.patternsWritten, 0);
    assert.equal((db._inserted.intel_historical_patterns ?? []).length, 0);
  });
});
