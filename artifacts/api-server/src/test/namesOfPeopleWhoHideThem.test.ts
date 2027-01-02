/**
 * "Show my real name" is off for everybody who has not turned it on, and the passport and a post then show the handle.
 * The Wall, the media pages, message requests, the people who admired a stamp, the page of a place, an invitation to a
 * shared memory and the file of "Download your data" printed the name all the same.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { at, idOf, person, readersWorld, serveRoutes, type ReadersWorld, type Routes } from "./helpers/readersWorld.js";
import { EXPORT_SECTIONS } from "../lib/personalDataExport.js";
import { projectLivingCommunity } from "../lib/places/placeLivingCommunity.js";
import { listMyInvitations } from "../services/memory/memorySharedExperiences.js";

const ANNA = person(1), BEN = person(2);
const POST = idOf("b", 1), MEDIA = idOf("b", 2), STAMP = idOf("b", 3), MEMORY = idOf("b", 4), PLACE = idOf("b", 5);
const NAME = "Anna Realname";

let routes: Routes, w: ReadersWorld;
before(async () => { routes = await serveRoutes(["posts", "wall", "mediaWorld", "messaging", "stampAdmire", "personalDataExport"]); });
after(() => routes.close());

function world(shows: boolean | null): void {
  w = readersWorld({ anna: ANNA, ben: BEN }, ["wall_enabled", "wall_discovery_insertions_enabled", "media_v2_enabled", "MEDIA_V2_ENABLED", "stamp_admire_enabled", "passport_stamps_enabled", "memory_shared_experiences_enabled"]);
  for (const table of ["post_media", "user_mutes", "places", "hidden_gems", "wall_suppressions", "media_assets", "media_attachments", "content_stamps", "post_saves", "posts_comments", "media_intent_signals",
    "wall_events", "circle_visibility_overrides", "media_dedup_groups", "profile_privacy_settings", "user_location_state", "post_media_moderation_ledger", ...EXPORT_SECTIONS.map((s) => s.table)]) w.tables[table] ??= [];
  if (shows !== null) w.add("profile_privacy_settings", { user_id: ANNA, show_real_name: shows });
  w.follow(BEN, ANNA);
  const media = {
    id: MEDIA, post_id: POST, user_id: ANNA, media_type: "image", public_url: "https://example.test/a.jpg", thumbnail_url: null, storage_bucket: null, storage_path: null,
    width: 800, height: 600, sort_order: 0, processing_status: "ready", moderation_status: "approved",
  };
  w.add("post_media", media);
  w.add("posts", {
    id: POST, author_id: ANNA, content: "Sunrise at the bridge", visibility: "public", status: "active", post_status: "published", deleted_at: null, tombstoned_at: null,
    created_at: at(-3), published_at: at(-3), publish_at: null, publish_eligible_at: null, category: "tip", location_verified: true, location_city: "Da Nang", location_country: "Vietnam",
    location_privacy_mode: "none", media_urls: [], media_count: 1, has_video: false, like_count: 3, comment_count: 0, save_count: 0, trip_id: null, canonical_place_id: null,
    age_restriction_enabled: false, geo_restriction: null, post_media: [media], profiles: w.profile(ANNA),
  });
  w.add("message_requests", { id: idOf("c", 1), sender_id: ANNA, recipient_id: BEN, status: "pending", preview_text: "Hello", created_at: at(-1) });
  w.add("user_stamps", { id: STAMP, user_id: BEN, visibility: "public", is_revoked: false, display_on_passport: true, earned_at: at(-30) });
  w.add("stamp_admires", { id: idOf("c", 2), user_stamp_id: STAMP, admirer_id: ANNA, created_at: at(-1), profiles: w.profile(ANNA) });
  w.add("memories", { id: MEMORY, owner_id: ANNA, title: "The long night", visibility: "public", state: "published", created_at: at(-30) });
  w.add("memory_tags", { id: idOf("c", 4), memory_id: MEMORY, tagged_user_id: BEN, status: "approved", created_at: at(-2) }); // only somebody whom the Memory names is asked
  w.add("memory_shared_experience_invitations", { id: idOf("c", 3), host_id: ANNA, invitee_id: BEN, host_memory_id: MEMORY, status: "pending", created_at: at(-1) });
}

const DOORS: Record<string, () => Promise<{ text: string; about: string }>> = {};
const door = (name: string, path: string, about: string) => { DOORS[name] = async () => ({ text: (await routes.call("ben", path)).text, about }); };
door("a post", `/api/posts/${POST}`, "Sunrise at the bridge");
door("the Wall, people followed", "/api/wall?mode=following", "Sunrise at the bridge");
door("the Wall, for you", "/api/wall?mode=for_you", "Sunrise at the bridge");
door("the media of people followed", "/api/media/people", ANNA);
door("message requests", "/api/me/message-requests", "Hello");
door("who admired a stamp", `/api/stamps/${STAMP}/admirers`, ANNA);
door("the file of somebody's own data", "/api/me/export", ANNA);
DOORS["the page of a place"] = async () => ({
  text: JSON.stringify(await projectLivingCommunity((w.tables.posts![0]!.canonical_place_id = PLACE, w.client), {
    placeId: PLACE, _officialHeroImageUrl: null, hero: {}, bestOf: { photos: [], videos: [], viewpoints: [], foodNearby: [], experiences: [] }, buckets: [],
    timeline: { posts: [{ id: POST }], slice: "today" }, rating: null, topContributor: { userId: ANNA, displayName: NAME, handle: "anna", contributionCount: 3 },
  }, BEN)), about: `"handle":"anna"`,
});
DOORS["an invitation to a shared memory"] = async () => ({ text: JSON.stringify(await listMyInvitations(w.client, BEN)), about: `"handle":"anna"` });

/** The doors that name Anna by her real name to Ben. Each must have spoken of her at all, else the door proves nothing. */
async function naming(): Promise<string[]> {
  const out: string[] = [];
  for (const [name, ask] of Object.entries(DOORS)) {
    const { text, about } = await ask();
    assert.ok(text.includes(about), `${name} did not come to it: ${text.slice(0, 400)}`);
    if (text.includes(NAME)) out.push(name);
  }
  return out;
}

describe("the real name of somebody who does not show it", () => {
  it("is told nowhere", async () => {
    world(false);
    assert.deepEqual(await naming(), []);
  });

  it("nor when nothing was ever chosen, which means the same", async () => {
    world(null);
    assert.deepEqual(await naming(), []);
  });

  it("nor when the choice cannot be read", async () => {
    world(true);
    w.readErrors.profile_privacy_settings = { code: "57014", message: "canceling statement due to statement timeout" };
    const out: string[] = [];
    for (const [name, ask] of Object.entries(DOORS)) if ((await ask()).text.includes(NAME)) out.push(name);
    assert.deepEqual(out, []);
  });

  it("is told everywhere once it is shown", async () => {
    world(true);
    assert.deepEqual(await naming(), Object.keys(DOORS));
  });
});
