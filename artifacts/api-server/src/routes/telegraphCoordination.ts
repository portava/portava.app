/**
 * Telegraph §8 + §9 — the coordination surface.
 *
 *   POST /api/threads/:threadId/coordination
 *        Post a §9.1 quick state, a §8 decision, a vote, a rendezvous, a
 *        commitment, a commitment response, or a §8.1 action proposal.
 *
 *   GET  /api/threads/:threadId/coordination
 *        The thread's live coordination view: §9's derived state for the plan
 *        it is coordinating around, the latest declared status per member,
 *        arrival counts, and the §8 decision / commitment / rendezvous
 *        projections.
 *
 * ── WHAT IS DERIVED AND WHAT IS DECLARED ────────────────────────────────────
 * §9.1's closing rule — "User-declared status must remain distinguishable from
 * system-derived ETA or location-derived estimates" — is the shape of this
 * whole route. Everything under `quickStates` is what a person SAID, carries
 * `provenance: "USER_DECLARED"`, and is never mixed with `state`, which is
 * DERIVED from the plan's own timeline and is labelled as such in the
 * response. There is no field that could hold either.
 *
 * ── AUTHORIZATION ───────────────────────────────────────────────────────────
 * Writes go through `lib/telegraphThreadWrite.ts`, the same four gates as the
 * ordinary send path. Reads require active membership and inherit §14.3's
 * history bound, so a member added yesterday does not get yesterday's
 * decisions.
 */
import { Router } from "express"; import { withholdLocationAcrossBlocks } from "../services/telegraph/locationAcrossBlocks.js"; // PR-TREL-5
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireUser, sendError } from "../lib/http.js"; import { openMeetupsInPages } from "../lib/meetupTripAccess.js"; import { coalescingClient } from "../services/telegraph/coalescedReads.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { logger as rootLogger } from "../lib/logger.js";
import { guardTelegraphThreadWrite, sendThreadWriteRefusal } from "../lib/telegraphThreadWrite.js"; import { boundAnnouncementsForViewer, textOfPayload } from "../domain/telegraph/policies/groupControlsPolicy.js"; import { getServiceClient } from "../lib/supabase.js";
import { emitCoordinationCompleted, publishToThread } from "../lib/telegraphEvents.js"; import { publishMessageCreated } from "../lib/telegraphOutboxDrainScheduler.js"; // census-telegraph T154 (V-TR F1)
import { coordinationActOf, notifyCoordinationAct } from "../services/telegraph/coordinationNotifications.js"; import { createCoordinationSession } from "../services/telegraph/coordinationSessions.js"; import { readSessionRowsThroughCheckpoint } from "../services/telegraph/conversationSnapshots.js"; import { isNeedHelpQuickState, notifySafetySignal } from "../services/telegraph/safetyNotifications.js"; // census-telegraph T155 · wave 5 safety lane: NEED_HELP is §19 P0
import { addCoordinationStep, countCoordinationSteps, STEP_SESSION_GONE, writeThreadEnvelope, type ThreadEnvelopeWriteResult } from "../services/telegraph/threadEnvelopeWrites.js"; import { isFlagEnabled } from "../lib/featureFlags.js"; import { schemaToStamp, type SchemaStampResult } from "../services/telegraph/structuredSchemas.js"; // census-telegraph T429 (wave 5): the coordination write stamps its schema
import { projectCloseout, projectNextStep, projectSharedRides } from "../services/telegraph/coordinationStages.js";
import { SHARED_RIDE_ACTION, findReplayedProposal, proposalAction, rideJoinRefusal } from "../services/telegraph/sharedRideWrites.js"; /* census-telegraph T107 */ import { findEarlierMessage, type EarlierMessage } from "../services/telegraph/messageIdentity.js"; import { isIdempotencyConflict, parseIdempotencyKey } from "../services/telegraphReliability.js"; // a repeated quick state
import {
  COORDINATION_ACTIONS,
  COORDINATION_KINDS,
  derivedCoordinationState,
  latestQuickStates,
  leaveByFor,
  legalNextStates,
  parseCoordinationEnvelope,
  projectAcknowledgements,
  projectCommitment,
  projectConversationSessions,
  projectCoordinationSession,
  projectDecision,
  sessionStateNow,
  threadIsCoordinating,
  validateCoordinationMessage,
  type AnnouncementInputMessage,
  type ConversationCommitment,
  type ConversationDecision,
  type CoordinatedPlan,
  type CoordinationSession,
  type ThreadCoordination,
} from "../services/telegraph/coordination.js";
import type { CoordinationState } from "../services/telegraph/vocabulary.js";
import { parseKindEnvelope } from "../services/telegraph/messageKinds.js";
import { projectSafetyMode, type SafetyInputRow } from "../services/telegraph/safetyMode.js";
import { projectCatchUp, type CatchUpInputRow } from "../services/telegraph/catchUp.js"; import { seatErrorCode, withoutBlockedSeats } from "../lib/circleSeat.js";
import {
  SEMANTIC_LAYERS,
  partitionViolations,
  projectSemanticLayers,
  type LayerInputRow,
} from "../services/telegraph/layers.js";
import {
  applyHistoryWindow,
  historyBoundEnabled,
  membershipSelect,
  visibleFromOf,
  withinWindow,
} from "../services/groupChatHistoryBound.js";

const log = rootLogger.child({ route: "telegraphCoordination" });
const router = Router();

const UUID = /^[0-9a-f-]{36}$/i;

/** How many recent rows the coordination view reads. */
export const COORDINATION_SCAN_LIMIT = 400;

const PostSchema = z.object({
  kind: z.string().min(1).max(40),
  payload: z.unknown(), schema: z.unknown().optional(), /* T429 (wave 5): the schema id a client asks for; with the flag ON it must be the one this server writes for the kind */ clientId: z.unknown().optional(), // read for a quick state only: one id for one press and its repetitions
});

type MemberGate =
  // `viewerId` rides with `visibleFrom` for the reason the bound itself rides
  // in this gate: Q6's exception is (bound, viewer) and a route that took one
  // without the other would apply half a rule. It is the AUTHENTICATED caller,
  // echoed back from the gate that just proved their ACTIVE membership — never
  // anything from the request body or query string.
  | { ok: true; visibleFrom: string | null; lastReadAt: string | null; viewerId: string }
  | { ok: false; code: "forbidden" | "db_error" | "degraded_unavailable"; message: string };

async function memberWindow(
  client: SupabaseClient,
  threadId: string,
  userId: string,
): Promise<MemberGate> {
  const boundOn = await historyBoundEnabled(client);
  const { data, error } = await withoutBlockedSeats(client, { threadId, userId }, client
    .from("message_thread_members")
    .select(membershipSelect("user_id, left_at, last_read_at", boundOn))
    .eq("thread_id", threadId)
    .eq("user_id", userId)
    .maybeSingle());
  if (error) return { ok: false, code: seatErrorCode(error), message: error.message ?? "membership read failed" };
  if (!data || (data as any).left_at !== null) {
    return { ok: false, code: "forbidden", message: "Not an active member of this thread" };
  }
  return {
    ok: true,
    visibleFrom: visibleFromOf(data as any, boundOn),
    lastReadAt: ((data as any).last_read_at ?? null) as string | null,
    viewerId: userId,
  };
}

/**
 * A `messages` row read back as a §6.2 ANNOUNCEMENT, or null.
 *
 * Null for every reason a caller must not be able to tell apart: no row, a row
 * in another thread (the query already binds `thread_id`, and this is the
 * second guard), a tombstone, a message that is not an announcement, an
 * envelope that does not parse, or a row outside this member's §14.3 window.
 * They all answer 404, because "that message exists but you cannot see it" is
 * itself a disclosure.
 */
function readAnnouncementRow(
  row: any,
  visibleFrom: string | null,
  viewerId: string,
): AnnouncementInputMessage | null {
  if (!row) return null;
  if (row.deleted_at != null) return null;
  // Q6: the caller's own earlier announcement is theirs to read back. The
  // tombstone check above and the thread binding in the query both still
  // refuse first, and an announcement by ANOTHER member from before this
  // member's window is still a 404 that cannot be told from "no such row".
  if (!withinWindow(row.created_at, visibleFrom, { senderId: row.sender_id, viewerId })) return null;
  const env = parseKindEnvelope(row.msg_type, row.body);
  if (!env || env.kind !== "ANNOUNCEMENT") return null;
  const payload = env.payload as { title?: unknown; requiresAcknowledgement?: unknown };
  return {
    id: String(row.id),
    sender_id: String(row.sender_id),
    created_at: String(row.created_at),
    title: typeof payload.title === "string" ? payload.title : "",
    requiresAcknowledgement: payload.requiresAcknowledgement === true,
  };
}

/**
 * A `messages` row read back as a §8.1 action PROPOSAL, or null.
 *
 * Two carriers, one meaning: `ACTION_PROPOSAL` is the §8 coordination kind and
 * `ACTION` is §6.2's message kind. Both say "somebody proposed an action and
 * nobody has answered", so both are answerable — refusing one of them would
 * make whether a proposal can be confirmed depend on which route posted it.
 *
 * Null for every reason a caller must not be able to tell apart, exactly as
 * `readAnnouncementRow` is: no row, wrong thread, tombstone, wrong kind,
 * unparseable envelope, or outside this member's §14.3 window.
 */
function readActionProposalRow(row: any, visibleFrom: string | null, viewerId: string): { id: string } | null {
  if (!row) return null;
  if (row.deleted_at != null) return null;
  // Q6, same shape as `readAnnouncementRow` and for the same reason.
  if (!withinWindow(row.created_at, visibleFrom, { senderId: row.sender_id, viewerId })) return null;
  const coord = parseCoordinationEnvelope(row.msg_type, row.body);
  if (coord && coord.kind === "ACTION_PROPOSAL") return { id: String(row.id) };
  const env = parseKindEnvelope(row.msg_type, row.body);
  if (env && env.kind === "ACTION") return { id: String(row.id) };
  return null;
}

