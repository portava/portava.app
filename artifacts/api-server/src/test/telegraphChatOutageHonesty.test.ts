/**
 * `routes/telegraphChat.ts`: six reads that discarded their error, and one of
 * them was a FAIL-OPEN on the end-to-end-encryption invariant.
 *
 * ── THE ONE THAT MATTERS ────────────────────────────────────────────────────
 * The start-poll handler refuses to post into an E2EE thread, because a poll
 * body is JSON plaintext and the route has no encryption path. The refusal read
 * the flag like this:
 *
 *     const { data: threadMeta } = await client
 *       .from("message_threads").select("is_e2ee")...
 *     if ((threadMeta as any)?.is_e2ee === true) { refuse }
 *
 * supabase-js RESOLVES on a database error — it does not throw. So an
 * unreadable `message_threads` yields `{ data: null, error: <err> }`, the
 * discarded error is invisible, `null?.is_e2ee === true` is `false`, and the
 * plaintext poll body is written into a thread that may be end-to-end
 * encrypted. The gate that exists to prevent exactly that outcome opened.
 *
 * This is not an open design question. `routes/messaging.ts` makes the IDENTICAL
 * decision on the media path and binds the error, and its comment states the
 * reasoning in the same terms: an unreadable flag "read as `is_e2ee: false` and
 * let a plaintext media message through the one gate that exists to stop it".
 * Two files, one decision, two answers. This file settles it the way the
 * already-correct one does.
 *
 * ── THE OTHER FIVE ──────────────────────────────────────────────────────────
 * Same class, the shape §17.8/§18 closed twelve times elsewhere: an outage
 * became a confident statement about the world.
 *
 *   - `GET .../telegraph/suggestions` answered `{ suggestions: [] }` — "you have
 *     none" — from a read that never happened.
 *   - add-to-plan, create-meetup and start-poll each answered `not_found`
 *     — "no such suggestion" — from a read that never happened.
 *   - dismiss skipped its preference event silently; it is now logged at error.
 *     It is deliberately NOT refused: that event is best-effort by construction
 *     (the insert below it warns rather than failing), so turning a cosmetic
 *     outage into a failed dismiss would be a worse answer than the defect. It
 *     has no case here because the harness cannot fail one operation on a table
 *     without failing the UPDATE beside it, and a case that cannot isolate its
 *     subject asserts nothing.
 *
 * ── POSTURE, AND WHY EVERY CASE IS PAIRED ───────────────────────────────────
 * Routes bind the error, log it, and answer `degraded_unavailable` — this
 * codebase's code for "the check was NOT PERFORMED", and the only code marked
 * retryable in `lib/http.ts` RETRYABLE_CODES.
 *
 * A file that only asserted "an outage is not a 200" would pass against a route
 * that had been deleted, or one that refuses everything. So each outage case is
 * paired with CONTROLs on a healthy tree: the real suggestions arrive, a
 * genuinely absent suggestion still answers `not_found` (the refusal was
 * narrowed, not replaced), and a genuinely E2EE thread still answers
 * `e2ee_thread`.
 *
 * The E2EE outage case asserts on the STORE, not only the status: no `messages`
 * row may be inserted. A 503 with the plaintext already written would satisfy a
 * status assertion and violate the invariant.
 *
 * Run: node --import tsx/esm --test src/test/telegraphChatOutageHonesty.test.ts
 */
