/**
 * census-compass CPV2-11 — "Revocation follows lineage".
 *
 * Before: compass_outcome_events.recommendation_id had no foreign key to
 * compass_served_recommendations, the served row had no revocation state, the
 * ranking nudge kept no per-outcome provenance, and no revoke path existed —
 * "no lineage to follow even in principle". Now (2997, applied to portava-ci,
 * rehearsed rolled-back first; NOT on production): the FK exists and is
 * validated (0 orphans on both databases), the served row carries
 * revoked_at / revocation_reason, each outcome records the signed nudge it
 * applied, and `revokeServedRecommendation` walks the lineage: outcomes
 * removed, nudges reversed by exactly what they recorded, served row marked.
 * A revoked recommendation accrues nothing afterwards.
 *
 * Everything runs over a fake that answers by TABLE, so a database without
 * 2997 (`probe_absent`) makes the path REFUSE with `schema_not_applied`
 * rather than pretend.
 *
 * Mutation log (each applied alone, suite run, source restored):
 *   M1 revocation reverses no nudge (weights untouched)             → red
 *   M2 outcomes kept after revocation                                → red
 *   M3 a revoked recommendation still records outcomes               → red
 *   M4 revocation proceeds without the schema (probe ignored)        → red
 *   M5 weight_nudge not recorded on the outcome                      → red
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/compassRecommendationLineage.test.ts
 */
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { linkOutcomeSignal, recordOutcome, revokeServedRecommendation, FIT_DELTA_THRESHOLD, REVOCATION_REASONS } from "../compass/CompassOutcomeEngine.js";
import { resetSchemaCapabilityMemo } from "../lib/capability/schemaCapability.js";

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const USER = "aa000000-0000-4000-8000-000000000001";
const REC = "rec-token-1";

type Row = Record<string, any>;
interface Store { served: Row[]; outcomes: Row[]; prefs: Row[]; }

/**
 * A table fake with the operators the engine and the probe use; `absent` drops 2997's columns from every read.
 * A filter is judged when the statement runs and a read returns copies, so two requests can overtake each other.
 * `onWrite` runs just before a write: it can change the store as somebody else would, or answer true to make it fail.
 */
function makeDb(store: Store, opts: { absent?: boolean; onWrite?: (table: string, kind: "update" | "delete" | "upsert") => boolean | void } = {}) {
  const tables: Record<string, Row[]> = {
    compass_served_recommendations: store.served,
    compass_outcome_events: store.outcomes,
    compass_user_preferences: store.prefs,
    compass_conversations: [{ id: "c", trip_id: null, status: "active" }],
  };
  const NEW_COLS = new Set(["revoked_at", "revocation_reason", "weight_nudge"]);
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let most = Infinity;
    const hits = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r))).slice(0, most);
    const DOWN = { code: "08006", message: "down" };
    let selected: string[] | null = null;
    let op: { kind: "update" | "delete"; patch?: Row } | null = null;
    // In `absent` mode a read or write that NAMES a 2997 column fails 42703
    // wherever the chain ends, exactly as PostgREST would.
    let failure: { code: string; message: string } | null = null;
    const b: any = {
      select(cols?: string) {
        selected = cols ? cols.split(",").map((c) => c.trim()) : null;
        if (opts.absent && selected?.some((c) => NEW_COLS.has(c))) {
          const missing = selected.find((c) => NEW_COLS.has(c));
          failure = { code: "42703", message: `column ${table}.${missing} does not exist` };
        }
        return b;
      },
      // A JSON column is compared by its value, with a literal, as PostgREST does.
      eq(c: string, v: any) { filters.push((r) => r[c] !== null && typeof r[c] === "object" ? isDeepStrictEqual(r[c], JSON.parse(v)) : r[c] === v); return b; },
      is(c: string, v: null) { filters.push((r) => (r[c] ?? null) === v); return b; },
      in(c: string, vs: any[]) { filters.push((r) => vs.includes(r[c])); return b; },
      gte() { return b; }, order() { return b; }, limit(n: number) { most = n; return b; },
      maybeSingle() { return Promise.resolve(failure ? { data: null, error: failure } : { data: structuredClone(hits()[0] ?? null), error: null }); },
      then(res: any) {
        if (failure) { res({ data: null, error: failure }); return; }
        if (op && opts.onWrite?.(table, op.kind)) { res({ data: null, error: DOWN }); return; }
        const rows = hits();
        if (op?.kind === "update") for (const r of rows) Object.assign(r, structuredClone(op.patch));
        if (op?.kind === "delete") { tables[table] = tables[table]!.filter((r) => !rows.includes(r)); (store as any)[table === "compass_outcome_events" ? "outcomes" : "served"] = tables[table]!; }
        res({ data: op && !selected ? null : structuredClone(rows), error: null });
      },
      insert(row: Row) {
        if (opts.absent && Object.keys(row).some((k) => NEW_COLS.has(k))) return Promise.resolve({ error: { code: "42703", message: "no such column" } });
        tables[table]!.push({ id: `r${tables[table]!.length + 1}`, ...(table === "compass_outcome_events" ? { occurred_at: new Date().toISOString() } : {}), ...row }); return Promise.resolve({ error: null });
      },
      update(patch: Row) {
        if (opts.absent && Object.keys(patch).some((k) => NEW_COLS.has(k))) failure = { code: "42703", message: "no such column" };
        op = { kind: "update", patch }; return b;
      },
      delete() { op = { kind: "delete" }; return b; },
      upsert(row: Row) {
        if (opts.onWrite?.(table, "upsert")) return Promise.resolve({ error: DOWN });
        const i = tables[table]!.findIndex((r) => r.user_id === row.user_id);
        if (i >= 0) Object.assign(tables[table]![i], row); else tables[table]!.push(row);
        return Promise.resolve({ error: null });
      },
    };
    return b;
  };
  return { from } as any;
}

