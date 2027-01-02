/**
 * An approved appeal about a trip changes nothing on the trip (services/appeals/resolveAppeal.ts case "trip").
 *
 * WHAT THIS FILE HELD BEFORE, AND WHY IT WAS WRONG
 * ================================================
 * The case stored trips.status = 'planning', by UPDATE_TRIP with the Trip Kernel on and by a direct UPDATE with it off,
 * and answered "trip_restored". These tests held both writes. But no decision of a moderator changes the state of a trip:
 * hiding one writes its visibility. So there was no state to give back, and the approval opened a trip again that its
 * organizer had completed, and took an upcoming or running one back to the plan. The kernel's receipt, event and version,
 * which were tested here for that command, are tested for the command itself in tripKernel.test.ts.
 *
 * WHAT IS PROVEN HERE, with the kernel off and on
 * ===============================================
 *   every state   nothing is written and no command is sent; the answer is trip_not_changed, and says no more than that.
 *   twice         the same answer.
 *   not theirs    an appellant who does not own the trip is refused, and the appeal is not closed on it.
 *   unread        a trip that cannot be read holds the appeal.
 *
 * Runtime: node:test + node:assert/strict
 * Run: SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy node --import tsx/esm --test src/test/appealTripRestoreKernel.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveAppeal } from "../services/appeals/resolveAppeal.js";
import { countCanonicalWrites } from "../scripts/checkTripKernelWriters.js";
import { TRIP_KERNEL_DIRECT_WRITERS } from "../scripts/tripKernelWriterBaseline.js";

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");

const ALICE = "aaaaaaaa-0000-0000-0000-000000000001"; // trip owner, the appellant
const MALLORY = "cccccccc-0000-0000-0000-000000000003"; // not the owner
const TRIP = "33333333-0000-0000-0000-000000000001";
const APPEAL = "99999999-0000-0000-0000-000000000001";
const STATES = ["draft", "planning", "upcoming", "active", "completed", "cancelled", "archived"];

function world(kernelOn: boolean, status: string, unreadable = false) {
  const tables: Record<string, any[]> = {
    trips: [{ id: TRIP, owner_id: ALICE, version: 4, status, visibility: "private", updated_at: "2026-01-01T00:00:00.000Z" }],
    feature_flags: [{ flag: "trip_kernel_enabled", enabled: kernelOn }],
  };
  const before = structuredClone(tables), done: string[] = [];
  const sc = {
    from(table: string) {
      const preds: Array<(r: any) => boolean> = [];
      const answer = () => unreadable && table === "trips" ? { data: null, error: { message: "down" } } : { data: (tables[table] ??= []).filter((r) => preds.every((p) => p(r))), error: null };
      const b: any = {
        select: () => b,
        eq(c: string, v: unknown) { preds.push((r) => r[c] === v); return b; },
        async maybeSingle() { const { data, error } = answer(); return { data: data?.[0] ?? null, error }; },
        then: (ok: any, no: any) => Promise.resolve(answer()).then(ok, no),
      };
      for (const verb of ["insert", "update", "upsert", "delete"]) b[verb] = () => { done.push(`${verb} ${table}`); return b; };
      return b;
    },
    async rpc(name: string) { done.push(name); return { data: { ok: true, version: 5, duplicate: false }, error: null }; },
  };
  return { sc, done, unchanged: () => { assert.deepEqual(done, []); assert.deepEqual(tables, before); } };
}
const appeal = (appellant_id = ALICE) => ({ id: APPEAL, appellant_id, target_type: "trip", target_id: TRIP, resolution_note: null });

for (const kernelOn of [false, true]) {
  describe(`an approved appeal about a trip, trip_kernel_enabled = ${kernelOn}`, () => {
    for (const state of STATES) it(`${state}: nothing is written and no command is sent, also the second time`, async () => {
      const w = world(kernelOn, state);
      for (let times = 0; times < 2; times += 1) assert.deepEqual(await resolveAppeal(w.sc, appeal()), { ok: true, action: "trip_not_changed" });
      w.unchanged();
    });

    it("refuses an appellant who does not own the trip", async () => {
      const w = world(kernelOn, "completed"), r = await resolveAppeal(w.sc, appeal(MALLORY));
      assert.deepEqual([r.ok, r.action], [false, "noop"]);
      w.unchanged();
    });

    it("holds the appeal when the trip cannot be read", async () => {
      const w = world(kernelOn, "completed", true);
      assert.deepEqual(await resolveAppeal(w.sc, appeal()), { ok: false, action: "noop", reason: "the trip could not be read: down" });
      w.unchanged();
    });
  });
}

describe("the direct-write ratchet", () => {
  it("finds no write to a canonical trip table in resolveAppeal.ts (census-trips §91)", () => {
    const c = countCanonicalWrites(readFileSync(join(SRC, "services/appeals/resolveAppeal.ts"), "utf8"));
    assert.equal(c.count, 0, "a place comes back only through ADMIN_RESTORE_PARTICIPANT, and a trip is not written at all");
    assert.deepEqual(TRIP_KERNEL_DIRECT_WRITERS["services/appeals/resolveAppeal.ts"], { direct: 0, ungated: 0 });
  });
});
