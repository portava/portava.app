/**
 * CB89 — a share whose answer was lost, sent again.
 *
 * The app repeats it under the same `clientId`; the chat must hold one message
 * and the second request must be answered with it. The store below keeps the
 * partial unique index of migration 2810 (thread, sender, key), because the
 * index and not the lookup is what decides between two requests at once.
 *
 * Run: node --import tsx/esm --test src/test/telegraphShareIdentity.test.ts
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _resetRateLimit } from "../lib/rateLimit.js"; import { _clearSendTierCache, SEND_LIMITS } from "../domain/telegraph/policies/sendRateLimit.js";
import telegraphShareRouter from "../routes/telegraphShare.js";

const ALICE = "aaaaaaaa-0000-4000-8000-000000000001";
const BOB = "bbbbbbbb-0000-4000-8000-000000000002";
const THREAD = "dddddddd-0000-4000-8000-00000000000d";
const OTHER = "dddddddd-0000-4000-8000-00000000000e";
const TRIP_A = "11110000-0000-4000-8000-000000000001";
const TRIP_B = "11110000-0000-4000-8000-000000000002";
const KEY = "s_1766500000000_k3yk3y";

interface Options {
  /** 2810 is not on this database. */
  noColumn?: boolean;
  /** `messages` cannot be read. */
  unreadable?: boolean;
  /** It cannot be looked up any more once there is one. */
  lostAfterwards?: boolean;
  /** Every lookup that ran before the first insert found nothing: two requests at once. */
  together?: number;
}

function store(options: Options = {}) {
  const trip = (id: string) => ({ id, owner_id: BOB, title: "Da Nang", destination_city: "Da Nang", start_date: "2027-06-10", end_date: "2027-06-20", status: "active", visibility: "private", cover_url: null, updated_at: "2026-05-04T00:00:00.000Z" });
  const db: Record<string, any[]> = {
    feature_flags: [], blocks: [], messages: [], trips: [trip(TRIP_A), trip(TRIP_B)],
    trip_members: [TRIP_A, TRIP_B].flatMap((t) => [{ trip_id: t, user_id: ALICE, status: "accepted", role: "member" }, { trip_id: t, user_id: BOB, status: "accepted", role: "owner" }]),
    message_threads: [{ id: THREAD, is_e2ee: false }, { id: OTHER, is_e2ee: false }],
    message_thread_members: [THREAD, OTHER].flatMap((t) => [ALICE, BOB].map((u) => ({ thread_id: t, user_id: u, left_at: null }))),
    profiles: [ALICE, BOB].map((id) => ({ id, account_status: "active" })),
  };
  const missing = { code: "42703", message: "column messages.idempotency_key does not exist" };
  let waiting: Array<() => void> = [];
  const meet = async () => {
    if (!options.together || db.messages!.length > 0) return;
    await new Promise<void>((go) => { waiting.push(go); if (waiting.length === options.together) { for (const w of waiting) w(); waiting = []; } });
  };
  function from(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    const asked = new Set<string>();
    let insert: any = null; let update: any = null;
    const rows = () => (db[table] ?? []).filter((r) => filters.every((f) => f(r)));
    const run = async (): Promise<{ data: any; error: any }> => {
      if (table === "messages" && insert) {
        if (options.noColumn && "idempotency_key" in insert) return { data: null, error: { code: "PGRST204", message: "Could not find the 'idempotency_key' column of 'messages' in the schema cache" } };
        if (insert.idempotency_key != null && db.messages!.some((m) => m.thread_id === insert.thread_id && m.sender_id === insert.sender_id && m.idempotency_key === insert.idempotency_key)) {
          return { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "messages_idempotency_uniq"' } };
        }
        const made = { id: `msg-${db.messages!.length + 1}`, deleted_at: null, ...insert };
        db.messages!.push(made);
        return { data: [made], error: null };
      }
      if (table === "messages" && asked.has("idempotency_key")) {
        if (options.noColumn) return { data: null, error: missing };
        if (options.unreadable || (options.lostAfterwards && db.messages!.length > 0)) return { data: null, error: { code: "XX000", message: "injected" } };
        const seen = rows();
        await meet();
        return { data: seen, error: null };
      }
      if (update) { for (const r of rows()) Object.assign(r, update); }
      return { data: rows(), error: null };
    };
    const one = async () => { const r = await run(); return { data: r.data?.[0] ?? null, error: r.error }; };
    const q: any = new Proxy({
      insert(r: any) { insert = r; return q; },
      update(p: any) { update = p; return q; },
      eq(c: string, v: any) { asked.add(c); filters.push((r) => r[c] === v); return q; },
      neq(c: string, v: any) { filters.push((r) => r[c] !== v); return q; },
      in(c: string, v: any[]) { filters.push((r) => v.includes(r[c])); return q; },
      is(c: string, v: any) { filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return q; },
      maybeSingle: one, single: one,
      then(ok: any, no: any) { return run().then(ok, no); },
    } as any, { get: (t, p) => (p in t ? t[p as string] : p === "catch" || p === "finally" ? undefined : () => q) });
    return q;
  }
  _setTestClient({ from, rpc: async () => ({ data: null, error: { message: "not modelled" } }), auth: { getUser: async (id: string) => ({ data: { user: { id } }, error: null }) } } as any, true);
  _resetRateLimit();
  return db;
}

let server: ReturnType<typeof createServer>;
let base = "";
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { error() {}, warn() {}, info() {}, debug() {} }; next(); });
  app.use("/api", telegraphShareRouter);
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
});
after(() => new Promise<void>((resolve) => { server.close(() => resolve()); }));