type SessionRead =
  | { kind: "ok"; state: CoordinationState; session: CoordinationSession }
  | { kind: "not_found" }
  | { kind: "db_error"; message: string };

/** How many session and transition rows one conversation's session read takes. */
export const SESSION_SCAN_LIMIT = 200;

type ThreadSessionRows =
  | { ok: true; sessions: any[]; transitions: any[]; truncated: boolean }
  | { ok: false; message: string };

/**
 * Every COORDINATION_SESSION and COORDINATION_TRANSITION in one thread, newest
 * first, bounded to this member's §14.3 window.
 *
 * Read by `msg_type` rather than filtered out of a general scan, so a session
 * survives a conversation that is busier than the general scan's cap. The
 * error is CHECKED and returned — a PostgREST rejection RESOLVES, and an
 * unchecked read here would answer "there is no coordination session" for a
 * database that refused to say, which on this surface reads as "the evening is
 * over".
 */
async function readSessionRowsForThread(
  client: SupabaseClient,
  threadId: string,
  visibleFrom: string | null,
  viewerId: string,
): Promise<ThreadSessionRows> {
  let q = client
    .from("messages")
    .select(COORD_COLUMNS)
    .eq("thread_id", threadId)
    .in("msg_type", ["coordination_session", "coordination_transition"])
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(SESSION_SCAN_LIMIT);
  // Q6 in the QUERY because of `SESSION_SCAN_LIMIT`: the scan is capped, so a
  // plain `.gte` spends the cap on rows the member may see and discards the
  // member's own earlier session rows before JavaScript runs. `msg_type`,
  // `thread_id` and `deleted_at IS NULL` stay AND-ed outside the relaxed clause.
  q = applyHistoryWindow(q, visibleFrom, viewerId);
  const { data, error } = await q;
  if (error) return { ok: false, message: error.message ?? "session read failed" };

  const rows = ((data as any[]) ?? []).filter((r) =>
    withinWindow(r.created_at, visibleFrom, { senderId: r.sender_id, viewerId }));
  const sessions: any[] = [];
  const transitions: any[] = [];
  for (const r of rows) {
    const env = parseCoordinationEnvelope(r.msg_type, r.body);
    if (!env) continue;
    if (env.kind === "COORDINATION_SESSION") sessions.push({ ...r, kind: env.kind, payload: env.payload });
    else if (env.kind === "COORDINATION_TRANSITION") transitions.push({ ...r, kind: env.kind, payload: env.payload });
  }
  return { ok: true, sessions, transitions, truncated: rows.length >= SESSION_SCAN_LIMIT };
}

/**
 * The session named by a transition, and the state a new transition must be
 * legal from.
 *
 * Reads the session message and every transition already posted against it,
 * bound to this thread and to this member's §14.3 window, and folds them with
 * the SAME projection the read path uses. Two rules computed by one function is
 * the point: a route that re-derived legality would be a second state machine.
 */
