/**
 * What a chat is called and what it belongs to, as GET /threads/:id/conversation-header says it.
 *
 * A chat that was opened by its id alone (from an event, a saved message or a search) knew neither: the page took both
 * from the link. The header says them now, to whoever may read the chat and to nobody else, and a trip or an event only
 * as far as its own page opens to that person.
 *
 * The real route runs over the certification harness.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";

import { _setTestClient } from "../lib/http.js";
import telegraphSharedContextRouter from "../routes/telegraphSharedContext.js";
import { call, makeFakeClient, startRouter, type FakeDbOptions, type RouterHarness } from "./telegraphCertificationHarness.js";

const ANA = "aaaaaaaa-0000-4000-8000-000000000001", BEN = "bbbbbbbb-0000-4000-8000-000000000002", CLEO = "cccccccc-0000-4000-8000-000000000003";
const TRIP = "10000000-0000-4000-8000-000000000001", EVENT = "30000000-0000-4000-8000-000000000001";
const chat = (n: number) => `dddddddd-0000-4000-8000-00000000000${n}`;
const TRIP_CHAT = chat(1), CIRCLE_CHAT = chat(2), GROUP_CHAT = chat(3), EVENT_CHAT = chat(4), DM = chat(5), BOOKING_CHAT = chat(6);
const CHATS = [TRIP_CHAT, CIRCLE_CHAT, GROUP_CHAT, EVENT_CHAT, DM, BOOKING_CHAT];
const NAMES = ["Hue in spring", "Ben's Circle", "Climbers", "Rooftop night", "Old trip name"];

type Tables = Record<string, any[]>;
/** Ben runs the trip, the circle and the event; Ana is in all of them. */
function tables(change: (t: Tables) => void = () => {}): Tables {
  const t: Tables = {
    feature_flags: [],
    message_threads: [
      { id: TRIP_CHAT, thread_type: "trip", trip_id: TRIP, circle_owner_id: null, title: "Old trip name" },
      { id: CIRCLE_CHAT, thread_type: "circle", trip_id: null, circle_owner_id: BEN, title: "Ben's Circle" },
      { id: GROUP_CHAT, thread_type: "group", trip_id: null, circle_owner_id: null, title: "Climbers" },
      { id: EVENT_CHAT, thread_type: "direct", trip_id: null, circle_owner_id: null, title: "Rooftop night" },
      { id: DM, thread_type: "direct", trip_id: null, circle_owner_id: null, title: null },
      { id: BOOKING_CHAT, thread_type: "rent_buddy_booking", trip_id: null, circle_owner_id: null, title: "Walk with Ben" },
    ],
    message_thread_members: CHATS.flatMap((thread_id) => [ANA, BEN].map((user_id) => ({ thread_id, user_id, left_at: null }))),
    trips: [{ id: TRIP, owner_id: BEN, title: "Hue in spring", visibility: "public", status: "active", end_date: "2099-05-01", timezone: "UTC" }],
    trip_members: [{ trip_id: TRIP, user_id: ANA, role: "member", status: "accepted", permissions: null }],
    events: [{ id: EVENT, host_id: BEN, title: "Rooftop night", state: "open", visibility: "public", circle_id: null, trip_id: null, chat_thread_id: EVENT_CHAT }],
    event_rsvps: [{ event_id: EVENT, user_id: ANA, status: "going" }],
    event_roles: [], blocks: [], profiles: [{ id: BEN, name: "Ben", handle: "ben_h" }], profile_privacy_settings: [{ user_id: BEN, show_real_name: true }],
  };
  change(t);
  return t;
}

let h: RouterHarness;
before(async () => { h = await startRouter(telegraphSharedContextRouter); });
after(async () => { _setTestClient(null, false); await h.close(); });

async function ask(thread: string, who = ANA, change?: (t: Tables) => void, opts?: FakeDbOptions) {
  _setTestClient(makeFakeClient(tables(change), opts), true);
  return call(h.base, "GET", `/threads/${thread}/conversation-header`, who);
}
async function belongs(...args: Parameters<typeof ask>) {
  const r = await ask(...args);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return [r.body.title, r.body.context];
}

