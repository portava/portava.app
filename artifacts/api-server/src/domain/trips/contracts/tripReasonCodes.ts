/**
 * Trips spec Appendix B — the reason-code vocabulary, in one place.
 *
 * WHY ONE MODULE
 * ==============
 * Appendix B names eleven families: TRIP_AUTH_*, TRIP_VERSION_*,
 * TRIP_TEMPORAL_*, TRIP_SPATIAL_*, TRIP_PRIVACY_*, TRIP_PRESENCE_*,
 * TRIP_BOOKING_*, TRIP_DISRUPTION_*, TRIP_PROJECTION_*, TRIP_IDENTITY_*,
 * TRIP_OFFLINE_*. census-trips TR441-TR451 measured that the kernel emitted
 * four of them and every other refusal in the trip domain reached the client
 * as a bare `forbidden` / `not_found` / `db_error` — the BEHAVIOUR was right
 * and the REASON was not reported, so a client could not tell "you are not on
 * this trip" from "this trip is private" from "this member is in ghost mode".
 *
 * This is the one list. domain/trips/commands/tripKernel.ts's TripKernelReason is a SUBSET of
 * it and src/test/tripReasonCodes.test.ts proves that by reading the kernel
 * file as text, so a reason the kernel invents and this file does not know is
 * a failing test, not a silent second vocabulary.
 *
 * DECLARED IS NOT EMITTED
 * =======================
 * A family counts as BUILT only when some live refusal emits a code from it.
 * The test reports which codes below are declared and never emitted, and the
 * census grades each family on emission, not on declaration. Codes that
 * belong to a subsystem that does not exist yet (offline queue, disruption
 * switch) are declared here so the vocabulary is complete and the census can
 * say "declared, not emitted" precisely — they are not credit.
 *
 * INTERNAL-ONLY REASONS
 * =====================
 * Some reasons are true and must not be told. TRIP_AUTH_BLOCKED is the clear
 * case: `GET /trips/:tripId` answers a blocked viewer with 404 "Trip not
 * found" ON PURPOSE, because "you are blocked" reveals the block. The policy
 * function returns the honest reason so the ROUTE can decide, and
 * `sendTripRefusal` refuses to put an internal-only reason on the wire —
 * throwing rather than leaking, because a leak here is a privacy defect and a
 * thrown error is a 500 somebody notices.
 */
import type { Response } from "express";

import { sendError, type ApiErrorCode } from "../../../lib/http.js";

export const TRIP_REASON_FAMILIES = [
  "TRIP_AUTH", "TRIP_VERSION", "TRIP_TEMPORAL", "TRIP_SPATIAL", "TRIP_PRIVACY",
  "TRIP_PRESENCE", "TRIP_BOOKING", "TRIP_DISRUPTION", "TRIP_PROJECTION",
  "TRIP_IDENTITY", "TRIP_OFFLINE",
] as const;
export type TripReasonFamily = (typeof TRIP_REASON_FAMILIES)[number];

/**
 * Appendix B, family by family. The kernel's own reasons are listed under
 * their family with the migration that introduced them, so the two sets are
 * visibly the same set.
 */
