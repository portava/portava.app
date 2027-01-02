/**
 * A delivery that hangs is given up after 60 seconds: half of the two minutes for
 * which the row belongs to this server (4406, rab_claim_ending_notices), so that
 * another server never starts while this one may still be sending.
 */
import assert from "node:assert/strict";
import { awaitLoggerTransportReady } from "./helpers/loggerTransportReady.js";
import { before, afterEach, describe, it, mock } from "node:test";
import { sendDueEndingNotices } from "../lib/rentBuddyEndingNotices.js";

before(async () => { await awaitLoggerTransportReady(); });

const row = (id: string) => ({ id, booking_id: `booking-${id}`, ended_status: "completed", from_session: true, lease: "lease", told: false, attempts: 1 });
/** A database in which the booking of "hangs" never answers, and the one of "gone" does not exist. */
function database(pages: unknown[][]) {
  const removed: string[] = [];
  const from = (table: string) => {
    const asked: Record<string, string> = {};
    let deleting = false;
    const query: any = {
      select: () => query, delete: () => { deleting = true; return query; }, eq: (k: string, v: string) => { asked[k] = v; return query; },
      maybeSingle: () => (asked.id === "booking-hangs" ? new Promise(() => {}) : Promise.resolve({ data: null, error: null })),
      then: (ok: (v: unknown) => void) => { if (deleting && table === "rab_ending_notices") removed.push(asked.id!); ok({ data: null, error: null }); },
    };
    return query;
  };
  return { db: { rpc: async () => ({ data: pages.shift() ?? [], error: null }), from } as any, removed };
}
const settle = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };

describe("the limit of one delivery", () => {
  afterEach(() => mock.timers.reset());
  it("is 60 seconds; the row stays, and the others of the page are done", async () => {
    mock.timers.enable({ apis: ["setTimeout"] });
    const { db, removed } = database([[row("hangs"), row("gone")], []]);
    let pass: unknown = null;
    void sendDueEndingNotices(db).then((p) => { pass = p; });
    await settle();
    assert.deepEqual(removed, ["gone"], "a hanging one does not hold up the others");
    mock.timers.tick(59_999);
    await settle();
    assert.equal(pass, null, "not yet");
    mock.timers.tick(1);
    await settle();
    assert.deepEqual(pass, { handled: 1, failed: 1 });
    assert.deepEqual(removed, ["gone"], "it is tried again");
  });
});

describe("reviewed cancellation recovery", () => {
  it("retries an unreadable notice and a lost acknowledgement using one stable identity", async t => {
    const { sendDueCancellations } = await import("../lib/rentBuddyEndingNotices.js");
    const { NotificationService } = await import("../services/notifications/NotificationService.js");
    const previous = process.env.RAB_REVIEWED_CANCELLATION;
    const ids: string[] = [];
    const saved = new Set<string>();
    let leases = 0, finishes = 0, pending = true;
    t.mock.method(NotificationService.prototype, "createDetailed", async (input: any, mode: string) => {
      assert.equal(mode, "send");
      assert.equal(input.userId, "buddy");
      assert.equal(input.eventType, "rent_buddy.booking_cancelled_by_traveler");
      ids.push(input.idempotentId);
      if (leases > 1) saved.add(input.idempotentId);
      return { row: null, refusal: "duplicate" as const };
    });
    const db: any = {
      async rpc(name: string, args: any) {
        if (name === "rab_material_change_claim_cancel") {
          return { data: pending ? [{ id: "notice", booking_id: "booking", lease: String(++leases), attempts: leases }] : [] };
        }
        assert.equal(name, "rab_material_change_finish_cancel");
        assert.equal(args.p_lease, String(leases));
        if (++finishes === 1) throw new Error("lost acknowledgement");
        pending = false;
        return { data: true };
      },
      from(table: string) {
        const rows: Record<string, unknown> = {
          rent_buddy_bookings: { id: "booking", status: "cancelled_by_traveler", buddy_id: "profile" },
          rent_buddy_profiles: { user_id: "buddy" },
          profiles: { account_status: "active", user_account_states: [] },
        };
        const query = {
          select: () => query,
          eq: (_key: string, value: string) => table === "notifications"
            ? Promise.resolve({data: saved.has(value) ? [{id: value}] : []}) : query,
          maybeSingle: async () => ({data: rows[table]}),
        };
        return query;
      },
    };
    try {
      process.env.RAB_REVIEWED_CANCELLATION = "true";
      assert.equal(await sendDueCancellations(db), 1);
      assert.equal(finishes, 0, "a duplicate without a receipt cannot consume the queue");
      process.env.RAB_REVIEWED_CANCELLATION = "false";
      assert.equal(await sendDueCancellations(db), 1);
      assert.equal(await sendDueCancellations(db), 0);
      assert.equal(await sendDueCancellations(db), 0);
      assert.equal(ids.length, 3);
      assert.equal(new Set(ids).size, 1);
      assert.equal(saved.size, 1);
      assert.equal(pending, false);
    } finally {
      if (previous === undefined) delete process.env.RAB_REVIEWED_CANCELLATION;
      else process.env.RAB_REVIEWED_CANCELLATION = previous;
    }
  });
});

