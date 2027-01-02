/**
 * A trip's meetup belongs to the people who are on that trip (CB42, CB43).
 *
 * Leaving a trip, or being removed from it, used to end nothing on its meetups:
 * the invite row still opened the meetup, counted the person as going, told them
 * the confirmed time and let a creator who had left change it and write into the
 * crew's chat. lib/meetupTripAccess.ts is the one rule every reader asks.
 *
 * Run: node --import tsx/esm --test src/test/meetupTripAccess.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import express from "express";
import type { SupabaseClient } from "@supabase/supabase-js";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { openMeetups, readMeetupTripPeople } from "../lib/meetupTripAccess.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { runSense } from "../compass/CompassSenseEngine.js";
import { resolveNeedsAction } from "../domain/telegraph/policies/needsAction.js";
import { resolveSharedMeetups } from "../services/telegraph/sharedContext.js";
import { readTelegraphRelationship } from "../services/telegraph/telegraphRelationship.js";
import { resolveSharedCards } from "../services/telegraph/sharedCardTruth.js";
import { shareableFor } from "../services/telegraph/shareables.js";
import { coalescingClient } from "../services/telegraph/coalescedReads.js";
import meetupsRouter from "../routes/meetups.js";
import dailyBriefRouter, { fetchBriefData } from "../routes/dailyBrief.js";
import planRouter from "../routes/plan.js";
import requestsRouter from "../routes/requests.js";
import messagingRouter from "../routes/messaging.js";
import telegraphMemoryRouter from "../routes/telegraphMemory.js";
import telegraphCoordinationRouter from "../routes/telegraphCoordination.js";
import { telegraphGetSharedPlans } from "../compass/TelegraphConversationTools.js";
import { call, makeFakeClient, startRouter, type FakeClient, type FakeDbOptions, type RouterHarness } from "./telegraphCertificationHarness.js";

const ORG = "11111111-0000-4000-8000-000000000001"; // organizer: trips.owner_id, with no trip_members row
const CAM = "22222222-0000-4000-8000-000000000002"; // created the meetup
const BEN = "33333333-0000-4000-8000-000000000003"; // accepted
const LEF = "44444444-0000-4000-8000-000000000004"; // left
const REM = "55555555-0000-4000-8000-000000000005"; // removed
const RET = "66666666-0000-4000-8000-000000000006"; // keeps the record of the trip only
const OUT = "77777777-0000-4000-8000-000000000007"; // never invited, never on the trip
const TRIP = "aaaaaaaa-0000-4000-8000-00000000000a";
const THREAD = "7e7e7e7e-0000-4000-8000-00000000007e";
const MEET = "eeeeeeee-0000-4000-8000-00000000000e"; // on the trip
const PLAIN = "eeeeeeee-0000-4000-8000-00000000000f"; // no trip
const NOWHERE = "eeeeeeee-0000-4000-8000-000000000099";
const OPTION = "0f0f0f0f-0000-4000-8000-00000000000f";
const GONE = [["left", LEF], ["removed", REM]] as const;
const DOWN = { code: "57014", message: "canceling statement due to statement timeout" };

const iso = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const meetup = (id: string, tripId: string | null, extra: Record<string, unknown> = {}) => ({
  id, creator_id: CAM, title: id === MEET ? "Crew dinner" : "Coffee", description: null, location_name: "Alfama", approximate_date: null,
  time_block: null, starts_at: null, ends_at: null, status: "active", trip_id: tripId, circle_owner_id: null, visibility: "invitees",
  chat_thread_id: tripId ? THREAD : null, chat_message_id: null, created_at: iso(-48), updated_at: iso(-1), age_limit_enabled: false, min_age: null, max_age: null, ...extra,
});
const member = (user_id: string, status: string, permissions: object = {}) => ({ trip_id: TRIP, user_id, role: "member", status, permissions, created_at: iso(-90) });
const invite = (meetup_id: string, user_id: string, status = "going") => ({ id: `${meetup_id}:${user_id}`, meetup_id, user_id, status, invited_at: iso(-40), created_at: iso(-40), updated_at: iso(-40) });
const EVERYONE = [ORG, CAM, BEN, LEF, REM, RET, OUT];

interface World { creator?: string; meet?: Record<string, unknown>; rsvp?: string }
/** Everybody but the outsider said "going" and voted "yes" on the only time. */
function seed(w: World = {}): Record<string, any[]> {
  const rsvp = w.rsvp ?? "going";
  return {
    feature_flags: [{ flag: "COMPASS_ENABLED", enabled: true }],
    profiles: EVERYONE.map((id, i) => ({ id, handle: `u${i}`, name: `U${i}`, avatar_url: null, show_name_publicly: false, account_status: "active" })),
    trips: [{ id: TRIP, owner_id: ORG, title: "Lisbon", status: "active", start_date: "2026-09-01", end_date: "2026-09-05" }],
    trip_members: [member(CAM, w.creator ?? "accepted"), member(BEN, "accepted"), member(LEF, "left"), member(REM, "removed"), member(RET, "accepted", { access: "retained_record_only" })],
    meetups: [meetup(MEET, TRIP, w.meet), meetup(PLAIN, null)],
    meetup_invites: [...[ORG, BEN, LEF, REM, RET].map((u) => invite(MEET, u, rsvp)), ...[LEF, REM].map((u) => invite(PLAIN, u, rsvp))],
    meetup_time_options: [{ id: OPTION, meetup_id: MEET, proposed_date: "2026-10-20", proposed_time: "18:00:00", time_block: null, label: null, confirmed: false }],
    meetup_time_votes: [BEN, LEF, REM].map((user_id) => ({ option_id: OPTION, user_id, vote: "yes" })),
    message_threads: [{ id: THREAD, thread_type: "trip", trip_id: TRIP, circle_owner_id: null, status: "active", is_e2ee: false, last_message_at: null }],
    message_thread_members: EVERYONE.map((user_id) => ({ thread_id: THREAD, user_id, role: "member", joined_at: iso(-90), left_at: null, last_read_at: null, visible_from_at: null })),
    compass_sense_settings: EVERYONE.map((user_id) => ({ user_id, presence_level: "active", categories: {} })),
    messages: [], notifications: [], blocks: [], friend_requests: [], circle_invites: [], user_friendships: [], circle_memberships: [],
  };
}

let harness: RouterHarness;
before(async () => {
  const all = express.Router();
  for (const r of [meetupsRouter, requestsRouter, messagingRouter, telegraphMemoryRouter, telegraphCoordinationRouter, dailyBriefRouter, planRouter]) all.use(r);
  harness = await startRouter(all);
});
after(async () => {
  _setTestClient(null, false);
  _setTestServiceClient(null as never);
  await harness.close();
});

function use(w: World = {}, opts: FakeDbOptions = {}): FakeClient {
  invalidateFlagsCache();
  const c = makeFakeClient(seed(w), opts);
  _setTestClient(c as never, true);
  _setTestServiceClient(c as never);
  return c;
}
type Method = Parameters<typeof call>[1];
const http = (user: string, method: Method, path: string, body?: unknown) => call(harness.base, method, path, user, body);
const sc = (c: FakeClient) => c as unknown as SupabaseClient;
const settle = () => new Promise((r) => setTimeout(r, 60));

/** The answer of an unknown meetup, so its existence is not told either. */
async function assertLikeUnknown(user: string, method: Method, path: (id: string) => string, body?: unknown) {
  const r = await http(user, method, path(MEET), body);
  const unknown = await http(user, method, path(NOWHERE), body);
  assert.equal(r.status, 404, `${method} ${path(MEET)}: ${JSON.stringify(r.body)}`);
  assert.deepEqual({ status: r.status, body: r.body }, { status: unknown.status, body: unknown.body });
}

const MANAGE = [
  ["PATCH", (id: string) => `/meetups/${id}`, { title: "Moved" }],
  ["DELETE", (id: string) => `/meetups/${id}`, undefined],
  ["POST", (id: string) => `/meetups/${id}/invites`, { userIds: [BEN] }],
  ["POST", (id: string) => `/meetups/${id}/time-options`, { proposedDate: "2026-10-21" }],
  ["POST", (id: string) => `/meetups/${id}/confirm-time`, { optionId: OPTION }],
] as const;

