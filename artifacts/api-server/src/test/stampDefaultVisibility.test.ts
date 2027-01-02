/**
 * "Default stamp visibility" counts for the stamps that a person earns now.
 *
 * The page saved the choice, but StampAwardEngine stored every stamp with the
 * default of its definition, which is public for most. So somebody who had
 * chosen Private went on showing each new stamp to everybody.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/stampDefaultVisibility.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { makeChoicesDb } from "./helpers/choicesDb.js";
import { awardStamp, recalculateForUser } from "../services/passport/StampAwardEngine.js";

const ME = "aa000000-0000-4000-a000-000000000031", STAMP = "aa000000-0000-4000-a000-000000000032";
type Row = Record<string, unknown>;

/** What the new stamp is stored as: `chosen` on the page, undefined for a person who never opened it. */
async function earned(way: "award" | "recalculate", chosen: string | undefined, definition: Row = {}, unreadable = false) {
  const db = makeChoicesDb({
    feature_flags: [{ flag: "stamp_system_v2_enabled", enabled: true }],
    stamp_definitions: [{ id: STAMP, slug: "first_post", name: "First Post", stamp_type: "social", is_active: true, is_repeatable: false, max_awards_per_user: null, visibility_default: "public", criteria_type: "manual", criteria: null, ...definition }],
    passport_visibility_preferences: chosen === undefined ? [] : [{ user_id: ME, default_stamp_visibility: chosen }],
    stamp_award_events: way === "award" ? [] : [{ id: "e1", idempotency_key: "k", user_id: ME, stamp_definition_id: STAMP, source_type: "system", source_id: null, admin_id: null, status: "awarded" }],
    user_stamps: [],
  });
  if (unreadable) db.unreadable.add("passport_visibility_preferences");
  if (way === "award") assert.equal((await awardStamp(db as any, { userId: ME, definitionSlug: "first_post" })).awarded, true);
  else assert.equal((await recalculateForUser(db as any, ME)).awarded, 1);
  assert.equal(db.tables.user_stamps!.length, 1);
  return db.tables.user_stamps![0]!.visibility;
}

for (const way of ["award", "recalculate"] as const) {
  describe(`a stamp made by ${way === "award" ? "awardStamp" : "recalculateForUser"}`, () => {
    it("is private for a person who chose Private", async () => assert.equal(await earned(way, "private"), "private"));

    it("is private for Circle only and Trip crew, which these stamps do not have", async () => {
      // friends_only would be another group: friends are not the circle, and it also shows a stamp to everybody on a trip together.
      assert.equal(await earned(way, "circle_only"), "private");
      assert.equal(await earned(way, "trip_crew"), "private");
    });

    it("follows its definition when the person chose Public or nothing", async () => {
      assert.equal(await earned(way, "public"), "public");
      assert.equal(await earned(way, undefined), "public");
      assert.equal(await earned(way, undefined, { visibility_default: null }), "public");
    });

    it("is never wider than its definition", async () => {
      assert.equal(await earned(way, "public", { visibility_default: "private" }), "private");
      assert.equal(await earned(way, "public", { visibility_default: "friends_only" }), "friends_only");
      assert.equal(await earned(way, "private", { visibility_default: "friends_only" }), "private");
    });

    it("is private when the choice cannot be read, or is a word nobody knows", async () => {
      assert.equal(await earned(way, "public", {}, true), "private");
      assert.equal(await earned(way, "only_family"), "private");
    });

    it("a city stamp stays public, as the page says", async () => assert.equal(await earned(way, "private", { stamp_type: "city" }), "public"));
  });
}
