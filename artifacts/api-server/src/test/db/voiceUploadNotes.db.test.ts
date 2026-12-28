/**
 * PROPOSED: recordings of voice messages that were never sent are removed (proposals/voice_upload_notes.sql and
 * services/telegraph/voiceUploadNotes.ts), on a throwaway copy of the real schema.
 *
 * The doors, the pass, the supabase-js client and the SQL are the real ones. Storage is a loopback server that keeps
 * names and times and answers a removal as Storage does. "Hours ago" is an upload that ran with the clock set back;
 * only the time in its note is moved by hand, because the clock of the database cannot be set.
 */
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import pg from "pg";

import { _setTestClient } from "../../lib/http.js";
import { PHOTO_EVIDENCE_CONSENT_VERSIONS } from "../../lib/intelEvidenceCapture.js";
import { guardStorageAddresses } from "../../lib/media/storageAddressGuard.js";
import { _resetRateLimit } from "../../lib/rateLimit.js";
import { runVoiceUploadSweepTick } from "../../lib/voiceUploadSweep.js";
import { _clearSendTierCache } from "../../domain/telegraph/policies/sendRateLimit.js";
import appealsRouter from "../../routes/appeals.js";
import eventsRouter from "../../routes/events.js";
import groupChatRouter from "../../routes/groupChat.js";
import messagingRouter from "../../routes/messaging.js";
import moderationRouter from "../../routes/moderation.js";
import telegraphVoiceRouter from "../../routes/telegraphVoice.js";
import { ACCOUNT_FILE_COLUMNS } from "../../services/accountDeletion/accountFiles.js";
import { openErasureProviders, type ErasureProviders } from "../helpers/erasureProviders.js";
import { bookingOwnerWorld, type World } from "./bookingOwnerWorld.js";
import { HAVE_DB, seedUser } from "./localDb.js";
import { lit, makeBridge, type Bridge, type BridgeFault } from "./postgrestSqlBridge.js";

const file = (name: string) => readFileSync(new URL(`./proposals/${name}.sql`, import.meta.url), "utf8");
const PROPOSAL = file("voice_upload_notes"), ROLLBACK = file("voice_upload_notes.rollback");
const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** The dead address that the database suites are started with. */
const ORIGIN = "http://127.0.0.1:9";
/** Asks about a name that stands nowhere, so that no place is left out. */
const ASK = "SELECT public.voice_upload_unsent('nobody/voice/' || gen_random_uuid())";

/** The smallest recording the upload door takes: a container with one sound track. */
const box = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat(parts), head = Buffer.alloc(8); head.writeUInt32BE(body.length + 8, 0); head.write(type, 4, "latin1"); return Buffer.concat([head, body]); };
const SOUND = Buffer.concat([box("ftyp", Buffer.from("M4A \0\0\0\0isom", "latin1")), box("moov", box("trak", box("mdia", box("hdlr", Buffer.alloc(8), Buffer.from("soun", "latin1"), Buffer.alloc(12)))))]);

interface Upload { url: string; path: string; mimeType: string; sizeBytes: number }
type Answer = { status: number; body: any };

