/**
 * A LIVE LOCATION SHARE THAT COULD NOT BE EXPIRED MUST NOT LOOK LIKE A QUIET TICK.
 *
 * `expireShare` is a LOSSY PROJECTION of `expireShareSettled` — its own header in
 * SafeReturnLiveShareService says so. It collapses two outcomes into one `null`:
 *
 *   no_match     the filter matched no row — already closed, or swept by someone
 *                else. Entirely normal.
 *   unavailable  the UPDATE did not complete. The share's state is UNKNOWN, and
 *                it is a live location share the person has already stopped
 *                agreeing to.
 *
 * `processExpiredLiveShares` discarded that `null`, so a sweep that failed for
 * EVERY share was indistinguishable from a sweep with nothing to do: both logged
 * nothing, both returned, and the tick reported success. The failure could only
 * be inferred afterwards, from a share that outlived its window.
 *
 * This is the same shape the Layover lane found one directory over in
 * `expireShare` itself, where `if (error || !data) return null` conflated
 * PGRST116 with a failed statement. Fixing the service and leaving the only
 * caller discarding the result would have moved the silence rather than removed
 * it.
 *
 * WHAT WOULD TURN THIS RED: go back to `expireShareSettled(...).catch(() => {})`
 * or to `expireShare`, or stop distinguishing `unavailable` from `no_match`, and
 * the first case fails. Make the sweep log at ERROR unconditionally and the
 * second fails.
 *
 * Run:
 *   SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *     node --import tsx/esm --test src/test/safeReturnExpirySweepVisibility.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { processExpiredLiveShares, publishSafeReturnStarts } from "../lib/safeReturnScheduler.js";

/** One fake client: the stale-share read, then N update()s with a stated fate. */
function clientWith(staleIds: string[], updateFate: "ok" | "fail"): any {
  return {
    from(table: string) {
      // The service writes a `live_share_expired` event after a successful
      // expiry. Accepting it here is not scope creep: refusing it would make the
      // "ok" case fail for a reason that has nothing to do with what is asserted.
      if (table === "safe_return_events") return { insert: async () => ({ error: null }) } as any;
      if (table !== "safe_return_live_shares") throw new Error(`unexpected table ${table}`);
      const updateChain: any = {
        eq: () => updateChain,
        // `.lt("expires_at", …)` is in the real chain and was missing from the
        // first version of this fake. Its absence made the clean-sweep case
        // report `unavailable: 1` — the fake's shape, not the code's behaviour.
        lt: () => updateChain,
        select: () => updateChain,
        single: async () =>
          updateFate === "ok"
            ? { data: { id: staleIds[0], status: "expired" }, error: null }
            : { data: null, error: { code: "57014", message: "statement timeout" } },
        maybeSingle: async () =>
          updateFate === "ok"
            ? { data: { id: staleIds[0], status: "expired" }, error: null }
            : { data: null, error: { code: "57014", message: "statement timeout" } },
      };
      const readChain: any = {
        select: () => readChain,
        eq: () => readChain,
        not: () => readChain,
        lt: () => readChain,
        limit: async () => ({ data: staleIds.map((id) => ({ id })), error: null }),
        update: () => updateChain,
      };
      return readChain;
    },
  };
}

describe("the expiry sweep reports a share it could not expire", () => {
  it("an UPDATE that does not complete is COUNTED, not discarded", async () => {
    const r = await processExpiredLiveShares(clientWith(["share-a", "share-b"], "fail"));
    assert.equal(r.swept, true);
    assert.equal(r.unavailable, 2, "both shares are unaccounted for and the summary must say so");
    assert.equal(r.ok, 0);
    assert.equal(r.noMatch, 0, "a failed statement is NOT a matched-nothing update");
  });

  it("a clean sweep reports ok and zero unavailable — the alarm has to mean something", async () => {
    const r = await processExpiredLiveShares(clientWith(["share-a"], "ok"));
    assert.equal(r.swept, true);
    assert.equal(r.unavailable, 0);
    assert.equal(r.ok, 1);
  });

  it("nothing stale is a swept tick with nothing to do, not a failure", async () => {
    const r = await processExpiredLiveShares(clientWith([], "ok"));
    assert.deepEqual(r, { swept: true, ok: 0, noMatch: 0, unavailable: 0 });
  });

  // NOT TESTED, and the reason is worth writing down rather than leaving as a
  // gap: the seam is `client ?? getServiceClient()`, so passing null falls
  // through to the real factory and the `no_client` branch is unreachable from
  // outside. Reaching it would mean changing the seam to distinguish "no
  // argument" from "explicitly nothing" — contorting production so a test can
  // enter a branch. The branch is two lines and returns a constant; it does not
  // earn that.
});

