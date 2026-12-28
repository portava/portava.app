/**
 * The smaller lists that forgot to ask: who viewed a profile, who follows whom, a saved profile, a shared moment, the event
 * group of Locate My Friends, "saved by both", the guide's card on a gem, a highlight asked for by town, the town of the
 * other person in Compass's cards of a chat, and events of Compass that the reader cannot open. Each with a control.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { at, idOf, person, readersWorld, serveRoutes, type ReadersWorld, type Routes } from "./helpers/readersWorld.js";
import { currentCompassSources, hydrateCompassItems } from "../compass/CompassItemHydrator.js";
import { SCOPE_MEMBERSHIP_VERIFIERS } from "../routes/locateFriends.js";
import { buildSharedMoments, type RememberReadFailures } from "../compass/PassportRemembersService.js";
import { resolveMediaEntities } from "../services/media/MediaActionResolver.js";
import { resolveSharedWantToDo } from "../services/telegraph/sharedContext.js";

const ANNA = person(1), BEN = person(2), CARL = person(3), THING = idOf("b", 7), EVENT = idOf("d", 1), MOMENT = idOf("d", 2), GEM = idOf("d", 3), CHAT = idOf("d", 4), SAVES = idOf("e", 1);
const FLAGS = ["COMPASS_ENABLED", "COMPASS_FEED_ENABLED", "COMPASS_TELEGRAPH", "hidden_gems_enabled", "local_guides_enabled", "shared_moments_enabled", "live_places_enabled", "place_days_enabled", "external_places_enabled"];
let w: ReadersWorld, routes: Routes;
before(async () => { routes = await serveRoutes(["profile", "follows", "collections", "sharedMoments", "hiddenGems", "highlights", "compass"]); });
after(() => routes.close());
const world = () => {
  w = readersWorld({ anna: ANNA, ben: BEN, carl: CARL }, FLAGS);
  for (const table of ["profile_views", "collections", "collection_items", "shared_moments", "shared_moment_memberships", "hidden_gem_saves", "hidden_gem_verifications", "hidden_gem_visits", "hidden_gem_contributions", "hidden_gem_outcomes", "hidden_gem_reports",
    "highlight_views", "highlight_likes", "circle_memberships", "trip_members", "event_roles", "event_rsvps", "events", "message_threads", "message_thread_members", "compass_user_profiles", "shared_moment_contributions", "shared_moment_audit_events", "user_mutes", "user_location_state", "discovery_places", "posts", "memory_resurfacing_controls"]) w.tables[table] ??= [];
};
/** Told in the open world, and told to nobody across a block in either direction. */
const neverAcross = async (told: () => Promise<unknown>, make: () => void, open: unknown, closed: unknown, other = CARL) => {
  world(); make(); assert.deepEqual(await told(), open, "control");
  for (const [from, to] of [[other, BEN], [BEN, other]]) { world(); make(); w.block(from!, to!); assert.deepEqual(await told(), closed, from === BEN ? "the reader blocked" : "the reader is blocked"); }
};
const get = async (path: string) => { const r = await routes.call("ben", path); return { ...r, ok: r.status === 200 }; };

