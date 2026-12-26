/**
 * A story, a highlight, a memory and a shared moment are reported by whoever sees them: POST /moderation/report, and for
 * a highlight also POST /highlights/:id/report, which apps from before call.
 *
 * The routes and supabase-js are real. Behind them stands a database in memory (helpers/ownedFilesWorld.ts), which can
 * fail on request. The whole way over the real schema, from the report to the appeal, is
 * db/reportedPersonalContent.db.test.ts.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/reportPersonalContent.test.ts
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import express from "express";
import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const person = (n: number) => `a4000000-0000-4000-a000-${String(n).padStart(12, "0")}`;
/** The owner shows the things, the friend sees them. The outsider is blocked by the owner. */
const OWNER = person(1), FRIEND = person(2), OUTSIDER = person(3);
const inHours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
const WORDS = "Evening on the pier";
type Row = Record<string, any>;
type Kind = "story" | "highlight" | "memory" | "shared_moment";

const KINDS: Record<Kind, { table: string; missing: string; name: string; row: () => Row; /** What makes it no longer something the friend sees. */ closed: Record<string, Row> }> = {
  story: {
    table: "stories", missing: "Story not found", name: "story",
    row: () => ({ media_url: `post-media/${OWNER}/a.mp4`, media_type: "video", caption: WORDS, visibility: "public", close_friends_only: false, state: "active", expires_at: inHours(5), created_at: inHours(-1) }),
    closed: { "for others only": { visibility: "friends_only" }, "over": { expires_at: inHours(-1) }, "deleted": { state: "deleted" }, "taken down": { state: "removed" } },
  },
  highlight: {
    table: "highlights", missing: "Highlight not found", name: "highlight",
    row: () => ({ media_url: `post-media/${OWNER}/a.jpg`, media_type: "image/jpeg", caption: WORDS, visibility: "public", expires_at: inHours(5), created_at: inHours(-1), deleted_at: null, archived_at: null, pinned_at: null }),
    closed: { "for others only": { visibility: "private" }, "over": { expires_at: inHours(-1) }, "taken down or deleted": { deleted_at: inHours(-1) } },
  },
  memory: {
    table: "memories", missing: "Memory not found", name: "memory",
    row: () => ({ title: WORDS, caption: null, visibility: "public", state: "published", allowed_user_ids: [], hidden_user_ids: [], trip_id: null, created_at: inHours(-1) }),
    closed: { "for others only": { visibility: "private" }, "hidden from this person": { hidden_user_ids: [FRIEND] }, "deleted": { state: "deleted" }, "taken down": { state: "removed" } },
  },
  shared_moment: {
    table: "shared_moments", missing: "Moment not found", name: "moment",
    row: () => ({ title: WORDS, description: null, status: "active", join_policy: "approval_required", created_at: inHours(-1) }),
    closed: { "for its members only": { join_policy: "invite_only" }, "taken down": { status: "removed" } },
  },
};
const NAMES = Object.keys(KINDS) as Kind[];

let w: OwnedFilesWorld, server: http.Server, base = "";
/** What PostgreSQL says to the next reports that are to be stored. */
let refusal: { code: string; message: string } | null = null;
let written: string[] = [], logged: string[] = [];

