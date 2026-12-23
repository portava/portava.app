/**
 * One share, one message (CB89).
 *
 * The answer to `POST /threads/:threadId/share` can be lost after the message was
 * written. The person then presses Send again, and the app sends the same
 * `clientId` for the same try. This module finds the message the first request
 * wrote, so the second one is answered with it instead of writing a copy.
 *
 * The guarantee is the database's: `messages_idempotency_uniq` (2810) allows one
 * row per (thread, sender, key). It needs no flag, as for the shared ride
 * (sharedRideWrites.ts). On a database without the column the share is written
 * without a key, exactly as before. An older app sends no `clientId` and gets the
 * route it always had.
 */
import { findIdempotentReplay, parseIdempotencyKey } from "../telegraphReliability.js";
import { isMissingIdentityColumn } from "./sharedRideWrites.js";
import { parsePortavaObjectBody, type buildPortavaObjectBody } from "./shareables.js";
import { msgTypeOf } from "./vocabulary.js";

type ShareBody = ReturnType<typeof buildPortavaObjectBody> & { schema?: string };

export interface StoredShareAnswer {
  id: string;
  threadId: string;
  senderId: string;
  createdAt: string;
  msgType: string | null;
  subtype: string | null;
  share: ShareBody;
  idempotentReplay: true;
  /** Deleted or unsent since: the chat does not hold it any more. An older app does not know this field. */
  deleted?: true;
}

export type EarlierShare =
  /** Nothing with this key yet: write the message and store `key` with it (null: this request or database has none). */
  | { kind: "none"; key: string | null }
  | { kind: "found"; answer: StoredShareAnswer }
  | { kind: "refused"; code: "conflict" | "degraded_unavailable"; message: string; err?: unknown };

/** The caller's own earlier message for this key, in this chat only. `sent` is the body this request would write. */
export async function findEarlierShare(
  sc: any,
  input: { threadId: string; senderId: string; clientId: unknown; sent: ShareBody },
): Promise<EarlierShare> {
  const key = parseIdempotencyKey(input.clientId);
  if (key === null) return { kind: "none", key: null };
  const earlier = await findIdempotentReplay(sc, input.threadId, input.senderId, key);
  if (earlier.kind === "failed") {
    if (isMissingIdentityColumn(earlier.err as { code?: unknown; message?: unknown })) return { kind: "none", key: null };
    // Not "none": that would write the second copy.
    return { kind: "refused", code: "degraded_unavailable", message: "We could not check whether this was already shared. Please try again shortly.", err: earlier.err };
  }
  if (earlier.kind === "none") return { kind: "none", key };
  const { row } = earlier;
  // Deleted or unsent since: its body is empty, and it is still that share. It is not written a second time.
  const stored = row.deleted_at ? input.sent : parsePortavaObjectBody(row.body);
  if (row.msg_type !== msgTypeOf("PORTAVA_OBJECT") || !stored || stored.objectType !== input.sent.objectType
    || stored.objectId !== input.sent.objectId || (stored.caption ?? null) !== (input.sent.caption ?? null)) {
    return { kind: "refused", code: "conflict", message: "This message id was already used for a different message." };
  }
  return {
    kind: "found",
    answer: {
      id: row.id, threadId: row.thread_id, senderId: row.sender_id, createdAt: row.created_at,
      msgType: row.msg_type, subtype: row.subtype, share: row.deleted_at ? input.sent : JSON.parse(row.body!) as ShareBody, idempotentReplay: true, ...(row.deleted_at ? { deleted: true as const } : {}),
    },
  };
}
