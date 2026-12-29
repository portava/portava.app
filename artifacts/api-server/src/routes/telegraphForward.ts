import { encodeObjectReference } from '../services/telegraph/objectReference.js';
/**
 * Telegraph §30A.9 forwarding and §30A.16 schema discovery (census-telegraph
 * T406, T407, T353, T429, T431).
 *
 *   POST /api/threads/:threadId/forward
 *        Forward one message the caller can see into :threadId. The derivative
 *        is FORWARDED (a person's words) or RESHARED_FROM_SOURCE (a Portava
 *        object, re-resolved per recipient). COPIED_ATTACHMENT is privately copied — see
 *        services/telegraph/forwarding.ts.
 *
 *   PUT  /api/threads/:threadId/messages/:messageId/content-capability
 *        The author states ALLOW / NO_FORWARD / SOURCE_POLICY /
 *        EXPIRES_WITH_SOURCE on their own message.
 *
 *   GET  /api/telegraph/structured-schemas
 *        The schema registry and the negotiation headers, for a client.
 *
 * All three are behind flags seeded FALSE (3665) and answer feature_disabled
 * while off; no existing path changes.
 *
 * ── THE SOURCE IS NEVER CONFIRMED TO A STRANGER ─────────────────────────────
 * A caller who is not an active member of the source thread, or who is outside
 * their §14.3 window, gets EXACTLY the response a non-existent message id gets.
 * A forward endpoint that answered "forbidden" for a real message and
 * "not_found" for a fake one would be an oracle for message ids in threads the
 * caller has never seen.
 */
import { boundedServiceFetch } from "../lib/boundedServiceFetch.js";
import { copyForwardAttachments, ForwardRefused } from "../services/telegraph/forwardAttachments.js";
import { Router } from "express";
import { z } from "zod";
import { requireUser, sendError } from "../lib/http.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { getServiceClient } from "../lib/supabase.js";
import { isFlagEnabled } from "../lib/featureFlags.js"; import { findIdempotentReplay } from "../services/telegraphReliability.js"; import { isMissingIdentityColumn } from "../services/telegraph/sharedRideWrites.js";
import { guardTelegraphThreadWrite, sendThreadWriteRefusal } from "../lib/telegraphThreadWrite.js";
import { publishToThread } from "../lib/telegraphEvents.js"; import { notifyNewMessage } from "../services/telegraph/messageNotifications.js"; // census-telegraph T256 (wave 5 safety lane)
import { logger as rootLogger } from "../lib/logger.js";
import { historyBoundEnabled, visibleFromOf, withinWindow } from "../services/groupChatHistoryBound.js";
import { maySendOn, parsePortavaObjectRow, shareableFor } from "../services/telegraph/shareables.js";
import type { TelegraphObjectType } from "../services/telegraph/vocabulary.js"; import { withoutBlockedSeats } from "../lib/circleSeat.js";
import {
  CONTENT_CAPABILITIES,
  decideForward,
  FORWARD_REFUSAL_MESSAGES,
  forwardShapeOf,
  setCapabilityDecision,
  type ForwardSource,
} from "../services/telegraph/forwarding.js";
import {
  ACTION_MIN_VERSIONS,
  BASELINE_CLIENT_SCHEMAS,
  CLIENT_ACTIONS_HEADER,
  CLIENT_SCHEMAS_HEADER,
  registryForClients,
} from "../services/telegraph/structuredSchemas.js";

const log = rootLogger.child({ route: "telegraphForward" });
const router = Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ForwardSchema = z.object({ sourceMessageId: z.string().regex(UUID), requestId: z.string().uuid().optional() });
const CapabilitySchema = z.object({ capability: z.enum(CONTENT_CAPABILITIES) });

const SOURCE_COLUMNS = "id, thread_id, sender_id, body, content_ref, msg_type, subtype, media_url, media_type, deleted_at, unsent_at, created_at";

const GONE = FORWARD_REFUSAL_MESSAGES.source_unavailable;

