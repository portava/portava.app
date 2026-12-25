/**
 * The recording of a voice message, known by its address: `post-media/<sender>/voice/<milliseconds>.<ending>`, as
 * the upload door in routes/telegraphVoice.ts gives it out. Who may put one into a message, and for how long.
 *
 * voiceUploadNotes.ts removes a recording that nothing names. For messages that is only safe if none can come to name it later:
 *
 *   - Only the voice door puts a recording into a message. The door for photos and videos, the one for albums, GIFs and
 *     all other structured messages, and both doors for editing refuse one. In an ordinary message an address is just
 *     words, a voice message cannot be forwarded, and nothing brings a deleted message back.
 *   - The voice door stores the address exactly as the upload gave it, so that the message is found by it, and it takes
 *     a recording for one day after its upload.
 *
 * Reports, appeals and the doors where a person saves a file have no such limit. No app gives them a recording. One that
 * was attached there by hand is found when the database is asked, right before the file is removed.
 *
 * Pure: no reads, so an outage cannot change an answer.
 */
import { sendError } from "../../lib/http.js";
import { postMediaStorageRef } from "../../lib/media/postMediaModerationHold.js";

export const RECORDING_BUCKET = "post-media";
/** How long after its upload a recording can be sent. An app keeps one that was not sent for as long as it runs. */
export const RECORDING_SENDABLE_MS = 24 * 60 * 60 * 1000;

const NAME = /^([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\/voice\/(\d+)\.[a-z0-9]+)$/i;

export interface Recording {
  /** The name in storage, and that name behind its bucket. */
  path: string;
  address: string;
  /** From the name: the clock of the server that took the upload. */
  uploadedAtMs: number;
}

/** The recording that `ref` names, in any spelling of its address. Null for everything else. */
export function recordingOf(ref: string | null | undefined): Recording | null {
  const file = postMediaStorageRef(ref ?? "");
  const name = file.kind === "object" && file.bucket === RECORDING_BUCKET ? NAME.exec(file.path) : null;
  if (!name) return null;
  const path = name[1]!.toLowerCase() + name[2]!;
  return { path, address: `${RECORDING_BUCKET}/${path}`, uploadedAtMs: Number(name[3]) };
}

/** What every door but the voice door answers. */
export const ONLY_AS_VOICE_MESSAGE = "A voice recording can only be sent as a voice message.";

/** The recordings that the parts of a structured message name: an album, a GIF, a voice message or any other. */
export function recordingsIn(part: unknown): string[] {
  if (part && typeof part === "object") return Object.values(part).flatMap(recordingsIn);
  const recording = typeof part === "string" ? recordingOf(part) : null;
  return recording ? [recording.path] : [];
}

/** The same for the stored text of a message. An ordinary message is words: only JSON is ever read for a file. */
function recordingsInBody(body: string | null): string[] {
  let message: unknown;
  try { message = JSON.parse(body ?? ""); } catch { return []; }
  return typeof message === "string" ? [] : recordingsIn(message);
}

/** An edit changes words. It does not give a message a recording that it did not have. True when it has answered. */
export function refuseRecordingByEdit(res: unknown, next: string, before: string | null): boolean {
  const had = recordingsInBody(before);
  if (recordingsInBody(next).every((path) => had.includes(path))) return false;
  sendError(res as never, "invalid_payload", ONLY_AS_VOICE_MESSAGE);
  return true;
}
