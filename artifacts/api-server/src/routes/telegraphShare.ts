import { encodeObjectReference } from '../services/telegraph/objectReference.js';
/**
 * Telegraph §5 — Universal Portava Sharing.
 *
 *   POST /api/threads/:threadId/share
 *        Share an eligible Portava object into a conversation as a typed
 *        §6.2 PORTAVA_OBJECT message. The body persisted is a REFERENCE plus
 *        the sender's caption — never a copy of the object.
 *
 *   POST /api/threads/:threadId/share-projections
 *        §5.2 layer three: resolve a batch of references into what THIS
 *        viewer is authorized to see RIGHT NOW, or into an explicit
 *        unavailable state (§5.3).
 *
 * ── WHY THE RESOLVE ENDPOINT IS A POST ──────────────────────────────────────
 * It is a READ and it is written as one — it makes no write of any kind. It
 * takes POST because the input is a batch of (type, id) pairs and a thread of
 * fifty cards would otherwise need a query string long enough to be truncated
 * by a proxy, which would silently resolve FEWER references than the client
 * asked about. Under-resolving is the one failure mode this endpoint must not
 * have: a reference that is not resolved renders as the sender's frozen
 * snapshot, which is the §5.3 violation it exists to close.
 *
 * The four write gates (kill switch, active membership, 1:1 block guard, E2EE
 * refusal) live in `lib/telegraphThreadWrite.ts` so this route and the §6.2
 * typed-kind route cannot drift apart from each other or from the ordinary
 * send path.
 *
 * ── THE SENDER MUST BE ABLE TO SEE WHAT THEY SHARE ──────────────────────────
 * `POST /share` resolves the object FOR THE SENDER before writing the message
 * and refuses when the sender cannot see it. Sharing is not a way to launder a
 * reference to something you were never authorized to open.
 */
import { sequenceStateEnabled, type SequenceMembership } from "../services/telegraph/sequenceState.js";
import { historyBoundEnabled, visibleFromOf } from "../services/groupChatHistoryBound.js";
import { Router } from "express";
import { z } from "zod";
import { requireUser, sendError } from "../lib/http.js";
import { asyncHandler } from "../lib/asyncHandler.js";
import { guardTelegraphThreadWrite, sendThreadWriteRefusal } from "../lib/telegraphThreadWrite.js";
import { publishToThread } from "../lib/telegraphEvents.js"; import { publishMessageCreated } from "../lib/telegraphOutboxDrainScheduler.js"; // census-telegraph T154 (V-TR F1)
import { logger as rootLogger } from "../lib/logger.js";
import {
  buildPortavaObjectBody,
  isShareable,
  resolveShareProjections, maySendOn,
  shareableFor,
  SHAREABLE_OBJECT_TYPES,
  type ShareRef,
} from "../services/telegraph/shareables.js";
import { msgTypeOf, type TelegraphObjectType } from "../services/telegraph/vocabulary.js"; import { findEarlierShare } from "../services/telegraph/shareIdentity.js"; import { isIdempotencyConflict } from "../services/telegraphReliability.js"; // CB89
import { isFlagEnabled } from "../lib/featureFlags.js"; import { withoutBlockedSeats } from "../lib/circleSeat.js";
import { getServiceClient } from "../lib/supabase.js"; import { notifyNewMessage } from "../services/telegraph/messageNotifications.js"; // census-telegraph T256
import {
  clientPerformsAction,
  parseClientCapabilities,
  schemaToStamp,
} from "../services/telegraph/structuredSchemas.js";

const log = rootLogger.child({ route: "telegraphShare" });
const router = Router();

const UUID = /^[0-9a-f-]{36}$/i;

/** A conversation carries at most this many references per resolve request. */
export const MAX_SHARE_REFS = 100;

const ShareSchema = z.object({
  objectType: z.string().min(1).max(40),
  objectId: z.string().min(1).max(200),
  caption: z.string().max(500).nullish(),
  /** §30A.16 (T429): read only while the structured-schemas flag is ON. */
  schema: z.string().max(80).nullish(),
});

const ResolveSchema = z.object({
  refs: z
    .array(
      z.object({
        objectType: z.string().min(1).max(40),
        objectId: z.string().min(1).max(200),
        messageId: z.string().max(64).nullish(),
      }),
    )
    .min(1)
    .max(MAX_SHARE_REFS),
});

// ── POST /api/threads/:threadId/share ────────────────────────────────────────

