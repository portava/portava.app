import { MEMORY_ITEM_SOURCE_READY_FUNCTION, MEMORY_FIELD_EDITS_READY_FUNCTION } from "../../lib/capability/registry.js";
/**
 * MemoryDomainService — §2's first bounded service.
 *
 * Spec: docs/specs/Portava_Highlights_Memories_Development_Architecture_Spec_v1.txt
 *   §2   "MemoryDomainService — Canonical Memory commands, lifecycle, ownership,
 *         versioning, merge/split, audit." and the reason the split exists:
 *         "A single all-purpose MemoryService would become a high-risk coupling
 *         point between media, AI, privacy, profile rendering, and indexing."
 *   §5   Memory lifecycle.
 *   §10  "Being tagged or referenced does not make another user a co-owner."
 *   §17  Command bus, domain events, outbox.
 *   §21  Archive / Delete are different operations.
 *   §23  canEditMemory(userId, memoryId); "Participant membership alone does not
 *        grant full Memory access."
 *   §24  the operational log fields.
 *   Appendix A step 7: "User opens candidate, REMOVES ONE PARTICIPANT, corrects
 *        one place, and confirms." (spec .txt line 776)
 *
 * MEASURED STARTING POINT: census H6 — "`routes/memories.ts` is a CRUD router:
 * no lifecycle guard, no versioning, no merge/split, no audit". There was no
 * MemoryDomainService; the business rules were inline in eleven route handlers.
 *
 * WHAT THIS SERVICE OWNS
 * ======================
 * The decision. Every function below answers "may this actor apply this command
 * to this Memory, and what is the resulting state?" and then applies it through
 * ONE path: the kernel RPC when `memory_kernel_enabled` is on, the pre-existing
 * writer when it is off. ADD_MEDIA shares one SQL insertion owner on both
 * paths. The route above it validates the payload,
 * establishes the actor, and renders the result. It contains no rule.
 *
 * WHAT IT DOES NOT OWN
 * ====================
 * Read-side privacy (canReadMemory, the Hidden-Gem coarsening, the block set)
 * stays in routes/memories.ts. §2 puts that in MemoryPrivacyService, which is
 * NOT-BUILT; moving read policy here would recreate the all-purpose service §2
 * exists to prevent. Notifications stay in the route for the same reason.
 *
 * THE AUDIT WHEN THERE IS NO AUDIT TABLE
 * ======================================
 * §17 wants an audit row per command; migration 2710 creates
 * `memory_command_audit` and this lane may not apply it. With the kernel flag
 * OFF there is no table, so `auditCommand` writes the §24 field set to the
 * operational log with `durable:false` on it. That is deliberately not the same
 * as skipping the audit: an operator reading the log can tell a command that was
 * recorded from one that was only logged, and neither is invisible. What the
 * code never does is answer success while claiming an audit that did not happen.
 */
import { randomUUID } from "node:crypto";
import { prepareMemoryItemWrite } from "./memoryMediaBinding.js";
import { derivedUuid } from "./memoryIdentity.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assertLifecycleTransition,
  executeMemoryCommand,
  lifecycleStateOf,
  memoryKernelClient,
  COMMAND_EVENT,
  type MemoryCommandType,
  type MemoryKernelResult,
} from "../../lib/memoryCommandBus.js";
import { logger } from "../../lib/logger.js";
import { countAcceptedCommand } from "./memoryKernelMetrics.js";

// ── Result shape ─────────────────────────────────────────────────────────────

/** A refusal the command bus already has an HTTP mapping for. */
export type CommandRejection = Extract<MemoryKernelResult, { ok: false }>;

/**
 * A refusal that is not command-shaped (payload, plumbing, storage).
 *
 * NO `status` FIELD, deliberately. lib/http.sendError derives the HTTP status
 * from the code alone (`STATUS[code]`), so a status carried here would be a
 * number that looks authoritative and that nothing reads — the kind of field
 * that later gets "fixed" to something the wire never honoured. The code IS the
 * status.
 */