async function readSessionForTransition(
  client: SupabaseClient,
  threadId: string,
  sessionId: string,
  visibleFrom: string | null,
  viewerId: string,
): Promise<SessionRead> {
  const { data: sessionRow, error: sErr } = await client
    .from("messages")
    .select(COORD_COLUMNS)
    .eq("id", sessionId)
    .eq("thread_id", threadId)
    .maybeSingle();
  if (sErr) return { kind: "db_error", message: sErr.message ?? "session read failed" };
  const row = sessionRow as any;
  // Q6: a session the caller themselves opened before they were re-added is
  // theirs to read. A session opened by somebody else stays a 404.
  if (!row || row.deleted_at != null ||
      !withinWindow(row.created_at, visibleFrom, { senderId: row.sender_id, viewerId })) {
    return { kind: "not_found" };
  }
  const env = parseCoordinationEnvelope(row.msg_type, row.body);
  if (!env || env.kind !== "COORDINATION_SESSION") return { kind: "not_found" };

  let q = client
    .from("messages")
    .select(COORD_COLUMNS)
    .eq("thread_id", threadId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(COORDINATION_SCAN_LIMIT);
  // Q6 in the QUERY: `COORDINATION_SCAN_LIMIT` caps this read too.
  q = applyHistoryWindow(q, visibleFrom, viewerId);
  const { data, error } = await q;
  if (error) return { kind: "db_error", message: error.message ?? "transition read failed" };

  const transitions = ((data as any[]) ?? [])
    .filter((r) => withinWindow(r.created_at, visibleFrom, { senderId: r.sender_id, viewerId }))
    .map((r) => {
      const e = parseCoordinationEnvelope(r.msg_type, r.body);
      return e && e.kind === "COORDINATION_TRANSITION"
        ? { id: String(r.id), sender_id: String(r.sender_id), created_at: String(r.created_at), payload: e.payload }
        : null;
    })
    .filter((r): r is any => r !== null);

  const input = {
    id: String(row.id),
    sender_id: String(row.sender_id),
    created_at: String(row.created_at),
    payload: env.payload,
  };
  // A transition's legality is judged against what has been DECLARED, not
  // against the clock: the derived state is deliberately not passed here, so
  // posting one cannot be blocked or unblocked by time passing between the
  // read and the write.
  const session = projectCoordinationSession(input, transitions, null);
  return { kind: "ok", state: sessionStateNow(input, transitions, null), session };
}

// ── POST /api/threads/:threadId/coordination ─────────────────────────────────

router.post(
  "/threads/:threadId/coordination",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;

    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }
    const parsed = PostSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
      return;
    }

    const validated = validateCoordinationMessage(parsed.data.kind, parsed.data.payload);
    if (!validated.ok) {
      sendError(res, "invalid_payload", validated.error);
      return;
    } const schemaStamp = await coordinationSchemaStamp(client, validated.kind, parsed.data.schema); if (!schemaStamp.ok) { sendError(res, "invalid_payload", schemaStamp.error); return; } if (schemaStamp.schemaId) (validated.envelope as { schema?: string }).schema = schemaStamp.schemaId; // T429 (wave 5): before the guard, so a refused schema spends no burst allowance; OFF = the body is byte-for-byte the old envelope

    const isState = validated.kind === "COORDINATION", needsHelp = isNeedHelpQuickState(validated.kind, (validated.envelope as { payload?: unknown }).payload), again = () => findEarlierQuickState(client, { threadId, senderId: user.id, clientId: parsed.data.clientId }, validated); let looked: Promise<EarlierMessage> | undefined; const look = () => (looked ??= again()); const guard = await guardTelegraphThreadWrite(client, threadId, user.id, { safety: needsHelp, sendBucket: needsHelp ? "safety" : "ordinary", /* only a message that was found: a call for help goes on after a failed look-up, and then it counts */ isRepeat: async () => isState && (await look()).kind === "found", groupSend: { contribution: ["ACKNOWLEDGEMENT", "VOTE", "COMMITMENT_RESPONSE", "ACTION_RESPONSE"].includes(validated.kind) ? "response" : "post", text: textOfPayload((validated.envelope as { payload?: unknown }).payload) } }); // OD-TRUST-5: "I need help" is never refused by a Trust restriction
    if (!guard.ok) {
      sendThreadWriteRefusal(res, guard);
      return;
    }

    /**
     * The session the transition below belongs to, as it stood BEFORE this
     * write. Carried out of the gate so the terminal-event emission after the
     * insert does not read the thread a second time — and so `coordination.
     * completed` cannot be emitted for a transition the gate refused.
     */
    let transitionSession: CoordinationSession | null = null, stepWritten: ThreadEnvelopeWriteResult | null = null;

    // §13.1 CREATE_COORDINATION_SESSION. One writer, two doors — see
    // `services/telegraph/coordinationSessions.ts`. It returns early because
    // the generic insert below has no idempotency and would mint a second
    // session on every retry.
    if (validated.kind === "COORDINATION_SESSION") {
      const gate = await memberWindow(client, threadId, user.id);
      if (!gate.ok) {
        sendError(res, gate.code, gate.message);
        return;
      }
      const p = (validated.envelope as any).payload as {
        title: string;
        planObjectId?: string | null;
        note?: string | null;
        idempotencyKey?: string | null;
      };
      const created = await createCoordinationSession(client, {
        threadId,
        actorUserId: user.id,
        title: p.title,
        planObjectId: p.planObjectId ?? null,
        note: p.note ?? null,
        idempotencyKey: String(p.idempotencyKey ?? ""),
        visibleFrom: gate.visibleFrom, schemaId: schemaStamp.schemaId, // T429 (wave 5): the session's own writer stamps it
      });
      if (!created.ok) {
        if (created.code === "db_error") {
          log.error({ threadId, message: created.message }, "coordination session write failed");
        }
        sendError(res, created.code, created.message);
        return;
      }
      if (!created.duplicate) {
        const at = created.session.startedAt;
        const { error: bumpErr } = await client
          .from("message_threads")
          .update({ last_message_at: at, updated_at: at })
          .eq("id", threadId);
        if (bumpErr) {
          log.warn({ err: bumpErr, threadId }, "thread bump after session open failed (session was written)");
        }
      }
      // 200 on a duplicate, 201 on a creation. A client that retried gets the
      // session it asked for and can tell from the status that it already had
      // it, which is what makes the retry safe to make.
      res.status(created.duplicate ? 200 : 201).json({
        id: created.messageId,
        threadId,
        senderId: created.session.startedBy,
        createdAt: created.session.startedAt,
        msgType: "coordination_session",
        subtype: null,
        kind: "COORDINATION_SESSION", ...(schemaStamp.schemaId ? { schema: schemaStamp.schemaId } : {}), // T429 (wave 5): the id the session row was stamped with (flag ON), as the typed-message route echoes it
        duplicate: created.duplicate,
        session: created.session,
      });
      if (!created.duplicate) { void notifyCoordinationAct(getServiceClient() ?? client, { threadId, actorId: user.id, act: "SESSION_STARTED", messageId: created.messageId, nowMs: Date.parse(created.session.startedAt) || Date.now() }, { log }); // census-telegraph T395 (wave 5): §30A.6's COORDINATION cause — the other members are told; never awaited, never fails the write
        void publishMessageCreated(client, threadId, { // T154 (V-TR F1): the drainer owns message.created when fan-out is in force
          type: "message.created",
          payload: {
            messageId: created.messageId,
            senderId: created.session.startedBy,
            msgType: "coordination_session",
            subtype: null,
            createdAt: created.session.startedAt,
          },
        });
      }
      return;
    }

    // §19: an ACKNOWLEDGEMENT must name an ANNOUNCEMENT this member can
    // actually see, in THIS thread, that ASKED to be acknowledged. Without
    // this check the kind would be a free-text pointer: a client could
    // acknowledge a message id from another conversation, or manufacture an
    // acknowledgement of a notice nobody was asked to acknowledge, and the
    // projection would faithfully report it.
    if (validated.kind === "ACKNOWLEDGEMENT") {
      const targetId = String((validated.envelope as any).payload.announcementMessageId);
      const gate = await memberWindow(client, threadId, user.id);
      if (!gate.ok) {
        sendError(res, gate.code, gate.message);
        return;
      }
      const { data: target, error: targetErr } = await client
        .from("messages")
        .select("id, thread_id, sender_id, created_at, deleted_at, msg_type, body")
        .eq("id", targetId)
        .eq("thread_id", threadId)
        .maybeSingle();
      if (targetErr) {
        log.error({ threadId, targetId, message: targetErr.message }, "announcement read failed");
        sendError(res, "db_error", "Could not read the announcement");
        return;
      }
      const announcement = readAnnouncementRow(target, gate.visibleFrom, gate.viewerId);
      if (!announcement) {
        sendError(res, "not_found", "No such announcement in this conversation");
        return;
      }
      if (!announcement.requiresAcknowledgement) {
        sendError(
          res,
          "invalid_payload",
          "That announcement did not ask to be acknowledged. Acknowledgement is for operational " +
            "changes that need a person to confirm they saw them (§19); a notice that did not ask " +
            "for one is answered by reading it.",
        );
        return;
      }
    }

    // §9: a COORDINATION_TRANSITION must name a session IN THIS THREAD and must
    // be an arrow §9's diagram actually has. Refusing at post time is what
    // makes the state machine a rule rather than a suggestion — a projection
    // that merely marked the row `applied: false` after the fact would let a
    // client show CANCELLED -> ACTIVE optimistically and be contradicted on the
    // next read.
    for (let round = 0; validated.kind === "COORDINATION_TRANSITION"; round += 1) { // again when another step came between the reading and the writing
      const payload = (validated.envelope as any).payload as {
        sessionId: string;
        to: string;
        idempotencyKey?: string | null;
        expectedVersion?: number | null;
      };
      const gate = await memberWindow(client, threadId, user.id);
      if (!gate.ok) {
        sendError(res, gate.code, gate.message);
        return;
      } const seen = await countCoordinationSteps(client, threadId); // before the reading below, so that no step is missed
      const session = !seen.ok ? { kind: "db_error" as const, message: seen.message } : await readSessionForTransition(client, threadId, payload.sessionId, gate.visibleFrom, gate.viewerId);
      if (session.kind === "db_error") {
        log.error({ threadId, message: session.message }, "session read failed");
        sendError(res, "db_error", "Could not read that coordination session");
        return;
      }
      if (session.kind === "not_found") {
        sendError(res, "not_found", "No such coordination session in this conversation");
        return;
      }

      // §17.2 — a RETRY is answered with the state the first attempt produced,
      // BEFORE the machine is consulted. Order matters: checked after the
      // legality gate, a retried COMPLETE would be refused as "this session is
      // COMPLETE, §9 allows nothing" — telling a client its own successful
      // command had failed, which is the worst of the three possible answers.
      const retryKey = payload.idempotencyKey ?? null;
      if (retryKey !== null && session.session.transitions.some((t) => t.idempotencyKey === retryKey)) {
        res.status(200).json({
          duplicate: true,
          threadId,
          kind: "COORDINATION_TRANSITION",
          sessionId: payload.sessionId,
          state: session.session.state,
          version: session.session.version,
        });
        return;
      }

      // Optimistic concurrency, in the trip kernel's shape. ABSENT means "I did
      // not look", which stays legal; PRESENT and stale is a 409 naming both
      // numbers, because the useful answer to "your view is old" is how old.
      if (payload.expectedVersion != null && payload.expectedVersion !== session.session.version) {
        res.status(409).json({
          error: "conflict",
          reason: "TELEGRAPH_COORDINATION_VERSION_CONFLICT",
          message:
            "Somebody else changed this meeting since you looked at it. Look at it again, then decide.",
          currentVersion: session.session.version,
          expectedVersion: payload.expectedVersion,
          state: session.session.state,
        });
        return;
      }

      const from = session.state;
      if (!legalNextStates(from).includes(payload.to as any)) {
        const allowed = legalNextStates(from); // §9
        res.status(400).json({
          error: "invalid_payload",
          message: allowed.length > 0
            ? "This step is not possible yet. Look at the meeting again to see where it stands."
            : "This meeting is already closed.",
          state: from,
          allowed,
        });
        return;
      }
      transitionSession = session.session; const step = await addCoordinationStep(getServiceClient() ?? client, { threadId, senderId: user.id, sessionId: payload.sessionId, envelope: validated.envelope, subtype: validated.subtype, seen: seen.ok ? seen.steps : null }, log); if (step !== "changed") { stepWritten = step; break; }
      if (round >= 9) { sendError(res, "degraded_unavailable", "This meeting is changing right now. Please try again shortly."); return; } } if (stepWritten?.ok === false && stepWritten.code === STEP_SESSION_GONE) { sendError(res, "not_found", "No such coordination session in this conversation"); return; }

    // §8.2: an ACTION_RESPONSE must name an action proposal this member can
    // actually see, IN THIS THREAD. Without this the kind would be a free-text
    // pointer and §2.3's PLAN layer could be emptied by answering a message id
    // from another conversation — the same hole the ACKNOWLEDGEMENT check
    // above closes, and it is closed the same way.
    if (validated.kind === "ACTION_RESPONSE") {
      const targetId = String((validated.envelope as any).payload.actionMessageId);
      const gate = await memberWindow(client, threadId, user.id);
      if (!gate.ok) {
        sendError(res, gate.code, gate.message);
        return;
      }
      const { data: target, error: targetErr } = await client
        .from("messages")
        .select("id, thread_id, sender_id, created_at, deleted_at, msg_type, body")
        .eq("id", targetId)
        .eq("thread_id", threadId)
        .maybeSingle();
      if (targetErr) {
        log.error({ threadId, targetId, message: targetErr.message }, "action proposal read failed");
        sendError(res, "db_error", "Could not read the action");
        return;
      }
      if (!readActionProposalRow(target, gate.visibleFrom, gate.viewerId)) {
        sendError(res, "not_found", "No such action proposal in this conversation");
        return;
      }
      // T107: JOINING a shared ride is refused across a block with the
      // proposer or any rider, in either direction — the write guard checks a
      // block only in a 1:1 thread. Leaving (DECLINED) is never refused.
      if (
        (validated.envelope as any).payload.response === "CONFIRMED" &&
        proposalAction(target) === SHARED_RIDE_ACTION
      ) {
        const refusal = await rideJoinRefusal(client, getServiceClient() ?? client, {
          threadId,
          joinerId: user.id,
          proposal: { id: String((target as any).id), sender_id: String((target as any).sender_id), created_at: String((target as any).created_at) },
        });
        if (refusal) {
          sendError(res, refusal.code, refusal.message);
          return;
        }
      }
    }

    // T107: an action proposal is idempotent on its key — a replay returns the
    // proposal (for a SPLIT_RIDE, the ride) that already exists, and a ride
    // without a key is refused because its retry could not be recognised. The
    // key is the request identity: stored in `messages.idempotency_key` (NOT in
    // the body), unique per (thread, sender) by `messages_idempotency_uniq`, so
    // the database — not this read — decides which of N simultaneous requests
    // writes the ride. The read below is the cheap answer for a sequential
    // retry; the 23505 branch after the insert is the answer for the race.
    let proposalKey: string | null = null;
    /** Answer with the ride this identity already holds; false when the caller must not be handed one. */
    const answerReplay = async (key: string): Promise<"answered" | "none" | "refused" | "column_absent"> => {
      const replay = await findReplayedProposal(client, { threadId, senderId: user.id, idempotencyKey: key });
      if (replay.ok && replay.columnAbsent) return "column_absent";
      if (!replay.ok) {
        log.error({ threadId, message: replay.message }, "action proposal replay lookup failed");
        sendError(res, "db_error", "Could not check whether this proposal was already made");
        return "refused";
      }
      if (replay.foreign) {
        // The identity is held by something that is not a live proposal of
        // this caller's: refuse without describing it.
        sendError(res, "conflict", "This proposal could not be sent. Please make it again.");
        return "refused";
      }
      if (!replay.existing) return "none";
      const e = replay.existing as any;
      res.status(200).json({
        id: String(e.id),
        threadId: String(e.thread_id),
        senderId: String(e.sender_id),
        createdAt: String(e.created_at),
        msgType: String(e.msg_type),
        subtype: (e.subtype ?? null) as string | null,
        kind: validated.kind,
        duplicate: true,
      });
      return "answered";
    };
    let envelopeToWrite: unknown = validated.envelope;
    if (validated.kind === "ACTION_PROPOSAL") {
      const env = validated.envelope as { payload: { action: string; idempotencyKey?: string | null } };
      const key = env.payload.idempotencyKey ?? null;
      if (key === null && env.payload.action === SHARED_RIDE_ACTION) {
        sendError(
          res,
          "invalid_payload",
          "idempotencyKey is required for a shared ride (1-200 chars), so that a retry returns the ride " +
            "it already created instead of proposing a second one.",
        );
        return;
      }
      if (key !== null) {
        const before = await answerReplay(key);
        if (before === "answered" || before === "refused") return;
        // 2810's column is absent on this database (production until the owner
        // presses 2810): the identity cannot be stored or enforced, so the
        // proposal is written exactly as before #685 — no key column, no
        // database-enforced replay — and the fallback is LOGGED, never silent.
        if (before === "column_absent") {
          log.warn(
            { threadId, reason: "T107_IDENTITY_COLUMN_ABSENT" },
            "ride proposal written WITHOUT database-enforced identity: messages.idempotency_key is absent (2810 not applied)",
          );
        } else {
          proposalKey = key;
        }
        // The key lives in its column; the body carries the proposal only.
        const { idempotencyKey: _key, ...payload } = env.payload;
        envelopeToWrite = { ...env, payload };
      }
    }

    const earlier: EarlierMessage = isState ? await look() : { kind: "none", key: null }; if (earlier.kind === "found") { answerEarlierQuickState(res, earlier.row); return; } if (earlier.kind === "refused") { log.warn({ err: earlier.err, threadId, code: earlier.code }, "repeated quick state not answered"); if (!needsHelp || earlier.code !== "degraded_unavailable") { sendError(res, earlier.code, earlier.message); return; } } const stateKey = earlier.kind === "none" ? earlier.key : isState ? parseIdempotencyKey(parsed.data.clientId) : null; // the app repeats a state whose answer was lost under the same clientId and gets the first one, without a second message or alert; a call for help goes on when only the look-up failed, and the unique index still stops a second copy
    // §13.1 — the ONE writer this route and the command bus share (services/telegraph/threadEnvelopeWrites.ts): insert, thread bump and
    // `message.created`, identically from either door.
    const written = stepWritten ?? await writeThreadEnvelope(client, {
      threadId,
      senderId: user.id,
      envelope: envelopeToWrite,
      msgType: validated.msgType,
      subtype: validated.subtype,
      nowMs: Date.now(),
      idempotencyKey: proposalKey ?? stateKey,
    }, log);
    if (!written.ok) { if (stateKey !== null && isIdempotencyConflict(written)) { const won = await again(); if (won.kind === "found") { answerEarlierQuickState(res, won.row); return; } if (won.kind === "refused" && won.code === "conflict") { sendError(res, won.code, won.message); return; } } // two at once: the index lets one win, and the other is answered with it; if that one cannot be read, the 500 below says "not known", since it is in the chat
      // T107: lost the race to a simultaneous request with the same identity.
      // Hand back the ride that won — only to a caller who is still a member
      // (re-checked now, after the conflict) and only when it is their own
      // live proposal (findReplayedProposal is scoped to them as sender).
      if (proposalKey !== null && written.code === "23505") {
        const still = await memberWindow(client, threadId, user.id);
        if (!still.ok) {
          sendError(res, still.code, still.message);
          return;
        }
        const answered = await answerReplay(proposalKey);
        if (answered === "answered" || answered === "refused") return;
        sendError(res, "conflict", "This proposal could not be sent. Please make it again.");
        return;
      }
      log.error({ threadId, kind: parsed.data.kind, message: written.message }, "coordination insert failed");
      sendError(res, "db_error", written.message);
      return;
    }

    const m = written.row;
    res.status(201).json({
      id: m.id,
      threadId: m.thread_id,
      senderId: m.sender_id,
      createdAt: m.created_at,
      msgType: m.msg_type,
      subtype: m.subtype,
      kind: validated.kind, ...(schemaStamp.schemaId ? { schema: schemaStamp.schemaId } : {}), // T429 (wave 5): the stamped id (flag ON); absent while the flag is off
    });

    { const act = coordinationActOf(validated.kind, (validated.envelope as { payload?: unknown }).payload); if (act) void notifyCoordinationAct(getServiceClient() ?? client, { threadId, actorId: user.id, act, messageId: String(m.id), nowMs: Date.parse(String(m.created_at)) || Date.now() }, { log }); /* census-telegraph T395 (wave 5): a §9.1 quick state tells the other members (NEED_HELP is SAFETY, not this cause) */ else if (isNeedHelpQuickState(validated.kind, (validated.envelope as { payload?: unknown }).payload)) void notifySafetySignal(getServiceClient() ?? client, { threadId, senderId: user.id, messageId: String(m.id), signal: "need_help", nowMs: Date.parse(String(m.created_at)) || Date.now() }, { log }); /* wave 5 safety lane: NEED_HELP tells the other members as §19 P0 — no mute silences it */ } // §13.2 `coordination.completed`. Emitted from the ARROW that was just
    // accepted rather than from a re-read: the gate above proved this
    // transition legal from `transitionSession`'s state, so a terminal `to` is
    // a terminal session and no second read can disagree with the write that
    // just happened. Both of §9's terminal states fire it — see the emitter.
    if (validated.kind === "COORDINATION_TRANSITION" && transitionSession) {
      const to = (validated.envelope as any).payload.to as CoordinationState;
      if (to === "COMPLETE" || to === "CANCELLED") {
        void emitCoordinationCompleted(client, threadId, {
          sessionId: transitionSession.sessionId,
          terminalState: to,
          endedAt: String(m.created_at),
          declaredBy: String(m.sender_id),
          reason: ((validated.envelope as any).payload.reason ?? null) as string | null,
        });
      }
    }
  }),
);