import { describe, it, before, after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { _setTestClient } from "../lib/http.js"; import { _setTestServiceClient } from "../lib/supabase.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import telegraphChatRouter, { pollMessageId } from "../routes/telegraphChat.js";
import {
  makeFakeClient,
  startRouter,
  resetFakeIds,
  call,
  type FakeClient,
  type RouterHarness,
} from "./telegraphCertificationHarness.js";

const A = "aaaaaaaa-0000-4000-8000-000000000001";
const THREAD = "00000000-0000-4000-8000-00000000000e";
const E2EE_THREAD = "00000000-0000-4000-8000-00000000001e";
const SUG = "55555555-0000-4000-8000-000000000005";
const GONE = "99999999-0000-4000-8000-000000000009";
const TRIP = "33333333-0000-4000-8000-000000000003";

const down = (t: string) => ({ message: `permission denied for relation ${t}`, code: "42501" });

function store(over: Partial<Record<string, any[]>> = {}): Record<string, any[]> {
  return {
    feature_flags: [],
    blocks: [],
    profiles: [{ id: A, handle: "a", name: "Ana", account_status: null }],
    profile_privacy_settings: [],
    trips: [{ id: TRIP, title: "Lisbon", destination_city: "Lisbon", created_by: A }],
    trip_members: [{ trip_id: TRIP, user_id: A, status: "accepted", role: "owner" }],
    message_threads: [
      { id: THREAD, thread_type: "trip", trip_id: TRIP, circle_owner_id: null,
        title: "Lisbon", status: "active", is_e2ee: false },
      { id: E2EE_THREAD, thread_type: "direct", trip_id: null, circle_owner_id: null,
        title: null, status: "active", is_e2ee: true },
    ],
    message_thread_members: [
      { thread_id: THREAD, user_id: A, role: "owner", left_at: null },
      { thread_id: E2EE_THREAD, user_id: A, role: "member", left_at: null },
    ],
    messages: [],
    telegraph_chat_suggestions: [
      { id: SUG, user_id: A, thread_id: THREAD, status: "shown",
        intent_type: "food", title: "Tapas near the hotel", reason: "you asked about dinner",
        category: "food", action_type: "add_to_plan",
        location_context: "Baixa", time_context: "tonight",
        trip_id: TRIP, circle_id: null,
        created_at: "2026-01-01T00:00:00.000Z",
        expires_at: "2099-01-01T00:00:00.000Z" },
    ],
    telegraph_preference_events: [],
    ...over,
  };
}

function use(state: Record<string, any[]>, opts?: Parameters<typeof makeFakeClient>[1]): FakeClient {
  _resetRateLimit();
  const c = makeFakeClient(state, opts);
  _setTestClient(c, true);
  return c;
}

let harness: RouterHarness;
before(async () => { harness = await startRouter(telegraphChatRouter); });
after(async () => { await harness.close(); });
beforeEach(() => { resetFakeIds(); _resetRateLimit(); });

const SUGGESTIONS = `/threads/${THREAD}/telegraph/suggestions`;

describe("the E2EE gate on start-poll cannot be opened by an outage", () => {
  it("CONTROL — a non-E2EE thread accepts the poll, and a message row is written", async () => {
    const c = use(store());
    const r = await call(harness.base, "POST", `${SUGGESTIONS}/${SUG}/start-poll`, A,
      { options: ["Morning", "Evening"] });
    assert.notEqual(r.body?.error, "e2ee_thread", "a plain thread must not be refused as encrypted");
    assert.notEqual(r.body?.error, "degraded_unavailable", "a healthy tree must not report degradation");
    assert.equal(
      c._observed.inserts.filter((i) => i.table === "messages").length, 1,
      "the healthy path must actually post the poll — otherwise the outage case proves nothing",
    );
  });

  it("CONTROL — a genuinely E2EE thread is refused, and nothing is written", async () => {
    const c = use(store());
    const r = await call(harness.base, "POST",
      `/threads/${E2EE_THREAD}/telegraph/suggestions/${SUG}/start-poll`, A,
      { options: ["Morning", "Evening"] });
    assert.equal(r.body?.error, "e2ee_thread");
    assert.equal(r.status, 422);
    assert.equal(c._observed.inserts.filter((i) => i.table === "messages").length, 0);
  });

  it("an unreadable `message_threads` REFUSES, and writes no plaintext", async () => {
    const c = use(store(), { errors: { message_threads: down("message_threads") } });
    const r = await call(harness.base, "POST", `${SUGGESTIONS}/${SUG}/start-poll`, A,
      { options: ["Morning", "Evening"] });
    assert.equal(r.body?.error, "degraded_unavailable",
      "an unreadable is_e2ee flag must not be read as `false`");
    assert.equal(r.status, 503);
    assert.equal(
      c._observed.inserts.filter((i) => i.table === "messages").length, 0,
      "THE INVARIANT: no plaintext poll body may reach a thread whose E2EE flag could not be read",
    );
  });
});

describe("an unreadable suggestions table is not an empty suggestions list", () => {
  it("CONTROL — the real suggestion arrives on a healthy tree", async () => {
    use(store());
    const r = await call(harness.base, "GET", SUGGESTIONS, A);
    assert.equal(r.status, 200);
    assert.equal(r.body.suggestions.length, 1);
    assert.equal(r.body.suggestions[0].title, "Tapas near the hotel");
  });

  it("CONTROL — a user with no suggestions gets an empty list, not a refusal", async () => {
    use(store({ telegraph_chat_suggestions: [] }));
    const r = await call(harness.base, "GET", SUGGESTIONS, A);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.suggestions, [],
      "a genuine absence must still read as absence — the refusal is for outages only");
  });

  it("an outage REFUSES rather than answering that there are none", async () => {
    use(store(), { errors: { telegraph_chat_suggestions: down("telegraph_chat_suggestions") } });
    const r = await call(harness.base, "GET", SUGGESTIONS, A);
    assert.equal(r.body?.error, "degraded_unavailable");
    assert.equal(r.status, 503);
  });
});

/**
 * §20.7, executed. Three sites in this tree answered `forbidden` — "You are not
 * an active member of this thread", "You are not an accepted member of that
 * trip" — from a membership read whose error was discarded. That is SAFE, so it
 * is not the T344/T363 defect and it did not count against those rows. It is
 * still false: the server does not know whether the caller is a member, and it
 * told them, by name, that they are not.
 *
 * Two properties are asserted together, and neither is sufficient alone. A
 * suite that only asserted "an outage is not a 200" would pass against a route
 * that refuses everybody, so each case is PAIRED with a control proving a
 * genuine non-member is still refused 403 with the same words. And the refusal
 * must not be `forbidden`: a 403 tells the client the answer is settled and
 * there is nothing to retry.
 */
