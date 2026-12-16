import { memoryEditFixture } from '../helpers/memoryEditFixture.js';
/**
 * memoryKernelParticipants.db.test.ts — the §17 writes that used to happen
 * AFTER memory_kernel_execute returned, now inside it (migration 3911), driven
 * through the REAL routers over HTTP on the full chain scripts/local-db/up.sh
 * replays. census-highlights-memories §CB.
 *
 * WHAT WAS WRONG (census §CA.4, found in batch 1). With `memory_kernel_enabled`
 * ON in production, four canonical writes still bypassed the kernel:
 *   - POST /me/memory-drafts (Telegraph §10.2) inserted the Memory directly;
 *   - POST /memories and POST /trips/:tripId/memory inserted the participants'
 *     memory_tags rows after the kernel returned;
 *   - every type / occurrence-name write went through a direct UPDATE after the
 *     kernel (memoryCanonicalFields.reconcileCanonicalFields);
 *   - POST /memories/:id/items/from-post linked the source post by a follow-up UPDATE.
 * Each of those writes had no domain event, no receipt and no outbox row.
 *
 * HOW THIS FILE PROVES THE FIX. Every route below runs over
 * ./memoryPostgrestBridge.ts as service_role, and the bridge logs every
 * statement it issues. A case asserts BOTH:
 *   - the canonical rows exist, written by the SAME transaction as the
 *     memory_domain_events row (equal `xmin` — PostgreSQL's own record of
 *     which transaction last wrote a row), and
 *   - the route issued no canonical write of its own: the only statement that
 *     touches memories / memory_tags / memory_items is the kernel RPC.
 * P11 then installs 2711's function (the production definition before 3911,
 * from the rollback file), shows the routes still tag and type correctly
 * against it — the "code first, migration later" order — and restores 3911.
 *
 * FLAGS are answered in memory with production's values (2026-10-23); the
 * bridge never writes feature_flags. `memory_from_own_media_enabled` is OFF in
 * production (owner decision applied 22:29Z, audit id 217); P7/P8 turn it on IN
 * MEMORY ONLY to prove the code behind that switch.
 *
 *   P1  POST /memories: participants, type and occurrence text written by the kernel's transaction
 *   P2  the same Idempotency-Key replayed: one Memory, one tag, one event
 *   P3  POST /trips/:tripId/memory: the crew tagged and TRIP typed by the kernel's transaction
 *   P4  PATCH /memories/:id memoryType: the type written by UPDATE_MEMORY itself; other events keep 2711's refs shape
 *   P5  POST /me/memory-drafts, kernel ON: CREATE_MEMORY, no direct insert
 *   P6  POST /me/memory-drafts, kernel OFF: refusal, no draft, source, or save
 *   P7  POST /memories/:id/items/from-post: the source link in the kernel's own INSERT
 *   P8  a source post that is not the owner's: 3999's guard refuses inside the kernel and NOTHING is written
 *   P9  a malformed participant list is refused by name before any write
 *   P10 the actor and an id with no profile are never tagged
 *   P11 against 2711 the routes still tag and type (the compat arms), then 3911 is restored byte for byte
 *   P12 a refusal on the draft's kernel path keeps its own answer (400), and nothing is written
 *   Q1–Q10 every other Memory command through its own route — CONFIRM, CHANGE_VISIBILITY, CHANGE_PLACE,
 *       ADD_MEDIA, REMOVE_MEDIA, ADD_PERSON, REMOVE_PERSON, ARCHIVE (memory_kernel_execute) and MERGE,
 *       SPLIT (memory_graph_kernel_execute): its event, in the transaction that wrote its rows, and no
 *       canonical write by the route
 *
 * Run: bash scripts/local-db/run-tests.sh (after up.sh), or with LOCAL_DB_URL set:
 *   node --import tsx/esm --test src/test/db/memoryKernelParticipants.db.test.ts
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { HAVE_DB, exec, psql, rows, scalar, seedUser } from "./localDb.js";
import { memoryBridge } from "./memoryPostgrestBridge.js";
import { _setTestClient } from "../../lib/http.js";
import { dispatchMemoryCommand } from "../../services/memory/MemoryDomainService.js";
import { runMemoryOutboxDrainPass } from "../../services/memoryProjections/outboxDrainRunner.js";
import memoriesRouter from "../../routes/memories.js";
import telegraphMemoryRouter from "../../routes/telegraphMemory.js";
import memoryGraphRouter from "../../routes/memoryGraph.js";
// The kernel's event log and outbox are named through lib/memoryOutbox.ts, the one module check:memory-table-ownership lets name them.
import { MEMORY_EVENT_TABLE as EVENTS, MEMORY_OUTBOX_TABLE as OUTBOX } from "../../lib/memoryOutbox.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROLLBACK_3911 = resolve(HERE, "../../../../../db/rollback/2026-10-23-3911-memory-kernel-create-participants-rollback.sql");

/** Production's values for every flag these routes read (feature_flags, 2026-10-23). */
const PROD_FLAGS: Record<string, boolean> = {
  memory_kernel_enabled: true,
  memory_location_precision_enabled: true,
  memory_type_enabled: true,
  memory_place_occurrence_name_enabled: true,
  memory_from_own_media_enabled: false,
  memory_merge_split_enabled: true,
};

const TAG = `mkp${randomUUID().slice(0, 8)}`;
let owner = "";
let viewer = "";
const TOKEN = `tok-${TAG}`;
const VIEWER_TOKEN = `tok-${TAG}-v`;
let flags: Record<string, boolean> = { ...PROD_FLAGS };
let log: string[] = [];
let server: http.Server | null = null;
let base = "";

function install(): void {
  log = [];
  _setTestClient(memoryBridge({ flags, log, tokens: { [TOKEN]: owner, [VIEWER_TOKEN]: viewer } }), true);
}

function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: any }> {
  if (method === "PATCH" && /^\/api\/memories\/[0-9a-f-]+$/.test(path) && body && typeof body === "object") {
    const row = rows<Record<string, unknown>>(`SELECT * FROM public.memories WHERE id='${path.split('/').at(-1)}'`)[0];
    if (row) body = memoryEditFixture(row, body as Record<string, unknown>);
  }
  return new Promise((resolvePromise, reject) => {
    const url = new URL(path, base);
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({
      hostname: url.hostname, port: Number(url.port), path: url.pathname + url.search, method, agent: false, // a fresh connection each call: a kept-alive socket the server closed while O1 drained is an ECONNRESET, not a finding
      headers: { "content-type": "application/json", authorization: `Bearer ${TOKEN}`, ...headers },
    }, (res) => {
      let raw = "";
      res.on("data", (c) => (raw += c));
      res.on("end", () => { let b: any; try { b = JSON.parse(raw); } catch { b = raw; } resolvePromise({ status: res.statusCode ?? 0, body: b }); });
    });
    r.on("error", reject);
    if (payload) r.write(payload);
    r.end();
  });
}