/** Stands in for a message that does not exist, so the not-found path performs the visibility read too. */
const NO_SUCH_MESSAGE = { thread_id: "00000000-0000-0000-0000-000000000000", sender_id: "", created_at: "1970-01-01T00:00:00.000Z" };

/**
 * Can `userId` see message `source` right now? Active membership of its thread
 * and inside their §14.3 window. `null` = could not tell (refuse, retryable).
 */
async function canSeeMessage(
  sc: any,
  source: { thread_id: string; sender_id: string; created_at: string },
  userId: string,
): Promise<boolean | null> {
  const boundOn = await historyBoundEnabled(sc);
  // Literal projections keep both the general window and the required
  // 4329 return floor visible to check:write-path-columns.
  const members = boundOn
    ? sc.from("message_thread_members").select("user_id, left_at, visible_from_at")
    : sc.from("message_thread_members").select("user_id, left_at, trip_return_from_at");
  const { data, error } = await withoutBlockedSeats(sc, { threadId: source.thread_id, userId }, members
    .eq("thread_id", source.thread_id)
    .eq("user_id", userId)
    .is("left_at", null)
    .maybeSingle());
  if (error) return null;
  if (!data) return false;
  return withinWindow(source.created_at, visibleFromOf(data as any, boundOn), {
    senderId: source.sender_id,
    viewerId: userId,
  });
}

// ── POST /api/threads/:threadId/forward ──────────────────────────────────────