describe("an unreadable membership is not a non-membership — the thread gate", () => {
  it("CONTROL — a genuine non-member is still refused 403, by name", async () => {
    use(store({ message_thread_members: [] }));
    const r = await call(harness.base, "GET", SUGGESTIONS, A);
    assert.equal(r.status, 403);
    assert.equal(r.body?.error, "forbidden");
  });

  it("CONTROL — a member who LEFT is still refused 403", async () => {
    use(store({
      message_thread_members: [
        { thread_id: THREAD, user_id: A, role: "owner", left_at: "2026-01-01T00:00:00.000Z" },
      ],
    }));
    assert.equal((await call(harness.base, "GET", SUGGESTIONS, A)).status, 403);
  });

  it("an unreadable `message_thread_members` REFUSES, and does not say they are not a member", async () => {
    use(store(), { errors: { message_thread_members: down("message_thread_members") } });
    const r = await call(harness.base, "GET", SUGGESTIONS, A);
    assert.equal(
      r.body?.error,
      "degraded_unavailable",
      "a membership read that never happened cannot state that the caller is not a member",
    );
    assert.equal(r.status, 503);
    assert.equal(
      String(r.body?.message ?? "").includes("not an active member"),
      false,
      "the outage still told the caller they are not a member of their own conversation",
    );
  });

  it("every handler behind this gate refuses the same way, not just the first", async () => {
    // `verifyThreadMember` is called from five handlers. A fix applied at one
    // call site and not the helper would pass a single-route case.
    for (const [method, path, body] of [
      ["GET", SUGGESTIONS, undefined],
      ["POST", `${SUGGESTIONS}/${SUG}/add-to-plan`, { tripId: TRIP, title: "Tapas near the hotel" }],
      ["POST", `${SUGGESTIONS}/${SUG}/create-meetup`, {}],
      ["POST", `${SUGGESTIONS}/${SUG}/start-poll`, { options: ["Morning", "Evening"] }],
    ] as const) {
      use(store(), { errors: { message_thread_members: down("message_thread_members") } });
      const r = await call(harness.base, method as any, path, A, body as any);
      assert.equal(r.body?.error, "degraded_unavailable", `${method} ${path} still claimed non-membership`);
    }
  });
});

describe("an unreadable membership is not a non-membership — the trip gate", () => {
  const ADD = `${SUGGESTIONS}/${SUG}/add-to-plan`;
  const BODY = { tripId: TRIP, title: "Tapas near the hotel" };

  it("CONTROL — somebody genuinely not on the trip is still refused 403", async () => {
    use(store({ trip_members: [] }));
    const r = await call(harness.base, "POST", ADD, A, BODY);
    assert.equal(r.status, 403);
    assert.equal(r.body?.error, "forbidden");
  });

  it("an unreadable `trip_members` REFUSES rather than denying trip membership", async () => {
    use(store(), { errors: { trip_members: down("trip_members") } });
    const r = await call(harness.base, "POST", ADD, A, BODY);
    assert.equal(r.body?.error, "degraded_unavailable");
    assert.equal(r.status, 503);
    assert.equal(
      String(r.body?.message ?? "").includes("not an accepted member"),
      false,
    );
  });
});

// Each handler validates its own body before it reads the suggestion, so the
// body has to be VALID for that route or the case never reaches the read it is
// about — it would assert `invalid_payload` and prove nothing. Measured: with a
// poll body on add-to-plan, both of its cases reported `invalid_payload`.
const BODIES: Record<string, any> = {
  "add-to-plan": { tripId: TRIP, title: "Tapas near the hotel" },
  "create-meetup": {},
  "start-poll": { options: ["Morning", "Evening"] },
};