describe("recovering committed Safe Return start events", () => {
  it("reports only publication counts and distinguishes failure from an empty batch", async () => {
    const client = (data: unknown, error?: unknown) => ({
      async rpc(name: string) {
        assert.equal(name, "publish_safe_return_starts");
        return { data, error };
      },
    }) as any;
    for (const batch of [{ published: 0, failed: 0 }, { published: 49, failed: 1 }]) {
      assert.deepEqual(await publishSafeReturnStarts(client({ ...batch, unexpected: "ignored" })), batch);
    }
    for (const reply of [null, {}, { published: -1, failed: 1 }, { published: 50, failed: 1 },
      { published: "2", failed: 0 }, { published: 1, failed: 0.5 }]) {
      assert.equal(await publishSafeReturnStarts(client(reply)), null);
    }
    assert.equal(await publishSafeReturnStarts(client({ published: 0, failed: 0 }, { code: "57014" })), null);
    const lost = { rpc: async () => { throw new Error("response lost"); } };
    assert.equal(await publishSafeReturnStarts(lost as any), null);
  });
});

import { resumeMissedAlerts } from "../services/safeReturn/MissedAlertRecovery.js";
import { NotificationService } from "../services/notifications/NotificationService.js";

describe("recovering committed missed check-ins", () => {
  const now = Date.parse("2026-12-21T12:00:00Z");
  type Row = Record<string, any>;
  function fixture() {
    const stamp = new Date(now).toISOString();
    const jobs: Row[] = [{ session_id: "session", audience: "traveller", missed_at: stamp, attempt: 0, retry_at: stamp }];
    const sessions: Row[] = [{ id: "session", user_id: "owner", status: "missed", last_prompt_at: stamp }];
    const notices: Row[] = [];
    const tables: Record<string, Row[]> = { safe_return_pending_alerts: jobs, safe_return_sessions: sessions, notifications: notices };
    const db = { from(name: string) {
      const rows = tables[name];
      const matches: ((r:Row)=>boolean)[] = [];
      let patch: Row | undefined, remove = false;
      function run() {
        const found = rows.filter(r=>matches.every(f=>f(r)));
        if (patch) for (const row of found) Object.assign(row, patch);
        if (remove) for (const row of found) rows.splice(rows.indexOf(row),1);
        return found.map(r=>({...r}));
      }
      const q = {
        select: () => q, order: () => q, limit: () => q,
        eq(k:string,v:unknown) { matches.push(r=>r[k]===v); return q; },
        lte(k:string,v:string) { matches.push(r=>r[k]<=v); return q; },
        update(v:Row) { patch=v; return q; },
        delete() { remove=true; return q; },
        async maybeSingle() { return {data:run()[0]??null,error:null}; },
        then(resolve:(v:unknown)=>void) { resolve({data:run(),error:null}); },
      };
      return q;
    }};
    return { jobs, sessions, notices, db: db as never };
  }

  it("retries an unconfirmed write after the lease and recognizes a stored notice despite a lost reply", async t => {
    const {db,jobs,notices} = fixture();
    const ids: string[] = [];
    t.mock.method(NotificationService.prototype, "create", async (input: Row) => {
      ids.push(input.idempotentId);
      if (ids.length === 2) notices.push({ id: input.idempotentId, user_id: input.userId, source_id: input.sourceId,
        source_type: input.sourceType, event_type: input.eventType });
      return null;
    });
    await Promise.all([resumeMissedAlerts(db,true,now),resumeMissedAlerts(db,true,now)]);
    assert.equal(ids.length,1);
    assert.ok(ids[0]);
    assert.equal(jobs.length,1);
    await resumeMissedAlerts(db,true,now+59999);
    assert.equal(ids.length,1);
    await resumeMissedAlerts(db,true,now+60000);
    assert.deepEqual(ids,[ids[0],ids[0]]);
    assert.equal(notices.length,1);
    assert.equal(jobs.length,0);
  });

  it("does not send when the timer closed or a later miss replaced it", async t => {
    const create = t.mock.method(NotificationService.prototype,"create",async()=>null);
    for (const patch of [{status:"safe"},{status:"cancelled"},{status:"active"},{last_prompt_at:new Date(now+1).toISOString()}]) {
      const {db,sessions} = fixture();
      Object.assign(sessions[0],patch);
      await resumeMissedAlerts(db,true,now);
    }
    assert.equal(create.mock.callCount(),0);
  });

  it("separates a new miss of the same timer from the previous alert", async t => {
    const {db,jobs,sessions} = fixture();
    const ids:string[] = [];
    t.mock.method(NotificationService.prototype,"create",async (input:Row)=>{ids.push(input.idempotentId);return null;});
    await resumeMissedAlerts(db,true,now);
    jobs[0].missed_at = sessions[0].last_prompt_at = new Date(now+60000).toISOString();
    await resumeMissedAlerts(db,true,now+60000);
    assert.equal(new Set(ids).size,2);
  });
});