describe("someone no longer on the trip loses its meetups", () => {
  for (const [status, who] of GONE) {
    it(`${status}: reading, RSVP and voting answer exactly like an unknown meetup, and write nothing`, async () => {
      const c = use();
      await assertLikeUnknown(who, "GET", (id) => `/meetups/${id}`);
      await assertLikeUnknown(who, "POST", (id) => `/meetups/${id}/rsvp`, { status: "maybe" });
      await assertLikeUnknown(who, "POST", (id) => `/meetups/${id}/time-options/${OPTION}/vote`, { vote: "no" });
      assert.equal(c._observed.upserts.length, 0);
    });

    it(`${status}: not in /me/meetups, /me/meetup-invites, the badge or the request count; their other meetup stays`, async () => {
      use({ rsvp: "pending" });
      assert.deepEqual((await http(who, "GET", "/me/meetups")).body.meetups.map((m: any) => m.id), [PLAIN]);
      assert.deepEqual((await http(who, "GET", "/me/meetup-invites")).body.invites.map((i: any) => i.meetupId), [PLAIN]);
      assert.equal((await http(who, "GET", "/me/requests/count")).body.count, 1);
      assert.equal((await http(BEN, "GET", "/me/requests/count")).body.count, 1, "control: an accepted member's trip meetup counts");
      use({ meet: { status: "confirmed", starts_at: iso(24) } });
      assert.equal((await http(who, "GET", "/me/unread-counts")).body.meetups, 0);
      const ben = (await http(BEN, "GET", "/me/unread-counts")).body;
      assert.equal(ben.meetups, 1, "control"); assert.ok(!ben.degraded?.includes("meetups"));
    });

    it(`${status}: a meetup without a trip still admits by invite`, async () => {
      use();
      const r = await http(who, "GET", `/meetups/${PLAIN}`);
      assert.equal(r.status, 200); assert.equal(r.body.counts.going, 2); assert.equal(r.body.canManage, false);
      assert.equal((await http(who, "POST", `/meetups/${PLAIN}/rsvp`, { status: "maybe" })).status, 200);
    });
  }

  it("an accepted member, the organizer and a retained-record-only member still read it; only those on the trip are counted and named", async () => {
    use();
    for (const who of [BEN, ORG, RET]) {
      const r = await http(who, "GET", `/meetups/${MEET}`);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.counts, { going: 3, maybe: 0, declined: 0, pending: 0 });
      assert.deepEqual(r.body.goingAttendees.map((a: any) => a.id).sort(), [ORG, BEN, RET].sort());
      assert.equal(r.body.timeOptions[0].votes.yes, 1);
      assert.equal(r.body.canManage, false, "the organizer gets no right while the creator is on the trip");
    }
    const rsvp = await http(CAM, "POST", `/meetups/${MEET}/rsvp`, { status: "maybe" });
    assert.deepEqual(rsvp.body.counts, { going: 3, maybe: 1, declined: 0, pending: 0 });
    const vote = await http(CAM, "POST", `/meetups/${MEET}/time-options/${OPTION}/vote`, { vote: "maybe" });
    assert.deepEqual([vote.body.votes.yes, vote.body.votes.maybe], [1, 1]);
    const mine = (await http(BEN, "GET", "/me/meetups")).body.meetups;
    assert.deepEqual(mine.map((m: any) => [m.id, m.counts.going, m.canManage]), [[MEET, 3, false]]);
  });

  it("the confirmed time is told to those still on the trip, and to nobody else", async () => {
    const c = use();
    assert.equal((await http(CAM, "POST", `/meetups/${MEET}/confirm-time`, { optionId: OPTION })).status, 200);
    await settle();
    assert.deepEqual([...new Set(c._store.notifications.map((n) => n.user_id))].sort(), [ORG, BEN, RET].sort());
  });

  it("an unreadable roster tells nobody the time; the confirmation itself stands", async () => {
    // Reads of trip_members in this request: the manager check, the retained-record check, then the notice.
    const c = use({}, { errors: { trip_members: { ...DOWN, afterOps: 2 } } });
    assert.equal((await http(CAM, "POST", `/meetups/${MEET}/confirm-time`, { optionId: OPTION })).status, 200);
    await settle();
    assert.equal(c._store.notifications.length, 0);
    assert.equal(c._store.meetups[0].status, "confirmed");
  });

  it("the people a creator often invites: nobody who is gone, and none of the trip's once the creator has left", async () => {
    // One creator per case: this list is remembered for an hour per person.
    const often = async (creator: string, status: string, opts?: FakeDbOptions) => {
      const c = use({}, opts);
      c._store.meetups.forEach((m) => { m.creator_id = creator; });
      c._store.trip_members.push(member(creator, status));
      c._store.meetup_invites = [invite(MEET, BEN), invite(MEET, LEF), invite(PLAIN, REM)];
      const r = await http(creator, "GET", "/me/frequent-invitees");
      return r.status === 200 ? r.body.invitees.map((i: any) => i.id).sort() : r.status;
    };
    assert.deepEqual(await often("88888888-0000-4000-8000-000000000001", "accepted"), [BEN, REM]);
    assert.deepEqual(await often("88888888-0000-4000-8000-000000000002", "left"), [REM]);
    assert.equal(await often("88888888-0000-4000-8000-000000000003", "accepted", { errors: { trip_members: DOWN } }), 503);
  });
});

describe("who manages a trip's meetup", () => {
  it("the creator on the trip manages it; the organizer and the crew do not", async () => {
    const c = use();
    assert.equal((await http(CAM, "GET", `/meetups/${MEET}`)).body.canManage, true);
    assert.deepEqual((await http(CAM, "GET", "/me/meetups")).body.meetups.map((m: any) => m.canManage), [true, true]);
    for (const who of [ORG, BEN]) for (const [method, path, body] of MANAGE) {
      assert.equal((await http(who, method, path(MEET), body)).status, 403, `${method} by ${who}`);
    }
    assert.equal(c._observed.updates.length + c._observed.inserts.length, 0);
    assert.equal((await http(CAM, "PATCH", `/meetups/${MEET}`, { title: "Later" })).status, 200);
  });

  for (const status of ["left", "removed"]) {
    it(`a creator who is ${status} changes nothing and writes nothing into the crew's chat`, async () => {
      const c = use({ creator: status });
      for (const [method, path, body] of MANAGE) await assertLikeUnknown(CAM, method, path, body);
      await assertLikeUnknown(CAM, "GET", (id) => `/meetups/${id}`);
      await settle();
      assert.equal(c._store.messages.length, 0);
      assert.equal(c._observed.updates.length + c._observed.inserts.length + c._observed.upserts.length, 0);
      assert.deepEqual((await http(CAM, "GET", "/me/meetups")).body.meetups.map((m: any) => m.id), [PLAIN]);
    });
  }

  it("the organizer then manages it, under their own name; the rest of the crew still does not", async () => {
    const c = use({ creator: "left" });
    const seen = await http(ORG, "GET", `/meetups/${MEET}`);
    assert.equal(seen.body.canManage, true); assert.equal(seen.body.isCreator, false);
    for (const [method, path, body] of MANAGE) assert.equal((await http(BEN, method, path(MEET), body)).status, 403, `${method} by the crew`);
    assert.equal((await http(ORG, "PATCH", `/meetups/${MEET}`, { title: "Moved" })).status, 200);
    assert.equal((await http(ORG, "POST", `/meetups/${MEET}/time-options`, { proposedDate: "2026-10-21" })).status, 201);
    assert.equal((await http(ORG, "POST", `/meetups/${MEET}/invites`, { userIds: [BEN] })).status, 200);
    assert.equal((await http(ORG, "POST", `/meetups/${MEET}/confirm-time`, { optionId: OPTION })).status, 200);
    assert.equal((await http(ORG, "DELETE", `/meetups/${MEET}`)).status, 200);
    await settle();
    assert.deepEqual(c._store.messages.map((m) => [m.subtype, m.sender_id, JSON.parse(m.body).creatorName]),
      [["meetup_confirmed", ORG, "@u0"], ["meetup_cancelled", ORG, "@u0"]]);
  });
});

