/**
 * What the appellant is told when the appeal is upheld and the restoration is NOT
 * (routes/appeals.ts PATCH /api/appeals/:id, the approval notification)
 *
 * THE DEFECT
 * ==========
 * A deferred restoration produced this notification body:
 *
 *   resolutionNote  ? `Your appeal was approved. ${resolutionNote}`
 *                   : "Your appeal was approved. A moderator still needs to restore this by hand."
 *
 * The sentence that says the removal has NOT been undone was in the `else`
 * branch. Supply a resolution note — which is what a moderator does on the
 * appeals they care most about — and the appellant is told, in full:
 *
 *   "Your appeal was approved. Sorry about this, you were removed in error."
 *
 * That reads as "you are back on the trip". They are not. The `metadata` did
 * carry `restored: false`, but metadata is not what a human reads, and a
 * machine-readable disclaimer under a human-readable claim of success is how
 * this class of defect survives review. The wording is now unconditional: the
 * note is added TO the pending sentence, never instead of it.
 *
 * WHAT IS PROVEN
 * ==============
 *   deferred + note      body carries the moderator's note AND the pending
 *                        sentence, and never claims a reversal;
 *                        metadata.restored === false and the action is
 *                        `restore_requires_policy`.
 *   deferred, no note    unchanged: pending sentence, no reversal claim.
 *   restored + note      unchanged: the note, and metadata.restored === true —
 *                        so this is not a fix that shouts "pending" at
 *                        everybody.
 *   restored, no note    still says the action has been reversed.
 *   nothing taken back   (a warning, a member who was never gone, an RSVP that is
 *                        still there, a decision that is not in force) neither the
 *                        person nor the administrator is told that anything was
 *                        reversed, note or no note.
 *   the admin's own response carries restored:false and the queue path, so the
 *   fact that the appeal SUCCEEDED and the fact that the restoration did NOT
 *   are reported as two different facts in the same body.
 *
 * THE FAKE
 * ========
 * Real rows, real filters, and an UPDATE that resolves to the rows it actually
 * matched — a fake that echoed the payload back could not tell the deferred
 * path from the restored one, and every assertion here would pass either way.
 *
 * Runtime: node:test + node:assert/strict
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/appealRestoreDeferredNotice.test.ts
 */
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import app from "../app.js";
import { _setTestClient } from "../lib/http.js";
import { RSVP_ANSWERS } from "./helpers/eventRsvpAnswers.js";

const APPELLANT = "aaaaaaaa-0000-0000-0000-000000000001";
const ADMIN     = "cccccccc-0000-0000-0000-000000000003";
const TRIP      = "33333333-0000-0000-0000-000000000001";
const APPEAL    = "99999999-0000-0000-0000-000000000001";

const NOTE = "Sorry about this — you were removed in error and we have logged it.";

type Row = Record<string, any>;
interface Spec { tables: Record<string, Row[]>; writes: Array<{ table: string; verb: string; matched: number }> }

