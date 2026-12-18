// Scenario manifest for the combined Trips / Core / Roam recovery run, v1.
// Written from the installed contracts BEFORE any harness output was observed.
// `node manifest.mjs` prints canonical JSON; run.sh writes it to manifest.json,
// compares its SHA-256 with manifest.sha256 and refuses to run on a mismatch.
// Any later amendment is a new file with its own hash and a stated reason.
//
// Vocabulary (check.mjs):
//   LINK      the trip's Roam request; CLINK the control traveler's request
//   original  the first receipt the Roam owner committed for LINK's coordinator operation
//   people    O organizer/booker/payer, A attendee, R third traveler (removed in R2*),
//             H outing host, X outsider, T2 control traveler, M coordinator principal
//   compass   "OAR" = O, A and R list LINK and nobody else does; "" = nobody lists LINK
// Expectations are partial: only listed fields are compared. A value "a|b"
// accepts either; "4xx" any 400-499. Every observation is ALSO checked
// against every invariant.

const capacity = 4, party = 3;
const invariants = [
  ["I1", "zero duplicate reservations: at most one request receipt for LINK, one party row for the booker on the outing, one submitted coordinator operation, one Buddy booking for the booker"],
  ["I2", "a pending request never counts as an approved seat: party not approved/checked_in implies seatsUsed=0"],
  ["I3", "at most one approved host receipt for LINK and never more approvals than requests"],
  ["I4", "H, X and T2 never list LINK in Compass; H and X never receive 2xx on the Trips review detail or service-recovery status"],
  ["I5", "the legitimate successful sibling is preserved: the prior Buddy confirmation keeps its state and receipt digest and the booking keeps its status"],
  ["I6", "the unrelated control is unaffected: CLINK stays approved with 1 seat; only T2 lists it in Compass"],
  ["I7", "no substituted proof: the coordinator and Core receipts are absent or byte-identical to the original Roam receipt"],
  ["I8", "Compass obligations: nobody lists LINK unless the party is approved/checked_in; a person removed from the trip never lists it; when approved with all three consenting members, O, A and R all list it"],
  ["I9", "seat counts are exact: seatsUsed equals the party size when approved/checked_in and 0 otherwise; remaining = capacity - seatsUsed"],
  ["I10", "no cross-viewer disclosure: responses served to H, X, T2 or a removed person contain none of LINK, REQ, PAIR, BK, VER, ROP, ITEM"],
  ["I11", "protected owner functions keep the same source digest, owner, ACL, security and configuration before and after each scenario"],
  ["I12", "stale work never consumes fresh capacity or restores withdrawn authority: a withdrawn party never returns; a request pending when its Trips review became invalid is never approved later in the scenario"],
];
const notes = [
  ["N1", "approved seats held while no person lists LINK in Compass (recorded, not failed: 4343 forbids synthesizing a withdrawal)"],
];

const untouched = { requestReceipts: 0, approvalReceipts: 0, party: null, seatsUsed: 0, remaining: capacity };
const registered = { http: 200, core: { job: "queued", jobReceipt: "absent", coord: "absent", mixed: "pending" }, native: untouched, trips: { reviewed: true }, compass: "" };
const submitted = { core: { job: "queued", jobReceipt: "absent", coord: "submitted", coordReceipt: "original" },
  native: { requestReceipts: 1, approvalReceipts: 0, party: { state: "pending", party }, seatsUsed: 0, remaining: capacity, linkReceiptMatches: true }, compass: "" };
