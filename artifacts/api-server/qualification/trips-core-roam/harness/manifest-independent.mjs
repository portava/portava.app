// Independent schedules, written and hashed BEFORE these scenarios were run.
// They avoid the two failing boundaries (trail_mixed_native and
// trail_service_evidence), so they can run on the frozen, unmodified chain:
//   - the plain Core -> Roam path (dispatch without a Buddy pairing; the Trips
//     review is present but, by design, not consulted by this path)
//   - Trips-only invalidation and per-person projection
// They do NOT prove the combined Trips/Core/Roam fence; that needs the mixed path.
// Same vocabulary and invariants as manifest v1 (invariants apply unchanged).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const base = JSON.parse(readFileSync(path.join(here, "manifest.json"), "utf8"));
const party = 3, capacity = 4;
const untouched = { requestReceipts: 0, approvalReceipts: 0, party: null, seatsUsed: 0, remaining: capacity };
const pendingN = { requestReceipts: 1, approvalReceipts: 0, party: { state: "pending", party }, seatsUsed: 0, remaining: capacity };
const approvedN = { requestReceipts: 1, approvalReceipts: 1, party: { state: "approved", party }, seatsUsed: party, remaining: capacity - party };
const releasedN = { requestReceipts: 1, party: { state: "withdrawn", party }, seatsUsed: 0, remaining: capacity };
const registered = { http: 200, core: { job: "queued", jobReceipt: "absent", coord: "absent", mixed: "absent" }, native: untouched, trips: { reviewed: true }, compass: "" };
const done = { job: "submitted", jobReceipt: "original", coord: "submitted", coordReceipt: "original", mixed: "absent" };

const scenarios = [
  { id: "PH1", group: "independent", title: "Plain Core path on the frozen chain: dispatch, pending, host approval, repeated withdrawal",
    steps: [
      ["registered", "dispatch route enqueues a plain Core job (roam_core_enqueue)", registered],
      ["worker-1", "fresh worker (production drain)", { worker: "idle", coreRuns: ["submitted", "idle"], core: done, native: { ...pendingN, linkReceiptMatches: true }, compass: "" }],
      ["host-approve", "host approves", { http: 200, outcome: "approved", core: done, native: approvedN, compass: "OAR" }],
      ["worker-2", "fresh worker finds no work", { worker: "idle", coreRuns: ["idle"], core: done, native: approvedN }],
      ["withdraw-1", "booker withdraws", { http: 200, outcome: "withdrawn", core: done, native: releasedN, compass: "" }],
      ["withdraw-2", "same withdrawal repeated", { http: 200, outcome: "withdrawn", sameResponse: true, core: done, native: releasedN, compass: "" }],
    ] },
  { id: "PK2", group: "independent", title: "Plain Core path: worker killed after native admission committed; full restart; fresh worker records the original receipt",
    steps: [
      ["registered", "enqueued", registered],
      ["committed-then-killed", "execute committed; worker SIGKILL before Core recorded it", { core: { job: "queued", jobReceipt: "absent", coord: "submitted", coordReceipt: "original" }, native: pendingN }],
      ["restarted", "PostgreSQL, PostgREST and API restarted", { core: { job: "queued", coord: "submitted" }, native: pendingN }],
      ["worker-2", "fresh worker after the lease is due", { coreRuns: ["submitted", "idle"], core: done, native: pendingN }],
      ["host-approve", "host approves", { http: 200, outcome: "approved", core: done, native: approvedN, compass: "OAR" }],
    ] },
  { id: "PR2a", group: "independent", title: "Plain Core path: membership loss while dispatch is paused; Core closes the job as fenced",
    steps: [
      ["registered", "enqueued", registered],
      ["paused-before-execute", "worker reserved, paused before execute", { core: { job: "queued", coord: "reserved" }, native: untouched }],
      ["member-removed", "O removes R", { http: 200, trips: { reviewed: false }, core: { coord: "fenced" }, native: untouched }],
      ["resumed", "paused worker executes; refusal is recorded as needs_review and closed from the native fence", { coreRuns: ["fenced", "idle"], core: { job: "fenced", jobReceipt: "absent", coord: "fenced" }, native: untouched }],
    ] },
  { id: "T1", group: "independent", title: "Trips-only: real review invalidation and per-person projection on the frozen chain",
    steps: [
      ["reviewed", "world built through the real Trips owners", { trips: { reviewed: true }, tripsView: { O: 200, A: 200, R: 200 } }],
      ["attendance-withdrawn", "A withdraws attendance", { http: 200, trips: { reviewed: false }, tripsView: { O: 200, A: 200, R: 200 } }],
      ["reapproved", "A approves attendance again at the current generation", { http: 200, trips: { reviewed: true } }],
      ["member-removed", "O removes R from the trip", { http: 200, trips: { reviewed: false }, tripsView: { O: 200, A: 200, R: "4xx" } }],
    ] },
];
const manifest = { name: "trips-core-roam-independent-schedules", version: "ind-1", base: { version: base.version, frozenRevision: base.frozenRevision },
  facts: base.facts, protectedFunctions: base.protectedFunctions, invariants: base.invariants, notes: base.notes, scenarios };
process.stdout.write(JSON.stringify(manifest, null, 1) + "\n");
