/**
 * Who may put a recording into a message, and for how long.
 *
 * The hourly pass removes a recording that no message names (services/telegraph/voiceUploadNotes.ts). So no message may
 * come to name one later: every door that takes the address of a file, and both doors for editing, refuse a recording,
 * and the voice door takes it for a day and stores the address as the upload gave it.
 *
 * The real routes and the real client over an in-memory database. The whole way with the real database, and what the
 * pass removes, is in db/voiceUploadNotes.db.test.ts.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/voiceRecordingDoors.test.ts
 */
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";

import { _clearTestClient, _setTestClient } from "../lib/http.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { _setTestServiceClient } from "../lib/supabase.js";
import { runVoiceUploadSweepTick, startVoiceUploadSweep, stopVoiceUploadSweep } from "../lib/voiceUploadSweep.js";
import { _clearSendTierCache } from "../domain/telegraph/policies/sendRateLimit.js";
import groupChatRouter from "../routes/groupChat.js";
import healthRouter from "../routes/health.js";
import messagingRouter from "../routes/messaging.js";
import telegraphKindsRouter from "../routes/telegraphKinds.js";
import telegraphVoiceRouter from "../routes/telegraphVoice.js";
import { awaitLoggerTransportReady } from "./helpers/loggerTransportReady.js";
import { ownedFilesWorld, type OwnedFilesWorld } from "./helpers/ownedFilesWorld.js";

const ME = "a1000000-0000-4000-a000-000000000001", OTHER = "a1000000-0000-4000-a000-000000000002", THREAD = "a1000000-0000-4000-a000-00000000000a";
/** The dead address that this suite is started with. Started without it, the photos below are refused as well. */
const ORIGIN = "http://127.0.0.1:9";
const HOUR = 3_600_000;
const SWITCH = "voice_upload_cleanup_enabled";

const NOTES = "voice_upload_notes";

const recording = (hoursAgo = 0, who = ME) => `post-media/${who}/voice/${Date.now() - hoursAgo * HOUR}.m4a`;
const photo = `post-media/${ME}/1718000000000.jpg`;
/** Every address of one file that some door takes for it. */
const spellings = (bare: string): Record<string, string> => ({
  "as the upload gave it": bare,
  "with another ending": bare.replace(".m4a", ".webm"),
  "percent-encoded": bare.replace("/voice/", "%2Fvoice%2F"),
  "with a query": `${bare}?download=1`,
  "with the owner in capitals": bare.replace(ME, ME.toUpperCase()),
  "public storage address": `${ORIGIN}/storage/v1/object/public/${bare}`,
  "image storage address": `${ORIGIN}/storage/v1/render/image/public/${bare}?width=400`,
  "signed storage address": `${ORIGIN}/storage/v1/object/sign/${bare}?token=t`,
  "app media address": `https://app.example.test/api/media/file/${bare}`,
});

let w: OwnedFilesWorld, server: http.Server, base = "";

