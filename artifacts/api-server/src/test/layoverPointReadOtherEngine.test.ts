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
 * served `yes` for six stored `no`s.
 *
 * Run: node --import tsx/esm --test src/test/layoverPointReadOtherEngine.test.ts
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { certifySessionFeasibility, certifyFeasibility } from "../services/airport/LayoverFeasibility.js";
import { LAYOVER_ENGINE_VERSION } from "../services/airport/LayoverSafetyEngine.js";
import { snapshotIdFor } from "../services/airport/layoverLedger.js";
import { decisionBySnapshotId } from "../services/layover/LayoverDecisionStore.js";

const SESSION = "6f1c2a8e-3b7d-4e19-9a5c-0d2f4b6e8a10";
const E = Date.UTC(2026, 9, 1, 2, 0, 0);
const airport = { id: null, iataCode: "TPE", timezone: "Asia/Taipei", verified: false, domesticBufferMin: 60, internationalBufferMin: 120, immigrationExtraMin: 30, checkedBagsExtraMin: 15, trafficExtraMin: 20 };
const session = { id: SESSION, arrivalTime: new Date(E).toISOString(), departureTime: new Date(E + 360 * 60_000).toISOString(), boardingTime: null, flightType: "international", immigrationRequired: true, checkedBags: false, wantsToLeave: true };

/** The row the store selects (DECISION_COLUMNS) for a record certified from `inputs`. */
function rowFor(inputs: Record<string, unknown>) {
  const record = certifyFeasibility(inputs as never);
  return { session_id: SESSION, snapshot_id: snapshotIdFor(SESSION, record.inputHash), engine_version: inputs["engineVersion"], input_hash: record.inputHash, computed_at: new Date(E + 20 * 60_000).toISOString(), inputs };
}
/** A store that holds exactly one row and answers the point read's query. */
const storeOf = (row: Record<string, unknown>) => ({
  from: () => ({ select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: () => Promise.resolve({ data: id === row["snapshot_id"] ? row : null, error: null }) }) }) }),
}) as never;

describe("decisionBySnapshotId — a snapshot of other arithmetic", () => {
  const own = certifySessionFeasibility(airport as never, session as never, { nowMs: E + 20 * 60_000, entry: { state: "permitted", status: "visa_free", corridor: { passportCountry: "US", destinationCountry: "TW" } } as never });

  it("this engine's own snapshot is read back as stored", async () => {
    const row = rowFor(own.inputs as never);
    const read = await decisionBySnapshotId(storeOf(row), row.snapshot_id);
    assert.ok(read.ok && read.value !== null);
    if (read.ok && read.value) assert.equal(read.value.result.verdict, own.verdict);
  });

  it("a snapshot another engine version certified is REFUSED, not recomputed under its id", async () => {
    // The stored inputs as another engine stamped them. Their hash is THEIR hash, so the
    // pre-repair round-trip check (`replayed.inputHash === input_hash`) passed and the
    // running engine's arithmetic was served for the old snapshot.
    const other = rowFor({ ...(own.inputs as Record<string, unknown>), engineVersion: "2026.09.22-1" });
    assert.notEqual(other.engine_version, LAYOVER_ENGINE_VERSION);
    const read = await decisionBySnapshotId(storeOf(other), other.snapshot_id);
    assert.deepEqual(read, { ok: false, reason: "read_failed" });
  });

  it("a snapshot of another record shape is refused too", async () => {
    const other = rowFor({ ...(own.inputs as Record<string, unknown>), feasibilityVersion: "2026.10.06-1" });
    const read = await decisionBySnapshotId(storeOf(other), other.snapshot_id);
    assert.deepEqual(read, { ok: false, reason: "read_failed" });
  });

  it("an absent snapshot is still measured absence, not a failure", async () => {
    const read = await decisionBySnapshotId(storeOf(rowFor(own.inputs as never)), "snap:" + "0".repeat(32));
    assert.deepEqual(read, { ok: true, value: null });
  });
});
