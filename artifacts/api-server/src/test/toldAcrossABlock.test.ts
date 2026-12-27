/**
 * Four side ways past a block or a closed page: Compass telling a chat who is free, "something to do together", the notice
 * about a reply, and who else is on a memory. Each has a control where the same thing is told as it should be.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { at, day, idOf, person, readersWorld, serveRoutes, type ReadersWorld, type Routes } from "./helpers/readersWorld.js";
import { executeCompassTool } from "../compass/CompassTools.js";
import { notifyCommentReplied } from "../services/notifications/socialActivityNotifier.js";

const ANNA = person(1), BEN = person(2), CARL = person(3);
const THREAD = idOf("d", 1), TRIP = idOf("d", 2), POST = idOf("b", 1), COMMENT = idOf("c", 1), MEMORY = idOf("c", 9);
let w: ReadersWorld, routes: Routes;
before(async () => { routes = await serveRoutes(["telegraphSharedContext", "memories"]); });
after(() => routes.close());
const world = () => {
  w = readersWorld({ anna: ANNA, ben: BEN, carl: CARL }, ["open_to_plans_windows_enabled", "COMPASS_ENABLED"]);
  w.tables.location_preferences ??= [];
};
const paused = () => w.add("location_preferences", { user_id: ANNA, sharing_paused: true, location_mode: "foreground", discovery_visibility: "everyone" });
const chat = (thread_type: string, trip_id: string | null = null) => {
  w.add("message_threads", { id: THREAD, thread_type, status: "active", trip_id, circle_owner_id: null, is_e2ee: false, created_at: at(-100) });
  for (const user_id of [ANNA, BEN, CARL]) w.add("message_thread_members", { thread_id: THREAD, user_id, left_at: null, role: "member", last_read_at: null, joined_at: at(-100) });
};
const unreadable = (table: string) => {
  const from = w.client.from.bind(w.client);
  (w.client as any).from = (name: string) => {
    if (name !== table) return from(name);
    const answer: any = new Proxy(() => {}, { get: (_t, key) => key === "then" ? (done: any) => done({ data: null, error: { message: "unreadable" } }) : () => answer, apply: () => answer });
    return answer;
  };
};

describe("who is free, asked of Compass in a chat", () => {
  const ask = async (change: () => void = () => {}) => {
    world(); chat("group");
    w.add("availability_windows", { id: idOf("e", 1), user_id: ANNA, type: "one_time", start_at: at(-1), end_at: at(4), trip_id: null, open_to_plans: true, intents: ["Drinks"], group_preference: null, max_travel_minutes: null, visibility: "public", source: "explicit", social_availability: "open", expires_at: at(4), created_at: at(-2), updated_at: at(-2) });
    change();
    return await executeCompassTool(w.client as any, BEN, null as any, "telegraph_get_participant_availability", { conversationId: THREAD }) as any;
  };
  it("control: tells the hours somebody shares", async () => {
    const r = await ask();
    assert.deepEqual([r.availability?.[0]?.userId, r.participantsChecked], [ANNA, 2], JSON.stringify(r));
  });
  it("tells nothing across a block in either direction, nor that the person was asked", async () => {
    for (const block of [() => w.block(ANNA, BEN), () => w.block(BEN, ANNA)]) {
      const r = await ask(block);
      assert.deepEqual([r.availability, r.participantsChecked], [[], 1]);
      assert.equal(JSON.stringify(r).includes(ANNA), false);
    }
  });
  it("tells nothing of anybody while blocks cannot be read", async () => {
    const r = await ask(() => unreadable("blocks"));
    assert.equal(r.authorized, false, JSON.stringify(r));
    assert.equal(JSON.stringify(r).includes("Drinks"), false);
  });
});

describe("something to do together", () => {
  const free = async (change: () => void = () => {}) => {
    world(); chat("trip", TRIP);
    w.add("trips", { id: TRIP, owner_id: CARL, title: "Vietnam", status: "active", visibility: "private", start_date: day(-2), end_date: day(2), timezone: "UTC" });
    for (const user_id of [ANNA, BEN, CARL]) w.add("trip_members", { trip_id: TRIP, user_id, role: user_id === CARL ? "owner" : "member", status: "accepted", permissions: null });
    w.add("quick_availability_status", { user_id: ANNA, status: "free_now", expires_at: at(3), created_at: at(-1), updated_at: at(-1) });
    change();
    const r = await routes.call("ben", `/api/threads/${THREAD}/discover-together`);
    assert.equal(r.status, 200, r.text);
    return r.body.inputs.availability.availableParticipantIds;
  };
  it("control: names who is free", async () => { assert.deepEqual(await free(), [ANNA]); });
  it("does not name somebody across a block or somebody who paused sharing", async () => {
    assert.deepEqual(await free(() => w.block(ANNA, BEN)), []);
    assert.deepEqual(await free(() => w.block(BEN, ANNA)), []);
    assert.deepEqual(await free(paused), []);
  });
});

describe("the notice about a reply", () => {
  const told = async (change: () => void = () => {}) => {
    world();
    w.add("posts", { id: POST, author_id: ANNA, content: "Moved house", visibility: "public", status: "active", post_status: "published", trip_id: null, deleted_at: null, created_at: at(-50) });
    w.add("posts_comments", { id: COMMENT, post_id: POST, user_id: BEN, body: "Nice", parent_comment_id: null, deleted_at: null, created_at: at(-40) });
    w.tables.notifications ??= [];
    change();
    await notifyCommentReplied(w.client as any, { actorId: CARL, postId: POST, postAuthorId: ANNA, parentCommentId: COMMENT, replyId: idOf("c", 2), body: "Anna is alone in the blue house" });
    return w.tables.notifications!.map((n) => n.user_id).sort();
  };
  it("control: goes to the author of the comment and of the post", async () => { assert.deepEqual(await told(), [ANNA, BEN]); });
  it("goes only to the author of the post when the other one may no longer open the post", async () => {
    assert.deepEqual(await told(() => w.block(ANNA, BEN)), [ANNA], "blocked by the author of the post");
    assert.deepEqual(await told(() => { w.tables.posts![0]!.visibility = "followers"; }), [ANNA], "for followers now");
    assert.deepEqual(await told(() => { w.tables.posts![0]!.visibility = "private"; }), [ANNA], "for the author only now");
    assert.deepEqual(await told(() => { w.profile(ANNA).is_private = true; }), [ANNA], "a private account now");
  });
  it("still goes to a follower of a post for followers", async () => {
    assert.deepEqual(await told(() => { w.tables.posts![0]!.visibility = "followers"; w.follow(BEN, ANNA); }), [ANNA, BEN]);
  });
});

describe("who else is on a memory", () => {
  const memory = (over: Record<string, unknown> = {}, carl = "approved") => {
    world();
    for (const table of ["memory_items", "memory_likes", "memory_saves", "memory_resurfacing_controls", "memory_corrections", "memory_item_visibility", "telegraph_memory_sources", "hidden_gems"]) w.tables[table] ??= [];
    w.add("memories", { id: MEMORY, owner_id: ANNA, title: "Weekend at the lake", caption: null, state: "published", visibility: "public", allowed_user_ids: [], hidden_user_ids: [], trip_id: null, event_id: null, place_id: null, canonical_location_id: null, location_city: "Hue", location_country: "Vietnam", location_lat: null, location_lng: null, starts_at: "2026-12-01T10:00:00Z", ends_at: null, created_at: at(-100), updated_at: at(-100), ...over });
    for (const [tagged_user_id, status] of [[BEN, "approved"], [CARL, carl]]) w.add("memory_tags", { memory_id: MEMORY, tagged_user_id, status, created_at: at(-90) });
  };
  const people = async () => {
    const r = await routes.call("ben", `/api/memories/${MEMORY}/tags`);
    assert.equal(r.status, 200, r.text);
    return r.body.tags.map((t: any) => t.userId).sort();
  };
  it("control: everybody on it, while it is open", async () => { memory(); assert.deepEqual(await people(), [BEN, CARL]); });
  it("only the own tag of somebody it is closed to", async () => {
    memory({ visibility: "only_me" }); assert.deepEqual(await people(), [BEN], "kept for its owner");
    memory({ hidden_user_ids: [BEN] }); assert.deepEqual(await people(), [BEN], "hidden from this person");
    memory(); w.block(ANNA, BEN); assert.deepEqual(await people(), [BEN], "across a block");
  });

  const together = async (asker = BEN) => {
    const r = await executeCompassTool(w.client as any, asker, null as any, "memory_get_shared", { personHandle: "carl" }) as any;
    return [(r.memories ?? []).length, (r.unconfirmed_participation ?? []).length];
  };
  it("Compass: control, a memory both are on", async () => { memory(); assert.deepEqual(await together(), [1, 0]); });
  it("Compass: only the owner hears of somebody who has not said yes", async () => {
    memory({}, "pending"); assert.deepEqual(await together(BEN), [0, 0]);
    assert.deepEqual(await together(ANNA), [0, 1], "Anna tagged them herself");
  });
  it("Compass: nothing across a block, nor while blocks cannot be read", async () => {
    memory(); w.block(CARL, BEN); assert.deepEqual(await together(), [0, 0]);
    memory(); w.block(BEN, CARL); assert.deepEqual(await together(), [0, 0]);
    memory(); unreadable("blocks"); assert.deepEqual(await together(), [0, 0]);
  });
});