beforeEach(() => {
  _resetRateLimit();
  w = ownedFilesWorld();
  refusal = null; written = []; logged = [];
  const rest = (w.client as unknown as { rest: { fetch: typeof fetch } }).rest, database = rest.fetch;
  rest.fetch = async (input, init = {}) => (refusal && init.method === "POST" && new URL(String(input)).pathname === "/rest/v1/moderation_reports")
    ? new Response(JSON.stringify(refusal), { status: 400, headers: { "content-type": "application/json" } }) : database(input, init);
  _markPostgrestBackedForTest(w.client);
  w.beforeWrite = (table) => { written.push(table); };
  for (const id of [OWNER, FRIEND, OUTSIDER]) w.tokens[id] = id;
  w.tables.profiles = [OWNER, FRIEND, OUTSIDER].map((id) => ({ id, account_status: "active", role: "user", is_private: false, handle: id.slice(-4), name: "N", avatar_url: null, user_account_states: [] }));
  w.tables.blocks = [{ id: randomUUID(), blocker_id: OWNER, blocked_id: OUTSIDER }];
  w.tables.feature_flags = ["stories_enabled", "external_places_enabled", "live_places_enabled", "place_days_enabled", "shared_moments_enabled"].map((flag) => ({ flag, enabled: true }));
  _setTestClient(w.client, true);
});
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => { const say = (...parts: unknown[]) => { logged.push(JSON.stringify(parts)); }; req.log = { info() {}, debug() {}, warn: say, error: say }; next(); });
  for (const name of ["moderation", "highlights", "sharedMoments"]) app.use("/api", (await import(`../routes/${name}.js`)).default);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((done) => server.once("listening", () => done()));
  base = `http://127.0.0.1:${(server.address() as any).port}/api`;
});
after(() => { server.closeAllConnections(); server.close(); _clearTestClient(); });

async function post(who: string, path: string, body: unknown, method = "POST"): Promise<{ status: number; body: any; retryAfter: string | null }> {
  const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${who}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null, retryAfter: r.headers.get("retry-after") };
}
const report = (who: string, kind: Kind, id: string, more: Row = {}) => post(who, "/moderation/report", { subjectType: kind, subjectId: id, category: "inappropriate_content", ...more });
const olderReport = (who: string, id: string, reason?: string) => post(who, `/highlights/${id}/report`, reason === undefined ? {} : { reason });
const put = (kind: Kind, over: Row = {}): string => {
  const row = { id: randomUUID(), owner_id: OWNER, ...KINDS[kind].row(), ...over };
  (w.tables[KINDS[kind].table] ??= []).push(row);
  return row.id;
};
const filed = (): Row[] => w.tables.moderation_reports ?? [];

for (const kind of NAMES) describe(`a ${kind}`, () => {
  const { table, missing, name, closed } = KINDS[kind];

  it("is reported by somebody who sees it, in the name of its owner; the answer says nothing about either", async () => {
    const id = put(kind);
    const { status, body } = await report(FRIEND, kind, id, { details: " It shows my face. " });
    assert.equal(status, 201, JSON.stringify(body));
    const [row, ...more] = filed();
    assert.deepEqual([row!.reporter_id, row!.subject_type, row!.subject_id, row!.subject_user_id, row!.category, row!.details, row!.status, more.length],
      [FRIEND, kind, id, OWNER, "inappropriate_content", "It shows my face.", "open", 0]);
    assert.deepEqual(body, { reportId: row!.id, message: "Thanks — our team will review this." });
    assert.deepEqual([w.tables.notifications, w.tables.highlight_reports], [undefined, undefined], "nobody is told, and nothing goes elsewhere");
  });

  it("a second report of the same person joins the open one, and one of somebody else stands beside it", async () => {
    const id = put(kind), first = await report(FRIEND, kind, id, { details: "First." });
    const again = await report(FRIEND, kind, id, { category: "harassment", details: "Second." });
    assert.deepEqual([again.status, again.body.reportId, filed().length], [200, first.body.reportId, 1]);
    assert.match(filed()[0]!.details, /First\.[^]*Second\./);
    w.tables.blocks = [];
    assert.equal((await report(OUTSIDER, kind, id)).status, 201);
    assert.equal(filed().length, 2);
  });

  it("is as missing for somebody who does not see it as one that never was", async () => {
    const never = await report(FRIEND, kind, randomUUID());
    assert.deepEqual([never.status, never.body.error, never.body.message], [404, "not_found", missing]);
    const id = put(kind);
    assert.deepEqual(await report(OUTSIDER, kind, id), never, "blocked by its owner");
    for (const [why, over] of Object.entries(closed)) assert.deepEqual(await report(FRIEND, kind, put(kind, over)), never, why);
    assert.deepEqual([filed(), written], [[], []]);
    assert.equal((await report(FRIEND, kind, id)).status, 201, "CONTROL: the same person reports the one they see");
  });

  it("one that cannot be read is not called missing, and nothing is filed", async () => {
    const id = put(kind);
    w.readErrors[table] = { code: "57014", message: "canceling statement due to statement timeout" };
    const { status, body } = await report(FRIEND, kind, id);
    assert.deepEqual([status, body.error, body.message], [503, "degraded_unavailable", `We could not check your access to this ${name} right now. Please try again shortly.`]);
    assert.deepEqual([filed(), written], [[], []]);
    assert.ok(logged.some((line) => line.includes("refusing to file a report on an unchecked visibility read")));
  });

  it("is not reported by its own owner", async () => {
    const { status, body } = await report(OWNER, kind, put(kind));
    assert.deepEqual([status, body.message, filed()], [400, "Cannot report your own content", []]);
  });

  it("a database that does not know the kind yet: the person is told so and not thanked", async () => {
    refusal = { code: "23514", message: 'new row for relation "moderation_reports" violates check constraint "moderation_reports_subject_type_check"' };
    const { status, body } = await report(FRIEND, kind, put(kind));
    assert.deepEqual([status, body.error, body.message], [503, "degraded_unavailable", "This report could not be sent: reports of this kind are not taken yet. Please try again later."]);
    assert.deepEqual([filed(), w.tables.highlight_reports], [[], undefined]);
  });

  it("any other refusal of the database is an error, not a thank-you", async () => {
    refusal = { code: "57014", message: "canceling statement due to statement timeout" };
    const { status, body } = await report(FRIEND, kind, put(kind));
    assert.deepEqual([status, body.error, filed()], [500, "db_error", []]);
  });
});

