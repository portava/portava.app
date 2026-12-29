import { prepareLegacyCardWrite } from '../services/telegraph/legacyCardWrite.js';
/**
 * threadMessage — write ONE plain-text message into an existing thread.
 *
 * WHY THIS EXISTS. `POST /airport/sessions/:id/telegraph` classified a layover
 * suggestion, resolved the trip's chat thread, emitted a
 * `telegraph_suggestion_sent` event carrying that thread id — and never wrote
 * the message. The client then navigated the traveller into that chat, where
 * their own text was not. census-layover L271: "the message is discarded". The
 * event said a message had been sent; the thread said otherwise, and the thread
 * was right.
 *
 * WHY IT IS NOT `POST /threads/:id/messages`. That endpoint carries E2EE
 * ciphertext, sender language resolution, reply references, off-app
 * solicitation scanning and translation fan-out, all driven off `req`/`res`.
 * None of it can be reached from another route without an HTTP request to
 * forge. What a second caller actually needs is the part that is a DATABASE
 * CONTRACT rather than a request contract: refuse an E2EE thread, insert,
 * move `last_message_at`, publish to the members. That is this function, and
 * it says in its result which of those happened.
 *
 * THE SEND GATES (OD-TRUST-5 wave, lane T2). This was one of the two user
 * doors into `messages` declared weak in domain/telegraph/policies/
 * messageDoorPolicy.ts: it held the E2EE refusal and nothing else — no
 * messaging stop, no pairwise block, no burst limit and no Trust restriction —
 * so its caller's own checks were the only gates on it. It now runs the shared
 * guard (lib/telegraphThreadWrite.ts) BEFORE anything else, so every gate every
 * other door holds is held here too, by the same code, for any future caller.
 * The caller still proves its own context (the layover route checks accepted
 * trip membership first); the guard re-checks ACTIVE thread membership itself,
 * so a caller that forgets is refused rather than trusted.
 *
 * WHAT IT DELIBERATELY DOES NOT DO, so no caller assumes it:
 *   - it does NOT translate, scan for off-app solicitation, or resolve reply
 *     references. A caller that needs those wants the endpoint, not this.
 *   - it does NOT accept ciphertext. An E2EE thread is REFUSED, never
 *     downgraded to plaintext: the whole point of the flag is that the server
 *     cannot read the conversation, and a second write path that ignores it
 *     would be the one place that quietly can.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { publishToThread } from "./telegraphEvents.js"; import { publishMessageCreated } from "./telegraphOutboxDrainScheduler.js"; // census-telegraph T154 (V-TR F1)
import { logger } from "./logger.js";
import { guardTelegraphThreadWrite, type ThreadWriteRefusal } from "./telegraphThreadWrite.js";

export type PostPlainThreadMessageResult =
  | { ok: true; messageId: string; createdAt: string; /** It was sent before with this key. Nothing was written now. */ replayed?: true }
  /** The thread is end-to-end encrypted. Nothing was written. */
  | { ok: false; reason: "e2ee" }
  /** The `is_e2ee` read failed, so it is not known whether it is safe. Nothing was written. */
  | { ok: false; reason: "unverifiable" }
  /** The thread row is absent. Nothing was written. */
  | { ok: false; reason: "no_thread" }
  /** The insert itself was rejected. Nothing was written. */
  | { ok: false; reason: "insert_failed" } | /** The key belongs to another message. Nothing was written. */ { ok: false; reason: "key_reused" }
  /**
   * A send gate refused (the messaging stop, membership, a block, a Trust
   * restriction, the burst limit). Nothing was written. `degraded_unavailable`
   * from the guard is reported as `unverifiable`, and its `e2ee_thread` as `e2ee`,
   * so a caller already branching on those keeps its meaning.
   */
  | { ok: false; reason: Exclude<ThreadWriteRefusal, "degraded_unavailable" | "e2ee_thread">; message: string };

/**
 * Insert a plain-text message into `threadId` as `senderId`.
 *
 * FAILS CLOSED ON AN UNREADABLE FLAG. `is_e2ee` decides whether storing this
 * body is allowed at all, and supabase-js RESOLVES on a database error — so an
 * unchecked read gives `data: null`, which reads as `is_e2ee: false`, which
 * admits plaintext to an E2EE thread during exactly the minute the database is
 * unhappy. `unverifiable` is a separate answer from `e2ee` because the caller
 * should tell the user different things: one is "this conversation does not
 * take this kind of message", the other is "try again".
 */
