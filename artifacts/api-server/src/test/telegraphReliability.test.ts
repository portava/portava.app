/**
 * Telegraph §17.2 / §30 Reliability — idempotent resend (T231), sequence resume
 * (T233) and resume backpressure (T376), migration 3654.
 *
 * The fake below MODELS what the claims stand on rather than stubbing past it:
 *   - 2810's PARTIAL unique index on (thread_id, sender_id, idempotency_key):
 *     a second insert with the same triple fails 23505 naming the index;
 *   - 2810's sequence trigger: while telegraph_message_kernel_enabled is on, an
 *     insert takes message_threads.last_sequence + 1;
 *   - `.gt` / `.order` on `sequence` numerically.
 * A lookup delay lets two concurrent sends both MISS the replay lookup, so the
 * race is decided by the index exactly as it would be on the database.
 *
 * Run: node --import tsx/esm --test src/test/telegraphReliability.test.ts
 */
import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { _setTestClient } from "../lib/http.js";
import { _resetRateLimit } from "../lib/rateLimit.js";
import { _clearSendTierCache } from "../domain/telegraph/policies/sendRateLimit.js";
import messagingRouter from "../routes/messaging.js";
import {
  _resetResumeInFlight, _setResumeInFlightForTest, resumeInFlight,
  RESUME_LIMIT_PER_WINDOW, RESUME_PAGE_MAX, parseIdempotencyKey, resumeSummary,
  replayDecision, sameSendPayload, type ReplayRow,
} from "../services/telegraphReliability.js";

const ME = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER = "bbbbbbbb-0000-4000-8000-000000000002";
const CAROL = "cccccccc-0000-4000-8000-000000000003";
const STRANGER = "dddddddd-0000-4000-8000-000000000004";
const DM = "00000000-0000-4000-8000-0000000000d1";     // ME + OTHER
const GROUP = "00000000-0000-4000-8000-0000000000a1";  // ME + OTHER + CAROL
const FOREIGN = "00000000-0000-4000-8000-0000000000f1"; // OTHER + CAROL only
const NOWHERE = "00000000-0000-4000-8000-0000000000e1"; // no such thread

interface State {
  flags: Record<string, boolean>;
  members: any[];
  threads: Record<string, any>;
  messages: any[];
  blocks: any[];
  inserts: any[];
  lookupDelayMs: number;
  lookupError: boolean;
  blocksError: boolean;
  replyUpdateError: boolean;
  replyUpdates: Array<Record<string, unknown>>;
  replyLookupError: boolean;
  replyLookupCount: number;
  deleteReplyBeforeInsert: boolean;
}

let state: State;

function fresh(): State {
  return {
    flags: {},
    members: [
      { thread_id: DM, user_id: ME, left_at: null }, { thread_id: DM, user_id: OTHER, left_at: null },
      { thread_id: GROUP, user_id: ME, left_at: null }, { thread_id: GROUP, user_id: OTHER, left_at: null },
      { thread_id: GROUP, user_id: CAROL, left_at: null },
      { thread_id: FOREIGN, user_id: OTHER, left_at: null }, { thread_id: FOREIGN, user_id: CAROL, left_at: null },
    ],
    threads: {
      [DM]: { id: DM, is_e2ee: false, thread_type: "direct", last_sequence: 0 },
      [GROUP]: { id: GROUP, is_e2ee: false, thread_type: "group", last_sequence: 0 },
      [FOREIGN]: { id: FOREIGN, is_e2ee: false, thread_type: "direct", last_sequence: 0 },
    },
    messages: [],
    blocks: [],
    inserts: [],
    lookupDelayMs: 0,
    lookupError: false,
    blocksError: false,
    replyUpdateError: false,
    replyUpdates: [],
    replyLookupError: false,
    replyLookupCount: 0,
    deleteReplyBeforeInsert: false,
  };
}

const ON_ALL = {
  telegraph_idempotent_send_enabled: true,
  telegraph_sequence_resume_enabled: true,
  telegraph_message_kernel_enabled: true,
};

let nextId = 1;
function uuid(): string {
  const n = String(nextId++).padStart(12, "0");
  return `eeeeeeee-0000-4000-8000-${n}`;
}

function cmp(col: string, a: any, b: any): number {
  if (col === "sequence") return Number(a) - Number(b);
  return (Date.parse(a) || 0) - (Date.parse(b) || 0);
}

