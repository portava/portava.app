/**
 * Who a report is about, for every kind of thing that can be reported, against the
 * real schema: an administrator who is one of these people reads nothing of it,
 * counts nothing of it and cannot act on it. A colleague can.
 *
 * The routes, supabase-js and PostgreSQL are real; PostgREST is postgrestSqlBridge.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";
import express from "express";
import pg from "pg";
import { _setReadLimit } from "../../lib/boundedReads.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { _setTestServiceClient } from "../../lib/supabase.js";
import { HAVE_DB, LOCAL_DB_URL, exec, rows, seedUser } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeEngine } from "./postgrestSqlBridge.js";

const skip = !HAVE_DB && "requires a disposable schema from scripts/local-db";
type Row = Record<string, any>;

const pool = HAVE_DB ? new pg.Pool({ connectionString: LOCAL_DB_URL, max: 4 }) : null;
const last = (r: pg.QueryResult | pg.QueryResult[]) => (Array.isArray(r) ? r.at(-1)! : r);
const engine: BridgeEngine = {
  query: async (sql) => last(await pool!.query(sql)).rows,
  async request(statements, role, claims) {
    const c = await pool!.connect();
    try {
      await c.query(`BEGIN; SET LOCAL ROLE ${role}; SET LOCAL TIME ZONE 'UTC'; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
      let out: pg.QueryResult | undefined;
      for (const s of statements) out = last(await c.query(s));
      await c.query("COMMIT");
      const v = out?.rows[0] ? Object.values(out.rows[0])[0] : null;
      return typeof v === "string" ? v : JSON.stringify(v ?? null);
    } catch (e) { await c.query("ROLLBACK"); throw e; } finally { c.release(); }
  },
};

/** `me` is the administrator in question, `colleague` another one, `author` and `reporter` two users. */
let me: string, colleague: string, author: string, reporter: string, listing: string;
let bridge: Bridge, server: Server, origin: string;
const errors: string[] = [];
const WORDS = "the words of the reporter";
const handles: Record<string, string> = {};

/** Synthetic rows without the triggers and foreign keys of the rest of the product. Removed after each test. */
const made: Array<[table: string, id: string]> = [];
const bare = (sql: string) => exec(`SET LOCAL session_replication_role = replica; ${sql}`, { single: true });
function put(table: string, row: Row): string {
  const full: Row = table === "trip_members" || /^(message_thread_members|event_roles)$/.test(table) ? row : { id: randomUUID(), ...row };
  const value = (v: unknown) => (v === null ? "NULL" : typeof v === "object" ? lit(JSON.stringify(v)) : lit(String(v)));
  bare(`INSERT INTO public.${table}(${Object.keys(full).join(",")}) VALUES(${Object.values(full).map(value).join(",")});`);
  const [key, id] = Object.entries(full)[0]!;
  made.push([`${table} ${key}`, String(id)]);
  return String(full.id ?? id);
}
const report = (type: string, thing: string, extra: Row = {}) => put("moderation_reports", { reporter_id: reporter, subject_type: type, subject_id: thing, category: "spam", details: WORDS, ...extra });
const legacy = (type: string, thing: string, extra: Row = {}) => put("reports", { reporter_id: reporter, target_type: type, target_id: thing, reason_code: "spam", reason_detail: WORDS, ...extra });

const thread = (row: Row = {}) => put("message_threads", row);
const inChat = (id: string, user: string, row: Row = {}) => put("message_thread_members", { thread_id: id, user_id: user, ...row });
const message = (id: string, sender: string) => put("messages", { thread_id: id, sender_id: sender, body: "synthetic" });

before(async () => {
  if (!HAVE_DB) return;
  me = seedUser("rpme"); colleague = seedUser("rpcolleague"); author = seedUser("rpauthor"); reporter = seedUser("rpreporter"); listing = randomUUID();
  bare(`UPDATE public.profiles SET role='admin' WHERE id IN ('${me}','${colleague}');
    INSERT INTO public.rent_buddy_profiles(id,user_id,display_name,city,status,admin_status) VALUES('${listing}','${me}','Synthetic','Testville','active','active');`);
  for (const r of rows<Row>(`SELECT id, handle FROM public.profiles WHERE id IN ('${me}','${colleague}')`)) handles[r.id] = r.handle;
  bridge = makeBridge(engine, { url: "https://reported-people.invalid", tokens: () => Object.fromEntries([me, colleague, author, reporter].map((id) => [id, id])) });
  _setTestServiceClient(bridge.client);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { info() {}, warn() {}, debug() {}, error: (o: object, m: string) => { errors.push(`${m} ${JSON.stringify(o)}`); } }; next(); });
  app.use("/api", (await import("../../routes/index.js")).default);
  app.use((await import("../../lib/errorEnvelope.js")).globalErrorHandler);
  server = createServer(app);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(() => { _resetRateLimit(); errors.length = 0; });