async function share(body: Record<string, unknown> = {}, { as = ALICE, thread = THREAD } = {}) {
  const r = await fetch(`${base}/threads/${thread}/share`, {
    method: "POST", headers: { authorization: `Bearer ${as}`, "content-type": "application/json" },
    body: JSON.stringify({ objectType: "TRIP", objectId: TRIP_A, caption: "Look", ...body }),
  });
  return { status: r.status, body: await r.json() as any };
}

describe("CB89 — the same share twice is one message", () => {
  it("a repeated clientId is answered with the message the first request wrote", async () => {
    const db = store();
    const first = await share({ clientId: KEY });
    const second = await share({ clientId: KEY, caption: "  Look " }); // the note is stored trimmed
    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    assert.equal(db.messages!.length, 1);
    const { idempotentReplay, ...answer } = second.body;
    assert.equal(idempotentReplay, true);
    assert.deepEqual(answer, first.body, "the app reads both answers the same way");
  });

  it("two at once: the index lets one win, and both hear of that one", async () => {
    const db = store({ together: 2 });
    const answers = await Promise.all([share({ clientId: KEY }), share({ clientId: KEY })]);
    assert.equal(db.messages!.length, 1);
    assert.deepEqual(answers.map((a) => a.status).sort(), [200, 201]);
    assert.equal(answers[0]!.body.id, answers[1]!.body.id);
  });

  it("two at once, and the one that won cannot be read: the other is told that nobody knows, not that it was not sent", async () => {
    const db = store({ together: 2, lostAfterwards: true });
    const answers = await Promise.all([share({ clientId: KEY }), share({ clientId: KEY })]);
    assert.equal(db.messages!.length, 1);
    assert.deepEqual(answers.map((a) => a.status).sort(), [201, 500]);
    assert.equal(answers.find((a) => a.status === 500)!.body.error, "db_error"); // the app takes a 503 degraded_unavailable for "not sent"
  });

  it("the key belongs to one sender in one chat: anybody else's share is their own", async () => {
    const db = store();
    assert.equal((await share({ clientId: KEY })).status, 201);
    assert.equal((await share({ clientId: KEY }, { as: BOB })).status, 201);
    assert.equal((await share({ clientId: KEY }, { thread: OTHER })).status, 201);
    assert.equal(db.messages!.length, 3);
  });

  it("a key that was used for something else is refused, never answered with the wrong item", async () => {
    const db = store();
    await share({ clientId: KEY });
    for (const other of [{ objectId: TRIP_B }, { caption: "Another note" }]) {
      const r = await share({ clientId: KEY, ...other });
      assert.equal(r.status, 409);
      assert.equal(JSON.stringify(r.body).includes("msg-1"), false);
    }
    db.messages![0].msg_type = "text";
    assert.equal((await share({ clientId: KEY })).status, 409);
    assert.equal(db.messages!.length, 1);
  });

  it("a share that was removed from the chat since is not written again", async () => {
    const db = store();
    await share({ clientId: KEY });
    Object.assign(db.messages![0], { deleted_at: "2026-12-23T00:00:00Z", body: null });
    const r = await share({ clientId: KEY });
    assert.equal(r.status, 200);
    assert.equal(r.body.id, "msg-1");
    assert.equal(r.body.deleted, true, "the app must not call this shared: the chat does not hold it");
    assert.equal(db.messages!.length, 1);
  });

  it("CONTROL: a repeated share that is still in the chat does not claim to be removed", async () => {
    store();
    await share({ clientId: KEY });
    assert.equal("deleted" in (await share({ clientId: KEY })).body, false);
  });

  it("a store that cannot be read refuses, and does not write a possible second copy", async () => {
    const db = store({ unreadable: true });
    assert.equal((await share({ clientId: KEY })).status, 503);
    assert.equal(db.messages!.length, 0);
  });

  it("without the column (2810 not applied) a share still goes out, without a key", async () => {
    const db = store({ noColumn: true });
    assert.equal((await share({ clientId: KEY })).status, 201);
    assert.equal("idempotency_key" in db.messages![0], false);
  });

  it("CONTROL: an older app sends no clientId, or an unusable one, and every share is its own message", async () => {
    const db = store();
    for (const clientId of [undefined, undefined, "short", 7]) assert.equal((await share({ clientId })).status, 201);
    assert.equal(db.messages!.length, 4);
    assert.ok(db.messages!.every((m) => !("idempotency_key" in m)));
  });
});

