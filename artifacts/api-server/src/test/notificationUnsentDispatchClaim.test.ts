/**
 * The one rule for a dispatch that sent nothing (review of 010a4601c: N8, N10, N11): its claim ends only when
 * somebody else answers for the push, by a recorded outcome or another live row of the queue. And a claim that
 * is "lost" is only somebody else's while its row still exists, or somebody else answers for the push.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PushRetryQueue } from "../lib/pushRetryQueue.js";

const USER = "u1", NOTICE = "n1", MINE = { id: "q-mine", nonce: "x" };
type Row = Record<string, unknown>;
type Tables = { push_retry_queue: Row[]; notification_delivery_attempts: Row[] };

function fake(tables: Tables, unreadable: string | null = null) {
  const deleted: string[] = [];
  const db = { from(table: keyof Tables) {
    const tests: Array<(r: Row) => boolean> = [];
    let removing = false, limit = Infinity; let patch: Row | null = null;
    const chain: Record<string, unknown> = {
      select: () => chain,
      delete: () => { removing = true; return chain; },
      update: (p: Row) => { patch = p; return chain; },
      lt: (c: string, v: string) => { tests.push((r) => String(r[c]) < v); return chain; },
      eq: (c: string, v: unknown) => { tests.push((r) => (c === "payload->>early" ? (r.payload as { early?: unknown } | undefined)?.early : r[c]) === v); return chain; },
      neq: (c: string, v: unknown) => { tests.push((r) => r[c] !== v); return chain; },
      gt: (c: string, v: string) => { tests.push((r) => String(r[c]) > v); return chain; },
      in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return chain; },
      or: (text: string) => {
        if (text.startsWith("notification_id.eq.")) tests.push((r) => r.notification_id === NOTICE || (r.payload as { data?: { notificationId?: string } } | undefined)?.data?.notificationId === NOTICE);
        else if (text.startsWith("payload->>early")) {
          // "not an early claim", optionally "or an id lower than this one"
          const lower = /,id\.lt\.(.+)$/.exec(text)?.[1];
          tests.push((r) => ((r.payload as { early?: unknown } | undefined)?.early !== "true") || (lower !== undefined && String(r.id) < lower));
        }
        else throw new Error(`or(${text}) is not modelled`);
        return chain;
      },
      order: () => chain,
      limit: (n: number) => { limit = n; return chain; },
      then: (ok: (v: unknown) => unknown) => {
        if (unreadable === table && !removing) return Promise.resolve({ data: null, error: { message: "read timed out" } }).then(ok);
        const hit = tables[table].filter((r) => tests.every((t) => t(r)));
        if (patch) { if (unreadable === "write") return Promise.resolve({ data: null, error: { message: "write failed" } }).then(ok); for (const r of hit) Object.assign(r, patch); return Promise.resolve({ data: hit, error: null }).then(ok); }
        if (removing) { for (const r of hit) { deleted.push(String(r.id)); tables[table].splice(tables[table].indexOf(r), 1); } return Promise.resolve({ data: hit, error: null }).then(ok); }
        return Promise.resolve({ data: hit.slice(0, limit), error: null }).then(ok);
      },
    };
    return chain;
  } };
  return { queue: new PushRetryQueue(db as never), deleted, tables };
}
const mine = (): Row => ({ id: MINE.id, user_id: USER, notification_id: NOTICE, status: "processing", claim_nonce: MINE.nonce, payload: { early: "true" } });
const other = (status: string, early: boolean, extra: Row = {}): Row => ({ id: "q-a-lower-id", user_id: USER, notification_id: NOTICE, status, payload: early ? { early: "true" } : {}, ...extra });
const attempt = (status: string, error_message: string | null = null, metadata: unknown = {}): Row => ({ id: "a1", notification_id: NOTICE, channel: "push", status, error_message, metadata });

describe("a dispatch that sent nothing", () => {
  it("keeps its claim when the notice has no push outcome and no other claim (N8, N10, N11)", async () => {
    const f = fake({ push_retry_queue: [mine()], notification_delivery_attempts: [] });
    assert.equal(await f.queue.endUnsentDispatch(MINE, NOTICE, USER), false);
    assert.deepEqual(f.deleted, []);
    // Records that are not outcomes change nothing: a pending attempt, an interim text, another person's row, another notice's row.
    for (const rows of [
      { push_retry_queue: [mine()], notification_delivery_attempts: [attempt("pending")] },
      { push_retry_queue: [mine()], notification_delivery_attempts: [attempt("failed", "HTTP 503; queued for retry")] },
      { push_retry_queue: [mine(), other("queued", false, { user_id: "somebody-else" })], notification_delivery_attempts: [] },
      { push_retry_queue: [mine(), other("queued", false, { notification_id: "another-notice" })], notification_delivery_attempts: [] },
      { push_retry_queue: [mine(), other("failed", false, { last_error: "push provider refused the request (HTTP 403)" })], notification_delivery_attempts: [] },
    ] as Tables[]) assert.equal(await fake(rows).queue.endUnsentDispatch(MINE, NOTICE, USER), false, JSON.stringify(rows));
  });

  it("ends its claim when somebody else answers for the push", async () => {
    for (const [why, rows] of [
      ["another early claim with a lower id, waiting", { push_retry_queue: [mine(), other("queued", true)], notification_delivery_attempts: [] }],
      ["a started claim with a higher id", { push_retry_queue: [mine(), other("processing", false, { id: "q-z-higher-id" })], notification_delivery_attempts: [] }],
      ["a started claim in processing", { push_retry_queue: [mine(), other("processing", false)], notification_delivery_attempts: [] }],
      ["a queued retry", { push_retry_queue: [mine(), other("queued", false)], notification_delivery_attempts: [] }],
      ["a sent row", { push_retry_queue: [mine(), other("sent", false)], notification_delivery_attempts: [] }],
      ["a sent attempt", { push_retry_queue: [mine()], notification_delivery_attempts: [attempt("sent")] }],
      ["a suppressed attempt (decided against)", { push_retry_queue: [mine()], notification_delivery_attempts: [attempt("suppressed", "refused at dispatch: blocked by the privacy guard")] }],
    ] as Array<[string, Tables]>) {
      const f = fake(rows);
      assert.equal(await f.queue.endUnsentDispatch(MINE, NOTICE, USER), true, why);
      assert.deepEqual(f.deleted, [MINE.id], why);
    }
  });

  it("keeps its claim when that cannot be read", async () => {
    for (const table of ["push_retry_queue", "notification_delivery_attempts"]) {
      const f = fake({ push_retry_queue: [mine()], notification_delivery_attempts: [attempt("sent")] }, table);
      assert.equal(await f.queue.endUnsentDispatch(MINE, NOTICE, USER), table === "notification_delivery_attempts" ? false : false, table);
      assert.deepEqual(f.deleted, [], table);
    }
  });
});

describe("two holders that are both refused (review of 7d0ab60e4, N15)", () => {
  it("exactly one of two early claims stays, whichever id is lower and whoever looks first", async () => {
    const A = { id: "q-1", nonce: "a" }, B = { id: "q-2", nonce: "b" };
    const both = (): Tables => ({ push_retry_queue: [
      { id: A.id, user_id: USER, notification_id: NOTICE, status: "processing", claim_nonce: A.nonce, payload: { early: "true" } },
      { id: B.id, user_id: USER, notification_id: NOTICE, status: "processing", claim_nonce: B.nonce, payload: { early: "true" } },
    ], notification_delivery_attempts: [] });
    // Each reads while the other's row is still there (the order that used to delete both), then both act.
    for (const order of [[A, B], [B, A]]) {
      const f = fake(both());
      const answers = await Promise.all(order.map((c) => f.queue.answeredElsewhere(NOTICE, c.id, USER, "lower")));
      assert.deepEqual(order.map((c, i) => [c.id, answers[i]]).sort(), [["q-1", false], ["q-2", true]], "only the higher id gives way");
      for (const c of order) await f.queue.endUnsentDispatch(c, NOTICE, USER);
      assert.deepEqual(f.tables.push_retry_queue.map((r) => r.id), ["q-1"]);
    }
  });

  it("a dispatch that could not start removes its own claim only for one with a lower id (N9)", async () => {
    const rows = (): Tables => ({ push_retry_queue: [mine(), other("queued", true)], notification_delivery_attempts: [] });
    const lower = fake(rows());
    await lower.queue.endSpareFirstDispatch(MINE, NOTICE, USER);
    assert.deepEqual(lower.deleted, [MINE.id], "the other id is lower: this one is spare");
    const higher = fake({ push_retry_queue: [mine(), other("queued", true, { id: "q-z-higher-id" })], notification_delivery_attempts: [] });
    await higher.queue.endSpareFirstDispatch(MINE, NOTICE, USER);
    assert.deepEqual(higher.deleted, [], "the other id is higher: this one stays");
  });
});

describe("a known refusal is written on the claim (N16)", () => {
  it("ends the claim as failed with the reason, only while this dispatch holds it; a failed write says so", async () => {
    const { REFUSED_PRIVACY } = await import("../lib/pushRetryQueue.js");
    const held = fake({ push_retry_queue: [mine()], notification_delivery_attempts: [] });
    assert.equal(await held.queue.refuseFirstDispatch(MINE, REFUSED_PRIVACY), true);
    assert.deepEqual([held.tables.push_retry_queue[0]!.status, held.tables.push_retry_queue[0]!.last_error], ["failed", REFUSED_PRIVACY]);
    const taken = fake({ push_retry_queue: [{ ...mine(), claim_nonce: "a-worker" }], notification_delivery_attempts: [] });
    assert.equal(await taken.queue.refuseFirstDispatch(MINE, REFUSED_PRIVACY), false);
    assert.equal(taken.tables.push_retry_queue[0]!.status, "processing");
    assert.equal(await fake({ push_retry_queue: [mine()], notification_delivery_attempts: [] }, "write").queue.refuseFirstDispatch(MINE, REFUSED_PRIVACY), false);
  });
});

describe("a claim that is lost", () => {
  it("is somebody else's while its row exists; with the row gone, only if somebody else answers for the push", async () => {
    assert.equal(await fake({ push_retry_queue: [{ ...mine(), claim_nonce: "a-worker", status: "processing" }], notification_delivery_attempts: [] }).queue.lostClaimIsHeld(MINE, NOTICE, USER), true, "a worker took it");
    assert.equal(await fake({ push_retry_queue: [{ ...mine(), claim_nonce: null, status: "queued" }], notification_delivery_attempts: [] }).queue.lostClaimIsHeld(MINE, NOTICE, USER), true, "a worker put it back");
    // N17: the worker ended the row (a check-in, a dismissal, its age) and its attempt is not stored yet: the row itself says so.
    for (const status of ["failed", "sent"]) assert.equal(await fake({ push_retry_queue: [{ ...mine(), claim_nonce: null, status, last_error: "the traveller has checked in since" }], notification_delivery_attempts: [] }).queue.lostClaimIsHeld(MINE, NOTICE, USER), true, `ended as ${status}`);
    assert.equal(await fake({ push_retry_queue: [], notification_delivery_attempts: [] }).queue.lostClaimIsHeld(MINE, NOTICE, USER), false, "gone, and nobody has the push");
    assert.equal(await fake({ push_retry_queue: [other("processing", false)], notification_delivery_attempts: [] }).queue.lostClaimIsHeld(MINE, NOTICE, USER), true, "gone, a started claim");
    assert.equal(await fake({ push_retry_queue: [], notification_delivery_attempts: [attempt("sent")] }).queue.lostClaimIsHeld(MINE, NOTICE, USER), true, "gone, an outcome");
    await assert.rejects(fake({ push_retry_queue: [], notification_delivery_attempts: [] }, "push_retry_queue").queue.lostClaimIsHeld(MINE, NOTICE, USER), /unreadable/);
  });
});

describe("a worker about to resume a push with no handoff left (N4)", () => {
  it("gives way to an outcome or a live row that is not an early claim, and not to another early claim", async () => {
    const elsewhere = (rows: Tables) => fake(rows).queue.answeredElsewhere(NOTICE, MINE.id, USER, "none");
    assert.equal(await elsewhere({ push_retry_queue: [mine(), other("queued", false)], notification_delivery_attempts: [attempt("pending")] }), true, "the other dispatch ended in a queued retry");
    assert.equal(await elsewhere({ push_retry_queue: [mine(), other("queued", true)], notification_delivery_attempts: [] }), false, "another early claim only waits");
    assert.equal(await elsewhere({ push_retry_queue: [mine()], notification_delivery_attempts: [attempt("sent")] }), true);
    assert.equal(await elsewhere({ push_retry_queue: [mine()], notification_delivery_attempts: [] }), false);
  });
});
