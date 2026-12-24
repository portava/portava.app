/**
 * "Save to a Memory" from the viewer's OWN post — census-media MD385, lead
 * ruling D-26j, the client half.
 *
 * The server half is `POST /api/memories/:id/items/from-post`
 * (routes/memories.ts): it accepts only the caller's own live post, picks the
 * media SERVER-side by index from the post's own `media_urls` (the client never
 * sends a URL), refuses someone else's post with the same `not_found` a missing
 * one gets, and is behind `memory_from_own_media_enabled` (seeded FALSE by
 * 3999). This module only calls it and says, in a person's words, what came
 * back. Nothing here decides ownership: the server does, and the screen shows
 * the action only on one's own post as a courtesy, not as the guard.
 */
import { freshToken as freshApiToken } from './apiToken.ts';
import { newMemoryOperationId } from './memories.ts'; import { tr } from '../i18n/index.ts';

/** The client flag, read through FeatureFlagsContext (`isEnabled`). Off: nothing shows. */
export const MEMORY_FROM_OWN_MEDIA_FLAG = 'memory_from_own_media_enabled';

/** The most media one post carries that the server will index into (MAX_POST_MEDIA_INDEX + 1). */
export const MAX_POST_MEDIA = 50;

export type SaveFromPostRefusal =
  /** 403 feature_disabled — the switch is off on the server. Not retryable. */
  | 'disabled'
  /** 404 — not the caller's post (or it was deleted or held), or the Memory is gone. Not retryable. */
  | 'not_found'
  /** 403 forbidden — the Memory is not the caller's. Not retryable. */
  | 'forbidden'
  /** 400 — the post has no media at that position. Not retryable. */
  | 'no_media'
  /** 409 — that photo is already in this Memory. Nothing to do. */
  | 'already_saved'
  /** 503 — the server could not attempt it right now. Retryable. */
  | 'unavailable'
  /** The request never reached the server. Retryable. */
  | 'network'
  /** Anything else. Retryable. */
  | 'failed';

export type SaveFromPostResult =
  | { ok: true; itemId: string | null }
  | { ok: false; kind: SaveFromPostRefusal; message: string };

/** The sentence a person sees for each outcome. The server's own words are kept where it sent them. */
export const SAVE_FROM_POST_COPY: Readonly<Record<SaveFromPostRefusal, string>> = {
  disabled: tr('memories.savingPostMemoryTurnedOffRightNow'),
  not_found: tr('memories.thisPostCantSavedMemoryMayHave'),
  forbidden: tr('memories.thatMemoryIsntYoursSoNothingAdded'),
  no_media: tr('memories.thisPostHasNoPhotoVideoSave'),
  already_saved: tr('memories.thatPhotoAlreadyMemory'),
  unavailable: tr('memories.savingMemoryIsntAvailableRightNowNothing'),
  network: tr('memories.youreOfflineNothingSavedTryAgainWhen'),
  failed: tr('memories.somethingWentWrongNothingSavedTryAgain'),
};

/** Retryable outcomes get a Try again; the rest are final. */
export function isRetryable(kind: SaveFromPostRefusal): boolean {
  return kind === 'unavailable' || kind === 'network' || kind === 'failed';
}

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

function refusalFor(status: number, body: any): SaveFromPostRefusal {
  const code = typeof body?.error === 'string' ? body.error : '';
  if (code === 'feature_disabled') return 'disabled';
  if (code === 'forbidden' || status === 403) return 'forbidden';
  if (code === 'not_found' || status === 404) return 'not_found';
  if (code === 'conflict' || status === 409) return 'already_saved';
  if (code === 'invalid_payload' || status === 400) return 'no_media';
  if (code === 'degraded_unavailable' || status === 503) return 'unavailable';
  return 'failed';
}

function isNetworkError(e: unknown): boolean {
  const m = (e instanceof Error ? e.message : String(e)).toLowerCase();
  return m.includes('failed to fetch') || m.includes('network request failed') || m.includes('networkerror') || m.includes('load failed');
}

/**
 * Copy one of the caller's own post's media into one of the caller's Memories.
 * `operationId` is the §19 idempotency key; a retry of the same intent reuses it.
 */
export async function saveOwnPostMediaToMemory(input: {
  memoryId: string;
  postId: string;
  mediaIndex: number;
  position?: number;
  operationId?: string;
}): Promise<SaveFromPostResult> {
  const operationId = input.operationId ?? newMemoryOperationId('from-post');
  try {
    const token = await freshApiToken();
    const res = await fetch(`${apiBase()}/api/memories/${encodeURIComponent(input.memoryId)}/items/from-post`, {
      method: 'POST',
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        'Content-Type': 'application/json',
        'Idempotency-Key': operationId,
      },
      body: JSON.stringify({ postId: input.postId, mediaIndex: input.mediaIndex, position: input.position ?? input.mediaIndex }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return { ok: true, itemId: typeof body?.item?.id === 'string' ? body.item.id : null };
    const kind = refusalFor(res.status, body);
    return { ok: false, kind, message: SAVE_FROM_POST_COPY[kind] };
  } catch (e) {
    const kind: SaveFromPostRefusal = isNetworkError(e) ? 'network' : 'failed';
    return { ok: false, kind, message: SAVE_FROM_POST_COPY[kind] };
  }
}

export interface SavePostReport {
  /** Media newly added. */
  saved: number;
  /** Media that were already in the Memory. */
  alreadyThere: number;
  /** How many media the post has (capped at MAX_POST_MEDIA). */
  total: number;
  /** The first refusal that stopped or interrupted the copy, if any. */
  refusal: SaveFromPostRefusal | null;
}

/**
 * Copy every media item of the post, in order. A final refusal on the first
 * item (off, not yours, gone, not your Memory) stops at once — nothing else
 * would succeed. A retryable failure part-way stops too, and the report says
 * exactly how many made it, so the screen can say "2 of 3 saved" rather than
 * "saved" or "failed".
 */
export async function saveOwnPostToMemory(input: { memoryId: string; postId: string; mediaCount: number }): Promise<SavePostReport> {
  const total = Math.max(0, Math.min(MAX_POST_MEDIA, Math.floor(input.mediaCount)));
  const report: SavePostReport = { saved: 0, alreadyThere: 0, total, refusal: null };
  for (let i = 0; i < total; i++) {
    const r = await saveOwnPostMediaToMemory({ memoryId: input.memoryId, postId: input.postId, mediaIndex: i });
    if (r.ok) { report.saved++; continue; }
    if (r.kind === 'already_saved') { report.alreadyThere++; continue; }
    report.refusal = r.kind;
    break;
  }
  return report;
}

/** The sentence for a finished copy. */
export function describeSavePostReport(report: SavePostReport, memoryTitle: string | null): string {
  const where = memoryTitle ? tr('memories.titleInQuotes', { title: memoryTitle }) : tr('memories.yourMemory');
  const done = report.saved + report.alreadyThere;
  if (report.refusal) {
    if (done === 0) return SAVE_FROM_POST_COPY[report.refusal];
    return isRetryable(report.refusal)
      ? tr('memories.ofSavedRestWerentTryAgain', { done, total: report.total, where })
      : tr('memories.ofSavedTo', { done, total: report.total, where, saveFromPostCopy: SAVE_FROM_POST_COPY[report.refusal] });
  }
  if (report.saved === 0 && report.alreadyThere > 0) return tr('memories.alreadyIn', { where });
  return tr('memories.allSavedTo', { count: report.total, where });
}
