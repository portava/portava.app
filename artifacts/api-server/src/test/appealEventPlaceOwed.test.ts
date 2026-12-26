/**
 * What an approved appeal about a PLACE at an event still owes, once people and
 * hosts go on using the event.
 * (services/appeals/eventPlace.ts; resolveAppeal.ts `event_membership`;
 *  routes/events.ts, every door that ends or changes an RSVP;
 *  routes/appeals.ts PATCH /appeals/:id and GET /appeals/restorations/pending)
 *
 * THE DEFECTS. The approval and the list read only whether an RSVP exists.
 *   - A person whose appeal was approved with the RSVP in place, and who withdrew
 *     it later, stood in the list as owed.
 *   - A host can change an answer without removing the person ("going" to "can't
 *     go"). The approval called that the person's own answer, and nothing was owed.
 *
 * WHAT IS PROVEN, through the real routes, so that what one writes is what the
 * other reads: an RSVP that ends after the approval is no debt, whichever door it
 * goes through; one that a host ended before it stays one until the person has a
 * place again; an answer that a host changed before the approval is owed until it
 * is given back or the person answers; the RSVP itself is never written by the
 * approval; and a log that cannot be read is an error, never a shorter list.
 *
 * DOUBLE: helpers/adminModerationDouble.ts, every column checked against the live
 * schema, with an upsert that replaces the row of the same key, as the database does.
 * The clock is the test's, one second further with every request.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/appealEventPlaceOwed.test.ts
 */
import { describe, it, before, after, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { _setTestFetch } from "../lib/push.js";
import { historyOf, type PlaceActivityRow } from "../services/appeals/eventPlace.js";
import appealsRouter from "../routes/appeals.js";
import eventsRouter from "../routes/events.js";
import { installModerationDouble, isListRead, type InstallOptions } from "./helpers/adminModerationDouble.js";
import { installEventManagerRpc } from "./helpers/eventManagerRpc.js";
import { RSVP_ANSWERS } from "./helpers/eventRsvpAnswers.js";
import type { Seed, Row } from "./helpers/schemaStrictSupabase.js";

const ADMIN = "a1111111-1111-4111-8111-1111111100f0", HOST = "a2222222-2222-4222-8222-2222222200f0";
const PERSON = "a3333333-3333-4333-8333-3333333300f0", OTHER = "a4444444-4444-4444-8444-4444444400f0";
const EVENT = "b4444444-4444-4444-8444-4444444400f0", APPEAL = "c9999999-9999-4999-8999-9999999900f0";
const TOKENS = { admin: ADMIN, host: HOST, person: PERSON, other: OTHER };
type Who = keyof typeof TOKENS;
const START = Date.UTC(2026, 9, 2), at = (n: number) => new Date(START + n * 1000).toISOString();
const FAIL = { message: "simulated failure", code: "57014" };

const rsvpOf = (user_id: string, status: string): Row => ({ event_id: EVENT, user_id, status, created_at: at(-60), updated_at: at(-60) });
function world(answer: string | null): Seed {
  const person = (id: string, role = "user") => ({ id, handle: id, username: id, name: id, display_name: id, role, account_status: "active", created_at: at(-90), verified: true, date_of_birth: "1990-01-01" });
  return {
    profiles: [person(ADMIN, "admin"), person(HOST), person(PERSON), person(OTHER)],
    events: [{ id: EVENT, host_id: HOST, title: "Harbour walk", state: "open", visibility: "public", city: "Manila", starts_at: "2030-01-01T00:00:00.000Z", ends_at: null, chat_enabled: false, chat_thread_id: null,
      waitlist_enabled: false, max_attendees: null, going_count: 0, waitlist_count: 0, rsvp_closed: false, verified_only: false, trust_score_min: null, age_min: null, age_max: null, circle_id: null, trip_id: null, featured: false, created_at: at(-80), updated_at: at(-80) }],
    event_rsvps: [rsvpOf(OTHER, "going"), ...(answer ? [rsvpOf(PERSON, answer)] : [])],
    appeals: [{ id: APPEAL, appellant_id: PERSON, target_type: "event_membership", target_id: EVENT, reason: "I did nothing wrong at this event.", state: "under_review", evidence_url: null, moderator_id: null, resolution_note: null, created_at: at(-10), updated_at: at(-10) }],
    event_activity_log: [], event_roles: [], event_cohosts: [], event_attendees: [], event_waitlist: [], event_attendee_states: [], event_invites: [], event_join_requests: [], notifications: [], blocks: [],
    user_account_states: [], feature_flags: [], trust_profiles: [], trust_events: [], admin_access_log: [], moderation_actions: [], trip_members: [], identity_verifications: [], profile_privacy_settings: [], user_friendships: [], user_follows: [], compass_user_preferences: [],
  };
}

let server: http.Server, base = "", s: Seed;
const errors: unknown[][] = [];
function install(answer: string | null, o: InstallOptions = {}): void {
  s = world(answer);
  const { client } = installModerationDouble(s, { tokens: TOKENS, ...o }), { from } = client;
  client.from = (table: string) => {
    const b = from(table);
    if (table === "blocks") b.or = () => b; // nobody is blocked here, so the filter has nothing to find
    if (table === "event_activity_log") { const { insert } = b; b.insert = (row: Row) => insert({ ...row, created_at: new Date().toISOString() }); }
    if (table === "event_rsvps") {
      const { upsert } = b;
      b.upsert = (row: Row) => { s.event_rsvps = s.event_rsvps!.filter((r) => r.event_id !== row.event_id || r.user_id !== row.user_id); return upsert(row); };
    }
    return b;
  };
  installEventManagerRpc(client, HOST);
}

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { req.log = { error: (...a: unknown[]) => errors.push(a), warn() {}, info() {}, debug() {} }; next(); });
  app.use(eventsRouter, appealsRouter);
  server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(async () => { await new Promise<void>((r) => server.close(() => r())); _setTestClient(null, false); _setTestServiceClient(null); });