for (const [path, label] of [
  ["add-to-plan", "add-to-plan"],
  ["create-meetup", "create-meetup"],
  ["start-poll", "start-poll"],
] as const) {
  describe(`an unreadable suggestion is not a missing suggestion — ${label}`, () => {
    it("CONTROL — a suggestion that genuinely does not exist still answers not_found", async () => {
      use(store());
      const r = await call(harness.base, "POST", `${SUGGESTIONS}/${GONE}/${path}`, A, BODIES[path]);
      assert.equal(r.body?.error, "not_found",
        "the narrowed refusal must not swallow the real not_found");
      assert.equal(r.status, 404);
    });

    it("an outage REFUSES rather than reporting the suggestion as nonexistent", async () => {
      use(store(), { errors: { telegraph_chat_suggestions: down("telegraph_chat_suggestions") } });
      const r = await call(harness.base, "POST", `${SUGGESTIONS}/${SUG}/${path}`, A, BODIES[path]);
      assert.equal(r.body?.error, "degraded_unavailable",
        `${label}: a read that never happened cannot say the suggestion does not exist`);
      assert.equal(r.status, 503);
    });
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// THE THREE WRITE LIMBS, ported from the unmerged PR #460.
//
// The six cases above are all READS. The same handler file had three places
// where the result of a WRITE was discarded, and `check:silent-supabase-writes`
// cannot see them: it models a dead `catch`, and `check:unissued-supabase-writes`
// models a write that is never awaited. These are awaited, resolve, and have
// their outcome thrown away — so nothing in the tree guards this class, and
// `routes/telegraphChat.ts` is absent from SILENT_SUPABASE_WRITES_BASELINE.json.
//
// The dismiss case the header above says the harness could not express is here
// now: `InjectedError.ops` fails ONE operation on a table while the others
// still work, which is what lets each case isolate its subject.
// ─────────────────────────────────────────────────────────────────────────────

/** A message whose intent `services/telegraphIntent.ts` detects at 0.85. */
const INTENT_MSG = "let's meet up tomorrow";
const WITH_MSG = `${SUGGESTIONS}?message=${encodeURIComponent(INTENT_MSG)}`;
const SENT = "77777777-0000-4000-8000-000000000008";
const sent = () => [{ id: SENT, thread_id: THREAD, sender_id: A, msg_type: "text", body: INTENT_MSG, created_at: new Date().toISOString(), deleted_at: null }];

describe("a suggestion INSERT that failed is not an empty suggestions list", () => {
  it("CONTROL — on a healthy tree the cards are actually inserted", async () => {
    const c = use(store({ telegraph_chat_suggestions: [], messages: sent() }));
    const r = await call(harness.base, "POST", SUGGESTIONS, A, { messageId: SENT });
    assert.equal(r.status, 200);
    assert.ok(
      c._observed.inserts.filter((i) => i.table === "telegraph_chat_suggestions").length >= 1,
      "the fixture must REACH the insert, or the outage case below proves nothing",
    );
  });

  it("an INSERT outage REFUSES rather than answering that there are none", async () => {
    const c = use(store({ telegraph_chat_suggestions: [], messages: sent() }), {
      errors: { telegraph_chat_suggestions: { ...down("telegraph_chat_suggestions"), ops: ["insert"] } },
    });
    const r = await call(harness.base, "POST", SUGGESTIONS, A, { messageId: SENT });
    assert.equal(r.body?.error, "degraded_unavailable",
      "cards the handler had just decided to show cannot come back as `you have none`");
    assert.equal(r.status, 503);
    assert.equal(
      c._observed.inserts.filter((i) => i.table === "telegraph_chat_suggestions").length, 1,
      "the insert must have been ATTEMPTED — a case that refused before reaching it tests nothing",
    );
  });

  it("text in the web address of an older app creates nothing and only stored cards come back (D43-4)", async () => {
    for (const [stored, shown] of [[[], 0], [undefined, 1]] as const) {
      const c = use(store(stored ? { telegraph_chat_suggestions: [...stored] } : {}));
      const r = await call(harness.base, "GET", WITH_MSG, A);
      assert.equal(r.status, 200);
      assert.equal(r.body.suggestions.length, shown);
      assert.equal(c._observed.inserts.length, 0);
    }
  });

  it("the SELECT still works in that case — the failure is isolated to the insert", async () => {
    use(store(), {
      errors: { telegraph_chat_suggestions: { ...down("telegraph_chat_suggestions"), ops: ["insert"] } },
    });
    const r = await call(harness.base, "GET", SUGGESTIONS, A);
    assert.equal(r.status, 200, "a read-only request must be unaffected by an insert-only outage");
    assert.equal(r.body.suggestions.length, 1);
  });
});

describe("dismissing a suggestion that is not there is not a success", () => {
  it("CONTROL — dismissing a real suggestion still answers ok and writes the update", async () => {
    const c = use(store());
    const r = await call(harness.base, "POST", `${SUGGESTIONS}/${SUG}/dismiss`, A);
    assert.equal(r.status, 200);
    assert.equal(r.body?.ok, true);
    assert.equal(
      c._observed.updates.filter((u) => u.table === "telegraph_chat_suggestions").length, 1,
      "the healthy path must actually dismiss",
    );
  });

  it("a suggestion that does not exist answers not_found, and writes nothing", async () => {
    const c = use(store());
    const r = await call(harness.base, "POST", `${SUGGESTIONS}/${GONE}/dismiss`, A);
    assert.equal(r.body?.error, "not_found",
      "a zero-row UPDATE is not an error in PostgREST, so {ok:true} here was a confident lie");
    assert.equal(r.status, 404);
    assert.equal(
      c._observed.updates.filter((u) => u.table === "telegraph_chat_suggestions").length, 0,
    );
  });

  it("an unreadable suggestion is NOT reported as a missing one — the dismiss proceeds", async () => {
    const c = use(store(), {
      errors: { telegraph_chat_suggestions: { ...down("telegraph_chat_suggestions"), ops: ["select"] } },
    });
    const r = await call(harness.base, "POST", `${SUGGESTIONS}/${SUG}/dismiss`, A);
    assert.notEqual(r.body?.error, "not_found",
      "THE POINT of binding that read's error was to stop an outage reading as absence; the new 404 must not undo it");
    assert.equal(r.status, 200);
    assert.equal(
      c._observed.updates.filter((u) => u.table === "telegraph_chat_suggestions").length, 1,
      "the dismiss itself is not best-effort and must still be attempted",
    );
  });
});

describe("a card that could not be retired says so", () => {
  it("a repeated dismissal acknowledges the original receipt without a second preference", async () => {
    const db = use(store());
    for (let n=0; n<2; n++) {
      const r = await call(harness.base,"POST",SUGGESTIONS+"/"+SUG+"/dismiss",A);
      assert.equal(r.status,200);
      assert.equal(r.body.suggestionId,SUG);
    }
    assert.equal(db._observed.inserts.filter(row=>row.table==="user_preference_events").length,1);
  });
  it("dismiss cannot replace an already acted receipt", async () => {
    const state = store();
    state.telegraph_chat_suggestions![0].status = "acted";
    const db = use(state);
    const r = await call(harness.base,"POST",SUGGESTIONS+"/"+SUG+"/dismiss",A);
    assert.equal(r.status,404);
    assert.equal(db._store.telegraph_chat_suggestions![0].status,"acted");
    assert.equal(db._observed.inserts.length,0);
  });
  it("CONTROL — on a healthy tree add-to-plan reports suggestionRetired true", async () => {
    use(store({ trip_plan_items: [] }));
    const r = await call(harness.base, "POST", `${SUGGESTIONS}/${SUG}/add-to-plan`, A,
      { tripId: TRIP, title: "Tapas near the hotel" });
    assert.equal(r.status, 200);
    assert.equal(r.body?.suggestionRetired, true);
  });

  it("a failed retirement stays 200 but reports suggestionRetired false", async () => {
    const c = use(store({ trip_plan_items: [] }), {
      errors: { telegraph_chat_suggestions: { ...down("telegraph_chat_suggestions"), ops: ["update"] } },
    });
    const r = await call(harness.base, "POST", `${SUGGESTIONS}/${SUG}/add-to-plan`, A,
      { tripId: TRIP, title: "Tapas near the hotel" });
    assert.equal(r.status, 200,
      "the plan item is already committed: a 500 here would make a retrying client add it twice");
    assert.equal(r.body?.suggestionRetired, false,
      "an un-retired card stays on screen offering to do what has already been done");
    assert.equal(
      c._observed.inserts.filter((i) => i.table === "trip_plan_items").length, 1,
      "the primary write must still have landed — that is why this is not a refusal",
    );
  });
});

describe("Telegraph preferences and previously issued suggestions", () => {
  const path = "/me/telegraph-chat-settings";
  const settings = { show_telegraph_dm: false, show_telegraph_trip: true, show_telegraph_circle: false };
  const profile = { id: A, ...settings, name: "private name" };
  it("returns only the current user's exact settings after a one-field change", async () => {
    const db = use(store({profiles: [{...profile}]}));
    const r = await call(harness.base, "PATCH", path, A, {show_telegraph_trip:false});
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, {ok:true, userId:A, settings:{...settings, show_telegraph_trip:false}});
    assert.equal(db._store.profiles?.[0]?.show_telegraph_trip, false);
    assert.deepEqual((await call(harness.base, "GET", path, A)).body, r.body);
  });
  it("a filtered or missing profile cannot acknowledge a write", async () => {
    use(store({profiles: []}));
    const r = await call(harness.base, "PATCH", path, A, {show_telegraph_dm:true});
    assert.ok(r.status >= 400);
    assert.notEqual(r.body?.ok, true);
  });
  it("a partial settings read is not a full preference receipt", async () => {
    use(store({profiles:[{id:A, show_telegraph_dm:true}]}));
    const r = await call(harness.base, "GET", path, A);
    assert.ok(r.status >= 400);
    assert.equal(r.body?.settings, undefined);
  });
  for (const type of ["direct","circle","trip"]) {
    it(`withdrawal in a ${type} thread also withholds stored cards, without deleting their history`, async () => {
      const state = store({profiles:[{...profile, show_telegraph_trip:false}]});
      Object.assign(state.message_threads![0], {thread_type:type, trip_id:type==="trip"?TRIP:null, circle_owner_id:type==="circle"?A:null});
      const db = use(state);
      const r = await call(harness.base, "GET", SUGGESTIONS, A);
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.suggestions, []);
      assert.equal(db._store.telegraph_chat_suggestions?.[0]?.status, "shown");
    });
  }
  for (const late of [false, true]) it(late ? "a suggestion that expires while permission is checked is not answered" : "one that is still valid after that check is answered", async () => {
    const state = store({profiles:[{...profile}]});
    state.telegraph_chat_suggestions![0].expires_at = new Date(Date.now() + 60_000).toISOString();
    const db = use(state);
    const now = Date.now, from = db.from.bind(db);
    let read = false;
    db.from = ((table: string) => {
      if (table === "telegraph_chat_suggestions") read = true;
      // The permission lookup after the suggestions were read takes longer than they last.
      else if (read && late) Date.now = () => now() + 120_000;
      return from(table);
    }) as typeof db.from;
    try {
      const r = await call(harness.base, "GET", SUGGESTIONS, A);
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.suggestions.map((row: {id: string}) => row.id), late ? [] : [SUG]);
    } finally { Date.now = now; }
  });
  it("removing the traveler from the trip withholds the earlier suggestion", async () => {
    use(store({trip_members:[], trips:[], profiles:[{...profile}]}));
    const r = await call(harness.base, "GET", SUGGESTIONS, A);
    assert.equal(r.status,403);
    assert.equal(r.body.suggestions, undefined);
  });
  for (const action of ["create-meetup","start-poll","add-to-plan"]) {
    for (const reason of ["another thread","expired","dismissed","opted out"]) {
      it(`${action} refuses a retained suggestion after ${reason}`, async () => {
        const state = store({profiles:[{...profile,show_telegraph_trip:reason!=="opted out"}]});
        const row = state.telegraph_chat_suggestions![0];
        if (reason==="another thread") row.thread_id=E2EE_THREAD;
        if (reason==="expired") row.expires_at="2001-01-01T00:00:00.000Z";
        if (reason==="dismissed") row.status="dismissed";
        const db = use(state);
        const r = await call(harness.base,"POST",`${SUGGESTIONS}/${SUG}/${action}`,A,{tripId:TRIP,options:["Morning","Evening"]});
        assert.ok([403,404].includes(r.status), JSON.stringify(r.body));
        assert.equal(r.body?.prefill,undefined);
        assert.ok(!db._observed.inserts.some(i=>["messages","trip_plan_items"].includes(i.table)));
        assert.ok(!db._observed.updates.some(i=>i.table==="telegraph_chat_suggestions"));
      });
    }
  }
});

