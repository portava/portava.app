/**
 * In a shared event, meetup or trip nobody across a block is named to the other: the row and
 * its id stay, handle, name and photo go. The chats have telegraphIdentityAcrossBlocks.test.ts.
 *
 * Every list is read by ALICE. BOB is across a block (each direction), CARL is the third person who
 * stays named, and an unreadable block list withholds both, never the viewer. Real routers over the
 * certification harness. Every name is opted in, so a missing name is the block's doing.
 *
 * Run: node --import tsx/esm --test src/test/groupIdentityAcrossBlocks.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import eventsRouter from "../routes/events.js";
import meetupsRouter from "../routes/meetups.js";
import availabilityRouter, { sendAvailabilityNudges } from "../routes/availability.js";
import { notifyPlanTimeConfirmed } from "../services/notifications/planNotifications.js";
import { makeFakeClient, startRouter, call, type FakeClient, type RouterHarness } from "./telegraphCertificationHarness.js";

const ALICE = "aaaaaaaa-0000-4000-8000-000000000001"; // the viewer, and the host
const BOB = "bbbbbbbb-0000-4000-8000-000000000002";
const CARL = "cccccccc-0000-4000-8000-000000000003";
const EVENT = "00000000-0000-4000-8000-0000000000e1";
const EVENT_OF_CARL = "00000000-0000-4000-8000-0000000000e2";
const TRIP = "00000000-0000-4000-8000-0000000000a1";
const MEETUP = "00000000-0000-4000-8000-0000000000b1";
const MEETUP_OF_BOB = "00000000-0000-4000-8000-0000000000b2";
const MEETUP_OF_CARL = "00000000-0000-4000-8000-0000000000b3";
const SOON = "2030-05-01T18:00:00.000Z";
const AT = "2026-10-01T10:00:00.000Z";

const person = (id: string, name: string) => ({ id, handle: name.toLowerCase(), username: name.toLowerCase(), name, display_name: name, avatar_url: `https://cdn.example/${name.toLowerCase()}.jpg`, account_status: "active", verified: false });
const event = (id: string, host: string) => ({ id, host_id: host, title: "Dinner", state: "open", visibility: "public", starts_at: SOON, created_at: AT, updated_at: AT, max_attendees: null, trip_id: null, circle_id: null, event_type: "social" });
const meetup = (id: string, creator: string) => ({ id, creator_id: creator, title: "Fado", description: null, status: "active", visibility: "trip", trip_id: TRIP, circle_owner_id: null, starts_at: null, created_at: AT, updated_at: AT });
const both = (row: (user: string) => Record<string, unknown>) => [BOB, CARL].map(row);

function seed(blocks: Array<{ blocker_id: string; blocked_id: string }>): Record<string, any[]> {
  return {
    feature_flags: ["events_enabled", "events_waitlist_enabled", "events_cohosts_enabled", "events_invites_enabled"].map((flag) => ({ flag, enabled: true })),
    profiles: [person(ALICE, "Alice"), person(BOB, "Bob"), person(CARL, "Carl")],
    profile_privacy_settings: [ALICE, BOB, CARL].map((user_id) => ({ user_id, show_real_name: true })),
    user_privacy_settings: [ALICE, BOB, CARL].map((user_id) => ({ user_id, show_real_name: true })),
    blocks,
    events: [event(EVENT, ALICE), event(EVENT_OF_CARL, CARL)],
    event_rsvps: [ALICE, BOB, CARL].flatMap((user_id) => [EVENT, EVENT_OF_CARL].map((event_id) => ({ event_id, user_id, status: "going", updated_at: AT }))),
    event_waitlist: both((user_id) => ({ event_id: EVENT, user_id, position: user_id === BOB ? 1 : 2, offer_expires_at: null })),
    event_join_requests: both((user_id) => ({ id: `r-${user_id}`, event_id: EVENT, user_id, status: "pending", message: "May I?", created_at: AT })),
    event_attendee_states: [], event_roles: both((user_id) => ({ event_id: EVENT, user_id, role: "moderator" })), event_saves: [],
    event_reviews: both((reviewer_id) => ({ id: `v-${reviewer_id}`, event_id: EVENT, reviewer_id, rating: 4, body: "Good", anonymous: false, created_at: AT })),
    event_posts: both((author_id) => ({ id: `p-${author_id}`, event_id: EVENT, author_id, body: "Hi", media_urls: [], pinned: false, created_at: AT })),
    event_updates: both((author_id) => ({ id: `u-${author_id}`, event_id: EVENT, author_id, body: "News", created_at: AT })),
    event_cohosts: both((user_id) => ({ id: `c-${user_id}`, event_id: EVENT, user_id, permissions: {}, created_at: AT })),
    event_invites: both((inviter_id) => ({ id: `i-${inviter_id}`, event_id: EVENT_OF_CARL, inviter_id, invitee_id: ALICE, status: "pending", created_at: AT })),
    event_activity_log: both((actor_id) => ({ id: `l-${actor_id}`, event_id: EVENT_OF_CARL, actor_id, action: "user_invited", metadata: { inviteeId: ALICE }, "metadata->>inviteeId": ALICE })),
    trips: [{ id: TRIP, owner_id: ALICE, title: "Lisbon", status: "planning", destination_city: "Lisbon", start_date: "2030-05-01", end_date: "2030-05-09" }],
    trip_members: [ALICE, BOB, CARL].map((user_id) => ({ trip_id: TRIP, user_id, role: user_id === ALICE ? "owner" : "member", status: "accepted" })),
    meetups: [meetup(MEETUP, ALICE), meetup(MEETUP_OF_BOB, BOB), meetup(MEETUP_OF_CARL, CARL)],
    meetup_invites: [
      ...[ALICE, BOB, CARL].map((user_id) => ({ id: `g-${user_id}`, meetup_id: MEETUP, user_id, status: "going", invited_at: AT })),
      ...[MEETUP_OF_BOB, MEETUP_OF_CARL].map((meetup_id) => ({ id: `m-${meetup_id}`, meetup_id, user_id: ALICE, status: "pending", invited_at: AT })),
    ],
    meetup_time_options: [], meetup_time_votes: [],
    availability_nudges: both((sender_id) => ({ id: `n-${sender_id}`, sender_id, recipient_id: ALICE, trip_id: TRIP, nudge_date: "2030-05-02", created_at: AT })),
    trip_availability: [], notifications: [], user_tags: [], hashtag_usages: [],
  };
}

let harness: RouterHarness;
before(async () => {
  const all = express.Router();
  all.use(eventsRouter); all.use(meetupsRouter); all.use(availabilityRouter);
  harness = await startRouter(all);
});
after(async () => { _setTestClient(null, false); await harness.close(); });

function use(blocks: Array<{ blocker_id: string; blocked_id: string }>, unreadable = false): FakeClient {
  const c = makeFakeClient(seed(blocks), unreadable ? { errors: { blocks: { message: "connection reset", code: "08006" } } } : undefined);
  _setTestClient(c, true); _setTestServiceClient(c as never);
  return c;
}

/** What the answer says about one person: every handle, name and photo it carries. */
const says = (body: unknown, name: string) => new RegExp(name, "i").test(JSON.stringify(body));

