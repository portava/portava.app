/**
 * PROPOSED: a story, a highlight, a memory and a shared moment can be reported, judged, taken down and given back
 * (proposals/reported_personal_content.sql), on a throwaway copy of the real schema.
 *
 * The routes, supabase-js and PostgreSQL are real; PostgREST is postgrestSqlBridge, and Storage a list of the files it
 * has. The four kinds go the whole way: before the file is applied, report, queue, photo, removal, appeal, return. After
 * that the file is taken back.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import express from "express";
import pg from "pg";

import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.js";
import { HAVE_DB, seedUser } from "./localDb.js";
import { lit, makeBridge, type Bridge } from "./postgrestSqlBridge.js";

const file = (name: string) => readFileSync(new URL(`./proposals/${name}.sql`, import.meta.url), "utf8");
const PROPOSAL = file("reported_personal_content"), ROLLBACK = file("reported_personal_content.rollback");
type Row = Record<string, any>;
type Kind = "story" | "highlight" | "memory" | "shared_moment";

/** Of each kind: its table, how its page is asked for, the words that stand on it, and what a removal writes. */
const KINDS: Record<Kind, { table: string; page: (id: string) => string; words: string; state: string; before: string; removed: string }> = {
  story: { table: "stories", page: (id) => `/stories/${id}`, words: "synthetic story", state: "state::text", before: "active", removed: "removed" },
  highlight: { table: "highlights", page: (id) => `/highlights/${id}`, words: "synthetic highlight", state: "CASE WHEN deleted_at IS NULL THEN 'open' ELSE 'closed' END", before: "open", removed: "closed" },
  memory: { table: "memories", page: (id) => `/memories/${id}`, words: "synthetic memory", state: "state", before: "published", removed: "removed" },
  shared_moment: { table: "shared_moments", page: (id) => `/shared-moments/${id}`, words: "synthetic moment", state: "status", before: "active", removed: "removed" },
};
const NAMES = Object.keys(KINDS) as Kind[];