describe("suggestion generation from an acknowledged message", () => {
  const messageId = "77777777-0000-4000-8000-000000000007";
  function source(over: Record<string, unknown> = {}) {
    return store({ telegraph_chat_suggestions: [], messages: [{
      id: messageId, thread_id: THREAD, sender_id: A, msg_type: "text", body: INTENT_MSG,
      created_at: new Date().toISOString(), deleted_at: null, ...over,
    }] });
  }
  it("generates from one's own confirmed text and binds the list to the viewer and thread", async () => {
    const db = use(source());
    const r = await call(harness.base, "POST", SUGGESTIONS, A, {messageId});
    assert.equal(r.status, 200);
    assert.equal(r.body.userId, A);
    assert.equal(r.body.threadId, THREAD);
    assert.ok(db._observed.inserts.some(i => i.table === "telegraph_chat_suggestions"));
    assert.ok(!JSON.stringify(r.body).includes(INTENT_MSG));
  });
  for (const [name, over] of Object.entries({
    cardDisguisedAsText: {body:JSON.stringify({kind:"activity",envelopeVersion:"1",title:INTENT_MSG})},
    anotherSender: {sender_id:GONE}, anotherThread: {thread_id:E2EE_THREAD}, removed: {deleted_at:new Date().toISOString()},
    stale: {created_at:"2020-01-01T00:00:00Z"}, attachment: {msg_type:"media"},
  })) it("does not use " + name, async () => {
    const db = use(source(over));
    const r = await call(harness.base, "POST", SUGGESTIONS, A, {messageId});
    assert.equal(r.status, 404);
    assert.ok(!db._observed.inserts.length);
  });
  it("does not analyze an unsent message on a kernel thread", async () => {
    const state = source({unsent_at:new Date().toISOString()});
    state.feature_flags = [{flag:"telegraph_message_kernel_enabled",enabled:true}];
    const db = use(state);
    const r = await call(harness.base,"POST",SUGGESTIONS,A,{messageId});
    assert.equal(r.status,404);
    assert.ok(!db._observed.inserts.length);
  });
  it("rejects message text in the new contract", async () => {
    const db = use(source());
    assert.equal((await call(harness.base,"POST",SUGGESTIONS,A,{messageId,message:INTENT_MSG})).status,400);
    assert.ok(!db._observed.inserts.length);
  });
  it("checks opt-out before reading any text", async () => {
    const state = source();
    state.profiles![0].show_telegraph_trip = false;
    const db = use(state, { errors: {messages:down("messages")} });
    const r = await call(harness.base,"POST",SUGGESTIONS,A,{messageId});
    assert.equal(r.status,200);
    assert.deepEqual(r.body.suggestions,[]);
    assert.ok(!db._observed.inserts.length);
  });
  for (const flag of [true,null]) it("withholds cards on both transports for is_e2ee " + flag, async () => {
    const state = store();
    state.message_threads![0].is_e2ee = flag;
    const db = use(state);
    for (const r of [await call(harness.base,"GET",WITH_MSG,A),await call(harness.base,"POST",SUGGESTIONS,A,{messageId})]) {
      assert.equal(r.status,flag ? 200 : 503);
      if (flag) assert.deepEqual(r.body.suggestions,[]);
    }
    assert.ok(!db._observed.inserts.length);
  });
  it("distinguishes a failed source read from a missing message", async () => {
    use(source(), {errors:{messages:down("messages")}});
    assert.equal((await call(harness.base,"POST",SUGGESTIONS,A,{messageId})).status,503);
  });
});

