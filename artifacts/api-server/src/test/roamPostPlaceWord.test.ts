/**
 * Roam's pages that find a post by its place, or lead from a post to a place:
 * GET /roam/media-search (posts of a town, called by the venue when they have no
 * text) and GET /roam/posts/:id/recaps (the outings that began at the post).
 * Both leave out a post whose author shows others no place ("Pulse posts" in the
 * location settings, or sharing that is paused). The author still finds their own.
 *
 * Run: node --import tsx/esm --test src/test/roamPostPlaceWord.test.ts
 */
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import roamOutingsRouter from "../routes/roamOutings.js";
import { HOST, look, makeWorld, VIEWER } from "./helpers/secondPerson.js";

const POST = "00000000-0000-4000-8000-0000000000e1", ASSET = "00000000-0000-4000-8000-0000000000a9", OUTING = "00000000-0000-4000-8000-0000000000c9";
const at = "2026-12-01T10:00:00+00:00", VENUE = "Lantern Kiosk";
type Row = Record<string, any>;
const setting = (over: Row = {}) => ({ user_id: HOST, location_mode: "nearby", sharing_paused: false, pulse_visibility: "everyone", ...over });

/** As the database functions answer for a post that is public and has a place: they know nothing of the settings. */
function world(own: Row, who = VIEWER) {
  const db: any = makeWorld({
    feature_flags: ["external_places_enabled", "live_places_enabled", "place_days_enabled", "shared_moments_enabled"].map((flag) => ({ flag, enabled: true })),
    posts: [{ id: POST, author_id: HOST, location_privacy_mode: "none", post_status: "published", published_at: at }], pulse_geo_tags: [], location_preferences: [own],
  });
  db.auth = { getUser: async () => ({ data: { user: { id: who } }, error: null }) };
  db.rpc = async (name: string) => ({ error: null, data: name === "roam_source_recaps" ? { outings: [{ id: OUTING, activity: "walk", startsAt: at, endsAt: at }] } : {
    contract: { exactPlace: null, currentFacet: false, needsDirect: false, factKey: null },
    cards: [{ asset: ASSET, post: POST, assetRevision: at, sourceRevision: at, semantic: 1, moment: 1, evidence: 1, reliability: 1, confirmedPlace: null, superseded: false, fact: null, review: null, title: VENUE }],
  } });
  _setTestServiceClient(db);
  return db;
}
afterEach(() => { _clearTestClient(); _setTestServiceClient(null as any); });
const search = (db: any) => look(db, roamOutingsRouter, "/roam/media-search?city=Testhaven&query=coffee");
const recaps = (db: any) => look(db, roamOutingsRouter, `/roam/posts/${POST}/recaps`);

const HELD: Array<[string, Row]> = [
  ["No location", setting({ pulse_visibility: "nobody" })], ["Exact hidden", setting({ pulse_visibility: "exact_hidden" })], ["City only", setting({ pulse_visibility: "city_only" })],
  ["sharing paused", setting({ sharing_paused: true })], ["sharing off", setting({ location_mode: "off" })],
];

describe("Roam does not lead to a place that a post's author keeps to themselves", () => {
  for (const [name, own] of HELD) it(name, async () => {
    const found = await search(world(own));
    assert.deepEqual(found, { direct: [], related: [] });
    assert.deepEqual(await recaps(world(own)), { outings: [] });
    assert.ok(JSON.stringify(await search(world(own, HOST))).includes(VENUE), "the author finds their own");
    assert.equal((await recaps(world(own, HOST))).outings.length, 1);
  });
  it("the control: a post that shows its place is found", async () => {
    for (const own of [setting(), setting({ pulse_visibility: "venue_tagged" })]) {
      assert.ok(JSON.stringify(await search(world(own))).includes(VENUE));
      assert.equal((await recaps(world(own))).outings.length, 1);
    }
  });
  it("what cannot be read is an error, not an empty answer", async () => {
    for (const table of ["posts", "location_preferences"]) for (const read of [search, recaps]) {
      const db = world(setting()); db.unreadable.add(table);
      const answer = await read(db);
      assert.equal(answer.error, "db_error", `${table}: ${JSON.stringify(answer)}`);
    }
  });
});