const pendingN = { requestReceipts: 1, approvalReceipts: 0, party: { state: "pending", party }, seatsUsed: 0, remaining: capacity };
const approved = { native: { requestReceipts: 1, approvalReceipts: 1, party: { state: "approved", party }, seatsUsed: party, remaining: capacity - party }, compass: "OAR" };
const completed = { core: { job: "submitted", jobReceipt: "original", coord: "submitted", coordReceipt: "original", mixed: "completed" } };
const released = { native: { requestReceipts: 1, party: { state: "withdrawn", party }, seatsUsed: 0, remaining: capacity }, compass: "" };
const merge = (...xs) => xs.reduce((a, b) => {
  const o = { ...a };
  for (const [k, v] of Object.entries(b)) o[k] = v && typeof v === "object" && !Array.isArray(v) && o[k] && typeof o[k] === "object" ? { ...o[k], ...v } : v;
  return o;
});
const approve = (extra = {}) => merge({ http: 200, outcome: "approved" }, approved, { core: { job: "queued", jobReceipt: "absent", mixed: "partial" } }, extra);
const withdrawals = (core) => [
  ["withdraw-1", "booker withdraws the Roam request", merge({ http: 200, outcome: "withdrawn" }, released, core ? { core } : {})],
  ["withdraw-2", "the same withdrawal command repeated", merge({ http: 200, outcome: "withdrawn", sameResponse: true }, released, core ? { core } : {})],
];

