// Manifest amendment 1.1. Written AFTER the first repaired matrix run
// (dev-r12all, 2026-12-17T04:22Z-04:25Z); every change states what was observed
// and why. v1 stays the primary record: results are reported under v1 and v1.1.
// usage: node manifest-amendment-1.mjs manifest.json > manifest-v1.1.json
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

const raw = readFileSync(process.argv[2]);
const V1 = "aef62875f90611f5aa4be47dcc8a05cbd0f9aa6799b27b3fae3f33a24f055506";
if (createHash("sha256").update(raw).digest("hex") !== V1) throw new Error("not manifest v1");
const m = JSON.parse(raw);
const scn = (id) => m.scenarios.find((s) => s.id === id);
const step = (id, sid) => scn(id).steps.find(([x]) => x === sid);
const amendments = [];

// A1. Manifest error, not an application result. trail_review_action 'share'
// increments the version generation on every share: three initial shares give 3
// and A's re-share gives 4. v1 assumed one increment per review round.
step("R4b", "reapproved")[2].trips.generation = 4;
amendments.push({ id: "A1", scenario: "R4b", step: "reapproved", change: "trips.generation 2 -> 4",
  reason: "manifest error: every share increments the generation (3 initial shares, then A's re-share)" });

// A2. R5a as written could not be constructed. The coordinator grant's expiry is
// hashed into roam_coordinate's reviewed scope, so shortening it while the worker
// was paused changed the review; the paused execute was refused before reaching
// the native lock (observed: RoamOwnerRefusal; harness barrier timed out). The
// grant is now created with a 20 s expiry at setup. Expectations are unchanged.
scn("R5a").construction = "grant created with a 20 s expiry at world build; execute paused, then blocked on A's admission lock before expiry and released after it";
amendments.push({ id: "A2", scenario: "R5a", change: "construction only (grant expiry set at setup)",
  reason: "the grant expiry is part of the reviewed scope digest; shortening it mid-flight is a review change, which was refused" });

// A3. R5b as written could not be constructed: POST /roam/publications refuses a
// decisionUntil before startsAt (observed 400 invalid_payload), and the outing
// must start at the reviewed stop. Replaced by the reviewed planning session's
// own expiry: binding until = least(ends_s, until_s) of the session (setup fact,
// 40 s after world build). trail_host_admission_current refuses once the
// reviewed binding's cutoff passes, so the approval must answer
// party_review_required (contract), not approval_closed.
scn("R5b").title = "Reviewed plan expires while the host approval waits";
scn("R5b").construction = "planning session until_s = world build + 40 s; approval blocked on the booker's admission lock before the cutoff and released after it";
step("R5b", "registered")[1] = "enrolled (planning session with a 40 s review window)";
step("R5b", "expired-in-wait")[2] = { blockedBeforeExpiry: true, http: 409, error: "party_review_required", native: { approvalReceipts: 0, seatsUsed: 0, party: { state: "pending", party: 3 } } };
amendments.push({ id: "A3", scenario: "R5b", change: "expiry source: publication decision cutoff -> reviewed session until; expected outcome approval_closed -> 409 party_review_required",
  reason: "the publication route refuses decisionUntil < startsAt; the session window is the reviewed binding's own expiry" });
m.facts.externalBoundaries = m.facts.externalBoundaries.map((b) => (b.startsWith("R5a shortens") ? "R5a creates the coordinator grant with a 20 s expiry; R5b creates the planning session with a 40 s review window" : b));

m.version = "1.1";
m.amends = { version: 1, sha256: V1, amendments };
process.stdout.write(JSON.stringify(m, null, 1) + "\n");
