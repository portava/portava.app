import { activeMediaAccountRead } from "./helpers/mediaAccountReadFixture.js";
/**
 * Upload-hardening routes — kill-switch coverage, content sniffing, size caps,
 * EXIF strip on /media/upload, storage-origin validation on events/messaging
 * media, and story-expiry file deletion.
 * Run: node --import tsx/esm --test src/test/mediaUploadHardening.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import sharp from "sharp";
import { _setTestClient } from "../lib/http.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { mediaAccessDeadline } from "../lib/mediaAccess.js";
import postsRouter from "../routes/posts.js";
import eventsRouter from "../routes/events.js";
import postcardsRouter from "../routes/postcards.js";
import { sweepExpiredStories } from "../routes/stories.js";
import { FEED_DIM } from "../lib/mediaProcessing.js";
import { createHash, randomUUID } from "node:crypto";
import { PLAIN_MP4 } from "./videoProbeFixtures.js";
import { FIXTURE_ISO6709, mp4WithLocation } from "./videoFixtures.js";

let server: http.Server;
let base: string;
const TOKEN = "media-hardening-token";
const USER_ID = "d0000000-0000-4000-a000-000000000001";
const EVENT_ID = "d0000000-0000-4000-a000-0000000000e1";

const OLD_SUPABASE_URL = process.env.SUPABASE_URL;
const SB = "http://sb.example.test";

function rawReq(method: string, path: string, body: Buffer | null, contentType: string, extraHeaders: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, base);
    const headers: Record<string, string> = { authorization: `Bearer ${TOKEN}`, "content-type": contentType, ...extraHeaders };
    if (body) headers["content-length"] = String(body.length);
    const r = http.request({ hostname: url.hostname, port: Number(url.port), path: url.pathname, method, headers, agent: false }, (res) => { // agent:false — never a pooled keep-alive socket the server has already destroyed (census-media §28.12)
      let raw = ""; res.on("data", (c) => (raw += c));
      res.on("end", () => { let p: any; try { p = JSON.parse(raw); } catch { p = raw; } resolve({ status: res.statusCode ?? 0, body: p }); });
    });
    r.on("error", reject);
    if (body) r.write(body);
    r.end();
  });
}
const jsonReq = (method: string, path: string, obj: any) =>
  rawReq(method, path, Buffer.from(JSON.stringify(obj)), "application/json");

interface FakeState {
  flags?: Record<string, boolean>;
  events?: any[];
  eventRoles?: any[];
  rsvps?: any[];
  composerUploads?: any[];
}

function makeClient(state: FakeState = {}) {
  const uploads: Array<{ bucket: string; path: string; buf: Buffer; contentType: string }> = [];
  const removed: Array<{ bucket: string; paths: string[] }> = [];
  const inserted: Array<{ table: string; row: any }> = [];

  function builder(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let pending: any = null;
    const rows = () => {
      const src =
        table === "feature_flags" ? Object.entries(state.flags ?? {}).map(([flag, enabled]) => ({ flag, enabled })) :
        table === "events" ? state.events ?? [] :
        table === "composer_upload_intents" ? state.composerUploads ?? [] :
        table === "event_roles" ? state.eventRoles ?? [] :
        table === "event_rsvps" ? state.rsvps ?? [] : [];
      return src.filter((r: any) => filters.every((f) => f(r)));
    };
    const b: any = {
      select() { return b; },
      insert(row: any) { pending = row; inserted.push({ table, row }); return b; },
      update() { return b; },
      eq(col: string, val: any) { filters.push((r) => r[col] === val); return b; },
      neq(col: string, val: any) { filters.push((r) => r[col] !== val); return b; },
      in(col: string, vals: any[]) { filters.push((r) => vals.includes(r[col])); return b; },
      is() { return b; }, not() { return b; }, or() { return b; },
      gte() { return b; }, lte() { return b; }, gt() { return b; }, lt() { return b; },
      order() { return b; }, limit() { return b; }, range() { return b; },
      maybeSingle() { return Promise.resolve({ data: rows()[0] ?? null, error: null }); },
      single() {
        if (pending) return Promise.resolve({ data: { id: "new-row-id", ...pending }, error: null });
        return Promise.resolve({ data: rows()[0] ?? null, error: null });
      },
      then(onF: any, onR: any) { return Promise.resolve({ data: rows(), error: null }).then(onF, onR); },
    };
    return b;
  }

  const client: any = {
    rpc: activeMediaAccountRead,
    from: builder,
    storage: {
      from(bucket: string) {
        return {
          async upload(path: string, buf: Buffer, opts: any) {
            uploads.push({ bucket, path, buf, contentType: opts?.contentType });
            return { data: { path }, error: null };
          },
          getPublicUrl(path: string) {
            return { data: { publicUrl: `${SB}/storage/v1/object/public/${bucket}/${path}` } };
          },
          async remove(paths: string[]) { removed.push({ bucket, paths }); return { data: paths, error: null }; },
          async download() { return { data: null, error: { message: "not implemented" } }; },
        };
      },
    },
    auth: {
      getUser: async (t: string) => t === TOKEN
        ? { data: { user: { id: USER_ID } }, error: null }
        : { data: { user: null }, error: { message: "bad token" } },
    },
    _uploads: uploads,
    _removed: removed,
    _inserted: inserted,
  };
  return client;
}

function setClients(c: any) { _setTestClient(c, true); _setTestServiceClient(c); }

/** 64-byte MP4 head — 4-byte size box then "ftypisom", zero-padded. */
function mp4Head(): Buffer {
  const buf = Buffer.alloc(64);
  buf.writeUInt32BE(32, 0);
  buf.write("ftypisom", 4, "ascii");
  return buf;
}

