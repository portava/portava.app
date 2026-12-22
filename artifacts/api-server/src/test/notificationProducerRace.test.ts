/**
 * notificationProducerRace — two producers, one notice.
 *
 * S6.1 (notification redelivery lab, 7e8a297ce): the same (recipient, source)
 * notice produced on two API workers at once was stored twice. Both workers
 * read the ledger, found nothing, and inserted: the duplicate decision was a
 * read followed, later, by an unconditional write.
 *
 * The repair keeps every decision in NotificationDeduplicationService and makes
 * the write conditional on it: the decision records each ledger rule it passed
 * (its fence) and the row is written by `notification_insert_unless_duplicate`,
 * which re-checks that fence under the recipient's lock, in the transaction
 * that inserts. These cases drive REAL supabase-js clients (one per producer,
 * as two processes would have) against a recording fetch that models the store:
 *
 *  - every producer's ledger read is answered from the same pre-write state
 *    (the interleaving S6.1 observed), and the writes are held until all have
 *    arrived, then applied one at a time in a chosen order;
 *  - the modelled function applies the fence whole, as the proposal's advisory
 *    lock does. The real function is exercised by the two-worker lab
 *    (harness/producers.mjs), not here.
 *
 * Against 7e8a297ce the race cases fail: both producers make the plain insert.
 *
 * Run: node --import tsx/esm --test src/test/notificationProducerRace.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";

import { _markPostgrestBackedForTest } from "../lib/supabase.js";
import { NotificationService } from "../services/notifications/NotificationService.js";

const SUPA_URL = "http://supabase.test";
const USER = "5e610000-0000-4000-8000-000000000001";
const OTHER_USER = "5e610000-0000-4000-8000-000000000002";
const FN_PATH = "/rest/v1/rpc/notification_insert_unless_duplicate";
const HALF_HOUR = 30 * 60_000;

type Row = Record<string, any> & { id: string; created_at: string };
type Fence = Record<string, any>;
interface Persist { producer: string; kind: "guarded" | "plain"; body: any; answer: (r: Response) => void }

/** Guarded writes the model applied in this file: the vacuity witness. */
let guardedWritesSeen = 0;