describe("a repetition writes nothing new, so slow mode and the burst limit do not stop it; every other rule does", () => {
  const NEW = "s_1766500000001_n3wn3w";
  /** A group in which Alice is not a host. */
  const group = () => {
    const db = store();
    db.feature_flags!.push({ flag: "telegraph_group_controls_enabled", enabled: true });
    Object.assign(db.message_threads!.find((t) => t.id === THREAD), { thread_type: "group", created_by: BOB });
    for (const m of db.message_thread_members!) m.role = m.user_id === BOB ? "admin" : "member";
    db.telegraph_thread_controls = [{ thread_id: THREAD, slow_mode_seconds: 60, posting_policy: "everyone", media_policy: "everyone", link_policy: "everyone" }];
    db.telegraph_thread_member_mutes = [];
    return db;
  };

  it("slow mode answers the same share with the first message and still stops a new one", async () => {
    const db = group();
    const first = await share({ clientId: KEY });
    const again = await share({ clientId: KEY });
    assert.deepEqual([first.status, again.status, again.body.id], [201, 200, first.body.id], JSON.stringify(again.body));
    assert.equal((await share({ clientId: NEW })).status, 429);
    assert.equal((await share({})).status, 429);
    assert.equal(db.messages!.length, 1);
  });

  it("a mute, a host's restriction and a block refuse the repetition as well", async () => {
    for (const rule of [
      (db: Record<string, any[]>) => { db.telegraph_thread_member_mutes!.push({ thread_id: THREAD, user_id: ALICE, muted_by: BOB, muted_until: null }); },
      (db: Record<string, any[]>) => { db.telegraph_thread_controls![0].posting_policy = "hosts_only"; },
      (db: Record<string, any[]>) => { Object.assign(db.message_threads!.find((t) => t.id === THREAD), { thread_type: "direct" }); db.blocks!.push({ blocker_id: BOB, blocked_id: ALICE }); },
    ]) {
      const db = group();
      assert.equal((await share({ clientId: KEY })).status, 201, "CONTROL");
      rule(db);
      const again = await share({ clientId: KEY });
      assert.equal(again.status, 403, JSON.stringify(again.body));
      assert.equal(JSON.stringify(again.body).includes("msg-1"), false);
    }
  });

  it("a repeated share spends none of the sender's allowance, and is confirmed behind the limit", async () => {
    const db = store();
    _clearSendTierCache();
    const most = Math.max(...Object.values(SEND_LIMITS as Record<string, number>));
    for (let i = 0; i <= most; i += 1) assert.ok((await share({ clientId: KEY })).status < 300);
    assert.equal(db.messages!.length, 1);
    let refused = 0;
    for (let i = 0; i <= most; i += 1) if ((await share({})).status === 429) refused += 1;
    assert.ok(refused > 0, "CONTROL: the limit is still there");
    assert.equal((await share({ clientId: KEY })).status, 200);
  });
});
