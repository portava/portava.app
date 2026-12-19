/**
 * THE 90-DAY VERIFICATION PURGE, AND THE ROWS IT MUST NEVER TOUCH.
 *
 * verified-foundation-plan.md V-7: "Retention job: purge failed/expired
 * verification rows older than 90 days." There was no such job: nothing in the
 * repository read `identity_verifications` with a date bound, and `expires_at`
 * was written and never acted on.
 *
 * ── THE DANGEROUS DIRECTION ─────────────────────────────────────────────────
 * A retention job is one filter away from revoking every verification on the
 * platform. `verified` rows are not stale data — they are the standing evidence
 * that a government-ID check happened, and `lib/travelerVerification.ts` plus
 * `routes/rentABuddyRollout.ts` gate in-person introductions on the state they
 * produced. A purge written as "delete anything not pending" or "delete
 * anything older than 90 days" would silently un-verify the whole user base on
 * a timer, and it would look like it was working.
 *
 * So the status filter is asserted POSITIVELY here, as a set, rather than by
 * checking that one survivor survived. A negative filter would also sweep in
 * any status added later, including one that means verified.
 *
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
 *      node --import tsx/esm --test src/test/verificationRetention.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  purgeExpiredVerificationRecords,
  PURGEABLE_STATUSES,
  VERIFICATION_RETENTION_DAYS,
} from "../services/identityVerification/retention.js";
import { runTrustMaintenance } from "../lib/trustMaintenanceScheduler.js";

const NOW = Date.parse("2026-09-13T00:00:00.000Z");

interface Call { table: string; op: string; filters: Array<[string, string, unknown]> }

function client(opts: { deleted?: any[]; error?: string; flagOn?: boolean; real?: any[]; shared?: boolean; changed?: boolean } = {}) {
  const calls: Call[] = [];
  function builder(table: string) {
    const filters: Array<[string, string, unknown]> = [];
    let op = "select";
    const q: any = {
      select: () => { if (op === "select") calls.push({ table, op, filters }); return q; },
      delete: () => { op = "delete"; calls.push({ table, op, filters }); return q; },
      update: () => { op = "update"; calls.push({ table, op, filters }); return q; },
      insert: () => { op = "insert"; calls.push({ table, op, filters }); return q; },
      eq: (c: string, v: unknown) => { filters.push(["eq", c, v]); return q; },
      in: (c: string, v: unknown) => { filters.push(["in", c, v]); return q; },
      lt: (c: string, v: unknown) => { filters.push(["lt", c, v]); return q; },
      neq: (c: string, v: unknown) => { filters.push(["neq", c, v]); return q; },
      gt: (c: string, v: unknown) => { filters.push(["gt", c, v]); return q; }, gte: () => q, lte: () => q, is: () => q, not: () => q, or: () => q,
      order: () => q, limit: () => q, range: () => q,
      maybeSingle: () =>
        Promise.resolve(
          table === "feature_flags"
            ? { data: { enabled: opts.flagOn ?? true }, error: null }
            : { data: null, error: null },
        ),
      single: () => Promise.resolve({ data: null, error: null }),
      then: (resolve: any) => {
        const filter = (op: string, c: string) => filters.find(f => f[0] === op && f[1] === c)?.[2];
        let data: any[] = [];
        if (table === "identity_verifications") {
          if (op === "delete") {
            if (opts.error) return Promise.resolve({ data: null, error: { message: opts.error } }).then(resolve);
            data = filter("eq", "provider") === "mock" ? opts.deleted ?? [] : opts.changed ? [] : [{id: filter("eq", "id")}];
          } else if (filter("neq", "provider") === "mock") {
            data = (opts.real ?? []).filter(r => r.id > String(filter("gt", "id") ?? "")).slice(0, 1);
          } else if (opts.shared) data = [{id: "newer"}];
        }
        return Promise.resolve({ data, error: null }).then(resolve);
      },
    };
    return q;
  }
  return { _calls: calls, from: (t: string) => builder(t) } as any;
}

function purgeCall(c: any): Call | undefined {
  return c._calls.find((x: Call) => x.table === "identity_verifications" && x.op === "delete");
}

describe("verification retention purge", () => {
  it("purges EXACTLY the two statuses the plan names — asserted as a set", async () => {
    const c = client({ deleted: [{ id: "v1" }, { id: "v2" }] });
    await purgeExpiredVerificationRecords(c, { now: NOW });

    const call = purgeCall(c)!;
    assert.ok(call.filters.some(([op, key, value]) => op === "eq" && key === "provider" && value === "mock"));
    const statusFilter = call.filters.find((f) => f[0] === "in" && f[1] === "status");
    assert.ok(statusFilter, "the purge must filter on status; an unfiltered delete empties the table");
    assert.deepEqual(
      [...(statusFilter[2] as string[])].sort(),
      ["expired", "failed"],
      "positively: failed and expired only. 'verified' is standing evidence that gates in-person " +
        "introductions, and 'created'/'pending'/'processing' are live attempts",
    );
    assert.deepEqual([...PURGEABLE_STATUSES].sort(), ["expired", "failed"]);
  });

  it("never names a verified row, by any spelling of the filter", async () => {
    const c = client({ deleted: [] });
    await purgeExpiredVerificationRecords(c, { now: NOW });

    const call = purgeCall(c)!;
    const asText = JSON.stringify(call.filters);
    assert.ok(
      !asText.includes("verified"),
      `no filter on this delete may mention a verified status; got ${asText}`,
    );
  });

  it("uses a 90-day cutoff on updated_at, not created_at", async () => {
    const c = client({ deleted: [] });
    const out = await purgeExpiredVerificationRecords(c, { now: NOW });

    const call = purgeCall(c)!;
    const age = call.filters.find((f) => f[0] === "lt");
    assert.ok(age, "the purge must be bounded by age; without it every failed row goes at once");
    assert.equal(
      age[1],
      "updated_at",
      "age starts when the row reached its terminal state, not when the session was created",
    );
    assert.equal(VERIFICATION_RETENTION_DAYS, 90);
    assert.equal(
      Date.parse(age[2] as string),
      NOW - 90 * 24 * 60 * 60 * 1000,
      "the cutoff must be exactly 90 days before now",
    );
    assert.equal(out.cutoff, age[2]);
  });

  it("counts what it deleted rather than assuming", async () => {
    const c = client({ deleted: [{ id: "a" }, { id: "b" }, { id: "c" }] });
    const out = await purgeExpiredVerificationRecords(c, { now: NOW });
    assert.equal(out.purged, 3);
  });

  it("A FAILED PURGE THROWS — it must not look like 'nothing to purge'", async () => {
    const c = client({ error: "permission denied for table identity_verifications" });
    await assert.rejects(
      () => purgeExpiredVerificationRecords(c, { now: NOW }),
      /permission denied/,
      "supabase-js RESOLVES on failure; a retention job that silently stops running is " +
        "indistinguishable from one that is working, forever",
    );
  });
});

describe("the maintenance pass runs the purge", () => {
  it("purges even when the TRUST ENGINE FLAG IS OFF", async () => {
    // The flag governs scoring. Retention is a data-protection obligation and
    // must not be switchable by a scoring feature flag — which it would be if
    // the purge sat after the pass's fail-closed gate.
    const c = client({ deleted: [{ id: "old" }], flagOn: false });

    const out: any = await runTrustMaintenance(c);

    assert.equal(out.skipReason, "flag_off", "the rest of the pass must still be gated");
    assert.ok(
      purgeCall(c),
      "the verification purge must run before the flag gate — GDPR retention is not a trust feature",
    );
    assert.equal(out.verificationRecordsPurged, 1, "and the pass must report what it purged");
  });

  it("purges on a normal pass too", async () => {
    const c = client({ deleted: [{ id: "old" }, { id: "older" }], flagOn: true });
    const out: any = await runTrustMaintenance(c);
    assert.equal(out.verificationRecordsPurged, 2);
  });
});

describe("retention of provider references", () => {
  const expired = { id: "a", provider: "stripe", provider_mode: "test", provider_verification_ref: "result",
    provider_session_id: "session", status: "expired", updated_at: "2025-01-01T00:00:00Z" };
  const removals = (db: any) => db._calls.filter((c: Call) => c.op === "delete"
    && c.filters.some(([op, field]) => op === "eq" && field === "id"));

  it("requests the correct copy first, then removes only the unchanged attempt", async () => {
    const db = client({ real: [expired] });
    const result = await purgeExpiredVerificationRecords(db, { now: NOW, redactor: async (...args) => {
      assert.deepEqual(args, ["stripe", "test", "result"]);
      assert.equal(removals(db).length, 0);
    } });
    assert.equal(result.purged, 1);
    const [call] = removals(db);
    for (const [field, value] of Object.entries(expired)) {
      assert.ok(call.filters.some(([op, key, v]: string[]) => op === "eq" && field === key && value === v), field);
    }
  });

  it("keeps a refused reference and continues to the next page using its session fallback", async () => {
    const db = client({ real: [expired, { ...expired, id: "b", provider_verification_ref: null, provider_session_id: "second" }] });
    const asked: string[] = [];
    await assert.rejects(purgeExpiredVerificationRecords(db, { now: NOW, redactor: async (_, __, ref) => {
      asked.push(ref);
      if (ref === "result") throw new Error("offline");
    } }), /kept 1/);
    assert.deepEqual(asked, ["result", "second"]);
    assert.equal(removals(db).length, 1);
    assert.ok(removals(db)[0].filters.some(([, k, v]: string[]) => k === "id" && v === "b"));
  });

  it("never sends shared references or rows without a known mode", async () => {
    for (const db of [client({real: [expired], shared: true}), client({real: [{ ...expired, provider_mode: null }]})]) {
      let sends = 0;
      await assert.rejects(purgeExpiredVerificationRecords(db, { now: NOW, redactor: async () => { sends++; } }), /kept 1/);
      assert.equal(sends, 0);
      assert.equal(removals(db).length, 0);
    }
  });

  it("reports a changed record instead of counting it as purged", async () => {
    const db = client({ real: [expired], changed: true });
    await assert.rejects(purgeExpiredVerificationRecords(db, { now: NOW, redactor: async () => {} }), /kept 1/);
  });
});