describe("a trip that cannot be read is 'try again', never 'not found' and never a pass", () => {
  for (const table of ["trips", "trip_members"]) {
    it(`${table} unreadable`, async () => {
      const c = use({ meet: { visibility: "trip", status: "confirmed", starts_at: iso(24) } }, { errors: { [table]: DOWN } });
      for (const who of [CAM, BEN, LEF]) {
        assert.equal((await http(who, "GET", `/meetups/${MEET}`)).status, 503);
        assert.equal((await http(who, "POST", `/meetups/${MEET}/rsvp`, { status: "going" })).status, 503);
        assert.equal((await http(who, "POST", `/meetups/${MEET}/time-options/${OPTION}/vote`, { vote: "yes" })).status, 503);
        for (const [method, path, body] of MANAGE) assert.equal((await http(who, method, path(MEET), body)).status, 503, `${method} by ${who}`);
        assert.equal((await http(who, "GET", "/me/meetups")).status, 503);
      }
      assert.equal((await http(BEN, "GET", "/me/meetup-invites")).status, 503);
      const badge = (await http(BEN, "GET", "/me/unread-counts")).body;
      assert.ok(badge.degraded.includes("meetups"), JSON.stringify(badge));
      assert.equal(c._observed.updates.length + c._observed.inserts.length + c._observed.upserts.length, 0);
      assert.equal((await http(LEF, "GET", `/meetups/${PLAIN}`)).status, 200, "a meetup without a trip does not depend on it");
    });
  }

  it("the request count is 503 when the trip of a meetup invite cannot be read", async () => {
    use({ rsvp: "pending" }, { errors: { trips: DOWN } });
    assert.equal((await http(BEN, "GET", "/me/requests/count")).status, 503);
  });

  it("an unreadable meetup or invite is 503 as well", async () => {
    for (const table of ["meetups", "meetup_invites"]) {
      use({}, { errors: { [table]: DOWN } });
      assert.equal((await http(BEN, "GET", `/meetups/${MEET}`)).status, 503, table);
    }
  });
});

describe("the other readers of a meetup invite ask the same rule", () => {
  it("'needs action' on a conversation", async () => {
    const c = use({ rsvp: "pending" });
    const ask = (viewerId: string, on = c) => resolveNeedsAction(sc(on), { viewerId, threadIds: [THREAD] });
    assert.equal((await ask(BEN)).byThread.get(THREAD)?.count, 1);
    for (const [, who] of GONE) assert.deepEqual(await ask(who), { byThread: new Map(), degraded: false });
    assert.deepEqual(await ask(BEN, use({ rsvp: "pending" }, { errors: { trip_members: DOWN } })), { byThread: new Map(), degraded: true });
  });

  it("Compass tells only those on the trip that it changed", async () => {
    const told = async (who: string, opts?: FakeDbOptions) => {
      const c = use({ meet: { status: "confirmed", starts_at: iso(24), updated_at: iso(-0.1) } }, opts);
      return (await runSense(sc(c), who, { hourUtc: 12, nowMinutes: 720 })).delivered.filter((d) => d.type === "circle_plan_change").length;
    };
    assert.equal(await told(BEN), 1);
    for (const [, who] of GONE) assert.equal(await told(who), 0);
    assert.equal(await told(BEN, { errors: { trip_members: DOWN } }), 0);
  });

  it("a shared card: open to the crew, closed to those gone, 'unknown' when unreadable", async () => {
    const c = use();
    const state = async (who: string, on = c) => shareableFor(sc(on), "MEETUP", MEET)!.getCurrentState(who);
    assert.equal((await state(BEN)).available, true);
    for (const [, who] of GONE) { const s = await state(who); assert.equal(s.available, false); assert.equal((s as any).reason, "unauthorized"); }
    assert.equal((await state(CAM, use({ creator: "left" })) as any).reason, "unauthorized");
    assert.equal((await state(BEN, use({}, { errors: { trips: DOWN } })) as any).reason, "unknown");
  });

  it("a page of cards asks for one person's trips in one read of each table", async () => {
    const ids = ["a", "b", "c", "d"].map((x) => `${x}aaaaaaa-0000-4000-8000-000000000001`);
    const c = makeFakeClient({ trips: ids.map((id) => ({ id, owner_id: ORG })), trip_members: ids.slice(1).map((trip_id) => ({ trip_id, user_id: BEN, role: "member", status: "accepted" })) });
    const stats = { issued: 0, coalesced: 0 };
    const one = coalescingClient(c as object, stats) as any;
    const answers = await Promise.all(ids.map(async (id) => (await readMeetupTripPeople(one, [id], [BEN])).admits(id, BEN)));
    assert.deepEqual(answers, [false, true, true, true]);
    assert.equal(stats.issued, 2);
  });

  it("shared context and the relationship between two people", async () => {
    const c = use({ meet: { status: "confirmed", starts_at: iso(24) } });
    const shared = async (who: string, on = c) => {
      const r = await resolveSharedMeetups(sc(on), who, [who, ORG]);
      return { on: r.candidates.filter((x) => x.objectId === MEET && x.viewerStillAuthorized && x.counterpartIds.length > 0).length, problems: r.problems.length };
    };
    assert.deepEqual(await shared(BEN), { on: 1, problems: 0 });
    for (const [, who] of GONE) {
      assert.deepEqual(await shared(who), { on: 0, problems: 0 });
      const other = (await resolveSharedMeetups(sc(c), BEN, [BEN, who])).candidates.find((x) => x.objectId === MEET)!;
      assert.deepEqual(other.counterpartIds, [], "the one who is gone is not named as attending");
    }
    const origins = async (a: string, b: string, on = c) => { const r = await readTelegraphRelationship(sc(on), a, b); return r.degraded ? "degraded" : r.relationship.origins; };
    c._store.meetups = c._store.meetups.filter((m) => m.id === MEET); // the coffee without a trip connects them too
    assert.ok((await origins(BEN, CAM)).includes("PLAN"));
    for (const [, who] of GONE) { assert.ok(!(await origins(who, CAM)).includes("PLAN")); assert.ok(!(await origins(CAM, who)).includes("PLAN")); }
    const down = use({ meet: { status: "confirmed", starts_at: iso(24) } }, { errors: { trip_members: { ...DOWN, afterOps: 0 } } });
    assert.deepEqual(await shared(BEN, down), { on: 0, problems: 1 });
    assert.equal(await origins(BEN, CAM, down), "degraded");
  });

  it("the daily brief does not guess who is going when the trip cannot be read", async () => {
    assert.equal((await fetchBriefData(use(), TRIP, BEN)).meetups[0].attendee_count, 3);
    for (const table of ["trips", "trip_members", "meetup_invites"]) {
      await assert.rejects(fetchBriefData(use({}, { errors: { [table]: DOWN } }), TRIP, BEN), { status: 503, code: "degraded_unavailable" }, table);
    }
  });

  it("the recap of a finished meetup names those still on the trip, and offers nothing to someone who is gone", async () => {
    const done = { meet: { status: "confirmed", starts_at: iso(-30), ends_at: iso(-28) } };
    use(done);
    const r = await http(BEN, "GET", `/threads/${THREAD}/recap`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.recap.counts.people, 4, "the creator, the organizer, Ben and the retained member");
    for (const [, who] of GONE) {
      const denied = await http(who, "GET", "/threads/" + THREAD + "/recap");
      assert.deepEqual([denied.status, denied.body.recap], [403, undefined]);
    }
    use(done, { errors: { trip_members: DOWN } });
    assert.equal((await http(BEN, "GET", `/threads/${THREAD}/recap`)).status, 503);
  });
});