/** What a client may post here, and which §8.1 actions this route carries. */
router.get(
  "/telegraph/coordination-kinds",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    res.status(200).json({
      kinds: COORDINATION_KINDS,
      actions: COORDINATION_ACTIONS,
      /**
       * The other seven §8.1 actions are not missing: each is owned by a
       * canonical surface and goes through it. Naming them here keeps a
       * reader from concluding this route is the whole of §8.1.
       */
      actionsOwnedElsewhere: {
        ADD_TO_TRIP: "the trip wishlist picker",
        CREATE_PLAN: "the meetup creation sheet",
        JOIN_PLAN: "meetup RSVP",
        LEAVE_PLAN: "meetup RSVP",
        VOTE: "meetup time-option votes, and DECISION/VOTE here for free-form questions",
        SHARE_PLACE: "POST /threads/:id/share (§5)",
        CHECK_IN_SAFE: "the §6.2 SAFETY message kind",
      },
    });
  }),
);

// ── GET /api/threads/:threadId/coordination ──────────────────────────────────

const COORD_COLUMNS = "id, sender_id, created_at, deleted_at, msg_type, subtype, body";

router.get(
  "/threads/:threadId/coordination",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;

    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }

    const gate = await memberWindow(client, threadId, user.id);
    if (!gate.ok) {
      sendError(res, gate.code, gate.message);
      return;
    }

    let q = client
      .from("messages")
      .select(COORD_COLUMNS)
      .eq("thread_id", threadId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(COORDINATION_SCAN_LIMIT);
    // Q6 in the QUERY. Every one of these scans is CAPPED, so the plain
    // `.gte` discards rows in PostgREST before any filter runs: relaxing only
    // `withinWindow` would leave this surface exactly as it is today. The
    // relaxed clause is the window ONLY — `thread_id`, `deleted_at IS NULL`
    // and the ordering stay AND-ed outside it, and active membership was
    // already proved by `memberWindow` above.
    q = applyHistoryWindow(q, gate.visibleFrom, gate.viewerId);

    const { data, error } = await q;
    if (error) {
      log.error({ threadId, message: error.message }, "coordination read failed");
      sendError(res, "db_error", "Could not read this conversation's coordination state");
      return;
    }

    const rows = ((data as any[]) ?? []).filter((r) =>
      withinWindow(r.created_at, gate.visibleFrom, { senderId: r.sender_id, viewerId: gate.viewerId }));

    const parsedRows = rows
      .map((r) => {
        const env = parseCoordinationEnvelope(r.msg_type, r.body);
        return env ? { ...r, kind: env.kind, payload: env.payload } : null;
      })
      .filter((r): r is any => r !== null);

    /**
     * §14.2's re-authorization on the READ, applied to the live participant
     * view. A member who has left the conversation is not on their way to
     * anything; their declared status must stop counting. The roster is read
     * here rather than inferred, and `rosterKnown: false` when the read fails —
     * an unreadable roster must not silently become "everybody is still here",
     * and must not become "nobody is" either. See `latestQuickStates`.
     */
    const { data: roster, error: rosterErr } = await client
      .from("message_thread_members")
      .select("user_id")
      .eq("thread_id", threadId)
      .is("left_at", null);
    if (rosterErr) {
      log.warn(
        { threadId, message: rosterErr.message },
        "coordination roster read failed; quick states are NOT re-authorized and the response says so",
      );
    }
    const activeMemberIds = rosterErr
      ? null
      : new Set(((roster as any[]) ?? []).map((r) => String(r.user_id)));

    const quickRows = parsedRows.filter((r) => r.kind === "COORDINATION");
    const quickStates = latestQuickStates(quickRows, activeMemberIds);

    const decisionRows = parsedRows.filter((r) => r.kind === "DECISION");
    const voteRows = parsedRows.filter((r) => r.kind === "VOTE");
    const commitmentRows = parsedRows.filter((r) => r.kind === "COMMITMENT");
    const responseRows = parsedRows.filter((r) => r.kind === "COMMITMENT_RESPONSE");
    const rendezvousRows = parsedRows.filter((r) => r.kind === "RENDEZVOUS");

    const nowDate = new Date();
    const nowMs = nowDate.getTime();

    const decisions: ConversationDecision[] = [];
    for (const d of decisionRows) {
      const projected = projectDecision(d, voteRows, nowMs);
      if (projected) decisions.push(projected);
    }
    const commitments: ConversationCommitment[] = [];
    for (const c of commitmentRows) {
      const projected = projectCommitment(c, responseRows, nowMs);
      if (projected) commitments.push(projected);
    }

    // The plan the thread is coordinating around: the soonest meetup whose
    // chat thread this is. A thread with no plan has no coordination state,
    // which is different from having one that is PREPARING.
    // Only plans this person may open: a hidden one is not named and does not take the place of theirs. Not yet over
    // first, soonest first; only when there is none of those, the last one that is over.
    let plan: CoordinatedPlan | null = null; const nowIso = nowDate.toISOString();
    const firstOpen = (when: "gte" | "lt") => openMeetupsInPages<any>(
      coalescingClient(client), user.id, 1, (from, to) => client
      .from("meetups")
      .select("id, title, starts_at, ends_at, status, trip_id, creator_id, visibility, circle_owner_id")
      .eq("chat_thread_id", threadId).not("starts_at", "is", null)
      .or(`ends_at.${when}.${nowIso},and(ends_at.is.null,starts_at.${when}.${nowIso})`)
      .order("starts_at", { ascending: when === "gte" }).order("id", { ascending: true }).range(from, to));
    let found = await firstOpen("gte");
    if ("open" in found && found.ended && found.open.length === 0) found = await firstOpen("lt");

    const chosen = "open" in found ? found.open[0] ?? null : null;
    const planKnown = "open" in found && (chosen !== null || found.ended); // the bound reached without an open one is not "no plan"
    if (!planKnown) {
      log.warn({ threadId, message: "unread" in found ? found.unread : "page bound reached" }, "no open meetup found before the reads ended; coordination state omitted");
    } else if (chosen) {
      plan = {
        objectId: chosen.id as string,
        title: (chosen.title as string) ?? "Plan",
        startsAt: (chosen.starts_at as string) ?? null,
        endsAt: (chosen.ends_at as string) ?? null,
        status: (chosen.status as string) ?? null,
      };
    }

    const state = plan ? derivedCoordinationState(plan, nowMs) : null;

    // §8's CoordinationSession. The newest open session wins; a thread that
    // held two evenings' sessions shows the one still running rather than the
    // first one ever opened.
    /**
     * The session is read by KIND, not taken from the generic scan above.
     *
     * The scan is the newest `COORDINATION_SCAN_LIMIT` messages of any kind. In
     * a busy crew thread that is perhaps an hour of conversation, and a session
     * opened before it falls out of the window — so the coordination panel
     * VANISHES mid-evening, exactly when it is being used, and comes back if
     * the chat goes quiet. §12 calls a coordination session "temporary active
     * real-world coordination state"; temporary means until it ends, not until
     * four hundred messages have gone past.
     *
     * A second query bounded to the two session kinds fixes it without storing
     * anything: `SESSION_SCAN_LIMIT` transitions is far more than one evening
     * produces, and the bound is reported rather than assumed.
     */
    const sessionRead = await readSessionRowsSnapshotAware(client, threadId, gate.visibleFrom, gate.viewerId); // census-telegraph T155: through the §12 checkpoint when telegraph_conversation_snapshots_enabled (file foot)
    if (!sessionRead.ok) {
      log.error({ threadId, message: sessionRead.message }, "coordination session read failed");
      sendError(res, "db_error", "Could not read this conversation's coordination state");
      return;
    }
    const transitionRows = sessionRead.transitions;
    const projectedSessions = projectConversationSessions(
      sessionRead.sessions,
      transitionRows,
      state,
    );
    const sessions = projectedSessions.sessions;
    const session: CoordinationSession | null =
      sessions.find((sn) => sn.endedAt === null) ?? sessions[0] ?? null;

    const view: ThreadCoordination = {
      threadId,
      generatedAt: nowDate.toISOString(),
      plan: plan ? { ...plan, leaveByAt: leaveByFor(plan) } : null,
      state,
      coordinating: threadIsCoordinating(state),
      legalNext: state ? legalNextStates(state) : [],
      quickStates,
      arrivedCount: quickStates.filter((q2) => q2.state === "ARRIVED").length,
      onMyWayCount: quickStates.filter((q2) => q2.state === "ON_MY_WAY").length,
      session,
      rosterKnown: activeMemberIds !== null, planKnown,
      decisions,
      commitments,
      rendezvous: rendezvousRows.map((r) => ({
        messageId: r.id as string,
        setBy: r.sender_id as string,
        at: r.created_at as string,
        payload: r.payload,
      })),
    };

    // §9's per-state cells nothing else produced: Active's NEXT STEP,
    // Returning's SHARED TRANSPORT and Complete's CLOSEOUT. Pure projections
    // over the rows already read above — see services/telegraph/coordinationStages.ts.
    const stages = {
      nextStep: projectNextStep({ state, plan: view.plan, decisions, commitments, rendezvous: view.rendezvous, nowMs }),
      sharedRides: projectSharedRides(
        parsedRows.filter((r) => r.kind === "ACTION_PROPOSAL"),
        parsedRows.filter((r) => r.kind === "ACTION_RESPONSE"),
        activeMemberIds,
      ),
      closeout: projectCloseout({ state, plan, arrivedCount: view.arrivedCount, nowMs }),
    };

    res.status(200).json({
      coordination: { ...view, ...stages },
      /**
       * §9.1, stated in the response rather than only in a comment: every
       * entry in `quickStates` is what a person SAID. `state` is DERIVED from
       * the plan's timeline. The two never merge.
       */
      stateProvenance: "DERIVED_FROM_PLAN_TIMELINE",
      scanned: rows.length,
      /**
       * §17.2's retries, made visible rather than silently swallowed. A
       * non-empty list means two rows carried one idempotency key and the later
       * one is inert. An operator watching this number is watching for a client
       * whose retry logic has gone wrong.
       */
      duplicateSessionIds: projectedSessions.duplicateSessionIds,
      /** The session read's own bound, stated separately from the message scan. */
      sessionScanTruncated: sessionRead.truncated, sessionSnapshot: sessionRead.snapshot, // census-telegraph T155: whether the fold read a §12 checkpoint, and why not
    });
  }),
);

