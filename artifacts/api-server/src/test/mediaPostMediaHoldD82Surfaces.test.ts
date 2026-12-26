import { activeMediaAccountRead } from "./helpers/mediaAccountReadFixture.js";
/**
 * census-media MD269 (a), lead ruling D-82: the same hold on the two other
 * writers of a post's media. Only `POST /posts` and `PATCH /posts/:id` were gated
 * at first (mediaPostMediaHoldD82.test.ts):
 *
 *   A. POST /events/:id/posts (`event_posts.media_urls`);
 *   B. POST and PATCH /admin/portava/posts (the official account's posts).
 *
 * In each: with the moderation stage on, held media ⇒ 409 and nothing written;
 * an unreadable media state ⇒ 503 and nothing written; cleared media is written;
 * with the stage off nothing is read and the write goes through as before.
 *
 * Run (the package test line sets the storage origin): pnpm test, or
 *   SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy node --import tsx/esm --test src/test/mediaPostMediaHoldD82Surfaces.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { MEDIA_MODERATION_STAGE_FLAG } from "../lib/media/vendors/mediaVendorStages.js";
import { _setTestClient } from "../lib/http.js";
import eventsRouter from "../routes/events.js";
import adminPortavaPostsRouter from "../routes/adminPortavaPosts.js";

/** The storage origin the package test line configures (appStorageUrlInfo accepts public URLs on that origin only). */
const SUPABASE = "http://127.0.0.1:9";
const HOST = "a0000000-0000-4000-8000-0000000000a1";
const ADMIN = "a0000000-0000-4000-8000-0000000000ad";
const PORTAVA = "a0000000-0000-4000-8000-0000000000f0";
const EVENT = "e0000000-0000-4000-8000-0000000000e1";
const POST = "b0000000-0000-4000-8000-0000000000b1";
const HELD_PATH = `${ADMIN}/held.jpg`;
const CLEAR_PATH = `${ADMIN}/clear.jpg`;
const ofHost = (ref: string) => ref.replace(ADMIN, HOST); const url = (path: string) => `${SUPABASE}/storage/v1/object/public/post-media/${path}`;

type Row = Record<string, any>;