describe("the people around it cannot be read", () => {
  const down = { code: "57014", message: "canceling statement due to statement timeout" };

  it("the blocks: nobody is let in, and it is not told as a missing thing where the page tells it apart", async () => {
    w.readErrors.blocks = down;
    const answers = Object.fromEntries(await Promise.all(NAMES.map(async (kind) => [kind, (await report(FRIEND, kind, put(kind))).status])));
    // The page of a story and of a memory treats this as "blocked", and so does the report.
    assert.deepEqual(answers, { story: 404, highlight: 503, memory: 404, shared_moment: 503 });
    assert.deepEqual(filed(), []);
  });

  it("the audience of a story and the members of a moment", async () => {
    w.readErrors.user_follows = down;
    assert.equal((await report(FRIEND, "story", put("story", { visibility: "friends_only" }))).status, 503);
    w.readErrors.shared_moment_memberships = down;
    assert.equal((await report(FRIEND, "shared_moment", put("shared_moment"))).status, 503);
    assert.deepEqual(filed(), []);
  });
});

describe("a shared moment is seen by its people", () => {
  const seen = async (membership: Row | null, over: Row = {}) => {
    const id = put("shared_moment", { join_policy: "invite_only", ...over });
    if (membership) (w.tables.shared_moment_memberships ??= []).push({ id: randomUUID(), moment_id: id, user_id: FRIEND, role: "member", shared_moments: { status: over.status ?? "active" }, ...membership });
    return (await report(FRIEND, "shared_moment", id)).status;
  };

  it("members, invited people and those who asked to join may report it; somebody who left may not", async () => {
    for (const status of ["accepted", "invited", "requested"]) assert.equal(await seen({ status }), 201, status);
    for (const status of ["left", "removed", "declined"]) assert.equal(await seen({ status }), 404, status);
  });
  it("a member of one that was taken down does not see it any more", async () => assert.equal(await seen({ status: "accepted" }, { status: "removed" }), 404));
  it("a member of one that is over still does", async () => assert.equal(await seen({ status: "accepted" }, { status: "archived" }), 201));
  it("an edit that was under way when it was taken down does not bring it back", async () => {
    const id = put("shared_moment"), moment = w.tables.shared_moments!.at(-1)!;
    w.tables.shared_moment_memberships = [{ id: randomUUID(), moment_id: id, user_id: OWNER, role: "owner", status: "accepted", shared_moments: { status: "active" } }];
    const edit = async (status: string) => [(await post(OWNER, `/shared-moments/${id}`, { status }, "PATCH")).status, moment.status];
    assert.deepEqual(await edit("archived"), [200, "archived"], "CONTROL");
    w.beforeWrite = (table) => { if (table === "shared_moments") moment.status = "removed"; };
    assert.deepEqual(await edit("active"), [404, "removed"]);
  });
  it("nobody does while shared moments are switched off", async () => {
    w.tables.feature_flags = w.tables.feature_flags!.filter((f) => f.flag !== "shared_moments_enabled");
    assert.equal(await seen({ status: "accepted" }), 404);
  });
});

