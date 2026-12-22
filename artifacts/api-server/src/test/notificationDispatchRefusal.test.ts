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
function fake(opts: { ghost?: boolean; fail?: string[]; record?: "fails"; start?: "no-answer"; attempts?: Row[] } = {}) {
  const log: string[] = [];
  const claim: Row & { gone?: boolean } = { id: CLAIM.id, claim_nonce: CLAIM.nonce, status: "processing", user_id: USER, notification_id: NOTICE, payload: { early: "true" } };
  const attempts: Row[] = [...(opts.attempts ?? [])];
  const from = (table: string) => {
    let verb = "select"; let row: Row | null = null; let after = ""; const eqs: Array<[string, unknown]> = [];
    const answer = () => {
      log.push(`${verb} ${table}`);
      if (opts.fail?.includes(table)) return { data: null, error: { message: "unreadable", code: "XX000" } };
      if (opts.ghost && table === "location_preferences") return { data: [{ location_mode: "ghost" }], error: null };
      if (table === "notification_delivery_attempts") {
        if (verb === "insert") { if (opts.record === "fails") return { data: null, error: { message: "write failed", code: "XX000" } }; attempts.push({ id: `a-${attempts.length + 1}`, ...row }); return { data: [attempts.at(-1)], error: null }; }
        return { data: attempts.filter((a) => String(a.id) > after && eqs.every(([c, v]) => a[c] === v)), error: null };
      }
      if (table === "push_retry_queue" && verb === "delete") { claim.gone = true; return { data: [], error: null }; }
      return { data: [], error: null, count: 0 };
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

  it("keeps a known audience refusal final when Ghost Mode cannot be read", async () => {
    const f = fake({ fail: ["location_preferences"] });
    await dispatchStoredNotice(f.db, refused, { senderId: SENDER }, () => false, CLAIM);
    assert.deepEqual(records(f), [["push", "suppressed", REFUSED_AUDIENCE]]);
    assert.deepEqual(starts(f.log), ["rpc notification_dispatch_start blocked=true"]);
    assert.equal(f.claim.gone, true);
  });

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

describe("the producer's answer when no notification was stored", () => {
  for (const path of ["/internal/notifications", "/internal/notifications/send"]) {
    for (const ghost of [true, false]) it(`${path} returns ${ghost ? "a final refusal for Ghost Mode" : "a retryable failure for unreadable privacy"}`, async () => {
      const { default: router } = await import("../routes/notifications.js");
      const { _setTestServiceClient } = await import("../lib/supabase.js");
      const f = fake(ghost ? { ghost } : { fail: ["location_preferences"] });
      const original = process.env.INTERNAL_API_SECRET;
      const synthetic = "synthetic-notification-test";
      try {
        process.env.INTERNAL_API_SECRET = synthetic;
        _setTestServiceClient(f.db);
        const result = await new Promise<{ status: number; body: unknown }>((resolve, reject) => {
          let status = 200;
          const req = { method: "POST", url: path, headers: { "x-internal-secret": synthetic },
            body: { userId: USER, senderId: SENDER, eventType: "safe_return.missed",
              category: "safe_return", priority: "urgent", title: "Missed check-in", body: "Open the app" } };
          const res = { status(n: number) { status = n; return this; }, json(body: unknown) { resolve({ status, body }); } };
          router(req as never, res as never, error => reject(error ?? Error("unmatched notification route")));
        });
        assert.deepEqual(result, ghost
          ? { status: 200, body: { ok: true, created: false, reason: "blocked_or_deduped", refusal: "privacy_blocked" } }
          : { status: 503, body: { ok: false, created: false, error: "notification_unconfirmed", retryable: true } });
        assert.ok(f.log.includes("select location_preferences"));
        assert.equal(f.log.some(l => l.startsWith("insert ") || l.startsWith("rpc ")), false);
      } finally {
        _setTestServiceClient(null);
        if (original === undefined) delete process.env.INTERNAL_API_SECRET;
        else process.env.INTERNAL_API_SECRET = original;
      }
    });
  }
});

describe("a worker's refusal while it carries out a started handoff (N23), through resumePush", () => {
  // The database does not allow the value today (README, N34); the rule is pinned for when a readable setting can hide a sender.
  const hidden = { ghost: true };

  it("the refusal cannot be stored: thrown, and the claim stays for the next look", async () => {
    const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
    const f = fake({ ...hidden, record: "fails" });
    await assert.rejects(new NotificationRouter(f.db).resumePush(notice({}), CLAIM, { senderId: SENDER }));
    assert.deepEqual([f.claim.gone ?? false, f.attempts.length], [false, 0], f.log.join(" | "));
  });

  it("the refusal is stored: the claim ends, and nothing is sent", async () => {
    const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
    const f = fake(hidden);
    await new NotificationRouter(f.db).resumePush(notice({}), CLAIM, { senderId: SENDER });
    assert.deepEqual([f.claim.gone, f.attempts.map((a) => a.status)], [true, ["suppressed"]], f.log.join(" | "));
  });
});