describe("the actual plan chosen for a suggestion", () => {
  const add = SUGGESTIONS + "/" + SUG + "/add-to-plan";
  it("returns the actual trip and a matching receipt for accepted co-hosts", async () => {
    use(store({trip_members:[{trip_id:TRIP,user_id:A,role:"co_host",status:"accepted"}],trip_plan_items:[]}));
    const list = await call(harness.base,"GET",SUGGESTIONS,A);
    assert.equal(list.body.suggestions[0].trip_id,TRIP);
    const r = await call(harness.base,"POST",add,A,{tripId:TRIP});
    assert.equal(r.status,200);
    assert.deepEqual([r.body.userId,r.body.threadId,r.body.suggestionId,r.body.tripId],[A,THREAD,SUG,TRIP]);
    assert.ok(r.body.planItem?.id);
  });
  it("refuses a different destination even when also a member there", async () => {
    const state = store({trip_plan_items:[]});
    state.trips!.push({id:GONE,created_by:A,title:"Elsewhere"});
    state.trip_members!.push({trip_id:GONE,user_id:A,role:"owner",status:"accepted"});
    const db = use(state);
    assert.equal((await call(harness.base,"POST",add,A,{tripId:GONE})).status,403);
    assert.ok(!db._observed.inserts.some(i=>i.table==="trip_plan_items"));
  });
  it("rechecks destination membership outside of trip chats, including removal", async () => {
    for (const status of ["removed","declined","pending","accepted"]) {
      const state = store({trip_plan_items:[]});
      Object.assign(state.message_threads![0],{thread_type:"direct",trip_id:null});
      state.telegraph_chat_suggestions![0].trip_id=null;
      state.trip_members![0].status=status;
      const db = use(state);
      const r = await call(harness.base,"POST",add,A,{tripId:TRIP});
      assert.equal(r.status,status === "accepted" ? 200 : 403);
      assert.equal(db._observed.inserts.some(i=>i.table==="trip_plan_items"),status==="accepted");
    }
  });
});