export interface CommandHttpError {
  code: string;
  message: string;
  exposeDetail?: boolean;
}

export type CommandOutcome<T> =
  | { ok: true; body: T; duplicate: boolean; commandId: string; eventId: string | null; idempotencyKey: string; /** 3911: who a CREATE_MEMORY tagged in the kernel's transaction; null = the kernel did not (2711, legacy, replay) */ taggedUserIds?: string[] | null }
  | { ok: false; rejection: CommandRejection }
  | { ok: false; http: CommandHttpError };

const notFound = (what: string): { ok: false; http: CommandHttpError } =>
  ({ ok: false, http: { code: "not_found", message: `${what} not found` } });

const dbError = (message: string): { ok: false; http: CommandHttpError } =>
  ({ ok: false, http: { code: "db_error", message } });

const reject = (
  reason: CommandRejection["reason"],
  extra: Partial<CommandRejection> = {},
): { ok: false; rejection: CommandRejection } =>
  ({ ok: false, rejection: { ok: false, reason, contractVersion: null, ...extra } as CommandRejection });

// ── §24 audit ────────────────────────────────────────────────────────────────

export interface CommandAudit {
  commandId: string;
  commandType: MemoryCommandType;
  memoryId: string | null;
  /**
   * §17/§24. The Highlight a Highlight command named. Present alongside
   * `memoryId` rather than replacing it, because §24 asks the log to name the
   * subject and "which aggregate" is part of that: a line with a null memoryId
   * and no second field would say only that something happened to nothing.
   */
  highlightId?: string | null;
  actorUserId: string;
  idempotencyKey: string;
  outcome: "accepted" | "duplicate" | "rejected";
  reason?: string;
  eventId?: string | null;
  /** false when only the operational log holds this row (kernel flag off). */
  durable: boolean; /** A CREATE_MEMORY that confirmed a §7 candidate (services/memory/episodeCandidates.ts) — H218's numerator. */ fromCandidate?: boolean;
  /**
   * §18/§24 "source version": the version of the Memory this command ACTED ON,
   * as the row read it. `memories` has no `current_version` column (that is
   * §3.1's field, and census H17 records it as one of ten that do not exist),
   * so the honest stand-in is the row's own `updated_at` — the same value §18's
   * `sourceVersionOf` digests, for the same reason: any edit moves it.
   *
   * Null on a command that had no prior row to read (CREATE_MEMORY) or where
   * the read failed. Null is a state, not a gap: "there was no prior version"
   * and "we did not look" are both honest, and neither is a number.
   */
  sourceVersion?: string | null;
}

/**
 * §24's FAILURE CLASS — the category a refusal belongs to, which is not its
 * reason code.
 *
 * A reason code says WHICH rule refused ("MEMORY_LIFECYCLE_TERMINAL"). A class
 * says WHAT KIND of thing went wrong, and they are different questions with
 * different readers: the reason code is for the client's switch statement, the
 * class is for whoever is looking at a spike on a dashboard and has to decide
 * whether it is a broken deployment, a hostile client, or users doing something
 * the product forbids. §24 asks for both because one does not give you the
 * other: a rise in `authorization` is a very different morning from a rise in
 * `infrastructure`, and both are "rejected" with a different string attached.
 *
 * Closed over `MemoryKernelReason` plus the http codes the legacy path answers
 * with, and it returns `"unclassified"` rather than guessing — a new reason
 * code arriving in a class it was never sorted into would be a silent
 * miscategorisation, which is the failure this field exists to prevent.
 */
export type MemoryFailureClass =
  | "validation"
  | "authorization"
  | "not_found"
  | "lifecycle"
  | "idempotency"
  | "infrastructure"
  | "conflict"
  | "unclassified";