router.post(
  "/threads/:threadId/share",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;

    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }
    const parsed = ShareSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
      return;
    }
    const { objectType, objectId, caption } = parsed.data;
    if (!isShareable(objectType)) {
      sendError(
        res,
        "invalid_payload",
        `objectType must be one of: ${SHAREABLE_OBJECT_TYPES.join(", ")}`,
      );
      return;
    }

    const sc = client; const again = () => findEarlierShare(sc, { threadId, senderId: user.id, clientId: req.body?.clientId, sent: buildPortavaObjectBody(objectType as TelegraphObjectType, objectId, caption ?? null) }); let looked: ReturnType<typeof again> | undefined; const look = () => (looked ??= again()); const guard = await guardTelegraphThreadWrite(client, threadId, user.id, { groupSend: { text: caption ?? null }, isRepeat: async () => (await look()).kind !== "none" });
    if (!guard.ok) {
      sendThreadWriteRefusal(res, guard);
      return;
    }
    // A repetition writes nothing, so neither slow mode nor the burst limit stops it; every other rule has been asked before.
    const earlier = await look(); if (earlier.kind === "found") { res.status(200).json(earlier.answer); return; } if (earlier.kind === "refused") { log.warn({ err: earlier.err, threadId, code: earlier.code }, "repeated share not answered"); sendError(res, earlier.code, earlier.message); return; } // the app repeats a share whose answer was lost under the same clientId, and gets the message that share wrote
    // §5.3, applied at the SEND end: you may only share what you can open.
    const shareable = shareableFor(sc, objectType as TelegraphObjectType, objectId, undefined, { log: req.log, conversationId: threadId });
    if (!shareable) {
      sendError(res, "invalid_payload", "That object family cannot be shared");
      return;
    }
    const senderState = await shareable.getCurrentState(user.id);
    if (!maySendOn(objectType as TelegraphObjectType, senderState)) {
      sendError(
        res,
        senderState.reason === "not_found" ? "not_found" : "forbidden",
        "You cannot share this object",
      );
      return;
    }

    const body: ReturnType<typeof buildPortavaObjectBody> & { schema?: string } =
      buildPortavaObjectBody(objectType as TelegraphObjectType, objectId, caption ?? null);
    // §30A.16 (T429): flag ON, the reference names its schema (place.share.v1, event.share.v1, …).
    if (await isFlagEnabled(getServiceClient() ?? sc, "telegraph_structured_schemas_enabled")) {
      const stamp = schemaToStamp({ kind: "PORTAVA_OBJECT", objectType }, parsed.data.schema);
      if (!stamp.ok) {
        sendError(res, "invalid_payload", stamp.error);
        return;
      }
      body.schema = stamp.schemaId;
    }
    const now = new Date().toISOString();

    const { data: msg, error: msgErr } = await sc
      .from("messages")
      .insert({
        thread_id: threadId,
        sender_id: user.id,
        body: JSON.stringify(body),
        content_ref: encodeObjectReference({ objectType, objectId }),
        created_at: now,
        // §6.2's PORTAVA_OBJECT kind. `messages.msg_type` carries no CHECK
        // constraint (baseline/20260819_baseline_structure.sql:7565), so this
        // needs no migration; `subtype` names the family for renderers that
        // switch on it.
        msg_type: msgTypeOf("PORTAVA_OBJECT"),
        subtype: objectType.toLowerCase(), ...(earlier.key ? { idempotency_key: earlier.key } : {}),
      })
      .select("id, thread_id, sender_id, body, created_at, msg_type, subtype")
      .single();
    if (msgErr && earlier.key && isIdempotencyConflict(msgErr)) { const won = await again(); if (won.kind === "found") { res.status(200).json(won.answer); return; } if (won.kind === "refused" && won.code === "conflict") { sendError(res, won.code, won.message); return; } } // two at once; the index lets one win, and the other is answered with it. If that one cannot be read, the 500 below says "not known", since it is in the chat
    if (msgErr || !msg) {
      log.error({ err: msgErr, threadId }, "share message insert failed");
      sendError(res, "db_error", msgErr?.message ?? "Failed to share");
      return;
    }

    const { error: bumpErr } = await sc
      .from("message_threads")
      .update({ last_message_at: now, updated_at: now })
      .eq("id", threadId);
    if (bumpErr) {
      log.warn({ err: bumpErr, threadId }, "thread bump after share failed (message was written)");
    }

    const m = msg as any;
    res.status(201).json({
      id: m.id,
      threadId: m.thread_id,
      senderId: m.sender_id,
      createdAt: m.created_at,
      msgType: m.msg_type,
      subtype: m.subtype,
      share: body,
    });

    void notifyNewMessage(getServiceClient() ?? sc, { threadId, senderId: user.id, messageId: String(m.id), msgType: m.msg_type, subtype: m.subtype ?? null, nowMs: Date.parse(now) }, { log }); /* census-telegraph T256: a share is a message */ void publishMessageCreated(sc, threadId, { // T154 (V-TR F1): the drainer owns message.created when fan-out is in force
      type: "message.created",
      payload: {
        messageId: m.id,
        senderId: m.sender_id,
        msgType: m.msg_type,
        subtype: m.subtype,
        createdAt: m.created_at,
      },
    });
  }),
);