type Row = Record<string, any>;
const LISTS: Array<{ what: string; path: string; rows: (b: any) => Row[]; id: (r: Row) => string }> = [
  { what: "the going strip of an event", path: `/events/${EVENT}`, rows: (b) => b.goingAttendees, id: (r) => r.id },
  { what: "the moderators of an event, as its host sees them", path: `/events/${EVENT}`, rows: (b) => b.roleHolders, id: (r) => r.id },
  { what: "an event's waitlist", path: `/events/${EVENT}/waitlist`, rows: (b) => b.waitlist, id: (r) => r.userId },
  { what: "an event's join requests", path: `/events/${EVENT}/requests`, rows: (b) => b.requests, id: (r) => r.userId },
  { what: "an event's attendees", path: `/events/${EVENT}/attendees`, rows: (b) => b.attendees, id: (r) => r.userId },
  { what: "an event's reviews", path: `/events/${EVENT}/reviews`, rows: (b) => b.reviews, id: (r) => r.id.slice(2) },
  { what: "an event's posts", path: `/events/${EVENT}/posts`, rows: (b) => b.posts, id: (r) => r.id.slice(2) },
  { what: "an event's co-hosts", path: `/events/${EVENT}/cohosts`, rows: (b) => b.cohosts, id: (r) => r.user_id },
  { what: "an event's updates", path: `/events/${EVENT}/comments`, rows: (b) => b.updates, id: (r) => r.id.slice(2) },
  { what: "event invitations", path: "/events/invites", rows: (b) => b.invites, id: (r) => r.id.slice(2) },
  { what: "the people going to a meetup", path: `/meetups/${MEETUP}`, rows: (b) => b.goingAttendees.filter((r: Row) => r.id !== ALICE), id: (r) => r.id },
  { what: "meetup invitations", path: "/me/meetup-invites", rows: (b) => b.invites.filter((r: Row) => r.meetupId !== MEETUP), id: (r) => (r.meetupId === MEETUP_OF_BOB ? BOB : CARL) },
  { what: "availability nudges", path: "/me/availability-nudges", rows: (b) => b.nudges, id: (r) => r.senderId },
];