const realFetch = globalThis.fetch;

before(() => {
  process.env.SUPABASE_URL = SB;
  // Serve the Range read that postcards /complete performs against the signed
  // video URL. Scoped to storage.test so unrelated requests still hit the real
  // fetch rather than being silently swallowed.
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input?.url ?? "";
    if (!url.startsWith("https://storage.test/")) return realFetch(input, init);
    const head = mp4Head();
    return new Response(new Uint8Array(head), {
      status: 206,
      headers: { "content-range": `bytes 0-${head.length - 1}/1024` },
    });
  }) as typeof globalThis.fetch;
  const app = express();
  app.use(express.json());
  app.use((r: any, _res: any, next: any) => { r.log = { error() {}, info() {}, warn() {}, debug() {} }; next(); });
  app.use("/api", postsRouter);
  app.use("/api", eventsRouter);
  app.use("/api", postcardsRouter);
  return new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => { base = `http://127.0.0.1:${(server.address() as any).port}`; resolve(); });
  });
});

after(() => {
  process.env.SUPABASE_URL = OLD_SUPABASE_URL;
  globalThis.fetch = realFetch;
  return new Promise<void>((r) => server.close(() => r()));
});

describe("POST /api/media/upload — hardening", () => {
  it("kill switch: disable_media_uploads now blocks this path (audit gap)", async () => {
    setClients(makeClient({ flags: { disable_media_uploads: true } }));
    const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#111" } }).jpeg().toBuffer();
    const r = await rawReq("POST", "/api/media/upload", jpeg, "image/jpeg");
    assert.equal(r.body.error, "feature_disabled");
  });

  it("rejects bytes that are not real media even with a valid header", async () => {
    setClients(makeClient());
    const junk = Buffer.from("this is definitely not an image, whatever the header says");
    const r = await rawReq("POST", "/api/media/upload", junk, "image/jpeg");
    assert.equal(r.body.error, "invalid_payload");
    assert.match(String(r.body.message ?? r.body.detail ?? JSON.stringify(r.body)), /Unrecognized|corrupt/i);
  });

  // ── The magic-number sniffer, distinguished from sharp's decode failure ────
  //
  // MEASURED: neutering `verifyUploadedBytes`'s sniff branch (make sniffMedia's
  // null default to the DECLARED kind) left the test above at 13 pass / 0 fail.
  // Junk declared `image/jpeg` still ended in a rejection — but from sharp,
  // three screens later, with the message "Corrupt or undecodable image file",
  // which the loose /Unrecognized|corrupt/i regex also matches. So the test
  // named after the sniffer passed without the sniffer.
  //
  // That matters because sharp is not a backstop on the other branch: VIDEO
  // never reaches processImage, so for video the sniffer is the ONLY thing
  // deciding what the bytes are. The two tests below assert the sniffer's own
  // two verdicts by their own two messages, so neither can be satisfied by a
  // downstream decode failure.

  it("junk bytes are refused BY THE SNIFFER, not by sharp further down", async () => {
    const client = makeClient();
    setClients(client);
    const junk = Buffer.from("this is definitely not an image, whatever the header says");
    const r = await rawReq("POST", "/api/media/upload", junk, "image/jpeg");
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "invalid_payload");
    // The EXACT string lib/mediaPipeline.ts:verifyUploadedBytes emits when
    // sniffMedia returns null. "Corrupt or undecodable image file" — the
    // processImage catch in routes/posts.ts — is a DIFFERENT rejection and must
    // not satisfy this assertion.
    assert.equal(
      r.body.message, "Unrecognized or corrupt media file",
      "this must be the SNIFFER's verdict; a sharp decode failure here means the sniff branch is untested",
    );
    assert.equal(client._uploads.length, 0, "nothing may be stored");
  });

  it("a real, decodable PNG declared as video/mp4 is refused for the KIND MISMATCH", async () => {
    // The case sharp cannot catch: the bytes decode perfectly, so no decode
    // failure exists to fall back on. Only the sniffer notices that what was
    // stored is not what was announced. Without it the request takes the VIDEO
    // branch — no processImage, no EXIF strip — and a photo is stored as a
    // video that every downstream consumer treats as one.
    const client = makeClient();
    setClients(client);
    const realPng = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#4b7" } })
      .png()
      .toBuffer();
    const r = await rawReq("POST", "/api/media/upload", realPng, "video/mp4");
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "invalid_payload");
    assert.equal(
      r.body.message, "Uploaded bytes are image, but video was declared",
      "the declared/actual kind mismatch is the sniffer's second verdict",
    );
    assert.equal(client._uploads.length, 0, "nothing may be stored");
  });

  it("uploads a valid jpeg: EXIF stripped, thumbnail created, additive response fields", async () => {
    const client = makeClient();
    setClients(client);
    const withExif = await sharp({ create: { width: 900, height: 600, channels: 3, background: "#3a5" } })
      .jpeg()
      .withExif({ IFD0: { Copyright: "x" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "16/1 3/1 0/1" } }) // IFD3 = the GPS IFD; `GPS:` planted none (census-media §58)
      .toBuffer();
    const r = await rawReq("POST", "/api/media/upload", withExif, "image/jpeg");
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.ok(r.body.url.includes("post-media/"), `url was: ${r.body.url}`);
    assert.equal(r.body.processed, true);
    assert.equal(r.body.width, 900);
    assert.ok(r.body.thumbnailUrl, "server thumbnail URL expected");
    assert.ok(r.body.feedUrl, "server feed-variant URL expected (0208)");
    // three storage writes: main + .thumb.jpg + .feed.jpg
    assert.equal(client._uploads.length, 3);
    const main = client._uploads.find((u: any) => !u.path.includes(".thumb.") && !u.path.includes(".feed."));
    const meta = await sharp(main.buf).metadata();
    assert.equal(meta.exif, undefined, "stored bytes must carry NO EXIF/GPS");
    const thumb = client._uploads.find((u: any) => u.path.includes(".thumb."));
    const tMeta = await sharp(thumb.buf).metadata();
    assert.ok(Math.max(tMeta.width!, tMeta.height!) <= 400);
    // The feed variant is a SECOND stored copy of the user's photo, so it needs
    // the same privacy guarantee as the original — assert it, do not assume it
    // from the fact that it was derived from the processed buffer.
    const feed = client._uploads.find((u: any) => u.path.includes(".feed."));
    const fMeta = await sharp(feed.buf).metadata();
    assert.equal(fMeta.exif, undefined, "feed variant must carry NO EXIF/GPS either");
    assert.ok(Math.max(fMeta.width!, fMeta.height!) <= FEED_DIM);
  });

  it("rejects an oversized video without uploading", async () => {
    const client = makeClient();
    setClients(client);
    const bigVideo = Buffer.concat([
      Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"),
      Buffer.alloc(101 * 1024 * 1024, 1),
    ]);
    // census-media §28.7: the body is now read BOUNDED — the server answers 400
    // and stops reading the moment the largest per-kind ceiling is passed, so a
    // client still writing may see the socket reset before it reads the answer.
    // Either outcome is a refusal; what must never happen is an upload.
    const r = await rawReq("POST", "/api/media/upload", bigVideo, "video/mp4").catch((e: any) => ({ status: 0, body: { error: e?.code } }));
    assert.ok(r.body.error === "invalid_payload" || r.body.error === "ECONNRESET" || r.body.error === "EPIPE", `refused, got ${JSON.stringify(r.body)}`);
    assert.equal(client._uploads.length, 0);
  });

  it("authenticates BEFORE reading the body: an unauthenticated caller is refused without the server waiting for its bytes", async () => {
    // Declares 200 MB, sends 16 bytes and never ends the body. Before §28.7 the
    // route buffered until 'end' (which never comes) and only then authenticated,
    // so this request hung; now the 401 comes back at once.
    const client = makeClient();
    setClients(client);
    const url = new URL("/api/media/upload", base);
    const res = await new Promise<{ status: number; body: any }>((resolve, reject) => {
      const r = http.request({ agent: false, // census-media §28.12: a fresh connection, never a stale pooled one
        hostname: url.hostname, port: Number(url.port), path: url.pathname, method: "POST",
        headers: { "content-type": "image/jpeg", "content-length": String(200 * 1024 * 1024) },
      }, (resp) => {
        let raw = ""; resp.on("data", (c) => (raw += c));
        resp.on("end", () => { let b: any; try { b = JSON.parse(raw); } catch { b = raw; } resolve({ status: resp.statusCode ?? 0, body: b }); });
      });
      r.on("error", (e: any) => reject(new Error(`connection error before any answer: ${e?.code ?? e} (reusedSocket=${(r as any).reusedSocket}) — census-media §28.12`)));
      r.write(Buffer.alloc(16, 1));
      setTimeout(() => { r.destroy(); reject(new Error("no answer within 3 s — the route waited for the body before authenticating")); }, 3000).unref();
    });
    assert.equal(res.status, 401);
    assert.equal(client._uploads.length, 0);
  });

  // Dimension guard — same path as postcards (task 3598 / migration 2088).
  //
  // The /media/upload route does NOT write post_media rows directly: it uploads
  // to storage and returns metadata for the client to use when writing its own
  // post_media row.  For IMAGES the server always measures dimensions
  // (processImage() — reject on failure), so width/height are never null when
  // this route succeeds.  For VIDEOS they are READ from the container (§37,
  // lib/videoProbe.ts — see mediaVideoTransport.test.ts); a container that
  // states no video track, like the stub below, still yields width=null.
  //
  // The authoritative enforcement is the DB-level CHECK constraint added by
  // migration 2088 (post_media_ready_has_dimensions): ANY post_media INSERT or
  // UPDATE that sets processing_status='ready' with null width/height is
  // rejected at the database, covering both the postcards completion path and
  // any future path that might use this route's storage URL directly.  This
  // test confirms the route's null-dimension contract so the constraint stays
  // as the only guard needed.
  it("video upload: a container stating no video track returns null width/height (DB constraint is the backstop)", async () => {
    const client = makeClient();
    setClients(client);
    // Minimal valid ftyp box recognised by sniffMedia() as video/mp4.
    // Bytes 4-8 = "ftyp"; brand bytes 8-12 = "isom" (not "hei*"/"mif*"/"qt*").
    const mp4Stub = Buffer.concat([
      Buffer.from([0, 0, 0, 16]), // box size = 16 bytes
      Buffer.from("ftyp"),        // box type
      Buffer.from("isom"),        // major brand → video/mp4
      Buffer.from([0, 0, 0, 0]),  // minor version
    ]);
    const r = await rawReq("POST", "/api/media/upload", mp4Stub, "video/mp4");
    assert.equal(r.status, 201, `expected 201, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.processed, false, "videos must not report processed=true");
    assert.equal(r.body.width,  null, "no video track → nothing to measure → null, never a guess");
    assert.equal(r.body.height, null, "no video track → nothing to measure → null, never a guess");
    // One storage upload (the video bytes); no thumbnail or feed variant for videos.
    assert.equal(client._uploads.length, 1, "only the raw video should be stored");
  });

  // HEIC is FAIL-CLOSED — it used not to be, and that was a live GPS leak.
  //
  // This branch previously special-cased image/heic: when processImage() threw,
  // the raw bytes were stored as-is ("fail-soft", so older mobile clients would
  // not lose an upload). The trade was described as a documented gap on a path
  // nothing took. It was neither.
  //
  //   • sniffMedia() classifies the `heic`/`mif1` brands as image/heic and
  //     ALLOWED_MEDIA_MIME accepts image/heic, so these uploads are reachable.
  //   • The bundled libvips (8.18.3) links libheif with the AOM/AV1 codec only
  //     — there is no HEVC decoder plugin in the build. A real iPhone HEIC
  //     therefore fails with "Support for this compression format has not been
  //     built in" EVERY time, taking this branch on every such upload.
  //
  // So the one image format the pipeline could not strip metadata from was the
  // one format it stored untouched: EXIF and GPS intact, written by the code
  // whose entire purpose is to remove them. The sibling transport (postcards
  // /complete) already rejects any image it cannot process, with no HEIC
  // exception; rejecting here makes the two agree.
  it("an undecodable image is REJECTED, never stored raw — HEIC gets no fail-open exemption", async () => {
    const client = makeClient();
    setClients(client);
    // Minimal ftyp box that sniffMedia() classifies as image/heic (brand bytes
    // "heic" → starts with "hei"). Not real HEIC payload, so processImage()
    // throws — the exact branch a genuine iPhone HEIC takes in this build.
    const heicStub = Buffer.concat([
      Buffer.from([0, 0, 0, 16]), // box size = 16 bytes
      Buffer.from("ftyp"),        // box type
      Buffer.from("heic"),        // major brand → image/heic
      Buffer.from([0, 0, 0, 0]),  // minor version
    ]);
    const r = await rawReq("POST", "/api/media/upload", heicStub, "image/heic");
    assert.equal(r.status, 400, `expected 400, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, "invalid_payload");
    assert.equal(
      client._uploads.length, 0,
      "an image whose metadata cannot be stripped must not reach storage at all",
    );
  });

  // The video counterpart of the EXIF strip above: a phone video carries its
  // capture coordinates in the CONTAINER (moov/udta/©xyz), and this transport
  // stored video byte-for-byte. Detailed coverage — length preservation, the
  // Apple location key, the webm refusal — lives in
  // src/test/videoLocationMetadata.test.ts; this asserts the property here, on
  // the certified upload path, so it cannot regress unnoticed.
  it("video upload: container location metadata is stripped before storage", async () => {
    const client = makeClient();
    setClients(client);
    const geotagged = mp4WithLocation();
    assert.ok(
      geotagged.includes(Buffer.from(FIXTURE_ISO6709, "latin1")),
      "fixture must actually be geotagged",
    );
    const r = await rawReq("POST", "/api/media/upload", geotagged, "video/mp4");
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(client._uploads.length, 1, "only the raw video should be stored");
    const stored = client._uploads[0].buf as Buffer;
    assert.equal(
      stored.includes(Buffer.from(FIXTURE_ISO6709, "latin1")), false,
      "stored video must NOT carry the capture coordinates",
    );
    assert.equal(stored.length, geotagged.length, "the scrub must not resize the file");
  });
});

