/**
 * Recordings of voice messages that were never sent.
 *
 * The app uploads a recording first and then sends the message. When the second step fails, the file stays in storage
 * and nothing names it. So the upload door writes a note before it writes the file, the send door drops the note when
 * the message is stored, and once an hour (lib/voiceUploadSweep.ts) the files of the notes that are left are removed.
 *
 * A note only says that a recording may be left over. Before a file goes, all of this holds:
 *   - it is two days old by the clock of the database (the note), of the server (its name) and of the storage. For one
 *     day it can be sent (voiceRecordings.ts). The second day is for what the door let through just before that: nothing
 *     here ends a request, and one that got no answer may still have been carried out;
 *   - the switch is still on, and the database finds nothing that names it: no message, no earlier text of one, no
 *     report, appeal or moderation record, and no place where the app saves a file. This is asked for each file right before
 *     it is removed. What comes in between that answer and the removal is not seen; only a request made by hand can do that.
 * Whatever cannot be read, dated or removed for certain keeps both the file and its note, and counts as a failure.
 *
 * The table, its function and the switch come with test/db/proposals/voice_upload_notes.sql. Without them uploads and
 * sends go on as they always did, and nothing is removed.
 */
import { isAbsentTableError } from "../../lib/absentTableError.js";
import { within } from "../../lib/boundedReads.js";
import { readFlagState } from "../../lib/capability/schemaCapability.js";
import { logger } from "../../lib/logger.js";
import { provesObjectMissing, removeObjects } from "../../lib/media/objectRemoval.js";
import { PENDING_UPLOAD_ORPHAN_CUTOFF_MS } from "../media/PendingUploadSweep.js";
import { RECORDING_BUCKET, RECORDING_SENDABLE_MS, recordingOf, type Recording } from "./voiceRecordings.js";

const log = logger.child({ service: "voiceUploadNotes" });

/** In no case shorter than a signed upload can live. */
export const RECORDING_KEPT_MS = Math.max(2 * RECORDING_SENDABLE_MS, PENDING_UPLOAD_ORPHAN_CUTOFF_MS);
/** Nobody waits longer than this for a note: without it the recording is only never cleaned up. */
const NOTE_ANSWER_MS = 3_000;

const switchState = (sc: any) => readFlagState(sc, "voice_upload_cleanup_enabled");

/** Before the file is stored, so that no file is ever there without its note. Never a reason to refuse the upload. */
export async function noteVoiceUpload(sc: any, ownerId: string, path: string): Promise<void> {
  try {
    const { error } = await sc.from("voice_upload_notes").insert({ path, owner_id: ownerId }).abortSignal(AbortSignal.timeout(NOTE_ANSWER_MS));
    if (error && !isAbsentTableError(error)) log.warn({ err: error }, "voice upload not noted: it will not be cleaned up if it is never sent");
  } catch (err) {
    log.warn({ err }, "voice upload not noted: it will not be cleaned up if it is never sent");
  }
}

/** A message holds the recording now. If this fails, the hourly pass finds the message itself. */
export async function dropVoiceUploadNote(sc: any, { path }: Recording): Promise<void> {
  try {
    const { error } = await sc.from("voice_upload_notes").delete().eq("path", path);
    if (error && !isAbsentTableError(error)) log.warn({ err: error }, "note of a sent recording not dropped");
  } catch (err) {
    log.warn({ err }, "note of a sent recording not dropped");
  }
}

// ── the late send ────────────────────────────────────────────────────────────

/** The refusal of a recording that may be gone. The app then uploads it again, under the same id for the message. */
export const RECORDING_EXPIRED = "recording_expired";
/**
 * For apps that do not know the code yet. They show it, but not after a try whose answer was lost: then they say at every
 * press that the message may have arrived. So the proposal is applied only when such apps are rare.
 */
export const RECORDING_EXPIRED_MESSAGE =
  "This recording was uploaded more than a day ago, so it has to be uploaded again. Press Send once more. If that does not help, discard it and record it again.";

/**
 * Whether the door refuses this recording for its age. Without the switch there is no table, so it was never noted and
 * nothing removes it. A switch that is off changes nothing: it may have been on, and this file may be gone.
 */