const VALIDATION_REASONS = new Set(["MEMORY_EDIT_BASE_REQUIRED", "MEMORY_COMMAND_MALFORMED", "MEMORY_COMMAND_UNKNOWN_TYPE", "invalid_payload", "MEMORY_MERGE_INVALID", "MEMORY_SPLIT_INVALID"]); // the last two: MERGE_MEMORY / SPLIT_MEMORY (3676)
// HIGHLIGHT_AUTH_NOT_OWNER is classed `authorization` even though the HTTP
// answer it produces is a 404 — the class describes what KIND of thing went
// wrong, which is the question a dashboard asks, and the status code describes
// what the caller is told, which is a privacy decision. Filing it under
// not_found to match the status would hide a rise in ownership refusals inside
// a rise in typos.
const AUTHORIZATION_REASONS = new Set(["MEMORY_AUTH_NOT_OWNER", "MEMORY_AUTH_NOT_PARTICIPANT", "MEMORY_AUTH_IDEMPOTENCY_KEY_FOREIGN", "HIGHLIGHT_AUTH_NOT_OWNER", "forbidden", "MEMORY_AUTH_BLOCKED", "MEMORY_TAG_APPROVAL_DISABLED", "MEMORY_MERGE_AUDIENCE_MISMATCH"]); // the last: §23 — a merge may not move content to another audience (3676), a policy refusal, not a malformed request
const NOT_FOUND_REASONS = new Set(["MEMORY_NOT_FOUND", "MEMORY_ITEM_NOT_FOUND", "MEMORY_TAG_NOT_FOUND", "HIGHLIGHT_NOT_FOUND", "not_found"]);
const LIFECYCLE_REASONS = new Set(["MEMORY_LIFECYCLE_TERMINAL", "MEMORY_LIFECYCLE_INVALID_TRANSITION", "MEMORY_LIFECYCLE_UNKNOWN_STATE", "RESURFACING_NOT_PRIVATE"]);
const IDEMPOTENCY_REASONS = new Set(["MEMORY_IDEMPOTENCY_KEY_REUSED", "MEMORY_ITEM_ALREADY_LINKED"]);
const INFRASTRUCTURE_REASONS = new Set(["MEMORY_KERNEL_UNAVAILABLE", "degraded_unavailable", "db_error", "server_not_configured", "HIGHLIGHT_LIFETIME_UNAVAILABLE", "RESURFACING_NOT_DEPLOYED"]);

export function failureClassOf(a: Pick<CommandAudit, "outcome" | "reason">): MemoryFailureClass | null {
  if (a.outcome !== "rejected") return null;
  const reason = a.reason ?? "";
  if (["MEMORY_FIELD_CONFLICT", "MEMORY_TRIP_MEMORY_EXISTS", "HIGHLIGHT_STORY_CHANGED", "conflict"].includes(reason)) return "conflict";
  if (VALIDATION_REASONS.has(reason)) return "validation";
  if (AUTHORIZATION_REASONS.has(reason)) return "authorization";
  if (NOT_FOUND_REASONS.has(reason)) return "not_found";
  if (LIFECYCLE_REASONS.has(reason)) return "lifecycle";
  if (IDEMPOTENCY_REASONS.has(reason)) return "idempotency";
  if (INFRASTRUCTURE_REASONS.has(reason)) return "infrastructure";
  return "unclassified";
}

/**
 * §24: "Operational logs must include memoryId, commandId, eventId, source
 * version, engine version, reason codes, projection name, and failure class.
 * Do not log sensitive raw content unless strictly necessary."
 *
 * Nothing from the Memory's body reaches this line — ids, the command name, the
 * outcome, the reason code, and the two fields above.
 *
 * SEVEN OF §24's EIGHT FIELDS, AND THE EIGHTH SAID PLAINLY. `projectionName` is
 * null here and always will be: a command is not a projection, and this is the
 * COMMAND log. §24's eighth field belongs to the PROJECTION log, which is
 * `services/memoryProjections/projectionLog.ts`: every §18 rebuild and
 * fail-closed revocation writes it (2730 is applied), with these same eight
 * keys and this line's `commandId` / `eventId`, so the two logs join (H223).
 * The key is emitted as an explicit null rather than omitted, so a reader
 * grepping the eight field names finds eight, and finds this one empty on
 * purpose instead of wondering whether it was dropped.
 */
