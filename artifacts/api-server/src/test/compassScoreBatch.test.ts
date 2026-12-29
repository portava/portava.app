import { strict as assert } from "node:assert";
import { test } from "node:test";
import { logger } from "../lib/logger.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { scoreItem, writeScoreLogs, type ScoreLogRow } from "../compass/CompassScoringEngine.js";
import type { CompassItem, CompassProfile, CompassContext } from "../compass/types.js";

const profile = { userId: "viewer1", travelStyles: [], currentCity: "Cebu", preferredCities: [],
  preferredLanguages: [], socialStyle: null, safetyPreference: "standard" } as unknown as CompassProfile;
const context = { contextState: "exploring_now", signals: {}, computedAt: new Date().toISOString() } as CompassContext;
const item = (id: string) => ({ id, type: "place", city: "Cebu" } as CompassItem);
function recorder(insert: (rows: ScoreLogRow[]) => Promise<unknown>) {
  return { from(table: string) {
    assert.equal(table, "compass_recommendation_scores");
    return { insert };
  } } as unknown as SupabaseClient;
}

test("one audit row per score, with identical ranking and log fields", async () => {
  const requests: ScoreLogRow[][] = [];
  const db = recorder(async rows => requests.push(rows));
  const batch: ScoreLogRow[] = [];
  const direct = scoreItem(item("same"), profile, context, db);
  assert.equal(requests.length, 1);
  for (let i=0; i<140; i++) {
    const input = item(i === 0 ? "same" : String(i));
    const scored = scoreItem(input, profile, context, db, batch);
    assert.deepEqual(scored, scoreItem(input, profile, context));
    assert.equal(scored.finalScore, direct.finalScore);
    assert.equal(batch[i].item_id, input.id);
    assert.equal(batch[i].viewer_id, profile.userId);
    assert.equal(batch[i].final_score, scored.finalScore);
    assert.equal(Object.keys(batch[i].score_components).length, 5);
  }
  assert.equal(requests.length, 1);
  assert.deepEqual(batch[0], requests[0][0]);
  await writeScoreLogs(db, batch);
  assert.deepEqual(requests.map(r => r.length), [1,100,40]);
  assert.deepEqual(requests.slice(1).flat(), batch);
  const local = { ...batch[0], localOnly: true };
  await writeScoreLogs(db, [local]);
  assert.deepEqual(requests[3], [batch[0]]);
});

test("separate runs, no empty writes, sequential inserts and no replay on rejection", async t => {
  const warn = t.mock.method(logger, "warn", () => {});
  const ids: string[] = [];
  let active = 0, maxActive = 0;
  const db = recorder(async rows => {
    ids.push(rows[0].item_id);
    maxActive = Math.max(maxActive, ++active);
    await Promise.resolve();
    active--;
    if (rows[0].item_id === "0") throw new Error("response lost");
    return { error: { message: "rejected" } };
  });
  const other: ScoreLogRow[] = [], first: ScoreLogRow[] = [];
  for (let i=0; i<201; i++) scoreItem(item(String(i)), profile, context, db, first);
  scoreItem(item("private"), {...profile, userId: "viewer2"}, context, db, other);
  await writeScoreLogs(null, first);
  await writeScoreLogs(db, []);
  assert.equal(ids.length, 0);
  await writeScoreLogs(db, first);
  assert.equal(maxActive, 1);
  assert.deepEqual(ids, ["0","100","200"]);
  assert.deepEqual(warn.mock.calls.map(c => c.arguments), [
    ["Compass score log insert outcome unknown"],
    ["Compass score log insert failed"],
    ["Compass score log insert failed"],
  ]);
  assert.equal(other.length, 1);
  assert.equal(other[0].viewer_id, "viewer2");
  await writeScoreLogs(db, other);
  assert.equal(ids.at(-1), "private");
});