router.post(
  "/threads/:threadId/forward",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;
    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }
    const parsed = ForwardSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload", "sourceMessageId must be a message id");
      return;
    }
    const sc = getServiceClient();
    if (!sc) {
      sendError(res, "server_not_configured", "Service client not ready");
      return;
    }
    if (!(await isFlagEnabled(sc, "telegraph_forwarding_enabled"))) {
      sendError(res, "feature_disabled", "Forwarding is not available");
      return;
    } if (await answerEarlierForward(res, sc, threadId, user.id, parsed.data)) return; // before the source is looked at: it may be gone since

    const { data: src, error: srcErr } = await sc
      .from("messages")
      .select(SOURCE_COLUMNS)
      .eq("id", parsed.data.sourceMessageId)
      .maybeSingle();
    if (srcErr) {
      sendError(res, "degraded_unavailable", "We could not read that message right now. Please try again shortly.");
      return;
    }
    // A fake id walks the SAME reads as a real one the caller cannot see (V-TP F4): the membership
    // read runs against a sentinel thread, so an unreadable membership table answers 503 for both
    // and neither answers faster than the other by a skipped query.
    const source = (src as (ForwardSource & { created_at: string }) | null) ?? null;
    const visible = await canSeeMessage(sc, source ?? NO_SUCH_MESSAGE, user.id);
    if (visible === null) {
      sendError(res, "degraded_unavailable", "We could not verify that message right now. Please try again shortly.");
      return;
    }
    if (!source || !visible) {
      sendError(res, "not_found", GONE); // the same answer a fake id gets — see the header
      return;
    }

    const { data: srcThread, error: thErr } = await sc
      .from("message_threads")
      .select("is_e2ee")
      .eq("id", source.thread_id)
      .maybeSingle();
    const { data: capRow, error: capErr } = await sc
      .from("message_content_capabilities")
      .select("capability")
      .eq("message_id", source.id)
      .maybeSingle();
    const { data: inhRow, error: inhErr } = await sc
      .from("message_forwards")
      .select("capability")
      .eq("target_message_id", source.id)
      .maybeSingle();
    if (thErr || capErr || inhErr) {
      // An unreadable capability is never read as "no capability" — that would be the default, and
      // a NO_FORWARD the author stated must not be lost to a failed read.
      log.warn({ err: thErr ?? capErr ?? inhErr, threadId }, "forward: source facts unreadable — refused");
      sendError(res, "degraded_unavailable", "We could not check whether that message can be forwarded. Please try again shortly.");
      return;
    }

    let objectAvailableToForwarder: boolean | undefined;
    if (forwardShapeOf(source) === "object") {
      const ref = parsePortavaObjectRow(source)!;
      const shareable = shareableFor(client, ref.objectType as TelegraphObjectType, ref.objectId, undefined, {
        log: req.log,
        conversationId: threadId,
      });
      objectAvailableToForwarder = shareable ? maySendOn(ref.objectType, await shareable.getCurrentState(user.id)) : false;
    }

    const decision = decideForward({
      source,
      forwarderId: user.id,
      sourceIsE2ee: (srcThread as any)?.is_e2ee === true,
      explicitCapability: (capRow as any)?.capability ?? null,
      inheritedCapability: (inhRow as any)?.capability ?? null,
      objectAvailableToForwarder,
    });
    if (!decision.ok) {
      sendError(res, decision.code === "source_unavailable" ? "not_found" : "forbidden", decision.message, {
        reason: decision.code,
      });
      return;
    }

    const guard = await guardTelegraphThreadWrite(client, threadId, user.id, { groupSend: { media: decision.provenance === "COPIED_ATTACHMENT", text: decision.body } });
    if (!guard.ok) {
      sendThreadWriteRefusal(res, guard);
      return;
    }

    if (decision.provenance === "COPIED_ATTACHMENT") {
      try {
        const result = await copyForwardAttachments(getServiceClient(boundedServiceFetch(300_000, 30_000, fetch, 120_000)), { source, targetThreadId: threadId, actorId: user.id, requestId: parsed.data.requestId, cleanupClient: () => getServiceClient(boundedServiceFetch(60_000)) }); // 120 s for one file: 100 MB, at 1 MB a second
        res.status(result.replay ? 200 : 201).json({ id: result.messageId, threadId, senderId: user.id,
          createdAt: result.createdAt, msgType: decision.msgType, subtype: null,
          forwarded: { provenance: "COPIED_ATTACHMENT" }, contentCapability: result.capability, ...(result.deleted ? { deleted: true } : {}) });
        if (!result.replay) {
          void notifyNewMessage(sc, { threadId, senderId: user.id, messageId: result.messageId, msgType: decision.msgType, subtype: null, nowMs: Date.parse(result.createdAt) || Date.now() }, { log });
          void publishToThread(sc, threadId, { type: "message.created", payload: { messageId: result.messageId, senderId: user.id, msgType: decision.msgType, createdAt: result.createdAt } });
        }
      } catch (error) {
        log.warn({ error, threadId }, "Attachment forward did not complete");
        if (error instanceof ForwardRefused) sendForwardRefusal(res, error.refusal); else sendError(res, "degraded_unavailable", "We couldn't share this media right now. Please try again.");
      }
      return;
    }

    // ONE transaction: the derivative, its provenance row, and a re-check of the source and its
    // capability under a row lock (3665). Two PostgREST writes could leave a copy with no
    // provenance row — a copy that would never expire with its source.
    const { data: rec, error: recErr } = await recordForward(sc, parsed.data.requestId, {
      p_source_message_id: source.id,
      p_target_thread_id: threadId,
      p_forwarder_id: user.id,
      p_body: decision.body,
      p_msg_type: decision.msgType,
      p_subtype: decision.subtype,
      p_provenance: decision.provenance,
      p_capability: decision.capability,
      p_content_ref: decision.provenance === "RESHARED_FROM_SOURCE" ? encodeObjectReference(parsePortavaObjectRow({ body: decision.body })!) : null,
    });
    if (recErr || !rec) {
      log.error({ err: recErr, threadId }, "forward: telegraph_record_forward failed");
      sendError(res, "degraded_unavailable", "We could not forward that message right now. Please try again shortly.");
      return;
    }
    const outcome = (rec as any).outcome as string;
    if (outcome !== "forwarded") { if (outcome === "replay") { res.status(200).json(earlierAnswer(threadId, user.id, { id: String((rec as any).messageId), created_at: String((rec as any).createdAt), msg_type: decision.msgType, subtype: decision.subtype, deleted: (rec as any).deleted === true }, { provenance: decision.provenance, capability: (rec as any).capability })); return; } // the same request finished first and has told the others
      if (outcome === "conflict") sendForwardRefusal(res, "conflict"); else if (outcome === "source_gone") sendError(res, "not_found", GONE, { reason: "source_unavailable" });
      else sendError(res, "forbidden", FORWARD_REFUSAL_MESSAGES.forward_restricted, { reason: "forward_restricted" });
      return;
    }

    const messageId = String((rec as any).messageId);
    const createdAt = String((rec as any).createdAt);
    res.status(201).json({
      id: messageId,
      threadId,
      senderId: user.id,
      createdAt,
      msgType: decision.msgType,
      subtype: decision.subtype,
      forwarded: { provenance: decision.provenance },
      contentCapability: decision.capability,
    });

    // The realtime payload is the target thread's own facts — nothing about the source.
    void notifyNewMessage(sc, { threadId, senderId: user.id, messageId, msgType: decision.msgType, subtype: decision.subtype, nowMs: Date.parse(createdAt) || Date.now() }, { log }); /* census-telegraph T256 (wave 5 safety lane): a forward is a message the forwarder sent — reachable only with telegraph_forwarding_enabled ON (refused above while off) */ void publishToThread(sc, threadId, {
      type: "message.created",
      payload: { messageId, senderId: user.id, msgType: decision.msgType, subtype: decision.subtype, createdAt },
    });
  }),
);

