/**
 * Review of 7d0ab60e4, through dispatchStoredNotice itself (N19 asks for tests that do not call the helpers directly):
 *   N16  a known refusal is RECORDED before the start call, and a record that cannot be stored starts nothing;
 *   N20  a Ghost Mode setting that could not be read is no refusal: nothing is started, nothing is written on the claim.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pushAttemptIsInterim } from "../lib/pushRetryQueue.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dispatchStoredNotice } from "../services/notifications/NotificationDispatch.js";
import { REFUSED_AUDIENCE, _setTestRetryAudience } from "../lib/pushRetryQueue.js";
import { LEFT_CONVERSATION, THREAD_SAFETY_SOURCE } from "../lib/pushRetrySafety.js";
import { _setTestFetch, sendPushNotification, NO_PROVIDER_STAND_IN } from "../lib/push.js";
import type { NotificationRow } from "../services/notifications/NotificationService.js";

const USER = "00000000-0000-4000-8000-000000000001", SENDER = "00000000-0000-4000-8000-000000000002", NOTICE = "00000000-0000-4000-8000-0000000000aa";
const CLAIM = { id: "q-1", nonce: "n-1" };
type Row = Record<string, unknown>;

/**
 * Reads answer empty unless the table is listed in `fail`; attempts are kept, and their writes can be made to fail or
 * to lose the reply; the claim can be deleted; every call is logged in order.
 */