export const TRIP_REASON_CODES = [
  // ── TRIP_AUTH_* ────────────────────────────────────────────────────────────
  "TRIP_AUTH_UNAUTHENTICATED",        // no token; the capability needs one
  "TRIP_AUTH_BLOCKED",                // INTERNAL ONLY — see header
  "TRIP_AUTH_NOT_CREW",               // 2420
  "TRIP_AUTH_NOT_OWNER",              // 2420
  "TRIP_AUTH_NOT_INVITED",            // 2450
  "TRIP_AUTH_NOT_HOST",               // 2500
  "TRIP_AUTH_NOT_LINK_HOLDER",        // 2500
  "TRIP_AUTH_NOT_ADMIN",              // 2450
  "TRIP_AUTH_ROLE_NOT_PERMITTED",     // 2450
  "TRIP_AUTH_IDEMPOTENCY_KEY_FOREIGN",// 2420
  "TRIP_AUTH_NOT_CREATOR",            // acting on a row someone else created
  // ── TRIP_VERSION_* ─────────────────────────────────────────────────────────
  "TRIP_VERSION_CONFLICT",            // 2420
  "TRIP_VERSION_UNREADABLE",          // a projection could not read trips.version
  // ── TRIP_TEMPORAL_* ────────────────────────────────────────────────────────
  "TRIP_TEMPORAL_RANGE_INVERTED",     // 2420 / domain/trips/commands/tripKernel.ts
  "TRIP_TEMPORAL_CONFLICT",           // §7.2 two things cannot both be kept
  "TRIP_TEMPORAL_INFEASIBLE",         // §7.2 invariant violated on a hop
  "TRIP_TEMPORAL_UNKNOWN",            // §7.2 could not be evaluated
  // ── TRIP_SPATIAL_* ─────────────────────────────────────────────────────────
  "TRIP_SPATIAL_STAGE_LOCALITY",      // §7.4
  "TRIP_SPATIAL_PLACE_IDENTITY",      // §7.4
  "TRIP_SPATIAL_ROUTE_UNAVAILABLE",   // §7.4
  "TRIP_SPATIAL_NO_COORDINATES",      // a place with no location
  // ── TRIP_PRIVACY_* ─────────────────────────────────────────────────────────
  "TRIP_PRIVACY_NOT_VISIBLE",         // §6.3 private / invite-only, and not crew
  "TRIP_PRIVACY_BUDDIES_ONLY",        // §6.3 buddies visibility, no mutual follow
  "TRIP_PRIVACY_PREVIEW_ONLY",        // §6.3 public trip: stripped shape, not full
  "TRIP_PRIVACY_FUTURE_ABSENCE",      // §6.3 a trip not yet begun: its dates are withheld from non-members
  // ── TRIP_PRESENCE_* ────────────────────────────────────────────────────────
  "TRIP_PRESENCE_NOT_SELF",           // 2768
  "TRIP_PRESENCE_NOT_FOUND",          // 2768
  "TRIP_PRESENCE_GHOST",              // §10.3 ghost mode: invisible
  "TRIP_PRESENCE_HIDDEN",             // §10.3 default visibility hidden, no grant
  "TRIP_PRESENCE_STALE",              // §10.2 last-known, not live truth
  // ── TRIP_BOOKING_* ─────────────────────────────────────────────────────────
  "TRIP_BOOKING_NOT_MEMBER",
  "TRIP_BOOKING_NOT_CREATOR_OR_OWNER",// delete is stricter than edit
  "TRIP_BOOKING_NOT_FOUND",
  "TRIP_BOOKING_HISTORY_APPEND_ONLY", // §15.4 a booking is cancelled, not erased
  // ── TRIP_DISRUPTION_* ──────────────────────────────────────────────────────
  "TRIP_DISRUPTION_SUPPRESSED",       // §17.2 commercial surface suppressed
  "TRIP_DISRUPTION_ACTIVE",
  "TRIP_DISRUPTION_NOT_FOUND",        // 2785 RESOLVE_DISRUPTION on an unknown id
  "TRIP_DISRUPTION_NOT_ACTIVE",       // 2785 RESOLVE_DISRUPTION twice
  // ── TRIP_PROJECTION_* ──────────────────────────────────────────────────────
  "TRIP_PROJECTION_UNAVAILABLE",      // domain/trips/contracts/tripDiscoveryProjection.ts
  "TRIP_PROJECTION_STALE",            // §19.1 consumer rejects a stale projection
  "TRIP_PROJECTION_SCHEMA_MISMATCH",  // §19.1 projectionSchemaVersion not accepted
  "TRIP_PROJECTION_VERSION_AHEAD",    // §22.4 sourceTripVersion > aggregate version
  // ── TRIP_IDENTITY_* ────────────────────────────────────────────────────────
  "TRIP_IDENTITY_ALREADY_EXISTS",     // 2450
  "TRIP_IDENTITY_UNRESOLVED_PLACE",   // a place id that resolves to no row
  "TRIP_IDENTITY_STOP_NOT_IN_PLAN",   // §25 (§62): a route plan on a trip may only carry the trip's own plan items
  // ── TRIP_OFFLINE_* ─────────────────────────────────────────────────────────
  "TRIP_OFFLINE_REVALIDATION_REQUIRED",// §18.2 sensitive mutation after reconnect
  "TRIP_OFFLINE_QUEUE_REJECTED",
  "TRIP_OFFLINE_BUNDLE_STALE",
] as const;
export type TripReasonCode = (typeof TRIP_REASON_CODES)[number];

/**
 * The kernel's reasons that are NOT Appendix B families. domain/trips/commands/tripKernel.ts's
 * header records them as owner decisions — TRIP_PLAN_*, TRIP_LIFECYCLE_* and
 * so on are state-machine refusals the spec does not name a family for, and
 * filing them under TRIP_TEMPORAL_* or TRIP_AUTH_* would misstate what was
 * checked. Listed so the "every emitted reason is known here" test can hold
 * without pretending these are Appendix B.
 */
