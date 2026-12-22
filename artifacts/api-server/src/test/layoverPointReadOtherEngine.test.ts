/**
 * R-2 (layover-certification): a stored snapshot of OTHER arithmetic is
 * refused by the point read, never recomputed by the running engine.
 *
 * `decisionBySnapshotId` answers for one stored snapshot id. Its row carries the
 * engine version that certified it; `replayStoredComputation` and
 * `explainSnapshot` refuse a row of another version. Before this repair the
 * point read replayed such a row through the RUNNING engine and returned that
 * engine's decision for the old snapshot id — so after an engine change (or a
 * rollback) the traveller's "what changed" diff could show a verdict or a
 * deadline the traveller was never given. Measured in the layover replay lab:
 * the previous build reading the candidate's stored timing-evidence snapshots
 * changed four stored refusals to approvals and two usable-time results.
 *
 * Run: node --import tsx/esm --test src/test/layoverPointReadOtherEngine.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { certifySessionFeasibility, certifyFeasibility } from "../services/airport/LayoverFeasibility.js";
import { LAYOVER_ENGINE_VERSION } from "../services/airport/LayoverSafetyEngine.js";
import { snapshotIdFor } from "../services/airport/layoverLedger.js";
import { certifiedComputationRowFor, decisionBySnapshotId, decisionsForSession, decisionsInWindow } from "../services/layover/LayoverDecisionStore.js";

const SESSION = "6f1c2a8e-3b7d-4e19-9a5c-0d2f4b6e8a10";
const E = Date.UTC(2026, 9, 1, 2, 0, 0);
const airport = { id: null, iataCode: "TPE", timezone: "Asia/Taipei", verified: false, domesticBufferMin: 60, internationalBufferMin: 120, immigrationExtraMin: 30, checkedBagsExtraMin: 15, trafficExtraMin: 20 };
const session = { id: SESSION, arrivalTime: new Date(E).toISOString(), departureTime: new Date(E + 360 * 60_000).toISOString(), boardingTime: null, flightType: "international", immigrationRequired: true, checkedBags: false, wantsToLeave: true };

/** Use the real writer, including stored verdict, deadline and record version. */
function rowFor(inputs: Parameters<typeof certifyFeasibility>[0]) {
  const record = certifyFeasibility(inputs);
  return { ...certifiedComputationRowFor(SESSION, SESSION, record), session_id: SESSION,
    snapshot_id: snapshotIdFor(SESSION, record.inputHash), engine_version: inputs.engineVersion,
    feasibility_version: inputs.feasibilityVersion, inputs };
}
/** A store that holds exactly one row and answers the point read's query. */
const storeOf = (row: Record<string, unknown>) => ({
  from: () => ({ select: (columns: string) => {
    const projected = Object.fromEntries(columns.split(",").map(k => [k, row[k]]));
    const query = {
      eq: (field: string, id: string) => field === "session_id" ? query :
        { maybeSingle: async () => ({ data: id === row["snapshot_id"] ? projected : null, error: null }) },
      gte: () => query, lt: () => query, order: () => query,
      limit: async () => ({ data: [projected], count: 1, error: null }),
    };
    return query;
  } }),
}) as never;

describe("decisionBySnapshotId — a snapshot of other arithmetic", () => {
  const own = certifySessionFeasibility(airport as never, session as never, { nowMs: E + 20 * 60_000, entry: { state: "permitted", status: "visa_free", corridor: { passportCountry: "US", destinationCountry: "TW" } } as never });

  it("this engine's own snapshot is read back as stored", async () => {
    const row = rowFor(own.inputs);
    const read = await decisionBySnapshotId(storeOf(row), row.snapshot_id);
    assert.ok(read.ok && read.value !== null);
    if (read.ok && read.value) assert.equal(read.value.result.verdict, own.verdict);
  });

  it("a snapshot another engine version certified is REFUSED, not recomputed under its id", async () => {
    // The stored inputs as another engine stamped them. Their hash is THEIR hash, so the
    // pre-repair round-trip check (`replayed.inputHash === input_hash`) passed and the
    // running engine's arithmetic was served for the old snapshot.
    const other = rowFor({ ...own.inputs, engineVersion: "2026.09.22-1" });
    assert.notEqual(other.engine_version, LAYOVER_ENGINE_VERSION);
    const read = await decisionBySnapshotId(storeOf(other), other.snapshot_id);
    assert.deepEqual(read, { ok: false, reason: "read_failed" });
  });

  it("a snapshot of another record shape is refused too", async () => {
    const other = rowFor({ ...own.inputs, feasibilityVersion: "2026.10.06-1" });
    const read = await decisionBySnapshotId(storeOf(other), other.snapshot_id);
    assert.deepEqual(read, { ok: false, reason: "read_failed" });
  });

  for (const patch of [
    { engine_version: "old" }, { feasibility_version: "old" }, { feasibility_version: undefined },
    { hard_return_time: new Date(E + 42 * 60_000).toISOString() }, { verdict: "changed" },
    { snapshot_id: "snap:" + "0".repeat(32) },
  ]) {
    it(`refuses ${Object.values(patch)[0] === undefined ? "absent" : "inconsistent"} stored ${Object.keys(patch)[0]} even with current input versions`, async () => {
      const bad = { ...rowFor(own.inputs), ...patch };
      assert.deepEqual(await decisionBySnapshotId(storeOf(bad), bad.snapshot_id), { ok: false, reason: "read_failed" });
    });
  }

  it("compaction and metrics also refuse a different version without silently dropping the row", async () => {
    for (const wrongVersion of [false, true]) {
      const row = rowFor(own.inputs);
      if (wrongVersion) row.feasibility_version = "different";
      assert.equal((await decisionsForSession(storeOf(row), SESSION)).ok, !wrongVersion);
      assert.equal((await decisionsInWindow(storeOf(row), new Date(E).toISOString(), new Date(E + 86400000).toISOString())).ok, !wrongVersion);
    }
  });

  it("an absent snapshot is still measured absence, not a failure", async () => {
    const read = await decisionBySnapshotId(storeOf(rowFor(own.inputs)), "snap:" + "0".repeat(32));
    assert.deepEqual(read, { ok: true, value: null });
  });
});