describe("nobody is named across a block", () => {
  it("who viewed a profile", () => neverAcross(
    async () => (await get("/api/me/profile/viewers")).body.viewers.map((v: any) => v.handle),
    () => w.add("profile_views", { id: idOf("f", 1), target_id: BEN, viewer_id: CARL, viewed_at: at(-2), created_at: at(-2) }), ["carl"], []));

  for (const [list, follow] of [["followers", () => w.follow(CARL, ANNA)], ["following", () => w.follow(ANNA, CARL)]] as const) it(`the list "${list}" of somebody else`, () => neverAcross(
    async () => (await get(`/api/users/${ANNA}/${list}`)).body.users.length,
    () => { follow(); for (const f of w.tables.user_follows!) f.profile = w.profile(CARL); }, 1, 0));

  it("whether they follow the reader, and how many follow them", () => neverAcross(
    async () => { const { body } = await get(`/api/users/${CARL}/follow-status`); return [body.followsYou, typeof body.followersCount]; },
    () => w.follow(CARL, BEN), [true, "number"], [false, "object"]));

  it("a profile that was saved", () => neverAcross(
    async () => (await get(`/api/users/me/collections/${SAVES}/items`)).text.includes("carl"),
    () => {
      w.add("collections", { id: SAVES, owner_id: BEN, user_id: BEN, name: "People", item_count: 1, created_at: at(-90) });
      w.add("collection_items", { id: idOf("c", 1), collection_id: SAVES, entity_type: "profile", entity_id: CARL, position: 1, saved_at: at(-9), created_at: at(-9), added_at: at(-9) });
    }, true, false));

  it("what somebody else saved", () => neverAcross(
    async () => (await resolveSharedWantToDo(w.client as any, BEN, [BEN, CARL])).candidates.length,
    () => [BEN, CARL].forEach((owner_id, n) => {
      w.add("collections", { id: idOf("e", 10 + n), owner_id, name: "Saved", created_at: at(-90) });
      w.add("collection_items", { id: idOf("c", 10 + n), collection_id: idOf("e", 10 + n), entity_type: "post", entity_id: THING, saved_at: at(-9) });
    }), 1, 0));
});

describe("a group that goes on after a block", () => {
  const moment = () => {
    w.add("shared_moments", { id: MOMENT, owner_id: ANNA, title: "Lanterns", description: null, join_policy: "invite_only", status: "active", created_at: at(-9), updated_at: at(-9) });
    for (const [user_id, role] of [[ANNA, "owner"], [BEN, "member"], [CARL, "member"]]) w.add("shared_moment_memberships", { moment_id: MOMENT, user_id, role, status: "accepted", shared_moments: w.tables.shared_moments![0] });
  };
  const seen = async () => { const r = await get(`/api/shared-moments/${MOMENT}`); return r.ok ? r.body.members.map((m: any) => m.userId).sort() : r.status; };
  it("a shared moment is gone for whoever is in a block with its owner", () => neverAcross(seen, moment, [ANNA, BEN, CARL], 404, ANNA));
  it("and does not name another member across a block", () => neverAcross(seen, moment, [ANNA, BEN, CARL], [ANNA, BEN]));
  const benIs = (role: string) => () => { moment(); w.tables.shared_moment_memberships!.find((m) => m.user_id === BEN)!.role = role; };
  const status = async (path: string, body?: unknown) => (await routes.call("ben", `/api/shared-moments/${MOMENT}/${path}`, body ? "POST" : "GET", body)).status;
  const unread = () => { world(); moment(); w.readErrors.blocks = { code: "08006", message: "connection lost" }; };
  /** Carl's picture, which was added to the moment: what its page says about it. */
  const pictured = () => { benIs("manager")(); w.add("shared_moment_contributions", { id: idOf("f", 3), moment_id: MOMENT, contributor_id: CARL, post_id: THING, status: "approved" }); };
  const onPicture = async () => {
    const { graphRefs, sharedMomentId, sharedMomentRole } = await resolveMediaEntities(w.client as any, { viewerId: BEN } as any, { id: THING, author_id: CARL } as any, Date.now());
    return [graphRefs.filter((x) => x.kind === "shared_moment").map((x) => x.label), sharedMomentId, sharedMomentRole];
  };
  it("nor is it named beside a picture that somebody else added to it", () => neverAcross(onPicture, pictured, [["Lanterns"], MOMENT, "manager"], [[], null, null], ANNA));
  it("nor is it in the list of one's own moments", () => neverAcross(async () => (await get("/api/shared-moments")).body.moments.map((m: any) => m.title), moment, ["Lanterns"], [], ANNA));
  it("nor in what the app remembers", () => neverAcross(async () => (await buildSharedMoments(w.client as any, BEN)).map((i) => i.title), moment, ["Lanterns"], [], ANNA));
  it("nor can one read its feed", () => neverAcross(() => status("feed"), moment, 200, 403, ANNA));
  it("nor add to it", () => neverAcross(() => status("contributions", { caption: "Lovely" }), moment, 201, 403, ANNA));
  it("nor see what waits in it", () => neverAcross(() => status("contributions"), moment, 200, 403, ANNA));
  it("nor pick one's own posts for it", () => neverAcross(() => status("contributable-posts"), moment, 200, 403, ANNA));
  it("nor manage it", () => neverAcross(() => status("requests"), benIs("manager"), 200, 403, ANNA));
  it("but one can always leave it", () => neverAcross(() => status("leave", {}), moment, 200, 200, ANNA));
  it("and an unreadable block list is no permission and no refusal", async () => {
    for (const [path, body] of [["feed"], ["contributions"], ["contributions", { caption: "Lovely" }], ["contributable-posts"]] as Array<[string, unknown?]>) {
      unread(); assert.equal(await status(path, body), 503, path);
    }
    unread(); assert.equal((await get("/api/shared-moments")).status, 503);
    const failures: RememberReadFailures = new Map(); unread(); assert.deepEqual(await buildSharedMoments(w.client as any, BEN, failures), []); assert.equal(failures.size, 1);
    unread(); w.add("shared_moment_contributions", { id: idOf("f", 3), moment_id: MOMENT, contributor_id: CARL, post_id: THING, status: "approved" }); assert.deepEqual(await onPicture(), [[], null, null]);
  });

  it("the event group of Locate My Friends does not take in whoever is in a block with the host", () => neverAcross(
    async () => SCOPE_MEMBERSHIP_VERIFIERS.event!(w.client as any, EVENT, BEN).catch(() => false),
    () => {
      w.add("events", { id: EVENT, host_id: ANNA, visibility: "public", state: "open", circle_id: null, trip_id: null });
      w.add("event_rsvps", { event_id: EVENT, user_id: BEN, status: "going", created_at: at(-5) });
    }, true, false, ANNA));
});