// ── PUT /api/threads/:threadId/messages/:messageId/content-capability ────────

router.put(
  "/threads/:threadId/messages/:messageId/content-capability",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { user } = auth;
    const { threadId, messageId } = req.params;
    if (!UUID.test(threadId) || !UUID.test(messageId)) {
      sendError(res, "invalid_payload", "Invalid id");
      return;
    }
    const parsed = CapabilitySchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload", `capability must be one of: ${CONTENT_CAPABILITIES.join(", ")}`);
      return;
    }
    const sc = getServiceClient();
    if (!sc) {
      sendError(res, "server_not_configured", "Service client not ready");
      return;
    }
    if (!(await isFlagEnabled(sc, "telegraph_forwarding_enabled"))) {
      sendError(res, "feature_disabled", "Forwarding is not available");
      return;
    }

    const { data: msg, error: mErr } = await sc
      .from("messages")
      .select("id, thread_id, sender_id, deleted_at, created_at")
      .eq("id", messageId)
      .eq("thread_id", threadId)
      .maybeSingle();
    if (mErr) {
      sendError(res, "degraded_unavailable", "We could not read that message right now. Please try again shortly.");
      return;
    }
    if (msg) {
      const visible = await canSeeMessage(sc, msg as any, user.id);
      if (visible === null) {
        sendError(res, "degraded_unavailable", "We could not verify that message right now. Please try again shortly.");
        return;
      }
      if (!visible) {
        sendError(res, "not_found", GONE);
        return;
      }
    }
    const { data: deriv, error: dErr } = await sc
      .from("message_forwards")
      .select("target_message_id")
      .eq("target_message_id", messageId)
      .maybeSingle();
    if (dErr) {
      sendError(res, "degraded_unavailable", "We could not check that message right now. Please try again shortly.");
      return;
    }
    const verdict = setCapabilityDecision({ message: (msg as any) ?? null, callerId: user.id, isDerivative: !!deriv });
    if (!verdict.ok) {
      sendError(res, verdict.code, verdict.message);
      return;
    }
    const { error: wErr } = await sc.rpc("telegraph_set_content_capability", {
      p_message: messageId, p_actor: user.id, p_capability: parsed.data.capability,
    });
    if (wErr) {
      log.error({ err: wErr, messageId }, "content capability write failed");
      sendError(res, "db_error", "Could not save that setting");
      return;
    }
    res.status(200).json({ messageId, capability: parsed.data.capability });
  }),
);

