/**
 * One recording, one voice message. The same rule as for a share, and for
 * the same reason (shareIdentity.ts): the answer can be lost after the message was
 * written, and the app then repeats the recording under the same `clientId`.
 * What holds that together is in messageIdentity.ts.
 */
import { type ReplayRow } from "../telegraphReliability.js";
import { findEarlierMessage } from "./messageIdentity.js";
import { parseKindEnvelope } from "./messageKinds.js";
import { type VoicePayloadInput } from "./voice.js";

/** What the route answers a sent voice message with, and that this request did not send it. */
export interface StoredVoiceAnswer {
  id: string;
  threadId: string;
  senderId: string;
  createdAt: string;
  msgType: string;
  subtype: null;
  replyToId: string | null;
  kind: "VOICE";
  payload: VoicePayloadInput;
  mediaUrl: string;
  mediaType: "audio";
  mediaDurationSeconds: number;
  clientId: string | null;
  idempotentReplay: true;
  /** Deleted or unsent since: the chat does not hold it any more. */
  deleted?: true;
}

export type EarlierVoice =
  /** Nothing with this key yet: write the message and store `key` with it (null: this request or database has none). */
  | { kind: "none"; key: string | null }
  | { kind: "found"; answer: StoredVoiceAnswer }
  | { kind: "refused"; code: "conflict" | "degraded_unavailable"; message: string; err?: unknown };

/** The caller's own earlier message for this key, in this chat only. `sent` is what this request would write. */
export async function findEarlierVoice(
  sc: any,
  input: { threadId: string; senderId: string; clientId: string | null; sent: VoicePayloadInput; /** Earlier uploads of this recording, as the app names them (voiceUploadNotes.ts): a try with one of them may have arrived. */ uploadedBefore?: unknown },
): Promise<EarlierVoice> {
  const { sent } = input, addresses: unknown[] = [sent.url, ...(Array.isArray(input.uploadedBefore) ? input.uploadedBefore : [])];
  // Deleted or unsent since: its body is empty, and it is still that recording. It is not written a second time.
  const payloadOf = (row: ReplayRow) => (row.deleted_at ? sent : (parseKindEnvelope(row.msg_type, row.body)?.payload as VoicePayloadInput | undefined));
  const earlier = await findEarlierMessage(sc, input, "voice message", (row) => {
    const stored = payloadOf(row);
    return row.msg_type === "voice" && stored !== undefined && addresses.includes(stored.url) && stored.durationSeconds === sent.durationSeconds;
  });
  if (earlier.kind !== "found") return earlier;
  const { row } = earlier;
  const stored = payloadOf(row)!;
  return {
    kind: "found",
    answer: {
      id: row.id, threadId: row.thread_id, senderId: row.sender_id, createdAt: row.created_at,
      msgType: row.msg_type!, subtype: null, replyToId: row.reply_to_id ?? null, kind: "VOICE", payload: stored,
      mediaUrl: stored.url, mediaType: "audio", mediaDurationSeconds: stored.durationSeconds, clientId: input.clientId,
      idempotentReplay: true, ...(row.deleted_at ? { deleted: true as const } : {}),
    },
  };
}