describe("the guide's card on a gem", () => {
  const gem = (status = "active") => {
    w.add("hidden_gems", { id: GEM, name: "The quiet stairs", category: "viewpoint", city: "Oslo", country: "Norway", neighborhood: null, description: "Stairs", latitude: 59.9, longitude: 10.7, approx_latitude: 59.9, approx_longitude: 10.7, sensitivity_level: "public", visibility: "public", moderation_status: "approved", status: "active", submitted_by: ANNA, guide_verified_by: CARL, verification_level: "guide", vibe_tags: [], save_count: 0, created_at: at(-900), updated_at: at(-900) });
    w.add("local_guide_profiles", { user_id: CARL, guide_level: 3, city_expertise: ["Oslo"], contribution_count: 40, helpful_votes: 9, accuracy_score: 0.2, status, bio: "I have lived in Oslo since 1990", verified_at: at(-900), created_at: at(-900), updated_at: at(-900) });
  };
  const card = async () => { const r = await get(`/api/hidden-gems/${GEM}`); assert.equal(r.status, 200, r.text); return r.body.guideProfile?.bio ?? null; };
  it("is not shown across a block", () => neverAcross(card, gem, "I have lived in Oslo since 1990", null));
  it("is not shown when they are no guide any more, as their own page is closed then", async () => {
    for (const status of ["suspended", "demoted", "pending"]) { world(); gem(status); assert.equal(await card(), null, status); }
  });
});

