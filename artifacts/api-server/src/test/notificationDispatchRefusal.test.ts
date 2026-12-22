/**
 * Review of 7d0ab60e4, through dispatchStoredNotice itself (N19 asks for tests that do not call the helpers directly):
 *   N16  a known refusal is RECORDED before the start call, and a record that cannot be stored starts nothing;
 *   N20  a Ghost Mode setting that could not be read is no refusal: nothing is started, nothing is written on the claim.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dispatchStoredNotice } from "../services/notifications/NotificationDispatch.js";
import { REFUSED_AUDIENCE } from "../lib/pushRetryQueue.js";
import type { NotificationRow } from "../services/notifications/NotificationService.js";

const USER = "00000000-0000-4000-8000-000000000001", SENDER = "00000000-0000-4000-8000-000000000002", NOTICE = "00000000-0000-4000-8000-0000000000aa";
const CLAIM = { id: "q-1", nonce: "n-1" };
type Row = Record<string, unknown>;

/**
 * Reads answer empty unless the table is listed in `fail`; attempts are kept, and their writes can be made to fail or
 * to lose the reply; the claim can be deleted; every call is logged in order.
 */
function fake(opts: { fail?: string[]; record?: "fails" | "stored-reply-lost"; start?: "no-answer"; attempts?: Row[]; rowsOf?: Record<string, Row[]> } = {}) {
  const log: string[] = [];
  const claim: Row & { gone?: boolean } = { id: CLAIM.id, claim_nonce: CLAIM.nonce, status: "processing", user_id: USER, notification_id: NOTICE, payload: { early: "true" } };
  const attempts: Row[] = [...(opts.attempts ?? [])];
  const from = (table: string) => {
    let verb = "select"; let row: Row | null = null; let after = ""; const eqs: Array<[string, unknown]> = [];
    const answer = () => {
      log.push(`${verb} ${table}`);
      if (opts.fail?.includes(table)) return { data: null, error: { message: "unreadable", code: "XX000" } };
      if (table === "notification_delivery_attempts") {
        if (verb === "insert") { if (opts.record === "fails") return { data: null, error: { message: "write failed", code: "XX000" } };
          if (opts.record === "stored-reply-lost") { attempts.push({ id: `a-${attempts.length + 1}`, ...row }); return { data: null, error: { message: "socket hang up" } }; }
          attempts.push({ id: `a-${attempts.length + 1}`, ...row }); return { data: [attempts.at(-1)], error: null }; }
        return { data: attempts.filter((a) => String(a.id) > after && eqs.every(([c, v]) => a[c] === v)), error: null };
      }
      if (table === "push_retry_queue" && verb === "delete") { claim.gone = true; return { data: [], error: null }; }
      return { data: opts.rowsOf?.[table] ?? [], error: null, count: 0 };
    };
    const chain: Record<string, unknown> = new Proxy({}, { get: (_t, key: string) => {
      if (key === "then") return (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(answer()).then(ok, no);
      if (key === "maybeSingle" || key === "single") return () => { const a = answer(); return Promise.resolve({ ...a, data: Array.isArray(a.data) ? a.data[0] ?? null : a.data }); };
      if (key === "eq") return (c: string, v: unknown) => { eqs.push([c, v]); return chain; };
      if (key === "gt") return (_c: string, v: string) => { after = v; return chain; };
      if (key === "update" || key === "insert" || key === "upsert" || key === "delete") return (p?: Row) => { verb = key; row = p ?? null; return chain; };
      return () => chain;
    } });
    return chain;
  };
  const db = { from, rpc: (name: string, args: Row) => {
    log.push(`rpc ${name} blocked=${String(args?.p_blocked)}`);
    return opts.start === "no-answer" ? Promise.reject(new Error("socket hang up")) : Promise.resolve({ data: false, error: null });
  } } as unknown as SupabaseClient;
  return { db, log, claim, attempts };
}

const notice = (extra: Partial<NotificationRow>): NotificationRow => ({
  id: NOTICE, userId: USER, category: "safe_return", eventType: "safe_return.missed", priority: "urgent", title: "Missed check-in", body: "Open the app",
  actorId: null, sourceType: "safe_return_session", sourceId: null, actionUrl: null, createdAt: new Date().toISOString(), ...extra,
} as unknown as NotificationRow);

describe("a refusal known at dispatch (N16, N21, N24), through dispatchStoredNotice", () => {
  // A trip notice with no trip is refused by the audience check before it reads anything.
  const refused = notice({ sourceType: "trips", sourceId: null });
  const starts = (log: string[]) => log.filter((l) => l.startsWith("rpc notification_dispatch_start"));
  const records = (f: { attempts: Row[] }) => f.attempts.map((a) => [a.channel, a.status, a.error_message]);

  it("records the refusal first, then calls the start as blocked; the claim ends on the record", async () => {
    const f = fake();
    await dispatchStoredNotice(f.db, refused, {}, () => false, CLAIM);
    assert.deepEqual(records(f), [["push", "suppressed", REFUSED_AUDIENCE]]);
    const record = f.log.indexOf("insert notification_delivery_attempts"), start = f.log.findIndex((l) => l.startsWith("rpc "));
    assert.ok(record >= 0 && start > record, `recorded before the start call: ${f.log.join(" | ")}`);
    assert.deepEqual(starts(f.log), ["rpc notification_dispatch_start blocked=true"]);
    assert.equal(f.claim.gone, true, "the claim is removed: the record answers for the push");
  });

  it("the record cannot be stored: no start call, so the handoff keeps the context for the next pass, and the claim stays", async () => {
    const f = fake({ record: "fails" });
    await dispatchStoredNotice(f.db, refused, {}, () => false, CLAIM);
    assert.deepEqual([starts(f.log), f.claim.gone ?? false, f.claim.status], [[], false, "processing"], f.log.join(" | "));
  });

  it("the start call gets no answer: the refusal is recorded all the same, and the claim ends on it (N21)", async () => {
    const f = fake({ start: "no-answer" });
    await dispatchStoredNotice(f.db, refused, {}, () => false, CLAIM);
    assert.deepEqual(records(f), [["push", "suppressed", REFUSED_AUDIENCE]]);
    assert.ok(starts(f.log).length >= 1);
    assert.equal(f.claim.gone, true);
  });

  it("a later pass over a refusal that is already recorded calls the start again and writes no second record (N24)", async () => {
    const f = fake({ attempts: [{ id: "a-0", notification_id: NOTICE, channel: "push", status: "suppressed", error_message: REFUSED_AUDIENCE }] });
    await dispatchStoredNotice(f.db, refused, {}, () => false, CLAIM);
    assert.equal(f.attempts.length, 1, f.log.join(" | "));
    // Another notice's refusal, and this notice's refusal for another reason, do not count: the record is written.
    for (const other of [{ notification_id: "00000000-0000-4000-8000-0000000000bb", error_message: REFUSED_AUDIENCE }, { notification_id: NOTICE, error_message: "blocked for another reason" }]) {
      const g = fake({ attempts: [{ id: "a-0", channel: "push", status: "suppressed", ...other }] });
      await dispatchStoredNotice(g.db, refused, {}, () => false, CLAIM);
      assert.equal(g.attempts.filter((a) => a.notification_id === NOTICE && a.error_message === REFUSED_AUDIENCE).length, 1, JSON.stringify(other));
    }
    assert.deepEqual(starts(f.log), ["rpc notification_dispatch_start blocked=true"]);
  });
});

describe("an unreadable Ghost Mode setting (N20), through dispatchStoredNotice", () => {
  it("is not a refusal: nothing is started, the claim stays as it was, and nothing is recorded", async () => {
    const f = fake({ fail: ["location_preferences"] });
    await dispatchStoredNotice(f.db, notice({}), { senderId: SENDER }, () => false, CLAIM);
    assert.ok(f.log.includes("select location_preferences"));
    assert.equal(f.log.some((l) => l.startsWith("rpc ") || l === "update push_retry_queue" || l.startsWith("insert ")), false, f.log.join(" | "));
    assert.deepEqual([f.claim.status, f.claim.gone ?? false], ["processing", false]);
    // The control: with the setting readable the same dispatch reaches its start call, as allowed. So it was the setting.
    const readable = fake();
    await dispatchStoredNotice(readable.db, notice({}), { senderId: SENDER }, () => false, CLAIM);
    assert.ok(readable.log.includes("rpc notification_dispatch_start blocked=false"), readable.log.join(" | "));
  });
});

describe("an unreadable Ghost Mode setting at the first send (N26), through NotificationService", () => {
  it("stores and sends nothing, and answers with a refusal of its own that is not a privacy block", async () => {
    const { NotificationService } = await import("../services/notifications/NotificationService.js");
    const input = { userId: USER, senderId: SENDER, eventType: "safe_return.missed", category: "safe_return", title: "Missed check-in", body: "Open the app", priority: "urgent" } as never;
    const f = fake({ fail: ["location_preferences"] });
    const out = await new NotificationService(f.db).createDetailed(input, "send");
    assert.deepEqual([out.row, out.refusal], [null, "privacy_unreadable"], f.log.join(" | "));
    assert.equal(f.log.some((l) => l.startsWith("insert ") || l.startsWith("rpc ")), false, f.log.join(" | "));
  });
});

describe("a worker's refusal while it carries out a started handoff (N23), through resumePush", () => {
  // The database does not allow the value today (README, N34); the rule is pinned for when a readable setting can hide a sender.
  const hidden = { rowsOf: { location_preferences: [{ location_mode: "ghost" }] } };

  it("the refusal cannot be stored: thrown, and the claim stays for the next look", async () => {
    const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
    const f = fake({ ...hidden, record: "fails" });
    await assert.rejects(new NotificationRouter(f.db).resumePush(notice({}), CLAIM, { senderId: SENDER }), /could not be recorded/); // the named refusal, not a fault of the stand-in
    assert.deepEqual([f.claim.gone ?? false, f.attempts.length], [false, 0], f.log.join(" | "));
  });

  it("the refusal is stored: the claim ends, and nothing is sent", async () => {
    const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
    const f = fake(hidden);
    await new NotificationRouter(f.db).resumePush(notice({}), CLAIM, { senderId: SENDER });
    assert.deepEqual([f.claim.gone, f.attempts.map((a) => a.status)], [true, ["suppressed"]], f.log.join(" | "));
  });
});

describe("follow-ups to the review of ec99d466e", () => {
  it("N32: a refusal that was stored with its reply lost counts as stored: the worker's claim ends, and it is written once", async () => {
    const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
    const f = fake({ rowsOf: { location_preferences: [{ location_mode: "ghost" }] }, record: "stored-reply-lost" });
    await new NotificationRouter(f.db).resumePush(notice({}), CLAIM, { senderId: SENDER });
    assert.deepEqual([f.claim.gone, f.attempts.length], [true, 1], f.log.join(" | "));
  });

  it("N30: a worker that carries out a started handoff asks the audience again; a refusal ends the claim only once it is stored", async () => {
    const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
    const refused = notice({ sourceType: "trips", sourceId: null }); // refused by the audience check before it reads anything
    const stored = fake();
    await new NotificationRouter(stored.db).resumePush(refused, CLAIM, {});
    assert.deepEqual([stored.claim.gone, stored.attempts.map((a) => [a.status, a.error_message])], [true, [["suppressed", REFUSED_AUDIENCE]]], stored.log.join(" | "));
    const unstored = fake({ record: "fails" });
    await assert.rejects(new NotificationRouter(unstored.db).resumePush(refused, CLAIM, {}), /could not be recorded/);
    assert.equal(unstored.claim.gone ?? false, false);
    // With no handoff there is no context, and the worker's own audience check stands: nothing is asked here.
    const bare = fake();
    await new NotificationRouter(bare.db).resumePush(refused, CLAIM, null).catch(() => {});
    assert.equal(bare.attempts.some((a) => a.error_message === REFUSED_AUDIENCE), false);
  });

  it("N31: the guard tells an unreadable trip membership from a decision; both still block", async () => {
    const { NotificationPrivacyGuard } = await import("../services/notifications/NotificationPrivacyGuard.js");
    const ctx = { recipientId: USER, category: "trips", eventType: "trip.updated", tripId: "00000000-0000-4000-8000-0000000000cc", isPushPreview: true };
    const unread = await new NotificationPrivacyGuard(fake({ fail: ["trip_members"] }).db).sanitise("t", "b", ctx);
    assert.deepEqual([unread.blocked, unread.blockReason, unread.unreadable], [true, "removed_from_trip", true]);
    const noRow = await new NotificationPrivacyGuard(fake().db).sanitise("t", "b", ctx);
    assert.deepEqual([noRow.blocked, noRow.blockReason, noRow.unreadable], [true, "removed_from_trip", undefined]);
    const member = await new NotificationPrivacyGuard(fake({ rowsOf: { trip_members: [{ role: "member" }] } }).db).sanitise("t", "b", ctx);
    assert.equal(member.blocked, false);
    const invited = await new NotificationPrivacyGuard(fake({ rowsOf: { trip_members: [{ role: "invited" }] } }).db).sanitise("t", "b", { ...ctx, category: "plans", eventType: "plan.item_added" });
    assert.deepEqual([invited.blocked, invited.blockReason, invited.unreadable], [true, "pending_member", undefined]);
  });
});
