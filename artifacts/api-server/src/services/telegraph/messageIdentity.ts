/**
 * One message for one send, at the doors that write a photo or a video, a typed
 * message (place, timed location, Memory Note, GIF, safety status, notice) and a
 * voice message. The answer can be lost after the message was written; the app
 * then sends the same thing again under the same `clientId` and is answered with
 * the message the first request wrote, without a second push, card or notice.
 *
 * The guarantee is the database's: `messages_idempotency_uniq` (2810) allows one
 * row per (thread, sender, key). It needs no flag, as for a share
 * (shareIdentity.ts). On a database without the column, and for an older app that
 * sends no `clientId`, a message is written as it always was.
 *
 * The lookup finds only the caller's own message in the chat the route has
 * already admitted them to. A key that was used for other content is refused
 * without saying anything about that message.
 */
import { findIdempotentReplay, parseIdempotencyKey, type ReplayRow } from "../telegraphReliability.js";
import { parseKindEnvelope, type KindEnvelope } from "./messageKinds.js";
import { isMissingIdentityColumn } from "./sharedRideWrites.js";

export interface MessageIdentity {
  threadId: string;
  senderId: string;
  clientId: unknown;
}

export type EarlierMessage =
  /** Nothing with this key yet: write the message and store `key` with it (null: this request or database has none). */
  | { kind: "none"; key: string | null }
  | { kind: "found"; row: ReplayRow }
  | { kind: "refused"; code: "conflict" | "degraded_unavailable"; message: string; reason?: typeof SHARE_OVER | typeof OTHER_WORDS; err?: unknown };

/** The refusal of a repeated timed location whose first message no longer does what is asked. The app then sends it once more as a new message. */
export const SHARE_OVER = "share_over";
/** The refusal of a repeated photo or video that is in the chat with another caption. It is the caller's own message, and nothing of it is said. */
export const OTHER_WORDS = "other_words";

/**
 * `what` names the thing in the refusal. `same`: whether the stored row is what this
 * request would write. The body of a deleted row is empty, so `same` must not ask for it there.
 */
export async function findEarlierMessage(sc: any, id: MessageIdentity, what: string, same: (row: ReplayRow) => boolean): Promise<EarlierMessage> {
  const key = parseIdempotencyKey(id.clientId);
  if (key === null) return { kind: "none", key: null };
  const earlier = await findIdempotentReplay(sc, id.threadId, id.senderId, key);
  if (earlier.kind === "failed") {
    if (isMissingIdentityColumn(earlier.err as { code?: unknown; message?: unknown })) return { kind: "none", key: null };
    // Not "none": that would write the second copy.
    return { kind: "refused", code: "degraded_unavailable", message: `We could not check whether this ${what} was already sent. Please try again shortly.`, err: earlier.err };
  }
  if (earlier.kind === "none") return { kind: "none", key };
  return same(earlier.row)
    ? { kind: "found", row: earlier.row }
    : { kind: "refused", code: "conflict", message: "This message id was already used for a different message." };
}

// ── a photo or a video ───────────────────────────────────────────────────────

export async function findEarlierMedia(sc: any, id: MessageIdentity, sent: { mediaUrl: string; mediaType: string; body: string | null }): Promise<EarlierMessage> {
  const what = sent.mediaType === "video" ? "video" : "photo";
  let otherWords = false;
  const earlier = await findEarlierMessage(sc, id, what, (row) => {
    if (row.msg_type !== "media" || row.media_url !== sent.mediaUrl || row.media_type !== sent.mediaType) return false;
    otherWords = !row.deleted_at && !row.edited_at && (row.body ?? "") !== (sent.body ?? "");
    return !otherWords;
  });
  return otherWords
    ? { kind: "refused", code: "conflict", reason: OTHER_WORDS, message: `This ${what} is already in the chat with other words.` }
    : earlier;
}