describe("cancellation queue health", () => {
  const previous = process.env.RAB_REVIEWED_CANCELLATION;
  afterEach(() => {
    if (previous === undefined) delete process.env.RAB_REVIEWED_CANCELLATION;
    else process.env.RAB_REVIEWED_CANCELLATION = previous;
  });
  it("tolerates only absent draft queues when disabled", async () => {
    const { sendDueCancellations } = await import("../lib/rentBuddyEndingNotices.js");
    const missing = (code: string) => ({rpc: async () => ({error: {code}})}) as any;
    for (const code of ["PGRST202", "42883"]) {
      process.env.RAB_REVIEWED_CANCELLATION = "false";
      assert.equal(await sendDueCancellations(missing(code)), 0);
      await assert.rejects(sendDueCancellations(missing("42501")));
      process.env.RAB_REVIEWED_CANCELLATION = "true";
      await assert.rejects(sendDueCancellations(missing(code)));
    }
  });
  it("requires a real nonnegative count when the cancellation queue is enabled", async () => {
    const { stuckCancellations } = await import("../services/payments/bookingPayments/reviewedCancellation.js");
    process.env.RAB_REVIEWED_CANCELLATION = "true";
    for (const reply of [{error:{code:"PGRST202"}}, {error:{code:"42883"}}, {data:-1}, {data:null}, {data:1.5}, {data:"3"}]) {
      await assert.rejects(stuckCancellations({ rpc: async () => reply } as any, 3), /Could not count/);
    }
    assert.equal(await stuckCancellations({ rpc: async () => ({ data: 0 }) } as any, 3), 0);
  });
  it("keeps the third failed cancellation visible through an idle tick", async () => {
    const { tickOnce, getEndingNoticeStatus } = await import("../lib/rentBuddyEndingNotices.js");
    const { _setTestServiceClient } = await import("../lib/supabase.js");
    process.env.RAB_REVIEWED_CANCELLATION = "true";
    const claims = [{id:"notice", booking_id:"booking", lease:"third", attempts:3}];
    _setTestServiceClient({
      rpc: async (name: string, params: unknown) => {
        if (name === "rab_material_change_stuck_cancel") {
          assert.deepEqual(params, {p_minimum: 3});
          return {data: 1};
        }
        return {data: name === "rab_material_change_claim_cancel" ? claims.splice(0) : []};
      },
      from(table: string) {
        const q = {
          select: () => q, limit: () => q, eq: () => q,
          maybeSingle: async () => ({data: null, error: {message: "booking unavailable"}}),
          gte: (key: string, min: number) => {
            assert.equal(key, "attempts"); assert.equal(min, 3);
            assert.equal(table, "rab_ending_notices");
            return {count: 0};
          },
        };
        return q;
      },
    } as any);
    try {
      await tickOnce();
      assert.equal(getEndingNoticeStatus().consecutiveFailures, 1);
      await tickOnce();
      assert.equal(getEndingNoticeStatus().consecutiveFailures, 0);
      assert.equal(getEndingNoticeStatus().stuck, 1);
    } finally { _setTestServiceClient(null); }
  });
  for (const code of ["PGRST202", "42883", "42501", "no_count"]) {
    it("preserves the ending queue count while the optional queue returns " + code, async () => {
      const { tickOnce, getEndingNoticeStatus } = await import("../lib/rentBuddyEndingNotices.js");
      const { _setTestServiceClient } = await import("../lib/supabase.js");
      process.env.RAB_REVIEWED_CANCELLATION = "false";
      let reads = 0;
      const endingCount = code === "42501" ? 3 : 2;
      _setTestServiceClient({
        rpc: async (name: string) => {
          if (name === "rab_material_change_stuck_cancel") {
            reads++;
            return code === "no_count" ? {data: null} : {error: {code}};
          }
          return name === "rab_material_change_claim_cancel" ? {error: {code: "PGRST202"}} : {data: []};
        },
        from(table: string) {
          assert.equal(table, "rab_ending_notices");
          const q = { select: () => q, gte: () => ({count: endingCount}) };
          return q;
        },
      } as any);
      try {
        for (let i = 0; i < 12 && !reads; i++) await tickOnce();
        assert.equal(reads, 1);
        assert.equal(getEndingNoticeStatus().stuck, endingCount);
        assert.equal(getEndingNoticeStatus().consecutiveFailures, ["PGRST202", "42883"].includes(code) ? 0 : 1);
      } finally { _setTestServiceClient(null); }
    });
  }
});
