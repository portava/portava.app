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
import { mayViewUnderOverride } from "../lib/mediaVisibility.js";
import { loadPeopleAffinities } from "../services/media/MediaProjectionService.js";
import { buildSharedContext } from "../services/passport/SharedContextService.js";
import { buildJourneys } from "../services/passport/PassportJourneyService.js";

const ANNA = person(1), BEN = person(2), CARL = person(3), THING = idOf("b", 7), EVENT = idOf("d", 1), MOMENT = idOf("d", 2), GEM = idOf("d", 3), CHAT = idOf("d", 4), SAVES = idOf("e", 1);
const FLAGS = ["COMPASS_ENABLED", "COMPASS_FEED_ENABLED", "COMPASS_TELEGRAPH", "hidden_gems_enabled", "local_guides_enabled", "shared_moments_enabled", "live_places_enabled", "place_days_enabled", "external_places_enabled"];
let w: ReadersWorld, routes: Routes;
before(async () => { routes = await serveRoutes(["profile", "follows", "collections", "sharedMoments", "hiddenGems", "highlights", "compass", "notifications"]); });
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
  it("one whose owner deleted their account stays open to the others", async () => {
    world(); pictured(); w.tables.shared_moment_contributions![0]!.created_at = at(-4); w.tables.shared_moments![0]!.owner_id = null; w.tables.shared_moment_memberships = w.tables.shared_moment_memberships!.filter((m) => m.user_id !== ANNA); w.block(CARL, person(9));
    assert.deepEqual([(await get(`/api/shared-moments/${MOMENT}`)).status, await status("feed"), await onPicture()], [200, 200, [["Lanterns"], MOMENT, "manager"]]);
    assert.deepEqual([(await get("/api/shared-moments")).body.moments.length, (await buildSharedMoments(w.client as any, BEN)).length, await mayViewUnderOverride(w.client as any, BEN, CARL, "shared_moment", { entity: { entityType: "post", entityId: THING } })], [1, 1, true]);
  });
  it("nor pick one's own posts for it", () => neverAcross(() => status("contributable-posts"), moment, 200, 403, ANNA));
  it("nor manage it", () => neverAcross(() => status("requests"), benIs("manager"), 200, 403, ANNA));
  it("but one can always leave it", () => neverAcross(() => status("leave", {}), moment, 200, 200, ANNA));
  it("and the page says so to whoever is still in it, without a word about the moment", async () => {
    world(); moment(); w.block(ANNA, BEN);
    const r = await get(`/api/shared-moments/${MOMENT}`);
    assert.deepEqual([r.status, r.body.canLeave, r.text.includes("Lanterns"), r.text.includes(ANNA)], [404, true, false, false]);
    w.tables.shared_moment_memberships!.find((m) => m.user_id === BEN)!.status = "left";
    assert.deepEqual([(await get(`/api/shared-moments/${MOMENT}`)).status, (await get(`/api/shared-moments/${MOMENT}`)).body.canLeave], [404, undefined], "not in it: as one that does not exist");
  });
  const added = (role: string, contributor_id: string) => () => { benIs(role)(); w.add("shared_moment_contributions", { id: idOf("f", 3), moment_id: MOMENT, contributor_id, caption: "Lovely", post_id: null, status: "approved" }); };
  const takeBack = async () => (await routes.call("ben", `/api/shared-moments/${MOMENT}/contributions/${idOf("f", 3)}`, "DELETE")).status;
  for (const role of ["member", "manager"]) it(`and take back what one added, as ${role}`, () => neverAcross(takeBack, added(role, BEN), 200, 200, ANNA));
  it("also after leaving, but never what somebody else added", async () => {
    world(); added("member", BEN)(); w.tables.shared_moment_memberships!.find((m) => m.user_id === BEN)!.status = "left"; assert.equal(await takeBack(), 200);
    assert.equal(w.tables.shared_moment_contributions![0]!.status, "removed");
    world(); added("member", CARL)(); assert.equal(await takeBack(), 403); assert.equal(w.tables.shared_moment_contributions![0]!.status, "approved");
    await neverAcross(takeBack, added("manager", CARL), 200, 403, ANNA);
  });

  const invited = () => { benIs("member")(); const m = w.tables.shared_moment_memberships!.find((x) => x.user_id === BEN)!; m.status = "invited"; m.invited_by = ANNA; };
  const mine = (id = BEN) => w.tables.shared_moment_memberships!.find((m) => m.user_id === id)?.status;
  it("nor accept an invitation to it", () => neverAcross(async () => [await status("respond", { response: "accept" }), mine()], invited, [200, "accepted"], [404, "invited"], ANNA));
  it("but decline it", () => neverAcross(async () => [await status("respond", { response: "decline" }), mine()], invited, [200, "declined"], [200, "declined"], ANNA));
  for (const policy of ["invite_only", "approval_required"]) it(`nor learn that it exists by asking to join (${policy})`, () => neverAcross(
    async () => [await status("request", {}), (await get(`/api/shared-moments/${MOMENT}`)).status],
    () => { moment(); w.tables.shared_moments![0]!.join_policy = policy; w.tables.shared_moment_memberships = w.tables.shared_moment_memberships!.filter((m) => m.user_id !== BEN); },
    [policy === "invite_only" ? 403 : 201, 403], [404, 404], ANNA));
  it("nor be brought in by its manager", async () => {
    for (const [from, to] of [[ANNA, CARL], [CARL, ANNA]] as const) {
      const make = (state: string | null) => { world(); benIs("manager")(); const rows = w.tables.shared_moment_memberships!; if (state) rows.find((m) => m.user_id === CARL)!.status = state; else w.tables.shared_moment_memberships = rows.filter((m) => m.user_id !== CARL); };
      make(null); assert.equal(await status("invites", { userId: CARL }), 201, "control");
      make(null); w.block(from, to); assert.deepEqual([await status("invites", { userId: CARL }), mine(CARL)], [403, undefined]);
      make("requested"); assert.equal(await status(`requests/${CARL}/respond`, { response: "accept" }), 200, "control");
      const queue = async () => (await get(`/api/shared-moments/${MOMENT}/requests`)).body.requests.map((r: any) => r.userId);
      make("requested"); assert.deepEqual(await queue(), [CARL], "control");
      make("requested"); w.block(from, to); assert.deepEqual([await queue(), await status(`requests/${CARL}/respond`, { response: "accept" }), mine(CARL)], [[], 404, "requested"], "and the queue does not show whom the answer denies");
      assert.deepEqual([await status(`requests/${CARL}/respond`, { response: "decline" }), mine(CARL)], [200, "declined"], "an answer of no is always possible");
    }
  });
  it("and there too an unreadable block list is neither yes nor no", async () => {
    const failing = () => { w.readErrors.blocks = { code: "08006", message: "connection lost" }; };
    world(); invited(); failing(); assert.deepEqual([await status("respond", { response: "accept" }), mine()], [503, "invited"]);
    world(); moment(); failing(); assert.equal(await status("request", {}), 503);
    world(); moment(); w.tables.shared_moments![0]!.owner_id = BEN; benIs("owner"); w.tables.shared_moment_memberships!.find((m) => m.user_id === BEN)!.role = "owner"; failing();
    assert.equal(await status("invites", { userId: person(9) }), 503);
  });

  /** The notice of Anna's invitation, as it stands in Ben's list. */
  const notice = async () => {
    const r = await get("/api/me/notifications"); assert.equal(r.status, 200, r.text);
    const [n] = r.body.notifications; return [n.title, n.actionUrl, n.sourceId, n.actorId, r.text.includes(MOMENT)];
  };
  const told = (make: () => void) => () => { make(); w.add("notifications", { id: idOf("f", 8), user_id: BEN, category: "plans", event_type: "shared_moment.invited", priority: "normal", title: "You were invited to a Shared Moment", body: "Open it to accept or decline.", action_url: `/shared-moments/${MOMENT}`, source_type: "shared_moment", source_id: MOMENT, actor_id: ANNA, metadata: { momentId: MOMENT }, read_at: null, dismissed_at: null, expires_at: null, created_at: at(-3) }); };
  const OPEN = ["You were invited to a Shared Moment", `/shared-moments/${MOMENT}`, MOMENT, ANNA, true];
  it("nor find it in an old notice", () => neverAcross(notice, told(invited), OPEN, ["A Shared Moment", null, null, null, false], ANNA));
  it("which still leads whoever joined it to the place where one can leave", () => neverAcross(notice, told(moment), OPEN, ["A Shared Moment", `/shared-moments/${MOMENT}`, null, null, true], ANNA));
  it("and says nothing when the block list could not be read", async () => { unread(); told(() => {})(); assert.deepEqual(await notice(), ["A Shared Moment", null, null, null, false]); });

  it("of one that was taken down it leads nowhere, as nobody is in it", async () => { world(); told(moment)(); w.tables.shared_moments![0]!.status = "removed"; assert.deepEqual(await notice(), ["A Shared Moment", null, null, null, false]); });
  it("and it is on the list of those that one can only leave", () => neverAcross(async () => (await get("/api/me/closed-shared-moments")).body.closed, moment, [], [{ id: MOMENT }], ANNA));
  it("a list that holds no other, and is never empty because it could not be read", async () => {
    const closed = async () => { const r = await get("/api/me/closed-shared-moments"); return r.status === 200 ? r.body.closed : r.status; };
    world(); moment(); w.block(CARL, BEN); assert.deepEqual(await closed(), [], "a block with another member");
    world(); invited(); w.block(ANNA, BEN); assert.deepEqual(await closed(), [], "only invited");
    world(); moment(); w.block(ANNA, BEN); w.tables.shared_moments![0]!.status = "removed"; assert.deepEqual(await closed(), [], "taken down");
    unread(); assert.equal(await closed(), 503);
  });
  it("whoever leaves takes back what they added, when they ask for it", async () => {
    for (const blocked of [false, true]) for (const [body, taken, mine, theirs] of [[{}, undefined, "approved", "approved"], [{ takeBack: true }, true, "removed", "approved"]] as const) {
      world(); added("member", BEN)(); w.add("shared_moment_contributions", { id: idOf("f", 4), moment_id: MOMENT, contributor_id: CARL, caption: "Mine", post_id: null, status: "approved" }); if (blocked) w.block(ANNA, BEN);
      const r = await routes.call("ben", `/api/shared-moments/${MOMENT}/leave`, "POST", body);
      assert.deepEqual([r.status, r.body.takenBack, ...w.tables.shared_moment_contributions!.map((c) => c.status)], [200, taken, mine, theirs]);
    }
  });

  it("nor learn from the pictures of people who is in it", () => neverAcross(async () => [...(await loadPeopleAffinities(w.client as any, BEN)).sharedMomentIds].sort(), moment, [ANNA, CARL], [], ANNA));
  it("nor from the same question answered by the database", () => neverAcross(async () => [...(await loadPeopleAffinities(w.client as any, BEN)).sharedMomentIds].sort(), () => {
    moment(); w.add("feature_flags", { flag: "roam_v2_for_you_enabled", enabled: true }); w.functions.roam_people_peers = () => ({ data: { trips: [], moments: [ANNA, CARL] }, error: null });
  }, [ANNA, CARL], [], ANNA));
  it("nor from the number of moments two people share", () => neverAcross(async () => (await buildSharedContext(w.client as any, CARL, BEN)).facts.filter((f) => f.key === "shared_moments").map((f) => f.label), moment, ["1 Shared Moment"], [], ANNA));

  const TRIP = idOf("e", 5), OLGA = person(4);
  /** Olga's trip with Anna and Ben on it. Carl is only in the moment that Anna made of it. */
  const journey = () => {
    w.add("profiles", { ...w.profile(ANNA), id: OLGA, handle: "olga", username: "olga" });
    w.add("trips", { id: TRIP, owner_id: OLGA, title: "Oslo", destination_city: "Oslo", destination_country: "Norway", start_date: at(-240).slice(0, 10), end_date: at(-120).slice(0, 10), status: "completed", visibility: "public", show_on_profile: true, created_at: at(-900) });
    for (const user_id of [OLGA, ANNA, BEN]) w.add("trip_members", { trip_id: TRIP, user_id, status: "accepted", role: user_id === OLGA ? "owner" : "member" });
    w.add("shared_moments", { id: MOMENT, owner_id: ANNA, trip_id: TRIP, title: "Lanterns", status: "active" });
    for (const user_id of [ANNA, CARL]) w.add("shared_moment_memberships", { moment_id: MOMENT, user_id, role: "member", status: "accepted" });
  };
  const there = async (viewer: string) => { const { years } = await buildJourneys(w.client as any, OLGA, { isSelf: viewer === OLGA, canSeeTrips: true, canSeeRestricted: false, viewerId: viewer } as any); return years.flatMap((y: any) => y.countries).flatMap((c: any) => c.cities).flatMap((c: any) => c.journeys).flatMap((j: any) => (j.people ?? []).map((p: any) => p.userId ?? p.id)).sort(); };
  it("nor from who was there on a trip", () => neverAcross(() => there(BEN), journey, [ANNA, CARL], [], ANNA));
  it("nor in a passport of one's own", async () => { world(); journey(); assert.deepEqual(await there(OLGA), [ANNA, BEN, CARL], "control"); for (const [from, to] of [[ANNA, OLGA], [OLGA, ANNA]]) { world(); journey(); w.block(from!, to!); assert.deepEqual(await there(OLGA), [BEN]); } });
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