function makeClient(spec: Spec): any {
  const T = spec.tables;
  const src = (t: string) => (T[t] ??= []);

  function from(table: string) {
    const preds: Array<(r: Row) => boolean> = [];
    let verb: "select" | "insert" | "update" | "delete" | "upsert" = "select";
    let payload: any = null;
    let returning = false;
    let single = false;

    const b: any = {
      select() { returning = true; return b; },
      insert(p: any) { verb = "insert"; payload = p; return b; },
      upsert(p: any) { verb = "upsert"; payload = p; return b; },
      update(p: any) { verb = "update"; payload = p; return b; },
      delete() { verb = "delete"; return b; },
      eq(c: string, v: any) { const [col, key] = c.split("->>"); preds.push((r) => (key ? r[col!]?.[key] : r[c]) === v); return b; }, // "metadata->>target_id" reads inside the jsonb column
      neq(c: string, v: any) { preds.push((r) => r[c] !== v); return b; },
      in(c: string, v: any[]) { preds.push((r) => v.includes(r[c])); return b; },
      is(c: string, v: any) { preds.push((r) => (v === null ? r[c] == null : r[c] === v)); return b; },
      not(c: string, op: string, v: any) { if (op === "is") preds.push((r) => r[c] !== v); return b; },
      order() { return b; },
      range() { return b; },
      limit() { return b; },
      maybeSingle() { single = true; return run(); },
      single() { single = true; return run(); },
      then(onF: any, onR: any) { return run().then(onF, onR); },
    };

    const match = () => src(table).filter((r) => preds.every((p) => p(r)));

    async function run(): Promise<{ data: any; error: any }> {
      if (verb === "select") {
        const m = match();
        return { data: single ? (m[0] ?? null) : m, error: null };
      }
      if (verb === "insert" || verb === "upsert") {
        const rows = Array.isArray(payload) ? payload : [payload];
        const made = rows.map((r) => ({ id: `gen-${src(table).length + 1}`, ...r }));
        src(table).push(...made);
        spec.writes.push({ table, verb, matched: made.length });
        return { data: single ? (made[0] ?? null) : made, error: null };
      }
      if (verb === "update") {
        const m = match();
        for (const r of m) Object.assign(r, payload);
        spec.writes.push({ table, verb, matched: m.length });
        if (!returning) return { data: null, error: null };
        return { data: single ? (m[0] ?? null) : m, error: null };
      }
      const m = match();
      T[table] = src(table).filter((r) => !m.includes(r));
      spec.writes.push({ table, verb, matched: m.length });
      return { data: null, error: null };
    }
    return b;
  }

  return {
    from,
    rpc: async () => ({ data: null, error: null }),
    auth: {
      getUser: async (token: string) => {
        if (token === "admin-token") return { data: { user: { id: ADMIN } }, error: null };
        return { data: { user: null }, error: { message: "invalid" } };
      },
    },
  };
}

function spec(members: Row[], appeal: Row = {}, tables: Record<string, Row[]> = {}): Spec {
  return {
    tables: {
      trip_members: members,
      profiles: [{ id: ADMIN, role: "admin" }, { id: APPELLANT, role: "user" }],
      appeals: [{
        id: APPEAL,
        appellant_id: APPELLANT,
        target_type: "trip_membership",
        target_id: TRIP,
        reason: "I was removed from this trip without cause and would like it reviewed.",
        state: "under_review",
        evidence_url: null,
        resolution_note: null,
        moderator_id: null,
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
        ...appeal,
      }],
      notifications: [],
      ...tables,
    },
    writes: [],
  };
}

function startServer(client: any): Promise<{ url: string; close: () => Promise<void> }> {
  _setTestClient(client, true);
  return new Promise((resolve, reject) => {
    const srv = createServer(app);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as { port: number };
      srv.unref();
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((res, rej) => {
          srv.closeAllConnections?.();
          srv.close((e) => (e ? rej(e) : res()));
        }),
      });
    });
    srv.on("error", reject);
  });
}

/**
 * What PATCH /api/appeals/:id actually returns. `Response.json()` is `unknown`
 * under tsconfig.test.json; naming the shape is the honest way through it, and
 * a fixture typed `any` is precisely what that ratchet exists to stop.
 */
interface PatchAppealBody {
  id?: string;
  state?: string;
  resolutionNote?: string | null;
  updatedAt?: string;
  reversalAction?: string;
  restored?: boolean;
  restorationRequired?: string;
  restorationQueue?: string;
  error?: string;
  message?: string;
}

async function approve(
  url: string,
  resolutionNote?: string,
): Promise<{ status: number; body: PatchAppealBody }> {
  const res = await fetch(`${url}/api/appeals/${APPEAL}`, {
    method: "PATCH",
    headers: { Authorization: "Bearer admin-token", "Content-Type": "application/json" },
    body: JSON.stringify(resolutionNote === undefined ? { state: "approved" } : { state: "approved", resolutionNote }),
  });
  return { status: res.status, body: (await res.json()) as PatchAppealBody };
}

const PENDING = /still needs to restore this by hand/;
const REVERSED = /has been reversed/;

