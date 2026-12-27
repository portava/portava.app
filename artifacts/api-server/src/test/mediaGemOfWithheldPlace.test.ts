/**
 * A post that shows only its city does not tell the spot through a hidden gem there.
 *
 * What may be done with a photo (GET /media/:id/actions, POST /media/:id/intent, and what
 * Compass is told about it) names the place only where the author's choice allows it. The gem
 * at that place was looked up all the same: its name and its page, with the exact point, went
 * to somebody who was to know the city and no more.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/mediaGemOfWithheldPlace.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { resolveMediaEntities } from "../services/media/MediaActionResolver.js";
import { ownedFilesWorld } from "./helpers/ownedFilesWorld.js";

const id = (kind: string, n: number) => `ac000000-0000-4000-${kind}-00000000000${n}`;
const [AUTHOR, READER, FINDER] = [id("a000", 1), id("a000", 2), id("a000", 3)];
const POST = id("b000", 1), PLACE = id("c000", 1), GEM = id("d000", 1);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

async function told(mode: string, viewerId: string, more: { days?: number; gem?: object } = {}) {
  const w = ownedFilesWorld();
  _markPostgrestBackedForTest(w.client);
  w.tables.blocks = [];
  w.tables.hidden_gems = [{ id: GEM, name: "Quiet Cove", status: "active", sensitivity_level: "public", visibility: "public", moderation_status: "approved", submitted_by: FINDER, canonical_place_id: PLACE, latitude: 16.1, longitude: 108.3, approx_latitude: null, approx_longitude: null, ...more.gem }];
  const row = { id: POST, author_id: AUTHOR, visibility: "public", status: "active", post_status: "published", trip_id: null, location_privacy_mode: mode, location_name: "Quiet Cove", location_city: "Da Nang", location_country: "Vietnam", canonical_place_id: PLACE, created_at: daysAgo(more.days ?? 1), published_at: daysAgo(more.days ?? 1) };
  const { refs: entityRefs, gemId } = await resolveMediaEntities(w.client, { viewerId } as never, row as never, Date.now()) as any;
  assert.equal(gemId === null, !entityRefs.some((ref: any) => ref.kind === "gem"), "the gem of the actions is the gem that is named");
  return entityRefs.map((ref: any) => ref.kind).filter((kind: string) => kind !== "media").sort();
}

describe("the gem at the place of a photo", () => {
  for (const mode of ["city_only", "neighborhood_only", "trusted_circle_only", "hidden"]) {
    it(`${mode}: neither the place nor its gem is named`, async () => {
      assert.deepEqual(await told(mode, READER), []);
    });
  }
  it("delayed_until_exit: both go when the time of the exact place is over", async () => {
    assert.deepEqual(await told("delayed_until_exit", READER, { days: 0.5 }), ["gem", "place"]);
    assert.deepEqual(await told("delayed_until_exit", READER, { days: 2 }), []);
  });
  it("the one who found the gem learns no more about the photo than others", async () => {
    assert.deepEqual(await told("city_only", FINDER), []);
  });
  it("control: a place that is shown keeps its gem, and the author sees both", async () => {
    assert.deepEqual(await told("none", READER), ["gem", "place"]);
    assert.deepEqual(await told("city_only", AUTHOR), ["gem", "place"]);
  });
});