function fake(opts: { fail?: string[]; record?: "fails" | "stored-reply-lost"; start?: "no-answer" | "started"; attempts?: Row[]; rowsOf?: Record<string, Row[]> } = {}) {
  const log: string[] = [];
  const claim: Row & { gone?: boolean } = { id: CLAIM.id, claim_nonce: CLAIM.nonce, status: "processing", user_id: USER, notification_id: NOTICE, payload: { early: "true" } };
  const attempts: Row[] = [...(opts.attempts ?? [])];
  const from = (table: string) => {
    let verb = "select"; let row: Row | null = null; let after = ""; let cols = ""; const eqs: Array<[string, unknown]> = [];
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
      // Review N58: only the columns that were asked for come back, as from the database. A select that forgets a column the rule needs turns the tests red.
      const only = (r: Row) => (cols && cols !== "*" ? Object.fromEntries(cols.split(",").map((c) => c.trim()).filter((c) => c in r).map((c) => [c, r[c]])) : r);
      return { data: (opts.rowsOf?.[table] ?? []).map(only), error: null, count: 0 };
    };
    const chain: Record<string, unknown> = new Proxy({}, { get: (_t, key: string) => {
      if (key === "then") return (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(answer()).then(ok, no);
      if (key === "maybeSingle" || key === "single") return () => { const a = answer(); return Promise.resolve({ ...a, data: Array.isArray(a.data) ? a.data[0] ?? null : a.data }); };
      if (key === "select") return (c?: string) => { if (verb === "select" && typeof c === "string") cols = c; return chain; };
      if (key === "eq") return (c: string, v: unknown) => { eqs.push([c, v]); return chain; };
      if (key === "gt") return (_c: string, v: string) => { after = v; return chain; };
      if (key === "update" || key === "insert" || key === "upsert" || key === "delete") return (p?: Row) => { verb = key; row = p ?? null; return chain; };
      return () => chain;
    } });
    return chain;
  };
  const db = { from, rpc: (name: string, args: Row) => {
    log.push(`rpc ${name} blocked=${String(args?.p_blocked)}`);
    return opts.start === "no-answer" ? Promise.reject(new Error("socket hang up")) : Promise.resolve({ data: opts.start === "started", error: null });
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
      const f = fake(ghost ? { rowsOf: { location_preferences: [{ location_mode: "off" }] } } : { fail: ["location_preferences"] });
      const original = process.env.INTERNAL_API_SECRET;
      const synthetic = "synthetic-notification-test";
      try {
        process.env.INTERNAL_API_SECRET = synthetic;
        _setTestServiceClient(f.db);
        const result = await new Promise<{ status: number; body: unknown }>((resolve, reject) => {
          let status = 200;
          const req = { method: "POST", url: path, headers: { "x-internal-secret": synthetic },
            body: { userId: USER, senderId: SENDER, eventType: ghost ? "location.nearby_traveler" : "safe_return.missed",
              category: ghost ? "location" : "safe_return", priority: ghost ? "important" : "urgent", title: ghost ? "Location" : "Missed check-in", body: "Open the app" } };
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
  // N34 (owner, 2026-12-22): a sender is hidden by the invisible-mode rule, here "location off". It applies to location
  // notices; a Safe Return notice is held only by an unreadable read (the last test of this block).
  const hidden = { rowsOf: { location_preferences: [{ location_mode: "off" }] } };
  const located = { category: "location", eventType: "location.nearby_traveler", priority: "important", sourceType: null } as Partial<NotificationRow>;

  it("the refusal cannot be stored: thrown, and the claim stays for the next look", async () => {
    const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
    const f = fake({ ...hidden, record: "fails" });
    await assert.rejects(new NotificationRouter(f.db).resumePush(notice(located), CLAIM, { senderId: SENDER }), /could not be recorded/); // the named refusal, not a fault of the stand-in
    assert.deepEqual([f.claim.gone ?? false, f.attempts.length], [false, 0], f.log.join(" | "));
  });

  it("the refusal is stored: the claim ends, and nothing is sent", async () => {
    const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
    const f = fake(hidden);
    await new NotificationRouter(f.db).resumePush(notice(located), CLAIM, { senderId: SENDER });
    assert.deepEqual([f.claim.gone, f.attempts.map((a) => a.status)], [true, ["suppressed"]], f.log.join(" | "));
  });

  it("N34: a Safe Return notice about a hidden sender is not refused, and the unstorable value 'ghost' hides nobody", async () => {
    const { NotificationPrivacyGuard } = await import("../services/notifications/NotificationPrivacyGuard.js");
    const ask = (rows: Row[], category: string) => new NotificationPrivacyGuard(fake({ rowsOf: { location_preferences: rows } }).db)
      .sanitise("t", "b", { recipientId: USER, senderId: SENDER, category, eventType: category === "location" ? "location.nearby_traveler" : "safe_return.missed" });
    assert.equal((await ask([{ location_mode: "off" }], "safe_return")).blocked, false);
    assert.equal((await ask([{ location_mode: "ghost" }], "location")).blocked, false);
    for (const row of [{ location_mode: "off" }, { location_mode: "city", sharing_paused: true }, { location_mode: "city", discovery_visibility: "nobody" }]) {
      const out = await ask([row], "location");
      assert.deepEqual([out.blocked, out.blockReason, out.unreadable ?? false], [true, "ghost_mode", false], JSON.stringify(row));
    }
    assert.equal((await ask([], "location")).blocked, false, "no row is the default, which shares");
  });
});

describe("follow-ups to the review of ec99d466e", () => {
  it("N32: a refusal that was stored with its reply lost counts as stored: the worker's claim ends, and it is written once", async () => {
    const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
    const f = fake({ rowsOf: { location_preferences: [{ location_mode: "off" }] }, record: "stored-reply-lost" });
    await new NotificationRouter(f.db).resumePush(notice({ category: "location", eventType: "location.nearby_traveler", priority: "important", sourceType: null }), CLAIM, { senderId: SENDER });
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

/**
 * A stand-in for everything NotificationRouter.route() reads and writes on the way to a push. Tables answer from
 * `rows` (a function gets the filters as text); the claim q-1 is held unless `claim: "gone"`; the provider is counted.
 */
function world(opts: {
  rows?: Record<string, Row[] | Row | null | ((filters: string) => Row[] | Row | null)>;
  claim?: "held" | "gone"; fail?: Array<"attempt-insert" | "claim-read" | "notice-read" | "claim-insert">;
} = {}) {
  const log: string[] = []; const attempts: Row[] = []; const newClaims: Row[] = []; const seen = { pushes: 0, claimEnded: false };
  const failed = (what: NonNullable<typeof opts.fail>[number]) => opts.fail?.includes(what) === true;
  const no = { data: null, error: { message: "unreadable", code: "XX000" } };
  const from = (table: string) => {
    let verb = "select"; let row: Row | null = null; const filters: string[] = [];
    const answer = (): { data: unknown; error: unknown; count?: number } => {
      const where = filters.join(",");
      log.push(`${verb} ${table} ${where}`);
      if (table === "notification_delivery_attempts" && verb === "insert") {
        if (failed("attempt-insert")) return no;
        attempts.push({ id: `a-${attempts.length + 1}`, ...row }); return { data: [attempts.at(-1)], error: null };
      }
      if (table === "push_retry_queue") {
        if (verb === "insert") { if (failed("claim-insert")) return no; newClaims.push(row ?? {}); return { data: [{ id: `q-new-${newClaims.length}` }], error: null }; }
        if (verb === "delete") { if (where.includes("eq(id:q-1)")) seen.claimEnded = true; return { data: [], error: null }; }
        if (verb === "update") return { data: where.includes("eq(id:q-1)") && opts.claim === "gone" ? [] : [{ id: "q-1" }], error: null };
        if (failed("claim-read")) return no;
        return { data: [], error: null };
      }
      if (table === "notifications" && verb === "select" && where.includes("eq(id:") && failed("notice-read")) return no;
      const r = opts.rows?.[table]; const got = typeof r === "function" ? r(where) : r;
      return { data: got === undefined ? [] : got, error: null, count: 0 };
    };
    const chain: Record<string, unknown> = new Proxy({}, { get: (_t, key: string) => {
      if (key === "then") return (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(answer()).then(ok, bad);
      if (key === "maybeSingle" || key === "single") return () => { const a = answer(); return Promise.resolve({ ...a, data: Array.isArray(a.data) ? a.data[0] ?? null : a.data }); };
      if (key === "update" || key === "insert" || key === "upsert" || key === "delete") return (p?: Row) => { verb = key; row = p ?? null; return chain; };
      return (...args: unknown[]) => { if (key !== "select") filters.push(`${key}(${args.map(String).join(":")})`); return chain; };
    } });
    return chain;
  };
  _setTestFetch((async (_url: unknown, init: { body: string }) => {
    seen.pushes++;
    return { ok: true, status: 200, json: async () => ({ data: (JSON.parse(init.body) as unknown[]).map(() => ({ status: "ok", id: "t-1" })) }) };
  }) as unknown as typeof fetch);
  const db = { from, rpc: () => Promise.resolve({ data: null, error: null }) } as unknown as SupabaseClient;
  return { db, log, attempts, newClaims, seen };
}
const DEVICE = { notification_devices: [{ push_token: "ExponentPushToken[router-stand-in]" }] };
const flags = (compassBlock: boolean) => (where: string): Row => ({ enabled: where.includes("push_notifications_enabled") ? true : compassBlock });
const stored = (id = NOTICE, extra: Row = {}): Row => ({
  id, user_id: USER, actor_id: null, category: "safe_return", event_type: "safe_return.missed", source_type: "safe_return_session", source_id: null,
  priority: "urgent", created_at: new Date().toISOString(), dismissed_at: null, expires_at: null, metadata: {}, ...extra,
});
const routed = async (w: ReturnType<typeof world>, n: NotificationRow, beforeDispatch?: () => Promise<boolean>): Promise<string> => {
  const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
  try { await new NotificationRouter(w.db).route(n, beforeDispatch, CLAIM, true); return ""; }
  catch (err) { return String((err as Error)?.message ?? err); }
  finally { _setTestFetch(null); _setTestRetryAudience(null); }
};

describe("through route(): a decision not to push under a claim must leave its record (N33)", () => {
  const sites: Array<[string, Parameters<typeof world>[0], NotificationRow, RegExp]> = [
    ["the recipient's own setting for the category", { rows: { notification_category_preferences: [{ user_id: USER, category: "safe_return", in_app_enabled: true, push_enabled: false, email_enabled: false, digest_enabled: false }] } },
      notice({ priority: "high" }), /./],
    ["the push switch is off", { rows: { feature_flags: { enabled: false } } }, notice({}), /push_notifications_enabled=false/],
    // As in compassNotificationAttention.test.ts: an undeclared Compass pick goes to the wall, not to a push.
    ["the Attention Engine routes it away from a push", { rows: { ...DEVICE, feature_flags: (where: string): Row | null => where.includes("push_notifications_enabled") ? { enabled: true } : null,
      compass_user_preferences: { compass_enabled: true, exclude_budget_styles: [], muted_topics: [], category_weights: {} } } },
      notice({ priority: "normal", category: "compass", eventType: "compass.live_pick", sourceType: null, metadata: {} } as Partial<NotificationRow>), /^attention:/],
    ["Compass suppresses it", { rows: { ...DEVICE, feature_flags: flags(true) } }, notice({ priority: "normal", category: "social", eventType: "social.follow" }), /./],
  ];
  for (const [name, opts, n, reason] of sites) {
    it(`${name}: stored, the claim ends; not stored, the claim is kept and the dispatch says so`, async () => {
      const ok = world(opts);
      assert.equal(await routed(ok, n), "", ok.log.join(" | "));
      assert.deepEqual([ok.attempts.map((a) => [a.channel, a.status]), ok.seen.claimEnded, ok.seen.pushes], [[["push", "suppressed"]], true, 0], ok.log.join(" | "));
      assert.match(String(ok.attempts[0]!.error_message ?? "-"), name.startsWith("the recipient") ? /.*/ : reason);
      const lost = world({ ...opts, fail: ["attempt-insert"] });
      assert.match(await routed(lost, n), /decision not to push could not be recorded/, lost.log.join(" | "));
      assert.deepEqual([lost.seen.claimEnded, lost.seen.pushes], [false, 0]);
    });
  }
});

describe("through route(): the early claim is lost and its row is gone (N17 rest, N28, N29)", () => {
  const thread = { sourceType: THREAD_SAFETY_SOURCE, sourceId: "00000000-0000-4000-8000-0000000000dd", category: "safety", eventType: "telegraph.safety_alert" } as Partial<NotificationRow>;
  const threadRow = stored(NOTICE, { source_type: THREAD_SAFETY_SOURCE, source_id: thread.sourceId, category: "safety", event_type: "telegraph.safety_alert" });

  it("control: nobody holds the push and the alert stands: one push under a new claim", async () => {
    _setTestRetryAudience(async () => true);
    const w = world({ claim: "gone", rows: { ...DEVICE, feature_flags: flags(false), notifications: stored() } });
    assert.equal(await routed(w, notice({})), "", w.log.join(" | "));
    assert.deepEqual([w.seen.pushes, w.newClaims.length], [1, 1], w.log.join(" | "));
  });

  it("N17 rest: the recipient has left the conversation: no push, and the reason is recorded (N29)", async () => {
    _setTestRetryAudience(async () => true);
    const w = world({ claim: "gone", rows: { ...DEVICE, feature_flags: flags(false), notifications: threadRow, message_thread_members: [] } });
    assert.equal(await routed(w, notice(thread)), "", w.log.join(" | "));
    assert.deepEqual([w.seen.pushes, w.newClaims.length, w.attempts.map((a) => [a.status, a.error_message])], [0, 0, [["suppressed", LEFT_CONVERSATION]]], w.log.join(" | "));
    // Still a member: the same notice is pushed.
    _setTestRetryAudience(async () => true);
    const member = world({ claim: "gone", rows: { ...DEVICE, feature_flags: flags(false), notifications: threadRow, message_thread_members: [{ user_id: USER, archived_at: null }] } });
    assert.equal(await routed(member, notice(thread)), "", member.log.join(" | "));
    assert.equal(member.seen.pushes, 1, member.log.join(" | "));
  });

  it("N17 rest: the recipient may no longer get it: no push", async () => {
    _setTestRetryAudience(async () => false);
    const w = world({ claim: "gone", rows: { ...DEVICE, feature_flags: flags(false), notifications: stored() } });
    assert.equal(await routed(w, notice({})), "", w.log.join(" | "));
    assert.deepEqual([w.seen.pushes, w.attempts.map((a) => a.status)], [0, ["suppressed"]]);
  });

  it("N29: the notice is gone: one suppressed attempt and no push; a failed insert changes nothing else", async () => {
    const w = world({ claim: "gone", rows: { ...DEVICE, feature_flags: flags(false), notifications: null } });
    assert.equal(await routed(w, notice({})), "", w.log.join(" | "));
    assert.deepEqual([w.seen.pushes, w.newClaims.length, w.seen.claimEnded, w.attempts.map((a) => [a.channel, a.status])], [0, 0, false, [["push", "suppressed"]]], w.log.join(" | "));
    const unstored = world({ claim: "gone", fail: ["attempt-insert"], rows: { ...DEVICE, feature_flags: flags(false), notifications: null } });
    assert.equal(await routed(unstored, notice({})), "", "no error: the row and the notice are gone, nothing is left to keep");
    assert.deepEqual([unstored.seen.pushes, unstored.newClaims.length, unstored.seen.claimEnded], [0, 0, false]);
  });

  for (const [what, failing, message] of [["the lost claim", "claim-read", /lost safety push claim could not be read/], ["the notice", "notice-read", /notice of a lost safety push claim could not be read/]] as const) {
    it(`N28: ${what} cannot be read: one new early claim, no push, and the error as before; also when the new claim cannot be stored`, async () => {
      _setTestRetryAudience(async () => true);
      const w = world({ claim: "gone", fail: [failing], rows: { ...DEVICE, feature_flags: flags(false), notifications: stored() } });
      assert.match(await routed(w, notice({})), message, w.log.join(" | "));
      assert.deepEqual([w.seen.pushes, w.newClaims.length, w.seen.claimEnded], [0, 1, false], w.log.join(" | "));
      const fresh = w.newClaims[0] as { status?: string; payload?: { early?: boolean; data?: { notificationId?: string } }; notification_id?: string };
      assert.deepEqual([fresh.status, fresh.payload?.early, fresh.notification_id], ["processing", true, NOTICE]);
      _setTestRetryAudience(async () => true);
      const none = world({ claim: "gone", fail: [failing, "claim-insert"], rows: { ...DEVICE, feature_flags: flags(false), notifications: stored() } });
      assert.match(await routed(none, notice({})), message);
      assert.deepEqual([none.seen.pushes, none.newClaims.length], [0, 0]);
    });
  }
});

describe("corrections after the review of bbb94fcaa (N38, N39, N43)", () => {
  it("N38: after a lost claim the account state is asked only where the first dispatch asked it", async () => {
    const asked: Array<boolean | undefined> = [];
    const audience = async (_db: unknown, _n: unknown, parts: { account: boolean }) => { asked.push(parts.account); return true; };
    const rows = { ...DEVICE, feature_flags: flags(false), notifications: stored() };
    _setTestRetryAudience(audience);
    const direct = world({ claim: "gone", rows });
    assert.equal(await routed(direct, notice({})), "", direct.log.join(" | "));
    _setTestRetryAudience(audience);
    const checked = world({ claim: "gone", rows });
    assert.equal(await routed(checked, notice({}), async () => true), "", checked.log.join(" | "));
    assert.deepEqual([asked, direct.seen.pushes, checked.seen.pushes], [[false, true], 1, 1]);
  });

  it("N39: a decision not to push that is stored with its reply lost: one record, the claim ends and the started handoff is removed", async () => {
    // feature_flags answers nothing: the push switch reads as off, and the decision is recorded.
    const f = fake({ record: "stored-reply-lost", start: "started" });
    await dispatchStoredNotice(f.db, notice({}), {}, () => false, CLAIM);
    assert.deepEqual([f.attempts.filter((a) => a.channel === "push").map((a) => a.status), f.claim.gone, f.log.includes("delete notification_dispatch_pending")],
      [["suppressed"], true, true], f.log.join(" | "));
    // N40: an insert that fails once is made once more.
    const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
    let inserts = 0; const once = world({ rows: { feature_flags: { enabled: false } } });
    const real = once.db.from.bind(once.db);
    (once.db as unknown as { from: unknown }).from = (table: string) => {
      const chain = real(table) as unknown as Record<string, (...a: unknown[]) => unknown>;
      if (table !== "notification_delivery_attempts") return chain;
      return new Proxy(chain, { get: (t, key: string) => key === "insert" && ++inserts === 1
        ? () => ({ select: () => ({ single: () => Promise.resolve({ data: null, error: { message: "connection reset" } }) }) }) : t[key] });
    };
    await new NotificationRouter(once.db).route(notice({}), undefined, CLAIM, true);
    _setTestFetch(null);
    assert.deepEqual([inserts, once.attempts.length, once.seen.claimEnded], [2, 1, true], once.log.join(" | "));
  });

  it("N43: resumePush asks the audience with the handoff's context: a blocked sender who is not the actor, a restricted account, unreadable blocks", async () => {
    const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
    const active = [{ account_status: "active", user_account_states: [] }];
    const refusals = (f: ReturnType<typeof fake>) => f.attempts.filter((a) => a.error_message === REFUSED_AUDIENCE).length;
    const n = notice({ actorId: null });
    const blocked = fake({ rowsOf: { profiles: active, blocks: [{ blocked_id: SENDER, blocker_id: USER }] } });
    await new NotificationRouter(blocked.db).resumePush(n, CLAIM, { senderId: SENDER });
    assert.deepEqual([refusals(blocked), blocked.claim.gone], [1, true], blocked.log.join(" | "));
    // The same block without the context is not seen: the sender is not the notice's actor.
    const noContext = fake({ rowsOf: { profiles: active, blocks: [{ blocked_id: SENDER, blocker_id: USER }] } });
    await new NotificationRouter(noContext.db).resumePush(n, CLAIM, {}).catch(() => {});
    assert.equal(refusals(noContext), 0, noContext.log.join(" | "));
    const restricted = fake({ rowsOf: { profiles: [{ account_status: "suspended", user_account_states: [] }] } });
    await new NotificationRouter(restricted.db).resumePush(n, CLAIM, { senderId: SENDER });
    assert.deepEqual([refusals(restricted), restricted.claim.gone], [1, true], restricted.log.join(" | "));
    const unread = fake({ fail: ["blocks"], rowsOf: { profiles: active } });
    await assert.rejects(new NotificationRouter(unread.db).resumePush(n, CLAIM, { senderId: SENDER }), /audience could not be read/);
    assert.deepEqual([unread.attempts.length, unread.claim.gone ?? false], [0, false], unread.log.join(" | "));
  });
});

describe("D38-1 through route(): a phone whose sign-in has ended is not sent to (owner decision of 2026-12-22)", () => {
  const PHONE = "ExponentPushToken[signed-out-phone]"; const TABLET = "ExponentPushToken[tablet]";
  const S_PHONE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; const S_TABLET = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const at = "2026-12-22T10:00:00.000Z";
  const send = async (ended: string[], fn: "there" | "missing" = "there", what: Partial<NotificationRow> = {}, registered = true) => {
    const { _resetPushSessionGate } = await import("../lib/pushSessionGate.js");
    _resetPushSessionGate();
    const devices = (where: string): Row[] => !registered ? [] : where.includes("auth_session_id")
      ? [{ id: "d1", user_id: USER, push_token: PHONE, last_used_at: at, auth_session_id: S_PHONE, auth_session_at: at },
         { id: "d2", user_id: USER, push_token: TABLET, last_used_at: at, auth_session_id: S_TABLET, auth_session_at: at }]
      : [{ push_token: PHONE }, { push_token: TABLET }];
    // The profile's copy is the signed-out phone's address, as it is when that phone registered last.
    const w = world({ claim: "gone", rows: { notification_devices: devices, profiles: { expo_push_token: registered ? PHONE : null }, feature_flags: flags(false), notifications: stored() } });
    (w.db as unknown as { rpc: unknown }).rpc = async (name: string, args: { p_session_ids: string[] }) => name !== "auth_sessions_ended" ? { data: null, error: null }
      : fn === "missing" ? { data: null, error: { code: "PGRST202", message: "Could not find the function public.auth_sessions_ended" } }
      : { data: args.p_session_ids.filter((sid) => ended.includes(sid)), error: null };
    const sentTo: string[] = [];
    _setTestFetch((async (_url: unknown, init: { body: string }) => {
      const messages = JSON.parse(init.body) as Array<{ to: string }>;
      sentTo.push(...messages.map((m) => m.to));
      return { ok: true, status: 200, json: async () => ({ data: messages.map(() => ({ status: "ok", id: "t-1" })) }) };
    }) as unknown as typeof fetch);
    _setTestRetryAudience(async () => true);
    const error = await routed(w, notice(what));
    _resetPushSessionGate();
    return { error, sentTo: sentTo.sort(), log: w.log, attempts: w.attempts, queued: w.newClaims };
  };

  it("only the tablet receives the push, also not through the profile's copy, and no registration is removed", async () => {
    const out = await send([S_PHONE]);
    assert.deepEqual([out.error, out.sentTo], ["", [TABLET]], out.log.join(" | "));
    assert.equal(out.log.some((l) => l.startsWith("delete notification_devices")), false, out.log.join(" | "));
  });

  it("the control: with both sessions alive both receive it, and without the function in the database nothing changes", async () => {
    assert.deepEqual((await send([])).sentTo, [PHONE, TABLET].sort());
    const old = await send([S_PHONE], "missing");
    assert.deepEqual([old.sentTo, old.log.some((l) => l.startsWith("delete notification_devices"))], [[PHONE, TABLET].sort(), false]);
  });

  it("both sessions ended: nothing is sent", async () => {
    const out = await send([S_PHONE, S_TABLET]);
    assert.deepEqual(out.sentTo, [], out.log.join(" | "));
  });

  it("N47, the reproduction: a help alert whose only phones have ended sessions is queued with its own reason, not recorded as lost", async () => {
    const out = await send([S_PHONE, S_TABLET]);
    assert.deepEqual([out.error, out.sentTo], ["", []], out.log.join(" | "));
    // Review N62: the record carries the interim text, so a dispatch that dies before the queue row leaves no "outcome" behind.
    assert.deepEqual(out.attempts.map((a) => [a.status, a.error_message]), [["failed", "push_address_session_ended; queued for retry"]]);
    assert.equal(pushAttemptIsInterim(out.attempts[0]!.status, out.attempts[0]!.error_message), true);
    assert.deepEqual(out.queued.map((q) => q.last_error), ["push_address_session_ended"]);
  });

  it("N62, joined on one claim: the dispatch dies between its record and its queue row, the phone registers again, and the alert is sent once", async () => {
    const { _resetPushSessionGate } = await import("../lib/pushSessionGate.js");
    const { NotificationRouter } = await import("../services/notifications/NotificationRouter.js");
    _resetPushSessionGate();
    let ended = [S_PHONE]; const fail: Array<"claim-insert"> = ["claim-insert"];
    const devices = (where: string): Row[] => where.includes("auth_session_id") ? [{ id: "d1", user_id: USER, push_token: PHONE, last_used_at: at, auth_session_id: S_PHONE, auth_session_at: at }] : [{ push_token: PHONE }];
    const w = world({ claim: "held", fail, rows: { notification_devices: devices, profiles: { expo_push_token: PHONE }, feature_flags: flags(false), notifications: stored() } });
    (w.db as unknown as { rpc: unknown }).rpc = async (name: string, args: { p_session_ids: string[] }) => name !== "auth_sessions_ended" ? { data: null, error: null } : { data: args.p_session_ids.filter((sid) => ended.includes(sid)), error: null };
    const sentTo: string[] = [];
    // The provider stand-in is set before EACH step: routed() takes it away when it returns, and without one the real provider would be asked.
    const counted = () => { _setTestFetch((async (_url: unknown, init: { body: string }) => {
      const messages = JSON.parse(init.body) as Array<{ to: string }>; sentTo.push(...messages.map((m) => m.to));
      return { ok: true, status: 200, json: async () => ({ data: messages.map(() => ({ status: "ok", id: "t-1" })) }) };
    }) as unknown as typeof fetch); _setTestRetryAudience(async () => true); };
    try {
      // 1. The first dispatch: every address has an ended sign-in. It records the deferral, and its queue row is never stored.
      counted();
      const first = await routed(w, notice({}));
      assert.equal(first, "Push retry enqueue unconfirmed");
      assert.deepEqual([w.attempts.map((a) => [a.status, a.error_message]), w.seen.claimEnded, w.newClaims.length, sentTo],
        [[["failed", "push_address_session_ended; queued for retry"]], false, 0, []], w.log.join(" | "));
      // The worker's rule for that record: not an outcome, so the claim is carried out and does not give way to it.
      assert.equal(pushAttemptIsInterim(w.attempts[0]!.status, w.attempts[0]!.error_message), true);
      // 2. The phone signs in and registers again; the worker carries the same claim out (resumePush is what it calls).
      ended = []; fail.length = 0; _resetPushSessionGate();
      counted();
      await new NotificationRouter(w.db).resumePush(notice({}), CLAIM, null);
      assert.deepEqual([sentTo, w.attempts.at(-1)!.status, w.seen.claimEnded], [[PHONE], "sent", true], w.log.join(" | "));
    } finally { _setTestFetch(null); _setTestRetryAudience(null); _resetPushSessionGate(); }
  });

  it("N47, the controls: an ordinary notice in the same state ends as 'no push tokens', and a person with no phone at all is still a lost alert", async () => {
    const ordinary = await send([S_PHONE, S_TABLET], "there", { category: "trips", eventType: "trip.updated", priority: "normal", sourceType: null });
    assert.deepEqual([ordinary.attempts.map((a) => [a.status, a.error_message]), ordinary.queued.length], [[["suppressed", "no push tokens"]], 0]);
    const nobody = await send([], "there", {}, false);
    assert.deepEqual([nobody.attempts.map((a) => [a.status, a.error_message]), nobody.queued.length], [[["suppressed", "no push tokens"]], 0]);
  });
});

describe("N34: a sender is hidden by a block in either direction and by the privacy rule, and by nothing called ghost", () => {
  const blocksDb = (rows: Array<{ blocker_id: string; blocked_id: string }>) => ({
    from: (table: string) => {
      const tests: Array<(r: Row) => boolean> = [];
      const q: Record<string, unknown> = {
        select: () => q, eq: (c: string, v: unknown) => { tests.push((r) => r[c] === v); return q; }, in: (c: string, v: unknown[]) => { tests.push((r) => v.includes(r[c])); return q; },
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: table === "blocks" ? rows.filter((r) => tests.every((t) => t(r))) : [], error: null }).then(ok),
      };
      return q;
    },
  }) as unknown as SupabaseClient;

  it("the audience check refuses when the recipient blocked the sender, when the sender blocked the recipient, and allows with no block", async () => {
    const { noticeAudienceAllowed } = await import("../services/notifications/noticeAudience.js");
    const ask = (rows: Array<{ blocker_id: string; blocked_id: string }>) =>
      noticeAudienceAllowed(blocksDb(rows), { userId: USER, actorId: null, category: "location", sourceType: null, sourceId: null }, { senderId: SENDER }, { account: false });
    assert.equal(await ask([{ blocker_id: USER, blocked_id: SENDER }]), false);
    assert.equal(await ask([{ blocker_id: SENDER, blocked_id: USER }]), false);
    assert.equal(await ask([{ blocker_id: SENDER, blocked_id: "someone-else" }]), true);
    assert.equal(await ask([]), true);
  });

  it("the privacy rule is about the sender only: a recipient who is hidden still receives, and the guard's source names no ghost value", async () => {
    const { NotificationPrivacyGuard } = await import("../services/notifications/NotificationPrivacyGuard.js");
    // No senderId: the recipient's own location setting is never asked.
    const f = fake({ rowsOf: { location_preferences: [{ location_mode: "off" }] } });
    const out = await new NotificationPrivacyGuard(f.db).sanitise("t", "b", { recipientId: USER, category: "location", eventType: "location.arrived_destination" });
    assert.deepEqual([out.blocked, f.log.includes("select location_preferences")], [false, false]);
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../services/notifications/NotificationPrivacyGuard.ts", import.meta.url), "utf8");
    assert.equal(/===\s*['"]ghost['"]|['"]ghost['"]\s*[:?)]/.test(source), false, "no condition compares with, or answers, a ghost value");
  });
});

describe("N50: only a presence notice about a hidden sender is held; a share the sender started is not", () => {
  const hiddenBy: Row[] = [{ location_mode: "off" }, { location_mode: "precise", sharing_paused: true }, { location_mode: "precise", discovery_visibility: "nobody" }];
  const ask = async (prefs: Row, eventType: string, fail = false) => {
    const { NotificationPrivacyGuard } = await import("../services/notifications/NotificationPrivacyGuard.js");
    const f = fake({ rowsOf: { location_preferences: [prefs] }, ...(fail ? { fail: ["location_preferences"] } : {}) });
    return (await new NotificationPrivacyGuard(f.db).sanitise("t", "b", { recipientId: USER, senderId: SENDER, category: "location", eventType })).blocked;
  };

  it("the reproduction: a Safe Return live share to a chosen contact goes out with each of the three settings", async () => {
    for (const prefs of hiddenBy) assert.equal(await ask(prefs, "location.live_share_started"), false, JSON.stringify(prefs));
  });

  it("a nearby-traveller notice is held with each of the three settings, and goes out for a visible sender", async () => {
    for (const prefs of hiddenBy) assert.equal(await ask(prefs, "location.nearby_traveler"), true, JSON.stringify(prefs));
    assert.equal(await ask({ location_mode: "precise", sharing_paused: false, discovery_visibility: "everyone" }, "location.nearby_traveler"), false);
  });

  it("a location sent in a chat is not held (owner's decision N51, 2026-12-22)", async () => {
    assert.equal(await ask(hiddenBy[0]!, "telegraph.location"), false);
  });

  it("an unreadable setting holds every location notice that names a sender, as it did before", async () => {
    for (const eventType of ["location.nearby_traveler", "location.live_share_started"]) assert.equal(await ask({}, eventType, true), true, eventType);
  });
});

// Review N68 (2026-12-23): a test that set no stand-in, or whose helper took it away (routed() above does), must not
// reach the real provider. One probe did; see the incident in the README.
describe("N68: a push in a test run without a provider stand-in asks nobody", () => {
  it("the send throws and names the missing stand-in; the real fetch is not called", async () => {
    _setTestFetch(null);
    const real = globalThis.fetch; let asked = 0;
    globalThis.fetch = (async () => { asked++; throw new Error("the real network was asked"); }) as typeof fetch;
    try {
      await assert.rejects(sendPushNotification(["ExponentPushToken[no-stand-in]"], { title: "t", body: "b" }), { message: NO_PROVIDER_STAND_IN });
      assert.equal(asked, 0, "the real fetch must not be called under test");
      // An address the provider would never be asked for is still answered without anyone being asked.
      assert.equal((await sendPushNotification(["not-an-address"], { title: "t", body: "b" })).sent, 0);
    } finally { globalThis.fetch = real; }
  });
  it("a stand-in handed in for one call is still used", async () => {
    let asked = 0;
    const standIn = (async (_u: unknown, init: { body: string }) => { asked++; return { ok: true, status: 200, headers: new Headers(), json: async () => ({ data: (JSON.parse(init.body) as unknown[]).map(() => ({ status: "ok", id: "t" })) }) }; }) as unknown as typeof fetch;
    const one = await sendPushNotification(["ExponentPushToken[with-stand-in]"], { title: "t", body: "b" }, { fetchImpl: standIn });
    assert.deepEqual([one.sent, asked], [1, 1]);
  });
});