describe("PROPOSED: recordings that were never sent", { skip: !HAVE_DB }, () => {
  let w: World, pool: pg.Pool, store: ErasureProviders, server: Server, base = "", bridge: Bridge, client: any;
  let alice = "", bob = "", carol = "", chat = "", elsewhere = "";
  /** When Storage says each file was written, and, where that was later, changed. */
  const written = new Map<string, number>(), changed = new Map<string, number>();
  let storageDown = false, storageLies = false, beforeRemoval: (() => Promise<void>) | undefined;
  /** What happens to the next messages on their way into the database and back. */
  let messageWay: { before?: () => Promise<void>; loseAnswer?: true } = {};

  /** A client that knows the schema as it is now: the bridge reads it once, as PostgREST does. */
  function connect() {
    bridge = makeBridge({
      query: async (sql) => (await pool.query(sql)).rows,
      async request(statements, role, claims) {
        const c = await pool.connect(), way = statements.some((s) => s.includes('INSERT INTO public."messages"')) ? messageWay : {};
        try {
          await way.before?.();
          await c.query(`BEGIN; SET LOCAL ROLE ${role}; SELECT set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true)`);
          let last: any;
          for (const s of statements) last = await c.query(s);
          await c.query("COMMIT");
          if (way.loseAnswer) throw Object.assign(new Error("connection lost"), { code: "08006" });
          const row = (Array.isArray(last) ? last.at(-1) : last)?.rows?.[0], value = row ? Object.values(row)[0] : null;
          return typeof value === "string" ? value : JSON.stringify(value ?? null);
        } catch (err) { await c.query("ROLLBACK"); throw err; } finally { c.release(); }
      },
    }, { url: ORIGIN, tokens: () => Object.fromEntries([alice, bob, carol].map((id) => [id, id])) });
    (bridge.client.storage as any).fetch = async (input: any, init: any = {}) => {
      const url = new URL(typeof input === "string" ? input : input.url ?? input);
      if (storageDown) return Response.json({ message: "down", statusCode: "503" }, { status: 503 });
      if (init.method === "DELETE") await beforeRemoval?.();
      if (init.method === "DELETE" && storageLies) return Response.json((JSON.parse(init.body).prefixes as string[]).map((name) => ({ name })));
      const answer = await fetch(store.url + url.pathname, init);
      const [, info, name] = /^\/storage\/v1\/object\/(info\/)?post-media\/(.+)$/.exec(url.pathname) ?? [];
      if (name && init.method === "POST" && answer.ok) written.set(name, Date.now());
      if (!info || !answer.ok || !written.has(name!)) return answer;
      const [created_at, last_modified] = [written, changed.has(name!) ? changed : written].map((times) => new Date(times.get(name!)!).toISOString());
      return Response.json({ ...(await answer.json() as object), created_at, last_modified });
    };
    client = guardStorageAddresses(bridge.client);
    _setTestClient(client, true);
  }

  before(async () => {
    w = await bookingOwnerWorld("voice_notes");
    pool = new pg.Pool({ connectionString: w.url, max: 6 });
    pool.on("error", () => {});
    store = await openErasureProviders(join(mkdtempSync(join(tmpdir(), "voice-notes-")), "log"), async () => false);
    [alice, bob, carol] = ["voice_alice", "voice_bob", "voice_carol"].map(seedUser) as [string, string, string];
    [chat, elsewhere] = [randomUUID(), randomUUID()];
    await w.root.all(`INSERT INTO message_threads (id, thread_type) VALUES ('${chat}', 'group'), ('${elsewhere}', 'group')`);
    // Everybody was there before the oldest recording: with telegraph_history_bound_enabled nobody sees, or can report, what was sent before they came.
    await w.root.all(`INSERT INTO message_thread_members (thread_id, user_id, joined_at) SELECT thread, person, now() - interval '30 days' FROM (VALUES ('${chat}'::uuid, '${alice}'::uuid), ('${chat}', '${bob}'), ('${chat}', '${carol}'), ('${elsewhere}', '${bob}'), ('${elsewhere}', '${carol}')) m(thread, person)`);
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as any).log = { error() {}, warn() {}, info() {}, debug() {}, child() { return this; } }; next(); });
    app.use("/api", telegraphVoiceRouter, messagingRouter, groupChatRouter, moderationRouter, appealsRouter, eventsRouter);
    server = createServer(app);
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    connect();
  });
  after(async () => {
    server?.closeAllConnections(); server?.close();
    await store?.close(); await pool?.end(); await w?.close();
  });
  afterEach(() => { storageDown = storageLies = false; changed.clear(); beforeRemoval = undefined; messageWay = {}; bridge.faults.length = 0; mock.timers.reset(); _resetRateLimit(); _clearSendTierCache(); });

  async function http(method: string, path: string, who: string, body?: unknown): Promise<Answer> {
    const bytes = Buffer.isBuffer(body);
    const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${who}`, "content-type": bytes ? "audio/mp4" : "application/json" }, body: bytes ? new Uint8Array(body) : body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) };
  }
  const query = <T = any>(sql: string, args: unknown[] = []) => w.root.all<Record<string, T>>(sql, args);
  const setSwitch = (on: boolean) => query("UPDATE feature_flags SET enabled = $1 WHERE flag = 'voice_upload_cleanup_enabled'", [on]);
  const hasTable = async () => (await query("SELECT to_regclass('public.voice_upload_notes') IS NOT NULL AS there"))[0]!.there as boolean;

  const taken = new Set<number>();
  /** A moment `hours` ago that no other upload here has: a recording is named after its millisecond. */
  function moment(hours = 0): number {
    let ms = Date.now() - hours * HOUR;
    while (taken.has(ms)) ms -= 1;
    taken.add(ms);
    return ms;
  }
  /** Runs `work` with the clock of the server at `ms`. */
  async function at<T>(ms: number, work: () => Promise<T>): Promise<T> {
    mock.timers.enable({ apis: ["Date"], now: ms });
    try { return await work(); } finally { mock.timers.reset(); }
  }
  /** A recording that went through the upload door `hours` ago. */
  async function upload(hours = 0, who = alice): Promise<Upload> {
    const when = moment(hours);
    const r = await at(when, () => http("POST", "/telegraph/voice/upload", who, SOUND));
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.path, `${who}/voice/${when}.m4a`);
    if (await hasTable()) await noteFrom(r.body.path, when);
    return r.body;
  }
  const noteFrom = (path: string, ms: number) => query("UPDATE voice_upload_notes SET created_at = $2, waiting_since = $2 WHERE path = $1", [path, new Date(ms).toISOString()]);
  const send = (r: Upload, { id = randomUUID(), thread = chat, who = alice, ...more }: Record<string, any> = {}) =>
    http("POST", `/threads/${thread}/voice`, who, { payload: { url: r.url, durationSeconds: 4, waveform: [0.2, 0.7], mimeType: r.mimeType, sizeBytes: r.sizeBytes }, clientId: id, ...more });

  const stored = ({ path }: { path: string }) => store.objectsUnder(path.split("/")[0]!).includes(`post-media/${path}`);
  const noted = async ({ path }: { path: string }) => (await hasTable()) && (await query("SELECT FROM voice_upload_notes WHERE path = $1", [path])).length === 1;
  const state = async (r: { path: string }) => ({ stored: stored(r), noted: await noted(r) });
  const named = async ({ path }: { path: string }) => (await query("SELECT id FROM messages WHERE media_url = $1", [`post-media/${path}`])).length;
  const pass = () => runVoiceUploadSweepTick({ client });
  /** The note is dropped after the answer of the send. */
  async function untilNoteIsGone(r: Upload) {
    for (let n = 0; n < 200 && await noted(r); n += 1) await new Promise((next) => setTimeout(next, 10));
    assert.equal(await noted(r), false, "the note of a sent recording goes");
  }
  const refuse = (method: string, target: string): BridgeFault => (req) => (req.method === method && req.target === target ? { status: 500, body: { code: "XX000", message: "injected" } } : null);
  /** Sent, but the server stopped before it could drop the note: the pass has to find the message itself. */
  async function sentButStillNoted(r: Upload, how: Record<string, any> = {}): Promise<string> {
    bridge.faults.push(refuse("DELETE", "voice_upload_notes"));
    const sent = await at(Number(/(\d+)\.m4a$/.exec(r.path)![1]) + MINUTE, () => send(r, how));
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const refused = () => bridge.failed.some((f) => f.startsWith("DELETE") && f.includes(encodeURIComponent(r.path)));
    for (let n = 0; n < 200 && !refused(); n += 1) await new Promise((next) => setTimeout(next, 10));
    assert.ok(refused(), "CONTROL: the server never tried to drop the note");
    bridge.faults.length = 0;
    assert.deepEqual(await state(r), { stored: true, noted: true }, "CONTROL");
    return sent.body.id;
  }

  // ── without the proposal ───────────────────────────────────────────────────

  describe("before it is applied", () => {
    it("a recording is uploaded and sent as before, also an old one, and the pass removes nothing", async () => {
      const [fresh, old, left] = [await upload(), await upload(72), await upload(72)];
      for (const r of [fresh, old]) {
        assert.equal((await send(r)).status, 201);
        assert.equal(await named(r), 1);
      }
      assert.deepEqual(await pass(), { state: "off" });
      assert.deepEqual([fresh, old, left].map(stored), [true, true, true]);
    });
  });

  // ── the file itself ────────────────────────────────────────────────────────

  describe("the proposal", () => {
    const SHAPE = `SELECT string_agg(x, E'\\n' ORDER BY x) AS shape FROM (
      SELECT 'function ' || p.oid::regprocedure || md5(pg_get_functiondef(p.oid)) || coalesce(p.proacl::text, '') AS x FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
      UNION ALL SELECT 'relation ' || c.relname || c.relkind::text || c.relrowsecurity || coalesce(c.relacl::text, '') FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
      UNION ALL SELECT 'column ' || a.attrelid::regclass || a.attname || format_type(a.atttypid, a.atttypmod) || coalesce(a.attacl::text, '') FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = 'public'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
      UNION ALL SELECT 'constraint ' || conname || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace) q`;
    const shape = async () => (await query<string>(SHAPE))[0]!.shape;
    const run = async (sql: string) => { try { await w.script(sql); return "done"; } catch (err) { await w.script("ROLLBACK"); return (err as Error).message; } };
    let bare = "", installed = "";

    // The hosted database gives everybody every new table and function. Without this, a right that is not taken away would not show.
    before(async () => { for (const what of ["TABLES", "FUNCTIONS"]) await query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ${what} TO PUBLIC, anon, authenticated, service_role`); });
    after(async () => { for (const what of ["TABLES", "FUNCTIONS"]) await query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON ${what} FROM PUBLIC, anon, authenticated, service_role`); });

    it("goes back exactly, except for its switch, which stays off, and can be installed again", async () => {
      bare = await shape();
      assert.equal(await run(PROPOSAL), "done");
      installed = await shape();
      assert.match(await run(PROPOSAL), /already exists/);
      assert.equal(await run(ROLLBACK), "done");
      assert.equal(await shape(), bare);
      assert.deepEqual(await query("SELECT enabled FROM feature_flags WHERE flag = 'voice_upload_cleanup_enabled'"), [{ enabled: false }]);
      assert.equal(await run(PROPOSAL), "done");
      assert.equal(await shape(), installed);
    });

    it("is neither installed nor taken back while its switch is on", async () => {
      await setSwitch(true);
      assert.match(await run(ROLLBACK), /ROLLBACK REFUSED .* is ON/);
      assert.equal(await shape(), installed);
      await setSwitch(false);
      assert.equal(await run(ROLLBACK), "done");
      await setSwitch(true);
      assert.match(await run(PROPOSAL), /already ON/);
      assert.equal(await shape(), bare);
      await setSwitch(false);
      assert.equal(await run(PROPOSAL), "done");
    });

    it("is not installed where a place that may name a recording is missing, or the server cannot read it", async () => {
      assert.equal(await run(ROLLBACK), "done");
      await w.script("REVOKE SELECT ON appeals FROM service_role");
      assert.match(await run(PROPOSAL), /permission denied for table appeals/);
      await w.script("GRANT SELECT ON appeals TO service_role");
      await w.script("ALTER TABLE rab_cash_reports RENAME TO rab_cash_reports_away");
      assert.match(await run(PROPOSAL), /relation "public.rab_cash_reports" does not exist/);
      await w.script("ALTER TABLE rab_cash_reports_away RENAME TO rab_cash_reports");
      assert.equal(await shape(), bare);
      assert.equal(await run(PROPOSAL), "done");
      connect();
    });

    it("nobody but the server reaches the notes, and the server cannot set their age", async () => {
      const may = async (role: string, right: string, column?: string) => (await query("SELECT CASE WHEN $3::text IS NULL THEN has_table_privilege($1, 'voice_upload_notes', $2) ELSE has_column_privilege($1, 'voice_upload_notes', $3, $2) END AS may", [role, right, column ?? null]))[0]!.may;
      for (const role of ["anon", "authenticated"]) {
        for (const right of ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE"]) assert.equal(await may(role, right), false, `${role} ${right}`);
        for (const right of ["SELECT", "INSERT", "UPDATE"]) assert.equal(await may(role, right, "path"), false, `${role} ${right} path`);
      }
      assert.deepEqual([await may("service_role", "SELECT"), await may("service_role", "DELETE"), await may("service_role", "TRUNCATE"), await may("service_role", "INSERT", "path"), await may("service_role", "INSERT", "created_at"), await may("service_role", "UPDATE", "created_at"), await may("service_role", "UPDATE", "path")],
        [true, true, false, true, false, false, false]);
      assert.deepEqual(await query("SELECT r AS role FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) r WHERE has_function_privilege(r, 'public.voice_upload_unsent(text)', 'EXECUTE')"), [{ role: "service_role" }]);
      assert.deepEqual(await query("SELECT relrowsecurity AS on, (SELECT count(*)::int FROM pg_policy WHERE polrelid = c.oid) AS policies FROM pg_class c WHERE oid = 'public.voice_upload_notes'::regclass"), [{ on: true, policies: 0 }]);
    });

    /** Runs `sql` as the server, in a transaction that comes to nothing, after `first`. */
    async function asTheServer(first: string, sql: string): Promise<string> {
      const c = await pool.connect();
      try {
        await c.query(`BEGIN; ${first}; SET LOCAL ROLE service_role`);
        return JSON.stringify((await c.query(sql)).rows);
      } catch (err) { return (err as Error).message; } finally { await c.query("ROLLBACK"); c.release(); }
    }

    it("asks every table of reports, appeals and moderation, and every one that keeps a file of a person", async () => {
      const tables = (await query<string>(`SELECT DISTINCT c.relname AS name FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND a.atttypid::regtype::text IN ('text', 'text[]', 'json', 'jsonb')
          AND (c.relname ~ 'report|appeal|moderation|^rent_buddy_(disputes|policy_flags|safety_events)$' OR c.relname = ANY($1)
            OR a.attname ~ '(media|photo|image|cover|avatar|video|gallery|evidence).*_urls?$|^photos$') ORDER BY 1`, [ACCOUNT_FILE_COLUMNS.map(({ table }) => table)])).map((t) => t.name!);
      const unasked: string[] = [];
      for (const table of tables) {
        // What it asks, it cannot do without: when the server may not read the table, the answer is an error.
        const said = await asTheServer(`REVOKE SELECT ON ${table} FROM PUBLIC, service_role`, ASK);
        if (!said.includes(`permission denied for table ${table}`)) unasked.push(table);
      }
      // Pictures of a place, drawings the server makes, copies in a notice, and files that are to be deleted. What a command
      // on a memory answered: the memory is asked. The receipt of a story: the story is asked, and nothing opens the file of a
      // cancelled one. And the stamps, which take only other names than that of a recording.
      assert.deepEqual(unasked, ["discovery_place_photos", "discovery_places", "generated_visuals", "memory_command_receipts", "notifications", "recording_capture_stamps", "story_publication_receipts", "story_purge_queue"]);
      assert.ok(tables.length > 35, "CONTROL");
      assert.deepEqual([...PHOTO_EVIDENCE_CONSENT_VERSIONS], [], "intel_evidence keeps an address encrypted, so it cannot be asked: its door has to refuse a recording before it opens");
    });

    it("says yes only to a recording that is two days old by its own clock, and only while the switch is on", async () => {
      const path = `${carol}/voice/1600000000000.m4a`;
      const ask = (age: string, on = true) => asTheServer(`INSERT INTO voice_upload_notes (path, owner_id, created_at) VALUES ('${path}', '${carol}', now() - interval '${age}'); UPDATE feature_flags SET enabled = ${on} WHERE flag = 'voice_upload_cleanup_enabled'`, `SELECT voice_upload_unsent('${path}') AS yes`);
      assert.deepEqual([await ask("48 hours 1 minute"), await ask("47 hours 59 minutes"), await ask("90 days", false)], ['[{"yes":true}]', '[{"yes":false}]', '[{"yes":false}]']);
      assert.equal(await asTheServer("SELECT 1", `SELECT voice_upload_unsent('${path}') AS yes`), '[{"yes":false}]', "nor to one that was never noted");
    });

    it("a note can only name a recording of its owner", async () => {
      const add = (path: string) => assert.rejects(query("INSERT INTO voice_upload_notes (path, owner_id) VALUES ($1, $2)", [path, alice]), /voice_upload_notes_path_check/, path);
      for (const path of [`${bob}/voice/1700000000000.m4a`, `${alice}/1700000000000.jpg`, `${alice}/voice/../1700000000000.m4a`, `${alice}/voice/1700000000000.m4a/x`, `covers/${alice}/voice/1700000000000.m4a`, ""]) await add(path);
    });
  });

  // ── installed, switch off ──────────────────────────────────────────────────

  describe("while the switch is off", () => {
    it("a recording is noted before it is stored, and the note goes when it is sent", async () => {
      const r = await upload();
      assert.deepEqual(await query("SELECT owner_id::text FROM voice_upload_notes WHERE path = $1", [r.path]), [{ owner_id: alice }]);
      assert.equal((await send(r)).status, 201);
      await untilNoteIsGone(r);
      assert.equal(stored(r), true);
    });

    it("the note comes first: it is there although the file could not be stored", async () => {
      storageDown = true;
      const when = moment();
      assert.equal((await at(when, () => http("POST", "/telegraph/voice/upload", alice, SOUND))).status, 500);
      assert.deepEqual(await state({ path: `${alice}/voice/${when}.m4a` }), { stored: false, noted: true });
    });

    it("a note that cannot be written does not stop the upload", async () => {
      bridge.faults.push(refuse("POST", "voice_upload_notes"));
      const r = await upload();
      assert.deepEqual(await state(r), { stored: true, noted: false });
      assert.equal((await send(r)).status, 201);
    });

    it("the pass removes nothing, whether the switch is off or its row is missing", async () => {
      const r = await upload(72);
      assert.deepEqual(await pass(), { state: "off" });
      await query("DELETE FROM feature_flags WHERE flag = 'voice_upload_cleanup_enabled'");
      try {
        assert.deepEqual(await pass(), { state: "off" });
        const late = await upload(72);
        assert.equal((await send(late)).status, 201, "without the row an old recording is sent as before");
      } finally { await query("INSERT INTO feature_flags (flag, enabled) VALUES ('voice_upload_cleanup_enabled', false)"); }
      assert.deepEqual(await state(r), { stored: true, noted: true });
    });

    it("an old recording is not taken: one that was removed while the switch was on would play nothing", async () => {
      const r = await upload(25), late = await send(r);
      assert.deepEqual([late.status, late.body.error, await named(r)], [410, "recording_expired", 0]);
    });

    it("an app that does not know that answer: every press is refused and writes nothing, and a new recording goes out", async () => {
      const id = randomUUID(), old = await upload(25);
      for (let press = 1; press <= 3; press += 1) assert.equal((await send(old, { id })).status, 410);
      assert.equal((await send(await upload())).status, 201);
      assert.deepEqual([await named(old), (await query("SELECT FROM messages WHERE idempotency_key = $1", [id])).length], [0, 0]);
    });
  });

  // ── the pass ───────────────────────────────────────────────────────────────

  describe("while the switch is on", () => {
    before(async () => { await setSwitch(true); });
    beforeEach(async () => { await query("DELETE FROM voice_upload_notes"); });
    after(async () => { await setSwitch(false); });

    it("uploaded and refused: two days later the file is gone and the note as well", async () => {
      const r = await upload(49);
      const refused = await at(Date.now() - 49 * HOUR, () => send(r, { thread: elsewhere }));
      assert.deepEqual([refused.status, await named(r)], [403, 0]);
      assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 0, failed: 0 });
      assert.deepEqual(await state(r), { stored: false, noted: false });
      assert.deepEqual(await pass(), { state: "ran", removed: 0, kept: 0, failed: 0 });
    });

    it("uploaded and sent: two days later the file is there and the message still names it", async () => {
      const r = await upload(49);
      assert.equal((await at(Date.now() - 49 * HOUR, () => send(r))).status, 201);
      await untilNoteIsGone(r);
      assert.deepEqual(await pass(), { state: "ran", removed: 0, kept: 0, failed: 0 });
      assert.deepEqual([stored(r), await named(r)], [true, 1]);
    });

    it("a note whose file was never stored goes as well", async () => {
      const r = await upload(49);
      assert.equal((await client.storage.from("post-media").remove([r.path])).data.length, 1);
      assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 0, failed: 0 });
      assert.equal(await noted(r), false);
    });

    it("another server removes the file between the look at it and its removal: that is no failure", async () => {
      const r = await upload(49), gone = { state: "ran", removed: 1, kept: 0, failed: 0 };
      let other: unknown;
      beforeRemoval = async () => { beforeRemoval = undefined; other = await pass(); };
      assert.deepEqual([await pass(), other], [gone, gone]);
      assert.deepEqual(await state(r), { stored: false, noted: false });
    });

    it("what was never noted is left alone", async () => {
      const r = await upload(72);
      await query("DELETE FROM voice_upload_notes WHERE path = $1", [r.path]);
      await pass();
      assert.equal(stored(r), true);
    });

    const report = (id: string, body: object = {}) => http("POST", `/messages/${id}/report`, bob, { reason: "It frightened me", ...body });
    const messageGoes = (id: string) => query("DELETE FROM messages WHERE id = $1", [id]);
    const own = (r: Upload, columns: Record<string, unknown>) => { const all = { id: randomUUID(), thread_id: chat, sender_id: alice, body: "", ...columns }; return query(`INSERT INTO messages (${Object.keys(all)}) VALUES (${Object.keys(all).map((_, n) => `$${n + 1}`)}) RETURNING id`, Object.values(all)).then(([row]) => row!.id as string); };
    /** What names the recording. Every one of these is still noted, as after a send that lost its last step. */
    const NAMED: Record<string, (r: Upload) => Promise<unknown>> = {
      "a message": (r) => sentButStillNoted(r),
      "a message that was stored although the server heard of an error": async (r) => { messageWay = { loseAnswer: true }; assert.equal((await at(Date.now() - 49 * HOUR, () => send(r))).status, 500); assert.equal(await named(r), 1); },
      "a message its sender deleted": async (r) => { const id = await sentButStillNoted(r); assert.equal((await http("DELETE", `/messages/${id}`, alice)).status, 200); },
      "a message a moderator removed": async (r) => { await query("UPDATE messages SET deleted_at = now() WHERE id = $1", [await sentButStillNoted(r)]); },
      "a message of somebody else, such as a copy": (r) => own(r, { sender_id: bob, media_url: r.url }),
      "an older spelling of its address": (r) => own(r, { media_url: `${ORIGIN}/storage/v1/object/public/${r.url}?download=1` }),
      "its address in capitals and with percent signs": (r) => own(r, { media_url: `${ORIGIN}/storage/v1/object/public/${encodeURIComponent(r.url.toUpperCase())}` }),
      "the small picture of a message": (r) => own(r, { media_thumbnail_url: `${r.url}?x=1` }),
      "the text of a message": async (r) => { assert.equal((await http("POST", `/threads/${chat}/messages`, alice, { body: `It is at ${r.url}, listen` })).status, 201); },
      "an earlier text of a message": async (r) => { const id = await own(r, { body: `Listen: ${r.url}` }); assert.equal((await http("PATCH", `/threads/${chat}/messages/${id}`, alice, { body: "Never mind" })).status, 200); },
      "only a report about the message": async (r) => { const id = await sentButStillNoted(r); assert.equal((await report(id)).status, 201); await messageGoes(id); },
      "only a report about the chat": async (r) => { const id = await sentButStillNoted(r); assert.equal((await http("POST", `/threads/${chat}/report`, bob, { reason: "All of it" })).status, 201); await messageGoes(id); },
      "only what the moderators keep of a report": async (r) => { const id = await sentButStillNoted(r); assert.equal((await http("POST", "/moderation/report", bob, { subjectType: "message", subjectId: id, category: "harassment" })).status, 201); await messageGoes(id); },
      "a report it was attached to": async (r) => { assert.equal((await http("POST", "/moderation/report", alice, { subjectType: "user", subjectId: carol, category: "safety_concern", imageUrl: `${ORIGIN}/storage/v1/object/public/${r.url}` })).status, 201); await query("UPDATE moderation_reports SET status = 'dismissed' WHERE reporter_id = $1", [alice]); },
      "an appeal it was attached to": async (r) => { assert.equal((await http("POST", "/appeals", alice, { targetType: "post", targetId: randomUUID(), reason: "This recording shows it", evidenceUrl: `${ORIGIN}/storage/v1/object/public/${r.url}` })).status, 201); },
      "an appeal that writes one digit of it with a percent sign": async (r) => { assert.equal((await http("POST", "/appeals", alice, { targetType: "post", targetId: randomUUID(), reason: "This recording shows it", evidenceUrl: `${ORIGIN}/storage/v1/object/public/${r.url.replace(/(\d)(\d\.m4a)$/, "%3$1$2")}` })).status, 201); },
      "a message that writes digits of it as JSON may": async (r) => { assert.equal((await http("POST", `/threads/${chat}/messages`, alice, { body: `{"url":"${r.url.replace(/\/voice\/(\d)(\d)/, "/voice/\\u003$1\\u003$2")}"}` })).status, 201); },
      "something it was saved on": (r) => query("WITH m AS (INSERT INTO memories (owner_id) VALUES ($1) RETURNING id) INSERT INTO memory_items (memory_id, media_url, media_type) SELECT id, $2, 'audio/mp4' FROM m", [alice, r.url]),
      "a saved draft of an event": async (r) => { assert.equal((await http("POST", "/events/drafts", alice, { title: "Listen", coverUrl: r.url })).status, 201); },
      // No app writes an address into these. A request by hand can.
      "a safety report about a Buddy": (r) => query("INSERT INTO rent_buddy_safety_events (actor_user_id, target_user_id, event_type, metadata) VALUES ($1, $2, 'harassment_reported', jsonb_build_object('notes', $3::text))", [alice, carol, `Listen to ${r.url}`]),
      "the words of an older report": (r) => query("INSERT INTO reports (reporter_id, target_type, target_id, reason_code, reason_detail) VALUES ($1, 'user', $2, 'harassment', $3)", [alice, carol, `Listen to ${r.url}`]),
      "the evidence of an older report": (r) => query("WITH r AS (INSERT INTO reports (reporter_id, target_type, target_id, reason_code) VALUES ($1, 'user', $2, 'harassment') RETURNING id) INSERT INTO report_evidence (report_id, evidence_type, content_ref) SELECT id, 'file', $3 FROM r", [alice, carol, r.url]),
      "a report about the picture of a place": (r) => query("INSERT INTO place_image_reports (place_id, image_url, reported_by) VALUES ('db/1', $1, $2)", [r.url, alice]),
      "a verdict of the moderators on the file": (r) => query("INSERT INTO post_media_moderation_ledger (storage_path, key_role, verdict) VALUES ($1, 'original', 'rejected')", [r.path]),
      "a decision of the moderators": (r) => query("INSERT INTO moderation_actions (target_user_id, action_type, metadata) VALUES ($1, 'warning', jsonb_build_object('file', $2::text))", [alice, r.url]),
    };
    for (const [what, name] of Object.entries(NAMED)) it(`the file stays while this names it: ${what}. One that nothing names goes in the same pass`, async () => {
      await query("UPDATE feature_flags SET enabled = true WHERE flag IN ('telegraph_report_evidence_enabled', 'moderation_report_capture_enabled')");
      const [r, twin] = [await upload(49), await upload(49)];
      await name(r);
      assert.deepEqual(await state(r), { stored: true, noted: true }, "CONTROL");
      assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 1, failed: 0 });
      assert.deepEqual([await state(r), await state(twin)], [{ stored: true, noted: false }, { stored: false, noted: false }]);
    });

    it("these are all the places: a recording that was sent, edited and reported in every way is named nowhere else", async () => {
      const r = await upload(1), sent = await send(r), id = sent.body.id as string;
      const { body } = (await query<string>("SELECT body FROM messages WHERE id = $1", [id]))[0]!;
      assert.equal((await http("PATCH", `/threads/${chat}/messages/${id}`, alice, { body: body!.replace("0.7", "0.8") })).status, 200);
      assert.equal((await report(id)).status, 201);
      assert.equal((await http("POST", `/threads/${chat}/report`, bob, { reason: "All of it" })).status, 201);
      assert.equal((await http("POST", "/moderation/report", bob, { subjectType: "message", subjectId: id, category: "harassment" })).status, 201);
      assert.equal((await http("POST", `/threads/${chat}/messages/${id}/save`, bob, {})).status, 201);
      await query(`CREATE TEMP TABLE found (place text)`);
      await query(`DO $$ DECLARE c record; hit boolean; BEGIN
        FOR c IN SELECT a.attrelid::regclass AS t, a.attname AS col FROM pg_attribute a JOIN pg_class k ON k.oid = a.attrelid
          WHERE k.relnamespace = 'public'::regnamespace AND k.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid::regtype::text IN ('text', 'character varying', 'text[]', 'json', 'jsonb')
        LOOP EXECUTE format('SELECT EXISTS (SELECT FROM %s WHERE strpos(%I::text, %L) > 0)', c.t, c.col, '${r.path}') INTO hit; IF hit THEN INSERT INTO found VALUES (c.t || '.' || c.col); END IF; END LOOP; END $$`);
      assert.deepEqual((await query<string>("SELECT place FROM found ORDER BY place")).map((f) => f.place),
        ["message_edits.previous_body", "messages.body", "messages.media_url", "moderation_report_captures.snapshot", "telegraph_report_evidence.body_snapshot", "telegraph_report_evidence.context", "telegraph_report_evidence.media_url_snapshot"]);
      await query("DROP TABLE found");
    });

    describe("a file is removed only when it is two days old by every clock", () => {
      const NOTE = (r: Upload, ms: number) => noteFrom(r.path, ms);
      const STORAGE = async (r: Upload, ms: number) => { written.set(r.path, ms); };
      const WRITTEN = async (r: Upload, ms: number) => { written.set(r.path, ms); changed.set(r.path, Date.now() - 60 * HOUR); };
      const CHANGED = async (r: Upload, ms: number) => { changed.set(r.path, ms); };
      // A note that is too young is not even looked at: it must not take the place of one that is due.
      for (const [clock, set, kept] of [["the note", NOTE, 0], ["the storage, for when it was written,", WRITTEN, 1], ["the storage, for when it was changed,", CHANGED, 1]] as const) it(`${clock} says a minute less: it stays; a minute more: it goes`, async () => {
        const r = await upload(60);
        await set(r, Date.now() - 48 * HOUR + MINUTE);
        assert.deepEqual(await pass(), { state: "ran", removed: 0, kept, failed: 0 });
        assert.deepEqual(await state(r), { stored: true, noted: true });
        await set(r, Date.now() - 48 * HOUR - MINUTE);
        assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 0, failed: 0 });
        assert.deepEqual(await state(r), { stored: false, noted: false });
      });

      it("its name says a minute less: it stays; a minute more: it goes", async () => {
        const [young, old] = [await upload(48 - 1 / 60), await upload(48 + 1 / 60)];
        for (const r of [young, old]) { await NOTE(r, Date.now() - 60 * HOUR); await STORAGE(r, Date.now() - 60 * HOUR); }
        assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 1, failed: 0 });
        assert.deepEqual([await state(young), await state(old)], [{ stored: true, noted: true }, { stored: false, noted: false }]);
      });
    });

    describe("what cannot be read or removed for certain keeps the file and the note, and is tried again", () => {
      const FAULTS: Record<string, (r: Upload) => (() => Promise<unknown>) | void> = {
        "the storage does not answer": () => { storageDown = true; return async () => { storageDown = false; }; },
        "the storage refuses the removal": (r) => store.fail("storage.remove", `post-media/${r.path}`, "refuse"),
        "the storage passes over the file": (r) => store.fail("storage.remove", `post-media/${r.path}`, "keep"),
        "the storage says that it removed the file, and has not": () => { storageLies = true; return async () => { storageLies = false; }; },
        "the note cannot be sent to the end of the line": () => { bridge.faults.push(refuse("PATCH", "voice_upload_notes")); return async () => { bridge.faults.length = 0; }; },
        "the database refuses the search": () => { bridge.faults.push(refuse("POST", "rpc/voice_upload_unsent")); return async () => { bridge.faults.length = 0; }; },
        "the storage does not know when it was written": (r) => { const when = written.get(r.path)!; written.delete(r.path); return async () => { written.set(r.path, when); }; },
      };
      for (const [what, fault] of Object.entries(FAULTS)) it(what, async () => {
        const r = await upload(49), repair = fault(r);
        assert.deepEqual(await pass(), { state: "ran", removed: 0, kept: 0, failed: 1 });
        assert.deepEqual(await state(r), { stored: true, noted: true });
        await repair?.();
        assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 0, failed: 0 });
        assert.deepEqual(await state(r), { stored: false, noted: false });
      });

      it("a table that may name it is missing", async () => {
        const r = await upload(49);
        await query("ALTER TABLE moderation_report_captures RENAME TO moderation_report_captures_away");
        try { assert.deepEqual(await pass(), { state: "ran", removed: 0, kept: 0, failed: 1 }); } finally { await query("ALTER TABLE moderation_report_captures_away RENAME TO moderation_report_captures"); }
        assert.deepEqual(await state(r), { stored: true, noted: true });
        assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 0, failed: 0 });
      });

      it("a rule hides the messages from the server", async () => {
        const r = await upload(49);
        await sentButStillNoted(r);
        // Only inside this transaction the server has to keep to the rules of the tables, and a rule shows it no message.
        const c = await pool.connect();
        try {
          await c.query("BEGIN; ALTER ROLE service_role NOBYPASSRLS; CREATE POLICY none ON voice_upload_notes USING (true); SET LOCAL ROLE service_role");
          await assert.rejects(c.query(ASK), /row-level security/);
        } finally { await c.query("ROLLBACK"); c.release(); }
        assert.deepEqual(await state(r), { stored: true, noted: true });
      });

      it("the switch cannot be read", async () => {
        const r = await upload(49);
        bridge.faults.push(refuse("GET", "feature_flags"));
        assert.deepEqual(await pass(), { state: "unreadable" });
        assert.deepEqual(await state(r), { stored: true, noted: true });
        bridge.faults.length = 0;
        assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 0, failed: 0 });
      });

      it("the answer of the removal is lost: the file is gone, and the next pass finds that out", async () => {
        const r = await upload(49);
        store.fail("storage.remove", `post-media/${r.path}`, "lost");
        const first = await pass();
        assert.deepEqual([first.state === "ran" && first.removed + first.failed, stored(r)], [1, false]);
        await pass();
        assert.deepEqual(await state(r), { stored: false, noted: false });
      });

      it("the notes cannot be read", async () => {
        const r = await upload(49);
        bridge.faults.push(refuse("GET", "voice_upload_notes"));
        assert.deepEqual(await pass(), { state: "unreadable" });
        assert.deepEqual(await state(r), { stored: true, noted: true });
      });

      it("the file is gone and its note cannot be dropped: that is a failure, and the next pass drops it", async () => {
        const r = await upload(49);
        bridge.faults.push(refuse("DELETE", "voice_upload_notes"));
        assert.deepEqual(await pass(), { state: "ran", removed: 0, kept: 0, failed: 1 });
        assert.deepEqual(await state(r), { stored: false, noted: true });
        bridge.faults.length = 0;
        assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 0, failed: 0 });
        assert.equal(await noted(r), false);
      });

      it("the search for one recording takes too long: the others are removed, and next time they come first", async () => {
        const [slow, r] = [await upload(50), await upload(49)];
        bridge.faults.push((req) => (req.target === "rpc/voice_upload_unsent" && (req.body as any).note === slow.path ? { status: 500, body: { code: "57014", message: "canceling statement due to statement timeout" } } : null));
        assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 0, failed: 1 });
        assert.deepEqual([await state(slow), await state(r)], [{ stored: true, noted: true }, { stored: false, noted: false }]);
        const later = await upload(48.5);
        const asked: string[] = [];
        bridge.faults.unshift((req) => { if (req.target === "rpc/voice_upload_unsent") asked.push((req.body as any).note); return null; });
        assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 0, failed: 1 });
        assert.deepEqual(asked, [later.path, slow.path]);
      });

      it("a hundred files that cannot be removed do not stand before the next one", async () => {
        const stuck = (n: number) => `${carol}/voice/${1_700_000_000_000 + n}.m4a`;
        await query("INSERT INTO voice_upload_notes (path, owner_id, created_at, waiting_since) SELECT $1 || '/voice/' || (1700000000000 + n) || '.m4a', $1::uuid, now() - interval '90 days', now() - interval '90 days' FROM generate_series(1, 100) n", [carol]);
        for (let n = 1; n <= 100; n += 1) { store.put(`post-media/${stuck(n)}`); written.set(stuck(n), 1_700_000_000_000); store.fail("storage.remove", `post-media/${stuck(n)}`, "refuse"); }
        const r = await upload(49);
        assert.deepEqual(await pass(), { state: "ran", removed: 0, kept: 0, failed: 100 });
        assert.equal(stored(r), true, "CONTROL: a pass takes a hundred");
        await pass();
        assert.deepEqual(await state(r), { stored: false, noted: false });
      });
    });

    describe("something happens while the pass runs", () => {
      /** Two recordings; `work` runs while the first is on its way out. */
      async function during(work: (second: Upload) => Promise<unknown>) {
        const [first, second] = [await upload(50), await upload(49)];
        beforeRemoval = async () => { beforeRemoval = undefined; await work(second); };
        return { first, second, said: await pass() };
      }

      it("a report comes in that names a recording: its file stays", async () => {
        const { first, second, said } = await during(async (r) => { assert.equal((await http("POST", "/moderation/report", alice, { subjectType: "user", subjectId: carol, category: "safety_concern", imageUrl: `${ORIGIN}/storage/v1/object/public/${r.url}` })).status, 201); });
        assert.deepEqual(said, { state: "ran", removed: 1, kept: 1, failed: 0 });
        assert.deepEqual([stored(first), stored(second)], [false, true]);
      });

      it("the switch goes off: no further file is removed", async () => {
        const { first, second, said } = await during(() => setSwitch(false));
        await setSwitch(true);
        assert.deepEqual(said, { state: "ran", removed: 1, kept: 1, failed: 0 });
        assert.deepEqual([stored(first), await state(second)], [false, { stored: true, noted: true }]);
      });

      it("the switch goes off and all of it is taken back: no further file is removed", async () => {
        try {
          const { first, second, said } = await during(async () => { await setSwitch(false); await w.script(ROLLBACK); });
          assert.deepEqual([said, stored(first), stored(second)], [{ state: "ran", removed: 0, kept: 0, failed: 2 }, false, true]);
        } finally { await w.script(PROPOSAL); await setSwitch(true); connect(); }
      });
    });

    describe("a late send against the pass", () => {
      it("the send first: right before its day is over it is taken, and a pass that runs while the message is on its way leaves the file", async () => {
        const r = await upload(24 - 1 / 60);
        await noteFrom(r.path, Date.now() - 49 * HOUR); written.set(r.path, Date.now() - 49 * HOUR);
        // The message is on its way to the database while the pass runs.
        let arrived!: () => void, goOn!: () => void;
        const onItsWay = new Promise<void>((done) => { arrived = done; }), held = new Promise<void>((done) => { goOn = done; });
        messageWay = { before: () => { arrived(); return held; } };
        const sending = send(r);
        await onItsWay;
        messageWay = {};
        try { assert.deepEqual(await pass(), { state: "ran", removed: 0, kept: 1, failed: 0 }); } finally { goOn(); }
        assert.equal((await sending).status, 201);
        assert.deepEqual([stored(r), await named(r)], [true, 1]);
        await untilNoteIsGone(r);
      });

      it("the pass first: the send is refused, writes nothing, and the same message goes out with a new upload", async () => {
        const id = randomUUID(), r = await upload(49);
        assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 0, failed: 0 });
        const late = await send(r, { id });
        assert.deepEqual([late.status, late.body.error, await named(r)], [410, "recording_expired", 0]);
        const again = await upload(), sent = await send(again, { id, uploadedBefore: [r.url] });
        assert.deepEqual([sent.status, sent.body.mediaUrl, stored(again)], [201, again.url, true]);
      });

      it("between the two: a day old and not removed yet, it is refused already, so nothing can come before the pass", async () => {
        const r = await upload(24 + 1 / 60);
        assert.equal((await send(r)).status, 410);
        assert.deepEqual([stored(r), await named(r)], [true, 0]);
      });

      it("the switch cannot be read: an old recording is refused, a fresh one is not", async () => {
        const [old, fresh] = [await upload(25), await upload()];
        bridge.faults.push((req) => (req.method === "GET" && req.target === "feature_flags" && req.params.get("flag") === "eq.voice_upload_cleanup_enabled" ? { status: 500, body: { code: "XX000", message: "injected" } } : null));
        assert.deepEqual([(await send(old)).status, (await send(fresh)).status], [410, 201]);
      });
    });

    describe("a try that got no answer had arrived after all", () => {
      it("the same recording again, long after its day: answered with that message", async () => {
        const id = randomUUID(), r = await upload(72), first = await at(Date.now() - 72 * HOUR, () => send(r, { id }));
        const again = await send(r, { id });
        assert.deepEqual([again.status, again.body.id, again.body.idempotentReplay, await named(r)], [200, first.body.id, true, 1]);
      });

      it("uploaded again: one message, its file stays, and the second upload is cleaned up", async () => {
        const id = randomUUID(), first = await upload(72), one = await at(Date.now() - 72 * HOUR, () => send(first, { id }));
        await untilNoteIsGone(first);
        const second = await upload(49), two = await send(second, { id, uploadedBefore: [first.url] });
        assert.deepEqual([two.status, two.body.id, two.body.mediaUrl], [200, one.body.id, first.url]);
        assert.equal((await query("SELECT FROM messages WHERE idempotency_key = $1", [id])).length, 1);
        assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 0, failed: 0 });
        assert.deepEqual([stored(first), stored(second)], [true, false]);
      });

      it("the first try is written while the second is on its way into the database: that one is answered with it", async () => {
        const id = randomUUID(), [a, b] = [await upload(23), await upload()];
        let arrived!: () => void, goOn!: () => void;
        const onItsWay = new Promise<void>((done) => { arrived = done; }), held = new Promise<void>((done) => { goOn = done; });
        messageWay = { before: () => { arrived(); return held; } };
        const second = send(b, { id, uploadedBefore: [a.url] });
        await onItsWay;
        messageWay = {};
        const first = await send(a, { id }).finally(goOn), answered = await second;
        assert.deepEqual([first.status, answered.status, answered.body.id, answered.body.mediaUrl], [201, 200, first.body.id, a.url]);
        assert.equal((await query("SELECT FROM messages WHERE idempotency_key = $1", [id])).length, 1);
      });

      it("one after the other: one message, and the app hears of it whichever of the two was first", async () => {
        for (const winner of ["the first upload", "the second"] as const) {
          const id = randomUUID(), [a, b] = [await upload(23), await upload()];
          const early = winner === "the first upload" ? await send(a, { id }) : null;
          const now = await send(b, { id, uploadedBefore: [a.url] });
          if (!early) assert.equal((await send(a, { id })).status, 409, "nobody waits for this answer any more");
          assert.deepEqual([now.status, now.body.mediaUrl], early ? [200, a.url] : [201, b.url]);
          assert.equal((await query("SELECT FROM messages WHERE idempotency_key = $1", [id])).length, 1, winner);
        }
      });

      it("CONTROL: another recording under the same id is still refused", async () => {
        const id = randomUUID(), [a, b] = [await upload(), await upload()];
        assert.equal((await send(a, { id })).status, 201);
        assert.deepEqual([(await send(b, { id })).status, (await send(b, { id, uploadedBefore: [b.url, 7, null] })).status], [409, 409]);
      });
    });

    it("the recording of somebody who left is removed as well", async () => {
      const dave = seedUser("voice_dave");
      // Whoever leaves cannot upload any more, so the note is written as the door writes it.
      const when = Date.now() - 49 * HOUR, r = { path: `${dave}/voice/${when}.m4a` };
      store.put(`post-media/${r.path}`); written.set(r.path, when);
      await client.from("voice_upload_notes").insert({ path: r.path, owner_id: dave });
      await noteFrom(r.path, when);
      await query("DELETE FROM auth.users WHERE id = $1", [dave]);
      assert.deepEqual(await state(r), { stored: true, noted: true });
      assert.deepEqual(await pass(), { state: "ran", removed: 1, kept: 0, failed: 0 });
      assert.deepEqual(await state(r), { stored: false, noted: false });
    });
  });
});