afterEach(() => {
  if (!HAVE_DB) return;
  _setReadLimit();
  bare(`${made.splice(0).map(([at, id]) => { const [table, key] = at.split(" "); return `DELETE FROM public.${table} WHERE ${key}='${id}';`; }).join("\n")}
    DELETE FROM public.media_dubbing_epochs e WHERE NOT EXISTS (SELECT 1 FROM public.media_assets a WHERE a.id = e.asset_id); -- a trigger writes one when a decision reaches the file
    DELETE FROM public.media_attachments m WHERE NOT EXISTS (SELECT 1 FROM public.media_assets a WHERE a.id = m.media_asset_id); -- with canonical media on, a post is attached to its file
    DELETE FROM public.moderation_actions WHERE performed_by IN ('${me}','${colleague}'); DELETE FROM public.user_account_states WHERE user_id='${author}';`);
});
after(async () => {
  if (!HAVE_DB) return;
  server.closeAllConnections();
  await new Promise((ok) => server.close(ok));
  _setTestServiceClient(null as any);
  bare(`DELETE FROM public.rent_buddy_profiles WHERE id='${listing}'; DELETE FROM public.notifications WHERE user_id IN ('${me}','${colleague}','${author}','${reporter}');`);
  exec(`DELETE FROM auth.users WHERE id IN ('${me}','${colleague}','${author}','${reporter}')`);
  await pool!.end();
});

