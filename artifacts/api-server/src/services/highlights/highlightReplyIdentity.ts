/**
 * One reply to a Highlight, one message in the chat.
 *
 * The answer to `POST /highlights/:id/reply` can be lost after the messages were
 * written. The person then presses Send again, and the app sends the same
 * `clientId` for the same text. This module finds what the first request wrote.
 *
 * A reply is two messages: the line that names the Highlight, and the text. Both
 * carry a key, because the first request can end between them. The guarantee is
 * the database's: `messages_idempotency_uniq` (2810) allows one row per (thread,
 * sender, key). Without that column the reply is written without keys, as before,
 * and so is the reply of an older app, which sends no `clientId`.
 */
import { createHash } from "node:crypto";
import { findIdempotentReplay, parseIdempotencyKey } from "../telegraphReliability.js";
import { isMissingIdentityColumn } from "../telegraph/sharedRideWrites.js";

export type EarlierReply =
  /** The text is not there yet: write what is missing, and store these columns with it. */
  | { kind: "none"; textKey: { idempotency_key?: string }; contextKey: { idempotency_key?: string } }
  /** `removed`: deleted or unsent since. It is still that reply, and it is not written a second time. */
  | { kind: "found"; removed: boolean }
  | { kind: "refused"; code: "conflict" | "degraded_unavailable"; message: string; err?: unknown };

/** The caller's own earlier reply with this id, in this chat only. `text` is what this request would write. */
export async function findEarlierHighlightReply(
  sc: any, input: { threadId: string; senderId: string; clientId: unknown; text: string },
): Promise<EarlierReply> {
  const key = parseIdempotencyKey(input.clientId);
  if (key === null) return { kind: "none", textKey: {}, contextKey: {} };
  const earlier = await findIdempotentReplay(sc, input.threadId, input.senderId, key);
  if (earlier.kind === "failed") {
    if (isMissingIdentityColumn(earlier.err as { code?: unknown; message?: unknown })) return { kind: "none", textKey: {}, contextKey: {} };
    // Not "none": that would write the second copy.
    return { kind: "refused", code: "degraded_unavailable", message: "We could not check whether this reply was already sent. Please try again shortly.", err: earlier.err };
  }
  if (earlier.kind === "none") {
    // A digest, because the client's id may already have the full length a key can have.
    return { kind: "none", textKey: { idempotency_key: key }, contextKey: { idempotency_key: createHash("sha256").update(`highlight-reply-context:${key}`).digest("hex") } };
  }
  const { row } = earlier;
  if (row.msg_type !== "text" || (!row.deleted_at && row.body !== input.text)) {
    return { kind: "refused", code: "conflict", message: "This message id was already used for a different message." };
  }
  return { kind: "found", removed: Boolean(row.deleted_at) };
}