function served(over: Row = {}): Row {
  return { id: "s1", user_id: USER, recommendation_id: REC, item_id: "place-1", item_type: "nightlife", ranking_factors: { compassMatch: 90 }, created_at: new Date().toISOString(), revoked_at: null, revocation_reason: null, ...over };
}

describe("lineage — the vocabulary and the schema", () => {
  it("the revocation reasons are the migration's CHECK vocabulary, verbatim", () => {
    assert.deepEqual([...REVOCATION_REASONS], ["user_withdrawn", "consent_withdrawn", "place_unavailable", "operator"]);
    const sql = readFileSync(join(SRC, "migrations", "2997_compass_recommendation_lineage.sql"), "utf8");
    for (const r of REVOCATION_REASONS) assert.ok(sql.includes(`'${r}'`), r);
    assert.match(sql, /FOREIGN KEY \(recommendation_id\) REFERENCES public\.compass_served_recommendations\(recommendation_id\)\s+ON DELETE CASCADE NOT VALID/);
    assert.match(sql, /VALIDATE CONSTRAINT compass_outcome_events_recommendation_id_fkey/);
  });
});

describe("lineage — recording carries provenance, revocation follows it", () => {
  let store: Store;
  beforeEach(() => {
    resetSchemaCapabilityMemo();
    store = { served: [served()], outcomes: [], prefs: [{ user_id: USER, category_weights: { nightlife: 0 } }] };
  });

  it("a signed recommendation and a conflicting item never record an outcome", async () => {
    const result = await recordOutcome(makeDb(store), USER, { recommendationId: REC, itemId: "place-2", stage: "viewed" });
    assert.deepEqual(result, { recorded: false, reason: "no_recommendation" });
    assert.equal(store.outcomes.length, 0);
  });

  it("a place save credits only its exact visible recommendation, never a newer serving of the same place", async () => {
    const visible = new Date().toISOString();
    store.served = [served({ recommendation_id: "newer", item_type: "place", first_visible_at: null }),
      served({ item_type: "place", first_visible_at: visible })];
    const save = (recommendationId?: string) => recordOutcome(makeDb(store), USER, {
      itemId: "place-1", recommendationId, stage: "saved", source: "client",
    });
    assert.equal((await save("newer")).recorded, false);
    assert.equal((await save()).recorded, false);
    assert.equal(store.outcomes.length, 0);
    assert.equal((await save(REC)).recorded, true);
    assert.equal((await save(REC)).reason, "duplicate");
    assert.deepEqual(store.outcomes.map(row => row.recommendation_id), [REC]);
  });

  it("an item-only trip add cannot claim a Compass place save, even when the pick was visible", async () => {
    store.served = [served({ item_type: "place", first_visible_at: new Date().toISOString() })];
    await linkOutcomeSignal(makeDb(store), USER, "place-1", "saved", "route:rank_event_trip_add");
    assert.equal(store.outcomes.length, 0);
  });

  it("uses the same atomic command for both writers without a second local adjustment", async t => {
    const prior = process.env.COMPASS_ATOMIC_OUTCOMES;
    process.env.COMPASS_ATOMIC_OUTCOMES = "1";
    t.after(() => {
      if (prior === undefined) delete process.env.COMPASS_ATOMIC_OUTCOMES;
      else process.env.COMPASS_ATOMIC_OUTCOMES = prior;
    });
    const db = makeDb(store);
    const calls: unknown[] = [];
    let reply: unknown = { state: "recorded", step: -0.5, realized: 35, delta: -55, predicted: 90 };
    db.rpc = async (name: string, args: unknown) => {
      calls.push([name, args]);
      return { data: reply, error: null };
    };
    const save = () => recordOutcome(db, USER, { recommendationId: REC, stage: "saved", source: "client" });
    const withdraw = () => revokeServedRecommendation(db, USER, REC, "user_withdrawn");
    assert.deepEqual(await save(), { recorded: true, recommendationId: REC, predictedMatch: 90,
      realizedScore: 35, fitDelta: -55, weightAdjusted: true });
    reply = { state: "withdrawn", removed: 1, reversal: { nightlife: 0.5 } };
    assert.deepEqual(await withdraw(), { revoked: true, recommendationId: REC, outcomesRemoved: 1, weightsReversed: { nightlife: 0.5 } });
    const args = { p_user: USER, p_rec: REC, p_item: "place-1" };
    assert.deepEqual(calls, [
      ["compass_outcome_transition", { ...args, p_stage: "saved", p_reason: null, p_source: "client" }],
      ["compass_outcome_transition", { ...args, p_stage: null, p_reason: "user_withdrawn", p_source: null }],
    ]);
    reply = { state: "duplicate" };
    assert.equal((await save()).reason, "duplicate");
    reply = { state: "revoked" };
    assert.equal((await save()).reason, "revoked");
    assert.deepEqual(await withdraw(), { revoked: false, reason: "already_revoked" });
    for (reply of [null, { state: "recorded" }, { state: "withdrawn", removed: -1, reversal: {} }]) {
      assert.deepEqual(await save(), { recorded: false, reason: "error" });
      assert.deepEqual(await withdraw(), { revoked: false, reason: "error" });
    }
    db.rpc = async () => ({ data: null, error: { code: "PGRST202" } });
    assert.deepEqual(await save(), { recorded: false, reason: "error" });
    assert.deepEqual(await withdraw(), { revoked: false, reason: "error" });
    db.rpc = async () => { throw new Error("reply lost"); };
    assert.deepEqual(await save(), { recorded: false, reason: "error" });
    assert.deepEqual(await withdraw(), { revoked: false, reason: "error" });
    assert.equal(store.outcomes.length, 0);
    assert.equal(store.served[0]!.revoked_at, null);
    assert.equal(store.prefs[0]!.category_weights.nightlife, 0);
  });

  for (const start of [-10, -9.5, 9.5, 10]) {
    it(`withdrawal restores the actual weight change at ${start}`, async () => {
      store.prefs[0]!.category_weights = { nightlife: start, music: 4 };
      store.served = [served({ ranking_factors: { compassMatch: start > 0 ? 0 : 90 } })];
      const db = makeDb(store);
      const result = await recordOutcome(db, USER, { recommendationId: REC, stage: "went" });
      const limit = Math.sign(start) * 10;
      assert.equal(result.recorded, true);
      assert.equal(result.weightAdjusted, start !== limit);
      assert.equal(store.prefs[0]!.category_weights.nightlife, limit);
      assert.equal(store.outcomes[0]!.weight_nudge ?? 0, limit - start);
      assert.equal((await revokeServedRecommendation(db, USER, REC, "user_withdrawn")).revoked, true);
      assert.deepEqual(store.prefs[0]!.category_weights, { nightlife: start, music: 4 });
    });
  }

  it("an outcome whose prediction error nudges the weight RECORDS the signed step on the row", async () => {
    // predicted 90, realized viewed (15): delta -75 ⇒ nudge down by one step.
    const r = await recordOutcome(makeDb(store), USER, { recommendationId: REC, stage: "viewed", source: "test" });
    assert.equal(r.recorded, true);
    assert.equal((r as any).weightAdjusted, true);
    assert.ok(Math.abs((r as any).fitDelta) >= FIT_DELTA_THRESHOLD);
    assert.equal(store.outcomes.length, 1);
    assert.equal(store.outcomes[0]!.weight_nudge, -1);
    assert.equal(store.prefs[0]!.category_weights.nightlife, -1);
  });

  // A refresh or a cache hit gives the same card a new receipt. The receipt
  // proves which serving was seen; it is not a second experience of the item.
  describe("one person's repeated outcome on one item, across receipts", () => {
    const serve = (id: string, match: number, over: Row = {}) =>
      served({ recommendation_id: id, ranking_factors: { compassMatch: match }, ...over });
    const record = (recommendationId: string, stage: "viewed" | "went" | "returned") =>
      recordOutcome(makeDb(store), USER, { recommendationId, itemId: "place-1", stage, source: "client" });
    const weight = () => store.prefs[0]!.category_weights.nightlife;

    it("opening the same pick again after each refresh takes one step and counts one view", async () => {
      store.served = ["r1", "r2", "r3"].map(id => serve(id, 60));
      assert.equal((await record("r1", "viewed")).weightAdjusted, true);
      for (const id of ["r2", "r3"]) {
        assert.deepEqual(await record(id, "viewed"), { recorded: false, reason: "duplicate", recommendationId: id });
      }
      assert.equal(weight(), -1);
      assert.deepEqual(store.outcomes.map(row => [row.recommendation_id, row.stage]), [["r1", "viewed"]]);
    });

    it("an item-only signal repeated after a new serving is the same outcome", async () => {
      store.served = [serve("r1", 30)];
      await linkOutcomeSignal(makeDb(store), USER, "place-1", "went", "route:event_rsvp");
      store.served = [serve("r2", 30), ...store.served];
      await linkOutcomeSignal(makeDb(store), USER, "place-1", "went", "route:event_rsvp");
      assert.equal(weight(), 1);
      assert.equal(store.outcomes.length, 1);
    });

    it("a later stronger outcome on another receipt still counts, and a first open after it is not held against the item", async () => {
      store.served = [serve("r1", 60), serve("r2", 40), serve("r3", 60)];
      await record("r1", "viewed");
      assert.equal(weight(), -1);
      const went = await record("r2", "went");
      assert.deepEqual([went.recorded, went.realizedScore, went.fitDelta, went.weightAdjusted], [true, 65, 25, true]);
      assert.equal(weight(), 0);

      store.outcomes = []; store.prefs = [{ user_id: USER, category_weights: { nightlife: 0 } }];
      await record("r2", "went");
      const opened = await record("r3", "viewed");
      assert.deepEqual([opened.recorded, opened.realizedScore, opened.fitDelta, opened.weightAdjusted], [true, 65, 5, false]);
      assert.equal(weight(), 1);
    });

    it("another person, another item, another type and an outcome older than the link window are separate", async () => {
      const at = new Date().toISOString();
      const earlier = { id: "o", user_id: USER, recommendation_id: "r0", item_id: "place-1", item_type: "nightlife", stage: "viewed", weight_nudge: null, occurred_at: at };
      for (const other of [{ user_id: "bb000000-0000-4000-8000-000000000002" }, { item_id: "place-2" }, { item_type: "event" },
        { occurred_at: new Date(Date.now() - 31 * 86_400_000).toISOString() }]) {
        store = { served: [serve("r1", 60)], outcomes: [{ ...earlier, ...other }], prefs: [{ user_id: USER, category_weights: { nightlife: 0 } }] };
        assert.equal((await record("r1", "viewed")).recorded, true, JSON.stringify(other));
        assert.equal(weight(), -1);
      }
    });

    it("withdrawing a receipt whose repeat was refused names the outcome that stays, and withdrawing that one frees it", async () => {
      store.served = [serve("r1", 60), serve("r2", 60), serve("r3", 60)];
      await record("r1", "viewed");
      await record("r2", "viewed");
      assert.deepEqual(await revokeServedRecommendation(makeDb(store), USER, "r2", "user_withdrawn"),
        { revoked: true, recommendationId: "r2", outcomesRemoved: 0, weightsReversed: {},
          outcomesKept: [{ recommendationId: "r1", stage: "viewed" }] });
      assert.equal(weight(), -1);
      assert.deepEqual(await revokeServedRecommendation(makeDb(store), USER, "r1", "user_withdrawn"),
        { revoked: true, recommendationId: "r1", outcomesRemoved: 1, weightsReversed: { nightlife: 1 } });
      assert.equal(weight(), 0);
      assert.equal((await record("r3", "viewed")).recorded, true);
      assert.equal(weight(), -1);
    });

    it("a withdrawal also names what stays when it removes an outcome of its own, and never another item's or person's", async () => {
      store.served = [serve("r1", 60), serve("r2", 40)];
      await record("r1", "viewed");
      await record("r2", "went");
      const row = { ...store.outcomes[0]!, stage: "returned" };
      store.outcomes.push({ ...row, id: "x1", item_id: "place-2" }, { ...row, id: "x2", item_type: "event" }, { ...row, id: "x3", user_id: "bb000000-0000-4000-8000-000000000002" });
      assert.deepEqual(await revokeServedRecommendation(makeDb(store), USER, "r2", "user_withdrawn"),
        { revoked: true, recommendationId: "r2", outcomesRemoved: 1, weightsReversed: { nightlife: -1 },
          outcomesKept: [{ recommendationId: "r1", stage: "viewed" }] });
      assert.deepEqual(store.outcomes.map(o => o.id).slice(1), ["x1", "x2", "x3"]);
    });

    it("the atomic withdrawal names the outcome that stays too, and changes nothing when that cannot be read", async t => {
      const prior = process.env.COMPASS_ATOMIC_OUTCOMES;
      t.after(() => { if (prior === undefined) delete process.env.COMPASS_ATOMIC_OUTCOMES; else process.env.COMPASS_ATOMIC_OUTCOMES = prior; });
      store.served = [serve("r1", 60), serve("r2", 60)];
      await record("r1", "viewed");
      process.env.COMPASS_ATOMIC_OUTCOMES = "1";
      const db = makeDb(store);
      let calls = 0;
      db.rpc = async () => { calls++; return { data: { state: "withdrawn", removed: 0, reversal: {} }, error: null }; };
      assert.deepEqual(await revokeServedRecommendation(db, USER, "r2", "user_withdrawn"),
        { revoked: true, recommendationId: "r2", outcomesRemoved: 0, weightsReversed: {}, outcomesKept: [{ recommendationId: "r1", stage: "viewed" }] });
      const from = db.from;
      const failed: any = { select: () => failed, eq: () => failed, in: () => failed, limit: () => failed, then: (done: any) => done({ data: null, error: { message: "down" } }) };
      db.from = (table: string) => table === "compass_outcome_events" ? failed : from(table);
      assert.deepEqual(await revokeServedRecommendation(db, USER, "r2", "user_withdrawn"), { revoked: false, reason: "error" });
      assert.equal(calls, 1);
    });

    // Chat registers a community place under its bare id, cards under `place:<id>`.
    it("one place or gem served under both of its id forms is one item; stored ids keep their form", async () => {
      const id = "11111111-0000-4000-8000-000000000001";
      for (const [type, prefix] of [["place", "place:"], ["hidden_gem", "gem:"]] as const) {
        for (const [first, second] of [[id, prefix + id], [prefix + id, id]] as const) {
          store = { served: [serve("r1", 60, { item_type: type, item_id: first }), serve("r2", 60, { item_type: type, item_id: second })],
            outcomes: [], prefs: [{ user_id: USER, category_weights: {} }] };
          const viewed = (recommendationId: string) => recordOutcome(makeDb(store), USER, { recommendationId, stage: "viewed" });
          assert.equal((await viewed("r1")).recorded, true);
          assert.equal((await viewed("r2")).reason, "duplicate", second);
          assert.deepEqual(store.outcomes.map(o => o.item_id), [first]);
          assert.equal(store.prefs[0]!.category_weights[type], -1);
          assert.deepEqual((await revokeServedRecommendation(makeDb(store), USER, "r2", "user_withdrawn") as any).outcomesKept,
            [{ recommendationId: "r1", stage: "viewed" }]);
        }
      }
    });

    it("the same text under another type is another item", async () => {
      store.served = [serve("r1", 60, { item_type: "event", item_id: "place:1" }), serve("r2", 60, { item_type: "event", item_id: "1" })];
      for (const recommendationId of ["r1", "r2"]) {
        assert.equal((await recordOutcome(makeDb(store), USER, { recommendationId, stage: "viewed" })).recorded, true);
      }
    });

    it("an unreadable history records nothing instead of risking a second step", async () => {
      const db = makeDb(store);
      const from = db.from;
      db.from = (table: string) => {
        const query = from(table);
        if (table !== "compass_outcome_events") return query;
        const select = query.select;
        query.select = (cols: string) => {
          if (!cols.includes("stage")) return select(cols);
          const failed: any = { eq: () => failed, in: () => failed, limit: () => failed, then: (done: any) => done({ data: null, error: { message: "down" } }) };
          return failed;
        };
        return query;
      };
      assert.deepEqual(await recordOutcome(db, USER, { recommendationId: REC, stage: "viewed" }), { recorded: false, reason: "error" });
      assert.equal(store.outcomes.length, 0);
      assert.equal(weight(), 0);
    });

    it("a unique-key refusal of the same receipt is a duplicate, not an error", async () => {
      const db = makeDb(store);
      const from = db.from;
      db.from = (table: string) => {
        const query = from(table);
        if (table === "compass_outcome_events") query.insert = async () => ({ error: { code: "23505", message: "duplicate key" } });
        return query;
      };
      assert.deepEqual(await recordOutcome(db, USER, { recommendationId: REC, stage: "viewed" }),
        { recorded: false, reason: "duplicate", recommendationId: REC });
      assert.equal(weight(), 0);
    });
  });

  it("revocation removes the outcomes, reverses EXACTLY the recorded nudges, and marks the served row", async () => {
    await recordOutcome(makeDb(store), USER, { recommendationId: REC, stage: "viewed" });
    await recordOutcome(makeDb(store), USER, { recommendationId: REC, stage: "saved" });
    assert.equal(store.prefs[0]!.category_weights.nightlife, -2);
    const res = await revokeServedRecommendation(makeDb(store), USER, REC, "consent_withdrawn", "2026-09-20T12:00:00.000Z");
    assert.deepEqual(res, { revoked: true, recommendationId: REC, outcomesRemoved: 2, weightsReversed: { nightlife: 2 } });
    assert.equal(store.outcomes.length, 0);
    assert.equal(store.prefs[0]!.category_weights.nightlife, 0);
    assert.equal(store.served[0]!.revoked_at, "2026-09-20T12:00:00.000Z");
    assert.equal(store.served[0]!.revocation_reason, "consent_withdrawn");
  });

  describe("withdrawn more than once", () => {
    const withdraw = (opts: Parameters<typeof makeDb>[1] = {}) => revokeServedRecommendation(makeDb(store, opts), USER, REC, "user_withdrawn");
    const weight = () => store.prefs[0]!.category_weights.nightlife;
    /** Two outcomes that took the weight from 3 to 1. */
    beforeEach(async () => {
      store.prefs[0]!.category_weights = { nightlife: 3, music: 4 };
      for (const stage of ["viewed", "saved"] as const) await recordOutcome(makeDb(store), USER, { recommendationId: REC, stage });
      assert.equal(weight(), 1);
    });
    const done = { revoked: true, recommendationId: REC, outcomesRemoved: 2, weightsReversed: { nightlife: 2 } };
    const again = { revoked: false, reason: "already_revoked" };

    it("two requests at the same moment reverse the steps once, and one of them says that it was done already", async () => {
      const db = makeDb(store);
      const answers = await Promise.all([1, 2].map(() => revokeServedRecommendation(db, USER, REC, "user_withdrawn")));
      assert.deepEqual(store.prefs[0]!.category_weights, { nightlife: 3, music: 4 });
      assert.deepEqual(answers.sort((a, b) => Number(b.revoked) - Number(a.revoked)), [done, again]);
      assert.equal(store.outcomes.length, 0);
      assert.deepEqual(await withdraw(), again);
      assert.equal(weight(), 3);
    });

    for (const [table, kind] of [["compass_served_recommendations", "update"], ["compass_user_preferences", "update"], ["compass_outcome_events", "delete"]] as const) {
      it(`a withdrawal that stops at the ${kind} of ${table} leaves everything as it was, and the next one reverses the steps once`, async () => {
        let failed = false;
        const result = await withdraw({ onWrite: (t, k) => {
          // The weights were written with an upsert before; whichever it is, the first write fails.
          const hit = !failed && t === table && (k === kind || (k === "upsert" && kind === "update"));
          return hit ? (failed = true) : false;
        } });
        assert.equal(failed, true);
        assert.deepEqual(result, { revoked: false, reason: "error" });
        assert.deepEqual([weight(), store.outcomes.length, store.served[0]!.revoked_at, store.served[0]!.revocation_reason], [1, 2, null, null]);
        assert.deepEqual(await withdraw(), done);
        assert.deepEqual([weight(), store.outcomes.length], [3, 0]);
      });
    }

    it("a weight that somebody else changed meanwhile is not written over", async () => {
      let once = true;
      assert.deepEqual(await withdraw({ onWrite: (t, k) => {
        if (once && t === "compass_user_preferences") { once = false; store.prefs[0]!.category_weights = { nightlife: 2, music: 7 }; }
      } }), done);
      assert.deepEqual(store.prefs[0]!.category_weights, { nightlife: 4, music: 7 });
    });

    it("weights that were cleared meanwhile start again from nothing, as before", async () => {
      store.prefs.length = 0;
      assert.deepEqual(await withdraw(), done);
      assert.deepEqual(store.prefs.map((p) => p.category_weights), [{ nightlife: 2 }]);
    });
  });

  it("an outcome that recorded NO nudge (null) reverses nothing — never a guessed step", async () => {
    store.outcomes.push({ id: "o0", user_id: USER, recommendation_id: REC, item_id: "place-1", item_type: "nightlife", stage: "went", weight_nudge: null });
    const res = await revokeServedRecommendation(makeDb(store), USER, REC, "user_withdrawn");
    assert.deepEqual(res, { revoked: true, recommendationId: REC, outcomesRemoved: 1, weightsReversed: {} });
    assert.equal(store.prefs[0]!.category_weights.nightlife, 0);
  });

  it("a revoked recommendation accrues nothing: recording refuses with `revoked`", async () => {
    store.served[0]!.revoked_at = "2026-09-20T12:00:00.000Z";
    const r = await recordOutcome(makeDb(store), USER, { recommendationId: REC, stage: "went" });
    assert.deepEqual(r, { recorded: false, reason: "revoked", recommendationId: REC });
    assert.equal(store.outcomes.length, 0);
  });

  it("revoking twice, someone else's, or an unknown id is refused by name", async () => {
    store.served[0]!.revoked_at = "2026-09-20T12:00:00.000Z";
    assert.deepEqual(await revokeServedRecommendation(makeDb(store), USER, REC, "operator"), { revoked: false, reason: "already_revoked" });
    assert.deepEqual(await revokeServedRecommendation(makeDb(store), "bb000000-0000-4000-8000-000000000002", REC, "operator"), { revoked: false, reason: "no_recommendation" });
    assert.deepEqual(await revokeServedRecommendation(makeDb(store), USER, "nope", "operator"), { revoked: false, reason: "no_recommendation" });
    assert.deepEqual(await revokeServedRecommendation(null, USER, REC, "operator"), { revoked: false, reason: "db_unavailable" });
  });

  it("where 2997 is ABSENT (production today) revocation refuses, and recording still works the legacy way — no lineage column named", async () => {
    resetSchemaCapabilityMemo();
    const db = makeDb(store, { absent: true });
    assert.deepEqual(await revokeServedRecommendation(db, USER, REC, "operator"), { revoked: false, reason: "schema_not_applied" });
    const r = await recordOutcome(db, USER, { recommendationId: REC, stage: "viewed" });
    assert.equal(r.recorded, true, JSON.stringify(r));
    assert.equal(store.outcomes.length, 1);
    assert.equal("weight_nudge" in store.outcomes[0]!, false, "the legacy path must not name weight_nudge");
  });
});