export async function postPlainThreadMessage(
  sc: SupabaseClient,
  params: { threadId: string; senderId: string; body: string; subtype?: string | null; /** One composed message (Telegraph §17.2): the same key again answers with the first one. Used while that switch is on. */ idempotencyKey?: unknown },
): Promise<PostPlainThreadMessageResult> {
  const { threadId, senderId, body } = params; const given = parseIdempotencyKey(params.idempotencyKey), key = given && await idempotentSendEnabled(sc) ? given : null; if (key) { const sent = await sentBefore(sc, params, key); if (sent) return sent; }

  // The six send gates, before anything is read or written here.
  const guard = await guardTelegraphThreadWrite(sc, threadId, senderId, { groupSend: { text: body } });
  if (!guard.ok) {
    if (guard.code === "e2ee_thread") return { ok: false, reason: "e2ee" };
    if (guard.code === "degraded_unavailable") return { ok: false, reason: "unverifiable" };
    return { ok: false, reason: guard.code, message: guard.message };
  }

  let isE2ee: boolean;
  try {
    const { data: meta, error: metaErr } = await sc
      .from("message_threads")
      .select("is_e2ee")
      .eq("id", threadId)
      .maybeSingle();
    if (metaErr) {
      logger.error({ err: metaErr, threadId }, "postPlainThreadMessage: is_e2ee read failed — refusing rather than risking plaintext in an E2EE thread");
      return { ok: false, reason: "unverifiable" };
    }
    if (!meta) return { ok: false, reason: "no_thread" };
    isE2ee = (meta as { is_e2ee?: unknown }).is_e2ee === true;
  } catch (err) {
    logger.error({ err, threadId }, "postPlainThreadMessage: is_e2ee read threw — refusing");
    return { ok: false, reason: "unverifiable" };
  }
  if (isE2ee) return { ok: false, reason: "e2ee" };

  const prepared = prepareLegacyCardWrite({ body, msg_type: "text", subtype: params.subtype });
  const now = new Date().toISOString();
  const { data: msg, error: msgErr } = await sc
    .from("messages")
    .insert({
      thread_id: threadId,
      sender_id: senderId,
      body: prepared.body,
      content_ref: prepared.contentRef,
      created_at: now,
      msg_type: "text",
      subtype: params.subtype ?? null, ...(key ? { idempotency_key: key, client_message_id: key } : {}),
    })
    .select("id, created_at")
    .single();

  if (key && isIdempotencyConflict(msgErr)) { const sent = await sentBefore(sc, params, key); if (sent) return sent; } if (msgErr || !msg) {
    logger.error({ err: msgErr, threadId }, "postPlainThreadMessage: insert failed");
    return { ok: false, reason: "insert_failed" };
  }

  // Best-effort from here: the message IS in the thread. A failed
  // `last_message_at` bump sorts the thread list wrongly; a failed publish
  // means members see it on their next fetch rather than immediately. Neither
  // un-sends the message, so neither may turn a success into a failure.
  try {
    await sc.from("message_threads").update({ last_message_at: now }).eq("id", threadId);
  } catch (err) {
    logger.warn({ err, threadId }, "postPlainThreadMessage: last_message_at bump failed (non-fatal)");
  }

  try {
    // NO BODY IN THE PAYLOAD, and the sender is excluded — the shape the text
    // send path in routes/messaging.ts uses, and the one `TelegraphEvent.payload`
    // documents ("Never include message bodies or other PII"). The MEDIA path in
    // that same file publishes `body` instead; that divergence is that path's to
    // answer for, and copying it here would make it two places instead of one.
    await publishMessageCreated( // T154 (V-TR F1): the drainer owns message.created when fan-out is in force
      sc,
      threadId,
      {
        type: "message.created",
        payload: {
          messageId: (msg as { id: string }).id,
          senderId,
          msgType: "text",
          subtype: params.subtype ?? null,
          createdAt: (msg as { created_at: string }).created_at,
        },
      },
      { excludeUserId: senderId },
    );
    await publishToThread(sc, threadId, { type: "thread.updated", payload: { lastMessageAt: now } });
  } catch (err) {
    logger.warn({ err, threadId }, "postPlainThreadMessage: realtime publish failed (non-fatal)");
  }

  return { ok: true, messageId: (msg as { id: string }).id, createdAt: (msg as { created_at: string }).created_at };
}

import { findIdempotentReplay, idempotentSendEnabled, isIdempotencyConflict, parseIdempotencyKey, replayDecision } from "../services/telegraphReliability.js";
/** The answer for a message that this sender has sent to this thread with this key before; null when there is none. */
async function sentBefore(sc: SupabaseClient, params: { threadId: string; senderId: string; body: string; subtype?: string | null }, key: string): Promise<PostPlainThreadMessageResult | null> {
  const found = await findIdempotentReplay(sc, params.threadId, params.senderId, key);
  if (found.kind === "none") return null;
  if (found.kind === "failed") {
    logger.error({ err: found.err, threadId: params.threadId }, "postPlainThreadMessage: an earlier send with this key could not be looked for — refusing rather than sending it twice");
    return { ok: false, reason: "unverifiable" };
  }
  const sent = { body: prepareLegacyCardWrite({ body: params.body, msg_type: "text", subtype: params.subtype }).body, ciphertext: null, msgType: "text", subtype: params.subtype ?? null, replyToId: null };
  return replayDecision(found.row, sent, false) === "replay" ? { ok: true, messageId: found.row.id, createdAt: found.row.created_at, replayed: true } : { ok: false, reason: "key_reused" };
}