// ── POST /api/threads/:threadId/share-projections ────────────────────────────

router.post(
  "/threads/:threadId/share-projections",
  asyncHandler(async (req: any, res: any) => {
    const auth = await requireUser(req, res);
    if (!auth) return;
    const { client, user } = auth;
    const { threadId } = req.params;

    if (!UUID.test(threadId)) {
      sendError(res, "invalid_payload", "Invalid threadId");
      return;
    }
    const parsed = ResolveSchema.safeParse(req.body);
    if (!parsed.success) {
      sendError(res, "invalid_payload", parsed.error.issues[0]?.message ?? "Invalid body");
      return;
    }

    const [boundOn, sequenceOn] = await Promise.all([historyBoundEnabled(client), sequenceStateEnabled(client)]);
    const membership = async () => {
      const member = client.from("message_thread_members");
      const { data, error } = await withoutBlockedSeats(client, { threadId, userId: user.id }, (sequenceOn
        ? boundOn
          ? member.select("user_id, joined_at, left_at, visible_from_at, visible_from_sequence, visible_until_sequence")
          : member.select("user_id, joined_at, left_at, trip_return_from_at, visible_from_sequence, visible_until_sequence")
        : boundOn
          ? member.select("user_id, joined_at, left_at, visible_from_at")
          : member.select("user_id, joined_at, left_at, trip_return_from_at"))
        .eq("thread_id", threadId)
        .eq("user_id", user.id)
        .is("left_at", null)
        .maybeSingle());
      if (error) {
        sendError(res, "degraded_unavailable", "Could not verify thread membership");
        return null;
      }
      if (!data) {
        sendError(res, "forbidden", "Not an active member of this thread");
        return null;
      }
      const bounds: SequenceMembership = sequenceOn ? data as SequenceMembership : {};
      return { joinedAt: data.joined_at, floor: visibleFromOf(data, boundOn),
        first: bounds.visible_from_sequence, last: bounds.visible_until_sequence };
    };
    const initial = await membership();
    if (!initial) return;

    const refs: ShareRef[] = [];
    const rejected: Array<{ objectType: string; objectId: string }> = [];
    for (const r of parsed.data.refs) {
      if (!isShareable(r.objectType)) {
        rejected.push({ objectType: r.objectType, objectId: r.objectId });
        continue;
      }
      refs.push({
        objectType: r.objectType as TelegraphObjectType,
        objectId: r.objectId,
        messageId: r.messageId ?? undefined,
      });
    }

    const resolved = await resolveShareProjections(client, user.id, threadId, refs, req.log, requestLocale(req));

    // §30A.16 (T431): an action this client has not declared it can perform, at
    // the version the server requires, is not offered. A client that declares
    // nothing is the baseline and sees exactly what it saw before. OFF (the
    // seed): untouched.
    let withheldActions: Array<{ messageId: string | null; objectId: string; actions: string[] }> | undefined;
    if (await isFlagEnabled(getServiceClient() ?? client, "telegraph_structured_schemas_enabled")) {
      const caps = parseClientCapabilities(req.headers);
      withheldActions = [];
      for (const r of resolved) {
        if (!r.available) continue;
        const kept = r.actions.filter((a) => clientPerformsAction(caps, a));
        if (kept.length !== r.actions.length) {
          withheldActions.push({
            messageId: r.messageId,
            objectId: r.objectId,
            actions: r.actions.filter((a) => !kept.includes(a)),
          });
          (r as { actions: string[] }).actions = kept;
        }
      }
    }

    // A batch may outlive the membership or the history window that authorized it.
    const current = await membership();
    if (!current) return;
    if (current.joinedAt !== initial.joinedAt || current.floor !== initial.floor
      || current.first !== initial.first || current.last !== initial.last) {
      sendError(res, "forbidden", "Conversation access changed");
      return;
    }

    res.status(200).json({
      threadId,
      projections: resolved,
      ...(withheldActions && withheldActions.length > 0 ? { withheldActions, withheldReason: "client_unsupported_action" } : {}),
      // A family this server cannot resolve is named, never silently dropped:
      // a dropped ref renders as the sender's snapshot, which is the thing
      // §5.3 forbids.
      unsupported: rejected,
    });
  }),
);

export default router;

import { requestLocale } from "../i18n/index.js";