export async function recordingExpired(sc: any, recording: Recording, nowMs: number): Promise<boolean> {
  return nowMs - recording.uploadedAtMs > RECORDING_SENDABLE_MS && (await switchState(sc)) !== "absent";
}

// ── the hourly pass ──────────────────────────────────────────────────────────

/** How many recordings a pass looks at, how long it goes on, and how long it waits for one answer. The rest waits for the next. */
const FILES_PER_PASS = 100, PASS_MS = 5 * 60_000, ANSWER_MS = 30_000;

export type VoiceUploadPass =
  | { state: "off" }
  /** Nothing is known, and nothing was removed. */
  | { state: "unreadable" }
  /**
   * `removed`: the file is gone and so is its note, also where the file was never stored. `kept`: the file stays, because
   * something names it, it is too young by some clock, or the switch went off. `failed`: not read, or not removed for certain.
   */
  | { state: "ran"; removed: number; kept: number; failed: number };

/** Throws when an answer does not come. */
const answer = <T>(work: PromiseLike<T>) => within(ANSWER_MS, "unsent recordings", work);

export async function removeUnsentRecordings(sc: any, nowMs: number): Promise<VoiceUploadPass> {
  const end = Date.now() + PASS_MS;
  const state = await answer(switchState(sc));
  if (state === "unreadable") return { state };
  if (state !== "on") return { state: "off" };
  const { data: notes, error } = await answer<any>(sc.from("voice_upload_notes").select("path").lt("created_at", new Date(nowMs - RECORDING_KEPT_MS).toISOString())
    .order("waiting_since").order("path").limit(FILES_PER_PASS));
  if (error || !Array.isArray(notes)) {
    log.warn({ err: error }, "unsent recordings could not be read: nothing was removed");
    return { state: "unreadable" };
  }
  const pass = { state: "ran" as const, removed: 0, kept: 0, failed: 0 };
  for (const { path } of notes) {
    if (Date.now() > end) break;
    try {
      pass[await removeRecording(sc, String(path), nowMs)] += 1;
    } catch (err) {
      // No answer. The others would only wait as well.
      log.warn({ err }, "unsent recording not removed");
      pass.failed += 1;
      break;
    }
  }
  return pass;
}

async function removeRecording(sc: any, path: string, nowMs: number): Promise<"removed" | "kept" | "failed"> {
  // Whatever comes of it now, next time the others come first.
  const { error: orderError } = await answer<any>(sc.from("voice_upload_notes").update({ waiting_since: new Date(nowMs).toISOString() }).eq("path", path));
  // What the table says is data: only a recording, by the name its upload gave it, is ever removed.
  const recording = recordingOf(`${RECORDING_BUCKET}/${path}`);
  if (orderError || recording?.path !== path) return "failed";
  const young = (madeAtMs: number) => nowMs - madeAtMs <= RECORDING_KEPT_MS;
  if (young(recording.uploadedAtMs)) return "kept";

  const look = () => answer<any>(sc.storage.from(RECORDING_BUCKET).info(path));
  let { data: file, error } = await look();
  if (file) {
    const times = [file.createdAt, file.lastModified].map((time) => Date.parse(String(time))).filter(Number.isFinite);
    if (times.length === 0) return "failed";
    if (times.some(young)) return "kept";
    const { data: unsent, error: unknown } = await answer<any>(sc.rpc("voice_upload_unsent", { note: path }));
    if (unknown) { log.warn({ err: unknown }, "not known whether a recording was sent: it stays"); return "failed"; }
    if (unsent !== true) return "kept";
    await answer(removeObjects(sc, RECORDING_BUCKET, [path]));
    // Whatever the storage said to that, it counts only when the file is no longer there.
    ({ data: file, error } = await look());
  }
  if (file || !(await answer(provesObjectMissing(sc, RECORDING_BUCKET, error)))) return "failed";

  // The file is gone, or was never stored. Only now the note goes: until then it is all that knows of the file.
  const { error: noteError } = await answer<any>(sc.from("voice_upload_notes").delete().eq("path", path));
  return noteError ? "failed" : "removed";
}