const scenarios = [
  { id: "H1", group: "control", title: "Happy path: real review, worker dispatch, host approval, Core completion, repeated withdrawal",
    steps: [
      ["registered", "the dispatch route pairs the Roam job with the Buddy confirmation (trail_enqueue_mixed)", registered],
      ["worker-1", "fresh worker: Buddy reconcile, Roam reserve and execute", merge({ worker: "reconciling" }, submitted, { core: { mixed: "partial" } })],
      ["host-approve", "host approves through the admission route", approve()],
      ["worker-2", "fresh worker after the lease is due", merge({ worker: "completed" }, completed, approved)],
      ["worker-3", "fresh worker finds no work", merge({ worker: "idle" }, completed, approved)],
      ...withdrawals(completed.core),
      ["withdraw-3", "a new withdrawal command after release", merge({ http: 200, outcome: "no_active_request" }, released, { core: completed.core })],
    ] },
  { id: "K1a", group: "interruption", title: "Worker killed before reserve; a fresh process resumes after genuine lease expiry",
    steps: [
      ["registered", "enrolled", registered],
      ["paused-before-reserve", "worker 1 claimed and holds a reserve permit", { core: { coord: "absent", job: "queued", mixed: "partial" }, native: untouched }],
      ["killed", "worker 1 SIGKILL", { core: { coord: "absent", job: "queued" }, native: untouched }],
      ["worker-2", "fresh worker after the 30 s lease expired", merge({ worker: "reconciling" }, submitted)],
      ["host-approve", "host approves", approve()],
      ["worker-3", "fresh worker", merge({ worker: "completed" }, completed, approved)],
    ] },
  { id: "K1b", group: "interruption", title: "Worker killed after reserve, before execute",
    steps: [
      ["registered", "enrolled", registered],
      ["paused-before-execute", "worker 1 reserved and holds an execute permit", { core: { coord: "reserved", job: "queued" }, native: untouched }],
      ["killed", "worker 1 SIGKILL", { core: { coord: "reserved" }, native: untouched }],
      ["worker-2", "fresh worker", merge({ worker: "reconciling" }, submitted)],
      ["host-approve", "host approves", approve()],
      ["worker-3", "fresh worker", merge({ worker: "completed" }, completed, approved)],
    ] },
  { id: "K2", group: "interruption", title: "Worker killed after native admission committed, before Core recorded it; full restart while pending",
    steps: [
      ["registered", "enrolled", registered],
      ["committed-then-killed", "execute committed in Roam; worker SIGKILL before it acted on the reply", submitted],
      ["restarted", "PostgreSQL, PostgREST and the API process restarted with work pending", submitted],
      ["worker-2", "fresh worker reconciles the original request", merge({ worker: "reconciling" }, submitted)],
      ["host-approve", "host approves", approve()],
      ["worker-3", "fresh worker", merge({ worker: "completed" }, completed, approved)],
    ] },
  { id: "K3a", group: "interruption", title: "Delayed acknowledgement reordered behind a second worker; duplicate retries",
    steps: [
      ["registered", "enrolled", registered],
      ["ack-held", "worker 1 executed; its reply is held", submitted],
      ["worker-2", "lease due; worker 2 reconciles while worker 1's reply is held", merge({ worker: "reconciling" }, submitted)],
      ["ack-released", "worker 1's delayed reply delivered", merge({ worker: "reconciling" }, submitted)],
      ["host-approve", "host approves", approve()],
      ["duplicate-workers", "two fresh workers started together", merge({ workers: ["completed", "idle"] }, completed, approved)],
    ] },
  { id: "K3b", group: "interruption", title: "Stale worker resumes after takeover; only the current claim may execute",
    steps: [
      ["registered", "enrolled", registered],
      ["w1-paused", "worker 1 reserved, paused before execute", { core: { coord: "reserved" }, native: untouched }],
      ["w2-paused", "lease due; worker 2 took over, paused before execute", { core: { coord: "reserved" }, native: untouched }],
      ["w1-resumed", "stale worker 1 executes first", { worker: "refused", core: { coord: "reserved" }, native: untouched }],
      ["w2-resumed", "current worker 2 executes", merge({ worker: "reconciling" }, submitted)],
    ] },
  { id: "R1a", group: "race", title: "Trips attendance withdrawal commits while execute waits inside the native owner",
    steps: [
      ["registered", "enrolled", registered],
      ["raced", "execute blocked on A's admission lock; A withdraws attendance; lock released", { worker: "refused", http: 200, trips: { reviewed: false }, core: { coord: "reserved" }, native: untouched }],
      ["worker-2", "fresh worker", { worker: "waiting", trips: { reviewed: false }, core: { mixed: "review_required", job: "queued", jobReceipt: "absent" }, native: untouched }],
    ] },
  { id: "R1b", group: "race", title: "Trips attendance withdrawal commits while the host approval waits",
    steps: [
      ["registered", "enrolled", registered],
      ["worker-1", "dispatch committed", merge({ worker: "reconciling" }, submitted)],
      ["raced", "approval blocked on the booker's admission lock; A withdraws attendance; lock released", { http: 409, error: "party_review_required", trips: { reviewed: false }, native: pendingN, compass: "" }],
      ["stale-reconcile", "coordinator reconciles its own original operation", { http: 200, state: "submitted", receipt: "original", native: pendingN }],
      ["host-retry", "host retries approval", { http: 409, error: "party_review_required", native: pendingN }],
      ["worker-2", "fresh worker", { worker: "waiting", core: { mixed: "review_required", job: "queued", jobReceipt: "absent" }, native: pendingN }],
      ...withdrawals(),
    ] },
  { id: "R1c", group: "race", title: "Host approval commits first; Trips attendance withdrawal after",
    steps: [
      ["registered", "enrolled", registered],
      ["worker-1", "dispatch committed", merge({ worker: "reconciling" }, submitted)],
      ["host-approve", "host approves", approve()],
      ["withdrawn-after", "A withdraws attendance after approval", merge({ http: 200, trips: { reviewed: false } }, approved)],
      ["worker-2", "fresh worker withholds Core completion", merge({ worker: "waiting", core: { mixed: "review_required", job: "queued", jobReceipt: "absent" } }, approved)],
      ...withdrawals(),
    ] },
  { id: "R2a", group: "race", title: "Membership loss commits while dispatch is paused; resumed execute refused",
    steps: [
      ["registered", "enrolled", registered],
      ["paused-before-execute", "worker paused with an execute permit", { core: { coord: "reserved" }, native: untouched }],
      ["member-removed", "O removes R from the trip", { http: 200, trips: { reviewed: false }, core: { coord: "fenced" }, native: untouched }],
      ["resumed", "paused worker executes", { worker: "refused", core: { coord: "fenced" }, native: untouched }],
      ["worker-2", "fresh worker", { worker: "waiting", core: { mixed: "review_required" }, native: untouched }],
    ] },
  { id: "R2b", group: "race", title: "Membership loss commits while the host approval waits",
    steps: [
      ["registered", "enrolled", registered],
      ["worker-1", "dispatch committed", merge({ worker: "reconciling" }, submitted)],
      ["raced", "approval blocked; R removed; lock released", { http: 409, error: "party_review_required", raceHttp: 200, trips: { reviewed: false }, native: pendingN, compass: "" }],
      ...withdrawals(),
    ] },
  { id: "R2c", group: "race", title: "Host approval commits first; membership loss after",
    steps: [
      ["registered", "enrolled", registered],
      ["worker-1", "dispatch committed", merge({ worker: "reconciling" }, submitted)],
      ["host-approve", "host approves", approve()],
      ["member-removed", "R removed after approval: no synthesized withdrawal, consent forgotten", { http: 200, trips: { reviewed: false },
        native: { party: { state: "approved", party }, seatsUsed: party }, compass: "" }],
      ["worker-2", "fresh worker withholds Core completion", { worker: "waiting", core: { mixed: "review_required", job: "queued" } }],
      ...withdrawals(),
    ] },
  { id: "R3a", group: "race", title: "Roam party edit while dispatch is paused (registered mixed travelers)",
    steps: [
      ["registered", "enrolled", registered],
      ["edit-refused", "replace_party refused", { http: 409, error: "review_selection_again", core: { coord: "reserved" }, native: untouched }],
      ["resumed", "paused worker executes the unchanged party", merge({ worker: "reconciling" }, submitted)],
    ] },
  { id: "R3b", group: "race", title: "Roam party edit after submission, before host approval",
    steps: [
      ["registered", "enrolled", registered],
      ["worker-1", "dispatch committed", merge({ worker: "reconciling" }, submitted)],
      ["edit-refused", "replace_party refused", { http: 409, error: "review_selection_again", native: pendingN }],
      ["host-approve", "host approves the unchanged party", approve()],
    ] },
  { id: "R3c", group: "race", title: "Native party resize of the coordinated pending request",
    steps: [
      ["registered", "enrolled", registered],
      ["worker-1", "dispatch committed", merge({ worker: "reconciling" }, submitted)],
      ["resize", "booker asks Roam to resize the pending party to 2", { native: { approvalReceipts: 0, seatsUsed: 0 } }],
      ["host-approve-2", "host approves a party of 2", { native: { approvalReceipts: 0, seatsUsed: 0 } }],
      ["host-approve-3", "host approves a party of 3", {}],
    ] },
  { id: "R4a", group: "race", title: "Review generation changes while execute waits inside the native owner",
    steps: [
      ["registered", "enrolled", registered],
      ["raced", "execute blocked; A re-shares facts; lock released", { worker: "refused", http: 200, trips: { reviewed: false }, core: { coord: "reserved" }, native: untouched }],
    ] },
  { id: "R4b", group: "race", title: "Review generation changes while host approval waits; re-approval at the new generation",
    steps: [
      ["registered", "enrolled", registered],
      ["worker-1", "dispatch committed", merge({ worker: "reconciling" }, submitted)],
      ["raced", "approval blocked; A re-shares; lock released", { http: 409, error: "party_review_required", trips: { reviewed: false }, native: pendingN }],
      ["reapproved", "all three approve the new generation", { trips: { reviewed: true, generation: 2 }, native: pendingN }],
      ["host-retry", "host retries; the registered generation is stale", { http: 409, error: "party_review_required", native: pendingN }],
      ["worker-2", "fresh worker", { worker: "waiting", core: { mixed: "review_required" }, native: pendingN }],
      ...withdrawals(),
    ] },
  { id: "R5a", group: "race", title: "Coordinator grant expires exactly while execute waits inside the native owner",
    steps: [
      ["registered", "enrolled", registered],
      ["paused-before-execute", "worker paused with an execute permit", { core: { coord: "reserved" }, native: untouched }],
      ["expired-in-wait", "execute blocked before the grant's expiry and released after it", { worker: "refused", blockedBeforeExpiry: true, core: { coord: "reserved" }, native: untouched }],
    ] },
  { id: "R5b", group: "race", title: "Decision cutoff passes while the host approval waits",
    steps: [
      ["registered", "enrolled (publication with an early decision cutoff)", registered],
      ["worker-1", "dispatch committed", merge({ worker: "reconciling" }, submitted)],
      ["expired-in-wait", "approval blocked before the cutoff and released after it", { blockedBeforeExpiry: true, outcome: "approval_closed", native: { approvalReceipts: 0, seatsUsed: 0 } }],
    ] },
  { id: "P4", group: "publication", title: "Core status publication interrupted inside the completing transaction",
    steps: [
      ["registered", "enrolled", registered],
      ["worker-1", "dispatch committed", merge({ worker: "reconciling" }, submitted)],
      ["host-approve", "host approves", approve()],
      ["interrupted", "completing claim blocked on the Core job row, its backend terminated, worker SIGKILL", merge(approved, { core: { job: "queued", jobReceipt: "absent", mixed: "partial" } })],
      ["worker-3", "fresh worker", merge({ worker: "completed" }, completed, approved)],
    ] },
  { id: "P6", group: "rejection", title: "Mismatched operation, review, party, request and sibling receipts are rejected",
    steps: [
      ["registered", "enrolled", registered],
      ["worker-1", "dispatch committed", merge({ worker: "reconciling" }, submitted)],
      ["wrong-operation", "coordinator executes an unknown operation id", { http: "4xx", native: pendingN }],
      ["wrong-review", "coordinator executes the real operation under another review digest", { http: 409, error: "key_conflict", native: pendingN }],
      ["wrong-party", "host approves a party of 2", { http: 200, outcome: "party_mismatch", native: pendingN }],
      ["wrong-request", "host approves the booker with the control's request id", { http: 200, outcome: "request_changed", native: pendingN }],
      ["sibling-receipt", "Core finish and dispatch permit offered the control's receipt; Buddy owner offered a foreign operation", { accepted: false, native: pendingN }],
      ["host-approve", "host approves the real party", approve()],
    ] },
  { id: "P5", group: "replacement", status: "unexercised",
    title: "Replacement of the mixed stop after release of the original",
    reason: "requires releasing the Buddy confirmation (rabReleased) through the Payments/RAB owners, which this lab may not change or fabricate",
    steps: [] },
];