describe("a town that is hidden", () => {
  it("does not find a highlight whose owner hides its place", async () => {
    const found = async (rung: string | null) => {
      world();
      w.add("highlights", { id: THING, owner_id: ANNA, media_url: "https://x.test/a.jpg", media_type: "image", media_thumbnail_url: null, caption: "Sunset", location_name: "Blue House", location_city: "Da Nang", location_country: "Vietnam", visibility: "public", expires_at: at(20), created_at: at(-1), updated_at: at(-1), deleted_at: null, archived_at: null, pinned_at: null, lifetime_class: null, lifecycle_state: null });
      w.tables.highlight_projection_policies = rung ? [{ highlight_id: THING, owner_id: ANNA, location_precision: rung, person_visibility: null }] : [];
      const ask = async (city: string) => (await get(`/api/highlights/active?userId=${ANNA}${city}`)).body.highlights.length;
      return [await ask(""), await ask("&city=Da%20Nang"), await ask("&city=Hue")];
    };
    assert.deepEqual(await found(null), [1, 1, 0], "control");
    assert.deepEqual(await found("HIDDEN"), [1, 0, 0]);
  });

  it("of a private account, or across a block, is not the town of Compass's cards in a chat", async () => {
    const town = async (change: () => void = () => {}) => {
      world(); w.profile(ANNA).home_city = "Bergen";
      w.add("message_threads", { id: CHAT, thread_type: "direct", trip_id: null, circle_owner_id: null, created_by: BEN, created_at: at(-50) });
      for (const user_id of [ANNA, BEN]) w.add("message_thread_members", { thread_id: CHAT, user_id, left_at: null, joined_at: at(-50), role: "member" });
      change();
      const r = await get(`/api/compass/telegraph?threadId=${CHAT}`);
      assert.equal(r.status, 200, r.text);
      return r.body.city;
    };
    assert.equal(await town(), "Bergen", "control");
    assert.equal(await town(() => { w.profile(ANNA).is_private = true; }), null);
    assert.notEqual(await town(() => w.block(ANNA, BEN)), "Bergen");
  });
});

describe("events that Compass offers", () => {
  const offered = async (change: () => void = () => {}) => {
    world();
    w.add("user_location_state", { user_id: BEN, city: "Oslo", country: "Norway", source: "gps", permission_status: "granted", manual_city: null, manual_country: null, last_known_at: at(-0.2), lat: 59.92, lng: 10.73 });
    w.add("feature_flags", { flag: "events_trust_gates_enabled", enabled: true });
    w.add("events", { id: EVENT, host_id: ANNA, title: "Harbour dinner", description: null, category: "social", city: "Oslo", country: "Norway", visibility: "public", state: "open", starts_at: at(30), ends_at: at(33), location_name: "Pier", location_lat: 59.9, location_lng: 10.7, show_exact_location: true, max_attendees: 20, going_count: 0, tags: [], circle_id: null, trip_id: null, verified_only: false, trust_score_min: null, age_min: null, age_max: null, created_at: at(-50) });
    change();
    const profile: any = { userId: BEN, currentCity: "Oslo", interests: [], blockedUserIds: [], blockerUserIds: [], mutedUserIds: [], hiddenItemIds: [] };
    const inFeed = JSON.stringify(await hydrateCompassItems(w.client as any, profile)), start = await get("/api/compass/frontload?network=wifi&battery=normal");
    assert.equal(start.status, 200, start.text);
    return [inFeed, start.text].map((told) => told.includes("Harbour dinner"));
  };
  it("control: one the reader may open, in the feed and on the start page", async () => { assert.deepEqual(await offered(), [true, true]); });
  it("never one whose page is closed to the reader", async () => {
    assert.deepEqual(await offered(() => w.add("event_roles", { event_id: EVENT, user_id: BEN, role: "banned", created_at: at(-1) })), [false, false], "banned");
    assert.deepEqual(await offered(() => { w.tables.events![0]!.verified_only = true; }), [false, false], "for verified people");
  });
  it("nor from a page that was kept from before", async () => {
    await offered();
    const kept = [{ type: "top_events", data: [{ ...w.tables.events![0]! }] }], still = () => currentCompassSources(w.client as any, BEN, null, kept);
    assert.equal(await still(), true, "control");
    w.add("event_roles", { event_id: EVENT, user_id: BEN, role: "banned", created_at: at(-1) });
    assert.equal(await still(), false);
  });
});