describe("POST /api/events/:id/media — storage-origin validation", () => {
  const hostState: FakeState = {
    flags: {},
    events: [{ id: EVENT_ID, state: "published", host_id: USER_ID }],
    eventRoles: [{ event_id: EVENT_ID, user_id: USER_ID, role: "host" }],
    rsvps: [{ event_id: EVENT_ID, user_id: USER_ID, status: "going" }],
  };

  it("rejects an external URL (previous injection hole)", async () => {
    setClients(makeClient(hostState));
    const r = await jsonReq("POST", `/api/events/${EVENT_ID}/media`, {
      mediaUrl: "https://evil.example.com/tracker.jpg", mediaType: "image",
    });
    assert.equal(r.body.error, "invalid_payload");
    assert.match(String(JSON.stringify(r.body)), /app media URL/i);
  });

  it("accepts an app-storage URL", async () => {
    const client = makeClient(hostState);
    setClients(client);
    const r = await jsonReq("POST", `/api/events/${EVENT_ID}/media`, {
      mediaUrl: `${SB}/storage/v1/object/public/post-media/${USER_ID}/123.jpg`, mediaType: "image",
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.ok(client._inserted.some((i: any) => i.table === "event_media"));
  });

  it("kill switch blocks event media too", async () => {
    setClients(makeClient({ ...hostState, flags: { disable_media_uploads: true } }));
    const r = await jsonReq("POST", `/api/events/${EVENT_ID}/media`, {
      mediaUrl: `${SB}/storage/v1/object/public/post-media/${USER_ID}/123.jpg`,
    });
    assert.equal(r.body.error, "feature_disabled");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Dimension guard — the null-dim response is the upstream signal; the
// postcards /complete endpoint is the downstream enforcement point.
//
// Full chain:
//   1. /media/upload returns { processed: false, width: null, height: null }
//      for VIDEO, which has no server-side measurement (test above). Images no
//      longer reach this state at all — one that cannot be processed is now
//      rejected outright rather than stored unmeasured.
//   2. The client must NOT write processing_status='ready' with those null dims.
//   3. If it tries, the app-level guard in POST /postcards/:id/media/:id/complete
//      rejects before hitting the DB.  The DB CHECK constraint (migration 2088,
//      post_media_ready_has_dimensions) is the final backstop for any code path
//      that bypasses the app guard.
//
// This test exercises step 3 directly: a completion request that omits
// width+height is rejected with "invalid_payload" — the recognisable error code
// a client (or API consumer) can act on.
// ─────────────────────────────────────────────────────────────────────────────
describe("POST /api/postcards/:id/media/:mediaId/complete — null-dim guard rejects 'ready' writes with recognisable error", () => {
  const POST_ID  = "d0000000-0000-4000-a000-000000000020";
  const MEDIA_ID = "d0000000-0000-4000-a000-000000000021";

  function makePostcardsClient() {
    // A minimal fake that satisfies the postcards /complete endpoint:
    //  - post_media lookup returns a video row owned by USER_ID in pending status.
    //  - Any update call returns success (we expect the app-level guard to
    //    fire BEFORE the update, so this path must never be reached in the
    //    null-dim case).
    let updateAttempted = false;
    const client: any = {
    rpc: activeMediaAccountRead,
      from(table: string) {
        const b: any = {
          select() { return b; },
          update(payload: any) {
            if (payload.processing_status === "ready") updateAttempted = true;
            b._updatePayload = payload;
            return b;
          },
          insert() { return b; },
          eq() { return b; },
          or() { return b; }, neq() { return b; },
          is() { return b; }, not() { return b; },
          order() { return b; }, limit() { return b; },
          maybeSingle() {
            if (table === "post_media") {
              return Promise.resolve({
                data: {
                  id:                MEDIA_ID,
                  post_id:           POST_ID,
                  user_id:           USER_ID,
                  media_type:        "video",
                  processing_status: "pending",
                  storage_path:      `${USER_ID}/video-test.mp4`,
                  storage_bucket:    "post-media",
                },
                error: null,
              });
            }
            // feature_flags — no kill switch active
            if (table === "feature_flags") {
              return Promise.resolve({ data: null, error: null });
            }
            return Promise.resolve({ data: null, error: null });
          },
          then(onF: any, onR: any) {
            // For queries that resolve without .maybeSingle / .single
            return Promise.resolve({ data: [], count: b._updatePayload ? 1 : null, error: null }).then(onF, onR);
          },
        };
        return b;
      },
      storage: {
        from() {
          return {
            async upload() { return { data: null, error: null }; },
            getPublicUrl() { return { data: { publicUrl: "" } }; },
            async download() { return { data: { arrayBuffer: async () => new Uint8Array(AUDIO_ONLY_M4A).buffer }, error: null }; }, // census-media §37.8: the stored container states NO display size, so neither source gives one
            // /complete range-reads the uploaded video's first 64 bytes to
            // verify them, since the client wrote straight to Storage and the
            // declared fileSizeBytes proves nothing. The video here is VALID —
            // this test is about the missing dimensions that follow, so
            // verification must succeed and hand off to the dim guard.
            async createSignedUrl(path: string) {
              return { data: { signedUrl: `https://storage.test/signed/${path}` }, error: null };
            },
          };
        },
      },
      auth: {
        getUser: async (t: string) => t === TOKEN
          ? { data: { user: { id: USER_ID } }, error: null }
          : { data: { user: null }, error: { message: "bad token" } },
      },
      _wasUpdateAttempted: () => updateAttempted,
    };
    return client;
  }

  it("completing a video upload without width+height is rejected with invalid_payload — DB constraint never reached", async () => {
    // Simulate the exact scenario that follows a video upload whose
    // /media/upload response carried processed=false + null dims:
    // the client calls /complete but omits the dimensions it did not receive.
    const client = makePostcardsClient();
    setClients(client);

    const r = await jsonReq(
      "POST",
      `/api/postcards/${POST_ID}/media/${MEDIA_ID}/complete`,
      {
        // Exactly what the client passes after receiving { width: null,
        // height: null } from /media/upload (an unprocessed video).
        // Sending null explicitly — not just omitting the fields —
        // ensures we exercise the app-level dimension guard rather than Zod's
        // "Expected number, received null" fallback.
        mimeType:      "video/mp4",
        fileSizeBytes: 1024,
        width:         null,
        height:        null,
      },
    );

    // The recognisable error code: invalid_payload.
    // Message must clearly identify the missing dimension requirement so a
    // client can display a meaningful "re-upload required" rather than a
    // generic failure.
    assert.equal(r.status, 400, `expected 400, got ${r.status}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, "invalid_payload",
      "error code must be 'invalid_payload' so clients can branch on it");
    assert.match(
      String(r.body.message ?? r.body.detail ?? JSON.stringify(r.body)),
      /width.*height|height.*width/i,
      "message must mention width and height so the client can surface a useful prompt",
    );

    // The DB UPDATE must never have been attempted — the app-level guard must
    // catch null dims before they can reach the database.  This ensures the
    // DB constraint (migration 2088) is never relied upon as the *first* line
    // of defence; it remains the backstop for any future code path that forgets
    // to validate.
    assert.equal(client._wasUpdateAttempted(), false,
      "DB update must not be attempted when width/height are null — app guard fires first");
  });

  it("a dimensionless video is PROBED, not refused on its face; with the store down the answer is the store's (census-media §37.8)", async () => {
    // EXPECTATION CHANGED ON PURPOSE (census-media §37.8). This test used to be
    // "rejects dimensionless video WITHOUT any storage round-trip": /complete
    // refused a payload with no width/height before reading storage, so the
    // specific dimension message stayed reachable with the store down. That was
    // right while the client's figure was the only source of a video's size.
    // Since census-media §22, /complete probes the stored container, so a
    // client that sends no dimensions for a video whose container states them
    // was refused for a size the server reads itself.
    //
    // The new rule: refuse only when NEITHER source states a size (the case
    // above, whose stored container states none). So a dimensionless payload
    // MUST reach storage, and with storage failing the size is genuinely
    // unknown: the answer is the retryable storage failure, never the dimension
    // message, and nothing is written. Removing the probe-first order, or
    // restoring the pre-check, turns this red on the storageTouched assertion.
    // Fail-closed on storage is unchanged: nothing is marked ready here.
    let storageTouched = false;
    const client: any = makePostcardsClient();
    const realStorageFrom = client.storage.from.bind(client.storage);
    client.storage.from = (...args: unknown[]) => {
      const handle = realStorageFrom(...(args as []));
      return {
        ...handle,
        async createSignedUrl() {
          storageTouched = true;
          throw new Error("the store is down");
        },
        async download() {
          storageTouched = true;
          throw new Error("the store is down");
        },
      };
    };
    setClients(client);

    const r = await jsonReq(
      "POST",
      `/api/postcards/${POST_ID}/media/${MEDIA_ID}/complete`,
      { mimeType: "video/mp4", fileSizeBytes: 1024, width: null, height: null },
    );

    assert.equal(storageTouched, true,
      "a dimensionless video must be probed — its container may state the size");
    assert.equal(r.status, 503, `expected the storage failure (503), got ${r.status}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.error, "degraded_unavailable");
    assert.doesNotMatch(
      String(r.body.message ?? r.body.detail ?? JSON.stringify(r.body)),
      /width.*height|height.*width/i,
      "an unknown size is not reported as a missing one",
    );
    assert.equal(client._wasUpdateAttempted(), false);
  });
});

describe("sweepExpiredStories — expiry preserves the bytes for the owner's archive", () => {
  it("expires the rows and deletes NO storage object", async () => {
    // This assertion is the inverse of the one it replaces, and the inversion is
    // the decision: expiry ends the AUDIENCE's access, not the owner's, so an
    // expired story stays readable to its owner. The guarantee the old deletion
    // was really providing — that a signed URL handed out before expiry stops
    // working after it — is not dropped; it moved to the token's lifetime, and
    // is proved by "a story link cannot outlive the story" below.
    const removed: Array<{ bucket: string; paths: string[] }> = [];
    const fake: any = {
      from() {
        const b: any = {
          update() { return b; }, eq() { return b; }, lt() { return b; }, is() { return b; },
          select() {
            return Promise.resolve({
              data: [
                { id: "s1", media_url: `${SB}/storage/v1/object/public/post-media/stories/u1/a.jpg` },
                { id: "s2", media_url: "https://elsewhere.example.com/x.jpg" },
              ],
              error: null,
            });
          },
        };
        return b;
      },
      storage: { from: (bucket: string) => ({ remove: async (paths: string[]) => { removed.push({ bucket, paths }); return { data: paths, error: null }; } }) },
    };
    const n = await sweepExpiredStories(fake);
    assert.equal(n, 2, "both rows are still swept to state=expired");
    assert.equal(
      removed.length,
      0,
      "expiry must delete no storage object — the owner's archive depends on the bytes surviving",
    );
  });
});

describe("a story signed URL cannot outlive the story", () => {
  // The boundary #461 turns on. authorizeMediaAccess is a decision about NOW,
  // but a signed URL keeps working for its whole TTL, so the TTL is the only
  // thing that can enforce an expiry once the bytes are no longer deleted.
  const BUCKET = "post-media";
  const PATH = "stories/u1/a.jpg";

  function storyClient(story: any) {
    return {
      from() {
        const b: any = {
          select() { return b; },
          in() { return b; },
          limit() { return Promise.resolve({ data: story ? [story] : [], error: null }); },
        };
        return b;
      },
    } as any;
  }

  it("clamps an audience member's link to the story's remaining life", async () => {
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString(); // 5 minutes
    const deadline = await mediaAccessDeadline(
      storyClient({ owner_id: "u1", state: "active", expires_at: expiresAt }),
      "viewer-2",
      BUCKET,
      PATH,
    );
    assert.notEqual(deadline, null, "an audience member's access to a story has a deadline");
    const remaining = Math.floor(((deadline as number) - Date.now()) / 1000);
    assert.ok(
      remaining > 0 && remaining <= 5 * 60,
      `a link issued now must die with the story, not an hour later — got ${remaining}s`,
    );
  });

  it("leaves the OWNER's own link unclamped, so the archive works", async () => {
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    const deadline = await mediaAccessDeadline(
      storyClient({ owner_id: "u1", state: "active", expires_at: expiresAt }),
      "u1",
      BUCKET,
      PATH,
    );
    assert.equal(deadline, null, "the owner's archive has no expiry");
  });

  // A `saved` story's bytes are published by the HIGHLIGHT it was promoted
  // into, so the Highlight's window is the one the token must die with. This
  // used to return null — no clamp at all — under a comment saying the
  // Highlight governed it, which made the sentence true of nothing.
  function savedClient(highlight: any) {
    return {
      from(table: string) {
        const b: any = {
          select() { return b; },
          in() { return b; },
          limit() {
            if (table === "highlights") {
              return Promise.resolve({ data: highlight ? [highlight] : [], error: null });
            }
            return Promise.resolve({
              data: [{ owner_id: "u1", state: "saved", expires_at: new Date(Date.now() - 60_000).toISOString() }],
              error: null,
            });
          },
        };
        return b;
      },
    } as any;
  }

  it("clamps a saved story's link to the HIGHLIGHT's remaining life, not the story's", async () => {
    const deadline = await mediaAccessDeadline(
      savedClient({ owner_id: "u1", expires_at: new Date(Date.now() + 5 * 60_000).toISOString() }),
      "viewer-2",
      BUCKET,
      PATH,
    );
    assert.notEqual(deadline, null);
    const remaining = Math.floor(((deadline as number) - Date.now()) / 1000);
    assert.ok(
      remaining > 0 && remaining <= 5 * 60,
      `the token must die with the Highlight that publishes these bytes — got ${remaining}s`,
    );
  });

  it("gives a saved story with no Highlight the shortest possible token", async () => {
    // Nothing publishes these bytes to a non-owner. authorizeMediaAccess
    // reaches the same conclusion by falling through to §4; the clamp must not
    // disagree by handing out a full hour.
    const deadline = await mediaAccessDeadline(savedClient(null), "viewer-2", BUCKET, PATH);
    assert.notEqual(deadline, null);
    assert.ok((deadline as number) <= Date.now());
  });

  it("refuses to extend the token when the stories table cannot be read", async () => {
    const failing = {
      from() {
        const b: any = {
          select() { return b; },
          in() { return b; },
          limit() { return Promise.resolve({ data: null, error: { message: "boom" } }); },
        };
        return b;
      },
    } as any;
    const deadline = await mediaAccessDeadline(failing, "viewer-2", BUCKET, PATH);
    assert.notEqual(deadline, null, "a failed read must not restore the full one-hour TTL");
    assert.ok(
      (deadline as number) <= Date.now(),
      "an unreadable stories table yields the shortest possible token, matching this layer's fail-closed posture",
    );
  });
});

// census-media §28.10 — a refused upload is refused BEFORE its body is read. Each request
// declares 200 MB, sends 16 bytes and never ends the body, so an answer can only come from a
// route that decided without waiting for the bytes (the same shape as the §28.7 case).
function refusedBeforeBody(contentType: string): Promise<{ status: number; body: any }> {
  const url = new URL("/api/media/upload", base);
  return new Promise((resolve, reject) => {
    const r = http.request({ agent: false, // census-media §28.12: a fresh connection, never a stale pooled one
      hostname: url.hostname, port: Number(url.port), path: url.pathname, method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": contentType, "content-length": String(200 * 1024 * 1024) },
    }, (resp) => {
      let raw = ""; resp.on("data", (c) => (raw += c));
      resp.on("end", () => { let b: any; try { b = JSON.parse(raw); } catch { b = raw; } resolve({ status: resp.statusCode ?? 0, body: b }); });
    });
    r.on("error", (e: any) => reject(new Error(`connection error before any answer: ${e?.code ?? e} (reusedSocket=${(r as any).reusedSocket}) — census-media §28.12`)));
    r.write(Buffer.alloc(16, 1));
    setTimeout(() => { r.destroy(); reject(new Error("no answer within 3 s — the route waited for the body before refusing")); }, 3000).unref();
  });
}

describe("census-media §28.10 — /media/upload refuses before reading the body", () => {
  it("the kill switch answers feature_disabled without waiting for the bytes", async () => {
    const client = makeClient({ flags: { disable_media_uploads: true } });
    setClients(client);
    const r = await refusedBeforeBody("image/jpeg");
    assert.equal(r.body.error, "feature_disabled");
    assert.equal(client._uploads.length, 0);
  });

  it("an unsupported declared type is refused without waiting for the bytes", async () => {
    const client = makeClient();
    setClients(client);
    const r = await refusedBeforeBody("application/x-msdownload");
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "invalid_payload");
    assert.equal(client._uploads.length, 0);
  });

  it("CONTROL: an admitted upload still stores, and the budget is charged once, not twice", async () => {
    setClients(makeClient());
    _resetRateLimit("media_upload", USER_ID);
    const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#222" } }).jpeg().toBuffer();
    const r = await rawReq("POST", "/api/media/upload", jpeg, "image/jpeg");
    assert.equal(r.status, 201, JSON.stringify(r.body));
    // One upload must leave the bucket at 1: a probe with limit 2 is then still allowed.
    // Charged twice (before AND after the read), the bucket is at 2 and the probe is refused.
    assert.equal(checkRateLimit("media_upload", USER_ID, 2, UPLOAD_RATE_WINDOW_MS).allowed, true, "the upload budget was charged more than once");
    _resetRateLimit("media_upload", USER_ID);
  });
});

// Imported at the TAIL so no cited line above moves (census-media §28.10); ESM hoists imports.
import { checkRateLimit, _resetRateLimit } from "../lib/rateLimit.js";
import { UPLOAD_RATE_WINDOW_MS } from "../lib/mediaPipeline.js";
// census-media §37.8: a real container that states no display size (an audio-only M4A).
import { AUDIO_ONLY_M4A } from "./videoProbeFixtures.js";

// ── TM-create (testing mode, 2026-09-29): POST /events/:id/posts ─────────────
// The post route took `mediaUrls: z.array(z.string().url())` — ANY external URL
// — while POST /events/:id/media beside it refuses anything that is not this
// app's own storage (the "previous injection hole" above: hotlinks, trackers,
// another user's object). A post's media_urls render to every participant just
// like event_media does, so the same storage-ref check now applies per URL.
describe("POST /api/events/:id/posts — mediaUrls storage-origin validation", () => {
  const hostState: FakeState = {
    flags: {},
    events: [{ id: EVENT_ID, state: "published", host_id: USER_ID, attendee_comments_enabled: true }],
    eventRoles: [{ event_id: EVENT_ID, user_id: USER_ID, role: "host" }],
    rsvps: [{ event_id: EVENT_ID, user_id: USER_ID, status: "going" }],
  };
  const APP_URL = `${SB}/storage/v1/object/public/post-media/${USER_ID}/123.jpg`;

  it("rejects an external URL, and writes nothing", async () => {
    const client = makeClient(hostState);
    setClients(client);
    const r = await jsonReq("POST", `/api/events/${EVENT_ID}/posts`, {
      body: "Meet at the gate", mediaUrls: ["https://evil.example.com/tracker.jpg"],
    });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.error, "invalid_payload");
    assert.match(String(JSON.stringify(r.body)), /app media URL/i);
    assert.equal(client._inserted.some((i: any) => i.table === "event_posts"), false);
  });

  it("rejects a list that smuggles one external URL beside an app one", async () => {
    const client = makeClient(hostState);
    setClients(client);
    const r = await jsonReq("POST", `/api/events/${EVENT_ID}/posts`, {
      body: "Photos", mediaUrls: [APP_URL, "https://cdn.other.example/x.jpg"],
    });
    assert.equal(r.body.error, "invalid_payload");
    assert.equal(client._inserted.some((i: any) => i.table === "event_posts"), false);
  });

  it("accepts app-storage URLs and stores them", async () => {
    const client = makeClient(hostState);
    setClients(client);
    const r = await jsonReq("POST", `/api/events/${EVENT_ID}/posts`, { body: "Photos", mediaUrls: [APP_URL] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const row = client._inserted.find((i: any) => i.table === "event_posts")?.row;
    assert.deepEqual(row?.media_urls, [APP_URL]);
  });

  it("CONTROL: a text-only post is unaffected", async () => {
    const client = makeClient(hostState);
    setClients(client);
    const r = await jsonReq("POST", `/api/events/${EVENT_ID}/posts`, { body: "No media" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(client._inserted.find((i: any) => i.table === "event_posts")?.row?.media_urls, []);
  });
});


describe('camera stamps use the verified upload pipeline', () => {
  it('seals the actual stored file under the authenticated owner and returns its protected key', async () => {
    const client = makeClient(), id = randomUUID(), secret = 'a'.repeat(43), path = `${USER_ID}/capture-stamps/${id}.mp4`;
    let sealed: Record<string,string> | undefined;
    (client as any).rpc = async (fn:string, args:any) => {
      if(fn === "account_recovery_status") return activeMediaAccountRead(fn,args);
      assert.equal(fn,'seal_recording_capture'); sealed=args; return {data:path,error:null};
    };
    setClients(client);
    const response=await rawReq('POST','/api/media/upload',PLAIN_MP4,'video/mp4',{'x-portava-capture-token':`${id}.${secret}`});
    assert.equal(response.status,201); assert.equal(response.body.captureAccepted,true); assert.equal(response.body.url,`post-media/${path}`);
    assert.equal(sealed?.p_owner,USER_ID); assert.equal(sealed?.p_hash,createHash('sha256').update(secret).digest('hex'));
    assert.equal(sealed?.p_sha,createHash('sha256').update(client._uploads[0].buf).digest('hex'));
  });
  it('cannot stamp a spoofed media header or write bytes after an invalid capture token', async () => {
    const client=makeClient();setClients(client);
    const result=await rawReq('POST','/api/media/upload',PLAIN_MP4,'video/mp4',{'x-portava-capture-token':'forged'});
    assert.equal(result.status,409); assert.equal(client._uploads.length,0);
    const malformed=await rawReq('POST','/api/media/upload',mp4Head(),'video/mp4',{'x-portava-capture-token':`${randomUUID()}.${'a'.repeat(43)}`});
    assert.equal(malformed.status,400); assert.equal(client._uploads.length,0);
  });
});


describe('main composer upload ownership and cancellation boundary',()=>{
 const operation='30000000-0000-4000-8000-000000000001';
 it('reserves owned immutable paths before bytes and returns a recovery receipt only after finalization',async()=>{
  _resetRateLimit('media_upload',USER_ID);const client=makeClient(),calls:Array<{name:string;args:any}>=[];
  client.rpc=async(name:string,args:any)=>{if(name === "account_recovery_status") return activeMediaAccountRead(name,args);calls.push({name,args});if(name==='reserve_composer_upload')assert.equal(client._uploads.length,0);if(name==='finish_composer_upload')assert.equal(client._uploads.length,3);return {data:{ok:true},error:null};};setClients(client);
  const jpeg=await sharp({create:{width:16,height:16,channels:3,background:'#369'}}).jpeg().toBuffer();
  const result=await rawReq('POST','/api/media/upload',jpeg,'image/jpeg',{'X-Composer-Operation':operation});
  assert.equal(result.status,201,JSON.stringify(result.body));assert.match(result.body.url,new RegExp('^post-media/'+USER_ID+'/composer-drafts/'+operation));
  assert.deepEqual(calls.map(call=>call.name),['reserve_composer_upload','finish_composer_upload']);
  assert.equal(calls[0]!.args.p_digest,createHash('sha256').update(client._uploads[0]!.buf).digest('hex'));
  assert.ok(calls[0]!.args.p_paths.every((path:string)=>path.startsWith(USER_ID+'/composer-drafts/')));
 });
 it('a cancellation that wins finalization removes the late bytes and never returns a media URL',async()=>{
  _resetRateLimit('media_upload',USER_ID);const rows:any[]=[],client=makeClient({composerUploads:rows});
  client.rpc=async(name:string,args:any)=>{if(name === "account_recovery_status") return activeMediaAccountRead(name,args);if(name==='reserve_composer_upload'){rows.push({id:operation,owner_id:USER_ID,state:'cancelled',storage_paths:args.p_paths});return {data:{ok:true},error:null};}return {data:{ok:false,error:'draft_cancelled'},error:null};};setClients(client);
  const jpeg=await sharp({create:{width:16,height:16,channels:3,background:'#369'}}).jpeg().toBuffer();
  const result=await rawReq('POST','/api/media/upload',jpeg,'image/jpeg',{'X-Composer-Operation':operation});
  assert.equal(result.status,409,JSON.stringify(result.body));assert.equal(result.body.url,undefined);
  assert.deepEqual(client._removed[0]!.paths,rows[0].storage_paths);
 });
});