describe("one suggestion becomes at most one poll (D43-1)", () => {
  const POLL = `${SUGGESTIONS}/${SUG}/start-poll`, OPTIONS = ["Morning", "Evening"];
  /** The shared fake has no primary key; messages.id has one in the database. */
  function keyed(state: Record<string, any[]>, opts?: Parameters<typeof makeFakeClient>[1]): FakeClient {
    const db = use(state, opts), from = db.from.bind(db);
    db.from = ((table: string) => {
      const q: any = from(table), insert = q.insert;
      if (table === "messages") q.insert = (row: any) => {
        if (!db._store.messages!.some((m) => m.id === row.id)) return insert.call(q, row);
        const refused: any = { select: () => refused, single: async () => ({ data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } }) };
        return refused;
      };
      return q;
    }) as typeof db.from;
    return db;
  }
  const post = (options = OPTIONS) => call(harness.base, "POST", POLL, A, { options });

  it("a second device that had already read the card gets the first poll back", async () => {
    const db = keyed(store());
    const first = await post();
    db._store.telegraph_chat_suggestions![0].status = "shown"; // what the second request read before the first finished
    const second = await post(["Noon", "Night"]);
    assert.deepEqual([first.status, second.status], [200, 200]);
    assert.equal(second.body.messageId, first.body.messageId);
    assert.deepEqual(second.body.options, OPTIONS, "the poll that exists, not the one that was refused");
    assert.equal(db._store.messages!.length, 1);
    assert.equal(db._store.telegraph_chat_suggestions![0].status, "acted");
  });

  it("a card that could not be retired adds no second poll when it is tapped again", async () => {
    const db = keyed(store(), { errors: { telegraph_chat_suggestions: { ...down("telegraph_chat_suggestions"), ops: ["update"] } } });
    const first = await post(), second = await post();
    assert.equal(first.body.suggestionRetired, false);
    assert.deepEqual([second.status, second.body.messageId, second.body.suggestionRetired], [200, first.body.messageId, false]);
    assert.equal(db._store.messages!.length, 1);
  });

  it("a repeat after a lost reply returns the original poll, also once suggestions are off", async () => {
    const db = keyed(store());
    const first = await post();
    Object.assign(db._store.profiles![0], { show_telegraph_dm: false, show_telegraph_trip: false, show_telegraph_circle: false });
    const again = await post();
    assert.deepEqual([again.status, again.body.messageId, again.body.suggestionRetired], [200, first.body.messageId, true]);
    assert.equal(db._store.messages!.length, 1);
  });

  it("a different duplicate, or a poll that cannot be read back, is not reported as posted", async () => {
    const db = keyed(store());
    await post();
    db._store.telegraph_chat_suggestions![0].status = "shown";
    db._store.messages![0].sender_id = GONE;
    const foreign = await post();
    assert.ok(foreign.status >= 400);
    assert.equal(foreign.body.messageId, undefined);
    keyed(store({ telegraph_chat_suggestions: [] }), { errors: { messages: down("messages") } });
    const unread = await post();
    assert.deepEqual([unread.status, unread.body.error], [503, "degraded_unavailable"]);
  });

  it("another card gets its own poll", async () => {
    const other = store();
    other.telegraph_chat_suggestions!.push({ ...other.telegraph_chat_suggestions![0], id: GONE });
    const db = keyed(other);
    await post();
    await call(harness.base, "POST", `${SUGGESTIONS}/${GONE}/start-poll`, A, { options: OPTIONS });
    assert.equal(new Set(db._store.messages!.map((m) => m.id)).size, 2);
  });
});

describe("one suggestion becomes at most one plan item (D43-1)", () => {
  const ADD = `${SUGGESTIONS}/${SUG}/add-to-plan`;
  const add = (tripId = TRIP) => call(harness.base, "POST", ADD, A, { tripId, title: "Tapas near the hotel" });
  /** A direct conversation, so the traveler may choose either of two trips. */
  function twoTrips() {
    const state = store({ trip_plan_items: [] });
    Object.assign(state.message_threads![0], { thread_type: "direct", trip_id: null });
    state.telegraph_chat_suggestions![0].trip_id = null;
    state.trips!.push({ id: GONE, created_by: A, title: "Elsewhere" });
    state.trip_members!.push({ trip_id: GONE, user_id: A, role: "owner", status: "accepted" });
    return state;
  }
  /** The shared fake has no unique index. `lose` hides the item from the read made before the insert, as a real race does. */
  function indexed(state: Record<string, any[]>, lose = false): FakeClient {
    const db = use(state), from = db.from.bind(db);
    let hidden = lose;
    db.from = ((table: string) => {
      const q: any = from(table);
      if (table !== "trip_plan_items") return q;
      const insert = q.insert, select = q.select;
      q.insert = (row: any) => {
        if (!db._store.trip_plan_items!.some((i) => i.source_id === row.source_id && !i.removed_at)) return insert.call(q, row);
        const refused: any = { select: () => refused, single: async () => ({ data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } }) };
        return refused;
      };
      q.select = (...args: any[]) => {
        if (!hidden) return select.apply(q, args);
        hidden = false;
        const none: any = { eq: () => none, is: () => none, limit: async () => ({ data: [], error: null }) };
        return none;
      };
      return q;
    }) as typeof db.from;
    return db;
  }
  const items = (db: FakeClient) => db._store.trip_plan_items!;
  const again = (db: FakeClient) => { db._store.telegraph_chat_suggestions![0].status = "shown"; };

  it("a repeat after a lost reply returns the first item, also when the card could not be retired", async () => {
    for (const status of ["acted", "shown"]) {
      const db = indexed(store({ trip_plan_items: [] }));
      const first = await add();
      db._store.telegraph_chat_suggestions![0].status = status;
      const second = await add();
      assert.deepEqual([first.status, second.status, second.body.planItem.id, second.body.suggestionRetired], [200, 200, first.body.planItem.id, true], status);
      assert.equal(items(db).length, 1);
    }
  });

  it("a card already in one trip is refused for another", async () => {
    const db = indexed(twoTrips());
    assert.equal((await add()).status, 200);
    again(db);
    const other = await add(GONE);
    assert.deepEqual([other.status, other.body.error, other.body.planItem], [409, "conflict", undefined]);
    assert.deepEqual(items(db).map((i) => i.trip_id), [TRIP]);
  });

  it("two devices that both saw an unused card end with one item", async () => {
    for (const trip of [TRIP, GONE]) {
      const state = twoTrips();
      state.trip_plan_items!.push({ id: "77777777-7777-4777-8777-777777777777", trip_id: TRIP, creator_id: A, title: "Tapas", source_type: "telegraph", source_id: SUG, removed_at: null });
      const db = indexed(state, true), r = await add(trip);
      assert.equal(r.status, trip === TRIP ? 200 : 409, JSON.stringify(r.body));
      assert.equal(items(db).length, 1);
    }
  });

  it("a removed item, or another person's, does not use up the card", async () => {
    for (const change of [{ removed_at: new Date().toISOString() }, { creator_id: GONE, source_id: GONE }]) {
      const state = twoTrips();
      state.trip_plan_items!.push({ id: "77777777-7777-4777-8777-777777777777", trip_id: TRIP, creator_id: A, title: "Tapas", source_type: "telegraph", source_id: SUG, removed_at: null, ...change });
      const db = indexed(state);
      assert.equal((await add(GONE)).status, 200);
      assert.equal(items(db).length, 2);
    }
  });

  it("plans that cannot be read add nothing", async () => {
    const db = use(twoTrips(), { errors: { trip_plan_items: { ...down("trip_plan_items"), ops: ["select"] } } });
    assert.equal((await add()).status, 503);
    assert.equal(db._observed.inserts.length, 0);
  });
});