// ── GET /api/threads/:threadId/announcements ─────────────────────────────────

/**
 * §19's acknowledgement state, per announcement in this thread.
 *
 * WHY IT IS A SEPARATE ROUTE from the coordination view: an announcement is a
 * §6.2 message kind, not a §8/§9 object, and folding it into
 * `ThreadCoordination` would say a thread with an unacknowledged notice is
 * "coordinating", which it is not.
 *
 * `outstanding` is computed from the thread's ACTIVE roster, read here rather
 * than inferred, and it is NULL when that read fails — a degraded roster must
 * not render as "everybody has acknowledged".
 */
router.get(
  "/threads/:threadId/announcements",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;

    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }

    const gate = await memberWindow(client, threadId, user.id);
    if (!gate.ok) {
      sendError(res, gate.code, gate.message);
      return;
    }

    let q = client
      .from("messages")
      .select(COORD_COLUMNS)
      .eq("thread_id", threadId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(COORDINATION_SCAN_LIMIT);
    // Q6 in the QUERY. Every one of these scans is CAPPED, so the plain
    // `.gte` discards rows in PostgREST before any filter runs: relaxing only
    // `withinWindow` would leave this surface exactly as it is today. The
    // relaxed clause is the window ONLY — `thread_id`, `deleted_at IS NULL`
    // and the ordering stay AND-ed outside it, and active membership was
    // already proved by `memberWindow` above.
    q = applyHistoryWindow(q, gate.visibleFrom, gate.viewerId);

    const { data, error } = await q;
    if (error) {
      log.error({ threadId, message: error.message }, "announcement read failed");
      sendError(res, "db_error", "Could not read this conversation's announcements");
      return;
    }

    const rows = ((data as any[]) ?? []).filter((r) =>
      withinWindow(r.created_at, gate.visibleFrom, { senderId: r.sender_id, viewerId: gate.viewerId }));

    const announcements: AnnouncementInputMessage[] = [];
    const acknowledgements: Array<{ id: string; sender_id: string; created_at: string; payload: unknown }> = [];
    for (const r of rows) {
      const ann = readAnnouncementRow(r, gate.visibleFrom, gate.viewerId);
      if (ann) {
        announcements.push(ann);
        continue;
      }
      const env = parseCoordinationEnvelope(r.msg_type, r.body);
      if (env && env.kind === "ACKNOWLEDGEMENT") {
        acknowledgements.push({
          id: r.id as string,
          sender_id: r.sender_id as string,
          created_at: r.created_at as string,
          payload: env.payload,
        });
      }
    }

    // The roster. A failed read leaves it undefined so `outstanding` is null.
    let memberIds: string[] | undefined;
    const { data: members, error: memberErr } = await client
      .from("message_thread_members")
      .select("user_id, left_at")
      .eq("thread_id", threadId)
      .is("left_at", null);
    if (memberErr) {
      log.warn({ threadId, message: memberErr.message }, "roster read failed; outstanding omitted");
    } else {
      memberIds = ((members as any[]) ?? []).map((m) => String(m.user_id));
    }

    res.status(200).json({
      threadId,
      announcements: await boundAnnouncementsForViewer(client, getServiceClient() ?? client, threadId, user.id, memberIds, projectAcknowledgements( // §30A.12 bounded acknowledgement in a LARGE_GROUP (lane T-GRP); unchanged otherwise
        [...announcements].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at)),
        acknowledgements,
        memberIds,
      )),
      /**
       * §19, stated in the response: an acknowledgement is something a person
       * PRESSED. `message_thread_members.last_read_at` is not read on this
       * path and cannot become one.
       */
      derivedFrom: "ACKNOWLEDGEMENT_MESSAGES_ONLY",
      rosterKnown: memberIds !== undefined,
      scanned: rows.length,
    });
  }),
);