before(async () => {
  await awaitLoggerTransportReady(); // before a clock is replaced below: the logger starts by the real one
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use("/api", telegraphVoiceRouter, messagingRouter, groupChatRouter, telegraphKindsRouter, healthRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((ready) => server.once("listening", ready));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});
beforeEach(() => {
  w = ownedFilesWorld();
  w.tokens.me = ME;
  w.tables.profiles = [ME, OTHER].map((id) => ({ id, account_status: "active", role: "user", user_account_states: [] }));
  w.tables.message_threads = [{ id: THREAD, status: "active", is_e2ee: false }];
  w.tables.message_thread_members = [ME, OTHER, randomUUID()].map((user_id) => ({ thread_id: THREAD, user_id, left_at: null }));
  w.tables.feature_flags = [];
  w.tables.messages = [];
  _setTestClient(w.client, true);
  _resetRateLimit(); _clearSendTierCache();
});
after(() => {
  _clearTestClient();
  server.closeAllConnections(); server.close();
});

async function call(method: string, path: string, body: object | Buffer): Promise<{ status: number; body: any }> {
  const bytes = Buffer.isBuffer(body);
  const r = await fetch(base + path, { method, headers: { authorization: "Bearer me", "content-type": bytes ? "audio/mp4" : "application/json" }, body: bytes ? new Uint8Array(body) : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
}
const voice = (url: string, more: object = {}) => call("POST", `/threads/${THREAD}/voice`, { payload: { url, durationSeconds: 3, mimeType: "audio/mp4", sizeBytes: 900, waveform: [0.1] }, ...more });
const messages = () => w.tables.messages!;
const switchRow = (enabled: boolean) => { w.tables.feature_flags = [{ flag: SWITCH, enabled }]; };

describe("only the voice door puts a recording into a message", () => {
  const media = (body: object) => call("POST", `/threads/${THREAD}/media`, { mediaUrl: photo, mediaType: "image", ...body });
  const typed = (kind: string, payload: object) => call("POST", `/threads/${THREAD}/typed-messages`, { kind, payload });
  const album = (asset: object) => typed("MEDIA_ALBUM", { assets: [{ url: photo, mediaType: "image" }, { url: photo, mediaType: "image", ...asset }] });
  const doors: Record<string, (ref: string) => ReturnType<typeof call>> = {
    "a photo": (mediaUrl) => media({ mediaUrl }),
    "a video": (mediaUrl) => media({ mediaUrl, mediaType: "video" }),
    "the small picture of a photo": (thumbnailUrl) => media({ thumbnailUrl }),
    "an album": (url) => album({ url }),
    "a small picture in an album": (thumbnailUrl) => album({ thumbnailUrl }),
    "a GIF": (url) => typed("GIF", { url }),
    "the still picture of a GIF": (stillUrl) => typed("GIF", { url: photo, stillUrl }),
  };
  for (const [name, send] of Object.entries(doors)) it(`${name} is never a recording, however it is spelled; a photo still is one`, async () => {
    for (const [how, ref] of Object.entries(spellings(recording()))) {
      const r = await send(ref);
      assert.deepEqual([r.status, r.body.error, messages().length], [400, "invalid_payload", 0], how);
    }
    assert.equal((await send(photo)).status, 201);
    assert.equal(messages().length, 1);
  });

  it("nor is it the sound of a note about a memory; that note can be sent, also with an address among its words", async () => {
    const note = (more: object) => typed("MEMORY_NOTE", { memoryNoteId: "n1", authorId: ME, ...more });
    assert.equal((await note({ voiceAssetId: recording() })).status, 400);
    assert.equal((await note({ mediaAssetIds: ["asset-1", recording(30)] })).status, 400);
    assert.equal(messages().length, 0);
    assert.equal((await note({ voiceAssetId: "asset-1", text: `It was at ${recording()}` })).status, 201);
  });

  const envelope = (url: string, waveform = [0.1]) => JSON.stringify({ kind: "VOICE", envelopeVersion: "1", payload: { url, durationSeconds: 3, waveform, mimeType: "audio/mp4" } });
  for (const door of [`/threads/${THREAD}/messages`, "/messages"]) it(`editing (PATCH ${door.replace(THREAD, ":id")}/:id) does not give a message another recording`, async () => {
    const id = randomUUID(), mine = recording(1), before = envelope(mine);
    messages().push({ id, thread_id: THREAD, sender_id: ME, body: before, msg_type: "voice", media_url: mine, deleted_at: null });
    const edit = (body: string) => call("PATCH", `${door}/${id}`, { body });
    for (const other of [recording(30), recording(0), recording(0, OTHER), ...Object.values(spellings(recording(2)))]) {
      const r = await edit(envelope(other));
      assert.deepEqual([r.status, r.body.error, messages()[0]!.body], [400, "invalid_payload", before], other);
    }
    assert.equal((await edit(JSON.stringify({ kind: "MEDIA_ALBUM", payload: { assets: [{ url: recording(30) }] } }))).status, 400, "nor an album");
    // What stays possible: the same recording, and words.
    const again = envelope(mine, [0.9]);
    assert.equal((await edit(again)).status, 200);
    assert.equal(messages()[0]!.body, again);
    const words = `It was at ${recording(30)} yesterday`;
    assert.equal((await edit(words)).status, 200);
    assert.equal(messages()[0]!.body, words);
  });
});

describe("the voice door", () => {
  it("stores the address as the upload gave it, however it is spelled", async () => {
    for (const [how, ref] of Object.entries(spellings(recording()))) {
      const bare = `post-media/${ME}/voice/${/\d{13}\.\w+/.exec(ref)![0]}`;
      const r = await voice(ref);
      if (["signed storage address", "app media address"].includes(how)) { assert.equal(r.status, 400, `${how}: never taken here`); continue; }
      assert.equal(r.status, 201, `${how}: ${JSON.stringify(r.body)}`);
      const [stored] = messages().splice(0);
      assert.deepEqual([stored!.media_url, JSON.parse(stored!.body).payload.url, r.body.mediaUrl], [bare, bare, bare], how);
    }
  });

  it("takes a recording for a day after its upload once the clean-up is installed, whether it is switched on or off", async () => {
    for (const enabled of [false, true]) {
      switchRow(enabled);
      assert.equal((await voice(recording(23.9))).status, 201);
      const late = await voice(recording(24.1));
      assert.deepEqual([late.status, late.body.error, messages().length], [410, "recording_expired", 1]);
      assert.match(late.body.message, /Press Send once more/, "an app that does not know the code shows this");
      messages().length = 0;
    }
  });

  it("takes one of any age where the clean-up is not installed, and none that is too old where that cannot be read", async () => {
    assert.equal((await voice(recording(24 * 365))).status, 201);
    // Only the row of this switch: the stop for all messages reads the same table, and refuses first.
    const from = w.client.from.bind(w.client);
    (w.client as any).from = (table: string) => {
      const q: any = from(table);
      if (table !== "feature_flags") return q;
      const select = q.select.bind(q);
      q.select = (...columns: unknown[]) => { const s = select(...columns), eq = s.eq.bind(s); s.eq = (c: string, v: string) => (v === SWITCH ? { maybeSingle: async () => ({ data: null, error: { code: "57014", message: "timeout" } }) } : eq(c, v)); return s; };
      return q;
    };
    assert.deepEqual([(await voice(recording(25))).status, (await voice(recording(1))).status], [410, 201]);
  });

  it("answers a repeated recording with its message before it asks for the age", async () => {
    switchRow(true);
    const clientId = randomUUID(), old = recording(72);
    const body = JSON.stringify({ kind: "VOICE", envelopeVersion: "1", payload: { url: old, durationSeconds: 3, waveform: [0.1], mimeType: "audio/mp4", sizeBytes: 900 } });
    messages().push({ id: "first", thread_id: THREAD, sender_id: ME, idempotency_key: clientId, body, msg_type: "voice", media_url: old, created_at: new Date().toISOString(), deleted_at: null });
    const again = await voice(old, { clientId });
    assert.deepEqual([again.status, again.body.id, again.body.mediaUrl], [200, "first", old]);
    const uploadedAgain = await voice(recording(), { clientId, uploadedBefore: [old] });
    assert.deepEqual([uploadedAgain.status, uploadedAgain.body.id, uploadedAgain.body.mediaUrl], [200, "first", old]);
    for (const uploadedBefore of [undefined, null, 7, {}, old, [7, null, {}]]) assert.equal((await voice(recording(), { clientId, uploadedBefore })).status, 409, "CONTROL: without that word it is another recording");
    assert.equal(messages().length, 1);
  });
});

describe("the note of an upload", () => {
  const box = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat(parts), head = Buffer.alloc(8); head.writeUInt32BE(body.length + 8, 0); head.write(type, 4, "latin1"); return Buffer.concat([head, body]); };
  const SOUND = Buffer.concat([box("ftyp", Buffer.from("M4A \0\0\0\0isom", "latin1")), box("moov", box("trak", box("mdia", box("hdlr", Buffer.alloc(8), Buffer.from("soun", "latin1"), Buffer.alloc(12)))))]);
  /** Storage that remembers what was there when each file came. */
  const stored: Array<{ path: string; noted: boolean }> = [];
  beforeEach(() => {
    stored.length = 0;
    Object.defineProperty(w.client, "storage", { configurable: true, value: { from: () => ({ upload: async (path: string) => { stored.push({ path, noted: (w.tables[NOTES] ?? []).some((n) => n.path === path) }); return { data: { path }, error: null }; } }) } });
  });
  /** `answer` stands in for what the database says to a new note. As with the real client, a request without a signal waits for as long as it takes. */
  const notes = (answer: () => Promise<unknown>) => {
    const from = w.client.from.bind(w.client), cutBy = (signal: AbortSignal) => new Promise((_, cut) => signal.addEventListener("abort", () => cut(signal.reason)));
    (w.client as any).from = (table: string) => (table !== NOTES ? from(table) : { insert: () => ({ then: (ok: any, bad: any) => answer().then(ok, bad), abortSignal: (signal: AbortSignal) => Promise.race([answer(), cutBy(signal)]) }) });
  };

  it("is there before the file is", async () => {
    const r = await call("POST", "/telegraph/voice/upload", SOUND);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(stored, [{ path: r.body.path, noted: true }]);
    assert.deepEqual(w.tables[NOTES]!.map((n) => [n.path, n.owner_id]), [[r.body.path, ME]]);
  });

  for (const [what, answer] of Object.entries({
    "the table is not there": async () => ({ data: null, error: { code: "PGRST205", message: "Could not find the table 'public.voice_upload_notes' in the schema cache" } }),
    "the database refuses it": async () => ({ data: null, error: { code: "23514", message: "injected" } }),
    "the request fails": async () => { throw new Error("socket closed"); },
    "the database does not answer": () => new Promise(() => {}),
  })) it(`the recording is stored all the same when ${what}`, { timeout: 15_000 }, async () => {
    notes(answer);
    const r = await call("POST", "/telegraph/voice/upload", SOUND);
    assert.deepEqual([r.status, stored.map((s) => s.path)], [201, [r.body.path]]);
  });
});

/** Notes that are due, the one that waits longest first, and a database that finds nothing that names them. */
function due(paths: string[], unsent: () => Promise<unknown> = async () => ({ data: true, error: null })) {
  w.tables[NOTES] = paths.map((path, n) => ({ path, created_at: "2024-01-01T00:00:00Z", waiting_since: `2024-01-01T00:${String(n).padStart(2, "0")}:00Z` }));
  (w.client as any).rpc = (name: string) => (name === "voice_upload_unsent" ? unsent() : Promise.resolve({ data: null, error: { code: "PGRST202", message: "no such function" } }));
}
const left = () => w.tables[NOTES]!.map((n) => n.path);

describe("a pass has an end", () => {
  const old = (n: number) => `${ME}/voice/${1_600_000_000_000 + n}.m4a`;
  const SECOND = 1_000, MINUTE = 60 * SECOND;
  let looked: string[] = [], removed: string[] = [];
  /** Storage whose answers take as long as `wait` says; a file that was removed is gone. */
  function storage({ look = async () => {}, remove = async () => {} }: { look?: () => Promise<unknown>; remove?: () => Promise<unknown> }) {
    looked = []; removed = [];
    const at = "2024-01-01T00:00:00Z";
    Object.defineProperty(w.client, "storage", { configurable: true, value: {
      getBucket: async (id: string) => ({ data: { id }, error: null }),
      from: () => ({
        info: async (path: string) => { looked.push(path); await look(); return removed.includes(path) ? { data: null, error: { status: 400, statusCode: "404", message: "Object not found" } } : { data: { createdAt: at, lastModified: at }, error: null }; },
        remove: async (paths: string[]) => { await remove(); removed.push(...paths); return { data: paths.map((name) => ({ name })), error: null }; },
      }),
    } });
  }
  /** Runs a pass with a clock that only moves when everybody waits. Says how long it took. */
  async function timed() {
    mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
    const from = Date.now();
    let said: Awaited<ReturnType<typeof runVoiceUploadSweepTick>> | undefined;
    void runVoiceUploadSweepTick({ client: w.client }).then((pass) => { said = pass; });
    for (let n = 0; !said && n < 2_000; n += 1) { for (let k = 0; k < 5; k += 1) await new Promise((next) => setImmediate(next)); if (!said) mock.timers.tick(SECOND); }
    return { said, took: Date.now() - from };
  }
  it("only a recording is removed, by the very name its upload gave it, although the storage has all of these", async () => {
    storage({});
    due([`${ME}/1718000000000.jpg`, `../${ME}/voice/1718000000000.m4a`, `${ME}/voice/1718000000000.m4a?x`, `${ME.toUpperCase()}/voice/1718000000000.m4a`, old(1)]);
    assert.deepEqual((await timed()).said, { state: "ran", removed: 1, kept: 0, failed: 4 });
    assert.deepEqual(removed, [old(1)]);
  });

  const never = () => new Promise<never>(() => {});
  const after = (ms: number) => () => new Promise<void>((done) => { setTimeout(done, ms); });
  beforeEach(() => switchRow(true));
  afterEach(() => mock.timers.reset());

  for (const [what, silent] of Object.entries({
    "the storage does not say anything about a file": () => storage({ look: never }),
    "the storage does not answer the removal": () => storage({ remove: never }),
    "the database does not answer the search": () => { storage({}); due(left(), never); },
  })) it(`${what}: it gives up after half a minute, asks about no other file, and says so`, async () => {
    due([old(1), old(2), old(3)]);
    silent();
    const { said, took } = await timed();
    assert.deepEqual(said, { state: "ran", removed: 0, kept: 0, failed: 1 });
    assert.ok(took <= 31 * SECOND, `${took} ms`);
    assert.deepEqual([new Set(looked), removed, left()], [new Set([old(1)]), [], [old(1), old(2), old(3)]]);
  });

  for (const table of ["feature_flags", NOTES]) it(`the database does not answer about ${table}: nothing is known after half a minute`, async () => {
    due([old(1)]); storage({});
    const from = w.client.from.bind(w.client);
    (w.client as any).from = (name: string) => { const q: any = from(name); if (name === table) q.select = () => { const s: any = new Proxy(function () {}, { get: (_t, key) => (key === "then" ? () => {} : () => s) }); return s; }; return q; };
    const { said, took } = await timed();
    assert.deepEqual([said, looked], [{ state: "unreadable" }, []]);
    assert.ok(took <= 31 * SECOND, `${took} ms`);
  });

  it("slow answers: it ends after five minutes, and the next one goes on where it stopped", async () => {
    const all = Array.from({ length: 30 }, (_, n) => old(n));
    due(all);
    storage({ look: after(10 * SECOND) }); // twice for each file
    const first = await timed();
    assert.ok(first.took > 5 * MINUTE && first.took <= 5.5 * MINUTE, `${first.took} ms`);
    const gone = removed.length;
    assert.deepEqual([first.said, removed, left()], [{ state: "ran", removed: gone, kept: 0, failed: 0 }, all.slice(0, gone), all.slice(gone)]);
    mock.timers.reset();
    await timed();
    assert.deepEqual(removed, all);
  });
});

describe("what the health page says about the hourly pass", () => {
  let hours = 0;
  const tick = async () => {
    const nowMs = Date.now() + (hours += 1) * HOUR;
    await runVoiceUploadSweepTick({ client: w.client, nowMs });
    const r = await fetch(`${base}/healthz/schedulers`), { jobs } = (await r.json()) as { jobs: Record<string, any>[] };
    const job = jobs.find((j) => j.job === "voiceUploadSweep")!;
    assert.equal(job.lastRunAt, new Date(nowMs).toISOString());
    return { page: r.status, status: job.status, succeeded: job.lastSuccessAt === job.lastRunAt, failures: job.consecutiveFailures, detail: job.detail };
  };

  it("switched off or not installed is no failure", async () => {
    const off = { page: 200, status: "healthy", succeeded: true, failures: 0, detail: "switched off" };
    assert.deepEqual(await tick(), off);
    switchRow(false);
    assert.deepEqual(await tick(), off);
  });

  it("a pass that cannot run, or leaves something behind, is one, until one succeeds", async () => {
    const failing = (failures: number, detail?: string) => ({ page: 503, status: "failing", succeeded: false, failures, detail });
    switchRow(true);
    due([`${ME}/1718000000000.jpg`]);
    assert.deepEqual(await tick(), failing(1, "last pass: removed 0, kept 0, failed 1"));
    w.readErrors[NOTES] = { code: "42P01", message: "no such table" };
    assert.deepEqual(await tick(), failing(2));
    w.readErrors.feature_flags = { code: "57014", message: "timeout" };
    assert.deepEqual(await tick(), failing(3));
    delete w.readErrors.feature_flags; delete w.readErrors[NOTES];
    due([]);
    assert.deepEqual(await tick(), { page: 200, status: "healthy", succeeded: true, failures: 0, detail: "last pass: removed 0, kept 0, failed 0" });
    // A fault nobody thought of is a failure as well, not an end of the process.
    assert.deepEqual(await runVoiceUploadSweepTick({ client: { from() { throw new Error("injected"); } } }), { state: "unreadable" });
  });

  it("once an hour, from two minutes after the start, and a second start makes no second loop", async () => {
    let passes = 0;
    _setTestServiceClient({ from() { passes += 1; throw new Error("counted"); } } as never);
    mock.timers.enable({ apis: ["setTimeout"] });
    const later = async (ms: number) => { mock.timers.tick(ms); for (let k = 0; k < 5; k += 1) await new Promise((next) => setImmediate(next)); return passes; };
    try {
      startVoiceUploadSweep(); startVoiceUploadSweep();
      assert.deepEqual([await later(119_000), await later(1_000), await later(HOUR - 1_000), await later(1_000), await later(HOUR)], [0, 1, 1, 2, 3]);
      stopVoiceUploadSweep();
      assert.equal(await later(2 * HOUR), 3);
    } finally { stopVoiceUploadSweep(); mock.timers.reset(); _setTestServiceClient(null); }
  });
});