describe("a deferred restoration always says so — a resolution note must not swallow it", () => {
  let server: { url: string; close: () => Promise<void> } | undefined;
  afterEach(async () => { await server?.close(); server = undefined; });

  it("deferred WITH a moderator note: the note AND the pending sentence, and no reversal claim", async () => {
    const s = spec([]); // REMOVE_PARTICIPANT deleted the row
    server = await startServer(makeClient(s));

    const { status, body } = await approve(server.url, NOTE);

    assert.equal(status, 200, `got ${status} ${JSON.stringify(body)}`);
    assert.equal(body.state, "approved", "the appeal is upheld — that fact is unchanged");
    assert.equal(body.restored, false, "and the restoration is a separate, failed fact");
    assert.equal(body.reversalAction, "restore_requires_policy");
    assert.equal(body.restorationQueue, "/api/appeals/restorations/pending");

    const notif = s.tables.notifications[0];
    assert.ok(notif, "the appellant is notified");
    assert.equal(notif.event_type, "appeal.approved");
    assert.ok(String(notif.body).includes(NOTE), "the moderator's note is still delivered");
    assert.match(String(notif.body), PENDING, "and it must NOT replace the pending sentence");
    assert.doesNotMatch(String(notif.body), REVERSED, "never tell them the removal was undone");

    assert.equal(notif.metadata.restored, false);
    assert.equal(notif.metadata.reversalAction, "restore_requires_policy");
    assert.ok(notif.metadata.restorationPending, "the reason travels with the notification");

    assert.equal(s.tables.trip_members.length, 0, "and nothing was restored");
  });

  it("deferred with NO note: unchanged — pending sentence, no reversal claim", async () => {
    const s = spec([]);
    server = await startServer(makeClient(s));

    const { status, body } = await approve(server.url);

    assert.equal(status, 200, `got ${status} ${JSON.stringify(body)}`);
    assert.equal(body.restored, false);
    const notif = s.tables.notifications[0];
    assert.match(String(notif.body), PENDING);
    assert.doesNotMatch(String(notif.body), REVERSED);
  });
});

// ── What an approval took back, and what it did not ──────────────────────────

const GONE = "2025-12-30T00:00:00Z";
const mine = (id: string, owner: string, column: string, value: unknown): Row => ({ [id]: TRIP, [owner]: APPELLANT, [column]: value });
/** Every kind that an UPDATE takes back: where it stands, the column that holds the decision, and that column in force and not. */
const TAKEN_BACK: Array<{ kind: string; table: string; row: (value: unknown) => Row; column: string; inForce: unknown; not: unknown; action: string }> = [
  { kind: "post", table: "posts", column: "status", inForce: "hidden", not: "active", action: "post_restored", row: (v) => mine("id", "author_id", "status", v) },
  { kind: "highlight", table: "highlights", column: "deleted_at", inForce: GONE, not: null, action: "highlight_restored", row: (v) => mine("id", "owner_id", "deleted_at", v) },
  { kind: "memory", table: "memories", column: "state", inForce: "removed", not: "published", action: "memory_restored", row: (v) => mine("id", "owner_id", "state", v) },
  { kind: "review", table: "reviews", column: "state", inForce: "hidden", not: "published", action: "review_restored", row: (v) => mine("id", "reviewer_id", "state", v) },
  { kind: "trust_score_event", table: "trust_events", column: "status", inForce: "applied", not: "dismissed", action: "trust_event_dismissed", row: (v) => mine("id", "user_id", "status", v) },
  { kind: "no_show", table: "event_attendee_states", column: "no_show_at", inForce: GONE, not: null, action: "no_show_cleared", row: (v) => mine("event_id", "user_id", "no_show_at", v) },
  { kind: "story", table: "stories", column: "state", inForce: "removed", not: "expired", action: "story_restored", row: (v) => mine("id", "owner_id", "state", v) },
  { kind: "shared_moment", table: "shared_moments", column: "status", inForce: "removed", not: "active", action: "shared_moment_restored", row: (v) => mine("id", "owner_id", "status", v) },
];
const MEMBER = { trip_id: TRIP, user_id: APPELLANT, role: "member", status: "accepted" };
const TRIP_NOT_CHANGED = "Nothing on the trip was changed. If it was hidden, you can choose who sees it when you edit the trip.";
const NOT_IN_FORCE = "The decision is not in force, so nothing more had to be undone.";
/** The records of the two ways in which a moderator takes a post away: "hide" on a report, and the audited removal (4004). */
const decided = (metadata: Row = {}, over: Row = {}): Row => ({ target_user_id: APPELLANT, action_type: "content_removed", created_at: GONE, metadata: { target_type: "post", target_id: TRIP, ...metadata }, ...over });
const REMOVED = (previous_status = "active") => decided({ command: "REMOVE_REPORTED_CONTENT_V1", previous_status });
const NOTHING_TAKEN_BACK: Array<{ kind: string; action: string; says: string; of: () => Spec }> = [
  { kind: "account_warning", action: "account_warning_acknowledged", says: "The approval does not remove the warning by itself: a moderator has to do that by hand.",
    of: () => spec([], { target_type: "account_warning" }) },
  { kind: "trip_membership", action: "trip_membership_already_present", says: "You are on the trip, so there was nothing to restore.", of: () => spec([{ ...MEMBER }]) },
  ...RSVP_ANSWERS.map((status) => ({ kind: `event_membership with the RSVP '${status}'`, action: "event_membership_already_present", says: "You still have your RSVP for this event, and your answer was not changed.",
    of: () => spec([], { target_type: "event_membership" }, { event_rsvps: [{ ...mine("event_id", "user_id", "status", status), updated_at: GONE }] }) })),
  // No decision of a moderator is in the state of a trip, so an approval does not touch it, whatever it is.
  ...["planning", "upcoming", "active", "completed", "cancelled", "archived"].map((state) => ({ kind: `trip that is ${state}`, action: "trip_not_changed", says: TRIP_NOT_CHANGED,
    of: () => spec([], { target_type: "trip" }, { trips: [mine("id", "owner_id", "status", state)] }) })),
  ...TAKEN_BACK.map(({ kind, table, row, not }) => ({ kind, action: "decision_not_in_force", says: NOT_IN_FORCE, of: () => spec([], { target_type: kind }, { [table]: [row(not)] }) })),
];