/** The first message in the shape of the 201 answer. Of one that was deleted since, only that. */
export function storedMediaAnswer(row: ReplayRow, clientId: string | null): Record<string, unknown> {
  const deleted = Boolean(row.deleted_at);
  const body = deleted ? null : row.body ?? "";
  return {
    id: row.id, threadId: row.thread_id, senderId: row.sender_id, body, deleted, createdAt: row.created_at, editedAt: deleted ? null : row.edited_at ?? null,
    displayBody: body, originalBody: body, originalLanguage: null, translated: false, translationStatus: null,
    translationLabel: null, canShowOriginal: false, msgType: "media", subtype: null, clientId, replyToId: null,
    mediaUrl: deleted ? null : row.media_url ?? null,
    mediaType: deleted ? null : row.media_type ?? null,
    mediaThumbnailUrl: deleted ? null : row.media_thumbnail_url ?? null,
    mediaDurationSeconds: deleted ? null : row.media_duration_seconds ?? null,
    idempotentReplay: true,
  };
}

// ── a typed message ──────────────────────────────────────────────────────────

export interface TypedSend {
  envelope: KindEnvelope;
  msgType: string;
  subtype: string | null;
  nowMs: number;
}

export async function findEarlierTyped(sc: any, id: MessageIdentity, sent: TypedSend): Promise<EarlierMessage> {
  const earlier = await findEarlierMessage(sc, id, "message", (row) => {
    if (row.msg_type !== sent.msgType || (row.subtype ?? null) !== sent.subtype) return false;
    if (row.deleted_at) return true;
    const stored = parseKindEnvelope(row.msg_type, row.body)?.payload;
    return stored !== undefined && samePayload(stored, Date.parse(row.created_at), sent.envelope.payload, sent.nowMs);
  });
  if (earlier.kind !== "found" || earlier.row.deleted_at) return earlier;
  const ends = endOf(parseKindEnvelope(earlier.row.msg_type, earlier.row.body)?.payload);
  // "Sent" would promise a share that nobody sees any more, or that stops well before the end asked for.
  return ends !== null && (ends <= sent.nowMs || endOf(sent.envelope.payload)! - ends > SAME_LENGTH_MS)
    ? { kind: "refused", code: "conflict", reason: SHARE_OVER, message: "The earlier share has ended, or ends before the time you chose. Send it as a new message." }
    : earlier;
}

/** When a timed location ends; null for one without an end, and for every other message. */
export function endOf(payload: unknown): number | null {
  const ends = (payload as { expiresAt?: unknown } | null | undefined)?.expiresAt;
  return typeof ends === "string" && Number.isFinite(Date.parse(ends)) ? Date.parse(ends) : null;
}

/** More than two sends are apart on a slow line, and less than the choices for a share differ (15 min, 1 h, 4 h). */
const SAME_LENGTH_MS = 2 * 60_000;

/**
 * A timed location carries the moment it ends, and the app counts that from the press.
 * What the person chose is how long it runs, so that is compared, and everything else word for word.
 */
function samePayload(stored: unknown, storedAtMs: number, sent: unknown, sentAtMs: number): boolean {
  const a = stored as { expiresAt?: string | null };
  const b = sent as { expiresAt?: string | null };
  if (a.expiresAt && b.expiresAt) {
    const apart = (Date.parse(a.expiresAt) - storedAtMs) - (Date.parse(b.expiresAt) - sentAtMs);
    if (!(Math.abs(apart) <= SAME_LENGTH_MS)) return false;
    return JSON.stringify({ ...a, expiresAt: null }) === JSON.stringify({ ...b, expiresAt: null });
  }
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The first message in the shape of the 201 answer. Of one that was deleted since, what this request said itself. */
export function storedTypedAnswer(row: ReplayRow, sent: TypedSend, clientId: string | null): Record<string, unknown> {
  const envelope = (row.deleted_at ? sent.envelope : JSON.parse(row.body!)) as KindEnvelope & { schema?: string };
  return {
    id: row.id, threadId: row.thread_id, senderId: row.sender_id, createdAt: row.created_at,
    msgType: row.msg_type, subtype: row.subtype, kind: sent.envelope.kind, payload: envelope.payload,
    ...(envelope.schema ? { schema: envelope.schema } : {}),
    clientId, idempotentReplay: true, ...(row.deleted_at ? { deleted: true } : {}),
  };
}