describe("the older route of a highlight", () => {
  it("files the same report: its two answers and free words find a category", async () => {
    for (const [sent, category, details] of [["inappropriate", "inappropriate_content", null], ["spam", "spam", null], [undefined, "inappropriate_content", null], ["It is my photo", "other", "It is my photo"]] as const) {
      w.tables.moderation_reports = [];
      const id = put("highlight"), { status, body } = await olderReport(FRIEND, id, sent);
      assert.deepEqual([status, body], [204, null], String(sent));
      assert.deepEqual(filed().map((r) => [r.reporter_id, r.subject_type, r.subject_id, r.subject_user_id, r.category, r.details, r.status]), [[FRIEND, "highlight", id, OWNER, category, details, "open"]]);
    }
    assert.equal(w.tables.highlight_reports, undefined);
  });

  it("a report through it joins the open one that came through the other, and the other way round", async () => {
    const id = put("highlight");
    await report(FRIEND, "highlight", id, { details: "First." });
    assert.equal((await olderReport(FRIEND, id, "Second.")).status, 204);
    assert.equal((await report(FRIEND, "highlight", id, { details: "Third." })).status, 200);
    assert.equal(filed().length, 1);
    assert.match(filed()[0]!.details, /First\.[^]*Second\.[^]*Third\./);
  });

  it("answers as before for one that is not seen, that cannot be read or that is the person's own", async () => {
    const never = await olderReport(FRIEND, randomUUID(), "spam");
    assert.deepEqual([never.status, never.body.message], [404, "Highlight not found"]);
    assert.deepEqual(await olderReport(OUTSIDER, put("highlight"), "spam"), never);
    const own = await olderReport(OWNER, put("highlight"), "spam");
    assert.deepEqual([own.status, own.body.message], [400, "Cannot report your own highlight"]);
    w.readErrors.highlights = { code: "57014", message: "canceling statement due to statement timeout" };
    assert.equal((await olderReport(FRIEND, randomUUID(), "spam")).status, 500);
    assert.deepEqual(filed(), []);
  });

  it("says so when the report could not be stored", async () => {
    refusal = { code: "23514", message: "violates check constraint" };
    const early = await olderReport(FRIEND, put("highlight"), "spam");
    assert.deepEqual([early.status, early.body.error], [503, "degraded_unavailable"]);
    refusal = { code: "57014", message: "canceling statement due to statement timeout" };
    const failed = await olderReport(FRIEND, put("highlight"), "spam");
    assert.deepEqual([failed.status, failed.body.message], [500, "Could not submit the report. Please try again."]);
    assert.deepEqual([filed(), w.tables.highlight_reports], [[], undefined]);
  });

  it("counts with the other one: ten reports a day, then a pause, for this person only", async () => {
    for (let n = 0; n < 5; n++) {
      assert.equal((await report(FRIEND, "highlight", put("highlight"))).status, 201);
      assert.equal((await olderReport(FRIEND, put("highlight"), "spam")).status, 204);
    }
    const [one, other] = [await report(FRIEND, "story", put("story")), await olderReport(FRIEND, put("highlight"), "spam")];
    for (const { status, body, retryAfter } of [one, other]) assert.deepEqual([status, body.error, Number(retryAfter) > 0], [429, "rate_limited", true]);
    assert.equal(filed().length, 10);
    w.tables.blocks = [];
    assert.equal((await olderReport(OUTSIDER, put("highlight"), "spam")).status, 204);
  });
});