export function auditCommand(a: CommandAudit): void {
  const line = {
    memoryId: a.memoryId,
    highlightId: a.highlightId ?? null,
    commandId: a.commandId,
    eventId: a.eventId ?? null,
    commandType: a.commandType,
    actorUserId: a.actorUserId,
    idempotencyKey: a.idempotencyKey,
    outcome: a.outcome,
    reason: a.reason ?? null,
    failureClass: failureClassOf(a),
    sourceVersion: a.sourceVersion ?? null,
    projectionName: null,
    engineVersion: "memory-kernel/1",
    durable: a.durable,
  };
  if (a.outcome === "rejected") logger.warn(line, "memory command rejected");
  else logger.info(line, "memory command applied");

  // §24's correction rates are counted HERE because this is the one place every
  // command outcome passes through, on BOTH paths — the kernel path and the
  // legacy direct write. That matters for what the figures mean: these counters
  // are live TODAY, with `memory_kernel_enabled` false, because the audit line
  // above is written either way. They are not waiting on the flag.
  //
  // ONLY `accepted` IS COUNTED. A `duplicate` is an idempotent replay of a
  // command already counted (§19), so counting it would inflate both the
  // numerator and the denominator with an operation that changed nothing. A
  // `rejected` command never happened, and is already counted by reason at
  // lib/memoryCommandBus.ts#readMemoryCommandRejectedTotal.
  if (a.outcome === "accepted") {
    // `hadCandidate` is TRUE only for the CREATE_MEMORY that confirms a §7
    // candidate — services/memory/episodeCandidates.ts confirmCandidate passes
    // `fromCandidate` through dispatchMemoryCommand. Every other create is
    // explicit. The candidate pipeline's storage (memory_evidence /
    // memory_episodes, migration 2320) is written and unapplied on production,
    // so until it is applied `explicit_memory_without_candidate_rate` still
    // reads 1.0 there, which is the true figure. This argument is where the
    // pipeline reports itself, and it now does.
    countAcceptedCommand(a.commandType, a.fromCandidate === true);
  }
}

// ── Command selection for a PATCH (§17) ──────────────────────────────────────

/**
 * Which §17 command a PATCH body is.
 *
 * Order matters and encodes precedence, not convenience: a body that changes
 * lifecycle IS a lifecycle command whatever else it carries, because §5's
 * machine is the invariant that must be checked; a body that changes the
 * audience is CHANGE_VISIBILITY because §10's publication policy is the next
 * strongest invariant; a body that moves the Memory in space is CHANGE_PLACE
 * (§9 entity resolution, and `place_correction_rate` is a §24 metric that only
 * means anything if place edits are countable); everything else is the EXT
 * UPDATE_MEMORY. Pure — no client, no flag.
 */
export function commandTypeForPatch(patch: {
  state?: string;
  visibility?: unknown;
  allowedUserIds?: unknown;
  hiddenUserIds?: unknown;
  locationPrecision?: unknown;
  placeId?: unknown;
  canonicalLocationId?: unknown;
  locationCity?: unknown;
  locationCountry?: unknown;
  locationLat?: unknown;
  locationLng?: unknown;
}): MemoryCommandType {
  if (patch.state !== undefined) {
    if (patch.state === "archived") return "ARCHIVE_MEMORY";
    if (patch.state === "published") return "CONFIRM_MEMORY";
    return "UPDATE_MEMORY"; // -> draft: refused by the machine, named honestly
  }
  if (patch.visibility !== undefined || patch.allowedUserIds !== undefined
      || patch.hiddenUserIds !== undefined || patch.locationPrecision !== undefined) {
    return "CHANGE_VISIBILITY";
  }
  if (patch.placeId !== undefined || patch.canonicalLocationId !== undefined
      || patch.locationCity !== undefined || patch.locationCountry !== undefined
      || patch.locationLat !== undefined || patch.locationLng !== undefined) {
    return "CHANGE_PLACE";
  }
  return "UPDATE_MEMORY";
}

