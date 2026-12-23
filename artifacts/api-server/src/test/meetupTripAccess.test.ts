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
import express from "express";
import type { SupabaseClient } from "@supabase/supabase-js";

import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { readMeetupTripPeople } from "../lib/meetupTripAccess.js";
import { invalidateFlagsCache } from "../compass/flags.js";
import { runSense } from "../compass/CompassSenseEngine.js";
import { resolveNeedsAction } from "../domain/telegraph/policies/needsAction.js";
import { resolveSharedMeetups } from "../services/telegraph/sharedContext.js";
import { readTelegraphRelationship } from "../services/telegraph/telegraphRelationship.js";
import { shareableFor } from "../services/telegraph/shareables.js";
import { coalescingClient } from "../services/telegraph/coalescedReads.js";
import meetupsRouter from "../routes/meetups.js";
import { fetchBriefData } from "../routes/dailyBrief.js";
import requestsRouter from "../routes/requests.js";
import messagingRouter from "../routes/messaging.js";
import telegraphMemoryRouter from "../routes/telegraphMemory.js";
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
  for (const r of [meetupsRouter, requestsRouter, messagingRouter, telegraphMemoryRouter]) all.use(r);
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
    for (const [, who] of GONE) assert.equal((await http(who, "GET", `/threads/${THREAD}/recap`)).body.recap, null);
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
});