/** A small in-memory client: staged tables, recorded writes, a failing media_assets read on request. */
function fakeClient(opts: { stageOn: boolean; assetsFail?: boolean }) {
  const tables: Record<string, Row[]> = {
    feature_flags: opts.stageOn ? [{ flag: MEDIA_MODERATION_STAGE_FLAG, enabled: true }] : [],
    media_assets: [
      ...[HELD_PATH, ofHost(HELD_PATH)].map((storage_path) => ({ storage_bucket: "post-media", storage_path, moderation_status: "limited" })),
      ...[CLEAR_PATH, ofHost(CLEAR_PATH)].map((storage_path) => ({ storage_bucket: "post-media", storage_path, moderation_status: "active" })),
    ],
    events: [{ id: EVENT, host_id: HOST, state: "open", attendee_comments_enabled: true }],
    event_roles: [],
    event_rsvps: [],
    profiles: [
      { id: ADMIN, role: "admin" },
      { id: PORTAVA, handle: "portava", is_official: true },
    ],
    posts: [{ id: POST, author_id: PORTAVA, post_status: "pending_delay", status: "active" }],
    event_posts: [],
    user_account_states: [],
  };
  const writes: Array<{ table: string; op: string; row: Row }> = [];
  const reads: string[] = [];
  const tokens: Record<string, string> = { "tok-host": HOST, "tok-admin": ADMIN };
  function from(table: string) {
    const filters: Array<(r: Row) => boolean> = [];
    let op: "read" | "insert" | "update" = "read";
    let payload: Row | null = null;
    const rows = () => (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
    const result = (single: boolean) => {
      if (op === "read") {
        reads.push(table);
        if (table === "media_assets" && opts.assetsFail) return { data: null, error: { code: "57014", message: "statement timeout" } };
        const rs = rows();
        return { data: single ? rs[0] ?? null : rs, error: null };
      }
      if (op === "insert") {
        const row = { id: `${table}-new`, created_at: new Date().toISOString(), ...payload };
        writes.push({ table, op, row }); (tables[table] ??= []).push(row);
        return { data: single ? row : [row], error: null };
      }
      const hit = rows();
      for (const r of hit) Object.assign(r, payload);
      writes.push({ table, op, row: payload ?? {} });
      return { data: single ? hit[0] ?? null : hit, error: null };
    };
    const b: any = {
      select() { return b; },
      insert(r: Row) { op = "insert"; payload = r; return b; },
      update(p: Row) { op = "update"; payload = p; return b; },
      eq(c: string, v: any) { filters.push((r) => r[c] === v); return b; },
      neq(c: string, v: any) { filters.push((r) => r[c] !== v); return b; },
      in(c: string, v: any[]) { filters.push((r) => v.includes(r[c])); return b; },
      is() { return b; }, not() { return b; }, or() { return b; }, order() { return b; }, limit() { return b; }, range() { return b; },
      gte() { return b; }, lte() { return b; }, gt() { return b; }, lt() { return b; },
      maybeSingle() { return Promise.resolve(result(true)); },
      single() { return Promise.resolve(result(true)); },
      then(onF: any, onR: any) { return Promise.resolve(result(false)).then(onF, onR); },
    };
    return b;
  }
  const client: any = {
    from,
    rpc: async (name: string, args: { p_actor_id: string; p_upload_paths: string[]; p_user?: unknown }) => {
      if (name === "account_recovery_status") return activeMediaAccountRead(name,args);
      if (name !== "create_official_post_with_media") throw new Error(`Unexpected RPC: ${name}`);
      if (args.p_actor_id !== ADMIN || args.p_upload_paths.some(path => !path.startsWith(`${ADMIN}/`))) {
        return { data: null, error: { message: "official_media_not_owned" } };
      }
      const post = { id: POST, author_id: PORTAVA, post_status: "published", status: "active" };
      writes.push({ table: "posts", op: "insert", row: post });
      return { data: { post }, error: null };
    },
    auth: { getUser: async (t: string) => (tokens[t] ? { data: { user: { id: tokens[t] } }, error: null } : { data: { user: null }, error: { message: "invalid" } }) },
    writes, reads,
  };
  return client;
}

async function serve(router: any, client: any) {
  _setTestClient(client, true);
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => { req.log = { error() {}, info() {}, warn() {} }; next(); });
  app.use("/api", router);
  const server = http.createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as { port: number };
  return { base: `http://127.0.0.1:${port}`, close: () => { server.closeAllConnections(); server.close(); } };
}

async function send(base: string, method: string, path: string, token: string, body: unknown) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, connection: "close" }, body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

const wrote = (c: any, table: string) => c.writes.filter((w: any) => w.table === table).length;

describe("A. POST /events/:id/posts", () => {
  const post = (c: any, mediaUrls: string[]) => serve(eventsRouter, c).then(async (s) => {
    try { return await send(s.base, "POST", `/api/events/${EVENT}/posts`, "tok-host", { body: "see you there", mediaUrls: mediaUrls.map(ofHost) }); } finally { s.close(); }
  });

  it("stage ON + held media ⇒ 409 and no event_posts row", async () => {
    const c = fakeClient({ stageOn: true });
    const r = await post(c, [url(CLEAR_PATH), url(HELD_PATH)]);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "conflict");
    assert.equal(wrote(c, "event_posts"), 0);
  });

  it("stage ON + an unreadable media state ⇒ 503 and no row", async () => {
    const c = fakeClient({ stageOn: true, assetsFail: true });
    const r = await post(c, [url(CLEAR_PATH)]);
    assert.equal(r.status, 503);
    assert.equal(r.body.error, "degraded_unavailable");
    assert.equal(wrote(c, "event_posts"), 0);
  });

  it("stage ON + cleared media ⇒ 201, written", async () => {
    const c = fakeClient({ stageOn: true });
    const r = await post(c, [url(CLEAR_PATH)]);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(wrote(c, "event_posts"), 1);
  });

  it("stage OFF ⇒ the held file is written exactly as before, and no media state is read", async () => {
    const c = fakeClient({ stageOn: false });
    const r = await post(c, [url(HELD_PATH)]);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(wrote(c, "event_posts"), 1);
    assert.ok(!c.reads.includes("media_assets"));
  });
});