// ── §23 canEditMemory ────────────────────────────────────────────────────────

export interface MemoryOwnershipRow {
  id: string;
  owner_id: string;
  state: string;
  /**
   * The AUDIENCE columns, selected for §23's `canPublishMemory`. A PATCH that
   * changes `visibility` or `allowedUserIds` has to be judged on the row as it
   * WOULD be, and the merge needs the values it is not changing. Three columns
   * on a read the handler already performs, rather than a second round trip.
   *
   * All three exist in the production `memories` table (0067), so no reader
   * gains a schema dependency it did not have.
   */
  visibility: string | null;
  trip_id: string | null;
  allowed_user_ids: string[] | null;
  /**
   * §24's "source version" for the audit line. `updated_at` exists on
   * `memories` since 0067, so selecting it adds no schema dependency; it is on
   * the read the handler already performs, so it costs no round trip.
   */
  updated_at?: string | null; /** §AO: the place reference a PATCH replaces, for the correction it records (0067 / 0148 columns). */ place_id?: string | null; canonical_location_id?: string | null;
}

/**
 * Load the Memory this command acts on, or say why not.
 *
 * `state` is selected because §5's guard needs the CURRENT state and a guard
 * that reads the state it is about to write is not a guard. The read filters
 * `state != 'deleted'` exactly as the pre-existing handlers did, so a deleted
 * Memory is 404 rather than a terminal-transition refusal — the two are
 * different answers and the pre-existing one is the one clients depend on.
 *
 * supabase-js RESOLVES on a database error, so `error` is bound: an unreadable
 * `memories` table is a 500, not "Memory not found" (§28.11).
 */
export async function loadMemoryForCommand(
  sc: SupabaseClient | any,
  memoryId: string,
): Promise<{ ok: true; row: MemoryOwnershipRow } | { ok: false; http: CommandHttpError }> {
  const { data, error } = await sc
    .from("memories")
    .select("id, owner_id, state, visibility, trip_id, allowed_user_ids, updated_at, place_id, canonical_location_id")
    .eq("id", memoryId)
    .neq("state", "deleted")
    .maybeSingle();
  if (error) return dbError(error.message ?? "memories read failed");
  if (!data) return notFound("Memory");
  return { ok: true, row: data as MemoryOwnershipRow };
}

// ── §5 lifecycle ─────────────────────────────────────────────────────────────

/**
 * Guard a lifecycle transition. Returns the §5 spec-vocabulary pair on success
 * so the caller can put it in the event payload without re-deriving it.
 */
export function guardLifecycle(
  from: string,
  to: string | undefined,
): { ok: true; fromState: string | null; toState: string | null } | { ok: false; rejection: CommandRejection } {
  if (to === undefined) return { ok: true, fromState: lifecycleStateOf(from), toState: lifecycleStateOf(from) };
  const verdict = assertLifecycleTransition(from, to);
  if (!verdict.ok) {
    return reject(verdict.reason, { from: verdict.from ?? undefined, to: verdict.to });
  }
  return { ok: true, fromState: verdict.fromState, toState: verdict.toState };
}

// ── §17 REMOVE_PERSON / ADD_PERSON authorization ─────────────────────────────