describe("the roster read", () => {
  const many = (trips: number, crew: number) => {
    const ids = Array.from({ length: trips }, (_, i) => `t${i}`);
    return { ids, seed: { trips: ids.map((id) => ({ id, owner_id: "org" })), trip_members: ids.flatMap((trip_id) => Array.from({ length: crew }, (_, i) => ({ trip_id, user_id: `p${i}`, role: "member", status: i === 0 ? "left" : "accepted" }))) } };
  };
  it("costs nothing without a trip, and two reads for a list of trips", async () => {
    const c = makeFakeClient(many(10, 3).seed);
    const none = await readMeetupTripPeople(c, [null, undefined]);
    assert.equal(none.readable && none.admits(null, "anybody"), true);
    assert.equal(c._observed.selects.length, 0);
    const p = await readMeetupTripPeople(c, many(10, 3).ids);
    assert.equal(c._observed.selects.length, 2);
    assert.deepEqual([p.admits("t9", "org"), p.admits("t9", "p1"), p.admits("t9", "p0"), p.admits("t9", "nobody"), p.admits("t9", null)], [true, true, false, false, false]);
  });
  it("a roster the server cuts short is read in smaller parts; one that cannot be read whole admits nobody", async () => {
    const w = many(6, 4);
    const p = await readMeetupTripPeople(makeFakeClient(w.seed, { maxRows: 9 }), w.ids);
    assert.equal(p.readable, true);
    for (const id of w.ids) assert.equal(p.admits(id, "p3"), true, id);
    const cut = await readMeetupTripPeople(makeFakeClient(w.seed, { maxRows: 3 }), w.ids);
    assert.deepEqual([cut.readable, cut.admits("t0", "p1"), cut.admits("t0", "org"), cut.manages({ creator_id: "p1", trip_id: "t0" }, "org")], [false, false, false, false]);
  });
  it("no client is unreadable, not empty", async () => {
    assert.equal((await readMeetupTripPeople(null, ["t0"])).readable, false);
    assert.equal((await readMeetupTripPeople(null, [null])).readable, true);
  });
  it("a creator nobody read has not left: the organizer does not manage on that answer", async () => {
    const c = makeFakeClient(many(1, 3).seed);
    const m = { creator_id: "p1", trip_id: "t0" };
    assert.equal((await readMeetupTripPeople(c, ["t0"], ["org"])).manages(m, "org"), false);
    assert.equal((await readMeetupTripPeople(c, ["t0"], ["org", "p1"])).manages(m, "p1"), true);
    assert.equal((await readMeetupTripPeople(c, ["t0"], ["org", "p0"])).manages({ ...m, creator_id: "p0" }, "org"), true);
  });
});

const uninvite = (c: FakeClient, who: string) => { c._store.meetup_invites = c._store.meetup_invites.filter((i) => !(i.user_id === who && i.meetup_id === MEET)); return c; };
const writes = (c: FakeClient) => c._observed.updates.length + c._observed.inserts.length + c._observed.upserts.length;
const cardOpen = async (c: FakeClient, who: string) => (await shareableFor(sc(c), "MEETUP", MEET)!.getCurrentState(who)).available;
const listed = async (who: string, query = "") => (await http(who, "GET", `/me/meetups${query}`)).body.meetups.map((m: any) => m.id);

describe("an organizer nobody invited (CB76)", () => {
  for (const visibility of ["invitees", "trip"]) {
    it(`creator gone, '${visibility}': opens it, finds it in the list and in the chat, answers and votes`, async () => {
      const c = uninvite(use({ creator: "left", meet: { visibility } }), ORG);
      const seen = await http(ORG, "GET", `/meetups/${MEET}`);
      assert.equal(seen.status, 200, JSON.stringify(seen.body));
      assert.deepEqual([seen.body.canManage, seen.body.canCancel, seen.body.isCreator, seen.body.myRsvp], [true, true, false, null]);
      const mine = (await http(ORG, "GET", "/me/meetups")).body.meetups;
      assert.deepEqual(mine.map((m: any) => [m.id, m.canManage, m.myRsvp, m.counts.going]), [[MEET, true, null, 2]]);
      assert.equal(await cardOpen(c, ORG), true);
      const rsvp = await http(ORG, "POST", `/meetups/${MEET}/rsvp`, { status: "going" });
      assert.deepEqual([rsvp.status, rsvp.body.counts], [200, { going: 3, maybe: 0, declined: 0, pending: 0 }]);
      const vote = await http(ORG, "POST", `/meetups/${MEET}/time-options/${OPTION}/vote`, { vote: "no" });
      assert.deepEqual([vote.status, vote.body.votes], [200, { yes: 1, maybe: 0, no: 1, myVote: "no" }]);
      assert.deepEqual((await http(ORG, "GET", "/me/meetups")).body.meetups.map((m: any) => [m.id, m.myRsvp]), [[MEET, "going"]], "listed once");
      assert.equal(await cardOpen(c, OUT), false);
    });
  }

  it("while the creator is on the trip, an 'invitees' meetup stays closed to them in all three places", async () => {
    const c = uninvite(use(), ORG);
    await assertLikeUnknown(ORG, "GET", (id) => `/meetups/${id}`);
    await assertLikeUnknown(ORG, "POST", (id) => `/meetups/${id}/rsvp`, { status: "going" });
    assert.deepEqual(await listed(ORG), []);
    assert.equal(await cardOpen(c, ORG), false);
    assert.equal(c._observed.upserts.length, 0);
  });

  it("while the creator is on the trip, a 'trip' meetup is open to them as to the crew, and is not theirs to manage", async () => {
    const c = uninvite(use({ meet: { visibility: "trip" } }), ORG);
    const seen = await http(ORG, "GET", `/meetups/${MEET}`);
    assert.deepEqual([seen.status, seen.body.canManage, seen.body.canCancel], [200, false, false]);
    assert.equal(await cardOpen(c, ORG), true);
    assert.deepEqual(await listed(ORG), [], "the list holds what one created, was invited to or manages");
  });

  it("the list keeps its order and filters, and costs one more read for someone who organizes no trip", async () => {
    const world = (extra: Record<string, unknown> = {}, opts?: FakeDbOptions) => {
      const c = uninvite(use({ creator: "left", meet: { created_at: iso(-20), ...extra } }, opts), ORG);
      c._store.meetups.push(meetup("c0000000-0000-4000-8000-000000000001", null, { creator_id: ORG, created_at: iso(-10) }), meetup("c0000000-0000-4000-8000-000000000002", null, { creator_id: ORG, created_at: iso(-30) }));
      return c;
    };
    const [NEW, OLD] = ["c0000000-0000-4000-8000-000000000001", "c0000000-0000-4000-8000-000000000002"];
    world();
    assert.deepEqual(await listed(ORG), [NEW, MEET, OLD]);
    world({ status: "cancelled" });
    assert.deepEqual(await listed(ORG), [NEW, OLD]);
    assert.deepEqual(await listed(ORG, "?filter=past"), [MEET]);
    assert.deepEqual(await listed(ORG, "?filter=all"), [NEW, MEET, OLD]);
    const c = world({}, { errors: { trips: DOWN } });
    assert.equal((await http(ORG, "GET", "/me/meetups")).status, 503);
    assert.equal(writes(c), 0);
    const ben = use();
    await http(BEN, "GET", "/me/meetups");
    assert.deepEqual(ben._observed.selects.map((x) => x.table).filter((t) => t !== "profiles" && t !== "user_account_states").sort(),
      ["meetup_invites", "meetup_invites", "meetups", "trip_members", "trips", "trips"]);
  });
});