beforeEach(() => {
  mock.timers.enable({ apis: ["Date"], now: START }); errors.length = 0; _resetRateLimit();
  _setTestFetch((async () => new Response(JSON.stringify({ data: [] }), { status: 200, headers: { "content-type": "application/json" } })) as any);
});
afterEach(() => { mock.timers.reset(); _setTestFetch(null); });

async function send(who: Who, method: string, path: string, body?: object): Promise<{ status: number; body: any }> {
  mock.timers.tick(1000);
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() };
}
async function did(who: Who, method: string, path: string, body?: object): Promise<void> {
  const r = await send(who, method, `/events/${EVENT}${path}`, body);
  assert.equal(r.status, 200, `${method} ${path}: ${JSON.stringify(r.body)}`);
}
const answers = (status: string) => did("person", "POST", "/rsvp", { status });
const hostSets = (status: string, whom = PERSON) => did("host", "PATCH", `/attendees/${whom}/status`, { status });
const approve = () => send("admin", "PATCH", `/appeals/${APPEAL}`, { state: "approved" });
const standing = (): unknown => s.event_rsvps!.find((r) => r.user_id === PERSON)?.status ?? null;
const said = (): unknown => { assert.equal(s.notifications!.length, 1); return s.notifications![0].body; };
/** What the list says is owed, by its reasons. */
async function owed(): Promise<string[]> {
  const r = await send("admin", "GET", "/appeals/restorations/pending");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.pending.map((p: { reason: string }) => p.reason);
}

const KEPT = "Your appeal was approved. You still have your RSVP for this event, and your answer was not changed.";
const BY_HAND = "Your appeal was approved. A moderator still needs to restore this by hand.";
/** Approve, and hold the answer against the RSVP, the notice and the list. */
async function approveKept(): Promise<void> {
  const stood = structuredClone(s.event_rsvps), r = await approve();
  assert.deepEqual([r.status, r.body.reversalAction, r.body.restored, r.body.restorationRequired, said()], [200, "event_membership_already_present", false, undefined, KEPT], JSON.stringify(r.body));
  assert.deepEqual([s.event_rsvps, await owed()], [stood, []]);
}
async function approveOwed(reason: RegExp): Promise<void> {
  const stood = structuredClone(s.event_rsvps), r = await approve();
  assert.deepEqual([r.status, r.body.reversalAction, r.body.restored, said()], [200, "restore_requires_policy", false, BY_HAND], JSON.stringify(r.body));
  assert.match(r.body.restorationRequired, reason);
  assert.deepEqual([s.event_rsvps, await owed()], [stood, [r.body.restorationRequired]], "the list says what the approval said, and the RSVP is as it was");
}