/** The modelled store: one ledger, a read barrier and a persistence hold shared by every producer. */
function makeStore(opts: { producers: number; prior?: number; fn?: "atomic" | "missing" | "failing" | "duplicate" | "incomplete" }) {
  const fn = opts.fn ?? "atomic";
  const rows: Row[] = [];
  const calls: Array<{ producer: string; method: string; path: string; body: any }> = [];
  const readers = new Set<string>();
  let readsOpened = false;
  let openReads: () => void = () => {};
  const readsOpen = new Promise<void>((r) => { openReads = r; });
  const held: Persist[] = [];
  let heldChanged: () => void = () => {};
  let seq = 0;

  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const store = (row: Record<string, any>): Row => {
    const stored = { ...row, id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`, created_at: new Date().toISOString() } as Row;
    rows.push(stored);
    return stored;
  };
  // the proposal's predicates, applied to the ledger as it stands at the write
  const fenceHit = (row: Record<string, any>, fence: Fence[]): string | null => {
    for (const f of fence) {
      const mine = rows.filter((r) => r.user_id === row.user_id && r.created_at > f.since);
      if (f.rule === "causal" && mine.some((r) => r.metadata?.causal_event_id === f.causal_event_id)) return f.reason;
      if (f.rule === "recent" && mine.some((r) => r.category === f.category && r.source_type === f.source_type && r.source_id === f.source_id
        && (f.event_type === null || r.event_type === f.event_type) && !f.except_ids.includes(r.id))) return f.reason;
      if (f.rule === "daily_count" && mine.filter((r) => r.category === f.category).length >= f.limit) return f.reason;
    }
    return null;
  };
  const apply = (p: Persist): Response => {
    if (p.kind === "plain") return json(201, store(p.body));
    if (fn === "missing") return json(404, { code: "PGRST202", details: null, hint: null, message: "Could not find the function public.notification_insert_unless_duplicate(p_fence, p_row) in the schema cache" });
    if (fn === "failing") return json(500, { code: "XX000", details: null, hint: null, message: "modelled store failure" });
    if (fn === "duplicate") return json(200, { outcome: "duplicate", reason: "general_dedup" });
    guardedWritesSeen += 1;
    const reason = fenceHit(p.body.p_row, p.body.p_fence);
    return reason ? json(200, { outcome: "duplicate", reason }) : json(200, { outcome: "created", row: store(p.body.p_row), queued: fn !== "incomplete" && !!p.body.p_dispatch });
  };

  function client(producer: string) {
    const f = (async (input: any, init: any = {}) => {
      const u = new URL(typeof input === "string" ? input : (input?.url ?? String(input)));
      const method = (init?.method ?? "GET").toUpperCase();
      let body: any = null;
      if (init?.body) { try { body = JSON.parse(String(init.body)); } catch { body = String(init.body); } }
      calls.push({ producer, method, path: u.pathname, body });
      if (u.pathname === "/rest/v1/notifications" && method === "GET") {
        // S6.1: every producer reads the (empty) ledger before any of them writes
        readers.add(producer);
        if (readers.size >= opts.producers && !readsOpened) { readsOpened = true; openReads(); }
        await readsOpen;
        return json(200, Array.from({length: opts.prior ?? 0}, (_, i) => ({id: String(i)})));
      }
      if ((u.pathname === "/rest/v1/notifications" && method === "POST") || u.pathname === FN_PATH) {
        return new Promise<Response>((answer) => { held.push({ producer, kind: u.pathname === FN_PATH ? "guarded" : "plain", body, answer }); heldChanged(); });
      }
      return json(200, []);
    }) as unknown as typeof fetch;
    return createClient(SUPA_URL, "test-service-role-key", { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: f } });
  }
  async function heldCount(n: number) {
    while (held.length < n) await new Promise<void>((r) => { heldChanged = r; });
  }
  /** Apply held writes in producer order, each whole before the next (the lock's serial order). */
  function release(order: string[]) {
    for (const producer of order) {
      const i = held.findIndex((p) => p.producer === producer);
      if (i < 0) continue;
      const [p] = held.splice(i, 1);
      p.answer(apply(p));
    }
  }
  return { rows, calls, client, heldCount, release };
}

const S61 = { userId: USER, eventType: "trip.status_changed", params: { tripName: "dup", status: "active" }, sourceType: "trip", sourceId: "5e61f00d-0000-4000-8000-00000000c0de" };

async function race(order: string[], a: any = S61, b: any = S61) {
  const st = makeStore({ producers: 2 });
  const A = new NotificationService(st.client("A") as any);
  const B = new NotificationService(st.client("B") as any);
  const pa = A.createDetailed(a), pb = B.createDetailed(b);
  await st.heldCount(2);
  const reads = (p: string) => st.calls.filter((c) => c.producer === p && c.method === "GET" && c.path === "/rest/v1/notifications").length;
  const before = { A: reads("A"), B: reads("B"), stored: st.rows.length };
  st.release(order);
  const [ra, rb] = await Promise.all([pa, pb]);
  return { st, ra, rb, before };
}

describe("S6.1: the same notice from two producers that both passed the duplicate read", () => {
  for (const order of [["A", "B"], ["B", "A"]]) {
    it(`stores exactly one notice and refuses the other as a duplicate (writes applied ${order.join(" then ")})`, async () => {
      const { st, ra, rb, before } = await race(order);
      assert.ok(before.A >= 1 && before.B >= 1 && before.stored === 0, "both producers read the ledger, and both writes were pending, before either was applied");
      assert.equal(st.rows.length, 1, `one stored notice (7e8a297ce stores ${st.rows.length})`);
      const winner = order[0] === "A" ? ra : rb, loser = order[0] === "A" ? rb : ra;
      assert.ok(winner.row, "the first write applied is the stored notice");
      assert.equal(winner.row!.id, st.rows[0].id, "the producer is handed the stored identifier");
      assert.deepEqual(loser, { row: null, refusal: "duplicate" }, "the loser is told duplicate, not storage failure");
      assert.equal(st.calls.filter((c) => c.method === "POST" && c.path === "/rest/v1/notifications").length, 0, "no plain insert while the guarded write is installed");
    });
  }

  it("still stores both when the recipients differ (the guard is per recipient)", async () => {
    const { st, ra, rb } = await race(["A", "B"], S61, { ...S61, userId: OTHER_USER });
    assert.equal(st.rows.length, 2);
    assert.ok(ra.row && rb.row);
  });

  it("still stores both when the events on one source differ (event type within a source)", async () => {
    const { st, ra, rb } = await race(["A", "B"], S61, { ...S61, eventType: "trip.departure_reminder", params: { tripName: "dup", departureIn: "in 2 days" } });
    assert.equal(st.rows.length, 2);
    assert.ok(ra.row && rb.row);
  });

  it("still stores both copies of a repeated P0 safety alert (P0 is never deduplicated: an empty fence)", async () => {
    const sos = { userId: USER, eventType: "safe_return.missed", params: {}, sourceType: "safe_return", sourceId: "sr-1" };
    const st = makeStore({ producers: 2 });
    const A = new NotificationService(st.client("A") as any), B = new NotificationService(st.client("B") as any);
    const pa = A.createDetailed(sos), pb = B.createDetailed(sos);
    await st.heldCount(2); // P0 reads nothing, so there is no read barrier to pass
    st.release(["A", "B"]);
    const [ra, rb] = await Promise.all([pa, pb]);
    assert.equal(st.rows.length, 2);
    assert.ok(ra.row && rb.row);
    for (const c of st.calls.filter((x) => x.path === FN_PATH)) assert.deepEqual(c.body.p_fence, []);
  });

  it("refuses the second of two concurrent reports of one causal event in different categories", async () => {
    const cause = "PLAN:5e61c0de-0000-4000-8000-000000000001@7";
    const { st, ra, rb } = await race(["A", "B"],
      { userId: USER, eventType: "trip.plan_updated", params: { tripName: "c", actor: "x" }, sourceType: "trip", sourceId: "t-1", causalEventId: cause },
      { userId: USER, eventType: "compass.sense.circle_plan_change", params: { meetupTitle: "c" }, sourceType: "plan", sourceId: "p-1", causalEventId: cause });
    assert.equal(st.rows.length, 1);
    assert.ok(ra.row);
    assert.deepEqual(rb, { row: null, refusal: "duplicate" });
  });
});

describe("the fence: the rules the decision passed, handed to the guarded write", () => {
  async function fenceOf(input: any) {
    const st = makeStore({ producers: 1 });
    const svc = new NotificationService(st.client("A") as any);
    const before = Date.now();
    const p = svc.createDetailed(input);
    await st.heldCount(1);
    const after = Date.now();
    const call = st.calls.find((c) => c.path === FN_PATH);
    st.release(["A"]);
    await p;
    assert.ok(call, "the write went to the guarded function");
    return { call: call!, before, after };
  }

  it("general dedup: the (category, source) rule with the exact window start the read used", async () => {
    const { call, before, after } = await fenceOf(S61);
    assert.equal(call.body.p_row.user_id, USER);
    assert.equal(call.body.p_row.event_type, "trip.status_changed");
    assert.equal(call.body.p_fence.length, 1);
    const [f] = call.body.p_fence;
    assert.equal(f.rule, "recent");
    assert.equal(f.reason, "general_dedup");
    assert.deepEqual([f.category, f.source_type, f.source_id], ["trips", "trip", S61.sourceId]);
    assert.deepEqual(f.except_ids, []);
    const since = Date.parse(f.since);
    assert.ok(since >= before - HALF_HOUR && since <= after - HALF_HOUR, "since = now - 30 min");
  });

  it("causal identity: a causal rule carrying the event id", async () => {
    const cause = "PLAN:5e61c0de-0000-4000-8000-000000000002@1";
    const { call } = await fenceOf({ userId: USER, eventType: "trip.plan_updated", params: { tripName: "c" }, sourceType: "trip", sourceId: "t-2", causalEventId: cause });
    const causal = call.body.p_fence.find((f: Fence) => f.rule === "causal");
    assert.ok(causal, "causal rule present");
    assert.equal(causal.causal_event_id, cause);
    assert.equal(call.body.p_row.metadata.causal_event_id, cause);
  });

  it("Compass: the daily limit travels as a count rule from the start of the day", async () => {
    const { call } = await fenceOf({ userId: USER, eventType: "compass.recommendation", params: { recommendation: "r" }, sourceType: "lab", sourceId: "rec-1" });
    const daily = call.body.p_fence.find((f: Fence) => f.rule === "daily_count");
    assert.ok(daily, "daily_count rule present");
    assert.equal(daily.limit, 3);
    assert.equal(daily.category, "compass");
    const sod = new Date(); sod.setHours(0, 0, 0, 0);
    assert.equal(daily.since, sod.toISOString());
  });
});

describe("dispatch intent", () => {
  for (const mode of ["store", "send"] as const) {
    it(`keeps ${mode} separate from caller-supplied metadata`, async () => {
      const st = makeStore({ producers: 1 });
      const svc = new NotificationService(st.client("A") as any);
      const input = { ...S61, senderId: OTHER_USER, isLiveShare: false, metadata: { dispatch: true } };
      const result = svc.createDetailed(input, mode);
      await st.heldCount(1);
      st.release(["A"]);
      const answer = await result;
      assert.ok(answer.row);
      const body = st.calls.find(c => c.path === FN_PATH)!.body;
      assert.deepEqual(body.p_dispatch, mode === "send" ? { senderId: OTHER_USER, isLiveShare: false } : undefined);
      assert.equal(answer.dispatchQueued, mode === "send" ? true : undefined);
      assert.ok(!("dispatchQueued" in answer.row));
    });
  }
  it("does not deliver or insert again on a missing dispatch acknowledgement", async () => {
    const st = makeStore({ producers: 1, fn: "incomplete" });
    const answer = new NotificationService(st.client("A") as any).createDetailed(S61, "send");
    await st.heldCount(1);
    st.release(["A"]);
    assert.deepEqual(await answer, { row: null, refusal: "insert_failed" });
    assert.equal(st.rows.length, 1);
    assert.equal(st.calls.filter(c => c.method === "POST").length, 1);
  });
  for (const count of [50, 51]) {
    it(`preserves the bounded essential attempt with ${count} prior rows and unknown supersession`, async () => {
      const st = makeStore({ producers: 1, prior: count });
      const svc = new NotificationService(st.client("A") as any);
      const answer = svc.createDetailed({ ...S61, sourceId: "prior-" + count, essential: true, dedupNotBefore: "unknown" });
      await st.heldCount(1);
      st.release(["A"]);
      assert.ok((await answer).row);
      const fence = st.calls.find(c => c.path === FN_PATH)!.body.p_fence;
      if (count === 50) assert.equal(fence[0].except_ids.length, count);
      else assert.deepEqual(fence, []);
    });
  }
});

describe("what the producer is told", () => {
  async function single(fn: "missing" | "failing" | "duplicate") {
    const st = makeStore({ producers: 1, fn });
    const svc = new NotificationService(st.client("A") as any);
    const p = svc.createDetailed(S61);
    await st.heldCount(1);
    st.release(["A"]);
    if (fn === "missing") { await st.heldCount(1); st.release(["A"]); } // the plain insert that follows
    return { st, out: await p };
  }

  it("a storage failure of the guarded write is insert_failed, and no second write is attempted", async () => {
    const { st, out } = await single("failing");
    assert.deepEqual(out, { row: null, refusal: "insert_failed" });
    assert.equal(st.calls.filter((c) => c.method === "POST" && c.path === "/rest/v1/notifications").length, 0, "an unconfirmed write may have committed: never write again");
    assert.equal(st.calls.filter((c) => c.path === FN_PATH).length, 1);
  });

  it("the store's duplicate answer is a duplicate refusal, not a failure", async () => {
    const { out } = await single("duplicate");
    assert.deepEqual(out, { row: null, refusal: "duplicate" });
  });

  it("a production client never falls back to a plain write when the function disappears", async () => {
    const st = makeStore({ producers: 1, fn: "missing" });
    const db = st.client("A");
    _markPostgrestBackedForTest(db);
    const pending = new NotificationService(db).createDetailed(S61);
    await st.heldCount(1);
    st.release(["A"]);
    assert.deepEqual(await pending, { row: null, refusal: "insert_failed" });
    assert.equal(st.rows.length, 0);
    assert.ok(!st.calls.some(c => c.method === "POST" && c.path === "/rest/v1/notifications"));
  });

  it("an unversioned adapter can still model the old plain insert after a missing function", async () => {
    const { st, out } = await single("missing");
    assert.ok(out.row, "created");
    assert.equal(st.rows.length, 1);
    assert.equal(st.calls.filter((c) => c.method === "POST" && c.path === "/rest/v1/notifications").length, 1);
  });
});

describe("vacuity guard", () => {
  it("the model applied guarded writes in this file (else the one-notice cases could pass by never writing)", () => {
    assert.ok(guardedWritesSeen >= 8, `guarded writes seen: ${guardedWritesSeen}`);
  });
});