describe("a trip's meetup is for people on that trip, whatever its visibility says (CB77)", () => {
  /** OUT and BEN are both a friend and in the circle of the creator; only BEN is on the trip. */
  const world = (visibility: string, w: World = {}) => {
    const c = uninvite(use({ ...w, meet: { visibility, circle_owner_id: visibility === "circle" ? CAM : null, ...w.meet } }), BEN);
    c._store.user_friendships = [{ user_a: CAM, user_b: OUT }, { user_a: BEN, user_b: CAM }];
    c._store.circle_memberships = [OUT, BEN].map((other_id) => ({ user_id: CAM, other_id }));
    return c;
  };
  for (const visibility of ["friends", "circle"]) {
    it(`'${visibility}': someone off the trip reads, answers and votes nowhere; someone on it does, and is counted`, async () => {
      const c = world(visibility);
      await assertLikeUnknown(OUT, "GET", (id) => `/meetups/${id}`);
      await assertLikeUnknown(OUT, "POST", (id) => `/meetups/${id}/rsvp`, { status: "going" });
      await assertLikeUnknown(OUT, "POST", (id) => `/meetups/${id}/time-options/${OPTION}/vote`, { vote: "yes" });
      assert.equal(c._observed.upserts.length, 0);
      assert.equal(await cardOpen(c, OUT), false);
      assert.equal((await http(BEN, "GET", `/meetups/${MEET}`)).status, 200);
      assert.equal(await cardOpen(c, BEN), true);
      assert.equal((await http(BEN, "POST", `/meetups/${MEET}/rsvp`, { status: "maybe" })).body.counts.maybe, 1);
    });
    it(`'${visibility}' without a trip still opens for them`, async () => {
      const c = world(visibility, { meet: { trip_id: null } });
      assert.equal((await http(OUT, "GET", `/meetups/${MEET}`)).status, 200);
      assert.equal(await cardOpen(c, OUT), true);
      const table = visibility === "friends" ? "user_friendships" : "circle_memberships";
      const down = makeFakeClient(c._store, { errors: { [table]: DOWN } });
      assert.equal((await shareableFor(sc(down), "MEETUP", MEET)!.getCurrentState(OUT) as any).reason, "unknown");
    });
  }

  it("a card in a chat is open to exactly the people the meetup is open to", async () => {
    for (const visibility of ["invitees", "trip", "friends", "circle"]) for (const creator of ["accepted", "left", "removed"]) for (const trip_id of [TRIP, null]) {
      const c = uninvite(world(visibility, { creator, meet: { trip_id } }), ORG);
      for (const who of EVERYONE) {
        const got = (await http(who, "GET", `/meetups/${MEET}`)).status;
        assert.equal(await cardOpen(c, who), got === 200, `${visibility}, creator ${creator}, trip ${trip_id}: ${who} got ${got}`);
      }
    }
  });

  it("a page of cards folds its reads, whichever door opens each of them", async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `d0000000-0000-4000-8000-0000000000${String(i + 10)}`);
    const trips = ids.map((_, i) => `e0000000-0000-4000-8000-0000000000${String(i + 10)}`);
    const kinds = ["invitees", "trip", "friends", "circle"];
    const c = makeFakeClient({
      trips: trips.map((id) => ({ id, owner_id: ORG })),
      trip_members: trips.map((trip_id, i) => ({ ...member(CAM, i < 8 ? "left" : "accepted"), trip_id })),
      meetups: ids.map((id, i) => meetup(id, trips[i]!, { visibility: kinds[i % 4], circle_owner_id: CAM })),
      meetup_invites: [], user_friendships: [], circle_memberships: [], blocks: [],
    });
    const page = async (viewer: string) => {
      const stats = { issued: 0, coalesced: 0 };
      const cards = ids.map((meetupId, i) => ({ row: { id: `m${i}`, thread_id: THREAD, sender_id: CAM, msg_type: "system", subtype: "meetup", body: JSON.stringify({ type: "meetup_card", meetupId, title: "t" }) } }));
      const truth = await resolveSharedCards(sc(c), viewer, cards as never, undefined, stats as never);
      return { open: ids.map((_, i) => truth.get(`m${i}`)!.state === "live"), issued: stats.issued };
    };
    const organizer = await page(ORG);
    assert.deepEqual(organizer.open, ids.map((_, i) => i < 8 || kinds[i % 4] === "trip"));
    assert.ok(organizer.issued <= 12, `${organizer.issued} reads for ${ids.length} cards`);
    const outsider = await page(OUT);
    assert.ok(outsider.open.every((x) => !x));
    assert.ok(outsider.issued <= 3, `${outsider.issued} reads for ${ids.length} cards`);
  });
});

describe("a creator who keeps only the record of the trip", () => {
  const world = () => { const c = use({ creator: "accepted" }); c._store.trip_members[0].permissions = { access: "retained_record_only" }; return uninvite(c, ORG); };
  it("may still open and cancel their meetup, and is told why nothing else is possible", async () => {
    const c = world();
    const seen = (await http(CAM, "GET", `/meetups/${MEET}`)).body;
    assert.deepEqual([seen.isCreator, seen.canManage, seen.canCancel], [true, false, true]);
    for (const [method, path, body] of MANAGE) if (method !== "DELETE") {
      const r = await http(CAM, method, path(MEET), body);
      assert.deepEqual([r.status, r.body.error], [403, "trip_record_read_only"], path(MEET));
    }
    assert.equal(writes(c), 0);
    assert.equal((await http(CAM, "DELETE", `/meetups/${MEET}`)).status, 200);
    assert.equal(c._store.meetups[0].status, "cancelled");
  });
  it("the organizer manages it meanwhile; the crew does not, and nobody else may cancel it", async () => {
    const c = world();
    assert.deepEqual(await listed(ORG), [MEET]);
    assert.equal(await cardOpen(c, ORG), true);
    for (const [method, path, body] of MANAGE) assert.equal((await http(BEN, method, path(MEET), body)).status, 403, `${method} by the crew`);
    for (const [method, path, body] of MANAGE) { world(); assert.ok((await http(ORG, method, path(MEET), body)).status < 300, `${method} by the organizer`); }
  });
});

describe("a read that failed is never told as 'none'", () => {
  it("an answer or a vote whose counts cannot be read is not stored, and says so", async () => {
    const c = use({ meet: { visibility: "trip" } }, { errors: { meetup_invites: { ...DOWN, ops: ["select"] }, meetup_time_votes: { ...DOWN, ops: ["select"] } } });
    for (const [path, body] of [["rsvp", { status: "going" }], [`time-options/${OPTION}/vote`, { vote: "yes" }]] as const) {
      const r = await http(BEN, "POST", `/meetups/${MEET}/${path}`, body);
      assert.deepEqual([r.status, r.body.message], [503, "We could not save your answer right now. Please try again shortly."], path);
    }
    assert.equal(writes(c), 0);
  });
  it("a changed answer is counted once, as the new one", async () => {
    use({ meet: { visibility: "trip" } });
    assert.deepEqual((await http(BEN, "POST", `/meetups/${MEET}/rsvp`, { status: "declined" })).body.counts, { going: 2, maybe: 0, declined: 1, pending: 0 });
    assert.deepEqual((await http(BEN, "POST", `/meetups/${MEET}/time-options/${OPTION}/vote`, { vote: "no" })).body.votes, { yes: 0, maybe: 0, no: 1, myVote: "no" });
  });
  it("proposed times that cannot be read are 503, not an empty poll, an unknown time or room for a sixth", async () => {
    const c = use({}, { errors: { meetup_time_options: DOWN } });
    assert.equal((await http(CAM, "GET", `/meetups/${MEET}`)).status, 503);
    assert.equal((await http(CAM, "POST", `/meetups/${MEET}/time-options/${OPTION}/vote`, { vote: "yes" })).status, 503);
    assert.equal((await http(CAM, "POST", `/meetups/${MEET}/confirm-time`, { optionId: OPTION })).status, 503);
    assert.equal((await http(CAM, "POST", `/meetups/${MEET}/time-options`, { proposedDate: "2026-10-21" })).status, 503);
    assert.equal(writes(c), 0);
  });
  it("adding a meetup that cannot be read to the plan is 'try again', not 'not found'", async () => {
    const c = use({}, { errors: { meetups: DOWN } });
    assert.equal((await http(BEN, "POST", `/meetups/${MEET}/add-to-trip-plan`, { tripId: TRIP })).status, 503);
    assert.equal(writes(c), 0);
    use();
    assert.equal((await http(BEN, "POST", `/meetups/${NOWHERE}/add-to-trip-plan`, { tripId: TRIP })).status, 404);
  });
  it("only somebody who may open a meetup can copy its title and place into a plan", async () => {
    const add = async (user: string, meet: string, w: World = {}, opts?: FakeDbOptions) => {
      const c = use(w, opts), { status } = await http(user, "POST", `/meetups/${meet}/add-to-trip-plan`, { tripId: TRIP });
      return [status, (c._store.trip_plan_items ?? []).filter((i) => ["Crew dinner", "Coffee"].includes(i.title)).length];
    };
    assert.deepEqual(await add(ORG, PLAIN), [404, 0], "a meetup without a trip, of other people");
    assert.deepEqual(await add(CAM, PLAIN), [201, 1], "control: one's own");
    const uninvited = async (w: World, opts?: FakeDbOptions) => {
      const c = use(w, opts); c._store.meetup_invites = [];
      return (await http(ORG, "POST", `/meetups/${MEET}/add-to-trip-plan`, { tripId: TRIP })).status;
    };
    assert.equal(await uninvited({}), 404);
    assert.equal(await uninvited({ creator: "left" }), 201, "the organizer took it over");
    assert.equal(await uninvited({ meet: { visibility: "trip" } }), 201);
    assert.equal(await uninvited({}, { errors: { meetup_invites: DOWN } }), 503);
  });
  it("the daily brief names only the meetups its reader may open", async () => {
    const titles = async (reader: string | null, w: World = {}) => {
      const c = use(w); c._store.meetup_invites = c._store.meetup_invites!.filter((i) => i.user_id !== ORG);
      return (await fetchBriefData(c, TRIP, reader)).meetups.map((m: any) => m.title);
    };
    assert.deepEqual(await titles(ORG), []);
    assert.deepEqual(await titles(null), []);
    assert.deepEqual(await titles(BEN), ["Crew dinner"]);
    assert.deepEqual(await titles(ORG, { creator: "left" }), ["Crew dinner"]);
    for (const reader of [ORG, null]) assert.deepEqual(await titles(reader, { meet: { visibility: "trip" } }), ["Crew dinner"]);
    assert.deepEqual(Object.keys((await fetchBriefData(use(), TRIP, BEN)).meetups[0]).filter((k) => /creator|visibility|circle/.test(k)), []);
  });
  it("the daily brief refuses instead of saying there are no meetups, and stores nothing", async () => {
    await assert.rejects(fetchBriefData(use({}, { errors: { meetups: DOWN } }), TRIP, BEN), { status: 503, code: "degraded_unavailable" });
    const soon = { meet: { status: "confirmed", starts_at: iso(3) } };
    const brief = async (opts?: FakeDbOptions, meetups = true) => { const c = use(soon, opts); if (!meetups) c._store.meetups = []; const r = await http(BEN, "POST", `/trips/${TRIP}/daily-brief/refresh`, { date: iso(0).slice(0, 10) }); return { r, stored: (c._store.daily_briefs ?? []).length }; };
    const ok = await brief();
    assert.equal(ok.r.status, 200, JSON.stringify(ok.r.body));
    assert.match(JSON.stringify(ok.r.body.brief), /Crew dinner/);
    for (const table of ["meetups", "meetup_invites"]) {
      const down = await brief({ errors: { [table]: DOWN } });
      assert.deepEqual([down.r.status, down.stored], [503, 0], table);
    }
    // The next 24 hours are read apart: only their read of the meetups, then only their read of the invites.
    assert.equal((await brief({ errors: { meetups: { ...DOWN, afterOps: 1 } } })).r.status, 503);
    assert.equal((await brief({}, false)).r.status, 200);
    assert.equal((await brief({ errors: { meetup_invites: DOWN } }, false)).r.status, 503);
  });
});

