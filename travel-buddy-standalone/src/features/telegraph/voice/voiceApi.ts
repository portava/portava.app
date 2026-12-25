/**
 * Telegraph §6.2 VOICE — the two calls the composer makes.
 *
 *   POST /api/telegraph/voice/upload    raw M4A bytes  → a storage path
 *   POST /api/threads/:id/voice         the path + meta → the message
 *
 * TWO CALLS AND NOT ONE, and the split is the server's: the upload is
 * rate-limited, sniffed and location-scrubbed before anything is written, and
 * the send re-checks thread membership at the moment the row is written. A
 * single call would have had to choose which of those two moments to do the
 * membership check at, and either choice is wrong.
 *
 * WHAT HAPPENS WHEN A SEND FAILS AFTER AN UPLOAD SUCCEEDS: the uploaded file is
 * in storage and no message names it. The app keeps its address and can send it
 * later. Once the table for it is installed, the server notes every upload and
 * can remove those that were never sent, two days later at the earliest, when
 * the owner of the app has switched that on. So that a removed file is never
 * sent, the server then takes an upload for one day. After that it answers
 * RECORDING_EXPIRED, and the sheet uploads the recording again, for the same
 * message. Photos and videos have no such note: see `docs/BUILD-BACKLOG.md`.
 */
import { isSupabaseConfigured } from '../../../lib/supabase.ts';
import { freshToken } from '../../../services/apiToken.ts'; import { currentAccountKey } from '../../../services/observedOwnerSnapshot.ts'; import { mayHaveRun } from '../../../services/mayHaveRun.ts'; import { CHANGE_ANSWER_MS, UPLOAD_ANSWER_MS, answerWithin } from '../../../lib/answerWithin.ts'; import { tr, errorText } from '../../../i18n/index.ts';

/** The server does not take this upload any more, because it may be gone. Nothing was sent. The recording has to be uploaded again. */
export const RECORDING_EXPIRED = 'recording_expired';

export interface VoiceUploadResult {
  url: string;
  path: string;
  mimeType: string;
  sizeBytes: number;
  maxDurationSeconds: number;
  maxWaveformPeaks: number;
}

export interface VoiceMessage {
  id: string;
  threadId: string;
  senderId: string;
  createdAt: string;
  msgType: string;
  kind: 'VOICE';
  payload: {
    url: string;
    durationSeconds: number;
    waveform: number[];
    mimeType: string;
    sizeBytes?: number | null;
  };
  mediaUrl: string;
  mediaType: string;
  mediaDurationSeconds: number;
  clientId: string | null;
  /** This recording was sent before, and the message has been removed from the chat since. Nothing was sent now. */
  deleted?: boolean;
}

export type VoiceResult<T> = { ok: true; data: T } | { ok: false; error: string; message?: string; /** The message may be in the chat: its answer was lost, or says nothing about that. */ unconfirmed?: true };

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

/** 128 kbit a second. A recording that goes up more slowly than this is given up in the end. */
const SLOW_LINE_BYTES_PER_MS = 16;

/**
 * Upload the recording.
 *
 * The local file is read into a Blob and POSTed as raw bytes with the
 * container as `Content-Type`, exactly as `services/media.ts#uploadMedia` does
 * for photos — the server's body reader keys off the content type, and
 * `express.json` skips a non-JSON body, which is why this works alongside the
 * global parser.
 *
 * It ends when the person cancels it (`cancel`), or after UPLOAD_ANSWER_MS and the
 * time the file takes on a slow line. Five minutes of speech are about 4.8 MB.
 */