describe("an approval says that something was reversed only when it was", () => {
  let server: { url: string; close: () => Promise<void> } | undefined;
  afterEach(async () => { await server?.close(); server = undefined; });

  for (const { kind, action, says, of } of NOTHING_TAKEN_BACK) for (const note of [undefined, NOTE]) {
    it(`${kind}, nothing taken back, ${note ? "with" : "without"} a note: the person and the administrator are told so, and nothing is owed`, async () => {
      const s = of(), before = structuredClone(s.tables);
      server = await startServer(makeClient(s));
      const { status, body } = await approve(server.url, note);

      assert.equal(status, 200, JSON.stringify(body));
      assert.deepEqual([body.state, body.restored, body.reversalAction, body.restorationRequired, body.restorationQueue], ["approved", false, action, undefined, undefined]);
      assert.equal(s.tables.appeals[0].state, "approved", "the appeal is upheld all the same");
      const [notice, ...more] = s.tables.notifications;
      assert.equal(more.length, 0);
      assert.equal(notice.body, `Your appeal was approved.${note ? ` ${note}` : ""} ${says}`);
      assert.deepEqual([notice.metadata.restored, notice.metadata.reversalAction, notice.metadata.restorationPending], [false, action, undefined]);
      // And it is true: what stood before the approval stands as it was.
      for (const { table, column } of TAKEN_BACK) assert.equal(s.tables[table]?.[0]?.[column], before[table]?.[0]?.[column], table);
      assert.deepEqual([s.tables.trip_members, s.tables.event_rsvps, s.tables.trips], [before.trip_members, before.event_rsvps, before.trips]);
    });
  }

  for (const { kind, table, row, column, inForce, not, action } of TAKEN_BACK) for (const note of [undefined, NOTE]) {
    it(`${kind}, taken back, ${note ? "with" : "without"} a note (CONTROL): it is back, and only then is it said to be`, async () => {
      const removal = decided({ command: "REMOVE_REPORTED_CONTENT_V1", target_type: kind }); // a highlight comes back only with this record
      const s = spec([], { target_type: kind }, { [table]: [row(inForce)], moderation_actions: kind === "post" ? [decided()] : [removal] });
      server = await startServer(makeClient(s));
      const { status, body } = await approve(server.url, note);

      assert.equal(status, 200, JSON.stringify(body));
      assert.equal(s.tables[table][0][column], not, "the decision is not in force any more");
      assert.deepEqual([body.restored, body.reversalAction], [true, action]);
      const [notice] = s.tables.notifications;
      assert.deepEqual([notice.body, notice.metadata.restored], [note ? `Your appeal was approved. ${note}` : "Your appeal was approved and the action has been reversed.", true]);
    });
  }

  const LATER = "2025-12-31T00:00:00Z";
  const away = { status: "deleted", deleted_at: GONE };
  const POSTS: Array<{ what: string; was: Row; records: Row[]; then: [status: string, deleted_at: string | null]; back: boolean }> = [
    { what: "a moderator removed it", was: away, records: [REMOVED()], then: ["active", null], back: true },
    { what: "a moderator hid it", was: { status: "hidden", deleted_at: null }, records: [decided()], then: ["active", null], back: true },
    { what: "a moderator hid it and later removed it", was: away, records: [REMOVED("hidden"), decided()], then: ["active", null], back: true },
    { what: "its author had archived it, and a moderator removed it", was: away, records: [REMOVED("hidden")], then: ["hidden", null], back: true },
    // The media review records its decisions about a post in the same words, with a `target`.
    { what: "its author archived it, and the media review once rejected it", was: { status: "hidden", deleted_at: null }, records: [decided({ target: "post" })], then: ["hidden", null], back: false },
    // The author's own "Archive" and "Delete" write the same words. No approval undoes them.
    { what: "its author archived it", was: { status: "hidden", deleted_at: null }, records: [], then: ["hidden", null], back: false },
    { what: "its author deleted it", was: away, records: [], then: ["deleted", GONE], back: false },
    { what: "a moderator hid it, and its author then deleted it", was: { status: "deleted", deleted_at: LATER }, records: [decided()], then: ["deleted", LATER], back: false },
    { what: "a moderator removed another post, or something else with the same id", was: away, then: ["deleted", GONE], back: false,
      records: [decided({ command: "REMOVE_REPORTED_CONTENT_V1", target_id: APPEAL }), decided({ command: "REMOVE_REPORTED_CONTENT_V1", target_type: "comment" })] },
  ];
  for (const { what, was, records, then, back } of POSTS) {
    it(`a post, ${what}: ${back ? "it is back" : "it stays as it is"}`, async () => {
      const s = spec([], { target_type: "post" }, { posts: [{ id: TRIP, author_id: APPELLANT, ...was }], moderation_actions: records });
      server = await startServer(makeClient(s));
      const { status, body } = await approve(server.url);
      assert.deepEqual([status, body.restored, body.reversalAction], [200, back, back ? "post_restored" : "decision_not_in_force"], JSON.stringify(body));
      assert.deepEqual([s.tables.posts[0].status, s.tables.posts[0].deleted_at], then);
    });
  }

  it("a post that its author deletes while the appeal is approved stays deleted", async () => {
    const s = spec([], { target_type: "post" }, { posts: [{ id: TRIP, author_id: APPELLANT, status: "hidden", deleted_at: null }], moderation_actions: [decided()] });
    const client = makeClient(s), { from } = client;
    client.from = (table: string) => {
      if (table === "moderation_actions") Object.assign(s.tables.posts[0], { status: "deleted", deleted_at: LATER });
      return from(table);
    };
    server = await startServer(client);
    const { status, body } = await approve(server.url);
    assert.deepEqual([status, body.error, s.tables.posts[0].status, s.tables.appeals[0].state], [422, "reversal_failed", "deleted", "under_review"]);
  });

  it("whether a moderator took a post away cannot be read: nothing is written, and nobody is told anything", async () => {
    const s = spec([], { target_type: "post" }, { posts: [{ id: TRIP, author_id: APPELLANT, ...away }], moderation_actions: [REMOVED()] }), client = makeClient(s), { from } = client;
    client.from = (table: string) => {
      const chain = from(table);
      if (table === "moderation_actions") chain.then = (ok: any, no: any) => Promise.resolve({ data: null, error: { message: "connection terminated" } }).then(ok, no);
      return chain;
    };
    server = await startServer(client);
    const { status, body } = await approve(server.url);
    assert.deepEqual([status, body.error, s.tables.posts[0].status, s.tables.appeals[0].state, s.tables.notifications], [422, "reversal_failed", "deleted", "under_review", []]);
  });

  it("a trust event that was dismissed before, whose limit still stood: the limit goes, and the person is told that something was reversed", async () => {
    const event = TAKEN_BACK.find(({ kind }) => kind === "trust_score_event")!;
    const s = spec([], { target_type: "trust_score_event" }, { trust_events: [event.row("dismissed")], trust_caps: [{ id: "cap-1", user_id: APPELLANT, source_event_id: TRIP, lifted_at: null }] });
    server = await startServer(makeClient(s));
    const { status, body } = await approve(server.url);
    assert.equal(status, 200, JSON.stringify(body));
    assert.ok(s.tables.trust_caps[0].lifted_at, "the limit is gone");
    assert.deepEqual([body.restored, body.reversalAction, s.tables.notifications[0].body], [true, "trust_event_dismissed", "Your appeal was approved and the action has been reversed."]);
  });

  it("a decision that cannot be read holds the appeal: nothing is written, and nobody is told anything", async () => {
    const s = spec([], { target_type: "post" }, { posts: [TAKEN_BACK[0].row("hidden")], moderation_actions: [decided()] }), client = makeClient(s), { from } = client;
    client.from = (table: string) => {
      const chain = from(table);
      if (table === "posts") chain.maybeSingle = async () => ({ data: null, error: { message: "connection terminated" } });
      return chain;
    };
    server = await startServer(client);
    const { status, body } = await approve(server.url);
    assert.deepEqual([status, body.error], [422, "reversal_failed"]);
    assert.deepEqual([s.tables.appeals[0].state, s.tables.posts[0].status, s.tables.notifications], ["under_review", "hidden", []]);
  });
});