function makeClient() {
  function from(table: string) {
    const filters: Array<(r: any) => boolean> = [];
    let order: { col: string; asc: boolean } | null = null;
    let limit: number | null = null;
    let ins: any = null;
    let upd: any = null;
    let single = false;
    let idemLookup = false;
    let replyLookup = false;

    const rows = (): any[] => {
      if (table === "feature_flags") return Object.entries(state.flags).map(([flag, enabled]) => ({ flag, enabled }));
      if (table === "message_thread_members") return state.members;
      if (table === "message_threads") return Object.values(state.threads);
      if (table === "messages") return state.messages;
      if (table === "blocks") return state.blocks;
      if (table === "profiles") return [ME, OTHER, CAROL, STRANGER].map((id) => ({ id, handle: id.slice(0, 4), name: id.slice(0, 4), preferred_language: "en" }));
      return [];
    };

    const resolve = async (): Promise<any> => {
      if (ins !== null) {
        const row = { id: uuid(), deleted_at: null, edited_at: null, reply_to_id: null, sequence: null, ...ins };
        if (table === "messages") {
          if (row.reply_to_id != null) {
            if (state.deleteReplyBeforeInsert) state.messages = state.messages.filter((message) => message.id !== row.reply_to_id);
            if (!state.messages.some((message) => message.id === row.reply_to_id)) {
              return { data: null, error: { code: "23503", message: 'insert or update on table "messages" violates foreign key constraint "messages_reply_to_id_fkey"', details: `Key (reply_to_id)=(${row.reply_to_id}) is not present in table "messages".` } };
            }
          }
          if (row.idempotency_key != null && state.messages.some((m) =>
            m.thread_id === row.thread_id && m.sender_id === row.sender_id && m.idempotency_key === row.idempotency_key)) {
            return { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "messages_idempotency_uniq"' } };
          }
          if (state.flags.telegraph_message_kernel_enabled) {
            const t = state.threads[row.thread_id];
            t.last_sequence += 1;
            row.sequence = t.last_sequence;
          }
          state.messages.push(row);
          state.inserts.push(ins);
        }
        return { data: single ? row : [row], error: null };
      }
      if (upd !== null) {
        if (table === "messages") {
          if ("reply_to_id" in upd) {
            state.replyUpdates.push(upd);
            if (state.replyUpdateError) return { data: null, error: { code: "08006", message: "reply update unavailable" } };
          }
          for (const row of rows().filter((candidate) => filters.every((filter) => filter(candidate)))) Object.assign(row, upd);
        }
        return { data: null, error: null };
      }
      if (idemLookup) {
        if (state.lookupError) return { data: null, error: { code: "57014", message: "statement timeout" } };
        // The read is taken NOW (a snapshot) and answered after the delay, so two
        // concurrent sends both observe "no earlier send" — the race is real.
        const snap = rows().filter((r) => filters.every((f) => f(r)));
        if (state.lookupDelayMs) await new Promise((r) => setTimeout(r, state.lookupDelayMs));
        return { data: single ? (snap[0] ?? null) : snap, error: null };
      }
      if (table === "blocks" && state.blocksError) return { data: null, error: { code: "08006", message: "connection failure" } };
      if (replyLookup) {
        state.replyLookupCount += 1;
        if (state.replyLookupError) return { data: null, error: { code: "08006", message: "reply lookup unavailable" } };
      }
      let out = rows().filter((r) => filters.every((f) => f(r)));
      if (order) { const { col, asc } = order; out = [...out].sort((a, b) => (asc ? 1 : -1) * cmp(col, a[col], b[col])); }
      if (limit !== null) out = out.slice(0, limit);
      if (single) return { data: out[0] ?? null, error: null };
      return { data: out, error: null, count: out.length };
    };

    const t: any = {
      select(columns?: string) { replyLookup = table === "messages" && columns === "id"; return p; },
      insert(d: any) { ins = d; return p; },
      update(d: any) { upd = d; return p; },
      upsert() { upd = {}; return p; },
      eq(c: string, v: any) { if (c === "idempotency_key") idemLookup = true; filters.push((r) => r[c] === v); return p; },
      neq(c: string, v: any) { filters.push((r) => r[c] !== v); return p; },
      in(c: string, v: any[]) { filters.push((r) => v.map(String).includes(String(r[c]))); return p; },
      is(c: string, v: any) { filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return p; },
      gt(c: string, v: any) { filters.push((r) => r[c] != null && cmp(c, r[c], v) > 0); return p; },
      lt(c: string, v: any) { filters.push((r) => r[c] != null && cmp(c, r[c], v) < 0); return p; },
      gte(c: string, v: any) { filters.push((r) => r[c] != null && cmp(c, r[c], v) >= 0); return p; }, /* the two windows of a membership (sequence or time, or one's own) */ or(e: string) { if (table === "messages") { const any = e.split(",").map((one) => /^(\w+)\.(gte|lte|eq)\.(.+)$/.exec(one)!); filters.push((r) => any.some(([, c, op, v]) => r[c!] != null && (op === "eq" ? r[c!] === v : op === "gte" ? cmp(c!, r[c!], v) >= 0 : cmp(c!, r[c!], v) <= 0))); } return p; },
      order(col: string, o?: any) { order = { col, asc: o?.ascending !== false }; return p; },
      limit(n: number) { limit = n; return p; },
      maybeSingle() { single = true; return p; },
      single() { single = true; return p; },
      then(res: (v: any) => void, rej?: (e: unknown) => void) { return resolve().then(res, rej); },
    };
    const p: any = new Proxy(t, {
      get(target, prop) {
        if (prop in target) return target[prop as string];
        if (prop === "catch" || prop === "finally") return undefined;
        return () => p;
      },
    });
    return p;
  }
  return {
    from,
    rpc: async () => ({ data: null, error: { message: "rpc not modelled" } }),
    auth: { getUser: async (token: string) => ({ data: { user: { id: token } }, error: null }) },
  };
}

let server: ReturnType<typeof createServer>;
let base = "";

async function call(method: "GET" | "POST", path: string, asUser: string, body?: unknown) {
  const r = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${asUser}`, "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: r.status, body: parsed, retryAfter: r.headers.get("retry-after") };
}

const send = (thread: string, as: string, body: string, clientId?: string) =>
  call("POST", `/threads/${thread}/messages`, as, { body, ...(clientId ? { clientId } : {}) });

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).log = { error() {}, warn() {}, info() {}, debug() {}, child() { return this; } }; next(); });
  app.use("/api", messagingRouter);
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
});

after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  _setTestClient(null as any, false);
});

beforeEach(() => {
  state = fresh();
  _resetRateLimit();
  _clearSendTierCache();
  _resetResumeInFlight();
  _setTestClient(makeClient(), true);
});

const KEY = "0f2c4e6a-1b3d-4f5a-8c9e-aa0011223344";

function seedReplyTarget(threadId = DM): ReplayRow {
  const target: ReplayRow = {
    id: uuid(), thread_id: threadId, sender_id: OTHER, body: "quoted message", ciphertext: null,
    created_at: "2026-10-16T00:00:00.000Z", msg_type: "text", subtype: null,
    deleted_at: null, reply_to_id: null,
  };
  state.messages.push(target);
  return target;
}

describe("reply identity and atomic persistence", () => {
  it("acknowledges only a reply stored in the original insert, even when a separate reply update fails", async () => {
    state.flags = { ...ON_ALL };
    state.replyUpdateError = true;
    const target = seedReplyTarget();
    const response = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId: KEY, replyToId: target.id });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    assert.equal(response.body.replyToId, target.id);
    assert.equal(state.messages.find((message) => message.id === response.body.id)?.reply_to_id, target.id,
      "the acknowledged reply must already be canonical, not depend on a post-response update");
    assert.equal(state.inserts[0].reply_to_id, target.id);
    assert.equal(state.replyUpdates.length, 0);
  });

  it("refuses the same key and body with a different valid reply target", async () => {
    state.flags = { ...ON_ALL };
    const originalTarget = seedReplyTarget();
    const otherTarget = seedReplyTarget();
    const first = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId: KEY, replyToId: originalTarget.id });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(state.messages.find((message) => message.id === first.body.id)?.reply_to_id, originalTarget.id);
    const retry = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId: KEY, replyToId: otherTarget.id });
    assert.equal(retry.status, 409, JSON.stringify(retry.body));
    assert.equal(retry.body.error, "conflict");
    assert.equal(state.inserts.length, 1);
    assert.equal(state.messages.find((message) => message.id === first.body.id)?.reply_to_id, originalTarget.id);
    assert.equal(JSON.stringify(retry.body).includes(originalTarget.id), false);
  });

  it("replays the same reply without another insert or reply update, including uppercase UUID input", async () => {
    state.flags = { ...ON_ALL };
    const target = seedReplyTarget();
    const first = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId: KEY, replyToId: target.id });
    const retry = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId: KEY, replyToId: ` ${target.id.toUpperCase()} ` });
    assert.equal(first.status, 201);
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    assert.equal(retry.body.id, first.body.id);
    assert.equal(retry.body.replyToId, target.id);
    assert.equal(state.inserts.length, 1);
    assert.equal(state.replyUpdates.length, 0);
  });

  it("refuses adding or removing a reply target under the same key", async () => {
    state.flags = { ...ON_ALL };
    const target = seedReplyTarget();
    for (const [firstTarget, retryTarget] of [[null, target.id], [target.id, null]]) {
      const clientId = uuid();
      const first = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId, replyToId: firstTarget });
      const retry = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId, replyToId: retryTarget });
      assert.equal(first.status, 201);
      assert.equal(retry.status, 409, JSON.stringify(retry.body));
    }
    assert.equal(state.inserts.length, 2);
  });

  it("concurrent different-target sends have one winner and a conflicting loser", async () => {
    state.flags = { ...ON_ALL };
    state.lookupDelayMs = 40;
    const targets = [seedReplyTarget(), seedReplyTarget()];
    const responses = await Promise.all(targets.map((target) => call("POST", `/threads/${DM}/messages`, ME,
      { body: "yes", clientId: KEY, replyToId: target.id })));
    assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409]);
    const winner = responses.find((response) => response.status === 201)!;
    const loser = responses.find((response) => response.status === 409)!;
    assert.equal(state.inserts.length, 1);
    assert.equal(state.inserts[0].reply_to_id, winner.body.replyToId);
    assert.equal(JSON.stringify(loser.body).includes(winner.body.replyToId), false);
    assert.equal(state.replyUpdates.length, 0);
  });

  it("concurrent same-target sends replay the fully persisted winner", async () => {
    state.flags = { ...ON_ALL };
    state.lookupDelayMs = 40;
    const target = seedReplyTarget();
    const responses = await Promise.all([0, 1].map(() => call("POST", `/threads/${DM}/messages`, ME,
      { body: "yes", clientId: KEY, replyToId: target.id })));
    assert.deepEqual(responses.map((response) => response.status).sort(), [200, 201]);
    assert.equal(new Set(responses.map((response) => response.body.id)).size, 1);
    assert.ok(responses.every((response) => response.body.replyToId === target.id));
    assert.equal(state.inserts.length, 1);
  });

  it("encrypted retries keep fresh ciphertext semantics but require the same reply target", async () => {
    state.flags = { ...ON_ALL };
    state.threads[DM].is_e2ee = true;
    const target = seedReplyTarget();
    const otherTarget = seedReplyTarget();
    const first = await call("POST", `/threads/${DM}/messages`, ME,
      { ciphertext: "cipher-original", body: "never store this", clientId: KEY, replyToId: target.id });
    const retry = await call("POST", `/threads/${DM}/messages`, ME,
      { ciphertext: "cipher-ratcheted", clientId: KEY, replyToId: target.id });
    const changed = await call("POST", `/threads/${DM}/messages`, ME,
      { ciphertext: "cipher-ratcheted-again", clientId: KEY, replyToId: otherTarget.id });
    assert.equal(first.status, 201);
    assert.equal(retry.status, 200);
    assert.equal(changed.status, 409);
    assert.equal(state.inserts.length, 1);
    assert.equal(state.inserts[0].body, ""); // messages.body may not be null: a null made every encrypted send fail
    assert.equal(state.inserts[0].ciphertext, "cipher-original");
    assert.equal(state.inserts[0].reply_to_id, target.id);
  });

  it("persists replies with the capability off without adding idempotency columns", async () => {
    const target = seedReplyTarget();
    const response = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId: KEY, replyToId: target.id });
    assert.equal(response.status, 201);
    assert.equal(state.inserts[0].reply_to_id, target.id);
    assert.equal("idempotency_key" in state.inserts[0], false);
    assert.equal(state.replyUpdates.length, 0);
  });

  it("keeps absent and malformed optional reply inputs as ordinary non-reply sends", async () => {
    for (const replyToId of [undefined, null, "", "not-a-uuid", 123]) {
      const response = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", replyToId });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      assert.equal(response.body.replyToId, null);
    }
    assert.equal(state.replyLookupCount, 0);
    assert.ok(state.inserts.every((insert) => !("reply_to_id" in insert)));
  });

  it("never distinguishes foreign reply targets from nonexistent ones, including on a keyed replay", async () => {
    state.flags = { ...ON_ALL };
    const target = seedReplyTarget();
    const foreignTarget = seedReplyTarget(FOREIGN);
    await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId: KEY, replyToId: target.id });
    for (const clientId of [KEY, uuid()]) {
      const foreign = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId, replyToId: foreignTarget.id });
      const absent = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId, replyToId: uuid() });
      assert.equal(foreign.status, 400);
      assert.equal(absent.status, 400);
      assert.deepEqual(foreign.body, absent.body);
      assert.equal(JSON.stringify(foreign.body).includes(foreignTarget.id), false);
    }
    assert.equal(state.inserts.length, 1);
  });

  it("unreadable target validation remains retryable and never stores an unverified reply", async () => {
    state.flags = { ...ON_ALL };
    const target = seedReplyTarget();
    state.replyLookupError = true;
    const response = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId: KEY, replyToId: target.id });
    assert.equal(response.status, 503);
    assert.equal(response.body.error, "degraded_unavailable");
    assert.equal(state.inserts.length, 0);
  });

  it("a target deleted between validation and insert fails atomically without database detail", async () => {
    const target = seedReplyTarget();
    state.deleteReplyBeforeInsert = true;
    const response = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", replyToId: target.id });
    const absent = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", replyToId: target.id });
    assert.equal(response.status, 400, JSON.stringify(response.body));
    assert.deepEqual(response.body, absent.body);
    assert.equal(state.inserts.length, 0);
    assert.equal(state.messages.length, 0);
    assert.equal(JSON.stringify(response.body).includes("messages_reply_to_id_fkey"), false);
  });

  it("keeps tombstone replay ahead of payload conflict without reviving or retargeting the original", async () => {
    state.flags = { ...ON_ALL };
    const target = seedReplyTarget();
    const otherTarget = seedReplyTarget();
    const first = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId: KEY, replyToId: target.id });
    const original = state.messages.find((message) => message.id === first.body.id);
    original.deleted_at = "2026-10-16T01:00:00Z";
    original.body = "";
    const retry = await call("POST", `/threads/${DM}/messages`, ME, { body: "changed", clientId: KEY, replyToId: otherTarget.id });
    assert.equal(retry.status, 200);
    assert.equal(retry.body.deleted, true);
    assert.equal(retry.body.body, null);
    assert.equal(original.reply_to_id, target.id);
    assert.equal(state.inserts.length, 1);
  });

  it("rechecks blocks and membership before reply lookup or replay", async () => {
    state.flags = { ...ON_ALL };
    const target = seedReplyTarget();
    await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId: KEY, replyToId: target.id });
    const reads = state.replyLookupCount;
    state.blocks.push({ blocker_id: OTHER, blocked_id: ME });
    const blocked = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", clientId: KEY, replyToId: target.id });
    const foreign = await call("POST", `/threads/${FOREIGN}/messages`, ME, { body: "yes", clientId: KEY, replyToId: target.id });
    assert.equal(blocked.status, 403);
    assert.equal(foreign.status, 403);
    assert.equal(state.replyLookupCount, reads);
    assert.equal(state.inserts.length, 1);
  });

  it("keeps the existing valid-FK behavior for a soft-deleted target without returning its content", async () => {
    const target = seedReplyTarget();
    target.deleted_at = "2026-10-16T01:00:00Z";
    const response = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", replyToId: target.id });
    assert.equal(response.status, 201);
    assert.equal(state.inserts[0].reply_to_id, target.id);
    assert.equal(JSON.stringify(response.body).includes(target.body!), false);
  });

  it("unit payload comparison includes reply identity while encrypted and tombstone exceptions stay intact", () => {
    const row = { ...seedReplyTarget(), body: "yes", reply_to_id: uuid() };
    const sent = { body: "yes", ciphertext: null, msgType: "text", subtype: null, replyToId: row.reply_to_id };
    assert.equal(sameSendPayload(row, sent), true);
    for (const replyToId of [null, uuid()]) {
      assert.equal(sameSendPayload(row, { ...sent, replyToId }), false);
      assert.equal(replayDecision(row, { ...sent, replyToId }, false), "conflict");
      assert.equal(replayDecision(row, { ...sent, ciphertext: "fresh", replyToId }, true), "conflict");
    }
    assert.equal(replayDecision(row, { ...sent, ciphertext: "fresh" }, true), "replay");
    assert.equal(replayDecision({ ...row, deleted_at: "2026-10-16T01:00:00Z" }, { ...sent, replyToId: null }, false), "replay");
    assert.equal(sameSendPayload({ ...row, reply_to_id: undefined }, { ...sent, replyToId: null }), true);
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe("T231 idempotent resend (telegraph_idempotent_send_enabled)", () => {
  it("a resend with the same key answers 200 with the ORIGINAL message and writes no second row", async () => {
    state.flags = { ...ON_ALL };
    const first = await send(DM, ME, "meet at the gate", KEY);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const again = await send(DM, ME, "meet at the gate", KEY);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.id, first.body.id);
    assert.equal(again.body.idempotentReplay, true);
    assert.equal(again.body.clientId, KEY);
    assert.equal(state.messages.length, 1);
    assert.equal(state.inserts[0].idempotency_key, KEY, "the key is stored with the flag ON");
    assert.equal(state.inserts[0].client_message_id, KEY);
  });

  it("an explicit idempotencyKey wins over clientId", async () => {
    state.flags = { ...ON_ALL };
    const r = await call("POST", `/threads/${DM}/messages`, ME, { body: "x", clientId: "client-aaaaaaaa", idempotencyKey: "idem-bbbbbbbb" });
    assert.equal(r.status, 201);
    assert.equal(state.inserts[0].idempotency_key, "idem-bbbbbbbb");
  });

  it("CONCURRENT duplicate sends: exactly one row; the loser answers with the winner's message", async () => {
    state.flags = { ...ON_ALL };
    state.lookupDelayMs = 40; // both requests MISS the lookup; the index decides
    const [a, b] = await Promise.all([send(DM, ME, "on my way", KEY), send(DM, ME, "on my way", KEY)]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 201], `${JSON.stringify(a.body)} ${JSON.stringify(b.body)}`);
    assert.equal(a.body.id, b.body.id);
    assert.equal(state.messages.length, 1, "duplicate canonical messages must be 0 (§28)");
  });

  it("five concurrent duplicates still write one row", async () => {
    state.flags = { ...ON_ALL };
    state.lookupDelayMs = 30;
    const rs = await Promise.all([1, 2, 3, 4, 5].map(() => send(GROUP, ME, "five", KEY)));
    assert.equal(rs.filter((r) => r.status === 201).length, 1);
    assert.equal(rs.filter((r) => r.status === 200).length, 4);
    assert.equal(new Set(rs.map((r) => r.body.id)).size, 1);
    assert.equal(state.messages.length, 1);
  });

  it("a key reused for a DIFFERENT payload is refused 409 — never answered with the original", async () => {
    state.flags = { ...ON_ALL };
    await send(DM, ME, "first text", KEY);
    const r = await send(DM, ME, "second text", KEY);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, "conflict");
    assert.equal(JSON.stringify(r.body).includes("first text"), false, "the refusal does not echo the original");
    assert.equal(state.messages.length, 1);
  });

  it("V-TR F2: an E2EE retry re-encrypts (new ciphertext) and is answered with the ORIGINAL, never 409", async () => {
    state.flags = { ...ON_ALL };
    state.threads[DM].is_e2ee = true;
    const first = await call("POST", `/threads/${DM}/messages`, ME, { ciphertext: "cipher-one", clientId: KEY });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const again = await call("POST", `/threads/${DM}/messages`, ME, { ciphertext: "cipher-two-fresh-ratchet", clientId: KEY });
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.id, first.body.id);
    assert.equal(again.body.idempotentReplay, true);
    assert.equal(state.messages.length, 1);
  });

  it("V-TR F2: an E2EE key reused for a different KIND of message is still refused 409", async () => {
    state.flags = { ...ON_ALL };
    state.threads[DM].is_e2ee = true;
    await call("POST", `/threads/${DM}/messages`, ME, { ciphertext: "cipher-one", clientId: KEY });
    const r = await call("POST", `/threads/${DM}/messages`, ME, { ciphertext: "cipher-two", clientId: KEY, msgType: "system", subtype: "post_card" });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(state.messages.length, 1);
  });

  it("V-TR F3: the RACE loser with a DIFFERENT payload is refused 409, not answered with the winner", async () => {
    state.flags = { ...ON_ALL };
    state.lookupDelayMs = 40;
    const [a, b] = await Promise.all([send(DM, ME, "first text", KEY), send(DM, ME, "other text", KEY)]);
    assert.deepEqual([a.status, b.status].sort(), [201, 409], `${JSON.stringify(a.body)} ${JSON.stringify(b.body)}`);
    assert.equal(state.messages.length, 1);
  });

  it("V-TR F5: a resend of a message deleted since it landed replays the TOMBSTONE (deleted: true), never 409, never revived", async () => {
    state.flags = { ...ON_ALL };
    const first = await send(DM, ME, "regret", KEY);
    const row = state.messages.find((m) => m.id === first.body.id);
    row.deleted_at = "2026-10-10T12:00:00.000Z"; row.body = "";
    const again = await send(DM, ME, "regret", KEY);
    assert.equal(again.status, 200, JSON.stringify(again.body));
    assert.equal(again.body.deleted, true);
    assert.equal(again.body.body, null);
    assert.equal(state.messages.length, 1);
  });

  it("another sender's identical key finds NOTHING of theirs and sends normally", async () => {
    state.flags = { ...ON_ALL };
    const mine = await send(GROUP, ME, "hello", KEY);
    const theirs = await send(GROUP, OTHER, "hello", KEY);
    assert.equal(theirs.status, 201);
    assert.notEqual(theirs.body.id, mine.body.id);
    assert.equal(theirs.body.idempotentReplay, undefined);
    assert.equal(state.messages.length, 2);
  });

  it("the same key in ANOTHER thread is a new message (the lookup never crosses threads)", async () => {
    state.flags = { ...ON_ALL };
    const a = await send(DM, ME, "hello", KEY);
    const b = await send(GROUP, ME, "hello", KEY);
    assert.equal(b.status, 201);
    assert.notEqual(a.body.id, b.body.id);
  });

  it("a non-member presenting someone's key learns nothing: the membership refusal comes first", async () => {
    state.flags = { ...ON_ALL };
    await send(FOREIGN, OTHER, "private", KEY);
    const r = await send(FOREIGN, ME, "private", KEY);
    assert.equal(r.status, 403);
    assert.equal(JSON.stringify(r.body).includes("private"), false);
    assert.equal(state.messages.length, 1);
  });

  it("BLOCK AFTER SEND: once blocked, a resend of the delivered message is refused 403 and writes nothing", async () => {
    state.flags = { ...ON_ALL };
    const first = await send(DM, ME, "are you there", KEY);
    assert.equal(first.status, 201);
    state.blocks.push({ blocker_id: OTHER, blocked_id: ME });
    const r = await send(DM, ME, "are you there", KEY);
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.idempotentReplay, undefined);
    assert.equal(state.messages.length, 1);
  });

  it("an unreadable replay lookup refuses 503 rather than risking a duplicate", async () => {
    state.flags = { ...ON_ALL };
    state.lookupError = true;
    const r = await send(DM, ME, "hello", KEY);
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.equal(state.messages.length, 0);
  });

  it("a replay spends no send budget: 30 resends of one message never hit the 20/10min stranger limit", async () => {
    state.flags = { ...ON_ALL };
    const first = await send(DM, ME, "retrying", KEY);
    assert.equal(first.status, 201);
    for (let i = 0; i < 30; i++) {
      const r = await send(DM, ME, "retrying", KEY);
      assert.equal(r.status, 200, `resend ${i}: ${r.status} ${JSON.stringify(r.body)}`);
    }
    assert.equal(state.messages.length, 1);
  });

  it("flag OFF: the pre-3654 behaviour — a resend writes a second row and no key column is ever named", async () => {
    state.flags = { telegraph_message_kernel_enabled: true };
    const a = await send(DM, ME, "hello", KEY);
    const b = await send(DM, ME, "hello", KEY);
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.equal(state.messages.length, 2);
    for (const ins of state.inserts) {
      assert.deepEqual(Object.keys(ins).sort(), ["body", "ciphertext", "created_at", "msg_type", "sender_id", "subtype", "thread_id"]);
    }
  });

  it("parseIdempotencyKey admits uuids and refuses junk", () => {
    assert.equal(parseIdempotencyKey(KEY), KEY);
    assert.equal(parseIdempotencyKey("short"), null);
    assert.equal(parseIdempotencyKey("has space in it"), null);
    assert.equal(parseIdempotencyKey("x".repeat(65)), null);
    assert.equal(parseIdempotencyKey(42), null);
  });
});

// ════════════════════════════════════════════════════════════════════════════
function seedConversation(thread: string, n: number, senders: string[]) {
  for (let i = 1; i <= n; i++) {
    state.threads[thread].last_sequence = i;
    state.messages.push({
      id: uuid(), thread_id: thread, sender_id: senders[(i - 1) % senders.length], body: `m${i}`,
      created_at: new Date(Date.UTC(2026, 9, 1, 0, 0, i)).toISOString(), deleted_at: null, edited_at: null,
      original_language: null, msg_type: "text", subtype: null, media_url: null, media_type: null,
      media_thumbnail_url: null, media_duration_seconds: null, reply_to_id: null, sequence: i,
    });
  }
}

const resume = (thread: string, as: string, after: number | string) =>
  call("GET", `/threads/${thread}/messages?afterSequence=${after}`, as);

describe("T233 reconnect resume by sequence (telegraph_sequence_resume_enabled + kernel)", () => {
  it("RECONNECT GAP: everything after the acknowledged sequence, oldest first, nothing before it", async () => {
    state.flags = { ...ON_ALL };
    seedConversation(DM, 5, [OTHER, ME]);
    const r = await resume(DM, ME, 2);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.messages.map((m: any) => m.sequence), [3, 4, 5]);
    assert.deepEqual(r.body.messages.map((m: any) => m.body), ["m3", "m4", "m5"]);
    assert.deepEqual(r.body.resume, { afterSequence: 2, nextSequence: 5, hasMore: false });
  });

  it("a gap larger than one page is closed by paging with nextSequence until hasMore is false", async () => {
    state.flags = { ...ON_ALL };
    seedConversation(GROUP, RESUME_PAGE_MAX + 37, [OTHER, CAROL]);
    const seen: number[] = [];
    let cursor = 0;
    for (let page = 0; page < 5; page++) {
      const r = await resume(GROUP, ME, cursor);
      assert.equal(r.status, 200);
      seen.push(...r.body.messages.map((m: any) => m.sequence));
      cursor = r.body.resume.nextSequence;
      if (!r.body.resume.hasMore) break;
    }
    assert.equal(seen.length, RESUME_PAGE_MAX + 37);
    assert.deepEqual(seen, Array.from({ length: RESUME_PAGE_MAX + 37 }, (_, i) => i + 1), "no message lost, none repeated");
  });

  it("a message sent while away (kernel allocates its sequence) is in the next resume", async () => {
    state.flags = { ...ON_ALL };
    seedConversation(DM, 3, [OTHER]);
    const r1 = await resume(DM, ME, 3);
    assert.deepEqual(r1.body.messages, []);
    const sent = await send(DM, OTHER, "landed", "k-landed-00000001");
    assert.equal(sent.status, 201);
    const r2 = await resume(DM, ME, r1.body.resume.nextSequence);
    assert.deepEqual(r2.body.messages.map((m: any) => [m.sequence, m.body]), [[4, "landed"]]);
  });

  it("a foreign thread and a thread that does not exist answer ONE uniform 404", async () => {
    state.flags = { ...ON_ALL };
    seedConversation(FOREIGN, 3, [OTHER, CAROL]);
    const foreign = await resume(FOREIGN, ME, 0);
    const missing = await resume(NOWHERE, ME, 0);
    assert.equal(foreign.status, 404);
    assert.deepEqual(foreign.body, missing.body, "nothing distinguishes someone else's thread from no thread");
    assert.equal(JSON.stringify(foreign.body).includes("m1"), false);
  });

  it("a LEFT member resumes nothing (uniform 404)", async () => {
    state.flags = { ...ON_ALL };
    seedConversation(GROUP, 3, [OTHER]);
    state.members.find((m) => m.thread_id === GROUP && m.user_id === ME).left_at = "2026-10-02T00:00:00.000Z";
    const r = await resume(GROUP, ME, 0);
    assert.equal(r.status, 404);
  });

  it("BLOCK: a resume never carries the blocked person's messages (either direction); others' and own stay", async () => {
    state.flags = { ...ON_ALL };
    seedConversation(GROUP, 6, [OTHER, CAROL, ME]);
    state.blocks.push({ blocker_id: ME, blocked_id: OTHER });
    const r = await resume(GROUP, ME, 0);
    assert.equal(r.status, 200);
    assert.equal(r.body.messages.some((m: any) => m.senderId === OTHER), false);
    assert.deepEqual(r.body.messages.map((m: any) => m.sequence), [2, 3, 5, 6]);
    assert.equal(r.body.resume.nextSequence, 6, "the cursor still advances past the dropped rows");

    state.blocks = [{ blocker_id: OTHER, blocked_id: ME }];
    const r2 = await resume(GROUP, ME, 0);
    assert.equal(r2.body.messages.some((m: any) => m.senderId === OTHER), false, "blocked BY them is the same answer");
  });

  // V-M673 M4: the page's LAST row is the blocked sender's, so a cursor taken
  // from the rows left after the drop (3) differs from one taken on the raw read (4).
  it("BLOCK: when the page's LAST row is the blocked sender's, the cursor still covers it (either direction)", async () => {
    state.flags = { ...ON_ALL };
    seedConversation(GROUP, 4, [OTHER, CAROL, ME]); // m4 is OTHER's
    for (const block of [{ blocker_id: ME, blocked_id: OTHER }, { blocker_id: OTHER, blocked_id: ME }]) {
      state.blocks = [block];
      const r = await resume(GROUP, ME, 0);
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.messages.map((m: any) => m.sequence), [2, 3]);
      assert.equal(r.body.resume.nextSequence, 4, "the dropped final row is still behind the cursor, so the next resume does not re-scan it");
      const again = await resume(GROUP, ME, r.body.resume.nextSequence);
      assert.deepEqual(again.body.messages, []);
    }
  });

  it("BLOCK AFTER SEND: messages delivered before the block are not resumed after it", async () => {
    state.flags = { ...ON_ALL };
    const sent = await send(DM, OTHER, "before the block", "k-before-block-01");
    assert.equal(sent.status, 201);
    state.blocks.push({ blocker_id: ME, blocked_id: OTHER });
    const r = await resume(DM, ME, 0);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.messages, []);
  });

  it("unreadable block state refuses 503 — never a page that may cross a block", async () => {
    state.flags = { ...ON_ALL };
    seedConversation(DM, 2, [OTHER]);
    state.blocksError = true;
    const r = await resume(DM, ME, 0);
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.equal(JSON.stringify(r.body).includes("m1"), false);
  });

  it("a malformed cursor is refused 400, never read as 0", async () => {
    state.flags = { ...ON_ALL };
    seedConversation(DM, 2, [OTHER]);
    for (const bad of ["-1", "1.5", "abc", "", "1e3"]) {
      const r = await resume(DM, ME, bad);
      assert.equal(r.status, 400, `cursor ${JSON.stringify(bad)}: ${r.status}`);
    }
  });

  it("withSequence=1 labels an ordinary page with sequences (the client's cursor), and carries no resume block", async () => {
    state.flags = { ...ON_ALL };
    seedConversation(DM, 3, [OTHER]);
    const r = await call("GET", `/threads/${DM}/messages?withSequence=1`, ME);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.messages.map((m: any) => m.sequence), [3, 2, 1]);
    assert.equal(r.body.resume, undefined);
  });

  it("canonical pages use sequence cursors even when timestamps tie", async () => {
    state.flags = { ...ON_ALL, telegraph_sequence_state_enabled: true };
    seedConversation(DM, 3, [OTHER]);
    for (const message of state.messages) message.created_at = "2026-11-05T01:00:00Z";
    const first = await call("GET", `/threads/${DM}/messages?withSequence=1&limit=2`, ME);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body.messages.map((m: any) => m.sequence), [3, 2]);
    assert.equal(first.body.messages[0].deliveryAcknowledgementRequired, true);
    const next = await call("GET", `/threads/${DM}/messages?withSequence=1&beforeSequence=2`, ME);
    assert.equal(next.status, 200, JSON.stringify(next.body));
    assert.deepEqual(next.body.messages.map((m: any) => m.sequence), [1]);
  });

  it("ciphertext and client ids survive reads, while tombstones redact ciphertext", async () => {
    state.flags = { ...ON_ALL, telegraph_sequence_state_enabled: true };
    seedConversation(DM, 2, [OTHER]);
    Object.assign(state.messages[0], {ciphertext:'encrypted-a', client_message_id:'client-a'});
    Object.assign(state.messages[1], {ciphertext:'encrypted-b', client_message_id:'client-b', deleted_at:'2026-11-05T01:00:00Z'});
    const response = await call("GET", `/threads/${DM}/messages?withSequence=1`, ME);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.messages[0].ciphertext, null);
    assert.equal(response.body.messages[1].ciphertext, 'encrypted-a');
    assert.equal(response.body.messages[1].clientId, 'client-a');
  });

  for (const [label, flags] of [
    ["resume flag OFF", { telegraph_message_kernel_enabled: true }],
    ["kernel flag OFF", { telegraph_sequence_resume_enabled: true }],
  ] as const) {
    it(`${label}: afterSequence/withSequence are ignored and the answer is byte-identical to the plain page`, async () => {
      state.flags = { ...flags };
      seedConversation(DM, 3, [OTHER]);
      const plain = await call("GET", `/threads/${DM}/messages`, ME);
      const withParams = await call("GET", `/threads/${DM}/messages?afterSequence=1&withSequence=1`, ME);
      assert.equal(plain.status, 200);
      assert.deepEqual(withParams.body, plain.body);
      assert.equal(JSON.stringify(plain.body).includes('"sequence"'), false);
      const foreign = await call("GET", `/threads/${FOREIGN}/messages?afterSequence=0`, ME);
      assert.equal(foreign.status, 403, "flags OFF: the route's original refusal, unchanged");
    });
  }
});

// ════════════════════════════════════════════════════════════════════════════
describe("T376 backpressure — explicit 429 semantics on resume", () => {
  it("the per-person budget answers 429 with Retry-After past the limit", async () => {
    state.flags = { ...ON_ALL };
    seedConversation(DM, 1, [OTHER]);
    for (let i = 0; i < RESUME_LIMIT_PER_WINDOW; i++) {
      const r = await resume(DM, ME, 0);
      assert.equal(r.status, 200, `call ${i}`);
    }
    const r = await resume(DM, ME, 0);
    assert.equal(r.status, 429);
    assert.equal(r.body.error, "rate_limited");
    assert.ok(Number(r.retryAfter) >= 1, `Retry-After ${r.retryAfter}`);
    const other = await resume(DM, OTHER, 0);
    assert.equal(other.status, 200, "one person's storm does not spend another's budget");
  });

  it("load shedding: a saturated process answers 429 + Retry-After instead of queueing the read", async () => {
    state.flags = { ...ON_ALL };
    seedConversation(DM, 1, [OTHER]);
    _setResumeInFlightForTest(64);
    const r = await resume(DM, ME, 0);
    assert.equal(r.status, 429);
    assert.equal(r.retryAfter, "2");
    _resetResumeInFlight();
    const ok = await resume(DM, ME, 0);
    assert.equal(ok.status, 200);
  });

  it("every admitted resume releases its in-flight slot (success, 404 and 503 alike)", async () => {
    state.flags = { ...ON_ALL };
    seedConversation(DM, 1, [OTHER]);
    await resume(DM, ME, 0);
    await resume(NOWHERE, ME, 0);
    state.blocksError = true;
    await resume(DM, ME, 0);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(resumeInFlight(), 0);
  });

  it("resumeSummary decides hasMore and the cursor on the RAW read", () => {
    const raw = [{ sequence: 4 }, { sequence: 5 }, { sequence: 6 }];
    assert.deepEqual(resumeSummary(raw, 3, 2), { scanned: 2, hasMore: true, nextSequence: 5 });
    assert.deepEqual(resumeSummary(raw, 3, 3), { scanned: 3, hasMore: false, nextSequence: 6 });
    assert.deepEqual(resumeSummary([], 9, 3), { scanned: 0, hasMore: false, nextSequence: 9 });
  });
});

// ── The reply quote in the sender's own 201 (2026-10-22) ────────────────────────
// The send response carried `replyToId` and no `replyToBody`. The client swaps
// its optimistic bubble (which showed the quote) for the server's message, so a
// reply's quote vanished from the sender's own screen until the next poll. The
// quote is built under the thread reader's rules (services/telegraph/replyQuote.ts):
// a message outside the sender's §14.3 window is not quoted back to them.
describe("the reply quote in the sender's own send response", () => {
  it("a reply's 201 carries the quoted body, as the thread read would", async () => {
    const target = seedReplyTarget();
    const r = await call("POST", `/threads/${DM}/messages`, ME, { body: "yes", replyToId: target.id });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.replyToId, target.id);
    assert.equal(r.body.replyToBody, "quoted message");
    assert.ok("replyToSenderName" in r.body, "the reader's field set, so the bubble can name who is quoted");
  });

  it("a message that is not a reply carries no quote fields at all", async () => {
    const r = await call("POST", `/threads/${DM}/messages`, ME, { body: "plain" });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.replyToId, null);
    assert.equal("replyToBody" in r.body, false);
  });

  it("a quoted message from before the sender's history window is NOT quoted back (§14.3)", async () => {
    state.flags = { telegraph_history_bound_enabled: true };
    const target = seedReplyTarget(GROUP); // OTHER's message, created 2026-10-16
    const me = state.members.find((m) => m.thread_id === GROUP && m.user_id === ME)!;
    me.visible_from_at = "2026-10-18T00:00:00.000Z"; // ME joined after it
    const r = await call("POST", `/threads/${GROUP}/messages`, ME, { body: "yes", replyToId: target.id });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.replyToBody, null, "a pre-window body must not ride out in the send response");
    // Control: the same reply from inside the window is quoted, so the null above is the window's.
    me.visible_from_at = "2026-10-15T00:00:00.000Z";
    const inside = await call("POST", `/threads/${GROUP}/messages`, ME, { body: "yes again", replyToId: target.id });
    assert.equal(inside.status, 201, JSON.stringify(inside.body));
    assert.equal(inside.body.replyToBody, "quoted message");
  });
});

// ════════════════════════════════════════════════════════════════════════════
describe("pages by time while the sequence switch is on: an app that names no sequence goes back by the time of its oldest message", () => {
  const SEQUENCED = { ...ON_ALL, telegraph_sequence_state_enabled: true };
  /** Seven messages; three share a time, and the last two were numbered the other way round than they were written. */
  const seed = () => {
    seedConversation(DM, 7, [OTHER, ME]);
    ["01", "02", "03", "03", "03", "05", "04"].forEach((at, i) => { state.messages[i].created_at = `2026-11-05T01:00:${at}Z`; });
  };
  const read = async (limit: number, query = "", from = "") => {
    const r = await call("GET", `/threads/${DM}/messages?limit=${limit}${query}${from}`, ME);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.messages as any[];
  };
  /** Back to the start of the chat, as an app does that knows only times. */
  const walk = async (limit: number) => {
    const seen: string[] = [];
    for (let from = "", page = 0; page < 12; page++) {
      const messages = await read(limit, "", from);
      if (messages.length === 0) return seen;
      seen.push(...messages.map((m) => m.body));
      from = `&before=${encodeURIComponent(messages.at(-1).createdAt)}`;
    }
    return seen;
  };

  for (const flags of [{}, SEQUENCED]) for (const limit of [1, 2, 3, 4, 5, 7]) {
    it(`pages of ${limit} miss nothing and show nothing twice (sequence switch ${"telegraph_sequence_state_enabled" in flags ? "on" : "off"})`, async () => {
      state.flags = { ...flags }; seed();
      const seen = await walk(limit);
      assert.deepEqual([...seen].sort(), ["m1", "m2", "m3", "m4", "m5", "m6", "m7"], JSON.stringify(seen));
    });
  }

  it("an app that goes on from a message without a sequence gets the rest of the chat as well", async () => {
    state.flags = { ...SEQUENCED }; seed();
    const older = await read(2, "&withSequence=1", `&before=${encodeURIComponent("2026-11-05T01:00:04Z")}`);
    assert.deepEqual(older.map((m) => m.body).sort(), ["m3", "m4", "m5"], "the three that share a time, because the next page can only begin before it");
    const last = await read(3, "&withSequence=1", `&before=${encodeURIComponent(older.at(-1).createdAt)}`);
    assert.deepEqual(last.map((m) => m.body), ["m2", "m1"]);
  });

  it("the limits of a membership hold for each of these reads, also when a whole time is read", async () => {
    state.flags = { ...SEQUENCED }; seed();
    Object.assign(state.members.find((m) => m.thread_id === DM && m.user_id === ME)!, { visible_from_sequence: 4, visible_until_sequence: 6 });
    // m2 and m6 are their own; of the others only m5 lies between the numbers.
    for (const limit of [1, 2, 7]) assert.deepEqual((await walk(limit)).sort(), ["m2", "m4", "m5", "m6"], `pages of ${limit}`);
  });

  it("an app that names a sequence still goes back by sequence", async () => {
    state.flags = { ...SEQUENCED }; seed();
    const first = await read(2, "&withSequence=1");
    assert.deepEqual(first.map((m) => m.sequence), [7, 6]);
    const next = await read(2, "&withSequence=1", `&before=${encodeURIComponent(first.at(-1).createdAt)}&beforeSequence=6`);
    assert.deepEqual(next.map((m) => m.sequence), [5, 4]);
  });
});