// ── GET /api/threads/:threadId/layers ────────────────────────────────────────

/**
 * §2.3 — the conversation's three semantic LAYERS for this viewer.
 *
 * census-telegraph T11 records that ACTION and ANNOUNCEMENT are a genuinely
 * different class of stream item and that this is still not a layer:
 * "unresolved actions are interleaved with conversation rather than
 * separated". This route is the separation, decided on the server so two
 * clients cannot disagree about what is still open.
 *
 * The response PARTITIONS the thread: an id in `plan` or `now` is not in
 * `talk`, and a PLAN item that has been resolved is back in `talk` where it
 * belongs as history. `partitionViolations` is asserted here rather than only
 * in the test, because the guarantee is what the caller is being sold.
 *
 * PER VIEWER, and it says so in the response. An announcement waiting on an
 * acknowledgement is open for the people who have not pressed the button and
 * closed for those who have; there is no viewer-independent answer, and
 * pretending otherwise would put a resolved item back in somebody's layer.
 */
router.get(
  "/threads/:threadId/layers",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;

    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }

    const gate = await memberWindow(client, threadId, user.id);
    if (!gate.ok) {
      sendError(res, gate.code, gate.message);
      return;
    }

    let q = client
      .from("messages")
      .select(COORD_COLUMNS)
      .eq("thread_id", threadId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(COORDINATION_SCAN_LIMIT);
    // Q6 in the QUERY. Every one of these scans is CAPPED, so the plain
    // `.gte` discards rows in PostgREST before any filter runs: relaxing only
    // `withinWindow` would leave this surface exactly as it is today. The
    // relaxed clause is the window ONLY — `thread_id`, `deleted_at IS NULL`
    // and the ordering stay AND-ed outside it, and active membership was
    // already proved by `memberWindow` above.
    q = applyHistoryWindow(q, gate.visibleFrom, gate.viewerId);

    const { data: rawRows, error } = await q; const data = rawRows ? (await withholdLocationAcrossBlocks(client, gate.viewerId, rawRows as any[])).rows : rawRows; // PR-TREL-5 (§76): a location across a block reaches no projection
    if (error) {
      log.error({ threadId, message: error.message }, "layers read failed");
      sendError(res, "db_error", "Could not read this conversation's layers");
      return;
    }

    const rows = ((data as any[]) ?? []).filter((r) =>
      withinWindow(r.created_at, gate.visibleFrom, { senderId: r.sender_id, viewerId: gate.viewerId }));

    const projection = projectSemanticLayers({
      threadId,
      viewerId: user.id,
      rows: rows as LayerInputRow[],
      nowMs: Date.now(),
    });

    const violations = partitionViolations(projection);
    if (violations.length > 0) {
      // Unreachable by construction; served as a 500 rather than as a response
      // that quietly breaks the one promise this surface makes.
      log.error({ threadId, violations }, "semantic layers are not a partition");
      sendError(res, "db_error", "Could not compute this conversation's layers");
      return;
    }

    res.status(200).json({
      threadId: projection.threadId,
      generatedAt: projection.generatedAt,
      layers: SEMANTIC_LAYERS,
      plan: projection.plan,
      now: projection.now,
      talk: projection.talk,
      /**
       * §2.3 stated in the response, not only in this file: the three
       * collections are disjoint and their union is every message scanned, so
       * a client that renders PLAN above the stream is not double-drawing.
       */
      partitioned: true,
      /** §19: PLAN is answered per person, so this answer is about one. */
      viewerId: projection.viewerId,
      scanned: rows.length,
      truncated: rows.length >= COORDINATION_SCAN_LIMIT,
    });
  }),
);

// ── GET /api/threads/:threadId/catch-up ──────────────────────────────────────

/** How many recent rows a catch-up reads. */
export const CATCH_UP_SCAN_LIMIT = 400;

/**
 * §20 — "what did I miss", for one viewer of one conversation.
 *
 * census-telegraph T267 is §20's Compass row: "Authorized thread context,
 * meeting/recommendation tools, catch-up." The thread context and the tools
 * exist (T245-T251); the catch-up did not, and this is its server half.
 *
 * ── WHY IT IS NOT A SUMMARY ─────────────────────────────────────────────────
 * §18.3 forbids the obvious implementation in so many words — Compass "cannot
 * … silently create canonical plans from uncertain prose." Every item in the
 * response is a COUNT or a TYPED object some route already validated on the
 * way in, and the response says so (`inferredFromProse: false`) rather than
 * this file promising it in a comment.
 *
 * ── THE SAME BOUNDS EVERY OTHER READ HERE APPLIES ───────────────────────────
 * Membership-gated, §14.3-windowed, tombstones excluded, and an unreadable
 * `messages` answers 500. "Nothing happened while you were away" is the single
 * worst plausible-empty-state this surface could produce, so it is never
 * produced by a failed read.
 */
router.get(
  "/threads/:threadId/catch-up",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;

    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }

    const gate = await memberWindow(client, threadId, user.id);
    if (!gate.ok) {
      sendError(res, gate.code, gate.message);
      return;
    }

    let q = client
      .from("messages")
      .select(COORD_COLUMNS)
      .eq("thread_id", threadId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(CATCH_UP_SCAN_LIMIT);
    // Q6 in the QUERY. Every one of these scans is CAPPED, so the plain
    // `.gte` discards rows in PostgREST before any filter runs: relaxing only
    // `withinWindow` would leave this surface exactly as it is today. The
    // relaxed clause is the window ONLY — `thread_id`, `deleted_at IS NULL`
    // and the ordering stay AND-ed outside it, and active membership was
    // already proved by `memberWindow` above.
    q = applyHistoryWindow(q, gate.visibleFrom, gate.viewerId);

    const { data: rawRows, error } = await q; const data = rawRows ? (await withholdLocationAcrossBlocks(client, gate.viewerId, rawRows as any[])).rows : rawRows; // PR-TREL-5 (§76): a location across a block reaches no projection
    if (error) {
      log.error({ threadId, message: error.message }, "catch-up read failed");
      sendError(res, "db_error", "Could not read this conversation");
      return;
    }

    const rows = ((data as any[]) ?? []).filter((r) =>
      withinWindow(r.created_at, gate.visibleFrom, { senderId: r.sender_id, viewerId: gate.viewerId }));

    const projection = projectCatchUp({
      threadId,
      viewerId: user.id,
      rows: rows as CatchUpInputRow[],
      lastReadAt: gate.lastReadAt,
      windowFrom: gate.visibleFrom,
      nowMs: Date.now(),
    });

    res.status(200).json({
      ...projection,
      /**
       * Every bound this answer was computed under, stated. A catch-up that
       * scanned the cap and stopped must not read as "that is everything".
       */
      scanned: rows.length,
      truncated: rows.length >= CATCH_UP_SCAN_LIMIT,
      windowFrom: gate.visibleFrom,
    });
  }),
);

// ── GET /api/me/commitments ──────────────────────────────────────────────────

/** How many of the caller's threads one cross-thread query will join across. */
export const COMMITMENTS_MAX_THREADS = 200;
/** How many commitment-shaped rows that query will scan. */
export const COMMITMENTS_SCAN_LIMIT = 1000;
/** How far back "what have I agreed to" looks by default. */
export const COMMITMENTS_DEFAULT_DAYS = 90;

/**
 * §8's ConversationCommitment, listed ACROSS the caller's conversations.
 *
 * census-telegraph T84: the per-thread projection answers who agreed to what,
 * by when and whether it was completed, and "stays W for a reason worth
 * stating: a projection over one thread's messages is not a queryable store,
 * so 'what have I agreed to this week' cannot be answered across threads. The
 * spec's Object row implies something a surface can list."
 *
 * This is that list, and it is built from the SAME projection the thread view
 * uses (`projectCommitment`) rather than from a second rule — a cross-thread
 * answer that disagreed with the thread it came from would be worse than no
 * cross-thread answer at all.
 *
 * ── WHY THIS IS NOT A NEW STORE ─────────────────────────────────────────────
 * Appendix A forbids duplicating canonical structures. A commitment is still
 * exactly the messages that carry it; what was missing was a QUERY, and a
 * query is a route, not a table. The cost is that the scan is bounded — the
 * caller's threads, commitment-shaped rows only, a time window — and every
 * bound is reported in the response so a truncated answer cannot be mistaken
 * for a complete one.
 *
 * ── AUTHORIZATION ───────────────────────────────────────────────────────────
 * Threads come from the caller's OWN active memberships, so a commitment in a
 * conversation they are not in cannot be reached, and each thread's §14.3
 * window is applied to its own rows — a member added last week does not learn
 * what the group promised each other last month.
 */