describe("being in the trip's chat does not open a meetup somebody was not invited to", () => {
  const SOONER = "eeeeeeee-0000-4000-8000-0000000000a1";
  type Ask = (who: string, c: FakeClient) => Promise<{ names: string[]; unread: boolean }>;
  const compass: Ask = async (who, c) => {
    const r = await telegraphGetSharedPlans(sc(c), who, { conversationId: THREAD }) as any;
    return { names: (r.plans ?? []).map((p: any) => p.title), unread: r.reason === "plans_unavailable" && r.degraded === true };
  };
  const coordination: Ask = async (who) => {
    const r = await http(who, "GET", `/threads/${THREAD}/coordination`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const { plan, planKnown, closeout } = r.body.coordination;
    return { names: [plan?.title, closeout?.title].filter(Boolean), unread: planKnown === false };
  };
  const uninvitedBen = (meet: Record<string, unknown>, opts?: FakeDbOptions) => uninvite(use({ meet }, opts), BEN);

  for (const [reader, ask] of [["Compass's shared plans", compass], ["the coordination view", coordination]] as [string, Ask][]) {
    it(`${reader}: named to the invited, the creator and a whole crew; not to somebody uninvited or gone`, async () => {
      const soon = { status: "confirmed", starts_at: iso(24) };
      for (const who of [BEN, CAM]) assert.deepEqual(await ask(who, use({ meet: soon })), { names: ["Crew dinner"], unread: false }, who);
      assert.deepEqual(await ask(BEN, uninvitedBen(soon)), { names: [], unread: false });
      assert.deepEqual(await ask(BEN, uninvitedBen({ ...soon, visibility: "trip" })), { names: ["Crew dinner"], unread: false });
      for (const [, who] of GONE) {
        const c = use({ meet: { ...soon, visibility: "trip" } });
        if (ask === coordination) {
          const denied = await http(who, "GET", "/threads/" + THREAD + "/coordination");
          assert.deepEqual([denied.status, denied.body.coordination], [403, undefined]);
        } else assert.deepEqual((await ask(who, c)).names, []);
      }
    });
    it(`${reader}: what cannot be read is said to be unread, never that there is no plan`, async () => {
      for (const table of ["meetups", "meetup_invites"]) {
        assert.deepEqual(await ask(BEN, use({ meet: { status: "confirmed", starts_at: iso(24) } }, { errors: { [table]: DOWN } })), { names: [], unread: true }, table);
      }
    });
  }

  it("the coordination view: a sooner meetup the person may not open does not take the place of theirs", async () => {
    const c = uninvitedBen({ status: "confirmed", starts_at: iso(30), visibility: "trip" });
    c._store.meetups.push(meetup(SOONER, TRIP, { title: "Surprise", status: "confirmed", starts_at: iso(5) }));
    assert.deepEqual((await coordination(BEN, c)).names, ["Crew dinner"]);
    assert.deepEqual((await coordination(CAM, c)).names, ["Surprise"], "control: its creator is coordinating around it");
  });

  it("the recap: a later meetup the person may not open is passed over; unreadable invites are 'try again'", async () => {
    const recap = async (who: string) => http(who, "GET", `/threads/${THREAD}/recap?availability=1`);
    const c = uninvitedBen({ status: "confirmed", starts_at: iso(-30), ends_at: iso(-28) });
    assert.deepEqual((await recap(BEN)).body, { available: false, planId: null });
    c._store.meetups.push(meetup(SOONER, TRIP, { visibility: "trip", status: "confirmed", starts_at: iso(-60), ends_at: iso(-58) }));
    assert.equal((await recap(BEN)).body.planId, SOONER);
    assert.equal((await recap(CAM)).body.planId, MEET, "control: the latest one, for its creator");
    use({ meet: { status: "confirmed", starts_at: iso(-30), ends_at: iso(-28) } }, { errors: { meetup_invites: DOWN } });
    assert.equal((await recap(BEN)).status, 503);
  });

  it("a reader that did not select what the rule needs opens nothing", async () => {
    const c = use({ meet: { visibility: "trip" } });
    assert.deepEqual((await openMeetups(c, [{ id: MEET, trip_id: TRIP, visibility: "trip" }], BEN))!.map((m) => m.id), [MEET]);
    assert.deepEqual(await openMeetups(c, [{ id: MEET }], CAM), []);
  });
});

describe("a stored daily brief stops naming a meetup that closed to its reader", () => {
  const today = iso(0).slice(0, 10);
  const path = `/trips/${TRIP}/daily-brief`;
  const named = (r: { body: any }) => (r.body.brief.meetupOpportunities as any[]).map((m) => m.title);
  /** Ben was not invited: only his friendship with the creator opens it. */
  const friends = () => { const c = uninvite(use({ meet: { visibility: "friends", starts_at: iso(3) } }), BEN); c._store.user_friendships = [{ user_a: BEN, user_b: CAM }]; return c; };

  it("a friendship that ended during the day: rebuilt without it; unchanged access is still served from the cache", async () => {
    const c = friends();
    assert.deepEqual(named(await http(BEN, "POST", `${path}/refresh`, { date: today })), ["Crew dinner"]);
    const again = await http(BEN, "GET", `${path}?date=${today}`);
    assert.deepEqual([again.body.fromCache, named(again)], [true, ["Crew dinner"]], "control");
    c._store.user_friendships = [];
    const after = await http(BEN, "GET", `${path}?date=${today}`);
    assert.deepEqual([after.status, after.body.fromCache, named(after)], [200, undefined, []]);
  });

  it("when nobody can say who may open it, the stored brief is not served", async () => {
    const c = friends();
    await http(BEN, "POST", `${path}/refresh`, { date: today });
    const down = makeFakeClient(c._store, { errors: { user_friendships: DOWN } });
    _setTestClient(down as never, true); _setTestServiceClient(down as never);
    assert.equal((await http(BEN, "GET", `${path}?date=${today}`)).status, 503);
  });

  it("a brief stored by the server before this rule is rebuilt once", async () => {
    const date = iso(24).slice(0, 10); // a day no other case asks for, so only the stored copy can answer
    const c = uninvite(use(), BEN);
    const privatePlanAccessKey = createHash("sha256").update("plan-visibility-v2||").digest("hex").slice(0, 16);
    c._store.daily_briefs = [{ user_id: BEN, trip_id: TRIP, brief_date: date, brief_json: JSON.stringify({ activeTripId: TRIP, privatePlanAccessKey, suggestions: [], meetupOpportunities: [{ id: MEET, title: "Crew dinner" }] }), generated_at: iso(0) }];
    const r = await http(BEN, "GET", `${path}?date=${date}`);
    assert.deepEqual([r.status, r.body.fromCache, named(r)], [200, undefined, []]);
  });

  it("asks one more table read when every meetup of the trip is for the whole trip", async () => {
    const c = use({ meet: { visibility: "trip", starts_at: iso(3) } });
    await http(BEN, "POST", `${path}/refresh`, { date: today });
    const before = c._observed.selects.length;
    assert.equal((await http(BEN, "GET", `${path}?date=${today}`)).body.fromCache, true);
    const read = c._observed.selects.slice(before).map((x) => x.table);
    assert.equal(read.filter((t) => t === "meetups").length, 2, "when it last changed, and which are closed");
    assert.ok(!read.includes("user_friendships") && !read.includes("circle_memberships"), read.join());
  });
});

describe("creating a meetup for a trip without naming the trip", () => {
  it("is refused with a sentence, and nothing is stored: only its creator could ever open it", async () => {
    const c = use();
    for (const extra of [{}, { inviteeIds: [BEN] }]) {
      const r = await http(CAM, "POST", "/meetups", { title: "Meet here", visibility: "trip", ...extra });
      assert.deepEqual([r.status, r.body.error, r.body.message], [400, "invalid_payload", "Choose the trip this meetup is for, so the people on it can see it."]);
    }
    assert.equal(writes(c), 0);
  });
  it("with the trip it is made, and the crew can open it", async () => {
    use();
    const r = await http(CAM, "POST", "/meetups", { title: "Meet here", visibility: "trip", tripId: TRIP });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal((await http(BEN, "GET", `/meetups/${r.body.id}`)).status, 200);
  });
});

const COH = "99999999-0000-4000-8000-000000000001"; // accepted co-host
const VIE = "99999999-0000-4000-8000-000000000002"; // accepted viewer
const CREW_CHAT = "99999999-0000-4000-8000-0000000000cc";
const NOT_ON_TRIP = [LEF, REM, RET, OUT]; // RET keeps the record only, and is not drawn into new plans

/** What the database does with NULL, which the shared double does not: `<>` never matches it, and it is no id in a list. */
function strictNulls(c: FakeClient): FakeClient {
  const from = c.from;
  c.from = (table) => {
    const q = from(table); const { neq, in: within } = q;
    q.neq = (col: string, val: unknown) => neq(col, val).not(col, "is", null);
    q.in = (col: string, vals: unknown[]) => vals.includes(null)
      ? Promise.resolve({ data: null, error: { code: "22P02", message: "invalid input syntax for type uuid: \"null\"" } }) : within(col, vals);
    return q;
  };
  return c;
}

describe("who may be invited to a trip's meetup is one answer on both invite paths (CB98)", () => {
  const crew = (opts?: FakeDbOptions) => {
    const c = use({}, opts);
    c._store.trip_members.push({ ...member(COH, "accepted"), role: "co_host" }, { ...member(VIE, "accepted"), role: "viewer" });
    c._store.meetup_invites = [];
    return c;
  };
  const everybody = [ORG, BEN, COH, VIE, ...NOT_ON_TRIP];
  const invitedTo = (c: FakeClient, id: string) => c._store.meetup_invites.filter((i) => i.meetup_id === id).map((i) => i.user_id).sort();
  const create = (extra: object) => http(CAM, "POST", "/meetups", { title: "Sunset", visibility: "invitees", ...extra });
  const invites = (id: string, userIds: string[]) => http(CAM, "POST", `/meetups/${id}/invites`, { userIds });

  it("the organizer without a crew row, a co-host and a viewer are invited, and find it; everybody else is named as not invited", async () => {
    for (const path of ["create", "invites"]) {
      const c = crew();
      const r = path === "create" ? await create({ tripId: TRIP, inviteeIds: everybody }) : await invites(MEET, everybody);
      assert.equal(r.status, path === "create" ? 201 : 200, JSON.stringify(r.body));
      const id = path === "create" ? r.body.id : MEET;
      assert.deepEqual(invitedTo(c, id), [ORG, BEN, COH, VIE].sort(), path);
      assert.deepEqual([r.body.ineligible, r.body.ageIneligible], [NOT_ON_TRIP, []], path);
      for (const i of c._store.meetup_invites) Object.assign(i, { status: "pending", invited_at: iso(0) }); // the column defaults
      for (const who of [ORG, COH, VIE]) {
        assert.ok((await listed(who)).includes(id), `${path}: in the list of ${who}`);
        assert.ok((await http(who, "GET", "/me/meetup-invites")).body.invites.some((i: any) => i.meetupId === id), `${path}: in the inbox of ${who}`);
      }
    }
  });

  it("a circle's and a plain meetup say as well whom they left out", async () => {
    const c = crew();
    c._store.circle_memberships = [{ user_id: CAM, other_id: BEN }]; c._store.user_friendships = [{ user_a: ORG, user_b: CAM }];
    for (const [scope, invited] of [[{ circleOwnerId: CAM }, BEN], [{}, ORG]] as const) {
      const r = await create({ ...scope, inviteeIds: [BEN, ORG, OUT, CAM] });
      assert.deepEqual([invitedTo(c, r.body.id), r.body.ineligible, r.body.inviteErrors], [[invited], [BEN, ORG, OUT].filter((id) => id !== invited), []]);
    }
  });

  it("a roster or an age that cannot be read is 'try again' and calls nobody ineligible", async () => {
    /** Readable until the route turns to the meetup itself, so that its earlier gates pass. */
    const lost = (table: string) => {
      const opts: FakeDbOptions = { errors: {} };
      const c = crew(opts); const from = c.from;
      c.from = (t) => { if (t === "meetups") opts.errors![table] = DOWN; return from(t); };
      c._store.message_threads = [{ id: CREW_CHAT, trip_id: TRIP, thread_type: "trip" }];
      return { c, recover: () => { opts.errors = {}; } };
    };
    /** The meetup exists, and nothing posts its card later: the crew must find it in the chat all the same. */
    const cardPosted = (c: FakeClient, id: string, table: string) => {
      const cards = (c._store.messages ?? []).filter((m) => m.subtype === "meetup" && JSON.parse(m.body as string).meetupId === id);
      assert.deepEqual([cards.map((m) => m.thread_id), c._store.meetups.find((m) => m.id === id)?.chat_thread_id], [[CREW_CHAT], CREW_CHAT], table);
    };
    for (const table of ["trips", "trip_members"]) {
      const { c } = lost(table);
      const r = await create({ tripId: TRIP, inviteeIds: [BEN, OUT] });
      assert.deepEqual([r.status, r.body.ineligible, r.body.inviteErrors.length], [201, [], 1], table);
      assert.match(r.body.inviteErrors[0], /no invitation was sent.*try again/i);
      assert.equal(c._store.meetup_invites.length, 0); cardPosted(c, r.body.id, table);
    }
    for (const table of ["profiles", "identity_verifications"]) {
      const { c, recover } = lost(table);
      Object.assign(c._store.meetups[0], { age_limit_enabled: true, min_age: 18 });
      const made = await create({ tripId: TRIP, inviteeIds: [BEN, OUT], ageLimitEnabled: true, minAge: 18 });
      assert.deepEqual([made.status, made.body.ineligible, made.body.ageIneligible, made.body.inviteErrors.length], [201, [OUT], [], 1], table); cardPosted(c, made.body.id, table);
      recover();
      const later = await invites(MEET, [BEN]);
      assert.deepEqual([later.status, later.body.error], [503, "degraded_unavailable"], table);
      assert.equal(c._store.meetup_invites.length, 0);
    }
  });
});

describe("a meetup whose creator deleted their account (CB99)", () => {
  const world = (extra: Record<string, unknown> = {}) => uninvite(strictNulls(use({ creator: "removed", meet: { creator_id: null, ...extra } })), ORG);

  it("stays in the organizer's list, in every filter, and is theirs to manage", async () => {
    const c = world();
    const mine = (await http(ORG, "GET", "/me/meetups")).body.meetups;
    assert.deepEqual(mine.map((m: any) => [m.id, m.creatorId, m.isCreator, m.canManage]), [[MEET, null, false, true]]);
    assert.deepEqual((await http(BEN, "GET", "/me/meetups")).body.meetups.map((m: any) => m.canManage), [false], "control: the crew does not");
    for (const [method, path, body] of MANAGE) {
      const status = (await http(ORG, method, path(MEET), body)).status;
      if (method !== "DELETE") assert.ok(status === 200 || status === 201, `${method} ${path(MEET)}: ${status}`);
      else { assert.equal(status, 200); assert.deepEqual([await listed(ORG), await listed(ORG, "?filter=past")], [[], [MEET]]); c._store.meetups[0].status = "active"; }
    }
  });

  it("does not take the names from the other invitations in the inbox", async () => {
    const c = world();
    for (const i of c._store.meetup_invites) i.status = "pending";
    c._store.meetup_invites.push(invite(PLAIN, BEN, "pending"));
    const inbox = (await http(BEN, "GET", "/me/meetup-invites")).body.invites;
    assert.deepEqual(inbox.map((i: any) => [i.meetupId, i.creator?.handle ?? null]).sort(), [[MEET, null], [PLAIN, "u1"]].sort());
  });
});

describe("a daily brief is out of date only for somebody who may open what changed (CB145)", () => {
  const date = iso(48).slice(0, 10); // a day no other case asks for
  const path = `/trips/${TRIP}/daily-brief`;
  const staleAfter = async (c: FakeClient, change: () => void) => {
    assert.equal((await http(BEN, "POST", `${path}/refresh`, { date })).status, 200);
    const read = async () => { const r = await http(BEN, "GET", `${path}?date=${date}`); assert.equal(r.body.fromCache, true, JSON.stringify(r.body)); return r.body.brief.isStale; };
    assert.equal(await read(), false, "control: nothing changed");
    change();
    return read();
  };
  const changes: [string, (c: FakeClient) => void][] = [
    ["the meetup", (c) => { c._store.meetups[0].updated_at = iso(1); }],
    ["an invite to it", (c) => { c._store.meetup_invites.find((i) => i.meetup_id === MEET && i.user_id === ORG).updated_at = iso(1); }],
  ];
  for (const [what, change] of changes) {
    it(`${what} changes: news for the invited and for a whole crew, not for somebody it is hidden from`, async () => {
      const invited = use(); assert.equal(await staleAfter(invited, () => change(invited)), true);
      const hidden = uninvite(use(), BEN); assert.equal(await staleAfter(hidden, () => change(hidden)), false);
      const whole = uninvite(use({ meet: { visibility: "trip" } }), BEN); assert.equal(await staleAfter(whole, () => change(whole)), true);
    });
  }

  it("asks nothing more about people when every meetup is for the whole trip", async () => {
    const reads = async (visibility: string) => {
      const c = use({ meet: { visibility } });
      await http(BEN, "POST", `${path}/refresh`, { date });
      const before = c._observed.selects.length;
      await http(BEN, "GET", `${path}?date=${date}`);
      return c._observed.selects.slice(before).filter((s) => s.table === "trips" || s.table === "trip_members").length;
    };
    const [whole, invitees] = [await reads("trip"), await reads("invitees")];
    assert.equal(invitees - whole, 4, "two for which meetups are closed, two for which may have moved; none of them for a whole crew");
  });
});

describe("meetups somebody may not open do not crowd theirs out of a chat", () => {
  const plans = (n: number, extra: (i: number) => Record<string, unknown>) =>
    Array.from({ length: n }, (_, i) => meetup(`c1000000-0000-4000-8000-${String(i).padStart(12, "0")}`, TRIP, { title: `P${i}`, status: "confirmed", ...extra(i) }));
  /** Ben may open "Crew dinner" (it is for the whole trip) and none of the `n` in front of it. */
  const behind = (n: number, meet: Record<string, unknown>, hidden: (i: number) => Record<string, unknown>) => {
    const c = use({ meet: { status: "confirmed", visibility: "trip", created_at: iso(-900), ...meet } });
    c._store.meetups.unshift(...plans(n, hidden));
    return c;
  };
  const shared = (c: FakeClient) => telegraphGetSharedPlans(sc(c), BEN, { conversationId: THREAD }) as Promise<any>;
  const coordination = async () => { const r = await http(BEN, "GET", `/threads/${THREAD}/coordination`); assert.equal(r.status, 200); return r.body.coordination; };

  for (const [when, own, sign] of [["to come", 900, 1], ["over", -900, -1]] as const) {
    it(`a plan ${when} behind sixty hidden ones is found by both readers`, async () => {
      const c = behind(60, { starts_at: iso(own) }, (i) => ({ starts_at: iso(sign * (20 + i)) }));
      const view = await coordination();
      assert.deepEqual([view.plan?.title, view.planKnown], ["Crew dinner", true]);
      const r = await shared(c);
      assert.deepEqual([r.plans?.map((p: any) => p.title), r.count, r.morePlans, r.degraded], [["Crew dinner"], 1, undefined, undefined]);
    });
  }

  it("finds a completed recap beyond hidden meetups and respects an explicit choice", async () => {
    const c = behind(60, { starts_at: iso(-900) }, i => ({ starts_at: iso(-20 - i) }));
    const url = `/threads/${THREAD}/recap?availability=1`;
    assert.deepEqual((await http(BEN, "GET", url)).body, { available: true, planId: MEET });
    const hidden = c._store.meetups.find(m => m.id !== MEET)!;
    assert.deepEqual((await http(BEN, "GET", url + "&planId=" + hidden.id)).body, { available: false, planId: null });
  });

  it("never reports no completed plan when the recap search hits its bound", async () => {
    behind(320, { starts_at: iso(-900) }, i => ({ starts_at: iso(-20 - i) }));
    assert.equal((await http(BEN, "GET", `/threads/${THREAD}/recap?availability=1`)).status, 503);
  });

  it("sixty hidden ones and nothing else is 'no plan': all of them were read", async () => {
    const c = behind(60, { visibility: "invitees" }, (i) => ({ starts_at: iso(20 + i) })); uninvite(c, BEN);
    const view = await coordination();
    assert.deepEqual([view.plan, view.planKnown], [null, true]);
    assert.deepEqual(await shared(c), { authorized: true, conversationId: THREAD, plans: [], count: 0 });
  });

  it("past the bound it says that it does not know, and never that there is no plan", async () => {
    const c = behind(320, { starts_at: iso(900) }, (i) => ({ starts_at: iso(20 + i) }));
    const view = await coordination();
    assert.deepEqual([view.plan, view.planKnown], [null, false]);
    assert.deepEqual(await shared(c), { authorized: false, reason: "plans_unavailable", degraded: true });
    c._store.meetups.find((m) => m.id === MEET).starts_at = iso(1);
    const some = await shared(c);
    assert.deepEqual([some.plans.map((p: any) => p.title), some.morePlans, some.degraded], [["Crew dinner"], true, true]);
    assert.match(some.note, /may have more plans/);
  });

  it("the plan still to come is listed before twenty newer ones that are over, and the list says there are more", async () => {
    const c = behind(30, { starts_at: iso(30) }, (i) => ({ visibility: "trip", starts_at: iso(-20 - i), created_at: iso(-1) }));
    const r = await shared(c);
    assert.deepEqual([r.plans[0].title, r.count, r.morePlans, r.degraded], ["Crew dinner", 20, true, undefined]);
    assert.equal((await coordination()).plan.title, "Crew dinner");
  });
});