describe("B. /admin/portava/posts", () => {
  const create = (c: any, mediaUrls: string[]) => serve(adminPortavaPostsRouter, c).then(async (s) => {
    try { return await send(s.base, "POST", "/api/admin/portava/posts", "tok-admin", { content: "official", mediaUrls }); } finally { s.close(); }
  });
  const edit = (c: any, mediaUrls: string[]) => serve(adminPortavaPostsRouter, c).then(async (s) => {
    try { return await send(s.base, "PATCH", `/api/admin/portava/posts/${POST}`, "tok-admin", { mediaUrls }); } finally { s.close(); }
  });

  it("POST: stage ON + held ⇒ 409 and no posts row; unreadable ⇒ 503 and no row; cleared ⇒ 201", async () => {
    let c = fakeClient({ stageOn: true });
    let r = await create(c, [url(HELD_PATH)]);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(wrote(c, "posts"), 0);
    c = fakeClient({ stageOn: true, assetsFail: true });
    r = await create(c, [url(CLEAR_PATH)]);
    assert.equal(r.status, 503);
    assert.equal(wrote(c, "posts"), 0);
    c = fakeClient({ stageOn: true });
    r = await create(c, [url(CLEAR_PATH)]);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(wrote(c, "posts"), 1);
  });

  it("a foreign upload is refused even with the moderation stage off", async () => {
    const c = fakeClient({ stageOn: false });
    const r = await create(c, [url(`${HOST}/foreign.jpg`)]);
    assert.equal(r.status, 403);
    assert.equal(wrote(c, "posts"), 0);
  });
  it("POST: stage OFF ⇒ written as before", async () => {
    const c = fakeClient({ stageOn: false });
    const r = await create(c, [url(HELD_PATH)]);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.ok(!c.reads.includes("media_assets"));
  });

  it("PATCH: held uploads are refused; new uploads must be attached at creation; removing media is allowed", async () => {
    let c = fakeClient({ stageOn: true });
    let r = await edit(c, [url(HELD_PATH)]);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(wrote(c, "posts"), 0);
    c = fakeClient({ stageOn: true });
    r = await edit(c, [url(CLEAR_PATH)]);
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(wrote(c, "posts"), 0);
    r = await edit(c, []);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(c.writes.some((w: any) => w.table === "posts" && Array.isArray(w.row.media_urls)), true, "the edit removes the attachments");
  });

  it("verifier N3: admin media refs are validated like every post's (appMediaRef) — an arbitrary string is a 400 and nothing is written", async () => {
    for (const bad of ["not-a-url", "javascript-ish text", "event-media/x.jpg"]) {
      let c = fakeClient({ stageOn: false });
      let r = await create(c, [bad]);
      assert.equal(r.status, 400, `POST ${bad}: ${JSON.stringify(r.body)}`);
      assert.equal(wrote(c, "posts"), 0);
      c = fakeClient({ stageOn: false });
      r = await edit(c, [bad]);
      assert.equal(r.status, 400, `PATCH ${bad}: ${JSON.stringify(r.body)}`);
      assert.equal(wrote(c, "posts"), 0);
    }
  });

  it("verifier N3: a signed URL to the held object is held on the admin door too", async () => {
    const c = fakeClient({ stageOn: true });
    const r = await create(c, [`${SUPABASE}/storage/v1/object/sign/post-media/${HELD_PATH}?token=t`]);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(wrote(c, "posts"), 0);
  });
});

