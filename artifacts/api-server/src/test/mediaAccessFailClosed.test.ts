import { installMediaDeliveryFixture, type MediaDeliveryRead } from "./helpers/mediaDeliveryFixture.js";
import {activeMediaAccountRead} from './helpers/mediaAccountReadFixture.js';
/**
 * mediaAccessFailClosed — the media guard measured on the FAILURE paths, and
 * the reachability of the guard itself.
 *
 * ── WHY THIS FILE EXISTS SEPARATELY FROM mediaAccess.test.ts ─────────────────
 * That suite is not vacuous — hand-reverting the §3a moderation check takes it
 * from 43 pass to 42 pass / 1 fail, and hand-reverting the §3d story-owner check
 * takes storyMediaOwnership from 15 pass to 12 pass / 3 fail. But every fake
 * client in it answers `error: null` on every read, so none of its 43 tests can
 * distinguish "no row" from "the table could not be read". supabase-js RESOLVES
 * on a database error: `{ data: null, error }` has the same `data` an empty
 * table returns. That is the whole class of defect this file measures, with a
 * fake that can fail a NAMED table and that COUNTS the reads it served.
 *
 * ── WHAT WAS MEASURED, AND WHAT IT FOUND ────────────────────────────────────
 * `lib/mediaAccess.ts` branch §3a is the only carrier of `moderation_status` on
 * the post-media path. Branch §3b, which runs next, resolves the same object
 * through `posts.media_urls` — a `text[]` with no moderation column at all. So
 * §3a is the one branch in the file where falling through is not the safe
 * outcome, and it was the one branch that fell through. Three runs of the probe
 * in this file, against the code as it stood:
 *
 *   healthy read, post_media.moderation_status='rejected'   → denied   correct
 *   same rows, post_media resolves { error: 57P01 }         → ALLOWED  leak
 *   two post_media rows on one storage_path (PGRST116)      → ALLOWED  leak
 *
 * The third needs no injected failure to reach. 2027_media_private_buckets_prep
 * .sql:31 creates `post_media_storage_path_idx` as a PLAIN index and no
 * migration puts a UNIQUE constraint on `post_media` — only `media_assets`
 * carries `UNIQUE (storage_bucket, storage_path)` (0191:39). One object attached
 * to two posts is ordinary data, `.maybeSingle()` answers it with a resolved
 * PGRST116, and that read as "no such row" exactly like a healthy miss.
 *
 * The module's own log line said "access falls through to deny". It fell
 * through to §3b, which allowed.
 *
 * Run: node --import tsx/esm --test src/test/mediaAccessFailClosed.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { authorizeMediaAccess, _clearMediaAccessCache } from "../lib/mediaAccess.js";
import mediaFileRouter from "../routes/mediaFile.js";

const SB = "https://sb.example.test";
const OLD_SUPABASE_URL = process.env.SUPABASE_URL;

const OWNER  = "a1000000-0000-4000-a000-000000000001";
const VIEWER = "a1000000-0000-4000-a000-000000000002";
const TRIP   = "b1000000-0000-4000-a000-000000000001";
const TOKEN  = "media-fail-closed-token";

const OBJ  = `${OWNER}/p1.jpg`;
const BARE = `post-media/${OBJ}`;

/** The resolved shape supabase-js returns for a failed read. Never thrown. */
interface DbError { code: string; message: string }

interface FailFakeSpec {
  postMedia?: any[];
  posts?: any[];
  blocks?: any[];
  tripMembers?: any[];
  trips?: any[];
  mediaAssets?: any[];
  moderationLedger?: any[];
  /** table -> the resolved error that read answers with. */
  failTables?: Record<string, DbError>;
}

/**
 * A PostgREST double that can FAIL a named table the way the real client fails
 * — resolved, never thrown — and that COUNTS terminal reads, so a claim about
 * how much work a request does is measured rather than asserted.
 *
 * `.maybeSingle()` raises the real resolved PGRST116 on more than one match.
 * `.overlaps()` is modelled because §3b needs it; `src/test/helpers/
 * failClosedSupabase.ts` does not model it and this file does not reach into
 * that helper to add it.
 */