/** Every door that ends an RSVP. */
const WITHDRAWS: Array<[string, () => Promise<void>]> = [
  ["DELETE /rsvp", () => did("person", "DELETE", "/rsvp")],
  ["POST /leave", () => did("person", "POST", "/leave")],
];
const REMOVES: Array<[string, () => Promise<void>]> = [
  ["DELETE /attendees/:userId", () => did("host", "DELETE", `/attendees/${PERSON}`)],
  ["POST /roles, banned", () => did("host", "POST", "/roles", { userId: PERSON, role: "banned" })],
  ["POST /block-user/:userId", () => did("host", "POST", `/block-user/${PERSON}`)],
];
const GONE = /event_rsvps row absent/;

describe("an RSVP that ends after the approval is no debt", () => {
  for (const [door, end] of [...WITHDRAWS, ...REMOVES]) {
    it(`${door}, after an approval that found the RSVP in place`, async () => {
      install("going");
      await approveKept();
      await end();
      assert.equal(standing(), null, "the RSVP is gone");
      assert.deepEqual(await owed(), []);
    });
  }

  for (const [door, end] of REMOVES) {
    it(`CONTROL: ${door}, before the approval, is owed until the person has a place again, and does not come back when they withdraw`, async () => {
      install("going");
      await end();
      await approveOwed(GONE);
      s.event_roles = []; // the ban is lifted, where there was one
      assert.equal((await owed()).length, 1, "which gives the place back to nobody");
      await answers("maybe");
      assert.deepEqual(await owed(), []);
      await did("person", "DELETE", "/rsvp");
      assert.deepEqual([standing(), await owed()], [null, []]);
    });
  }

  it("an RSVP whose end is on no record stays owed: a person looks, rather than nobody", async () => {
    install("going");
    await approveKept();
    s.event_rsvps = s.event_rsvps!.filter((r) => r.user_id !== PERSON);
    assert.equal((await owed()).length, 1);
  });

  it("but one that was gone at the approval stays owed, also when the person had withdrawn it", async () => {
    install("going");
    await did("person", "DELETE", "/rsvp");
    await approveOwed(GONE);
  });

  it("a ban after the approval of somebody without an RSVP ended none, so the debt stays", async () => {
    install(null); // and nothing on record says who ended it
    await approveOwed(GONE);
    await did("host", "POST", `/block-user/${PERSON}`);
    assert.equal((await owed()).length, 1);
  });

  it("an RSVP that is on record after the approval settles it, whatever became of it then", async () => {
    install("going");
    await did("host", "DELETE", `/attendees/${PERSON}`);
    await approveOwed(GONE);
    await hostSets("going");
    s.event_rsvps = s.event_rsvps!.filter((r) => r.user_id !== PERSON); // an end that is on no record
    assert.deepEqual(await owed(), []);
  });

  it("somebody else who withdraws, or is removed, settles nothing", async () => {
    install("going");
    await did("host", "DELETE", `/attendees/${PERSON}`);
    await approveOwed(GONE);
    await did("other", "DELETE", "/rsvp");
    await did("other", "POST", "/rsvp", { status: "going" });
    await did("host", "DELETE", `/attendees/${OTHER}`);
    assert.equal((await owed()).length, 1);
  });
});