describe("PROPOSED: reports of a story, highlight, memory or shared moment", { skip: !HAVE_DB }, () => {
  let w: World, pool: pg.Pool, bridge: Bridge, server: Server, origin = "";
  /** `owner` shows the things and `friend` sees them. `outsider` is blocked by the owner and in no moment. */
  let owner = "", friend = "", other = "", outsider = "", admin = "";
  const stored = new Set<string>();

  const query = <T = any>(sql: string, args: unknown[] = []) => w.root.all<Record<string, T>>(sql, args);
  const put = async (table: string, row: Row) => {
    const keys = Object.keys(row);
    return (await query(`INSERT INTO public.${table}(${keys.join(",")}) VALUES(${keys.map((_, i) => `$${i + 1}`).join(",")}) RETURNING *`, Object.values(row)))[0]! as Row;
  };
  const upload = (who: string, end = "jpg") => { const path = `${who}/${randomUUID()}.${end}`; stored.add(path); return `post-media/${path}`; };

  /** One thing of this kind that the owner shows to everybody they have not blocked, with a photo or a video. */
  const things: Record<Kind, () => Promise<string>> = {
    story: async () => (await put("stories", { owner_id: owner, media_url: upload(owner, "mp4"), media_type: "video", caption: KINDS.story.words, visibility: "public" })).id,
    highlight: async () => (await put("highlights", { owner_id: owner, media_url: upload(owner), media_type: "image/jpeg", caption: KINDS.highlight.words, visibility: "public", expires_at: new Date(Date.now() + 86_400_000).toISOString() })).id,
    memory: async () => {
      const { id } = await put("memories", { owner_id: owner, title: "synthetic", caption: KINDS.memory.words, visibility: "public", state: "published" });
      await put("memory_items", { memory_id: id, media_url: upload(owner), media_type: "image/jpeg", position: 0, caption: "beside the photo" });
      return id;
    },
    shared_moment: async () => {
      const trip = await put("trips", { owner_id: owner, title: "synthetic", destination_city: "Testville" });
      const { id } = await put("shared_moments", { owner_id: owner, trip_id: trip.id, title: "synthetic", description: KINDS.shared_moment.words });
      await put("shared_moment_memberships", { moment_id: id, user_id: owner, role: "owner", status: "accepted" });
      for (const who of [friend, other]) await put("shared_moment_memberships", { moment_id: id, user_id: who, role: "member", status: "accepted" });
      const post = await put("posts", { author_id: owner, content: "in the moment", media_urls: [upload(owner)], media_type: "image/jpeg", visibility: "public" });
      await put("shared_moment_contributions", { moment_id: id, contributor_id: owner, post_id: post.id, status: "approved" });
      return id;
    },
  };

  /** A client that knows the schema as it is now: the bridge reads it once, as PostgREST does. */
  function connect() {
    bridge = makeBridge({
      query: async (sql) => (await pool.query(sql)).rows,
      async request(statements, role, claims) {
        const c = await pool.connect();
        try {
          await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
          let last: any;
          for (const s of statements) last = await c.query(s);
          await c.query("COMMIT");
          const row = (Array.isArray(last) ? last.at(-1) : last)?.rows?.[0], value = row ? Object.values(row)[0] : null;
          return typeof value === "string" ? value : JSON.stringify(value ?? null);
        } catch (err) { await c.query("ROLLBACK"); throw err; } finally { c.release(); }
      },
    }, { url: "http://127.0.0.1:9", tokens: () => Object.fromEntries([owner, friend, other, outsider, admin].map((id) => [id, id])) });
    (bridge.client.storage as any).fetch = async (input: any) => {
      const { pathname } = new URL(typeof input === "string" ? input : input.url ?? input), path = pathname.split("/post-media/")[1] ?? "";
      return stored.has(path) ? Response.json({ signedURL: `/object/sign/post-media/${path}?token=t` }) : Response.json({ statusCode: "404", error: "not_found", message: "Object not found" }, { status: 400 });
    };
    _setTestServiceClient(bridge.client);
  }

  before(async () => {
    w = await bookingOwnerWorld("personal_reports");
    pool = new pg.Pool({ connectionString: w.url, max: 6 });
    pool.on("error", () => {});
    [owner, friend, other, outsider, admin] = ["pc_owner", "pc_friend", "pc_other", "pc_outsider", "pc_admin"].map(seedUser) as [string, string, string, string, string];
    await query("UPDATE profiles SET role='admin' WHERE id=$1", [admin]);
    await put("blocks", { blocker_id: owner, blocked_id: outsider });
    for (const flag of ["stories_enabled", "external_places_enabled", "live_places_enabled", "place_days_enabled", "shared_moments_enabled", "moderation_report_capture_enabled"]) {
      await query("INSERT INTO feature_flags(flag, enabled) VALUES($1, true) ON CONFLICT (flag) DO UPDATE SET enabled = true", [flag]);
    }
    connect();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error() {}, child() { return this; } }; next(); });
    app.use("/api", (await import("../../routes/index.js")).default);
    app.use((await import("../../lib/errorEnvelope.js")).globalErrorHandler);
    server = createServer(app);
    await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  beforeEach(() => _resetRateLimit());
  after(async () => {
    server?.closeAllConnections(); server?.close();
    _setTestServiceClient(null as any);
    await pool?.end(); await w?.close();
  });

  async function call(who: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(origin + path, {
      method, signal: AbortSignal.timeout(60_000), headers: { authorization: `Bearer ${who}`, "content-type": "application/json", connection: "close", ...headers },
      ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
    });
    const text = await res.text();
    return { status: res.status, text, body: (text ? JSON.parse(text) : null) as Row };
  }
  const report = (who: string, kind: Kind, id: string, more: Row = {}) => call(who, "POST", "/moderation/report", { subjectType: kind, subjectId: id, category: "inappropriate_content", ...more });
  const queue = async (id: string) => {
    const r = await call(admin, "GET", "/admin/moderation/reports?limit=100&status=all");
    assert.equal(r.status, 200, r.text);
    return (r.body.reports as Row[]).filter((one) => one.subject_id === id);
  };
  const stateOf = async (kind: Kind, id: string) => (await query(`SELECT ${KINDS[kind].state} AS state FROM public.${KINDS[kind].table} WHERE id=$1`, [id]))[0]!.state;
  const opens = async (who: string, kind: Kind, id: string) => (await call(who, "GET", KINDS[kind].page(id))).status;

  /** What `look` does, this person does as an administrator. */
  const whileAdministrator = async (who: string, look: () => Promise<void>) => {
    await query("UPDATE profiles SET role='admin' WHERE id=$1", [who]);
    try { await look(); } finally { await query("UPDATE profiles SET role='user' WHERE id=$1", [who]); }
  };

  // ── without the file ───────────────────────────────────────────────────────

  describe("before it is applied", () => {
    for (const kind of NAMES) {
      it(`a report of a ${kind} is refused as something that does not work yet, and nothing is stored`, async () => {
        const id = await things[kind]();
        const r = await report(friend, kind, id);
        assert.equal(r.status, 503, r.text);
        assert.equal((await query("SELECT count(*)::int AS n FROM moderation_reports WHERE subject_id=$1", [id]))[0]!.n, 0);
      });
    }
    it("an app that asks only 'inappropriate or spam?' is not thanked either", async () => {
      const id = await things.highlight();
      const r = await call(friend, "POST", `/highlights/${id}/report`, { reason: "spam" });
      assert.equal(r.status, 503, r.text);
      assert.equal((await query("SELECT count(*)::int AS n FROM highlight_reports"))[0]!.n, 0, "and nothing goes where nobody looks");
    });
  });

  // ── the older reports ──────────────────────────────────────────────────────

  describe("the reports that nobody has read", () => {
    const old: Row[] = [];
    const seed = async (highlight: string, who: string, reason: string, at: string) => {
      old.push(await put("highlight_reports", { highlight_id: highlight, reporter_id: who, reason, created_at: at }));
      return highlight;
    };
    const carried = () => query("SELECT subject_id, reporter_id, subject_user_id, category, details, status, created_at FROM moderation_reports WHERE subject_type='highlight' ORDER BY created_at");
    let spam = "", words = "", gone = "";

    it("come into the queue with their person, their moment and their reason", async () => {
      [spam, words, gone] = [await things.highlight(), await things.highlight(), await things.highlight()];
      await query("UPDATE highlights SET deleted_at=now() WHERE id=$1", [gone]);
      await seed(spam, friend, "inappropriate", "2026-11-01T10:00:00.123456Z");
      await seed(spam, other, " spam ", "2026-11-02T10:00:00Z");
      await seed(words, friend, "shows my child", "2026-11-03T10:00:00Z");
      await seed(words, owner, "spam", "2026-11-04T10:00:00Z"); // by the one who posted it
      await seed(gone, other, "", "2026-11-05T10:00:00Z");
      await w.script(PROPOSAL); connect();

      const rows = await carried();
      assert.deepEqual(rows.map((r: Row) => [r.subject_id, r.reporter_id, r.category, r.details, r.status]), [
        [spam, friend, "inappropriate_content", null, "open"],
        [spam, other, "spam", null, "open"],
        [words, friend, "other", "shows my child", "open"],
        [gone, other, "inappropriate_content", null, "open"],
      ]);
      assert.ok(rows.every((r: Row) => r.subject_user_id === owner), "each stands with the person it is about");
      assert.equal((await query("SELECT count(*)::int AS n FROM moderation_reports m JOIN highlight_reports r ON r.created_at=m.created_at AND r.reporter_id=m.reporter_id"))[0]!.n, 4, "to the microsecond");
      assert.equal((await query("SELECT count(*)::int AS n FROM highlight_reports"))[0]!.n, 5, "the old rows stay");
      assert.equal((await queue(words)).length, 1, "and the moderators see it");
    });

    it("come once: not again with a second run, nor after they were decided", async () => {
      await query("UPDATE moderation_reports SET status='dismissed' WHERE subject_id=$1", [words]);
      await query("UPDATE moderation_reports SET reporter_id=NULL WHERE subject_id=$1", [gone]); // whose account has gone since
      await w.script(PROPOSAL);
      assert.equal((await carried()).length, 4);
      await query("UPDATE moderation_reports SET reporter_id=$2 WHERE subject_id=$1", [gone, other]);
      await query("DELETE FROM moderation_reports WHERE subject_id=$1 OR (subject_id=$2 AND reporter_id=$3)", [words, spam, other]);
      await w.script(PROPOSAL);
      assert.deepEqual((await carried()).map((r: Row) => [r.subject_id, r.reporter_id]), [[spam, friend], [spam, other], [words, friend], [gone, other]],
        "CONTROL: one that is missing comes, also beside the report of somebody else");
    });
  });

  // ── the whole way ──────────────────────────────────────────────────────────

  for (const kind of NAMES) {
    describe(`a ${kind}`, () => {
      const K = KINDS[kind];
      let id = "", reportId = "", receipt: Row = {};

      it("is reported by somebody who sees it, once for each person", async () => {
        id = await things[kind]();
        assert.equal(await opens(friend, kind, id), 200, "CONTROL");
        const first = await report(friend, kind, id, { details: "the first words" });
        assert.equal(first.status, 201, first.text);
        const second = await report(friend, kind, id, { details: "and more" });
        assert.equal(second.status, 200, second.text);
        const rows = await query("SELECT id, reporter_id, subject_type, subject_user_id, status, details FROM moderation_reports WHERE subject_id=$1", [id]);
        assert.equal(rows.length, 1);
        assert.deepEqual([rows[0]!.reporter_id, rows[0]!.subject_type, rows[0]!.subject_user_id, rows[0]!.status], [friend, kind, owner, "open"]);
        assert.match(rows[0]!.details, /the first words[\s\S]*and more/);
        reportId = rows[0]!.id;
      });

      it("is as missing for somebody who may not see it as one that never was, and its owner cannot report it", async () => {
        const [closed, never] = [await report(outsider, kind, id), await report(outsider, kind, randomUUID())];
        assert.equal(closed.status, 404, closed.text);
        assert.deepEqual(closed.body, never.body);
        assert.equal(never.status, 404);
        assert.equal((await report(owner, kind, id)).status, 400);
        assert.equal((await query("SELECT count(*)::int AS n FROM moderation_reports WHERE subject_id=$1", [id]))[0]!.n, 1);
      });

      it("stands in the queue with its words and its photo or video, also after its owner changed the words", async () => {
        const [entry] = await queue(id);
        assert.equal(entry?.id, reportId);
        assert.ok(JSON.stringify(entry.subjectSnapshot ?? entry.subject_snapshot ?? entry).includes(K.words), JSON.stringify(entry));
        assert.equal((await query("SELECT snapshot::text LIKE '%' || $2 || '%' AS kept FROM moderation_report_captures WHERE report_id=$1", [reportId, K.words]))[0]?.kept, true, "kept from the moment of the report");
        const files = await call(admin, "GET", `/admin/moderation/reports/${reportId}/content-photos`);
        assert.equal(files.status, 200, files.text);
        const [shown, none] = kind === "story" ? [files.body.videos, files.body.photos] : [files.body.photos, files.body.videos];
        assert.deepEqual([shown.map((one: Row) => one.state), none, files.body.more], [["ok"], [], false]);
        assert.match(shown[0].url, /token=/);
        assert.equal((await call(friend, "GET", `/admin/moderation/reports/${reportId}/content-photos`)).status, 403);
      });

      it("tells nobody who reported it", async () => {
        const page = await call(owner, "GET", K.page(id));
        assert.ok(!page.text.includes(reportId));
        assert.equal((await query("SELECT count(*)::int AS n FROM notifications WHERE user_id=$1 AND (actor_id=$2 OR notifications::text LIKE '%' || $3 || '%')", [owner, friend, reportId]))[0]!.n, 0);
        assert.equal((await call(owner, "GET", "/moderation/reports/mine")).body.reports.length, 0);
      });

      it("an administrator whose own it is neither sees the report nor decides about it", async () => {
        const about = `/admin/moderation/reports/${reportId}`, removal = `${about}/content/${kind}/${id}/removal`, tokens = { expected_content_token: "a".repeat(64), expected_report_token: "a".repeat(64) };
        for (const who of kind === "shared_moment" ? [owner, other] : [owner]) await whileAdministrator(who, async () => { // in a moment, everybody who is in it
          const list = await call(who, "GET", "/admin/moderation/reports?limit=100&status=all");
          assert.deepEqual([list.status, list.text.includes(id), list.text.includes(reportId)], [200, false, false]);
          const tried = [await call(who, "GET", `${about}/content-photos`), await call(who, "POST", `${about}/review`, { decision: "dismissed" }),
            await call(who, "GET", removal), await call(who, "POST", removal, { reason: "mine", ...tokens }, { "idempotency-key": randomUUID() })];
          assert.deepEqual(tried.map((r) => r.status), [404, 404, 404, 404], JSON.stringify(tried.map((r) => r.body)));
        });
        assert.deepEqual([await stateOf(kind, id), (await query("SELECT status FROM moderation_reports WHERE id=$1", [reportId]))[0]!.status], [K.before, "open"]);
      });

      it("is taken down with a reason and a receipt, and is closed for everybody", async () => {
        const removal = (by: string) => `/admin/moderation/reports/${by}/content/${kind}/${id}/removal`, path = removal(reportId);
        const second = await report(other, kind, id);
        assert.equal(second.status, 201, "CONTROL: somebody else reports it too");
        const context = await call(admin, "GET", path);
        assert.equal(context.status, 200, context.text);
        assert.ok(context.body.preview.includes(K.words));
        const intent = { reason: "against the rules", expected_content_token: context.body.contentToken, expected_report_token: context.body.reportToken }, key = { "idempotency-key": randomUUID() };
        const asFriend = { p_admin_id: friend, p_type: kind, p_id: id, p_report_id: reportId };
        assert.equal((await bridge.client.rpc("get_reported_content_removal_context", asFriend)).error?.code, "PT403", "the database asks for itself who is a moderator");
        assert.equal((await bridge.client.rpc("remove_reported_content", { ...asFriend, p_operation_id: randomUUID(), p_reason: intent.reason, p_expected_content_token: intent.expected_content_token, p_expected_report_token: intent.expected_report_token })).error?.code, "PT403");
        const done = await call(admin, "POST", path, intent, key);
        assert.equal(done.status, 200, done.text);
        assert.equal(await stateOf(kind, id), K.removed);
        assert.equal(await opens(friend, kind, id), 404);
        assert.equal((await call(admin, "GET", `/admin/moderation/reports/${reportId}/content-photos`)).status, 404);
        assert.equal((await report(other, kind, id)).status, 404, "and nobody can report what is no longer there");

        const again = await call(admin, "POST", path, intent, key);
        assert.deepEqual([again.status, again.body.replayed, again.body.auditId], [200, true, done.body.auditId], "a second try finds the same receipt");
        const late = removal(second.body.reportId);
        assert.deepEqual([(await call(admin, "GET", late)).status, (await call(admin, "POST", late, intent, { "idempotency-key": randomUUID() })).status], [409, 409], "and the second report does not take it down once more");
        const actions = await query("SELECT id, target_user_id, performed_by, report_id, action_type, reason, metadata FROM moderation_actions WHERE metadata->>'target_id'=$1", [id]);
        assert.equal(actions.length, 1);
        receipt = actions[0]!;
        assert.deepEqual([receipt.id, receipt.target_user_id, receipt.performed_by, receipt.report_id, receipt.action_type, receipt.reason, receipt.metadata.target_type],
          [done.body.auditId, owner, admin, reportId, "content_removed", "against the rules", kind]);
        if (kind !== "highlight") assert.equal(receipt.metadata.previous_status, K.before);
      });

      it("cannot be brought back by its owner past the server", async () => {
        if (kind === "shared_moment") { // no client reaches this table: there is no rule that lets one in
          assert.equal((await query("SELECT count(*)::int AS n FROM pg_policy WHERE polrelid='public.shared_moments'::regclass AND NOT polroles <@ ARRAY['service_role'::regrole::oid]"))[0]!.n, 0);
          return;
        }
        const c = await pool.connect();
        /** As an app that writes the table directly could before 4399. The row rules are off, so that the guard has to answer. */
        const asOwner = async (sql: string) => {
          await c.query("BEGIN");
          try {
            await c.query(`ALTER TABLE public.${K.table} DISABLE ROW LEVEL SECURITY; GRANT SELECT, UPDATE, DELETE ON public.${K.table} TO authenticated; SET LOCAL ROLE authenticated`);
            return (await c.query(sql)).rowCount;
          } finally { await c.query("ROLLBACK"); }
        };
        const change = (set: string, which: string) => asOwner(`UPDATE public.${K.table} SET ${set} WHERE id='${which}'`);
        const [back, away, says] = kind === "highlight"
          ? ["deleted_at=NULL", "deleted_at=now()", "removed_content_cannot_be_restored_by_client"]
          : [`state='${K.before}'`, "state='deleted'", "removed_content_is_server_owned"];
        try {
          const mine = await things[kind]();
          await assert.rejects(change(back, id), { code: "42501", message: says });
          await assert.rejects(asOwner(`DELETE FROM public.${K.table} WHERE id='${id}'`), { code: "42501", message: says });
          if (kind !== "highlight") await assert.rejects(change("state='removed'", mine), { code: "42501", message: says }, "the word is the server's");
          assert.equal(await change("caption='mine'", mine), 1, "CONTROL: what is not taken down is still theirs");
          assert.equal(await change(away, mine), 1);
        } finally { c.release(); }
        assert.equal(await stateOf(kind, id), K.removed);
      });

      it("comes back as it was after an appeal, with a record", async () => {
        const appeal = await call(owner, "POST", "/appeals", { targetType: kind, targetId: id, reason: "it was only a joke among friends" });
        assert.equal(appeal.status, 201, appeal.text);
        const files = await call(admin, "GET", `/appeals/${appeal.body.id}/photos`);
        assert.equal(files.status, 200, files.text);
        assert.deepEqual([...files.body.photos, ...files.body.videos].map((one: Row) => one.state), ["ok"]);
        await whileAdministrator(owner, async () => assert.equal((await call(owner, "PATCH", `/appeals/${appeal.body.id}`, { state: "under_review" })).body.error, "own_appeal"));
        assert.equal((await call(admin, "PATCH", `/appeals/${appeal.body.id}`, { state: "under_review" })).status, 200);
        const decided = await call(admin, "PATCH", `/appeals/${appeal.body.id}`, { state: "approved", resolutionNote: "you were right" });
        assert.equal(decided.status, 200, decided.text);
        assert.deepEqual([decided.body.reversalAction, decided.body.restored], [`${kind}_restored`, true]);
        assert.equal(await stateOf(kind, id), K.before);
        assert.equal(await opens(friend, kind, id), 200);
        const [back] = await query("SELECT target_user_id, performed_by, metadata FROM moderation_actions WHERE action_type='content_approved' AND metadata->>'target_id'=$1", [id]);
        assert.deepEqual([back!.target_user_id, back!.performed_by, back!.metadata.appeal_id], [owner, admin, appeal.body.id]);
      });

      it("can be taken down again by a later report, and what its owner deleted cannot", async () => {
        await query("UPDATE moderation_reports SET status='actioned' WHERE id=$1", [reportId]);
        assert.equal((await report(friend, kind, id)).status, 201);
        const open = (await query("SELECT id FROM moderation_reports WHERE subject_id=$1 AND status='open' AND reporter_id=$2", [id, friend]))[0]!.id;
        const path = `/admin/moderation/reports/${open}/content/${kind}/${id}/removal`;
        const context = await call(admin, "GET", path);
        assert.equal(context.status, 200, context.text);
        const deleted = { story: "state='deleted'", highlight: "deleted_at=now()", memory: "state='deleted'", shared_moment: null }[kind];
        if (!deleted) return; // nobody can delete a moment, its owner can only close it
        await query(`UPDATE public.${K.table} SET ${deleted} WHERE id=$1`, [id]);
        assert.equal((await call(admin, "GET", path)).status, 409);
        const late = await call(admin, "POST", path, { reason: "against the rules", expected_content_token: context.body.contentToken, expected_report_token: context.body.reportToken }, { "idempotency-key": randomUUID() });
        assert.equal(late.status, 409, late.text);
        assert.equal((await query("SELECT count(*)::int AS n FROM moderation_actions WHERE report_id=$1", [open]))[0]!.n, 0);
      });
    });
  }

  it("the older route files the same report, and a second one joins it", async () => {
    const id = await things.highlight();
    assert.equal((await call(friend, "POST", `/highlights/${id}/report`, { reason: "inappropriate" })).status, 204);
    assert.equal((await call(friend, "POST", `/highlights/${id}/report`, { reason: "spam" })).status, 204);
    const [entry, ...more] = await queue(id);
    assert.deepEqual([entry?.subject_type, entry?.status, more.length], ["highlight", "open", 0]);
    assert.equal((await query("SELECT count(*)::int AS n FROM highlight_reports WHERE highlight_id=$1", [id]))[0]!.n, 0);
  });

  // ── and back ───────────────────────────────────────────────────────────────

  describe("taking it back", () => {
    const refusal = (words: RegExp) => assert.rejects(w.script(ROLLBACK), (err: Error) => words.test(err.message)).finally(() => w.script("ROLLBACK"));
    const shape = async () => ({
      functions: await query("SELECT proname, md5(prosrc) AS body FROM pg_proc WHERE proname IN ('read_reported_content_target','get_reported_content_removal_context','remove_reported_content','guard_reported_content_client_write') ORDER BY 1"),
      checks: await query("SELECT conname, pg_get_constraintdef(oid) AS rule FROM pg_constraint WHERE conname IN ('moderation_reports_subject_type_check','shared_moments_status_check') ORDER BY 1"),
      kinds: await query("SELECT enumlabel FROM pg_enum WHERE enumtypid='public.appeal_target_type'::regtype ORDER BY enumsortorder"),
      guards: await query("SELECT tgrelid::regclass::text AS on_table FROM pg_trigger WHERE tgname='reported_content_client_guard' ORDER BY 1"),
    });

    it("is refused while somebody's case needs it", async () => {
      await refusal(/ROLLBACK REFUSED .*there are reports/);
      await query("DELETE FROM moderation_actions WHERE report_id IS NOT NULL");
      await query("DELETE FROM moderation_reports WHERE NOT (subject_type='highlight' AND created_at < '2026-12-01')");
      await refusal(/ROLLBACK REFUSED .*objected/);
      await query("DELETE FROM appeals");
      const moment = await things.shared_moment();
      await query("UPDATE shared_moments SET status='removed' WHERE id=$1", [moment]);
      await refusal(/ROLLBACK REFUSED .*moment is taken down/);
      await query("UPDATE shared_moments SET status='active' WHERE id=$1", [moment]);
      const [touched] = await query("UPDATE moderation_reports SET status='dismissed' WHERE id=(SELECT id FROM moderation_reports ORDER BY created_at LIMIT 1) RETURNING id");
      await refusal(/ROLLBACK REFUSED .*there are reports/);
      await query("UPDATE moderation_reports SET status='open' WHERE id=$1", [touched!.id]);
    });

    it("leaves everything as it was, and the file can be applied again", async () => {
      const now = await shape();
      await w.script(ROLLBACK);
      const then = await shape(), template = new pg.Client({ connectionString: process.env["LOCAL_DB_URL"] });
      await template.connect();
      try {
        const untouched = async (sql: string) => (await template.query(sql)).rows;
        assert.deepEqual(then.functions, await untouched("SELECT proname, md5(prosrc) AS body FROM pg_proc WHERE proname IN ('read_reported_content_target','get_reported_content_removal_context','remove_reported_content','guard_reported_content_client_write') ORDER BY 1"));
        assert.deepEqual(then.checks, await untouched("SELECT conname, pg_get_constraintdef(oid) AS rule FROM pg_constraint WHERE conname IN ('moderation_reports_subject_type_check','shared_moments_status_check') ORDER BY 1"));
        assert.deepEqual(then.kinds, await untouched("SELECT enumlabel FROM pg_enum WHERE enumtypid='public.appeal_target_type'::regtype ORDER BY enumsortorder"));
        assert.deepEqual(then.guards, await untouched("SELECT tgrelid::regclass::text AS on_table FROM pg_trigger WHERE tgname='reported_content_client_guard' ORDER BY 1"));
      } finally { await template.end(); }
      assert.equal((await query("SELECT count(*)::int AS n FROM moderation_reports"))[0]!.n, 0, "what was only brought over goes");
      assert.equal((await query("SELECT count(*)::int AS n FROM highlight_reports"))[0]!.n, 5, "and is still where it was");
      await w.script(PROPOSAL);
      assert.deepEqual(await shape(), now);
      assert.equal((await query("SELECT count(*)::int AS n FROM moderation_reports"))[0]!.n, 4);
    });

    it("both stop when one of the functions is not the one they were written for", async () => {
      await w.script("CREATE OR REPLACE FUNCTION public.guard_reported_content_client_write() RETURNS trigger LANGUAGE plpgsql AS $x$ BEGIN RETURN NEW; END $x$");
      await assert.rejects(w.script(PROPOSAL), /PRECONDITION FAILED .*guard_reported_content_client_write/);
      await w.script("ROLLBACK");
      await refusal(/ROLLBACK REFUSED .*guard_reported_content_client_write.* was changed/);
    });
  });
});