router.get(
  "/me/commitments",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;

    const includeCompleted = String(req.query.includeCompleted ?? "") === "true";
    const scope = String(req.query.scope ?? "mine") === "all" ? "all" : "mine";
    const daysRaw = Number.parseInt(String(req.query.days ?? ""), 10);
    const days = Number.isFinite(daysRaw) && daysRaw > 0 && daysRaw <= 365 ? daysRaw : COMMITMENTS_DEFAULT_DAYS;
    const since = new Date(Date.now() - days * 86_400_000).toISOString();

    const boundOn = await historyBoundEnabled(client);
    const { data: memberships, error: memberErr, leftOut } = await withoutBlockedSeats(client, { userId: user.id, partly: true }, client
      .from("message_thread_members")
      .select(membershipSelect("thread_id, user_id, left_at", boundOn))
      .eq("user_id", user.id)
      .is("left_at", null)
      .limit(COMMITMENTS_MAX_THREADS));
    if (memberErr) {
      // An unreadable membership list is not "you have agreed to nothing".
      // That answer is indistinguishable from a real empty one and is wrong in
      // the direction that makes somebody miss a promise they made.
      log.error({ userId: user.id, message: memberErr.message }, "commitment membership read failed");
      sendError(res, seatErrorCode(memberErr), "Could not read your conversations");
      return;
    }

    const windowByThread = new Map<string, string | null>();
    for (const m of ((memberships as any[]) ?? [])) {
      windowByThread.set(String(m.thread_id), visibleFromOf(m as any, boundOn));
    }
    const threadIds = [...windowByThread.keys()];
    if (threadIds.length === 0) {
      res.status(200).json({
        commitments: [],
        scope,
        includeCompleted,
        windowDays: days,
        threadsScanned: 0,
        scanned: 0,
        truncated: false,
      });
      return;
    }

    const { data, error } = await client
      .from("messages")
      .select(COORD_COLUMNS + ", thread_id")
      .in("thread_id", threadIds)
      .in("msg_type", ["commitment", "commitment_response"])
      .is("deleted_at", null)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(COMMITMENTS_SCAN_LIMIT);
    if (error) {
      log.error({ userId: user.id, message: error.message }, "commitment read failed");
      sendError(res, "db_error", "Could not read your commitments");
      return;
    }

    // Q6, per thread. The query's `.gte("created_at", since)` above is the
    // N-day PRODUCT horizon, not the §14.3 bound — it is the same for every
    // thread and every viewer, so it is left exactly as it is and stays
    // AND-ed. The bound itself is only ever applied here, so this filter is
    // the whole of Q6 on this surface.
    const rows = ((data as any[]) ?? []).filter((r) =>
      withinWindow(r.created_at, windowByThread.get(String(r.thread_id)) ?? null,
                   { senderId: r.sender_id, viewerId: user.id }),
    );

    const parsedRows = rows
      .map((r) => {
        const env = parseCoordinationEnvelope(r.msg_type, r.body);
        return env ? { ...r, kind: env.kind, payload: env.payload } : null;
      })
      .filter((r): r is any => r !== null);

    const nowMs = Date.now();
    const out: any[] = [];
    for (const c of parsedRows.filter((r) => r.kind === "COMMITMENT")) {
      // Responses are matched WITHIN the commitment's own thread. A
      // commitment id is only unique inside a conversation, and letting a
      // response from another thread count would let anyone in any of the
      // caller's threads mark someone else's promise complete.
      const responses = parsedRows.filter(
        (r) => r.kind === "COMMITMENT_RESPONSE" && r.thread_id === c.thread_id,
      );
      const projected = projectCommitment(c, responses, nowMs);
      if (!projected) continue;

      const agreed = projected.agreedBy.find((a) => a.userId === user.id);
      const declined = projected.declinedBy.find((a) => a.userId === user.id);
      const askedOf: string[] = Array.isArray(c.payload?.askedOf) ? c.payload.askedOf : [];
      const askedOfViewer = askedOf.includes(user.id);
      const viewerResponse = agreed ? "AGREED" : declined ? "DECLINED" : null;

      // "mine" is what T84's sentence asks for — what the CALLER agreed to, plus
      // what was explicitly asked of them and is still unanswered. `scope=all`
      // is the thread-wide view for a surface that wants it, and it is opt-in
      // rather than the default so this route cannot become a way to watch what
      // other people have promised.
      if (scope === "mine" && viewerResponse !== "AGREED" && !askedOfViewer) continue;
      if (!includeCompleted && projected.completedBy !== null) continue;

      out.push({
        ...projected,
        threadId: String(c.thread_id),
        createdAt: c.created_at,
        askedOfViewer,
        viewerResponse,
        viewerRespondedAt: agreed?.at ?? declined?.at ?? null,
      });
    }

    // Soonest due first; a commitment with no deadline sorts last, because a
    // promise with a date is the one that can be late.
    out.sort((a, b) => {
      const da = a.byWhen ? Date.parse(a.byWhen) : Number.MAX_SAFE_INTEGER;
      const db = b.byWhen ? Date.parse(b.byWhen) : Number.MAX_SAFE_INTEGER;
      if (da !== db) return da - db;
      return String(a.commitmentId) < String(b.commitmentId) ? -1 : 1;
    });

    res.status(200).json({
      commitments: out,
      scope,
      includeCompleted,
      windowDays: days,
      threadsScanned: threadIds.length,
      scanned: rows.length,
      /**
       * Every bound this answer was computed under, stated: a truncated list
       * must not be readable as "that is everything you owe".
       */
      truncated: rows.length >= COMMITMENTS_SCAN_LIMIT || threadIds.length >= COMMITMENTS_MAX_THREADS || !!leftOut, ...missingCircleChats(leftOut, user.id, "commitments"),
    });
  }),
);

// ── GET /api/me/coordination-sessions ────────────────────────────

/** How many of the caller's threads one cross-thread session query joins across. */
export const SESSIONS_MAX_THREADS = 200;
/** How many session-shaped rows that query will scan. */
export const SESSIONS_SCAN_LIMIT = 1000;
/** How far back "what am I coordinating" looks by default. */
export const SESSIONS_DEFAULT_DAYS = 14;

/**
 * §12 `coordination_sessions`, listed ACROSS the caller's conversations.
 *
 * census-telegraph T150 scored the row N on the evidence "No table, service or
 * route." Two of those three are stale — `services/telegraph/coordination.ts`
 * is the service and `routes/telegraphCoordination.ts` is the route — and what
 * remained true was the shape of the complaint T84 made about commitments: an
 * object you can project per thread but cannot LIST is not something a surface
 * can work with. T84 was closed by a query rather than a table, on the reasoning
 * that "a query is a route, not a table", and this is the same answer for the
 * same reason.
 *
 * WHAT IT STILL IS NOT, AND THE CENSUS ROW SAYS SO. Without a row per session
 * there is nothing to index, nothing a sweeper can advance, and no way to ask a
 * question that is not "scan the caller's own threads". The scan is bounded by
 * threads, by kind and by a time window, and every bound is in the response.
 *
 * DEFAULT FOURTEEN DAYS, not ninety like the commitments list. §9's sessions are
 * "TEMPORARY active real-world coordination state"; a coordination session from
 * three months ago is history, and putting it in a list called "what am I
 * coordinating" would be the surface lying about the word.
 *
 * AUTHORIZATION. Threads come from the caller's OWN active memberships, so a
 * session in a conversation they are not in cannot be reached, and each thread's
 * §14.3 window is applied to its own rows.
 */