describe("an answer that a host changed before the approval", () => {
  const changed = (from: string, to: string) => new RegExp(`a host or moderator of the event changed the person's answer from '${from}' to '${to}'`);

  for (const from of RSVP_ANSWERS) for (const to of RSVP_ANSWERS) {
    const owes = to !== "going" && to !== from;
    it(`'${from}' to '${to}': ${owes ? "owed, and the RSVP is not touched" : "nothing is missing"}`, async () => {
      install(from);
      await hostSets(to);
      await (owes ? approveOwed(changed(from, to)) : approveKept());
      assert.equal(standing(), to);
    });
  }

  const SETTLES: Array<[string, () => Promise<void>, string | null]> = [
    ["the person answers", () => answers("interested"), "interested"],
    ["the person gives that same answer themselves", () => answers("cant_go"), "cant_go"],
    ["a host gives the old answer back", () => hostSets("maybe"), "maybe"],
    ["a host sets it to going", () => hostSets("going"), "going"],
    ["the person withdraws", () => did("person", "DELETE", "/rsvp"), null],
  ];
  for (const [what, act, stands] of SETTLES) {
    it(`is settled when ${what}`, async () => {
      install("maybe");
      await hostSets("cant_go");
      await approveOwed(changed("maybe", "cant_go"));
      await act();
      assert.deepEqual([standing(), await owed()], [stands, []]);
    });
  }

  const KEEPS: Array<[string, () => Promise<void>, RegExp]> = [
    ["sets the same answer once more", () => hostSets("cant_go"), changed("maybe", "cant_go")],
    ["sets yet another answer", () => hostSets("interested"), changed("maybe", "interested")],
    ["removes the person altogether", () => did("host", "DELETE", `/attendees/${PERSON}`), GONE],
  ];
  for (const [what, act, reason] of KEEPS) {
    it(`stays owed when a host ${what}`, async () => {
      install("maybe");
      await hostSets("cant_go");
      await approveOwed(changed("maybe", "cant_go"));
      await act();
      const [now, ...more] = await owed();
      assert.match(now, reason);
      assert.equal(more.length, 0);
    });
  }

  it("is no debt of this appeal when it was made after the approval", async () => {
    install("going");
    await approveKept();
    await hostSets("cant_go");
    assert.deepEqual([standing(), await owed()], ["cant_go", []]);
  });

  it("is no debt when the person had answered again before the approval", async () => {
    install("going");
    await hostSets("cant_go");
    await answers("maybe");
    await approveKept();
    await hostSets("interested");
    assert.deepEqual(await owed(), [], "and a change after it does not bring the old one back");
  });

  it("is no debt when a host had only put somebody on the event who had not answered", async () => {
    install(null);
    await hostSets("maybe");
    await approveKept();
    await did("host", "DELETE", `/attendees/${PERSON}`);
    assert.deepEqual(await owed(), []);
  });

  it("is owed when the person was removed first and put back with less", async () => {
    install("going");
    await did("host", "DELETE", `/attendees/${PERSON}`);
    await approveOwed(GONE);
    await hostSets("maybe");
    assert.match((await owed())[0] ?? "", changed("going", "maybe"));
    await hostSets("going");
    assert.deepEqual(await owed(), []);
  });

  it("is no debt when a host had given more by the time of the approval, and takes it away only later", async () => {
    install("maybe");
    await hostSets("going");
    await approveKept();
    await hostSets("cant_go");
    assert.deepEqual(await owed(), []);
  });

  it("counts for the event it was made at, and for no other event of the same person", async () => {
    install("going");
    const second = "b5555555-5555-4555-8555-5555555500f0";
    s.events!.push({ ...s.events![0], id: second });
    s.event_rsvps!.push({ ...rsvpOf(PERSON, "cant_go"), event_id: second });
    s.appeals!.push({ ...s.appeals![0], id: "c8888888-8888-4888-8888-8888888800f0", target_id: second, state: "approved", updated_at: at(1) });
    await hostSets("cant_go");
    await approveOwed(changed("going", "cant_go"));
  });

  it("does not count for anybody else on the event", async () => {
    install("cant_go");
    await hostSets("cant_go", OTHER);
    await approveKept();
  });
});