describe("the conversation header names the chat and what it belongs to", () => {
  it("a trip chat: the trip and its present name, for a member and for the organizer", async () => {
    for (const who of [ANA, BEN]) assert.deepEqual(await belongs(TRIP_CHAT, who), ["Hue in spring", { kind: "trip", id: TRIP }]);
  });
  it("a circle chat: its owner's present name, and whose circle it is", async () => {
    assert.deepEqual(await belongs(CIRCLE_CHAT), ["Ben's Circle", { kind: "circle", id: BEN }]);
    // The stored title is written once, when the chat is created.
    const renamed = (t: Tables) => { t.profiles![0].name = "Benoit"; };
    for (const who of [ANA, BEN]) assert.deepEqual(await belongs(CIRCLE_CHAT, who, renamed), ["Benoit's Circle", { kind: "circle", id: BEN }]);
  });
  it("a circle chat of an owner without a name: the handle, and without a handle the word alone", async () => {
    const title = async (owner: object) => (await belongs(CIRCLE_CHAT, ANA, (t) => { Object.assign(t.profiles![0], { name: null, ...owner }); }))[0];
    assert.equal(await title({ full_name: "Ben Older" }), "Ben Older's Circle");
    assert.equal(await title({}), "@ben_h's Circle");
    assert.equal(await title({ handle: null }), "Circle's Circle");
  });
  it("a group: its name, and nothing it belongs to", async () => {
    assert.deepEqual(await belongs(GROUP_CHAT), ["Climbers", null]);
  });
  it("an event chat, which is stored as a direct one: the event and its present name", async () => {
    assert.deepEqual(await belongs(EVENT_CHAT, ANA, (t) => { t.message_threads![3].title = "Old name"; }), ["Rooftop night", { kind: "event", id: EVENT }]);
  });
  it("two people and a booking: nothing, so the page keeps what it did", async () => {
    for (const thread of [DM, BOOKING_CHAT]) {
      const { status, body } = await ask(thread);
      assert.deepEqual([status, "title" in body, "context" in body], [200, false, false]);
    }
  });
});