export const TRIP_KERNEL_EXTENSION_CODES = [
  "TRIP_COMMAND_MALFORMED", "TRIP_COMMAND_UNKNOWN_TYPE", "TRIP_KERNEL_UNAVAILABLE",
  "TRIP_COMMAND_SENSITIVE_DOMAIN",
  "TRIP_NOT_FOUND", "TRIP_PLAN_NOT_FOUND", "TRIP_PLAN_INVALID_TRANSITION",
  "TRIP_PLAN_VERSION_CONFLICT", "TRIP_PLAN_ATTENDANCE_NOT_FOUND", "TRIP_PLAN_FOLLOWS_LAYOVER", // the last: server/trips/layoverPlanRow.ts, before the kernel
  "TRIP_LIFECYCLE_INVALID_TRANSITION",
  "TRIP_INVITATION_CHANGED", "TRIP_EVENT_LIST_STALE", // 4327, 4328 — refresh the invitation before responding; 4336 — refresh the event list
  "TRIP_PARTICIPANT_ALREADY_EXISTS", "TRIP_PARTICIPANT_NOT_FOUND",
  "TRIP_PARTICIPANT_IS_OWNER", "TRIP_PARTICIPANT_CAPACITY_REACHED", "TRIP_PARTICIPANT_CHANGED", "TRIP_LIFECYCLE_ENDED", "TRIP_HAS_ORGANIZER", "TRIP_TAKEOVER_OWN_CASE", "TRIP_TAKEOVER_NOT_ELIGIBLE", "TRIP_TAKEOVER_OFFER_GONE", // the last four: routes/tripTakeover.ts
  "TRIP_STAGE_NOT_FOUND", "TRIP_STAGE_SEQUENCE_TAKEN",
  "TRIP_LEG_NOT_FOUND", "TRIP_COMMITMENT_NOT_FOUND",
  "TRIP_GOAL_NOT_FOUND", "TRIP_DECISION_TASK_NOT_FOUND", "TRIP_RISK_NOT_FOUND",
  "TRIP_ASSIGNEE_NOT_CREW",
  "TRIP_PROPOSAL_NOT_FOUND", "TRIP_PROPOSAL_NOT_PENDING", "TRIP_PROPOSAL_VOTE_NOT_MET",
  "TRIP_PROPOSAL_PAYLOAD_INVALID", "TRIP_PROPOSAL_RULE_UNKNOWN", "TRIP_PROPOSAL_VENUE_CHANGED", "TRIP_PROPOSAL_VENUE_UNREAD", // the last two: commandRoute.ts, before the kernel
  // §22.1/§22.2 snapshot and replay (2773). Emitted by trip_snapshot_write and
  // trip_snapshot_verify_replay in SQL; found by the vocabulary test's SQL
  // scan on its first run, which is the second-vocabulary case it exists for.
  "TRIP_SNAPSHOT_NOT_FOUND", "TRIP_SNAPSHOT_NO_EVENTS",
  // 2779 stage lifecycle; 2780 subgroups; 2782 transport segments. State-machine
  // and object-identity refusals, like the ones above: not Appendix B families.
  "TRIP_STAGE_INVALID_TRANSITION",
  "TRIP_SUBGROUP_NOT_FOUND", "TRIP_SUBGROUP_NOT_MEMBER", "TRIP_SUBGROUP_MEMBER_NOT_CREW",
  // 2794 meeting checkpoints (§10.4 / §11.3), emitted by the kernel.
  "TRIP_MEETING_NOT_FOUND", "TRIP_MEETING_NOT_PARTICIPANT", "TRIP_MEETING_PARTICIPANT_NOT_CREW", "TRIP_MEETING_INVALID_TRANSITION",
  // §11.3 regroup: §14.3 recommended nothing the crew could meet at (routes/tripMeetingCheckpoints).
  "TRIP_MEETING_NO_CANDIDATE",
  "TRIP_TRANSPORT_NOT_FOUND", "TRIP_TRANSPORT_INVALID_TRANSITION", "TRIP_FLIGHT_STATUS_STALE", // 3826: RECORD_FLIGHT_STATUS refuses an observation older than the one the flight holds
  // §23 long-stay recurrences (2798). Object identity and two POLICY refusals:
  // a timezone tzdata does not know (no CHECK can ask), and a rule spanning
  // more than 400 days (the write-time half of "no bloated itinerary model").
  // Not Appendix B families for the reason this list exists — filing a
  // range-too-long under TRIP_TEMPORAL_* would say a timeline was checked.
  "TRIP_RECURRENCE_NOT_FOUND", "TRIP_RECURRENCE_TIMEZONE_UNKNOWN",
  "TRIP_RECURRENCE_RANGE_TOO_LONG", "TRIP_RECURRENCE_DATE_OUT_OF_RANGE",
  // §22.2 replay verification could not run at all (domain/trips/replay/tripReplayVerify.ts:
  // the rpc errored). Distinct from the two snapshot refusals above, which
  // are the kernel's own answers; this one means no answer was obtained.
  "TRIP_REPLAY_UNAVAILABLE",
  // 3974 ADMIN_RESTORE_PARTICIPANT (census-trips §83): an appeal's restoration
  // re-checked against the kernel's own ledger. Object-identity and policy
  // refusals, not Appendix B families. TRIP_KERNEL_DISABLED: the restore has no
  // legacy twin, so with trip_kernel_enabled off nothing is written
  // (domain/trips/commands/adminRestoreTripParticipant.ts).
  "TRIP_RESTORE_REMOVAL_NOT_RECORDED", "TRIP_RESTORE_NOT_LATEST_REMOVAL",
  "TRIP_RESTORE_ACCESS_MISMATCH", "TRIP_RESTORE_TRIP_STATUS_UNKNOWN",
  "TRIP_KERNEL_DISABLED",
  // 3768 (census-trips §92, TR77): this database has no trips.current_stage_id /
  // home_timezone because 3768 is not applied (domain/trips/services/tripStageAnchors.ts).
  // It is NOT a refusal. GET /trips/:id/structure serves it as
  // `stageAnchors.reason`, so "this database cannot say" stays distinct from
  // "no stage started". It belongs to no Appendix B family.
  "TRIP_STAGE_ANCHORS_NOT_IN_SCHEMA",
  // 3727 (census-trips §96, OD-1012-PRIV-5): a selected_participants plan's explicit selection
  // (server/trips/planItemAudience.ts). Policy and availability refusals at the plan write doors; no Appendix B family.
  "TRIP_PLAN_AUDIENCE_REQUIRED", "TRIP_PLAN_AUDIENCE_TOO_LARGE", "TRIP_PLAN_AUDIENCE_UNCHECKABLE",
  "TRIP_PLAN_AUDIENCE_NOT_CREW", "TRIP_PLAN_AUDIENCE_NOT_SAVED", "TRIP_PLAN_AUDIENCE_SCOPE_MISMATCH",
  "TRIP_PLAN_AUDIENCE_UNREADABLE", "TRIP_PLAN_AUDIENCE_NOT_ALLOWED",
] as const;