describe("the record that this rests on", () => {
  const log = () => s.event_activity_log!.map((r) => [r.action, r.actor_id, r.metadata]);

  it("names the person and the answer that ended or was replaced", async () => {
    install("maybe");
    await hostSets("cant_go");
    await did("host", "DELETE", `/attendees/${PERSON}`);
    await answers("interested");
    await did("host", "POST", "/roles", { userId: PERSON, role: "banned" });
    await did("host", "POST", `/block-user/${PERSON}`);
    assert.deepEqual(log(), [
      ["attendee_status_updated", HOST, { targetUserId: PERSON, newStatus: "cant_go", previousStatus: "maybe" }],
      ["attendee_removed", HOST, { targetUserId: PERSON, previousStatus: "cant_go" }],
      ["user_blocked", HOST, { targetUserId: PERSON, previousStatus: "interested" }],
      ["user_blocked", HOST, { targetUserId: PERSON, previousStatus: null }],
    ]);
  });

  it("holds one entry for one withdrawal, also when the withdrawal arrives twice at once", async () => {
    let first = true;
    install(null, { overrides: { event_rsvps: (calls) => (first && calls.some(([m, a]) => m === "eq" && a[1] === PERSON) && calls.some(([m]) => m === "maybeSingle") ? ((first = false), { data: { status: "going" }, error: null }) : null) } });
    await did("person", "DELETE", "/rsvp"); // it read the RSVP before the other one ended it
    assert.deepEqual([first, log()], [false, []]);
    s.event_rsvps!.push(rsvpOf(PERSON, "going"));
    await did("person", "DELETE", "/rsvp");
    assert.deepEqual(log(), [["left", PERSON, {}]]);
  });

  for (const [failures, entries, reports] of [[1, 1, 0], [2, 0, 1]]) {
    it(`is written at the second attempt, or reported: ${failures} failed`, async () => {
      let left = failures;
      install("going", { overrides: { event_activity_log: (calls) => (calls.some(([m]) => m === "insert") && left-- > 0 ? { data: null, error: FAIL } : null) } });
      await hostSets("cant_go");
      assert.deepEqual([standing(), log().length], ["cant_go", entries], "the change stands either way");
      assert.equal(errors.filter(([, text]) => /activity log misses/.test(String(text))).length, reports);
    });
  }

  it("says nothing of the old answer when it could not be read, and the change is owed all the same", async () => {
    let fail = true;
    install("going", { overrides: { event_rsvps: (calls) => (fail && calls.some(([m]) => m === "maybeSingle") ? { data: null, error: FAIL } : null) } });
    await hostSets("cant_go");
    fail = false;
    assert.deepEqual(log(), [["attendee_status_updated", HOST, { targetUserId: PERSON, newStatus: "cant_go" }]]);
    await approveOwed(/changed the person's answer to 'cant_go'/);
  });

  it("holds the appeal when it cannot be read, and fails the list, which is never shorter", async () => {
    let fail = true;
    install("going", { overrides: { event_activity_log: (calls) => (fail && isListRead(calls) ? { data: null, error: FAIL } : null) } });
    await hostSets("cant_go");
    const held = await approve();
    assert.deepEqual([held.status, held.body.error, s.appeals![0].state, s.notifications], [422, "reversal_failed", "under_review", []]);
    fail = false;
    await approveOwed(/changed the person's answer/);
    fail = true;
    const list = await send("admin", "GET", "/appeals/restorations/pending");
    assert.deepEqual([list.status, list.body.error, list.body.pending], [500, "db_error", undefined]);
  });
});

describe("historyOf, where the routes cannot lead", () => {
  const step = (n: number, action: string, metadata: object, actor_id = HOST): PlaceActivityRow => ({ actor_id, action, metadata, created_at: at(n) });
  const set = (n: number, previousStatus: string | null | undefined, newStatus: string, over: { by?: string; whom?: string } = {}) =>
    step(n, "attendee_status_updated", { targetUserId: over.whom ?? PERSON, newStatus, ...(previousStatus === undefined ? {} : { previousStatus }) }, over.by);
  const place = (status: string | null, answered: number, ...activity: PlaceActivityRow[]) => ({ person: PERSON, rsvp: status ? { status, updated_at: at(answered) } : null, activity });

  it("a co-host who changes their own answer through the host's door has answered", () => {
    assert.deepEqual(historyOf(place("maybe", 5, set(5, "going", "maybe", { by: PERSON }))), { now: "maybe", own: "maybe", left: undefined, stoodSince: false });
  });

  it("somebody else who left is not the person", () => {
    assert.deepEqual(historyOf(place(null, 0, step(9, "left", {}, OTHER), step(5, "attendee_removed", { targetUserId: PERSON, previousStatus: "going" })), at(7)), { now: null, own: "going", left: null, stoodSince: false });
  });

  it("an id that an older entry wrote in capitals is the same person", () => {
    assert.deepEqual(historyOf(place("maybe", 5, set(5, "going", "maybe", { whom: PERSON.toUpperCase() }))), { now: "maybe", own: "going", left: "maybe", stoodSince: false });
  });

  it("an entry from before the old answer was recorded is followed back as far as the record goes", () => {
    assert.deepEqual(historyOf(place("maybe", 9, set(9, undefined, "maybe"), set(5, "going", "cant_go"))), { now: "maybe", own: "going", left: "maybe", stoodSince: false });
  });
});