// ── What a moderator took off a page of its own: a story, a highlight, a memory, a shared moment ─────────────────────

describe("what a moderator took down comes back as it was, and what its owner deleted does not", () => {
  let server: { url: string; close: () => Promise<void> } | undefined;
  afterEach(async () => { await server?.close(); server = undefined; });

  const EARLIER = "2025-12-01T00:00:00Z", LATER = "2025-12-31T00:00:00Z";
  const TABLE: Record<string, [table: string, column: string]> = { story: ["stories", "state"], highlight: ["highlights", "deleted_at"], memory: ["memories", "state"], shared_moment: ["shared_moments", "status"] };
  const removal = (kind: string, previous_status?: string, over: Row = {}, more: Row = {}) => decided({ command: "REMOVE_REPORTED_CONTENT_V1", target_type: kind, previous_status, ...more }, over);
  /** `was`: what stands in the row. `then`: what stands there after the approval. */
  const CASES: Array<{ what: string; kind: string; was: unknown; records: Row[]; then: unknown }> = [
    ...([["story", "active"], ["story", "saved"], ["story", "expired"], ["memory", "published"], ["memory", "archived"], ["memory", "draft"], ["shared_moment", "active"], ["shared_moment", "archived"]] as const)
      .map(([kind, before]) => ({ what: `it was ${before}`, kind, was: "removed", records: [removal(kind, before)], then: before })),
    // Taken away by hand, or the record is from something else: the state that shows it to the fewest people it was meant for.
    { what: "no record says what it was", kind: "story", was: "removed", records: [], then: "expired" },
    { what: "no record says what it was", kind: "memory", was: "removed", records: [], then: "published" },
    { what: "no record says what it was", kind: "shared_moment", was: "removed", records: [], then: "active" },
    { what: "the record names a state that a removal cannot find", kind: "story", was: "removed", records: [removal("story", "deleted")], then: "expired" },
    { what: "the record is of something else with the same id", kind: "memory", was: "removed", records: [removal("story", "draft"), removal("memory", "draft", {}, { target_id: APPEAL })], then: "published" },
    { what: "a moderator took it down", kind: "highlight", was: GONE, records: [removal("highlight", "visible")], then: null },
    { what: "the database writes the same moment in another way", kind: "highlight", was: "2025-12-30T07:00:00.000+07:00", records: [removal("highlight", "visible")], then: null },
    // The owner's own deletion writes the same column of a highlight, and no approval undoes it.
    { what: "its owner deleted it", kind: "highlight", was: GONE, records: [], then: GONE },
    { what: "it came back from a removal, and its owner deleted it later", kind: "highlight", was: LATER, records: [removal("highlight", "visible")], then: LATER },
    { what: "a moderator took down another one, or a post, at that moment", kind: "highlight", was: GONE, records: [removal("highlight", "visible", {}, { target_id: APPEAL }), removal("post", "active")], then: GONE },
    { what: "a moderator only decided a report about it", kind: "highlight", was: GONE, records: [decided({ target_type: "highlight" })], then: GONE },
    { what: "its owner deleted it", kind: "story", was: "deleted", records: [removal("story", "active", { created_at: EARLIER })], then: "deleted" },
    { what: "its owner deleted it", kind: "memory", was: "deleted", records: [removal("memory", "published", { created_at: EARLIER })], then: "deleted" },
  ];
  for (const { what, kind, was, records, then } of CASES) {
    const [table, column] = TABLE[kind]!, back = was !== then;
    it(`a ${kind.replace("_", " ")}, ${what}: ${back ? `it is ${then ?? "visible"} again` : "it stays as it is"}`, async () => {
      const s = spec([], { target_type: kind }, { [table]: [mine("id", "owner_id", column, was)], moderation_actions: records });
      server = await startServer(makeClient(s));
      const { status, body } = await approve(server.url);
      assert.deepEqual([status, body.restored, body.reversalAction], [200, back, back ? `${kind}_restored` : "decision_not_in_force"], JSON.stringify(body));
      assert.deepEqual([s.tables[table]![0]![column], s.tables.appeals[0].state], [then, "approved"]);
      const given = s.tables.moderation_actions.filter((r) => r.action_type === "content_approved").map((r) => [r.target_user_id, r.performed_by, r.metadata.target_type, r.metadata.target_id, r.metadata.appeal_id, r.metadata.restored_status]);
      assert.deepEqual(given, back ? [[APPELLANT, ADMIN, kind, TRIP, APPEAL, then ?? "visible"]] : [], "what came back is on record, and nothing else");
    });
  }

  for (const kind of Object.keys(TABLE)) {
    const [table, column] = TABLE[kind]!, inForce = kind === "highlight" ? GONE : "removed";
    const open = () => { const s = spec([], { target_type: kind }, { [table]: [mine("id", "owner_id", column, inForce)], moderation_actions: [removal(kind, kind === "story" || kind === "shared_moment" ? "active" : "published")] }); return { s, client: makeClient(s) }; };

    it(`a ${kind.replace("_", " ")} that its owner deletes while the appeal is approved stays deleted, and the appeal stays open`, async () => {
      const { s, client } = open(), { from } = client, meanwhile = kind === "highlight" ? LATER : "deleted";
      // Another row in its place: the one that was read already must not change along with it.
      client.from = (name: string) => { if (name === "moderation_actions") s.tables[table] = [{ ...s.tables[table]![0], [column]: meanwhile }]; return from(name); };
      server = await startServer(client);
      const { status, body } = await approve(server.url);
      assert.deepEqual([status, body.error, s.tables[table]![0]![column], s.tables.appeals[0].state, s.tables.notifications], [422, "reversal_failed", meanwhile, "under_review", []]);
    });

    it(`a ${kind.replace("_", " ")}: when it or the records cannot be read, nothing is written and nobody is told anything`, async () => {
      for (const unread of [table, "moderation_actions"]) {
        const { s, client } = open(), { from } = client, failed = { data: null, error: { message: "connection terminated" } };
        client.from = (name: string) => { const chain = from(name); if (name === unread) { chain.maybeSingle = async () => failed; chain.then = (ok: any, no: any) => Promise.resolve(failed).then(ok, no); } return chain; };
        server = await startServer(client);
        const { status, body } = await approve(server.url);
        await server.close(); server = undefined;
        assert.deepEqual([status, body.error, s.tables[table]![0]![column], s.tables.appeals[0].state, s.tables.notifications], [422, "reversal_failed", inForce, "under_review", []], unread);
      }
    });
  }
});