// ── GET /api/telegraph/structured-schemas ────────────────────────────────────

router.get(
  "/telegraph/structured-schemas",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const sc = getServiceClient() ?? auth.client;
    if (!(await isFlagEnabled(sc, "telegraph_structured_schemas_enabled"))) {
      sendError(res, "feature_disabled", "Structured schema negotiation is not available");
      return;
    }
    res.status(200).json({
      schemas: registryForClients(),
      baseline: BASELINE_CLIENT_SCHEMAS,
      actionMinVersions: ACTION_MIN_VERSIONS,
      headers: { schemas: CLIENT_SCHEMAS_HEADER, actions: CLIENT_ACTIONS_HEADER },
    });
  }),
);

export default router;

// ── The same forward again ───────────────────────────────────────────────────
// The app keeps one requestId for one tap and sends it again after a lost answer. It is stored with the message
// (messages.idempotency_key, unique for each chat and sender), so the repeat gets the first message and nobody a second one.

interface FirstForward { id: string; created_at: string; msg_type: string | null; subtype: string | null; deleted: boolean }

function earlierAnswer(threadId: string, senderId: string, first: FirstForward, made: { provenance: string; capability: string }): Record<string, unknown> {
  return {
    id: first.id, threadId, senderId, createdAt: first.created_at, msgType: first.msg_type, subtype: first.subtype,
    forwarded: { provenance: made.provenance }, contentCapability: made.capability, idempotentReplay: true, ...(first.deleted ? { deleted: true } : {}),
  };
}

function sendForwardRefusal(res: any, refusal: "restricted" | "conflict"): void {
  if (refusal === "conflict") sendError(res, "conflict", "This request was already used for a different message.");
  else sendError(res, "forbidden", FORWARD_REFUSAL_MESSAGES.forward_restricted, { reason: "forward_restricted" });
}

/** Answers a request whose message is in the chat already, also when its source or the copy is gone. True when it has answered. */
async function answerEarlierForward(res: any, sc: any, threadId: string, userId: string, asked: { sourceMessageId: string; requestId?: string }): Promise<boolean> {
  if (!asked.requestId) return false;
  const earlier = await findIdempotentReplay(sc, threadId, userId, asked.requestId);
  if (earlier.kind === "none") return false;
  if (earlier.kind === "failed" && isMissingIdentityColumn(earlier.err as { code?: unknown; message?: unknown })) return false;
  const made = earlier.kind === "found"
    ? await sc.from("message_forwards").select("source_message_id, provenance, capability").eq("target_message_id", earlier.row.id).maybeSingle()
    : null;
  if (earlier.kind === "failed" || made!.error) {
    // Not "none": that would put a second copy into the chat.
    sendError(res, "degraded_unavailable", "We could not check whether this message was already forwarded. Please try again shortly.");
    return true;
  }
  const link = made!.data as { source_message_id: string | null; provenance: string; capability: string } | null;
  // The link to the source is emptied when the source is erased.
  if (!link || (link.source_message_id !== null && link.source_message_id !== asked.sourceMessageId)) sendForwardRefusal(res, "conflict");
  else res.status(200).json(earlierAnswer(threadId, userId, { ...earlier.row, deleted: Boolean(earlier.row.deleted_at) }, link));
  return true;
}

/** With a request id the database keeps it to one message (4476). A database without that function forwards as before. */
async function recordForward(sc: any, requestId: string | undefined, forward: Record<string, unknown>): Promise<{ data: unknown; error: any }> {
  if (requestId) {
    const once = await sc.rpc("telegraph_forward_once", { ...forward, p_request: requestId });
    if (once.error?.code !== "PGRST202") return once;
  }
  return sc.rpc("telegraph_record_forward", forward);
}