// ── Verifier M3 D82-1: the other two post doors refuse a data: URI too ────────
describe("C. verifier M3 D82-1 — a data: URI is refused on the event and admin doors (400, nothing written)", () => {
  const DATA_URI = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const eventPost = (c: any, mediaUrls: string[]) => serve(eventsRouter, c).then(async (s) => {
    try { return await send(s.base, "POST", `/api/events/${EVENT}/posts`, "tok-host", { body: "see you there", mediaUrls: mediaUrls.map(ofHost) }); } finally { s.close(); }
  });
  const adminCreate = (c: any, mediaUrls: string[]) => serve(adminPortavaPostsRouter, c).then(async (s) => {
    try { return await send(s.base, "POST", "/api/admin/portava/posts", "tok-admin", { content: "official", mediaUrls }); } finally { s.close(); }
  });
  const adminEdit = (c: any, mediaUrls: string[]) => serve(adminPortavaPostsRouter, c).then(async (s) => {
    try { return await send(s.base, "PATCH", `/api/admin/portava/posts/${POST}`, "tok-admin", { mediaUrls }); } finally { s.close(); }
  });

  for (const stageOn of [true, false]) {
    it(`stage ${stageOn ? "ON" : "OFF"}: POST /events/:id/posts, POST and PATCH /admin/portava/posts all answer 400`, async () => {
      let c = fakeClient({ stageOn });
      let r = await eventPost(c, [url(CLEAR_PATH), DATA_URI]);
      assert.equal(r.status, 400, `event door: ${JSON.stringify(r.body)}`);
      assert.equal(wrote(c, "event_posts"), 0);
      c = fakeClient({ stageOn });
      r = await adminCreate(c, [DATA_URI]);
      assert.equal(r.status, 400, `admin create: ${JSON.stringify(r.body)}`);
      assert.equal(wrote(c, "posts"), 0);
      c = fakeClient({ stageOn });
      r = await adminEdit(c, [DATA_URI]);
      assert.equal(r.status, 400, `admin edit: ${JSON.stringify(r.body)}`);
      assert.equal(wrote(c, "posts"), 0);
    });
  }
});

// ── 2026-10-22: the bare ref POST /media/upload returns ─────────────────────────
// POST /media/upload answers `post-media/<path>`, not a URL. This route ran z.string().url() BEFORE its
// appStorageUrlInfo gate, so the ref the upload had just returned was refused with a 400 and no photo could ever be
// attached to an event post (POST /events/:id/media had already been fixed the same way). The gate itself stays: this
// route takes app storage only, never an arbitrary https URL.
describe("A2. POST /events/:id/posts — the upload's own bare ref", () => {
  const post = (c: any, mediaUrls: string[]) => serve(eventsRouter, c).then(async (s) => {
    try { return await send(s.base, "POST", `/api/events/${EVENT}/posts`, "tok-host", { body: "see you there", mediaUrls: mediaUrls.map(ofHost) }); } finally { s.close(); }
  });

  it("stage OFF: post-media/<path> is accepted and stored as sent", async () => {
    const c = fakeClient({ stageOn: false });
    const r = await post(c, [`post-media/${CLEAR_PATH}`]);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(wrote(c, "event_posts"), 1);
    assert.deepEqual(c.writes.find((w: any) => w.table === "event_posts").row.media_urls, [ofHost(`post-media/${CLEAR_PATH}`)]);
  });

  it("stage ON: the hold still bites on the bare form (accepting it opened no bypass)", async () => {
    const c = fakeClient({ stageOn: true });
    const r = await post(c, [`post-media/${HELD_PATH}`]);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(wrote(c, "event_posts"), 0);
  });

  it("the gate stays: a foreign https URL and a bare word are still refused", async () => {
    for (const bad of ["https://example.com/a.jpg", "not-a-ref"]) {
      const c = fakeClient({ stageOn: false });
      const r = await post(c, [bad]);
      assert.equal(r.status, 400, `${bad}: ${JSON.stringify(r.body)}`);
      assert.equal(wrote(c, "event_posts"), 0);
    }
  });
});