async function call(who: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${origin}/api${path}`, {
    method, signal: AbortSignal.timeout(30_000), headers: { authorization: `Bearer ${who}`, "content-type": "application/json", connection: "close" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }),
  });
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as Row };
}
const ok = async (who: string, path: string) => { const r = await call(who, "GET", path); assert.equal(r.status, 200, r.text); return r.body; };
async function withFault<T>(fault: Parameters<Bridge["faults"]["push"]>[0], run: () => Promise<T>): Promise<T> {
  bridge.faults.push(fault);
  try { return await run(); } finally { bridge.faults.splice(bridge.faults.indexOf(fault), 1); }
}
const failing = (...targets: string[]) => (q: { method: string; target: string }) =>
  q.method === "GET" && targets.includes(q.target) ? { status: 500, body: { code: "57014", message: "canceling statement" } } : null;
/** The same client, except that reads of `table` never answer. */
async function whileHanging<T>(table: string, run: () => Promise<T>): Promise<T> {
  const mute = (builder: any): any => new Proxy(builder, { get: (b, key) => key === "then" ? () => {} : typeof b[key] === "function" ? (...a: any[]) => mute(b[key](...a)) : b[key] });
  _setTestServiceClient(new Proxy(bridge.client, { get: (c: any, key) => key !== "from" ? c[key] : (t: string) => (t === table ? mute(c.from(t)) : c.from(t)) }));
  try { return await run(); } finally { _setTestServiceClient(bridge.client); }
}

const modern = async (who: string, id: string) => (await ok(who, "/admin/moderation/reports?limit=100")).reports.find((r: Row) => r.id === id) as Row | undefined;
const old = async (who: string, id: string) => (await ok(who, "/admin/reports?view=all&limit=100")).reports.find((r: Row) => r.id === id) as Row | undefined;

// ── every kind ───────────────────────────────────────────────────────────────

/** [what, is the administrator a person of it, its type, the thing]. `both`: the older table takes this kind too. */
type Kind = [what: string, mine: boolean, type: string, thing: () => string, only?: "modern" | "legacy"];
const chatOfOthers = () => { const t = thread({ created_by: author }); inChat(t, author); inChat(t, reporter); return t; };
const eventWith = (roles: Array<[string, string]> = [], chat: string | null = null) => {
  const e = put("events", { title: "synthetic", host_id: author, chat_thread_id: chat });
  for (const [user, role] of roles) put("event_roles", { event_id: e, user_id: user, role });
  return e;
};
const tripWith = (status: string | null, role = "member") => { const t = put("trips", { owner_id: author, title: "synthetic", destination_city: "Testville" }); put("trip_members", { trip_id: t, user_id: me, role, status }); return t; };
const myPost = () => put("posts", { author_id: me, content: "synthetic" });
const otherPost = () => put("posts", { author_id: author, content: "synthetic" });
const media = (row: Row) => put("media_assets", { owner_user_id: author, uploader_user_id: author, storage_bucket: "x", storage_path: randomUUID(), media_type: "image", mime_type: "image/png", width: 1, height: 1, ...row });
const KINDS: Kind[] = [
  ["a chat they are in", true, "thread", () => { const t = chatOfOthers(); inChat(t, me); return t; }, "legacy"],
  ["a chat they left", true, "thread", () => { const t = chatOfOthers(); inChat(t, me, { left_at: "2026-01-01T00:00:00Z" }); return t; }, "legacy"],
  ["a chat they were removed from", true, "thread", () => { const t = chatOfOthers(); inChat(t, me, { removed_at: "2026-01-01T00:00:00Z", left_at: "2026-01-01T00:00:00Z" }); return t; }, "legacy"],
  ["a chat they started and have no row in", true, "thread", () => thread({ created_by: me }), "legacy"],
  ["the chat of their circle", true, "thread", () => thread({ thread_type: "circle", circle_owner_id: me }), "legacy"],
  ["a chat whose member row is gone, with a message of theirs", true, "thread", () => { const t = chatOfOthers(); message(t, me); return t; }, "legacy"],
  ["the chat of an event that banned them", true, "thread", () => { const t = chatOfOthers(); eventWith([[me, "banned"]], t); return t; }, "legacy"],
  ["the chat of an event whose host removed them", true, "thread", () => { const t = chatOfOthers(); put("event_activity_log", { event_id: eventWith([], t), action: "attendee_removed", metadata: { targetUserId: me } }); return t; }, "legacy"],
  ["a chat of other people", false, "thread", chatOfOthers, "legacy"],
  ["the chat of an event that removed somebody else", false, "thread", () => { const t = chatOfOthers(); put("event_activity_log", { event_id: eventWith([[reporter, "banned"]], t), action: "attendee_removed", metadata: { targetUserId: author } }); return t; }, "legacy"],
  ["a message of theirs", true, "message", () => message(chatOfOthers(), me)],
  ["somebody else's message in a chat they are in", true, "message", () => { const t = chatOfOthers(); inChat(t, me); return message(t, author); }],
  ["somebody else's message in a chat they left", true, "message", () => { const t = chatOfOthers(); inChat(t, me, { left_at: "2026-01-01T00:00:00Z" }); return message(t, author); }],
  ["a message in a chat of other people", false, "message", () => message(chatOfOthers(), author)],
  ["their post", true, "post", myPost], ["somebody else's post", false, "post", otherPost],
  ["their comment", true, "comment", () => put("posts_comments", { post_id: otherPost(), user_id: me, body: "synthetic" })],
  ["somebody else's comment under their post", false, "comment", () => put("posts_comments", { post_id: myPost(), user_id: author, body: "synthetic" })],
  ["their review", true, "review", () => put("reviews", { reviewer_id: me, entity_type: "place", entity_id: randomUUID(), rating: 3 })],
  ["their media", true, "media", () => media({ owner_user_id: me })], ["media they uploaded for somebody", true, "media", () => media({ uploader_user_id: me })], ["somebody else's media", false, "media", () => media({})],
  ["the media of their post", true, "post_media", () => put("post_media", { post_id: myPost(), user_id: me, media_type: "image", mime_type: "image/png" }), "legacy"],
  ["their gem", true, "hidden_gem", () => put("hidden_gems", { name: "synthetic", category: "food", city: "Testville", submitted_by: me }), "legacy"],
  ["their Buddy listing", true, "buddy_listing", () => listing, "modern"], ["their Buddy listing, named by the user", true, "buddy_listing", () => me, "modern"],
  ["their profile", true, "profile", () => me, "legacy"], ["themselves", true, "user", () => me], ["somebody else", false, "user", () => author],
  ["a trip of theirs", true, "trip", () => put("trips", { owner_id: me, title: "synthetic", destination_city: "Testville" }), "legacy"],
  ["a trip they are on", true, "trip", () => tripWith("accepted"), "legacy"], ["a trip they were removed from", true, "trip", () => tripWith("removed"), "legacy"], ["a trip they run with the owner", true, "trip", () => tripWith("accepted", "co_host"), "legacy"],
  ["a trip that only invited them", false, "trip", () => tripWith("invited"), "legacy"],
  ["an event they co-host", true, "event", () => { const e = eventWith(); put("event_cohosts", { event_id: e, user_id: me }); return e; }],
  ["an event they moderate", true, "event", () => eventWith([[me, "moderator"]])], ["an event that banned them", false, "event", () => eventWith([[me, "banned"]])],
  ["a place", false, "place", () => randomUUID()], // the newer queue answers 409 on review: it records an action against a person, and there is none
];
describe("a report of each kind", { skip }, () => {
  for (const [what, mine, type, thing, only] of KINDS) {
    it(`${what}: ${mine ? "kept from them, whoever else is in it" : "theirs to read"}`, async () => {
      const id = thing();
      for (const [file, find, review, named] of [[report, modern, (r: string) => [`/admin/moderation/reports/${r}/review`, { decision: "dismissed" }], "moderation_reports"],
        [legacy, old, (r: string) => [`/admin/reports/${r}/dismiss`, {}], "reports"]] as const) {
        if (only && only !== (file === report ? "modern" : "legacy")) continue;
        const at = file(type, id);
        const theirs = await find(colleague, at);
        assert.equal(theirs?.reporter_id, reporter, `${named}: a colleague reads it`);
        assert.equal((await find(me, at))?.reporter_id, mine ? undefined : reporter, named);
        const [path, body] = review(at) as [string, Row];
        const tried = await call(me, "POST", path, body);
        assert.equal(tried.status, mine ? 404 : type === "place" && file === report ? 409 : 200, `${named}: ${tried.text}`);
        if (mine) assert.equal((await call(colleague, "POST", path, body)).status, 200);
      }
    });
  }

  it("the number of reports in the lists is the number the administrator may know", async () => {
    const t = chatOfOthers(); inChat(t, me);
    const totals = async (who: string) => [(await ok(who, "/admin/reports")).total, (await ok(who, "/admin/moderation/reports")).total];
    const before = [await totals(me), await totals(colleague)];
    legacy("thread", t); report("message", message(t, author)); legacy("thread", chatOfOthers());
    const [mine, theirs] = [await totals(me), await totals(colleague)];
    assert.deepEqual([mine.map((n, i) => n - before[0]![i]!), theirs.map((n, i) => n - before[1]![i]!)], [[1, 0], [2, 1]]);
  });

  it("who is in a chat cannot be read: the lists are refused, and nothing is changed", async () => {
    const t = chatOfOthers(), a = legacy("thread", t), b = report("message", message(t, author));
    for (const table of ["message_thread_members", "message_threads", "messages", "events"]) {
      await withFault(failing(table), async () => {
        for (const path of ["/admin/reports", "/admin/moderation/reports", `/admin/users/${reporter}/summary`]) assert.equal((await call(me, "GET", path)).status, 500, `${table} ${path}`);
        assert.deepEqual([(await call(me, "POST", `/admin/reports/${a}/resolve`, { action: "none" })).status, (await call(me, "POST", `/admin/moderation/reports/${b}/review`, { decision: "dismissed" })).status], [503, 503], table);
      });
    }
    assert.deepEqual(rows<Row>(`SELECT status FROM public.reports WHERE id='${a}' UNION ALL SELECT status FROM public.moderation_reports WHERE id='${b}'`).map((r) => r.status), ["open", "open"]);
    assert.equal((await modern(me, b))!.reporter_id, reporter);
  });

  it("a message whose row is gone: its chat comes from the report or from its evidence; without either, nobody is named", async () => {
    const mine = chatOfOthers(); inChat(mine, me, { left_at: "2026-01-01T00:00:00Z" });
    const other = chatOfOthers(), gone = randomUUID();
    const named = report("message", gone, { thread_id: mine }), free = report("message", gone, { thread_id: other }), bare_ = report("message", gone);
    assert.deepEqual([await modern(me, named), (await modern(me, free))!.reporter_id], [undefined, reporter]);
    const hidden = (await modern(me, bare_))!;
    assert.deepEqual([hidden.reporter_id, hidden.details, hidden.ownerUnknown], [null, null, true]);
    assert.ok(errors.some((e) => /nobody can say whom/.test(e) && e.includes(bare_)), "and it is logged");

    const proven = legacy("message", gone), proves = legacy("message", gone), unproven = legacy("message", gone);
    put("telegraph_report_evidence", { report_id: proven, target_type: "message", target_id: gone, thread_id: mine, author_id: author });
    put("telegraph_report_evidence", { report_id: proves, target_type: "message", target_id: gone, thread_id: other, author_id: author });
    assert.deepEqual([await old(me, proven), (await old(me, proves))!.reporter_id], [undefined, reporter]);
    const row = (await old(me, unproven))!;
    assert.deepEqual([row.reporter_id, row.reason_detail, row.ownerUnknown], [null, null, true]);
    // The record of the person who reported names the reporter by itself: there it is left out.
    const filed = (who: string) => ok(who, `/admin/users/${reporter}/summary`).then((b) => [unproven, proven, proves].map((id) => JSON.stringify(b).includes(id)));
    assert.deepEqual([await filed(me), await filed(colleague)], [[false, false, true], [false, true, true]]);
    const missing = (q: any) => (q.target === "telegraph_report_evidence" ? { status: 404, body: { code: "PGRST205", message: "Could not find the table 'public.telegraph_report_evidence' in the schema cache" } } : null);
    assert.equal((await withFault(missing, () => old(me, proven)))!.reporter_id, null, "a database without the table has no evidence");
  });

  it("a stranger reports their listing through the app's own route", async () => {
    const sent = await call(reporter, "POST", "/moderation/report", { subjectType: "buddy_listing", subjectId: listing, category: "harassment", details: WORDS });
    assert.ok(sent.status < 300, sent.text);
    const id = rows<Row>(`SELECT id FROM public.moderation_reports WHERE reporter_id='${reporter}' AND subject_id='${listing}'`)[0]!.id;
    made.push(["moderation_reports id", id]);
    assert.deepEqual([await modern(me, id), (await modern(colleague, id))?.reporter_id], [undefined, reporter]);
  });

  it("a report of a chat that every administrator is in stays hidden, and the log says that nobody can read it", async () => {
    const t = chatOfOthers(); inChat(t, me);
    const id = legacy("thread", t);
    const seen = () => errors.filter((e) => /NO OTHER active administrator/.test(e) && e.includes(id)).length;
    // The other administrators on this database belong to other suites.
    const two = (q: any) => (q.method === "GET" && q.target === "profiles" && q.params.get("role") === "eq.admin"
      ? { status: 200, body: [me, colleague].map((a) => ({ id: a, account_status: "active", user_account_states: [] })) } : null);
    await withFault(two, async () => {
      assert.equal(await old(me, id), undefined);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(seen(), 0, "the colleague can read it");
      inChat(t, colleague);
      assert.equal(await old(me, id), undefined);
      for (let n = 0; n < 60 && seen() === 0; n++) await new Promise((r) => setTimeout(r, 50));
      assert.equal(seen(), 1);
    });
  });
});

// ── the reports that have a table of their own ───────────────────────────────

describe("the other queues of reports", { skip }, () => {
  it("a wrong place on their own post: neither listed, counted nor resolved by them", async () => {
    const place = (post: string) => put("place_mismatch_reports", { post_id: post, reporter_id: reporter, reason: WORDS });
    const before = [(await ok(me, "/admin/place-mismatch-reports")).total, (await ok(colleague, "/admin/place-mismatch-reports")).total];
    const own = place(myPost()), other = place(otherPost());
    const [mine, theirs] = [await ok(me, "/admin/place-mismatch-reports?limit=100"), await ok(colleague, "/admin/place-mismatch-reports?limit=100")];
    const has = (b: Row) => [own, other].map((id) => b.reports.some((r: Row) => r.id === id));
    assert.deepEqual([has(mine), has(theirs), mine.total - before[0], theirs.total - before[1]], [[false, true], [true, true], 1, 2]);
    const resolve = (id: string, who = me) => call(who, "POST", `/admin/place-mismatch-reports/${id}/resolve`, { action: "reject" });
    const [refused, missing] = [await resolve(own), await resolve(randomUUID())];
    assert.deepEqual([refused.status, refused.text], [404, missing.text]);
    assert.equal((await withFault(failing("posts"), () => resolve(other))).status, 500);
    assert.deepEqual([(await resolve(other)).status, (await resolve(own, colleague)).status], [200, 200]);
  });

  it("their own gem: the number of reports is told to neither its author nor a visitor, and they do not decide on it", async () => {
    const gem = (by: string, row: Row = {}) => put("hidden_gems", { name: "synthetic", category: "food", city: "Testville", submitted_by: by, status: "active", report_count: 4, sensitivity_level: "protected", ...row });
    const own = gem(me), other = gem(author), nobody = put("hidden_gems", { name: "synthetic", category: "food", city: "Testville", status: "active", report_count: 4 });
    for (const path of ["/admin/hidden-gems/reported", "/admin/hidden-gems/sensitive-gems"]) {
      const list = async (who: string) => (await ok(who, path)).gems.map((g: Row) => g.id);
      const [mine, theirs] = [await list(me), await list(colleague)];
      assert.deepEqual([mine.includes(own), mine.includes(other), theirs.includes(own)], [false, true, true], path);
      if (path.endsWith("reported")) assert.ok(mine.includes(nobody));
    }
    const flag = (q: any) => (q.method === "GET" && q.target === "feature_flags" && q.params.get("flag") === "eq.hidden_gems_enabled" ? { status: 200, body: { enabled: true } } : null);
    for (const who of [me, reporter]) {
      const read = await withFault(flag, () => call(who, "GET", `/hidden-gems/${who === me ? own : nobody}`));
      assert.deepEqual([read.status, "report_count" in (read.body.gem ?? { report_count: 0 })], [200, false], read.text);
    }
    const resolve = (id: string) => call(me, "POST", `/admin/hidden-gems/${id}/resolve-report`, { outcome: "dismissed" });
    const [refused, missing] = [await resolve(own), await resolve(randomUUID())];
    assert.deepEqual([refused.status, refused.text], [404, missing.text]);
    assert.equal(rows<Row>(`SELECT report_count FROM public.hidden_gems WHERE id='${own}'`)[0]!.report_count, 4);
    assert.equal((await resolve(other)).status, 200);
  });
});

describe("what waits for a decision, and is their own", { skip }, () => {
  const measures = (id: string) => rows<Row>(`SELECT action_type, performed_by FROM public.moderation_actions WHERE metadata->>'target_id' = '${id}' ORDER BY created_at`).map((r) => [r.action_type, r.performed_by]);
  const refusedAs = async (error: string, answer: Promise<{ status: number; body: Row; text: string }>, what: string) => { const { status, body, text } = await answer; assert.deepEqual([status, body.error], [403, error], `${what}: ${text}`); };

  it("a photo of their own: only a colleague approves, rejects, flags or deletes it", async () => {
    const photo = (by: string) => {
      const at = { storage_bucket: "post-media", storage_path: `${by}/${randomUUID()}.jpg`, media_type: "image", mime_type: "image/jpeg", processing_status: "ready", width: 8, height: 8 };
      const asset = put("media_assets", { ...at, owner_user_id: by, uploader_user_id: by, moderation_status: "limited" });
      return { asset, id: put("post_media", { ...at, post_id: by === me ? myPost() : otherPost(), user_id: by, public_url: `post-media/${at.storage_path}`, moderation_status: "flagged" }) };
    };
    const now = ({ id, asset }: { id: string; asset: string }) => [rows<Row>(`SELECT moderation_status, deleted_at FROM public.post_media WHERE id='${id}'`)[0], rows<Row>(`SELECT moderation_status FROM public.media_assets WHERE id='${asset}'`)[0], measures(id)];
    const decide = (who: string, id: string, action: string) => call(who, "POST", `/admin/media/${id}/moderate`, { target: "post_media", action, reason: "synthetic" });
    const own = photo(me), before = now(own);
    for (const action of ["approve", "reject", "flag", "delete"]) {
      await refusedAs("own_media", decide(me, own.id, action), action);
      assert.deepEqual(now(own), before, action);
      assert.equal((await withFault(failing("post_media"), () => decide(me, own.id, action))).status, 500, `${action}: whose it is cannot be read`);
      assert.deepEqual(now(own), before, action);
      assert.equal((await decide(me, randomUUID(), action)).status, 404, `${action}: there is none`);
    }
    for (const [who, whose] of [[colleague, me], [me, author]] as const) for (const action of ["approve", "reject", "flag", "delete"]) {
      const one = photo(whose), answer = await decide(who, one.id, action);
      assert.equal(answer.status, 200, `${action}: ${answer.text}`);
      assert.deepEqual(measures(one.id), [[action === "approve" ? "content_approved" : action === "flag" ? "content_flagged" : "content_removed", who]]);
    }
  });

  it("a hidden gem of their own: it is in neither list for them, and only a colleague approves, rejects or merges it", async () => {
    const gem = (by: string | null, row: Row = {}) => put("hidden_gems", { name: "synthetic", category: "food", city: "Testville", submitted_by: by, status: "pending", ...row });
    const lists = async (who: string) => { const media = await ok(who, "/admin/media/gems-pending?limit=100"); return { ids: [media.items, (await ok(who, "/admin/hidden-gems/pending")).queue].map((l: Row[]) => l.map((g) => g.id)), total: media.pagination.total }; };
    const earlier = [(await lists(me)).total, (await lists(colleague)).total];
    const own = gem(me), other = gem(author), nobodys = gem(null), active = gem(author, { status: "active" });
    const [mine, theirs] = [await lists(me), await lists(colleague)], has = (ids: string[]) => [own, other, nobodys].map((id) => ids.includes(id));
    assert.deepEqual([mine.ids.map(has), theirs.ids.map(has)], [[[false, true, true], [false, true, true]], [[true, true, true], [true, true, true]]]);
    assert.deepEqual([mine.total - earlier[0], theirs.total - earlier[1]], [2, 3]);

    const now = (id: string) => [rows<Row>(`SELECT status, merged_into, verification_level FROM public.hidden_gems WHERE id='${id}'`)[0], measures(id), rows<Row>(`SELECT 1 FROM public.hidden_gem_verifications WHERE gem_id='${id}'`).length];
    const decide = (who: string, id: string, action: string) => call(who, "POST", `/admin/media/${id}/moderate`, { target: "hidden_gem", action, reason: "synthetic" });
    const verify = (who: string, id: string, result: string) => call(who, "POST", `/admin/hidden-gems/${id}/verify`, { result });
    const merge = (who: string, id: string, canonicalGemId: string) => call(who, "POST", `/admin/hidden-gems/${id}/merge`, { canonicalGemId });
    const before = [now(own), now(other)];
    for (const [what, act] of [
      ...["approve", "reject", "flag"].map((action) => [action, () => decide(me, own, action)] as const),
      ...["approved", "rejected", "hidden"].map((result) => [result, () => verify(me, own, result)] as const),
      ["merged into another", () => merge(me, own, active)] as const, ["another merged into it", () => merge(me, other, own)] as const,
    ]) {
      await refusedAs("own_gem", act(), what);
      assert.equal((await withFault(failing("hidden_gems"), act)).status, 500, `${what}: whose it is cannot be read`);
      assert.deepEqual([now(own), now(other)], before, what);
    }
    assert.deepEqual([(await decide(me, randomUUID(), "approve")).status, (await verify(me, randomUUID(), "approved")).status, (await merge(me, randomUUID(), active)).status], [404, 404, 404]);

    const status = (id: string) => rows<Row>(`SELECT status FROM public.hidden_gems WHERE id='${id}'`)[0]!.status;
    for (const [who, whose] of [[colleague, me], [me, author]] as const) {
      const [approved, rejected, verified, merged] = [gem(whose), gem(whose), gem(whose), gem(whose)];
      for (const answer of [await decide(who, approved, "approve"), await decide(who, rejected, "reject"), await verify(who, verified, "approved"), await merge(who, merged, active)]) assert.equal(answer.status, 200, answer.text);
      assert.deepEqual([approved, rejected, verified, merged].map(status), ["active", "hidden", "active", "merged"]);
      assert.deepEqual([measures(approved), measures(rejected)], [[["content_approved", who]], [["content_removed", who]]]);
    }
  });
});

// ── what it costs, and what is said when something fails ─────────────────────

describe("an administrator with very many reports about them", { skip }, () => {
  it("still reads every list: what is kept is left out, the pages are full and the total is right", async () => {
    const before = [(await ok(me, "/admin/reports")).total, (await ok(me, "/admin/moderation/reports")).total];
    // 700 about them, and 60 about somebody else, all mixed. The reads go by 500.
    for (const [table, type, id] of [["reports", "target_type", "target_id"], ["moderation_reports", "subject_type", "subject_id"]] as const) {
      bare(`INSERT INTO public.${table}(id,reporter_id,${type},${id},${table === "reports" ? "reason_code,reason_detail" : "category,details"},created_at)
        SELECT gen_random_uuid(),'${reporter}','user',(CASE WHEN n % 13 = 0 THEN '${author}' ELSE '${me}' END)${table === "reports" ? "::uuid" : ""},'spam',n::text,now() + n * interval '1 second' FROM generate_series(1,760) n;`);
    }
    try {
      let longest = 0; // an address with hundreds of ids in it is refused before it reaches the database
      await withFault((q: any) => { for (const v of q.params.values()) longest = Math.max(longest, v.length); return null; }, async () => {
       for (const [n, path] of ["/admin/reports", "/admin/moderation/reports"].entries()) {
        const others = 58; // 760 / 13
        const first = await ok(me, `${path}?limit=50&page=1`), second = await ok(me, `${path}?limit=50&page=2`);
        assert.equal(first.total, before[n] + others, path);
        assert.ok(!JSON.stringify([first, second]).includes(me), path);
        const numbers = [...first.reports, ...second.reports].filter((r: Row) => r.reporter_id === reporter).map((r: Row) => Number(r.reason_detail ?? r.details));
        assert.deepEqual([first.reports.length, numbers.slice(0, others)], [50, Array.from({ length: others }, (_, i) => 754 - 13 * i)], `${path}: each once and in order`);
       }
      });
      assert.ok(longest > 1_000 && longest < 7_000, `${longest} characters of ids`);
      const filed = JSON.stringify(await ok(me, `/admin/users/${reporter}/summary`));
      assert.ok(filed.includes(author) && !filed.includes(me), "the record of the reporter");
    } finally {
      bare(`DELETE FROM public.reports WHERE reporter_id='${reporter}'; DELETE FROM public.moderation_reports WHERE reporter_id='${reporter}';`);
    }
  });
});

describe("a read that hangs or fails", { skip }, () => {
  it("their bookings or their profile never answer: the usual error, in time", async () => {
    _setReadLimit(250);
    const id = legacy("user", author);
    for (const table of ["rent_buddy_bookings", "rent_buddy_profiles"]) {
      await whileHanging(table, async () => {
        const started = performance.now();
        const got = [await call(me, "GET", "/admin/reports"), await call(me, "GET", "/rent-a-buddy/admin/support/reports"), await call(me, "POST", `/admin/reports/${id}/dismiss`)];
        assert.deepEqual(got.map((r) => r.status), [500, 500, 503], table);
        assert.ok(performance.now() - started < 5_000, table);
      });
    }
    assert.equal(rows<Row>(`SELECT status FROM public.reports WHERE id='${id}'`)[0]!.status, "open");
    assert.equal((await call(me, "POST", `/admin/reports/${id}/dismiss`)).status, 200);
  });

  it("a measure that cites a report about them gets the answer of a report that does not exist", async () => {
    const t = chatOfOthers(); inChat(t, me);
    const about = report("message", message(t, author), { subject_user_id: author }), free = report("user", author, { subject_user_id: author });
    const warn = (who: string, cited: string) => call(who, "POST", `/admin/users/${author}/warn`, { reason: "synthetic", report_id: cited });
    const [refused, missing] = [await warn(me, about), await warn(me, randomUUID())];
    assert.deepEqual([refused.status, refused.text], [404, missing.text]);
    const blind = await withFault(failing("message_thread_members"), () => warn(me, about));
    assert.ok(blind.status >= 500, blind.text);
    assert.equal(rows(`SELECT 1 FROM public.moderation_actions WHERE target_user_id='${author}'`).length, 0, "nothing was recorded");
    assert.deepEqual([(await warn(me, free)).status, (await warn(colleague, about)).status], [201, 201]);
  });
});