describe("a card the database refuses at the last moment (4453, 4454)", () => {
  const GONE_WORDS = "This suggestion is no longer available";
  type Way = "plan" | "plan through the trip command" | "poll";
  const WAYS: Way[] = ["plan", "plan through the trip command", "poll"];
  const TARGET = { "plan": "trip_plan_items", "plan through the trip command": "trip_plan_items", "poll": "messages" } as const;
  const send = (way: Way) => way === "poll"
    ? call(harness.base, "POST", `${SUGGESTIONS}/${SUG}/start-poll`, A, { options: ["Morning", "Evening"] })
    : call(harness.base, "POST", `${SUGGESTIONS}/${SUG}/add-to-plan`, A, { tripId: TRIP });
  /** The database refuses the write. `meanwhile` is what another device did after the route had looked. */
  function refusing(way: Way, message: string, meanwhile: (db: FakeClient) => void = () => {}): FakeClient {
    const db = use(store({ trip_plan_items: [], feature_flags: [{ flag: "trip_kernel_enabled", enabled: way === "plan through the trip command" }] }));
    const refuse = async () => { meanwhile(db); return { data: null, error: { code: "42501", message } }; };
    const from = db.from.bind(db), rpc = db.rpc.bind(db);
    db.from = ((table: string) => {
      const q: any = from(table);
      if (table === TARGET[way]) q.insert = () => { const refused: any = { select: () => refused, single: refuse }; return refused; };
      return q;
    }) as typeof db.from;
    db.rpc = ((name: string, args: any) => name === "trip_kernel_execute" ? refuse() : rpc(name, args)) as typeof db.rpc;
    if (way === "plan through the trip command") _setTestServiceClient(db as any);
    return db;
  }
  afterEach(() => { _setTestServiceClient(null); });

  for (const way of WAYS) {
    it(`${way}: says that the suggestion is gone, and leaves the card as it is`, async () => {
      const db = refusing(way, GONE_WORDS), r = await send(way);
      assert.deepEqual([r.status, r.body.error, r.body.message], [403, "forbidden", `${GONE_WORDS}.`]);
      assert.equal(db._store.telegraph_chat_suggestions![0].status, "shown");
    });

    it(`${way}: another device was first, so its result is the answer`, async () => {
      const id = "77777777-7777-4777-8777-777777777777";
      refusing(way, GONE_WORDS, (db) => {
        db._store.telegraph_chat_suggestions![0].status = "acted";
        if (way === "poll") db._store.messages!.push({ id: pollMessageId(SUG), thread_id: THREAD, sender_id: A, body: JSON.stringify({ type: "time_poll", options: ["Noon", "Night"] }) });
        else db._store.trip_plan_items!.push({ id, trip_id: TRIP, creator_id: A, title: "Tapas", source_type: "telegraph", source_id: SUG, removed_at: null });
      });
      const r = await send(way);
      assert.deepEqual([r.status, r.body.replayed, r.body.suggestionRetired], [200, true, true], JSON.stringify(r.body));
      assert.equal(way === "poll" ? r.body.messageId : r.body.planItem.id, way === "poll" ? pollMessageId(SUG) : id);
    });

    it(`${way}: a missing privilege has the same code, and is still a fault of the server`, async () => {
      refusing(way, `permission denied for table ${TARGET[way]}`);
      const r = await send(way);
      assert.ok(r.status >= 500, `${r.status}`);
      assert.doesNotMatch(JSON.stringify(r.body), /no longer available/);
    });
  }
});