export async function uploadVoiceRecording(
  localUri: string,
  mimeType = 'audio/mp4',
  cancel?: AbortSignal,
): Promise<VoiceResult<VoiceUploadResult>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'unconfigured' };
  const late: VoiceResult<VoiceUploadResult> = { ok: false, error: 'network', message: tr('telegraph.theUploadTookTooLongSoNothing') };
  const account = currentAccountKey();
  const ready = await answerWithin(UPLOAD_ANSWER_MS, () => tokenAndFile(localUri), late);
  if ('ok' in ready) return ready;
  // The token is that of whoever is signed in now. Nobody's voice goes up as another person's.
  if (cancel?.aborted || currentAccountKey() !== account) return CANCELLED;
  return answerWithin(UPLOAD_ANSWER_MS + Math.ceil((ready.blob.size || 0) / SLOW_LINE_BYTES_PER_MS), async (limit) => {
    const stop = new AbortController(), end = () => stop.abort();
    for (const signal of [limit, cancel]) { if (signal?.aborted) end(); signal?.addEventListener('abort', end); }
    try { return await postFile(stop.signal, ready, mimeType); } finally { limit.removeEventListener('abort', end); cancel?.removeEventListener('abort', end); }
  }, late);
}

const CANCELLED = { ok: false, error: 'cancelled' } as const;

async function tokenAndFile(localUri: string): Promise<{ token: string; blob: Blob } | Extract<VoiceResult<never>, { ok: false }>> {
  const token = await freshToken();
  if (!token) return { ok: false, error: 'unauthenticated' };

  try {
    const read = await fetch(localUri);
    return { token, blob: await read.blob() };
  } catch (e) {
    return {
      ok: false,
      error: 'read_failed',
      message: errorText(e, tr('telegraph.couldNotReadRecording')),
    };
  }
}

async function postFile(signal: AbortSignal, { token, blob }: { token: string; blob: Blob }, mimeType: string): Promise<VoiceResult<VoiceUploadResult>> {
  try {
    const res = await fetch(`${apiBase()}/api/telegraph/voice/upload`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': mimeType, Authorization: `Bearer ${token}` },
      body: blob,
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}) as any);
      return { ok: false, error: String(body?.error ?? res.status), message: body?.message };
    }
    return { ok: true, data: (await res.json()) as VoiceUploadResult };
  } catch (e) {
    if (signal.aborted) return CANCELLED;
    return { ok: false, error: 'network', message: e instanceof Error ? e.message : undefined };
  }
}

/** Send the uploaded recording into a thread as a §6.2 VOICE message. */
export async function sendVoiceMessage(
  threadId: string,
  payload: {
    url: string;
    durationSeconds: number;
    waveform: number[];
    mimeType: string;
    sizeBytes?: number | null;
  },
  opts?: { replyToId?: string | null; /** The same for every try of one recording, so that the server answers a repeated one with the first. */ clientId?: string | null; /** Where this recording had been uploaded before: a try with one of these may have arrived, and it is this message. */ uploadedBefore?: string[]; /** Asked right before the request leaves the phone. */ mayLeave?: () => boolean },
): Promise<VoiceResult<VoiceMessage>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'unconfigured' };
  let left = false; // what has left may still arrive without an answer; what has not left by then never does
  const lost = (): VoiceResult<VoiceMessage> => ({ ok: false, error: 'network', ...(left ? { unconfirmed: true as const } : {}) });
  const sent = await answerWithin(CHANGE_ANSWER_MS, async (signal): Promise<VoiceResult<VoiceMessage>> => {
    const token = await freshToken();
    if (!token) return { ok: false, error: 'unauthenticated' };
    if (signal.aborted || opts?.mayLeave?.() === false) return CANCELLED;
    left = true;
    const res = await fetch(`${apiBase()}/api/threads/${threadId}/voice`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        payload,
        replyToId: opts?.replyToId ?? null,
        clientId: opts?.clientId ?? null,
        ...(opts?.uploadedBefore?.length ? { uploadedBefore: opts.uploadedBefore } : {}),
      }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}) as any);
      return { ok: false, error: String(body?.error ?? res.status), message: body?.message, ...(mayHaveRun(res.status, body?.error) ? { unconfirmed: true as const } : {}) };
    }
    return { ok: true, data: (await res.json()) as VoiceMessage };
  }, null).catch(() => null);
  return sent ?? lost();
}