router.get(
  "/me/coordination-sessions",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;

    const includeEnded = String(req.query.includeEnded ?? "") === "true";
    const daysRaw = Number.parseInt(String(req.query.days ?? ""), 10);
    const days = Number.isFinite(daysRaw) && daysRaw > 0 && daysRaw <= 365 ? daysRaw : SESSIONS_DEFAULT_DAYS;
    const since = new Date(Date.now() - days * 86_400_000).toISOString();

    const boundOn = await historyBoundEnabled(client);
    // Two literal select lists rather than `membershipSelect(...)`:
    // check:write-path-columns resolves select lists STATICALLY, so a computed
    // one is a blind spot where none of these columns is verified against the
    // live schema. `membershipSelect` remains the single definition of what the
    // bound adds; this site spells the answer out where the checker can read it.
    const membershipQuery = boundOn
      ? client
          .from("message_thread_members")
          .select("thread_id, user_id, left_at, visible_from_at")
      : client.from("message_thread_members").select("thread_id, user_id, left_at, trip_return_from_at");
    const { data: memberships, error: memberErr, leftOut } = await withoutBlockedSeats<{ data: any; error: any }>(client, { userId: user.id, partly: true }, membershipQuery
      .eq("user_id", user.id)
      .is("left_at", null)
      .limit(SESSIONS_MAX_THREADS));
    if (memberErr) {
      // "You are coordinating nothing" is indistinguishable from a real empty
      // answer and is wrong in the direction that makes somebody miss the
      // evening they are in the middle of.
      log.error({ userId: user.id, message: memberErr.message }, "session membership read failed");
      sendError(res, seatErrorCode(memberErr), "Could not read your conversations");
      return;
    }

    const windowByThread = new Map<string, string | null>();
    for (const m of ((memberships as any[]) ?? [])) {
      windowByThread.set(String(m.thread_id), visibleFromOf(m as any, boundOn));
    }
    const threadIds = [...windowByThread.keys()];
    if (threadIds.length === 0) {
      res.status(200).json({
        sessions: [], includeEnded, windowDays: days,
        threadsScanned: 0, scanned: 0, truncated: false,
      });
      return;
    }

    const { data, error } = await client
      .from("messages")
      .select(COORD_COLUMNS + ", thread_id")
      .in("thread_id", threadIds)
      .in("msg_type", ["coordination_session", "coordination_transition"])
      .is("deleted_at", null)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(SESSIONS_SCAN_LIMIT);
    if (error) {
      log.error({ userId: user.id, message: error.message }, "session read failed");
      sendError(res, "db_error", "Could not read your coordination sessions");
      return;
    }

    // Q6, per thread. The query's `.gte("created_at", since)` above is the
    // N-day PRODUCT horizon, not the §14.3 bound — it is the same for every
    // thread and every viewer, so it is left exactly as it is and stays
    // AND-ed. The bound itself is only ever applied here, so this filter is
    // the whole of Q6 on this surface.
    const rows = ((data as any[]) ?? []).filter((r) =>
      withinWindow(r.created_at, windowByThread.get(String(r.thread_id)) ?? null,
                   { senderId: r.sender_id, viewerId: user.id }),
    );
    const parsedRows = rows
      .map((r) => {
        const env = parseCoordinationEnvelope(r.msg_type, r.body);
        return env ? { ...r, kind: env.kind, payload: env.payload } : null;
      })
      .filter((r): r is any => r !== null);

    const out: any[] = [];
    const duplicates: string[] = [];
    for (const threadId of threadIds) {
      const mine = parsedRows.filter((r) => String(r.thread_id) === threadId);
      if (mine.length === 0) continue;
      // Transitions are matched WITHIN their own thread. A session id is only
      // unique inside a conversation, and a transition from another thread
      // moving this one would let any of the caller's threads end an evening in
      // a different one.
      const projected = projectConversationSessions(
        mine.filter((r) => r.kind === "COORDINATION_SESSION"),
        mine.filter((r) => r.kind === "COORDINATION_TRANSITION"),
        // DERIVED state is deliberately not computed here. It needs the plan
        // each thread is coordinating around, which is a read per thread, and a
        // list that did two hundred of those is not a list. `derivedState` is
        // null in this answer and the response says so rather than implying the
        // thread view and this one disagree.
        null,
      );
      for (const sn of projected.sessions) {
        if (!includeEnded && sn.endedAt !== null) continue;
        out.push({ ...sn, threadId });
      }
      duplicates.push(...projected.duplicateSessionIds);
    }

    // Newest first: the evening you are in is the one you are looking for.
    out.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));

    res.status(200).json({
      sessions: out,
      includeEnded,
      windowDays: days,
      threadsScanned: threadIds.length,
      scanned: rows.length,
      duplicateSessionIds: duplicates,
      /**
       * §9.1's separation, restated for this surface: `declaredState` is what
       * somebody SAID and is present; `derivedState` is null here because this
       * route does not read each thread's plan, and a client must not fill it
       * in from the clock.
       */
      derivedStateComputed: false,
      truncated: rows.length >= SESSIONS_SCAN_LIMIT || threadIds.length >= SESSIONS_MAX_THREADS || !!leftOut, ...missingCircleChats(leftOut, user.id, "sessions"),
    });
  }),
);

// ── GET /api/threads/:threadId/safety-mode ───────────────────────────────────

/**
 * §15.2 — the conversation's safety mode, NORMAL / SAFETY_ATTENTION /
 * SAFETY_EVENT, with §15.2's own promotion list.
 *
 * WHY IT IS NOT FOLDED INTO THE COORDINATION VIEW: a thread in
 * SAFETY_ATTENTION is not "coordinating", and returning it under
 * `ThreadCoordination` would make `coordinating` true for a conversation with
 * no plan in it — the same reason `GET /threads/:id/announcements` is its own
 * route.
 *
 * The signals are the thread's own §6.2 SAFETY messages and §9.1 NEED_HELP
 * quick states, membership-gated and §14.3-bounded like every other read here.
 * A member who joined after a help request was raised and cleared does not
 * learn that it happened.
 */
router.get(
  "/threads/:threadId/safety-mode",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;

    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }

    const gate = await memberWindow(client, threadId, user.id);
    if (!gate.ok) {
      sendError(res, gate.code, gate.message);
      return;
    }

    let q = client
      .from("messages")
      .select(COORD_COLUMNS)
      .eq("thread_id", threadId)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(COORDINATION_SCAN_LIMIT);
    // Q6 in the QUERY. Every one of these scans is CAPPED, so the plain
    // `.gte` discards rows in PostgREST before any filter runs: relaxing only
    // `withinWindow` would leave this surface exactly as it is today. The
    // relaxed clause is the window ONLY — `thread_id`, `deleted_at IS NULL`
    // and the ordering stay AND-ed outside it, and active membership was
    // already proved by `memberWindow` above.
    q = applyHistoryWindow(q, gate.visibleFrom, gate.viewerId);

    const { data: rawRows, error } = await q; const data = rawRows ? (await withholdLocationAcrossBlocks(client, gate.viewerId, rawRows as any[])).rows : rawRows; // PR-TREL-5 (§76): a location across a block reaches no projection
    if (error) {
      // An unreadable thread is NOT a calm one. Answering NORMAL here would be
      // the single worst failure this route could have.
      log.error({ threadId, message: error.message }, "safety mode read failed");
      sendError(res, "db_error", "Could not read this conversation's safety state");
      return;
    }

    const rows = ((data as any[]) ?? []).filter((r) =>
      withinWindow(r.created_at, gate.visibleFrom, { senderId: r.sender_id, viewerId: gate.viewerId }));

    const projection = projectSafetyMode({
      threadId,
      rows: rows as SafetyInputRow[],
      nowMs: Date.now(),
    });

    res.status(200).json({
      ...projection,
      /**
       * §15.2 stated in the response: this mode is derived from what people
       * SAID in this conversation. It is not Safe Return, it does not read a
       * Safe Return session, and a thread can be NORMAL while its members have
       * one running.
       */
      derivedFrom: "THREAD_SAFETY_SIGNALS_ONLY",
      scanned: rows.length,
    });
  }),
);

export default router;

// ── census-telegraph T155 — §12 conversation_snapshots: the session read through a checkpoint ──
//
// The coordination view's session read, unchanged while
// telegraph_conversation_snapshots_enabled is off (it IS readSessionRowsForThread
// then). On, a thread whose session-kind rows overflow SESSION_SCAN_LIMIT is
// checkpointed once (migration 3998's writer) and read as the checkpoint plus the
// replayed rows after its cursor, through the same projection — so the fold sees
// the whole evening rather than its newest 200 rows. See
// services/telegraph/conversationSnapshots.ts.
async function readSessionRowsSnapshotAware(
  client: SupabaseClient,
  threadId: string,
  visibleFrom: string | null,
  viewerId: string,
) {
  return readSessionRowsThroughCheckpoint(
    client,
    { threadId, visibleFrom, viewerId, columns: COORD_COLUMNS, tailLimit: SESSION_SCAN_LIMIT },
    () => readSessionRowsForThread(client, threadId, visibleFrom, viewerId),
  );
}

// ── census-telegraph T429 (wave 5) — the coordination write stamps its schema ──
//
// §30A.16 names `coordination.status.v1`, and the registry
// (services/telegraph/structuredSchemas.ts) names one schema per coordination
// kind. The typed and share writes already stamped theirs; this route did not,
// so its rows were classified by inference. With
// `telegraph_structured_schemas_enabled` ON, every envelope this route writes —
// the generic insert and the session writer alike — carries its NAMED schema,
// and a client that names a schema must name the one this server writes for
// the kind (a version it does not know, or another kind's, is refused and
// nothing is written). OFF (the seed): the body is byte-for-byte the old
// envelope and a `schema` field in the request is ignored, exactly as the
// typed-message route treats it.
async function coordinationSchemaStamp(
  client: SupabaseClient,
  kind: string,
  requested: unknown,
): Promise<{ ok: true; schemaId: string | null } | Extract<SchemaStampResult, { ok: false }>> {
  if (!(await isFlagEnabled(getServiceClient() ?? client, "telegraph_structured_schemas_enabled"))) return { ok: true, schemaId: null };
  return schemaToStamp({ kind }, requested);
}

/** For an answer over all chats: chats of other people's circles are missing in it, because blocks could not be read. */
function missingCircleChats(leftOut: string[] | undefined, userId: string, what: string): { degraded?: string[] } {
  if (!leftOut) return {};
  log.warn({ userId, leftOut }, `${what}: blocks unreadable — circle chats of others are left out and named in degraded`);
  return { degraded: ["circle_chats"] };
}

/** The caller's own quick state that this `clientId` already stored: a repetition says the same words. */
function findEarlierQuickState(client: SupabaseClient, id: { threadId: string; senderId: string; clientId: unknown }, sent: { msgType: string; subtype: string | null; envelope: unknown }): Promise<EarlierMessage> {
  return findEarlierMessage(client, id, "status", (row) =>
    row.msg_type === sent.msgType && (row.subtype ?? null) === sent.subtype
    && (Boolean(row.deleted_at) || JSON.stringify(parseCoordinationEnvelope(row.msg_type, row.body)?.payload) === JSON.stringify((sent.envelope as { payload?: unknown }).payload)));
}

/** That message in the shape of the 201 answer. Of one that was deleted since, `deleted` says so. */
function answerEarlierQuickState(res: any, m: Extract<EarlierMessage, { kind: "found" }>["row"]): void {
  res.status(200).json({
    id: m.id,
    threadId: m.thread_id,
    senderId: m.sender_id,
    createdAt: m.created_at,
    msgType: m.msg_type,
    subtype: m.subtype,
    kind: "COORDINATION",
    idempotentReplay: true,
    ...(m.deleted_at ? { deleted: true } : {}),
  });
}