/**
 * WHO MAY CHANGE A MEMORY'S PARTICIPANT SET.
 *
 * MEASURED DEFECT (census §17, `routes/memories.ts` PATCH
 * /memories/:id/tags/:userId): the handler opened with
 *
 *     if (userId !== user.id) { sendError(res, "forbidden", ...); return; }
 *
 * so ONLY the tagged user could act, and the Memory's OWNER could not remove a
 * person from their own Memory at all. There was no other route that could:
 * participants are inserted at create time from `taggedUserIds` and never
 * removed by the owner thereafter.
 *
 * WHAT THE SPEC SAYS, LINE BY LINE (spec .txt line numbers):
 *
 *   776  Appendix A, the canonical walkthrough: "User opens candidate, REMOVES
 *        ONE PARTICIPANT, corrects one place, and confirms." The user in that
 *        sentence is the Memory's owner — steps 6 and 7 are the owner reviewing
 *        their own AUTO_PRIVATE candidate. Removing a participant is an owner
 *        operation the spec walks through end to end.
 *   610  §23 policy functions include `canEditMemory(userId, memoryId)`; 597
 *        "Owner-only access to canonical private Memory facts by default." The
 *        participant set is a canonical Memory fact.
 *   338  §10: "Being tagged or referenced does not make another user a
 *        co-owner." The tagged person's presence does not create a veto over
 *        the owner's edit right.
 *   599  §23: "Participant membership alone does not grant full Memory access."
 *        The converse of the same rule.
 *   226  §5: a shared object exists "only after participant consent". Consent
 *        is the tagged person's to give and to withdraw, so their own
 *        approve/remove right is unchanged and is NOT the owner's to exercise.
 *
 * THE RULE THIS ENCODES:
 *   REMOVE_PERSON  — the OWNER may (canEditMemory, line 776) and the TAGGED
 *                    PERSON may (consent withdrawal, line 226).
 *   ADD_PERSON as consent ("approve") — the TAGGED PERSON ONLY. The owner may
 *                    not approve a tag on someone's behalf: line 226 makes the
 *                    approval the participant's act, and an owner who could
 *                    self-approve would turn "tagged" into "consented" without
 *                    the person, which is the one thing §5 forbids by name.
 *
 * Blocking is NOT consulted here. Whether a block should also let the blocker
 * strip themselves from a blocker's Memory is a privacy-policy question §11
 * does not answer, it belongs to MemoryPrivacyService, and the tagged person
 * can already remove themselves — so nothing is lost by leaving it alone.
 */
export function authorizeParticipantCommand(
  command: "ADD_PERSON" | "REMOVE_PERSON",
  actorUserId: string,
  memoryOwnerId: string,
  taggedUserId: string,
): { ok: true; actorRole: "owner" | "participant" } | { ok: false; rejection: CommandRejection } {
  const isParticipant = actorUserId === taggedUserId;
  const isOwner = actorUserId === memoryOwnerId;

  if (command === "ADD_PERSON") {
    // Consent. The participant only — see line 226 above.
    if (isParticipant) return { ok: true, actorRole: "participant" };
    return reject("MEMORY_AUTH_NOT_PARTICIPANT", {
      detail: "Only the tagged person can approve their own tag",
    });
  }

  if (isParticipant) return { ok: true, actorRole: "participant" };
  if (isOwner) return { ok: true, actorRole: "owner" };
  return reject("MEMORY_AUTH_NOT_OWNER", {
    detail: "Only the memory's owner or the tagged person can remove a tag",
  });
}

// ── Dispatch ─────────────────────────────────────────────────────────────────

export interface DispatchInput<T> {
  /** H178: PATCH uses the existing transactional kernel regardless of other command flags. */
  atomicEdit?: boolean;
  sc: SupabaseClient | any;
  commandType: MemoryCommandType;
  memoryId: string | null;
  /**
   * The Highlight subject, for a command whose COMMAND_SUBJECT is "highlight".
   * `executeMemoryCommand` routes on the command TYPE, not on which of these
   * two is set, so passing the wrong one is a rejected command and never a
   * command applied to the wrong aggregate.
   */
  highlightId?: string | null;
  actorUserId: string;
  idempotencyKey: string; /** CREATE_MEMORY confirming a §7 candidate; reported to §24's H218 count. */ fromCandidate?: boolean;
  payload: Record<string, unknown>;
  /**
   * Other commands retain their pre-kernel writer when the flag is off.
   * ADD_MEDIA always uses insert_memory_media_item and ignores this callback;
   * its canonical source reference is committed with the item.
   */
  legacy?: () => Promise<{ ok: true; body: T; duplicate?: boolean } | { ok: false; http: CommandHttpError }>;
  /**
   * A malformed Idempotency-Key envelope that must refuse ONLY on the kernel
   * path (400 invalid_payload). The create doors (CREATE_HIGHLIGHT, 3677) never
   * read the header before the kernel existed, so with the kernel OFF a bad key
   * must not change their answer (verifier F2).
   */
  kernelEnvelopeError?: string | null;
  /** Kernel OFF: run the legacy write with NO audit log line — byte-identical to before (verifier F2). */
  legacyUnaudited?: boolean;
  /**
   * §24 source version — the `updated_at` of the row this command acted on, as
   * the handler read it BEFORE the write. Omitted by a create (there was no
   * prior version) and by any caller that did not load a row.
   */
  sourceVersion?: string | null;
  /** Turn the kernel's `result` jsonb into the route's response body. */
  fromKernelResult?: (result: any) => T;
}