/** The statements that WROTE something (the bridge's reads are all `SELECT COALESCE(json_agg(t.*) …`). */
const writes = (): string[] => log.filter((s) => !s.startsWith("SELECT COALESCE(json_agg(t.*)") && !s.startsWith("SELECT json_build_array(count(*))"));
/** A write that names one of the Memory aggregate's canonical tables. */
const CANONICAL_WRITE = /^(WITH w AS \()?(INSERT INTO|UPDATE|DELETE FROM) public\.(memories|memory_tags|memory_items)\b/;
const KERNEL_RPC = /^SELECT json_build_array\(public\.memory_kernel_execute\(/;

function assertOnlyTheKernelWroteTheMemory(label: string, kernel: RegExp = KERNEL_RPC): void {
  const w = writes();
  assert.equal(w.filter((s) => kernel.test(s)).length, 1, `${label}: exactly one kernel call:\n${w.join("\n")}`);
  const direct = w.filter((s) => CANONICAL_WRITE.test(s));
  assert.deepEqual(direct, [], `${label}: the route wrote the Memory aggregate itself, outside the kernel`);
}

/** xmin of a row: the id of the transaction that last wrote it. */
const xminOf = (table: string, where: string): string | null => scalar(`SELECT xmin::text FROM public.${table} WHERE ${where}`);

/** Every statement of a migration-shaped file, run as the harness superuser (the lead's apply role). */
function applyFile(path: string): void {
  const r = psql(readFileSync(path, "utf8"));
  assert.equal(r.status, 0, `${path} did not apply:\n${r.stderr}`);
}
/** memory_kernel_execute as production and portava-ci run it today (2711), read-only 2026-10-23. */
const PRODUCTION_2711_MD5 = "542cc3a256e7452a5629cc5d87e7a45f";
const kernelDefMd5 = (): string | null => scalar(`SELECT md5(pg_get_functiondef('public.memory_kernel_execute(jsonb)'::regprocedure))`);

// The installed definition includes later reviewed migrations. Put the exact
// function and comment back after exercising the pre-3911 compatibility path.
function captureKernel() {
  const result = psql(`SELECT pg_get_functiondef('public.memory_kernel_execute(jsonb)'::regprocedure) || ';' ||
    format('COMMENT ON FUNCTION public.memory_kernel_execute(jsonb) IS %L;', obj_description('public.memory_kernel_execute(jsonb)'::regprocedure, 'pg_proc'));`);
  assert.equal(result.status, 0, result.stderr);
  const definition = kernelDefMd5();
  const comment = () => scalar(`SELECT md5(obj_description('public.memory_kernel_execute(jsonb)'::regprocedure, 'pg_proc'))`);
  const commentBefore = comment();
  return () => {
    const restored = psql(result.stdout);
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(kernelDefMd5(), definition, "restore the installed Memory kernel exactly");
    assert.equal(comment(), commentBefore, "restore the installed kernel comment");
  };
}

describe("§17: a Memory's participants, type, occurrence text and source post are written by the kernel's own transaction (3911)", { skip: !HAVE_DB }, () => {
  before(async () => {
    owner = seedUser(`${TAG}o`);
    viewer = seedUser(`${TAG}v`);
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => { req.log = { error: () => {}, warn: () => {}, info: () => {}, child: () => req.log }; next(); });
    app.use("/api", memoriesRouter);
    app.use("/api", telegraphMemoryRouter);
    app.use("/api", memoryGraphRouter);
    server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server!.once("listening", r));
    base = `http://127.0.0.1:${(server.address() as any).port}`;
    assert.ok((kernelDefMd5() ?? "").length === 32, "memory_kernel_execute exists");
    assert.equal(scalar(`SELECT position('INSERT INTO public.memory_tags' IN pg_get_functiondef('public.memory_kernel_execute(jsonb)'::regprocedure)) > 0`), "t", "the chain carries 3911's kernel");
  });
  after(async () => {
    await new Promise((r) => (server ? server.close(() => r(null)) : r(null)));
    for (const id of [owner, viewer, ...consentUsers].filter(Boolean)) {
      exec(`DELETE FROM public.${OUTBOX} WHERE memory_id IN (SELECT id FROM public.memories WHERE owner_id = '${id}');
            DELETE FROM public.${EVENTS} WHERE actor_user_id = '${id}';
            DELETE FROM public.memory_command_audit WHERE actor_user_id = '${id}';
            DELETE FROM public.memory_command_receipts WHERE actor_user_id = '${id}';
            DELETE FROM public.notifications WHERE user_id = '${id}' OR actor_id = '${id}';
            DELETE FROM public.saved_messages WHERE user_id = '${id}';
            DELETE FROM public.memories WHERE owner_id = '${id}';
            DELETE FROM public.trips WHERE owner_id = '${id}';
            DELETE FROM public.posts WHERE author_id = '${id}';
            DELETE FROM public.messages WHERE sender_id = '${id}';
            DELETE FROM public.message_thread_members WHERE user_id = '${id}';
            DELETE FROM public.profiles WHERE id = '${id}';
            DELETE FROM auth.users WHERE id = '${id}';`);
    }
    exec(`DELETE FROM public.message_threads t WHERE NOT EXISTS (SELECT 1 FROM public.message_thread_members m WHERE m.thread_id = t.id) AND NOT EXISTS (SELECT 1 FROM public.messages x WHERE x.thread_id = t.id) AND t.created_at > now() - interval '1 hour' AND t.id IN (SELECT unnest(ARRAY[${threads.map((t) => `'${t}'::uuid`).join(", ") || "NULL::uuid"}]));`);
  });
  const threads: string[] = [];
  const consentUsers: string[] = [];

  let p1Memory = "";
  const p1Key = randomUUID();

  test("P1 POST /memories: the participants, the type and the occurrence text are written by the kernel's transaction, and the route writes none of them", async () => {
    flags = { ...PROD_FLAGS }; install();
    const res = await call("POST", "/api/memories", {
      title: `${TAG} P1`, visibility: "only_me", taggedUserIds: [viewer, owner],
      memoryType: "PLACE", placeId: `prov:${TAG}`, placeDisplayNameAtOccurrence: "Cafe P1",
    }, { "idempotency-key": p1Key });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    p1Memory = String(res.body.memory.id);
    assert.equal(res.body.memory.memoryType, "PLACE");
    assert.equal(res.body.memory.placeDisplayNameAtOccurrence, "Cafe P1");

    assert.deepEqual(rows(`SELECT tagged_user_id, status FROM public.memory_tags WHERE memory_id = '${p1Memory}'`),
      [{ tagged_user_id: viewer, status: "pending" }], "the viewer is tagged PENDING and the actor never tags themself");
    assert.deepEqual(rows(`SELECT memory_type, place_display_name_at_occurrence FROM public.memories WHERE id = '${p1Memory}'`),
      [{ memory_type: "PLACE", place_display_name_at_occurrence: "Cafe P1" }]);
    const ev = rows<{ type: string; refs: any }>(`SELECT type, payload_json->'refs' AS refs FROM public.${EVENTS} WHERE memory_id = '${p1Memory}' ORDER BY sequence`);
    assert.equal(ev.length, 1);
    assert.equal(ev[0]!.type, "memory.created");
    assert.deepEqual(ev[0]!.refs.tagged_user_ids, [viewer], "memory.created names the participants it tagged, as ids");

    const evX = xminOf(EVENTS, `memory_id = '${p1Memory}'`);
    assert.ok(evX);
    assert.equal(xminOf("memories", `id = '${p1Memory}'`), evX, "the Memory row's last writer is the event's transaction");
    assert.equal(xminOf("memory_tags", `memory_id = '${p1Memory}'`), evX, "the tag was written by the event's transaction");
    assert.equal(scalar(`SELECT count(*) FROM public.${OUTBOX} o JOIN public.${EVENTS} e ON e.event_id = o.event_id WHERE e.memory_id = '${p1Memory}'`), "1");

    assertOnlyTheKernelWroteTheMemory("P1");
    assert.equal(scalar(`SELECT count(*) FROM public.notifications WHERE user_id = '${viewer}' AND action_url = '/memory/${p1Memory}'`), "1",
      "the tagged person is still told, for exactly the tag the kernel wrote");
  });

  test("P2 the same Idempotency-Key replayed: the receipt answers, and no second tag, event or Memory is written", async () => {
    flags = { ...PROD_FLAGS }; install();
    const res = await call("POST", "/api/memories", {
      title: `${TAG} P1`, visibility: "only_me", taggedUserIds: [viewer, owner],
      memoryType: "PLACE", placeId: `prov:${TAG}`, placeDisplayNameAtOccurrence: "Cafe P1",
    }, { "idempotency-key": p1Key });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(String(res.body.memory.id), p1Memory, "the original Memory, from the receipt");
    assert.equal(scalar(`SELECT count(*) FROM public.memories WHERE owner_id = '${owner}' AND title = '${TAG} P1'`), "1");
    assert.equal(scalar(`SELECT count(*) FROM public.memory_tags WHERE memory_id = '${p1Memory}'`), "1");
    assert.equal(scalar(`SELECT count(*) FROM public.${EVENTS} WHERE memory_id = '${p1Memory}'`), "1");
    assertOnlyTheKernelWroteTheMemory("P2");
  });

  test("P3 POST /trips/:tripId/memory: the crew is tagged and the TRIP type written by the kernel's transaction; taggedCount is what it wrote", async () => {
    flags = { ...PROD_FLAGS };
    const tripId = randomUUID();
    exec(`INSERT INTO public.trips (id, owner_id, title, destination_city, status, start_date, end_date)
            VALUES ('${tripId}', '${owner}', '${TAG} trip', 'Da Nang', 'completed', '2026-09-01', '2026-09-05');
          INSERT INTO public.trip_members (trip_id, user_id, role) VALUES ('${tripId}', '${viewer}', 'member');`);
    install();
    const res = await call("POST", `/api/trips/${tripId}/memory`, {});
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.taggedCount, 1);
    const mid = String(res.body.memory.id);
    assert.deepEqual(rows(`SELECT tagged_user_id, status FROM public.memory_tags WHERE memory_id = '${mid}'`), [{ tagged_user_id: viewer, status: "pending" }]);
    assert.equal(scalar(`SELECT memory_type FROM public.memories WHERE id = '${mid}'`), "TRIP");
    const evX = xminOf(EVENTS, `memory_id = '${mid}'`);
    assert.equal(xminOf("memories", `id = '${mid}'`), evX);
    assert.equal(xminOf("memory_tags", `memory_id = '${mid}'`), evX);
    assert.deepEqual(JSON.parse(scalar(`SELECT payload_json->'refs'->'tagged_user_ids' FROM public.${EVENTS} WHERE memory_id = '${mid}'`) ?? "null"), [viewer]);
    assert.deepEqual(rows(`SELECT entity_type, entity_id, relation_type FROM public.memory_entity_links WHERE memory_id = '${mid}' ORDER BY entity_type`),
      [{ entity_type: "TRIP", entity_id: tripId, relation_type: "RELATED" }], "the graph mirror links the Memory to its trip; a PENDING tag is not an edge");
    assertOnlyTheKernelWroteTheMemory("P3");
  });

  test("Memory creation filters a mixed batch using the recipient's choice on both routes, with either kernel mode", async () => {
    const people = Object.fromEntries(
      ["none", "mutual", "out", "in", "exchange", "oneway", "circle", "legacy", "toggle", "blocked", "approval"].map(label => {
        const id = seedUser(`${TAG}${label}`);
        consentUsers.push(id);
        return [label, id];
      }),
    );
    const { none, mutual, out, in: incoming, exchange, oneway, circle, legacy, toggle, blocked, approval } = people;
    exec(`UPDATE public.profiles SET tag_permission='nobody' WHERE id='${none}';
      UPDATE public.profiles SET tag_permission='approval_required' WHERE id='${approval}';
      INSERT INTO public.blocks(blocker_id,blocked_id) VALUES ('${blocked}','${owner}');
      UPDATE public.profiles SET tag_permission='friends_only' WHERE id IN ('${mutual}','${out}');
      UPDATE public.profiles SET tag_permission='interacted' WHERE id IN ('${incoming}','${exchange}','${oneway}','${circle}');
      INSERT INTO public.user_follows(follower_id,following_id) VALUES
        ('${owner}','${mutual}'),('${mutual}','${owner}'),('${owner}','${out}'),('${incoming}','${owner}');
      INSERT INTO public.user_privacy_settings(user_id,who_can_tag) VALUES ('${legacy}','no_one');
      INSERT INTO public.profile_privacy_settings(user_id,allow_tagging) VALUES ('${toggle}',false);
      INSERT INTO public.circle_memberships(user_id,other_id,status) VALUES ('${owner}','${circle}','accepted');`);
    for (const peer of [exchange, oneway]) {
      const thread = randomUUID();
      threads.push(thread);
      exec(`INSERT INTO public.message_threads(id,thread_type,status,created_by) VALUES ('${thread}','direct','active','${owner}');
        INSERT INTO public.message_thread_members(thread_id,user_id) VALUES ('${thread}','${owner}'),('${thread}','${peer}');
        INSERT INTO public.messages(thread_id,sender_id,body) VALUES ('${thread}','${owner}','synthetic');`);
      if (peer === exchange) exec(`INSERT INTO public.messages(thread_id,sender_id,body) VALUES ('${thread}','${peer}','reply');`);
    }
    const candidates = Object.values(people);
    const expected = [mutual, incoming, exchange, approval].sort();
    for (const kernel of [true, false]) {
      flags = { ...PROD_FLAGS, memory_kernel_enabled: kernel };
      install();
      const trip = randomUUID();
      exec(`INSERT INTO public.trips(id,owner_id,title,destination_city,status,start_date,end_date)
        VALUES ('${trip}','${owner}','${TAG} consent','Da Nang','completed','2026-09-01','2026-09-05');
        INSERT INTO public.trip_members(trip_id,user_id,role) VALUES ${candidates.map(id => `('${trip}','${id}','member')`).join(",")};`);
      const key = randomUUID();
      const body = { title: `${TAG} consent`, visibility: "only_me", taggedUserIds: [...candidates, owner, mutual] };
      const normal = await call("POST", "/api/memories", body, { "Idempotency-Key": key });
      const fromTrip = await call("POST", `/api/trips/${trip}/memory`, {});
      assert.equal(fromTrip.body.taggedCount, expected.length, JSON.stringify(fromTrip.body));
      for (const result of [normal, fromTrip]) {
        assert.equal(result.status, 201, JSON.stringify(result.body));
        const id = result.body.memory.id;
        assert.deepEqual(rows(`SELECT tagged_user_id FROM public.memory_tags WHERE memory_id='${id}' AND status='pending' ORDER BY tagged_user_id`).map(r => r.tagged_user_id), expected);
        assert.deepEqual(rows(`SELECT user_id FROM public.notifications WHERE metadata->>'memoryId'='${id}' AND dismissed_at IS NULL ORDER BY user_id`).map(r => r.user_id), expected);
        assert.equal(scalar(`SELECT cardinality(public.memory_invite_participants('${id}','${none}',ARRAY['${owner}'::uuid]))`), "0", "a stranger cannot invite to another owner's Memory");
      }
      if (kernel) {
        await call("POST", "/api/memories", body, { "Idempotency-Key": key });
        assert.equal(scalar(`SELECT count(*) FROM public.notifications WHERE metadata->>'memoryId'='${normal.body.memory.id}'`), String(expected.length));
      }
      assert.equal((await call("POST", `/api/trips/${trip}/memory`, {})).body.taggedCount, 0);
    }
  });

  test("Nobody preserves a pending Memory tag for private removal, withdraws its notice, and refuses reapproval on every writer", async () => {
    const revision = () => scalar("SELECT revision::text FROM public.tag_display_revision WHERE singleton");
    try {
      for (const kernel of [true, false]) {
        flags = { ...PROD_FLAGS, memory_kernel_enabled: kernel };
        install();
        exec(`UPDATE public.profiles SET tag_permission='anyone' WHERE id='${viewer}';`);
        const created = await call("POST", "/api/memories", { visibility: "only_me", taggedUserIds: [viewer] });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const mid = created.body.memory.id;
        const activeNotices = () => scalar(`SELECT count(*) FROM public.notifications WHERE user_id='${viewer}' AND metadata->>'memoryId'='${mid}' AND dismissed_at IS NULL`);
        const tag = () => scalar(`SELECT status FROM public.memory_tags WHERE memory_id='${mid}' AND tagged_user_id='${viewer}'`);
        assert.equal(activeNotices(), "1");
        exec(`UPDATE public.profiles SET tag_permission='nobody' WHERE id='${viewer}';`);
        const originalRevision = revision();
        assert.equal(activeNotices(), "0");
        assert.equal(tag(), "pending");
        const self = { authorization: `Bearer ${VIEWER_TOKEN}` };
        assert.equal((await call("PATCH", `/api/memories/${mid}/tags/${viewer}`, { action: "approve" }, self)).status, 403);
        const direct = psql(`SET ROLE service_role; UPDATE public.memory_tags SET status='approved' WHERE memory_id='${mid}' AND tagged_user_id='${viewer}';`);
        assert.notEqual(direct.status, 0);
        assert.match(direct.stderr, /Memory tag approval disabled/);
        const directKernel = psql(`SET ROLE service_role; SELECT public.memory_kernel_execute(jsonb_build_object(
          'type','ADD_PERSON','memory_id','${mid}','actor_user_id','${viewer}','command_id',gen_random_uuid(),
          'idempotency_key',gen_random_uuid(),'payload',jsonb_build_object('tagged_user_id','${viewer}','status','approved')));`);
        assert.equal(directKernel.status, 0, directKernel.stderr);
        assert.equal(JSON.parse(directKernel.stdout.split("\n").filter(line => line.startsWith("{"))[0]!).reason, "MEMORY_TAG_APPROVAL_DISABLED");
        assert.equal(tag(), "pending");
        assert.equal((await call("PATCH", `/api/memories/${mid}/tags/${viewer}`, { action: "remove" }, self)).status, 200);
        assert.equal(tag(), "removed");
        assert.notEqual(revision(), originalRevision);
        const removed = revision();
        exec(`DELETE FROM public.memory_tags WHERE memory_id='${mid}';`);
        assert.equal(revision(), removed, "deleting an already removed row is unrelated");
      }
    } finally {
      exec(`UPDATE public.profiles SET tag_permission='anyone' WHERE id='${viewer}';`);
      flags = { ...PROD_FLAGS };
      install();
    }
  });

  test("4067 upgrade withdraws already-stored Nobody notifications, redacts old digests and keeps the private tag", () => {
    const ids = Array.from({ length: 6 }, () => randomUUID());
    const [memory, oldNotice, unrelated, digest, lateNotice, activeMemory] = ids;
    const upgrade = readFileSync(resolve(HERE, "../../migrations/4067_memory_participant_tag_consent.sql"), "utf8")
      .replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, "");
    // Seed pre-upgrade facts without running the current lifecycle triggers. All
    // DDL, fixtures, and backfilled records roll back together in this test.
    const result = psql(`BEGIN;
      SET LOCAL session_replication_role=replica;
      UPDATE public.profiles SET tag_permission='nobody' WHERE id='${viewer}';
      INSERT INTO public.memories(id,owner_id,visibility) VALUES ('${memory}','${owner}','only_me');
      INSERT INTO public.memory_tags(memory_id,tagged_user_id,status) VALUES ('${memory}','${viewer}','pending');
      INSERT INTO public.notifications(id,user_id,event_type,category,title,body,metadata) VALUES
        ('${oldNotice}','${viewer}','trip.memory_tagged','trips','You were tagged in a Memory','Tap to approve or remove the tag.',jsonb_build_object('memoryId','${memory}')),
        ('${unrelated}','${viewer}','trip.completed','trips','Trip complete','Trip complete','{}'),
        ('${digest}','${viewer}','digest.trips','trips','Trip digest','2 updates — You were tagged in a Memory, Trip complete','{}');
      SET LOCAL session_replication_role=origin;
      ${upgrade}
      INSERT INTO public.notifications(id,user_id,event_type,category,title,body,metadata)
        VALUES ('${lateNotice}','${viewer}','trip.memory_tagged','trips','Tag','Tag',jsonb_build_object('memoryId','${memory}'));
      SELECT json_build_object(
        'dismissed', (SELECT dismissed_at IS NOT NULL FROM public.notifications WHERE id='${oldNotice}'),
        'other', (SELECT dismissed_at IS NULL FROM public.notifications WHERE id='${unrelated}'),
        'digest', (SELECT body FROM public.notifications WHERE id='${digest}'),
        'late', EXISTS(SELECT FROM public.notifications WHERE id='${lateNotice}'),
        'private', (SELECT status FROM public.memory_tags WHERE memory_id='${memory}' AND tagged_user_id='${viewer}'),
        'client_can_invite', has_function_privilege('authenticated','public.memory_invite_participants(uuid,uuid,uuid[])','EXECUTE'),
        'client_can_insert', has_table_privilege('authenticated','public.memory_tags','INSERT'));
      UPDATE public.profiles SET tag_permission='anyone' WHERE id='${viewer}';
      INSERT INTO public.memories(id,owner_id,visibility) VALUES ('${activeMemory}','${owner}','only_me');
      INSERT INTO public.memory_tags(memory_id,tagged_user_id,status) VALUES ('${activeMemory}','${viewer}','approved');
      CREATE TEMP TABLE before_tag_deletion AS SELECT revision FROM public.tag_display_revision WHERE singleton;
      DELETE FROM public.memory_tags WHERE memory_id='${activeMemory}';
      SELECT json_build_object('activeDeleteRevokes', d.revision <> b.revision) FROM public.tag_display_revision d CROSS JOIN before_tag_deletion b;
      ROLLBACK;`);
    assert.equal(result.status, 0, result.stderr);
    const receipts = result.stdout.split("\n").filter(line => line.startsWith("{")).map(line => JSON.parse(line));
    assert.deepEqual(receipts, [{
      dismissed: true, other: true, digest: "2 updates — Trip update, Trip complete", late: false,
      private: "pending", client_can_invite: false, client_can_insert: false,
    }, { activeDeleteRevokes: true }]);
  });

  test("P4 PATCH /memories/:id memoryType: UPDATE_MEMORY writes the type in its own transaction; its event keeps 2711's refs shape", async () => {
    flags = { ...PROD_FLAGS }; install();
    const res = await call("PATCH", `/api/memories/${p1Memory}`, { memoryType: "EVENT" });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.memory.memoryType, "EVENT");
    assert.equal(scalar(`SELECT memory_type FROM public.memories WHERE id = '${p1Memory}'`), "EVENT");
    const ev = rows<{ type: string; sequence: number; refs: any }>(`SELECT type, sequence, payload_json->'refs' AS refs FROM public.${EVENTS} WHERE memory_id = '${p1Memory}' ORDER BY sequence`);
    assert.equal(ev.length, 2);
    assert.equal(ev[1]!.type, "memory.corrected");
    assert.deepEqual(Object.keys(ev[1]!.refs).sort(), ["actor_user_id", "item_id", "memory_id", "tagged_user_id"],
      "an edit's refs are exactly 2711's keys: 3911 adds tagged_user_ids only to a create that named participants");
    assert.equal(xminOf("memories", `id = '${p1Memory}'`), xminOf(EVENTS, `memory_id = '${p1Memory}' AND sequence = 2`),
      "the type change and memory.corrected are one transaction");
    assertOnlyTheKernelWroteTheMemory("P4");
  });

  test("O1 the outbox drain claims the kernel's events through 2994's functions, consumes each payload, and acks it once", async () => {
    flags = { ...PROD_FLAGS }; install();
    const pending = Number(scalar(`SELECT count(*) FROM public.${OUTBOX} WHERE published_at IS NULL`));
    assert.ok(pending >= 3, `P1–P4 left their outbox rows pending (${pending})`);
    const first = await runMemoryOutboxDrainPass({ client: memoryBridge({ flags, log }) });
    assert.equal(first.reason, null, JSON.stringify(first));
    assert.equal(first.claimed, pending, "every pending event is claimed");
    assert.equal(first.acked, pending, "and acked");
    assert.equal(scalar(`SELECT count(*) FROM public.${OUTBOX} WHERE published_at IS NULL`), "0");
    assert.ok(log.some((x) => /public\.memory_outbox_claim\(/.test(x)) && log.some((x) => /public\.memory_outbox_ack\(/.test(x)), "through 2994's claim and ack");
    const payloadReads = log.filter((x) => x.includes(`FROM public.${EVENTS} WHERE event_id = `) && x.includes("payload_json"));
    assert.ok(payloadReads.length >= pending, `each claimed event's privacy-filtered payload is read (${payloadReads.length} reads for ${pending} events)`);
    const again = await runMemoryOutboxDrainPass({ client: memoryBridge({ flags }) });
    assert.deepEqual([again.reason, again.claimed, again.acked], [null, 0, 0], "a second pass finds nothing: each event is consumed once");
  });

  function seedMessage(body: string): string {
    const thread = randomUUID();
    const msg = randomUUID();
    threads.push(thread);
    exec(`INSERT INTO public.message_threads (id) VALUES ('${thread}');
          INSERT INTO public.message_thread_members (thread_id, user_id) VALUES ('${thread}', '${owner}');
          INSERT INTO public.messages (id, thread_id, sender_id, body) VALUES ('${msg}', '${thread}', '${owner}', '${body.replace(/'/g, "''")}');`);
    return msg;
  }

  test("P5 POST /me/memory-drafts with the kernel ON: the private draft is a CREATE_MEMORY — event, receipt and outbox row in its transaction, no direct insert", async () => {
    flags = { ...PROD_FLAGS }; install();
    const msg = seedMessage(`${TAG} sunset at the pier`);
    const res = await call("POST", "/api/me/memory-drafts", { messageId: msg });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const draft = res.body.draft;
    assert.deepEqual([draft.state, draft.visibility, draft.ownerId, draft.fromMessageId], ["draft", "only_me", owner, msg]);
    const id = String(draft.id);
    assert.deepEqual(rows(`SELECT state, visibility, owner_id FROM public.memories WHERE id = '${id}'`), [{ state: "draft", visibility: "only_me", owner_id: owner }]);
    const ev = rows<{ type: string; to_state: string; visibility: string }>(`SELECT type, payload_json->>'to_state' AS to_state, payload_json->>'visibility' AS visibility FROM public.${EVENTS} WHERE memory_id = '${id}'`);
    assert.deepEqual(ev, [{ type: "memory.created", to_state: "CANDIDATE", visibility: "only_me" }]);
    assert.equal(xminOf("memories", `id = '${id}'`), xminOf(EVENTS, `memory_id = '${id}'`));
    assert.equal(scalar(`SELECT count(*) FROM public.memory_command_receipts WHERE memory_id = '${id}' AND command_type = 'CREATE_MEMORY'`), "1");
    assert.equal(scalar(`SELECT count(*) FROM public.${OUTBOX} o JOIN public.${EVENTS} e ON e.event_id = o.event_id WHERE e.memory_id = '${id}'`), "1");
    assertOnlyTheKernelWroteTheMemory("P5", /^SELECT json_build_array\(public\.telegraph_memory_draft_execute\(/);
    assert.equal(xminOf("telegraph_memory_sources", `memory_id = '${id}' AND message_id = '${msg}'`), xminOf("memories", `id = '${id}'`), "the verified source and draft commit in the same transaction");
    assert.equal(scalar(`SELECT count(*) FROM public.saved_messages WHERE user_id = '${owner}' AND message_id = '${msg}'`), "1", "the save is still recorded");
  });

  test("P6 a message-sourced draft refuses when its atomic kernel is offline, leaving no source, save or draft", async () => {
    flags = { ...PROD_FLAGS, memory_kernel_enabled: false }; install();
    const msg = seedMessage(`${TAG} unavailable draft`);
    const res = await call("POST", "/api/me/memory-drafts", { messageId: msg });
    assert.equal(res.status, 503, JSON.stringify(res.body));
    assert.equal(res.body.error, "degraded_unavailable");
    assert.equal(res.body.retryable, true);
    assert.deepEqual(writes().filter(s => CANONICAL_WRITE.test(s) || /public\.(memory_kernel_execute|telegraph_memory_draft_execute)\(/.test(s)), []);
    assert.equal(scalar(`SELECT count(*) FROM public.telegraph_memory_sources WHERE message_id = '${msg}'`), "0");
    assert.equal(scalar(`SELECT count(*) FROM public.saved_messages WHERE user_id = '${owner}' AND message_id = '${msg}'`), "0");
  });

  test("P12 a refusal on the kernel path keeps its own answer: an over-long Idempotency-Key is 400 and writes nothing", async () => {
    flags = { ...PROD_FLAGS }; install();
    const msg = seedMessage(`${TAG} refused draft`);
    const res = await call("POST", "/api/me/memory-drafts", { messageId: msg }, { "idempotency-key": "k".repeat(201) });
    assert.equal(res.status, 400, JSON.stringify(res.body));
    assert.equal(res.body.error, "invalid_payload");
    assert.equal(writes().filter((s) => KERNEL_RPC.test(s) || CANONICAL_WRITE.test(s)).length, 0, "no command and no direct write");
    assert.equal(scalar(`SELECT count(*) FROM public.saved_messages WHERE user_id = '${owner}' AND message_id = '${msg}'`), "0", "a refused draft records no save");
  });

  let ownPost = "";
  test("P7 POST /memories/:id/items/from-post (switch ON in memory only): the source link is in the kernel's own INSERT; no follow-up UPDATE", async () => {
    flags = { ...PROD_FLAGS, memory_from_own_media_enabled: true }; install();
    ownPost = randomUUID();
    exec(`INSERT INTO public.posts (id, author_id, content, media_urls) VALUES ('${ownPost}', '${owner}', '${TAG}', ARRAY['https://example.test/${TAG}.jpg']);`);
    const res = await call("POST", `/api/memories/${p1Memory}/items/from-post`, { postId: ownPost }, { "idempotency-key": randomUUID() });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const itemId = String(res.body.item.id);
    assert.equal(res.body.item.sourcePostId, ownPost);
    assert.equal(scalar(`SELECT source_post_id::text FROM public.memory_items WHERE id = '${itemId}'`), ownPost);
    assert.equal(xminOf("memory_items", `id = '${itemId}'`), xminOf(EVENTS, `memory_id = '${p1Memory}' AND sequence = 3`),
      "the linked item and its memory.corrected are one transaction");
    assertOnlyTheKernelWroteTheMemory("P7");
  });

  test("P8 ADD_MEDIA naming someone else's post: 3999's guard refuses INSIDE the kernel, and no item, event or receipt is left", async () => {
    flags = { ...PROD_FLAGS, memory_from_own_media_enabled: true }; install();
    const theirs = randomUUID();
    exec(`INSERT INTO public.posts (id, author_id, content, media_urls) VALUES ('${theirs}', '${viewer}', '${TAG}', ARRAY['https://example.test/${TAG}-v.jpg']);`);
    const before = scalar(`SELECT count(*) FROM public.${EVENTS} WHERE memory_id = '${p1Memory}'`);
    const key = randomUUID();
    const out = await dispatchMemoryCommand<any>({
      sc: memoryBridge({ flags }), commandType: "ADD_MEDIA", memoryId: p1Memory, actorUserId: owner, idempotencyKey: key,
      payload: { media_type: "image/jpeg", position: 1, write: { memory_id: p1Memory, media_url: `https://example.test/${TAG}-v.jpg`, media_type: "image/jpeg", caption: null, position: 1, source_post_id: theirs } },
      legacy: async () => { throw new Error("the legacy write must not run with memory_kernel_enabled ON"); },
    });
    assert.equal(out.ok, false);
    assert.equal(scalar(`SELECT count(*) FROM public.memory_items WHERE source_post_id = '${theirs}'`), "0");
    assert.equal(scalar(`SELECT count(*) FROM public.${EVENTS} WHERE memory_id = '${p1Memory}'`), before, "no event for a refused copy");
    assert.equal(scalar(`SELECT count(*) FROM public.memory_command_receipts WHERE actor_user_id = '${owner}' AND idempotency_key = '${key}'`), "0");
  });

  test("P9 a malformed participant list is refused BY NAME before anything is written", async () => {
    flags = { ...PROD_FLAGS };
    for (const [label, list] of [["a non-uuid", [viewer, "not-a-uuid"]], ["over the bound", Array.from({ length: 1001 }, () => randomUUID())], ["not a list", viewer]] as const) {
      const title = `${TAG} P9 ${label}`;
      const out = await dispatchMemoryCommand<any>({
        sc: memoryBridge({ flags }), commandType: "CREATE_MEMORY", memoryId: null, actorUserId: owner, idempotencyKey: randomUUID(),
        payload: { to_state: "CANDIDATE", visibility: "only_me", tagged_user_ids: list, write: { title, visibility: "only_me", state: "draft" }, select: "id" },
        legacy: async () => { throw new Error("legacy must not run"); },
      });
      assert.equal(out.ok, false, label);
      if (out.ok || !("rejection" in out)) { assert.fail(`${label}: expected a kernel rejection, got ${JSON.stringify(out)}`); }
      assert.equal(out.rejection.reason, "MEMORY_COMMAND_MALFORMED", label);
      assert.equal(scalar(`SELECT count(*) FROM public.memories WHERE owner_id = '${owner}' AND title = '${title.replace(/'/g, "''")}'`), "0", `${label}: no Memory`);
    }
    assert.equal(scalar(`SELECT count(*) FROM public.memory_command_audit WHERE actor_user_id = '${owner}' AND command_type = 'CREATE_MEMORY' AND outcome = 'rejected' AND reason = 'MEMORY_COMMAND_MALFORMED'`), "3",
      "each refusal is audited");
  });

  test("P10 the actor and an id with no profile are never tagged, and the kernel reports exactly whom it tagged", async () => {
    flags = { ...PROD_FLAGS };
    const ghost = randomUUID();
    const out = await dispatchMemoryCommand<any>({
      sc: memoryBridge({ flags }), commandType: "CREATE_MEMORY", memoryId: null, actorUserId: owner, idempotencyKey: randomUUID(),
      payload: { to_state: "CANDIDATE", visibility: "only_me", tagged_user_ids: [owner, ghost, viewer, viewer], write: { title: `${TAG} P10`, visibility: "only_me", state: "draft" }, select: "id" },
      legacy: async () => { throw new Error("legacy must not run"); },
    });
    assert.equal(out.ok, true, JSON.stringify(out));
    if (!out.ok) return;
    assert.deepEqual(out.taggedUserIds, [viewer]);
    const id = String(out.body.id);
    assert.deepEqual(rows(`SELECT tagged_user_id FROM public.memory_tags WHERE memory_id = '${id}'`), [{ tagged_user_id: viewer }]);
    // A command that names no participants reports none (null), so a caller that never sent the key is never told "the kernel decided".
    const bare = await dispatchMemoryCommand<any>({
      sc: memoryBridge({ flags }), commandType: "CREATE_MEMORY", memoryId: null, actorUserId: owner, idempotencyKey: randomUUID(),
      payload: { to_state: "CANDIDATE", visibility: "only_me", write: { title: `${TAG} P10 bare`, visibility: "only_me", state: "draft" }, select: "id" },
      legacy: async () => { throw new Error("legacy must not run"); },
    });
    assert.equal(bare.ok, true);
    if (bare.ok) assert.equal(bare.taggedUserIds, null);
  });

  test("P11 against 2711 (the definition before 3911) the routes still tag and type through their compat arms; 3911 is then restored byte for byte", async () => {
    const with3911 = kernelDefMd5();
    const restoreKernel = captureKernel();
    applyFile(ROLLBACK_3911);
    try {
      assert.notEqual(kernelDefMd5(), with3911, "2711 is installed");
      flags = { ...PROD_FLAGS }; install();
      const res = await call("POST", "/api/memories", { title: `${TAG} P11`, visibility: "only_me", taggedUserIds: [viewer], memoryType: "PERSON" });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const id = String(res.body.memory.id);
      assert.equal(res.body.memory.memoryType, "PERSON");
      assert.deepEqual(rows(`SELECT tagged_user_id, status FROM public.memory_tags WHERE memory_id = '${id}'`), [{ tagged_user_id: viewer, status: "pending" }]);
      assert.equal(scalar(`SELECT memory_type FROM public.memories WHERE id = '${id}'`), "PERSON");
      assert.equal(scalar(`SELECT payload_json->'refs' ? 'tagged_user_ids' FROM public.${EVENTS} WHERE memory_id = '${id}'`), "f", "2711's event names no participants");
      const w = writes();
      assert.equal(w.filter((s) => s.includes("public.memory_invite_participants(")).length, 1, "the consent-checked compatibility writer ran (2711 tagged nobody)");
      assert.equal(w.filter((s) => /^WITH w AS \(UPDATE public\.memories SET memory_type = /.test(s)).length, 1, "the reconcile wrote the type (2711's INSERT took the DEFAULT)");
    } finally {
      restoreKernel();
    }
    assert.equal(kernelDefMd5(), with3911, "the chain end is restored");
  });
  // ── Q: every other §17 Memory command, through its own route, on 3911 ──────
  // Run TWICE: on production's kernel today (2711, installed from the rollback file) and on 3911.
  for (const kernel of ["2711", "3911"] as const) describe(`Q (${kernel}) — CONFIRM, CHANGE_VISIBILITY, CHANGE_PLACE, ADD_MEDIA, REMOVE_MEDIA, ADD_PERSON, REMOVE_PERSON, ARCHIVE, MERGE and SPLIT each cross a kernel with their event`, () => {
    let restoreKernel: (() => void) | undefined;
    before(() => {
      if (kernel === "2711") {
        restoreKernel = captureKernel();
        applyFile(ROLLBACK_3911);
        assert.equal(kernelDefMd5(), PRODUCTION_2711_MD5, "the historical 2711 definition is installed");
      }
    });
    after(() => { restoreKernel?.(); });
    let m = "";
    let item = "";
    const evAt = (memoryId: string, seq: number) => rows<{ type: string; command_type: string; xmin: string }>(
      `SELECT type, payload_json->>'command_type' AS command_type, xmin::text AS xmin FROM public.${EVENTS} WHERE memory_id = '${memoryId}' AND sequence = ${seq}`)[0];
    const lastSeq = (memoryId: string) => Number(scalar(`SELECT coalesce(max(sequence), 0) FROM public.${EVENTS} WHERE memory_id = '${memoryId}'`));

    test(`Q1[${kernel}] PATCH state → published is CONFIRM_MEMORY: memory.confirmed, written with the state change`, async () => {
      flags = { ...PROD_FLAGS }; install();
      const created = await call("POST", "/api/memories", { title: `${TAG} Q`, visibility: "only_me", state: "draft", taggedUserIds: [viewer], placeId: `prov:${TAG}-q1`, placeDisplayNameAtOccurrence: "Q Place One" });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      m = String(created.body.memory.id);
      install();
      const beforeSeq = lastSeq(m);
      const beforeRow = rows(`SELECT * FROM public.memories WHERE id='${m}'`)[0];
      const res = await call("PATCH", `/api/memories/${m}`, { state: "published" }, { "idempotency-key": randomUUID() });
      if (kernel === "2711") {
        assert.equal(res.status, 503, JSON.stringify(res.body));
        assert.equal(lastSeq(m), beforeSeq);
        assert.deepEqual(rows(`SELECT * FROM public.memories WHERE id='${m}'`)[0], beforeRow);
        assert.equal(writes().filter(x => CANONICAL_WRITE.test(x) || KERNEL_RPC.test(x)).length, 0);
        return;
      }
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const ev = evAt(m, beforeSeq + 1)!;
      assert.deepEqual([ev.type, ev.command_type], ["memory.confirmed", "CONFIRM_MEMORY"]);
      assert.equal(scalar(`SELECT state FROM public.memories WHERE id = '${m}'`), "published");
      assert.equal(xminOf("memories", `id = '${m}'`), ev.xmin);
      assertOnlyTheKernelWroteTheMemory("Q1");
    });

    test(`Q2[${kernel}] PATCH visibility is CHANGE_VISIBILITY: memory.visibility_changed, written with the audience`, async () => {
      flags = { ...PROD_FLAGS }; install();
      const beforeSeq = lastSeq(m);
      const beforeRow = rows(`SELECT * FROM public.memories WHERE id='${m}'`)[0];
      const res = await call("PATCH", `/api/memories/${m}`, { visibility: "friends_only" }, { "idempotency-key": randomUUID() });
      if (kernel === "2711") {
        assert.equal(res.status, 503, JSON.stringify(res.body));
        assert.equal(lastSeq(m), beforeSeq);
        assert.deepEqual(rows(`SELECT * FROM public.memories WHERE id='${m}'`)[0], beforeRow);
        assert.equal(writes().filter(x => CANONICAL_WRITE.test(x) || KERNEL_RPC.test(x)).length, 0);
        return;
      }
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const ev = evAt(m, beforeSeq + 1)!;
      assert.deepEqual([ev.type, ev.command_type], ["memory.visibility_changed", "CHANGE_VISIBILITY"]);
      assert.equal(scalar(`SELECT visibility FROM public.memories WHERE id = '${m}'`), "friends_only");
      assert.equal(xminOf("memories", `id = '${m}'`), ev.xmin);
      assertOnlyTheKernelWroteTheMemory("Q2");
    });

    test(`Q3[${kernel}] PATCH placeId is CHANGE_PLACE: memory.corrected, with the new place; on 3911 its occurrence text is in the same UPDATE, on 2711 it is the route's own write`, async () => {
      flags = { ...PROD_FLAGS }; install();
      const beforeSeq = lastSeq(m);
      const beforeRow = rows(`SELECT * FROM public.memories WHERE id='${m}'`)[0];
      const res = await call("PATCH", `/api/memories/${m}`, { placeId: `prov:${TAG}-q3`, placeDisplayNameAtOccurrence: "Q Place Three" }, { "idempotency-key": randomUUID() });
      if (kernel === "2711") {
        assert.equal(res.status, 503, JSON.stringify(res.body));
        assert.equal(lastSeq(m), beforeSeq);
        assert.deepEqual(rows(`SELECT * FROM public.memories WHERE id='${m}'`)[0], beforeRow);
        assert.equal(writes().filter(x => CANONICAL_WRITE.test(x) || KERNEL_RPC.test(x)).length, 0);
        return;
      }
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const ev = evAt(m, beforeSeq + 1)!;
      assert.deepEqual([ev.type, ev.command_type], ["memory.corrected", "CHANGE_PLACE"]);
      assert.deepEqual(rows(`SELECT place_id, place_display_name_at_occurrence FROM public.memories WHERE id = '${m}'`),
        [{ place_id: `prov:${TAG}-q3`, place_display_name_at_occurrence: "Q Place Three" }], "a changed place never keeps the old place's text");
      assert.equal(xminOf("memories", `id = '${m}'`), ev.xmin);
      assertOnlyTheKernelWroteTheMemory("Q3");
    });

    test(`Q4[${kernel}] POST /memories/:id/items is ADD_MEDIA: memory.corrected, written with the item`, async () => {
      flags = { ...PROD_FLAGS }; install();
      const beforeSeq = lastSeq(m);
      const res = await call("POST", `/api/memories/${m}/items`, { mediaUrl: `https://example.test/${TAG}-q4.jpg`, mediaType: "image/jpeg", position: 0 }, { "idempotency-key": randomUUID() });
      if (kernel === "2711") {
        assert.equal(res.status, 503, JSON.stringify(res.body));
        assert.equal(lastSeq(m), beforeSeq);
        assert.equal(scalar(`SELECT count(*) FROM public.memory_items WHERE memory_id='${m}'`), "0");
        // An existing pre-cutover item still needs REMOVE_MEDIA coverage.
        item = randomUUID();
        exec(`INSERT INTO public.memory_items(id,memory_id,media_url,media_type,position) VALUES('${item}','${m}','https://example.test/existing.jpg','image/jpeg',0)`);
        return;
      }
      assert.equal(res.status, 201, JSON.stringify(res.body));
      item = String(res.body.item?.id ?? res.body.id);
      const ev = evAt(m, beforeSeq + 1)!;
      assert.deepEqual([ev.type, ev.command_type], ["memory.corrected", "ADD_MEDIA"]);
      assert.equal(xminOf("memory_items", `id = '${item}'`), ev.xmin);
      assertOnlyTheKernelWroteTheMemory("Q4");
    });

    test(`Q5[${kernel}] DELETE /memories/:id/items/:itemId is REMOVE_MEDIA: memory.corrected, and the item is gone with it`, async () => {
      flags = { ...PROD_FLAGS }; install();
      const beforeSeq = lastSeq(m);
      const res = await call("DELETE", `/api/memories/${m}/items/${item}`, undefined, { "idempotency-key": randomUUID() });
      assert.ok(res.status === 200 || res.status === 204, JSON.stringify(res));
      const ev = evAt(m, beforeSeq + 1)!;
      assert.deepEqual([ev.type, ev.command_type], ["memory.corrected", "REMOVE_MEDIA"]);
      assert.equal(scalar(`SELECT count(*) FROM public.memory_items WHERE id = '${item}'`), "0");
      assertOnlyTheKernelWroteTheMemory("Q5");
    });

    test(`Q6[${kernel}] the tagged person approving is ADD_PERSON: memory.corrected, written with the consent`, async () => {
      flags = { ...PROD_FLAGS }; install();
      const beforeSeq = lastSeq(m);
      const res = await call("PATCH", `/api/memories/${m}/tags/${viewer}`, { action: "approve" }, { authorization: `Bearer ${VIEWER_TOKEN}`, "idempotency-key": randomUUID() });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const ev = evAt(m, beforeSeq + 1)!;
      assert.deepEqual([ev.type, ev.command_type], ["memory.corrected", "ADD_PERSON"]);
      assert.equal(scalar(`SELECT status FROM public.memory_tags WHERE memory_id = '${m}' AND tagged_user_id = '${viewer}'`), "approved");
      assert.equal(xminOf("memory_tags", `memory_id = '${m}' AND tagged_user_id = '${viewer}'`), ev.xmin);
      assert.equal(scalar(`SELECT count(*) FROM public.memory_entity_links WHERE memory_id = '${m}' AND entity_type = 'PERSON' AND entity_id = '${viewer}'`), "1", "consent makes the person an edge");
      assertOnlyTheKernelWroteTheMemory("Q6");
    });

    test(`Q7[${kernel}] the owner removing the person is REMOVE_PERSON: memory.corrected, written with the removal`, async () => {
      flags = { ...PROD_FLAGS }; install();
      const beforeSeq = lastSeq(m);
      const res = await call("PATCH", `/api/memories/${m}/tags/${viewer}`, { action: "remove" }, { "idempotency-key": randomUUID() });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const ev = evAt(m, beforeSeq + 1)!;
      assert.deepEqual([ev.type, ev.command_type], ["memory.corrected", "REMOVE_PERSON"]);
      assert.equal(scalar(`SELECT status FROM public.memory_tags WHERE memory_id = '${m}' AND tagged_user_id = '${viewer}'`), "removed");
      assert.equal(xminOf("memory_tags", `memory_id = '${m}' AND tagged_user_id = '${viewer}'`), ev.xmin);
      assert.equal(scalar(`SELECT count(*) FROM public.memory_entity_links WHERE memory_id = '${m}' AND entity_type = 'PERSON'`), "0", "a removed person is no longer an edge");
      assertOnlyTheKernelWroteTheMemory("Q7");
    });

    test(`Q8[${kernel}] PATCH state → archived is ARCHIVE_MEMORY: memory.archived, written with the state change`, async () => {
      flags = { ...PROD_FLAGS }; install();
      const beforeSeq = lastSeq(m);
      const beforeRow = rows(`SELECT * FROM public.memories WHERE id='${m}'`)[0];
      const res = await call("PATCH", `/api/memories/${m}`, { state: "archived" }, { "idempotency-key": randomUUID() });
      if (kernel === "2711") {
        assert.equal(res.status, 409, JSON.stringify(res.body)); // Earlier historical publish was refused: draft cannot archive.
        assert.equal(lastSeq(m), beforeSeq);
        assert.deepEqual(rows(`SELECT * FROM public.memories WHERE id='${m}'`)[0], beforeRow);
        assert.equal(writes().filter(x => CANONICAL_WRITE.test(x) || KERNEL_RPC.test(x)).length, 0);
        return;
      }
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const ev = evAt(m, beforeSeq + 1)!;
      assert.deepEqual([ev.type, ev.command_type], ["memory.archived", "ARCHIVE_MEMORY"]);
      assert.equal(scalar(`SELECT state FROM public.memories WHERE id = '${m}'`), "archived");
      assert.equal(xminOf("memories", `id = '${m}'`), ev.xmin);
      assertOnlyTheKernelWroteTheMemory("Q8");
    });

    const GRAPH_RPC = /^SELECT json_build_array\(public\.memory_graph_kernel_execute\(/;
    test(`Q9[${kernel}] POST /memories/merge is MERGE_MEMORY: memory.merged on the survivor, the absorbed Memory deleted and redirected, in the graph kernel's transaction`, async () => {
      flags = { ...PROD_FLAGS }; install();
      const a = await call("POST", "/api/memories", { title: `${TAG} Q9 survivor`, visibility: "only_me" });
      const b = await call("POST", "/api/memories", { title: `${TAG} Q9 absorbed`, visibility: "only_me" });
      assert.equal(a.status, 201); assert.equal(b.status, 201);
      const survivor = String(a.body.memory.id), absorbed = String(b.body.memory.id);
      install();
      const res = await call("POST", "/api/memories/merge", { survivorId: survivor, absorbedIds: [absorbed] }, { "idempotency-key": randomUUID() });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      const ev = evAt(survivor, lastSeq(survivor))!;
      assert.deepEqual([ev.type, ev.command_type], ["memory.merged", "MERGE_MEMORY"]);
      assert.equal(scalar(`SELECT state FROM public.memories WHERE id = '${absorbed}'`), "deleted");
      assert.equal(scalar(`SELECT new_memory_id::text FROM public.memory_id_redirects WHERE old_memory_id = '${absorbed}'`), survivor);
      assert.equal(xminOf("memory_id_redirects", `old_memory_id = '${absorbed}'`), ev.xmin, "the redirect and memory.merged are one transaction");
      assert.equal(scalar(`SELECT count(*) FROM public.${OUTBOX} WHERE event_id = (SELECT event_id FROM public.${EVENTS} WHERE memory_id = '${survivor}' AND type = 'memory.merged')`), "1");
      assertOnlyTheKernelWroteTheMemory("Q9", GRAPH_RPC);
    });

    test(`Q10[${kernel}] POST /memories/:id/split is SPLIT_MEMORY: memory.split on both streams, the item moved, in the graph kernel's transaction`, async () => {
      flags = { ...PROD_FLAGS }; install();
      const c = await call("POST", "/api/memories", { title: `${TAG} Q10`, visibility: "only_me" });
      assert.equal(c.status, 201);
      const src = String(c.body.memory.id);
      const items: string[] = [];
      for (const n of [1, 2]) {
        if (kernel === "2711") {
          // Historical items predate the new source-insertion contract. Keep
          // testing their graph split without bypassing today's ADD_MEDIA gate.
          const existing = randomUUID();
          exec(`INSERT INTO public.memory_items(id,memory_id,media_url,media_type,position) VALUES('${existing}','${src}','https://example.test/existing-${n}.jpg','image/jpeg',${n})`);
          items.push(existing); continue;
        }

        const r = await call("POST", `/api/memories/${src}/items`, { mediaUrl: `https://example.test/${TAG}-q10-${n}.jpg`, position: n }, { "idempotency-key": randomUUID() });
        assert.equal(r.status, 201, JSON.stringify(r.body));
        items.push(String(r.body.item?.id ?? r.body.id));
      }
      install();
      const res = await call("POST", `/api/memories/${src}/split`, { itemIds: [items[1]] }, { "idempotency-key": randomUUID() });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      const fresh = String(res.body.newMemoryId);
      const evSrc = evAt(src, lastSeq(src))!;
      const evNew = evAt(fresh, lastSeq(fresh))!;
      assert.deepEqual([evSrc.type, evNew.type], ["memory.split", "memory.split"]);
      assert.equal(scalar(`SELECT memory_id::text FROM public.memory_items WHERE id = '${items[1]}'`), fresh);
      assert.equal(evSrc.xmin, evNew.xmin, "both streams' events are one transaction");
      assert.equal(xminOf("memory_items", `id = '${items[1]}'`), evSrc.xmin, "the moved item is that transaction's");
      assert.deepEqual(rows(`SELECT source_id::text AS source_id, target_id, relation_type FROM public.memory_relations WHERE target_type = 'MEMORY' AND (source_id = '${fresh}' OR target_id = '${fresh}')`),
        [{ source_id: fresh, target_id: src, relation_type: "DERIVED_FROM" }], "the split's lineage is a Memory-to-Memory edge");
      assertOnlyTheKernelWroteTheMemory("Q10", GRAPH_RPC);
    });
  });
  // ── K: the kernel's own refusals and writes, called straight, on 2711 AND the tree's kernel ──
  // The independent verifier's three survivors (#784): mutants the route-level cases
  // above could not see, because the routes never send these commands this way.
  for (const kernel of ["2711", "tree"] as const) describe(`K (${kernel}) — the kernel, called directly`, () => {
    let restoreKernel: (() => void) | undefined;
    before(() => {
      if (kernel === "2711") {
        restoreKernel = captureKernel();
        applyFile(ROLLBACK_3911);
        assert.equal(kernelDefMd5(), PRODUCTION_2711_MD5, "the historical 2711 definition is installed");
      }
    });
    after(() => { restoreKernel?.(); });
    const direct = (type: string, memoryId: string | null, actor: string, payload: Record<string, unknown>) => dispatchMemoryCommand<any>({
      sc: memoryBridge({ flags: PROD_FLAGS }), commandType: type as any, memoryId, actorUserId: actor, idempotencyKey: randomUUID(), payload,
      legacy: async () => { throw new Error("legacy must not run"); },
    });

    test(`K1[${kernel}] REMOVE_PERSON from someone who is neither the owner nor the tagged person is refused MEMORY_AUTH_NOT_OWNER, and the tag stands`, async () => {
      const stranger = seedUser(`${TAG}k${kernel}`);
      try {
        const m = randomUUID();
        exec(`INSERT INTO public.memories (id, owner_id, title, visibility, state) VALUES ('${m}', '${owner}', '${TAG} K1 ${kernel}', 'only_me', 'published');
              INSERT INTO public.memory_tags (memory_id, tagged_user_id, status) VALUES ('${m}', '${viewer}', 'approved');`);
        const out = await direct("REMOVE_PERSON", m, stranger, { tagged_user_id: viewer, status: "removed" });
        assert.equal(out.ok, false);
        if (!out.ok && "rejection" in out) assert.equal(out.rejection.reason, "MEMORY_AUTH_NOT_OWNER"); else assert.fail(JSON.stringify(out));
        assert.equal(scalar(`SELECT status FROM public.memory_tags WHERE memory_id = '${m}' AND tagged_user_id = '${viewer}'`), "approved");
        assert.equal(scalar(`SELECT count(*) FROM public.${EVENTS} WHERE memory_id = '${m}'`), "0");
        // ADD_PERSON from the same stranger is refused one check earlier: only the tagged person consents.
        const add = await direct("ADD_PERSON", m, stranger, { tagged_user_id: viewer, status: "approved" });
        assert.equal(add.ok, false);
        if (!add.ok && "rejection" in add) assert.equal(add.rejection.reason, "MEMORY_AUTH_NOT_PARTICIPANT"); else assert.fail(JSON.stringify(add));
      } finally {
        exec(`DELETE FROM public.memory_command_audit WHERE actor_user_id = '${stranger}'; DELETE FROM public.profiles WHERE id = '${stranger}'; DELETE FROM auth.users WHERE id = '${stranger}';`);
      }
    });

    test(`K2[${kernel}] a CREATE that names no memory_type gets the column's DEFAULT, MOMENT`, async () => {
      const out = await direct("CREATE_MEMORY", null, owner, { to_state: "CANDIDATE", visibility: "only_me", write: { title: `${TAG} K2 ${kernel}`, visibility: "only_me", state: "draft" }, select: "id" });
      assert.equal(out.ok, true, JSON.stringify(out));
      if (out.ok) assert.equal(scalar(`SELECT memory_type FROM public.memories WHERE id = '${String(out.body.id)}'`), "MOMENT");
    });

    if (kernel === "tree") test("K3[tree] memory.created's refs.tagged_user_ids names only the people actually tagged: never a requested id with no profile", async () => {
      const ghost = randomUUID();
      const out = await direct("CREATE_MEMORY", null, owner, { to_state: "CANDIDATE", visibility: "only_me", tagged_user_ids: [ghost, viewer, owner], write: { title: `${TAG} K3`, visibility: "only_me", state: "draft" }, select: "id" });
      assert.equal(out.ok, true, JSON.stringify(out));
      if (!out.ok) return;
      const refs = JSON.parse(scalar(`SELECT payload_json->'refs'->'tagged_user_ids' FROM public.${EVENTS} WHERE memory_id = '${String(out.body.id)}'`) ?? "null");
      assert.deepEqual(refs, [viewer], "the ghost was requested and not written, so the event does not name it");
    });
  });
});