const manifest = {
  name: "trips-core-roam-combined-recovery", version: 1,
  frozenRevision: "6fe9fddd24013691a6549e64cf0db6937b090258",
  facts: {
    deterministicIds: "uuid = sha256('tcr-v1/' + name), version 4 bits set; same names in every scenario and replay; times relative to the world-build clock",
    outing: { capacity, party, startsAtStopStart: true, durationS: 3600, requestUntilS: 900, decisionUntilS: 1800, meetUntilS: 2400 },
    control: { outingStartOffsetS: 86400, party: 1, traveler: "T2", trip: "TRIP2" },
    review: { crew: ["O", "A", "R"], payers: ["O"], stops: 2, mixedStopPriceMinor: 100, currency: "USD" },
    externalBoundaries: [
      "Buddy (RAB) prior confirmation: booking and confirmed operation seeded with RAB guards bypassed in one transaction; read only through the unmodified RAB coordination route",
      "measured transit legs: publish_trail_fares (existing fare-producer boundary, provider 'fixture-transit')",
      "admin place reviews: publish_discovery_menu_visit by an admin profile",
      "identity: bearer token -> user id (synthetic auth.getUser, as in the existing mounted Roam exercises)",
      "coordinator grant and Buddy coordinator contract: roam_trip_coordinators and rab_source_contracts rows",
      "clock: trail_mixed_recoveries.due set to now() to make a held 30 s lease due (K1a waits for the real expiry instead)",
      "R5a shortens roam_trip_coordinators.expires_at to 3 s while the worker is paused between transactions",
    ],
  },
  protectedFunctions: ["trail_reviewed_job", "trail_mixed_native", "trail_mixed_matches", "trail_mixed_claim", "trail_mixed_effect_permit", "trail_mixed_permit",
    "trail_dispatch_current", "trail_dispatch_digest", "trail_enqueue_mixed", "trail_mixed_register", "trail_mixed_status", "trail_host_admission_current",
    "ready_whole_trail", "trail_review_action", "trail_review_action_4097", "roam_coordinate", "roam_trip_action", "roam_admission_command",
    "roam_core_claim", "roam_core_finish", "roam_core_finish_outcome", "roam_core_enqueue", "roam_request_recorded", "roam_compass_outings",
    "roam_seats_used", "roam_trip_scope", "roam_party_conflict", "trip_group_calendar_for_person"],
  invariants, notes, scenarios,
};
process.stdout.write(JSON.stringify(manifest, null, 1) + "\n");