/**
 * Run one command.
 *
 * KERNEL ON  — one RPC. State, event, outbox row, idempotency receipt and audit
 *              row are the function's, in one transaction (§17). A replay of the
 *              same key returns the ORIGINAL result from the receipt; this code
 *              cannot recompute it and does not try.
 * KERNEL OFF — the command writer (shared SQL insertion for ADD_MEDIA),
 *              and an audit line marked
 *              `durable:false`. No event is emitted, and nothing here pretends
 *              one was: `eventId` is null in the outcome.
 *
 * There is NO third path. If the flag is on and the function is missing, the
 * result is MEMORY_KERNEL_UNAVAILABLE and the caller renders a 503 — it does
 * not silently fall back to the unaudited write, because the whole point of the
 * boundary is that a command the system did not record is not a success.
 */
export async function dispatchMemoryCommand<T>(input: DispatchInput<T>): Promise<CommandOutcome<T>> {
  const commandId = randomUUID();
  const refuseBeforeDispatch = (http: CommandHttpError): CommandOutcome<T> => {
    auditCommand({ commandId, commandType: input.commandType, memoryId: input.memoryId,
      highlightId: input.highlightId ?? null, actorUserId: input.actorUserId,
      idempotencyKey: input.idempotencyKey, outcome: "rejected", reason: http.code,
      durable: false, sourceVersion: input.sourceVersion ?? null });
    return { ok: false, http };
  };
  let payload = input.payload;
  let itemWrite: Record<string, unknown> | null = null;
  if (input.commandType === "ADD_MEDIA") {
    try { itemWrite = prepareMemoryItemWrite(input.payload.write); }
    catch { return refuseBeforeDispatch({ code: "invalid_payload", message: "That photo link cannot be attached." }); }
    try {
      const ready = await input.sc.rpc(MEMORY_ITEM_SOURCE_READY_FUNCTION);
      if (!ready || ready.error !== null || ready.data !== true) return refuseBeforeDispatch({ code: "degraded_unavailable", message: "Memory media is not available right now." });
    } catch { return refuseBeforeDispatch({ code: "degraded_unavailable", message: "Memory media is not available right now." }); }
    payload = { ...input.payload, write: itemWrite };
  }
  if (input.atomicEdit) {
    try {
      const ready = await input.sc.rpc(MEMORY_FIELD_EDITS_READY_FUNCTION);
      if (ready.error || ready.data !== true) return refuseBeforeDispatch({ code: "degraded_unavailable", message: "Memory editing is temporarily unavailable. Your changes have not been saved." });
    } catch { return refuseBeforeDispatch({ code: "degraded_unavailable", message: "Memory editing is temporarily unavailable. Your changes have not been saved." }); }
  }
  const kernel = input.atomicEdit ? input.sc : await memoryKernelClient(input.sc);

  if (!kernel) {
    let legacy: { ok: true; body: T; duplicate?: boolean } | { ok: false; http: CommandHttpError };
    if (itemWrite) {
      const write = { ...itemWrite, id: itemWrite.id ?? derivedUuid("portava:memory-item:command", `${input.actorUserId}:${input.memoryId}:${input.idempotencyKey}`) };
      try {
        const result = await input.sc.rpc("insert_memory_media_item", { p_actor: input.actorUserId, p_memory: input.memoryId, p_write: write });
        if (result.error || !result.data?.item || result.data.item.id !== write.id || result.data.item.memory_id !== input.memoryId
          || typeof result.data.duplicate !== "boolean") {
          legacy = { ok: false, http: { code: result.error?.code === "23505" ? "conflict" : "degraded_unavailable", message: "That photo could not be attached to this Memory." } };
        } else legacy = { ok: true, body: result.data.item as T, duplicate: result.data.duplicate };
      } catch { legacy = { ok: false, http: { code: "degraded_unavailable", message: "That photo could not be attached to this Memory." } }; }
    } else {
      if (!input.legacy) return dbError("Memory command writer unavailable");
      legacy = await input.legacy();
    }
    if (input.legacyUnaudited) {
      return legacy.ok
        ? { ok: true, body: legacy.body, duplicate: legacy.duplicate ?? false, commandId, eventId: null, idempotencyKey: input.idempotencyKey }
        : legacy;
    }
    if (!legacy.ok) {
      auditCommand({
        commandId, commandType: input.commandType, memoryId: input.memoryId,
        highlightId: input.highlightId ?? null,
        actorUserId: input.actorUserId, idempotencyKey: input.idempotencyKey,
        outcome: "rejected", reason: legacy.http.code, durable: false,
        sourceVersion: input.sourceVersion ?? null,
      });
      return legacy;
    }
    auditCommand({
      commandId, commandType: input.commandType, memoryId: input.memoryId,
      highlightId: input.highlightId ?? null,
      actorUserId: input.actorUserId, idempotencyKey: input.idempotencyKey, fromCandidate: input.fromCandidate,
      outcome: legacy.duplicate ? "duplicate" : "accepted", eventId: null, durable: false,
      sourceVersion: input.sourceVersion ?? null,
    });
    return { ok: true, body: legacy.body, duplicate: legacy.duplicate ?? false, commandId, eventId: null, idempotencyKey: input.idempotencyKey };
  }

  if (input.kernelEnvelopeError) {
    return { ok: false, http: { code: "invalid_payload", message: input.kernelEnvelopeError } };
  }

  const result = await executeMemoryCommand(kernel, {
    commandId,
    memoryId: input.memoryId,
    highlightId: input.highlightId ?? null,
    actorUserId: input.actorUserId,
    idempotencyKey: input.idempotencyKey,
    type: input.commandType,
    payload,
  });

  if (!result.ok) {
    auditCommand({
      commandId, commandType: input.commandType, memoryId: input.memoryId,
      highlightId: input.highlightId ?? null,
      actorUserId: input.actorUserId, idempotencyKey: input.idempotencyKey,
      outcome: "rejected", reason: result.reason,
      sourceVersion: input.sourceVersion ?? null,
      // The kernel wrote its own audit row for every rejection it evaluated.
      // Unavailable calls and duplicate-source SQL errors do not commit an audit
      // row; their application rejection is log-only and says so.
      durable: result.reason !== "MEMORY_KERNEL_UNAVAILABLE" && result.reason !== "MEMORY_ITEM_ALREADY_LINKED",
    });
    return { ok: false, rejection: result };
  }

  auditCommand({
    commandId, commandType: input.commandType, memoryId: result.memoryId,
    highlightId: result.highlightId,
    actorUserId: input.actorUserId, idempotencyKey: input.idempotencyKey, fromCandidate: input.fromCandidate,
    outcome: result.duplicate ? "duplicate" : "accepted", eventId: result.eventId, durable: true,
    sourceVersion: input.sourceVersion ?? null,
  });

  const body = input.fromKernelResult
    ? input.fromKernelResult(result.result)
    : (result.result as T);

  return {
    ok: true,
    body,
    duplicate: result.duplicate,
    commandId,
    eventId: result.eventId,
    idempotencyKey: input.idempotencyKey, taggedUserIds: result.taggedUserIds ?? null,
  };
}

/** The §17 event a command produces. Re-exported so routes need one import. */
export { COMMAND_EVENT };