const KNOWN: ReadonlySet<string> = new Set<string>([...TRIP_REASON_CODES, ...TRIP_KERNEL_EXTENSION_CODES]);

export function isKnownTripReason(s: string): boolean {
  return KNOWN.has(s);
}

/** `TRIP_PRIVACY_NOT_VISIBLE` -> `TRIP_PRIVACY`; null for an extension code. */
export function tripReasonFamily(code: string): TripReasonFamily | null {
  for (const f of TRIP_REASON_FAMILIES) {
    if (code.startsWith(f + "_")) return f;
  }
  return null;
}

/**
 * Reasons that are TRUE and must NOT reach the client. See the header.
 * sendTripRefusal throws on these: a 500 that an operator sees beats a leak
 * that a user does.
 */
export const INTERNAL_ONLY_REASONS: ReadonlySet<TripReasonCode> = new Set<TripReasonCode>([
  "TRIP_AUTH_BLOCKED",
]);

/**
 * The refusal envelope: `sendError`'s `{ error, message }` plus `reason`.
 * Additive — every existing `sendError` call is byte-identical, and a client
 * that ignores `reason` sees exactly what it saw before.
 */
export function sendTripRefusal(
  res: Response,
  code: ApiErrorCode,
  reason: TripReasonCode,
  message?: string,
): void {
  if (INTERNAL_ONLY_REASONS.has(reason)) {
    throw new Error(`sendTripRefusal: ${reason} is internal-only and must not be sent to a client; map it to a non-revealing refusal at the route`);
  }
  sendError(res, code, message, { reason });
}
