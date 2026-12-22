/**
 * Review of 7d0ab60e4, through dispatchStoredNotice itself (N19 asks for tests that do not call the helpers directly):
 *   N16  a known refusal is written on the claim BEFORE the start call, and a claim that cannot be written starts nothing;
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

/** Every read answers empty unless the table is listed in `fail`; writes to the claim are applied; all calls are logged in order. */
function fake(opts: { fail?: string[]; claimWrite?: "refused" } = {}) {
  const log: string[] = [];
  const claim: Row = { id: CLAIM.id, claim_nonce: CLAIM.nonce, status: "processing", user_id: USER, notification_id: NOTICE, payload: { early: "true" } };
  const from = (table: string) => {
    let verb = "select"; let patch: Row | null = null;
    const answer = () => {
      log.push(`${verb} ${table}`);
      if (opts.fail?.includes(table)) return { data: null, error: { message: "unreadable", code: "XX000" } };
      if (table === "push_retry_queue" && verb === "update") {
        if (opts.claimWrite === "refused" || claim.status !== "processing") return { data: [], error: null };
        Object.assign(claim, patch); return { data: [{ id: claim.id }], error: null };
      }
      return { data: [], error: null, count: 0 };
    };
    const chain: Record<string, unknown> = new Proxy({}, { get: (_t, key: string) => {
      if (key === "then") return (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve(answer()).then(ok, no);
      if (key === "maybeSingle" || key === "single") return () => { const a = answer(); return Promise.resolve({ ...a, data: Array.isArray(a.data) ? a.data[0] ?? null : a.data }); };
      if (key === "update" || key === "insert" || key === "upsert" || key === "delete") return (p?: Row) => { verb = key; patch = p ?? null; return chain; };
      return () => chain;
    } });
    return chain;
  };
  const db = { from, rpc: (name: string, args: Row) => { log.push(`rpc ${name} blocked=${String(args?.p_blocked)}`); return Promise.resolve({ data: false, error: null }); } } as unknown as SupabaseClient;
  return { db, log, claim };
}

const notice = (extra: Partial<NotificationRow>): NotificationRow => ({
  id: NOTICE, userId: USER, category: "safe_return", eventType: "safe_return.missed", priority: "urgent", title: "Missed check-in", body: "Open the app",
  actorId: null, sourceType: "safe_return_session", sourceId: null, actionUrl: null, createdAt: new Date().toISOString(), ...extra,
} as unknown as NotificationRow);

describe("a refusal known at dispatch (N16), through dispatchStoredNotice", () => {
  // A trip notice with no trip is refused by the audience check before it reads anything.
  const refused = notice({ sourceType: "trips", sourceId: null });

  it("keeps a known audience refusal final when Ghost Mode cannot be read", async () => {
    const f = fake({ fail: ["location_preferences"] });
    await dispatchStoredNotice(f.db, refused, { senderId: SENDER }, () => false, CLAIM);
    assert.deepEqual([f.claim.status, f.claim.last_error], ["failed", REFUSED_AUDIENCE]);
    assert.ok(f.log.includes("rpc notification_dispatch_start blocked=true"));
  });

  it("writes the refusal on the claim first, then calls the start, then records it; the claim cannot be carried out any more", async () => {
    const f = fake();
    await dispatchStoredNotice(f.db, refused, {}, () => false, CLAIM);
    assert.deepEqual([f.claim.status, f.claim.last_error], ["failed", REFUSED_AUDIENCE]);
    const write = f.log.indexOf("update push_retry_queue"), start = f.log.findIndex((l) => l.startsWith("rpc notification_dispatch_start"));
    assert.ok(write >= 0 && start > write, `the claim is written before the start call: ${f.log.join(" | ")}`);
    assert.equal(f.log[start], "rpc notification_dispatch_start blocked=true");
    assert.ok(f.log.indexOf("insert notification_delivery_attempts", start) > start, `the refusal is recorded after it: ${f.log.join(" | ")}`);
  });

  it("the record cannot be stored: the claim is already ended, so no worker sends without the checks", async () => {
    const f = fake({ fail: ["notification_delivery_attempts"] });
    await dispatchStoredNotice(f.db, refused, {}, () => false, CLAIM).catch(() => {});
    assert.deepEqual([f.claim.status, f.claim.last_error], ["failed", REFUSED_AUDIENCE]);
  });

  it("the claim cannot be written: nothing is started, and the handoff is not touched", async () => {
    const f = fake({ claimWrite: "refused" });
    await dispatchStoredNotice(f.db, refused, {}, () => false, CLAIM); // "not started" is logged, not thrown, by this entry
    assert.equal(f.log.some((l) => l.startsWith("rpc ")), false, f.log.join(" | "));
    assert.equal(f.claim.status, "processing");
  });
});

describe("an unreadable Ghost Mode setting (N20), through dispatchStoredNotice", () => {
  it("is not a refusal: nothing is started, the claim stays as it was, and nothing is recorded", async () => {
    const f = fake({ fail: ["location_preferences"] });
    await dispatchStoredNotice(f.db, notice({}), { senderId: SENDER }, () => false, CLAIM);
    assert.ok(f.log.includes("select location_preferences"));
    assert.equal(f.log.some((l) => l.startsWith("rpc ") || l === "update push_retry_queue" || l.startsWith("insert ")), false, f.log.join(" | "));
    assert.equal(f.claim.status, "processing");
    // The control: with the setting readable the same dispatch reaches its start call, as allowed. So it was the setting.
    const readable = fake();
    await dispatchStoredNotice(readable.db, notice({}), { senderId: SENDER }, () => false, CLAIM);
    assert.ok(readable.log.includes("rpc notification_dispatch_start blocked=false"), readable.log.join(" | "));
  });
});