function makeFailFake(spec: FailFakeSpec = {}) {
  const fail = spec.failTables ?? {};
  const counters = { reads: 0, signs: 0, deliveries: 0 };
  const deliveredPaths: Array<{ bucket: string; path: string; options: any }> = [];

  function from(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let limitN = Infinity;
    const src = () =>
      table === "post_media"   ? spec.postMedia   ?? [] :
      table === "posts"        ? spec.posts       ?? [] :
      table === "blocks"       ? spec.blocks      ?? [] :
      table === "trip_members" ? spec.tripMembers ?? [] :
      table === "trips"        ? spec.trips       ?? [] :
      table === "media_assets" ? spec.mediaAssets ?? [] :
      table === "post_media_moderation_ledger" ? spec.moderationLedger ?? [] : [];
    const rows = () => src().filter((r: any) => filters.every((f) => f(r))).slice(0, limitN);
    const b: any = {
      select: () => b,
      // These fixtures have no lifecycle receipts; containment therefore has no matches.
      contains: () => b,
      eq: (c: string, v: any) => { filters.push((r) => r[c] === v); return b; },
      in: (c: string, v: any[]) => { filters.push((r) => v.includes(r[c])); return b; },
      is: (c: string, v: any) => { filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return b; },
      not: () => b,
      order: () => b,
      or: () => b,
      overlaps: (c: string, v: any[]) => {
        filters.push((r) => Array.isArray(r[c]) && v.some((x) => r[c].includes(x)));
        return b;
      },
      limit: (n: number) => { limitN = n; return b; },
      maybeSingle() {
        counters.reads++;
        if (fail[table]) return Promise.resolve({ data: null, error: fail[table] });
        const l = rows();
        if (l.length > 1) {
          return Promise.resolve({
            data: null,
            error: { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" },
          });
        }
        return Promise.resolve({ data: l[0] ?? null, error: null });
      },
      then(onF: any, onR: any) {
        counters.reads++;
        const res = fail[table] ? { data: null, error: fail[table] } : { data: rows(), error: null };
        return Promise.resolve(res).then(onF, onR);
      },
    };
    return b;
  }

  const client: any = {
    from,
    rpc: async (name: string, args: {p_user?: unknown}) => activeMediaAccountRead(name, args),
    counters,
    deliveredPaths,
    storage: { from() { return { createSignedUrl() { counters.signs++; throw new Error("Provider signing must be retired"); } }; } },
    auth: {
      getUser: async (t: string) =>
        t === TOKEN
          ? { data: { user: { id: VIEWER } }, error: null }
          : { data: { user: null }, error: { message: "bad" } },
    },
  };
  return client;
}

const publicPost = {
  id: "post9", author_id: OWNER, visibility: "public", status: "active",
  post_status: "published", trip_id: null, media_urls: [BARE],
};

let deliveryClient: ReturnType<typeof makeFailFake> | undefined;
let restoreDelivery: () => void;
before(() => { process.env.SUPABASE_URL = SB; restoreDelivery = installMediaDeliveryFixture(read => {
  assert.ok(deliveryClient); deliveryClient.counters.deliveries++; deliveryClient.deliveredPaths.push(read);
}); });
after(() => { restoreDelivery(); process.env.SUPABASE_URL = OLD_SUPABASE_URL; });
beforeEach(() => _clearMediaAccessCache());

// ─────────────────────────────────────────────────────────────────────────────
describe("mediaAccess §3a — the moderation carrier fails CLOSED", () => {
  const rejectedRow = { storage_path: OBJ, post_id: "post9", moderation_status: "rejected", processing_status: "ready" };
  const approvedRow = { storage_path: OBJ, post_id: "post9", moderation_status: "approved", processing_status: "ready" };

  it("CONTROL — a healthy read of a rejected attachment denies", async () => {
    const sc = makeFailFake({ postMedia: [rejectedRow], posts: [publicPost] });
    assert.equal(await authorizeMediaAccess(sc, VIEWER, "post-media", OBJ), false);
    assert.ok(sc.counters.reads > 0, "the fake must actually have served reads");
  });

  it("CONTROL — a healthy read of an approved attachment on a public post allows", async () => {
    const sc = makeFailFake({ postMedia: [approvedRow], posts: [publicPost] });
    assert.equal(
      await authorizeMediaAccess(sc, VIEWER, "post-media", OBJ), true,
      "the fix must not turn into a blanket deny — the ordinary allow still has to work",
    );
  });

  it("an UNREADABLE post_media table denies, and does NOT fall through to §3b", async () => {
    // Same rows as the control that denies. The only difference is that the
    // read carrying moderation_status now resolves an error. Before the fix
    // this returned TRUE: §3b found the post via media_urls and allowed it,
    // so a database blip re-published media a moderator had removed.
    const sc = makeFailFake({
      postMedia: [rejectedRow],
      posts: [publicPost],
      failTables: { post_media: { code: "57P01", message: "connection terminated unexpectedly" } },
    });
    assert.equal(await authorizeMediaAccess(sc, VIEWER, "post-media", OBJ), false);
  });

  it("a PGRST204/42703 rejection of the same read also denies", async () => {
    // A renamed or not-yet-migrated column is the other way this read fails,
    // and it is not transient — it stays broken until someone deploys.
    const sc = makeFailFake({
      postMedia: [rejectedRow],
      posts: [publicPost],
      failTables: { post_media: { code: "42703", message: 'column "moderation_status" does not exist' } },
    });
    assert.equal(await authorizeMediaAccess(sc, VIEWER, "post-media", OBJ), false);
  });

  it("TWO attachments on one storage_path, one rejected → denied (no UNIQUE index exists)", async () => {
    // Reachable with ordinary data: post_media has no UNIQUE constraint on
    // storage_path in any migration. Under `.maybeSingle()` this resolved
    // PGRST116, read as "no row", and §3b allowed the object.
    const sc = makeFailFake({
      postMedia: [rejectedRow, { ...approvedRow, post_id: "post8" }],
      posts: [publicPost, { ...publicPost, id: "post8" }],
    });
    assert.equal(await authorizeMediaAccess(sc, VIEWER, "post-media", OBJ), false);
  });

  it("TWO clean attachments on one storage_path still authorize (not a blanket deny)", async () => {
    const sc = makeFailFake({
      postMedia: [approvedRow, { ...approvedRow, post_id: "post8" }],
      posts: [publicPost, { ...publicPost, id: "post8" }],
    });
    assert.equal(await authorizeMediaAccess(sc, VIEWER, "post-media", OBJ), true);
  });

  it("a page of attachments at the cap denies rather than scanning a truncated list", async () => {
    // 50 clean rows: the deny-if-any scan cannot prove the 51st is clean, so the
    // answer is deny. The count is deliberately >= the module's cap.
    const many = Array.from({ length: 60 }, (_, i) => ({ ...approvedRow, post_id: `post${i}` }));
    const sc = makeFailFake({ postMedia: many, posts: [publicPost] });
    assert.equal(await authorizeMediaAccess(sc, VIEWER, "post-media", OBJ), false);
  });

  it("an unreadable PARENT POST denies (unchanged, and still not a fall-through)", async () => {
    const sc = makeFailFake({
      postMedia: [approvedRow],
      posts: [publicPost],
      failTables: { posts: { code: "57P01", message: "connection terminated unexpectedly" } },
    });
    assert.equal(await authorizeMediaAccess(sc, VIEWER, "post-media", OBJ), false);
  });

  it("an unreadable BLOCKS table denies before any branch runs", async () => {
    const sc = makeFailFake({
      postMedia: [approvedRow],
      posts: [publicPost],
      failTables: { blocks: { code: "57P01", message: "connection terminated unexpectedly" } },
    });
    assert.equal(await authorizeMediaAccess(sc, VIEWER, "post-media", OBJ), false);
  });

  it("trip_only: a non-member is denied even when a second attachment exists", async () => {
    const tripPost = { ...publicPost, visibility: "trip_only", trip_id: TRIP };
    const sc = makeFailFake({
      postMedia: [approvedRow],
      posts: [tripPost],
      trips: [{ id: TRIP, owner_id: OWNER }],
      tripMembers: [],
    });
    assert.equal(await authorizeMediaAccess(sc, VIEWER, "post-media", OBJ), false);
  });

  it("trip_only: a member is allowed", async () => {
    const tripPost = { ...publicPost, visibility: "trip_only", trip_id: TRIP };
    const sc = makeFailFake({
      postMedia: [approvedRow],
      posts: [tripPost],
      trips: [{ id: TRIP, owner_id: OWNER }],
      tripMembers: [{ trip_id: TRIP, user_id: VIEWER, role: "member" }],
    });
    assert.equal(await authorizeMediaAccess(sc, VIEWER, "post-media", OBJ), true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("the guard is upstream of every signing on the relay", () => {
  let server: http.Server;
  let base: string;

  // `_setTestClient` takes (client, ready): without the second argument
  // `requireUser` reads `_testReady === undefined` as NOT ready and answers 503,
  // which would look like a fail-closed 4xx to a test that only asserted
  // `status !== 200`.
  function setClients(sc: any) { deliveryClient = sc; _setTestClient(sc, true); _setTestServiceClient(sc); }

  function req(method: string, p: string, body?: any): Promise<{ status: number; body: any; location?: string }> {
    return new Promise((resolve, reject) => {
      const url = new URL(p, base);
      if (url.pathname.startsWith("/api/media/file/")) url.searchParams.set("viewer", VIEWER);
      const payload = body ? JSON.stringify(body) : null;
      const headers: Record<string, string> = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
      if (payload) headers["content-length"] = String(Buffer.byteLength(payload));
      const r = http.request({ hostname: url.hostname, port: Number(url.port), path: url.pathname + url.search, method, headers }, (res) => {
        let raw = ""; res.on("data", (c) => (raw += c));
        res.on("end", async () => {
          let parsed: any; try { parsed = JSON.parse(raw); } catch { parsed = raw; }
          try {
            if (res.statusCode === 200 && parsed?.signed) {
              assert.equal(parsed.delivery, "authenticated");
              for (const locator of Object.values(parsed.signed)) {
                if (typeof locator !== "string") continue;
                assert.ok(locator.startsWith("/api/media/file/"));
                assert.doesNotMatch(locator, /token=|storage\/v1/);
                const bytes = await fetch(new URL(locator, base), { headers: { Authorization: `Bearer ${TOKEN}` }, redirect: "error" });
                assert.equal(bytes.status, 200); assert.equal(await bytes.text(), "media-fixture-bytes");
              }
            }
            assert.equal(deliveryClient?.counters.signs, 0, "provider signer is retired");
            resolve({ status: res.statusCode ?? 0, body: parsed, location: res.headers.location as string | undefined });
          } catch (error) { reject(error); }
        });
      });
      r.on("error", reject);
      if (payload) r.write(payload);
      r.end();
    });
  }

  before(() => {
    const app = express();
    app.use(express.json());
    app.use((r: any, _res: any, next: any) => {
      // Without this shim the route CRASHES and a 500-from-crash would read as
      // fail-closed. The server installs the same one.
      r.log = { error() {}, info() {}, warn() {}, debug() {}, child() { return r.log; } };
      next();
    });
    app.use("/api", mediaFileRouter);
    return new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        base = `http://127.0.0.1:${(server.address() as any).port}`;
        resolve();
      });
    });
  });
  after(() => new Promise<void>((r) => server.close(() => r())));

  it("GET: a denied object is 403 with the forbidden code AND zero signings", async () => {
    const sc = makeFailFake({ postMedia: [{ storage_path: OBJ, post_id: "post9", moderation_status: "rejected", processing_status: "ready" }], posts: [publicPost] });
    setClients(sc);
    const r = await req("GET", `/api/media/file/post-media/${OBJ}`);
    // The CODE, not merely "!== 200": a 400 here would mean the request died at
    // validation and never reached the gate at all.
    assert.equal(r.status, 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, "forbidden");
    assert.equal(sc.counters.deliveries, 0);
    assert.equal(sc.counters.signs, 0, "a denied object must never be signed");
  });

  it("GET: an object denied only because the moderation read FAILED is also unsigned", async () => {
    const sc = makeFailFake({
      postMedia: [{ storage_path: OBJ, post_id: "post9", moderation_status: "approved", processing_status: "ready" }],
      posts: [publicPost],
      failTables: { post_media: { code: "57P01", message: "connection terminated unexpectedly" } },
    });
    setClients(sc);
    const r = await req("GET", `/api/media/file/post-media/${OBJ}`);
    assert.equal(r.status, 403, `expected 403, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert.equal(sc.counters.deliveries, 0);
    assert.equal(sc.counters.signs, 0);
  });

  it("GET: the allow path DOES sign, so the two outcomes are distinguishable", async () => {
    const sc = makeFailFake({
      postMedia: [{ storage_path: OBJ, post_id: "post9", moderation_status: "approved", processing_status: "ready" }],
      posts: [publicPost],
    });
    setClients(sc);
    const r = await req("GET", `/api/media/file/post-media/${OBJ}`);
    assert.equal(r.status, 200);
    assert.equal(sc.counters.deliveries, 1);
  });

  it("POST /media/sign: every denied url is null and NOTHING is signed", async () => {
    const sc = makeFailFake({
      postMedia: [{ storage_path: OBJ, post_id: "post9", moderation_status: "rejected", processing_status: "ready" }],
      posts: [publicPost],
    });
    setClients(sc);
    const r = await req("POST", "/api/media/sign", { urls: [BARE, `${SB}/storage/v1/object/public/post-media/${OBJ}`] });
    assert.equal(r.status, 200);
    assert.equal(r.body.signed[BARE], null);
    assert.equal(sc.counters.deliveries, 0);
    assert.equal(sc.counters.signs, 0, "no url in the batch was authorized, so none may be signed");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe("transform parameters are bounded, and the two handlers agree", () => {
  let server: http.Server;
  let base: string;

  // `_setTestClient` takes (client, ready): without the second argument
  // `requireUser` reads `_testReady === undefined` as NOT ready and answers 503,
  // which would look like a fail-closed 4xx to a test that only asserted
  // `status !== 200`.
  function setClients(sc: any) { deliveryClient = sc; _setTestClient(sc, true); _setTestServiceClient(sc); }
  function req(method: string, p: string, body?: any): Promise<{ status: number; body: any; location?: string }> {
    return new Promise((resolve, reject) => {
      const url = new URL(p, base);
      if (url.pathname.startsWith("/api/media/file/")) url.searchParams.set("viewer", VIEWER);
      const payload = body ? JSON.stringify(body) : null;
      const headers: Record<string, string> = { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" };
      if (payload) headers["content-length"] = String(Buffer.byteLength(payload));
      const r = http.request({ hostname: url.hostname, port: Number(url.port), path: url.pathname + url.search, method, headers }, (res) => {
        let raw = ""; res.on("data", (c) => (raw += c));
        res.on("end", async () => {
          let parsed: any; try { parsed = JSON.parse(raw); } catch { parsed = raw; }
          try {
            if (res.statusCode === 200 && parsed?.signed) {
              assert.equal(parsed.delivery, "authenticated");
              for (const locator of Object.values(parsed.signed)) {
                if (typeof locator !== "string") continue;
                assert.ok(locator.startsWith("/api/media/file/"));
                assert.doesNotMatch(locator, /token=|storage\/v1/);
                const bytes = await fetch(new URL(locator, base), { headers: { Authorization: `Bearer ${TOKEN}` }, redirect: "error" });
                assert.equal(bytes.status, 200); assert.equal(await bytes.text(), "media-fixture-bytes");
              }
            }
            assert.equal(deliveryClient?.counters.signs, 0, "provider signer is retired");
            resolve({ status: res.statusCode ?? 0, body: parsed, location: res.headers.location as string | undefined });
          } catch (error) { reject(error); }
        });
      });
      r.on("error", reject);
      if (payload) r.write(payload);
      r.end();
    });
  }

  before(() => {
    const app = express();
    app.use(express.json());
    app.use((r: any, _res: any, next: any) => { r.log = { error() {}, info() {}, warn() {}, debug() {}, child() { return r.log; } }; next(); });
    app.use("/api", mediaFileRouter);
    return new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${(server.address() as any).port}`; resolve(); });
    });
  });
  after(() => new Promise<void>((r) => server.close(() => r())));

  /** A client for which the object is legitimately authorized. */
  const allowSpec = (): FailFakeSpec => ({
    postMedia: [{ storage_path: OBJ, post_id: "post9", moderation_status: "approved", processing_status: "ready" }],
    posts: [publicPost],
  });

  it("POST /media/sign: { width: 0.1 } must NOT forward width:0 to the signer", async () => {
    // MEASURED before the fix: 0.1 cleared `<= 0`, cleared `> 0`, and then
    // Math.round(Math.min(0.1, 3000)) produced 0 — so a /render/image/sign/ URL
    // was minted asking Storage for a zero-pixel image. Every value under 0.5
    // did this. The quality arm two lines below already rounded first; the
    // width arm did not.
    const sc = makeFailFake(allowSpec());
    setClients(sc);
    const r = await req("POST", "/api/media/sign", { urls: [BARE], transform: { width: 0.1 } });
    assert.equal(r.status, 200);
    assert.equal(sc.counters.deliveries, 1);
    const opts = sc.deliveredPaths[0].options;
    assert.notEqual(
      opts?.transform?.width, 0,
      "width:0 must never reach createSignedUrl — a zero-pixel render is not a size",
    );
    assert.equal(opts, undefined, "a sub-unit width is a no-resize signal: the whole transform is dropped");
  });

  it("POST /media/sign: { width: 0.5 } still rounds UP to a real size", async () => {
    const sc = makeFailFake(allowSpec());
    setClients(sc);
    const r = await req("POST", "/api/media/sign", { urls: [BARE], transform: { width: 0.5 } });
    assert.equal(r.status, 200);
    assert.equal(sc.deliveredPaths[0].options?.transform?.width, 1);
  });

  it("POST /media/sign: width is capped at 3000 however large the ask", async () => {
    const sc = makeFailFake(allowSpec());
    setClients(sc);
    await req("POST", "/api/media/sign", { urls: [BARE], transform: { width: 10_000_000 } });
    assert.equal(sc.deliveredPaths[0].options?.transform?.width, 3000);
  });

  it("GET /media/file: width is capped at 3000 and never lands on 0", async () => {
    for (const [raw, expected] of [["10000000", 3000], ["0.1", 1], ["0", undefined]] as const) {
      const sc = makeFailFake(allowSpec());
      setClients(sc);
      _clearMediaAccessCache();
      const r = await req("GET", `/api/media/file/post-media/${OBJ}?width=${raw}`);
      assert.equal(r.status, 200, `width=${raw} should still serve`);
      const w = sc.deliveredPaths[0].options?.transform?.width;
      assert.equal(w, expected, `width=${raw} produced ${w}`);
      assert.notEqual(w, 0, "the GET handler must never forward width:0 either");
    }
  });

  it("the batch caps how many objects one request may ask to sign", async () => {
    const sc = makeFailFake(allowSpec());
    setClients(sc);
    const r = await req("POST", "/api/media/sign", { urls: Array.from({ length: 51 }, () => BARE) });
    assert.equal(r.status, 400, "51 urls must be refused, not served");
    assert.equal(r.body.error, "invalid_payload");
    assert.equal(sc.counters.deliveries, 0);
    assert.equal(sc.counters.signs, 0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
/**
 * Every place in the tree that mints a signed URL over a MEDIA bucket, and what
 * authorizes it. A new signing site that is not on this list fails the test —
 * the point is that adding one has to be a decision someone writes down, not a
 * line that slips in next to an existing import.
 *
 * The two non-relay entries are not exemptions granted here; they are what the
 * code does, restated so the test can check it still does it:
 *   routes/postcards.ts — signs for 60s and reads 64 bytes of the object with
 *     `fetch(..., { Range })` to verify the stored bytes are a video. The URL is
 *     never put in a response body.
 *   routes/adminMedia.ts — signs for 300s behind `requireAdmin` to HEAD the
 *     object for its size and dimensions. The URL is never put in a response.
 *
 * Four WORKER-ACQUISITION sites (2026-10-16) sign so a server-side worker can
 * download the canonical bytes it is about to process. In each, the URL lives
 * only in a local, is fetched with `redirect: "error"` by the same function,
 * and is never returned, logged or put in a response; every failure throws a
 * fixed string. What authorizes each one is a canonical-row re-check, not a
 * viewer — there is no viewer:
 *   lib/media/adaptive/service.ts — downloadAdaptiveSource signs for 60s the
 *     (bucket, path) of a job whose source processJob's current()
 *     (service.ts:97-110) re-proves right before the download: lease held,
 *     flag on, sameSource(canonicalSource(…)) — canonical.ts:11-25: ready,
 *     approved, not deleted/purged, post-media, path under the owner's folder; it refuses a URL off config.storageOrigin (service.ts:16)
 *     and streams into a 0600 staging file.
 *   lib/media/imageVariants/canonical.ts — createImageVariantsAcquirer signs
 *     for 15s only after access.current(source) re-reads the canonical row and
 *     the owner's account (canonical.ts:38-48, :63), refuses a URL whose origin
 *     or object path differs (:69-70), and re-checks the row after reading.
 *   lib/media/vendors/imageUnderstandingPixels.ts — readImageUnderstandingStorageBytes
 *     signs for 15s between two beforeRead() calls, which runImageUnderstandingJob
 *     wires to assertImageUnderstandingSource (flag, active owner, published post,
 *     matching post_media and media_assets rows, owner consent); refuses a URL off
 *     the pinned origin or object path (:72).
 *   lib/media/visualIndex/canonicalImageAcquisition.ts — signs for 15s between
 *     two check() calls (flag, active owner, canonical row, unexpired visual
 *     consent grant; :67-83), refuses a URL off the pinned origin or object
 *     path (:89-90), and re-checks before returning the bytes.
 *   lib/media/generation/service.ts — owner-only private generated-media
 *     previews, not a published post relay. previewGeneration scopes the job
 *     by both id and owner, requires ready/not-deleted and the exact owned
 *     object path, signs for 60s, then re-reads ownership/state/deletion before
 *     returning. higgsfieldGeneration.test.ts exercises foreign ownership and
 *     revocation while signing. No arbitrary bucket/path enters this signer.
 * Published media relay files must import mediaAccess; generated private
 * previews use the separate job-ownership contract above.
 */
const SIGNING_SITES: ReadonlySet<string> = new Set([
  "routes/postcards.ts",
  // The private group relay verifies the outing, immutable original and current
  // group grant through roam_group_upload, before signing and again before
  // serving bytes. The mounted Roam fixture revokes the asset between reads.
  "routes/roamOutings.ts",
  "routes/adminMedia.ts",
  "lib/media/adaptive/service.ts",
  "lib/media/imageVariants/canonical.ts",
  "lib/media/vendors/imageUnderstandingPixels.ts",
  "lib/media/visualIndex/canonicalImageAcquisition.ts",
  "lib/media/generation/service.ts",
  // The photos of a report, for moderators; the address IS put in the response.
  // GET /admin/moderation/reports/:id/photos asks requireAdmin first, then that
  // the report does not concern that administrator (unknown is refused too). It
  // signs for 60s only what the reporter uploaded, by the owner in the path, and
  // writes down every look. When the reporter's account is gone, only the
  // reference in the report's own column is signed. adminModerationReportReview
  // .test.ts asks for a stranger's file, an outside address and a barred
  // administrator.
  // An appeal's photo and the photos of a reported review are signed here too, by
  // the same rule: only what the appellant, or the author of the review, uploaded.
  // GET /admin/moderation/reports/:id/review-photos asks the same questions as the
  // door above. It opens them whatever state the review is in, because a hidden or
  // removed one is still judged. A review without an author opens nothing.
  // GET /admin/moderation/reports/:id/content-photos does the same for a story, highlight, memory or shared moment
  // (lib/reportedContentMedia.ts, also behind an appeal): only what the person who shows it uploaded, and a photo that
  // its page does not show to others stays closed. reportedContentMedia.test.ts asks for each of these.
  "lib/reportPhotos.ts",
]);

describe("no un-guarded signing site has appeared", () => {
  const SRC = path.resolve(import.meta.dirname, "..");

  function walk(dir: string, out: string[] = []): string[] {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === "test" || e.name === "node_modules" || e.name === "migrations" || e.name === "scripts") continue;
        walk(p, out);
      } else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts")) {
        out.push(p);
      }
    }
    return out;
  }

  it("enumerates every createSignedUrl site and finds only known ones", () => {
    const files = walk(SRC);
    assert.ok(files.length > 100, `expected a real tree walk, inspected only ${files.length} files`);

    const found: string[] = [];
    for (const f of files) {
      const body = fs.readFileSync(f, "utf8");
      if (/\bcreateSignedUrls?\s*\(/.test(body)) {
        found.push(path.relative(SRC, f).split(path.sep).join("/"));
      }
    }
    // Anti-vacuity: if the scan finds nothing, the regex or the walk is broken
    // and every assertion below is trivially true.
    assert.ok(found.length >= 3, `expected at least 3 signing sites, found ${found.length}: ${found.join(", ")}`);

    const unknown = found.filter((f) => !SIGNING_SITES.has(f) && !f.startsWith("routes/stamps"));
    assert.deepEqual(
      unknown, [],
      `a new signed-URL site appeared and nothing here says what authorizes it: ${unknown.join(", ")}. ` +
      `Add it to SIGNING_SITES with the reason, or route it through lib/mediaAccess.`,
    );
  });

  it("both locator issuance and streamed bytes use current authorization, with no relay signer", () => {
    const route = fs.readFileSync(path.join(SRC, "routes/mediaFile.ts"), "utf8");
    const delivery = fs.readFileSync(path.join(SRC, "lib/media/privateMediaDelivery.ts"), "utf8");
    assert.doesNotMatch(route, /createSignedUrls?\s*\(/);
    assert.match(route, /requireMediaViewer\(req, res\)/);
    assert.match(route, /deliverPrivateMedia\(req, res, sc, user.id/);
    assert.equal((route.match(/authorizeMediaAccess\(sc/g) ?? []).length, 1, "batch resolution retains its own authorization");
    assert.ok(delivery.indexOf("authorizeMediaAccess(sc") < delivery.indexOf("(options.fetch ?? fetch)"));
    assert.ok(delivery.indexOf("authorizeMediaAccess(sc") > 0);
  });

  // lib/reportPhotos.ts signs for whoever calls it, and deliverPrivateMedia streams after whichever question its caller
  // names. So who calls them is part of what authorizes a file.
  it("what signs or streams on another question than authorizeMediaAccess is called only from where that question is asked", () => {
    const read = (file: string) => fs.readFileSync(path.join(SRC, file), "utf8");
    const using = (word: RegExp, except: string) => walk(SRC).map((file) => path.relative(SRC, file).split(path.sep).join("/")).filter((file) => file !== except && word.test(read(file))).sort();
    assert.deepEqual(using(/\bopenReportPhotos\(/, "lib/reportPhotos.ts"), ["lib/appealEvidence.ts", "lib/reportedContentMedia.ts", "lib/reviewPhotos.ts", "routes/admin.ts"]);
    const appeals = read("routes/appeals.ts");
    for (const [path, opens] of [["evidence", "openAppealPhoto"], ["photos", "openAppealedPhotos"]] as const) {
      assert.deepEqual(using(new RegExp(`\\b${opens}\\(`), "lib/appealEvidence.ts"), ["routes/appeals.ts"]);
      const door = appeals.slice(appeals.indexOf(`router.get("/appeals/:id/${path}"`)).split("\n}));")[0]!;
      const order = ["await requireAdmin(req, res)", "await refusedOwnAppeal(", `await ${opens}(`, "await logAdminAccess("].map((step) => door.indexOf(step));
      assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), `${path}: asked in this order: ${order}`);
    }

    // The photos of a report, and those of the review it is about. The author's address stands in what is signed, also for
    // an anonymous review, so only the door that knows whom the report concerns may ask.
    assert.deepEqual(using(/\bopenReportedReviewPhotos\(/, "lib/reviewPhotos.ts"), ["routes/admin.ts"]);
    assert.deepEqual(using(/\bopenReportedContentMedia\(/, "lib/reportedContentMedia.ts"), ["lib/appealEvidence.ts", "routes/admin.ts"]);
    const admin = read("routes/admin.ts"), gate = admin.slice(admin.indexOf("async function reportToOpen("));
    assert.ok(gate.indexOf("await keptReports(") > 0 && gate.indexOf("await keptReports(") < gate.indexOf('sc.from("moderation_reports")'));
    for (const [path, opens] of [["photos", "openReportPhotos("], ["review-photos", "openReportedReviewPhotos("], ["content-photos", "openReportedContentMedia("]] as const) {
      const start = admin.indexOf(`router.get("/admin/moderation/reports/:id/${path}"`), handler = admin.slice(start, admin.indexOf("\n});", start));
      const steps = ["await requireAdmin(req, res", "await reportToOpen(req, res, admin)", "if (!report) return;", `await ${opens}`, "await logAdminAccess("].map((step) => handler.indexOf(step));
      assert.ok(start > 0 && steps.every((at, i) => at > (steps[i - 1] ?? 0)), `${path} asked in this order: ${steps}`);
    }

    assert.deepEqual(using(/\bdeliverPrivateMedia\(/, "lib/media/privateMediaDelivery.ts"), ["routes/mediaFile.ts"]);
    assert.deepEqual(read("routes/mediaFile.ts").match(/\bauthorize:.*?\}/g), ["authorize: authorizeReviewPhoto }"]);
    assert.match(read("routes/mediaFile.ts"), /\(ofReview \? \{ authorize: authorizeReviewPhoto \} : \{\}\)/);
  });
});

describe('terminal moderation follows bytes into owner Memories and derivatives', () => {
  for(const status of ['removed','rejected','owner_deleted']) it(`${status} denies the owner and viewers even if a Memory keeps its URL`,async()=>{
    const sc=makeFailFake({mediaAssets:[{id:'asset-removed',owner_user_id:OWNER,storage_bucket:'post-media',storage_path:OBJ,moderation_status:status,deleted_at:null}]});
    assert.equal(await authorizeMediaAccess(sc as any,OWNER,'post-media',OBJ),false);
    assert.equal(await authorizeMediaAccess(sc as any,VIEWER,'post-media',OBJ),false);
  });
  it('unreadable canonical moderation does not take the owner shortcut',async()=>{
    const sc=makeFailFake({failTables:{media_assets:{code:'57P01',message:'connection lost'}}});
    assert.equal(await authorizeMediaAccess(sc as any,OWNER,'post-media',OBJ),false);
  });
  it('ordinary owner upload previews remain readable before processing finishes',async()=>{
    const sc=makeFailFake({mediaAssets:[{id:'asset-uploading',owner_user_id:OWNER,storage_bucket:'post-media',storage_path:OBJ,moderation_status:'processing',deleted_at:null}]});
    assert.equal(await authorizeMediaAccess(sc as any,OWNER,'post-media',OBJ),true);
  });
  it('a canonical tombstone overrides an otherwise active asset',async()=>{
    const sc=makeFailFake({mediaAssets:[{id:'asset-deleted',owner_user_id:OWNER,storage_bucket:'post-media',storage_path:OBJ,moderation_status:'active',deleted_at:new Date().toISOString()}]});
    assert.equal(await authorizeMediaAccess(sc as any,OWNER,'post-media',OBJ),false);
  });
});


describe('retained legacy media cannot bypass a current moderation decision', () => {
  it('rejects the owner’s retained copy even without a canonical asset', async () => {
    const sc = makeFailFake({postMedia:[{storage_path:OBJ,moderation_status:'rejected',processing_status:'ready'}]});
    assert.equal(await authorizeMediaAccess(sc as any,OWNER,'post-media',OBJ),false);
  });
  it('a rejected ledger key stays denied after the legacy attachment was removed', async () => {
    const sc=makeFailFake({moderationLedger:[{storage_path:OBJ,verdict:'rejected'}],posts:[publicPost]});
    assert.equal(await authorizeMediaAccess(sc as any,OWNER,'post-media',OBJ),false);
    assert.equal(await authorizeMediaAccess(sc as any,VIEWER,'post-media',OBJ),false);
  });
  it('current approved media can restore access after a successful appeal', async () => {
    const sc=makeFailFake({moderationLedger:[{storage_path:OBJ,verdict:'rejected'}],postMedia:[{storage_path:OBJ,post_id:'post9',moderation_status:'approved',processing_status:'ready'}],posts:[publicPost]});
    assert.equal(await authorizeMediaAccess(sc as any,OWNER,'post-media',OBJ),true);
    assert.equal(await authorizeMediaAccess(sc as any,VIEWER,'post-media',OBJ),true);
  });
  it('a retained ledger flag denies audience distribution but permits owner review', async () => {
    const sc=makeFailFake({moderationLedger:[{storage_path:OBJ,verdict:'flagged'}],posts:[publicPost]});
    assert.equal(await authorizeMediaAccess(sc as any,OWNER,'post-media',OBJ),true);
    assert.equal(await authorizeMediaAccess(sc as any,VIEWER,'post-media',OBJ),false);
  });
  it('an unreadable legacy moderation source never uses the owner bypass', async () => {
    for(const table of ['post_media_moderation_ledger','post_media']){
      const sc=makeFailFake({failTables:{[table]:{code:'57P01',message:'unreadable'}}});
      assert.equal(await authorizeMediaAccess(sc as any,OWNER,'post-media',OBJ),false);
    }
  });
});