describe("who learns it", () => {
  for (const [what, change] of [
    ["was never in the chat", (t) => { t.message_thread_members = t.message_thread_members!.filter((m) => m.user_id !== ANA); }],
    ["was removed from the chat", (t) => { for (const m of t.message_thread_members!) if (m.user_id === ANA) m.left_at = "2026-01-01T00:00:00Z"; }],
  ] as Array<[string, (t: Tables) => void]>) {
    it(`nobody who ${what}`, async () => {
      for (const thread of CHATS) {
        const r = await ask(thread, ANA, change), text = JSON.stringify(r.body);
        assert.equal(r.status, 403);
        for (const hidden of [...NAMES, TRIP, EVENT]) assert.ok(!text.includes(hidden), `${thread}: ${text}`);
      }
      assert.equal((await ask(TRIP_CHAT, CLEO)).status, 403);
    });
  }
  it("nobody in a circle's chat across a block with its owner", async () => {
    const r = await ask(CIRCLE_CHAT, ANA, (t) => { t.blocks = [{ blocker_id: BEN, blocked_id: ANA }]; });
    assert.equal(r.status, 403);
    assert.ok(!JSON.stringify(r.body).includes("Circle"));
  });
  const hides = (t: Tables) => { t.profile_privacy_settings = []; };
  it("nobody but the owner sees in a circle's title a name that the owner hides now", async () => {
    const r = await ask(CIRCLE_CHAT, ANA, hides);
    assert.deepEqual([r.status, r.body.title, r.body.context], [200, "@ben_h's Circle", { kind: "circle", id: BEN }]);
    assert.ok(!JSON.stringify(r.body).includes("Ben"));
    assert.equal((await belongs(CIRCLE_CHAT, BEN, hides))[0], "Ben's Circle");
  });
  it("the stored title of a circle's chat stands in for an unreadable profile, unless it could show a hidden name", async () => {
    const context = { kind: "circle", id: BEN };
    // The first read of profiles is the sign-in's own.
    const unread = (...names: string[]) => ({ errors: Object.fromEntries(names.map((name) => [name, { message: "unreadable", ...(name === "profiles" ? { afterOps: 1 } : {}) }])) });
    assert.deepEqual(await belongs(CIRCLE_CHAT, ANA, undefined, unread("profiles")), ["Ben's Circle", context]);
    assert.deepEqual(await belongs(CIRCLE_CHAT, BEN, hides, unread("profiles")), ["Ben's Circle", context]);
    assert.deepEqual(await belongs(CIRCLE_CHAT, ANA, hides, unread("profiles")), [null, context]);
    assert.deepEqual(await belongs(CIRCLE_CHAT, ANA, undefined, unread("profiles", "profile_privacy_settings")), [null, context]);
    // A choice that cannot be read counts as hidden. The handle is no secret.
    assert.deepEqual(await belongs(CIRCLE_CHAT, ANA, undefined, unread("profile_privacy_settings")), ["@ben_h's Circle", context]);
    // Gone, not unreadable.
    assert.deepEqual(await belongs(CIRCLE_CHAT, ANA, (t) => { t.profiles = []; }), [null, context]);
  });

  const closed: Array<[string, string, "trip" | "event", (t: Tables) => void, 403?]> = [
    ["a trip the person was taken off, while the chat does not know it yet", TRIP_CHAT, "trip", (t) => { t.trip_members = []; }, 403],
    ["a trip they were only invited to", TRIP_CHAT, "trip", (t) => { t.trip_members![0].role = "invited"; }, 403],
    ["a trip across a block with its organizer", TRIP_CHAT, "trip", (t) => { t.blocks = [{ blocker_id: ANA, blocked_id: BEN }]; }],
    ["a trip that is gone", TRIP_CHAT, "trip", (t) => { t.trips = []; }, 403],
    ["an event across a block with its host", EVENT_CHAT, "event", (t) => { t.blocks = [{ blocker_id: BEN, blocked_id: ANA }]; }],
    ["an event that was put away", EVENT_CHAT, "event", (t) => { t.events![0].state = "archived"; }],
    ["an event they are banned from", EVENT_CHAT, "event", (t) => { t.event_roles = [{ event_id: EVENT, user_id: ANA, role: "banned" }]; }],
    ["an event for a trip they are not on", EVENT_CHAT, "event", (t) => { Object.assign(t.events![0], { visibility: "trip", trip_id: TRIP }); t.trip_members = []; }],
  ];
  for (const [what, thread, kind, change, refusal] of closed) {
    it(`no name and no id of ${what}`, async () => {
      const r = await ask(thread, ANA, change);
      if (refusal) {
        assert.deepEqual([r.status, r.body.title, r.body.context], [403, undefined, undefined]);
      } else {
        assert.deepEqual([r.status, r.body.title, r.body.context], [200, null, { kind, id: null }]);
      }
      for (const hidden of [...NAMES, TRIP, EVENT]) assert.ok(!JSON.stringify(r.body).includes(hidden));
    });
  }
  it("an event that was called off keeps its name for a guest, as its page stays open to them", async () => {
    assert.deepEqual(await belongs(EVENT_CHAT, ANA, (t) => { t.events![0].state = "cancelled"; }), ["Rooftop night", { kind: "event", id: EVENT }]);
  });
  it("what cannot be read is not named", async () => {
    const unreadable = (table: string) => ({ errors: { [table]: { message: "unreadable" } } });
    for (const table of ["trips", "trip_members"]) {
      const r = await ask(TRIP_CHAT, ANA, undefined, unreadable(table));
      assert.deepEqual([r.status, r.body.error, r.body.title, r.body.context], [503, "degraded_unavailable", undefined, undefined], table);
    }
    assert.deepEqual(await belongs(TRIP_CHAT, ANA, undefined, unreadable("blocks")), [null, { kind: "trip", id: null }]);
    for (const table of ["event_roles", "blocks"]) {
      assert.deepEqual(await belongs(EVENT_CHAT, ANA, undefined, unreadable(table)), [null, { kind: "event", id: null }], table);
    }
    // Whether the chat is an event's is not known then, so nothing is said about it.
    assert.deepEqual(await belongs(EVENT_CHAT, ANA, undefined, unreadable("events")), [undefined, undefined]);
  });
});