describe("lists of a shared event, meetup or trip", () => {
  for (const l of LISTS) {
    it(`${l.what}: control, without a block both are named`, async () => {
      use([]);
      const r = await call(harness.base, "GET", l.path, ALICE);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const rows = l.rows(r.body).filter((row) => l.id(row) !== ALICE);
      assert.deepEqual(rows.map(l.id).sort(), [BOB, CARL]);
      assert.deepEqual(rows.map((row) => [says(row, "bob"), says(row, "carl")]).sort(), [[false, true], [true, false]]);
    });
    for (const [way, block] of [["Alice blocked Bob", { blocker_id: ALICE, blocked_id: BOB }], ["Bob blocked Alice", { blocker_id: BOB, blocked_id: ALICE }]] as const) {
      it(`${l.what}: ${way}, so Bob's row stays without handle, name and photo; Carl is still named`, async () => {
        use([block]);
        const r = await call(harness.base, "GET", l.path, ALICE);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.deepEqual(l.rows(r.body).map(l.id).filter((id) => id !== ALICE).sort(), [BOB, CARL]);
        assert.equal(says(r.body, "bob"), false, JSON.stringify(r.body));
        assert.equal(says(r.body, "carl"), true);
      });
    }
    it(`${l.what}: while blocks cannot be read nobody else is named`, async () => {
      use([], true);
      const r = await call(harness.base, "GET", l.path, ALICE);
      assert.equal(says(r.body, "bob") || says(r.body, "carl"), false, JSON.stringify(r.body));
    });
  }

  it("the organiser of a meetup is not named across a block either", async () => {
    use([{ blocker_id: BOB, blocked_id: ALICE }]);
    const r = await call(harness.base, "GET", `/meetups/${MEETUP_OF_BOB}`, ALICE);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.creator, { id: BOB, handle: null, displayName: null, avatarUrl: null });
    const other = await call(harness.base, "GET", `/meetups/${MEETUP_OF_CARL}`, ALICE);
    assert.equal(other.body.creator.displayName, "Carl");
  });
});

describe("notices that name who acted", () => {
  const log = { warn() {}, info() {}, error() {} };
  const nudged = (c: FakeClient) => ((c._store.availability_nudges ?? []) as Row[]).filter((r) => r.sender_id === ALICE).map((r) => r.recipient_id).sort();

  it("an availability nudge goes to the third person and not across a block, and to nobody while blocks are unread", async () => {
    let c = use([]);
    await sendAvailabilityNudges(TRIP, ALICE, ["2030-05-02"], log);
    assert.deepEqual(nudged(c), [BOB, CARL], "control");
    for (const block of [{ blocker_id: ALICE, blocked_id: BOB }, { blocker_id: BOB, blocked_id: ALICE }]) {
      c = use([block]);
      await sendAvailabilityNudges(TRIP, ALICE, ["2030-05-02"], log);
      assert.deepEqual(nudged(c), [CARL]);
    }
    c = use([], true);
    await sendAvailabilityNudges(TRIP, ALICE, ["2030-05-02"], log);
    assert.deepEqual(nudged(c), []);
  });

  it("a confirmed meetup time still reaches the person across a block, without the name", async () => {
    const said: Record<string, string> = {};
    const deps = { create: async (n: any) => { said[n.userId] = n.params.actor; return { id: n.userId }; }, route: async () => {} };
    await notifyPlanTimeConfirmed({} as never, {
      meetupId: MEETUP, actorId: ALICE, actorLabel: "Alice", unnamedFor: (id) => id === BOB, recipientIds: [BOB, CARL], meetupTitle: "Fado", when: "Fri", storedStartsAt: SOON,
    }, { deps: deps as never });
    assert.deepEqual(said, { [BOB]: "The organizer", [CARL]: "Alice" });
  });

  it("the confirm route passes the block on", async () => {
    const c = use([{ blocker_id: BOB, blocked_id: ALICE }]);
    c._store.meetup_time_options = [{ id: "00000000-0000-4000-8000-0000000000c1", meetup_id: MEETUP, proposed_date: "2030-05-02", proposed_time: "19:00:00", time_block: null, confirmed: false }];
    const r = await call(harness.base, "POST", `/meetups/${MEETUP}/confirm-time`, ALICE, { optionId: "00000000-0000-4000-8000-0000000000c1" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let rows: Row[] = [];
    for (let i = 0; i < 50 && rows.length < 2; i++) { await new Promise((done) => setTimeout(done, 10)); rows = (c._store.notifications ?? []) as Row[]; }
    assert.deepEqual(rows.map((n) => n.user_id).sort(), [BOB, CARL]);
    assert.equal(says(rows.find((n) => n.user_id === BOB), "alice"), false, JSON.stringify(rows));
    assert.equal(says(rows.find((n) => n.user_id === CARL), "alice"), true);
  });
});
