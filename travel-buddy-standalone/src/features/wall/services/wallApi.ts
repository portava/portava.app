import { withServiceRequest } from '../../../services/serviceRequest.ts';
/**
 * wallApi — the typed client for the Wall endpoints (Wall spec §26/§29).
 *
 *   GET    /api/wall?mode=&cursor=&session_intent=&limit=
 *   GET    /api/wall/live?limit=
 *   GET    /api/wall/quick-media?limit=
 *   POST   /api/wall/session-intent   { text }
 *   DELETE /api/wall/session-intent
 *   POST   /api/wall/impression       { objectId, objectType, session? }
 *   POST   /api/wall/action           { objectId, objectType, action, session? }
 *   POST   /api/wall/revalidate       { objectIds }
 *
 * FAIL-SOFT BY DESIGN (spec §34 / §40). The Wall is flag-gated OFF server-side,
 * so `feature_disabled` and "not configured / not authenticated" are NORMAL,
 * not errors: `fetchWall` returns an empty, well-formed WallResponse with
 * `degraded: true` so a safe (empty) social feed still renders. Only genuine
 * transport failures surface as `{ ok: false }`, and even then the caller keeps
 * whatever it already had — a safe social feed always remains.
 *
 * The mutation endpoints (impression/action) are strictly fire-and-forget and
 * carry only ids — never `text` or any private content (spec §32).
 */

import { isSupabaseConfigured } from '../../../lib/supabase.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from '../../../services/discoveryViewerScope.ts';
import { freshToken } from '../../../services/apiToken.ts';
import type {
  QuickMediaItem,
  StructuredIntent,
  WallMode,
  WallLane,
  WallProjection,
  WallResponse,
} from '../types/wallProjection.ts';
import type { LiveForYouItem } from '../types/liveForYou.ts'; import { tr } from '../../../i18n/index.ts';

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

/** The mutation-action verbs the server's POST /wall/action accepts. */
export type WallActionEvent =
  | 'open'
  | 'tap'
  | 'save'
  | 'hide'
  | 'report'
  | 'follow'
  | 'share';

export interface FetchWallOptions {
  mode: WallMode;
  cursor?: string | null;
  /** Temporary typed steer for THIS request only (spec §17); not persisted. */
  sessionIntent?: string | null;
  limit?: number;
  signal?: AbortSignal;
}

export type FetchWallResult =
  | { ok: true; data: WallResponse; degraded: boolean }
  | { ok: false; error: string };

export type FetchLiveResult =
  | { ok: true; liveForYou: LiveForYouItem[]; degraded: boolean }
  | { ok: false; error: string };

export type FetchQuickMediaResult =
  | { ok: true; items: QuickMediaItem[]; degraded: boolean }
  | { ok: false; error: string };

export type SessionIntentResult =
  | { ok: true; sessionIntent: StructuredIntent; resolution: IntentResolution | null } // W71
  | { ok: false; error: string; disabled?: boolean };

/** A safe, empty response — used for "not configured", "disabled", parse fail. */
function emptyWallResponse(mode: WallMode): WallResponse {
  return {
    mode,
    liveForYou: [],
    items: [],
    generatedAt: new Date().toISOString(),
  };
}

/** Normalize a raw body into a well-formed WallResponse (never crashes render). */
function normalizeWallResponse(mode: WallMode, body: Partial<WallResponse>): WallResponse {
  return {
    mode: body.mode === 'following' || body.mode === 'for_you' ? body.mode : mode,
    sessionIntent: body.sessionIntent,
    liveForYou: Array.isArray(body.liveForYou) ? body.liveForYou : [],
    items: Array.isArray(body.items) ? (body.items as WallProjection[]) : [],
    resumeCursor: typeof body.resumeCursor === 'string' ? body.resumeCursor : undefined,
    nextCursor: typeof body.nextCursor === 'string' ? body.nextCursor : undefined,
    caughtUp: body.caughtUp === true,
    // census-wall §19: the one member that tells an outage from a quiet feed.
    // Dropping it made a failed read render as "Nothing here yet".
    degraded: normalizeDegraded(body.degraded),
    generatedAt: typeof body.generatedAt === 'string' ? body.generatedAt : new Date().toISOString(),
  };
}

/** The server's failed-lane list, names only; absent when nothing failed. */
function normalizeDegraded(raw: unknown): WallLane[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const lanes = raw.filter((x): x is WallLane => typeof x === 'string' && x.length > 0);
  return lanes.length > 0 ? lanes : undefined;
}

async function readErrorCode(res: Pick<Response, 'status' | 'json'>): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string; message?: string };
    return body.error ?? body.message ?? `http_${res.status}`;
  } catch {
    return `http_${res.status}`;
  }
}

// ── GET /wall ────────────────────────────────────────────────────────────────

export async function fetchWall(opts: FetchWallOptions): Promise<FetchWallResult> {
  return withServiceRequest<FetchWallResult>(async (request) => {
    if (!isSupabaseConfigured || !apiBase()) {
      return { ok: true, data: emptyWallResponse(opts.mode), degraded: true };
    }
    const token = await request.token(tokenForWallOwner);
    if (!token) {
      // Not signed in — a safe empty feed, not an error screen.
      return { ok: true, data: emptyWallResponse(opts.mode), degraded: true };
    }

    const params = new URLSearchParams({ mode: opts.mode });
    if (opts.cursor) params.set('cursor', opts.cursor);
    if (opts.sessionIntent && opts.sessionIntent.trim()) {
      params.set('session_intent', opts.sessionIntent.trim());
    }
    if (opts.limit != null) params.set('limit', String(opts.limit));

    try {
      const res = await request.fetch(`${apiBase()}/api/wall?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: opts.signal,
      });
      if (!res.ok) {
        const code = await readErrorCode(res);
        // The Wall being disabled is a normal, degraded-but-safe state.
        if (code === 'feature_disabled') {
          return { ok: true, data: emptyWallResponse(opts.mode), degraded: true };
        }
        return { ok: false, error: code };
      }
      const body = (await res.json()) as Partial<WallResponse>;
      if (!body || !Array.isArray(body.items) || !Array.isArray(body.liveForYou)) return { ok: false, error: tr('posts.unreadableWallResponse') };
      const data = normalizeWallResponse(opts.mode, body);
      return { ok: true, data, degraded: Boolean(data.degraded?.length) };
    } catch (err: any) {
      if (err?.name === 'AbortError') return { ok: false, error: 'aborted' };
      return { ok: false, error: err?.message ?? tr('common.networkError') };
    }

  }, { signal: opts.signal }).catch((e: unknown): FetchWallResult => { return { ok: false, error: e instanceof Error ? e.message : tr('common.networkError') }; });
}

// ── GET /wall/live ───────────────────────────────────────────────────────────

export async function fetchLiveForYou(opts: {
  limit?: number;
  signal?: AbortSignal;
} = {}): Promise<FetchLiveResult> {
  return withServiceRequest<FetchLiveResult>(async (request) => {
    if (!isSupabaseConfigured || !apiBase()) {
      return { ok: true, liveForYou: [], degraded: true };
    }
    const token = await request.token(tokenForWallOwner);
    if (!token) return { ok: true, liveForYou: [], degraded: true };

    const params = new URLSearchParams();
    if (opts.limit != null) params.set('limit', String(opts.limit));

    try {
      const res = await request.fetch(`${apiBase()}/api/wall/live?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: opts.signal,
      });
      if (!res.ok) {
        const code = await readErrorCode(res);
        if (code === 'feature_disabled') return { ok: true, liveForYou: [], degraded: true };
        return { ok: false, error: code };
      }
      const body = (await res.json()) as { liveForYou?: LiveForYouItem[] };
      if (!Array.isArray(body?.liveForYou)) return { ok: false, error: tr('posts.unreadableLiveResponse') };
      return {
        ok: true,
        liveForYou: Array.isArray(body.liveForYou) ? body.liveForYou : [],
        degraded: false,
      };
    } catch (err: any) {
      if (err?.name === 'AbortError') return { ok: false, error: 'aborted' };
      return { ok: false, error: err?.message ?? tr('common.networkError') };
    }

  }, { signal: opts.signal }).catch((e: unknown): FetchLiveResult => { return { ok: false, error: e instanceof Error ? e.message : tr('common.networkError') }; });
}

// ── GET /wall/quick-media (spec §18) ─────────────────────────────────────────

/**
 * The Stories / Quick Media row's data source. Same fail-soft contract as the
 * live strip: "not configured / not signed in / feature disabled" is an empty,
 * degraded row — never an error the feed has to show.
 */
export async function fetchQuickMedia(opts: {
  limit?: number;
  signal?: AbortSignal;
} = {}): Promise<FetchQuickMediaResult> {
  return withServiceRequest<FetchQuickMediaResult>(async (request) => {
    if (!isSupabaseConfigured || !apiBase()) {
      return { ok: true, items: [], degraded: true };
    }
    const token = await request.token(tokenForWallOwner);
    if (!token) return { ok: true, items: [], degraded: true };

    const params = new URLSearchParams();
    if (opts.limit != null) params.set('limit', String(opts.limit));

    try {
      const res = await request.fetch(`${apiBase()}/api/wall/quick-media?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: opts.signal,
      });
      if (!res.ok) {
        const code = await readErrorCode(res);
        if (code === 'feature_disabled') return { ok: true, items: [], degraded: true };
        return { ok: false, error: code };
      }
      const body = (await res.json()) as { items?: QuickMediaItem[] };
      if (!Array.isArray(body?.items)) return { ok: false, error: tr('posts.unreadableMediaResponse') };
      return {
        ok: true,
        items: Array.isArray(body.items) ? body.items : [],
        degraded: false,
      };
    } catch (err: any) {
      if (err?.name === 'AbortError') return { ok: false, error: 'aborted' };
      return { ok: false, error: err?.message ?? tr('common.networkError') };
    }

  }, { signal: opts.signal }).catch((e: unknown): FetchQuickMediaResult => { return { ok: false, error: e instanceof Error ? e.message : tr('common.networkError') }; });
}

// ── POST /wall/session-intent ────────────────────────────────────────────────

export async function setSessionIntent(text: string): Promise<SessionIntentResult> {
  return withServiceRequest<SessionIntentResult>(async (request) => {
    if (!isSupabaseConfigured || !apiBase()) {
      return { ok: false, error: 'not_configured', disabled: true };
    }
    const token = await request.token(tokenForWallOwner);
    if (!token) return { ok: false, error: 'not_authenticated' };

    try {
      const res = await request.fetch(`${apiBase()}/api/wall/session-intent`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) {
        const code = await readErrorCode(res);
        return { ok: false, error: code, disabled: code === 'feature_disabled' };
      }
      const body = (await res.json()) as { sessionIntent?: StructuredIntent; intentResolution?: string };
      if (!body.sessionIntent) return { ok: false, error: 'malformed_response' };
      return { ok: true, sessionIntent: body.sessionIntent, resolution: readIntentResolution(body.intentResolution) }; // W71
    } catch (err: any) {
      return { ok: false, error: err?.message ?? tr('common.networkError') };
    }

  }).catch((e: unknown): SessionIntentResult => { return { ok: false, error: e instanceof Error ? e.message : tr('common.networkError') }; });
}

// ── DELETE /wall/session-intent ──────────────────────────────────────────────

export async function clearSessionIntent(): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: true };
  const token = await tokenForWallOwner();
  if (!token) return { ok: true };

  try {
    const res = await fetch(`${apiBase()}/api/wall/session-intent`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return { ok: false, error: await readErrorCode(res) };
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? tr('common.networkError') };
  }
}

// ── POST /wall/impression + /wall/action (fire-and-forget, ids only) ─────────

export interface WallMutationTarget {
  objectId: string;
  objectType: string;
  session?: string | null;
}

async function postJson(path: string, payload: Record<string, unknown>): Promise<boolean> {
  if (!isSupabaseConfigured || !apiBase()) return false;
  const token = await tokenForWallOwner();
  if (!token) return false;
  try {
    const response = await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return response.ok;
  } catch {
    return false;
    // Fire-and-forget: an impression/action that fails to record must never
    // affect the feed the user is looking at (spec §40).
  }
}

/** Record that an object was seen. Carries ONLY ids (never text — spec §32). */
export async function sendImpression(target: WallMutationTarget): Promise<void> {
  await postJson('/api/wall/impression', {
    objectId: target.objectId,
    objectType: target.objectType,
    ...(target.session ? { session: target.session } : {}),
  });
}

// ── POST /wall/revalidate (spec §31 revalidate eligibility, §37 takedowns) ───

/**
 * Ask the server which of these cached objects the viewer may STILL be shown.
 *
 * The answer is an ALLOWLIST, and the failure modes are deliberately
 * indistinguishable from "nothing is eligible" only where that is the safe
 * reading. Three distinct outcomes:
 *
 *   { ok: true,  eligibleObjectIds }  — authoritative. Anything absent from the
 *                                       list has been taken down, deleted,
 *                                       blocked, hidden or narrowed out, and the
 *                                       caller MUST drop it.
 *   { ok: false }                     — the server was not reached (offline, or
 *                                       the app is not configured). NOT a
 *                                       verdict: the caller leaves the cache
 *                                       alone and retries later, because
 *                                       deleting a whole cached feed on a flaky
 *                                       connection would destroy the offline
 *                                       behaviour §31 requires.
 *
 * The distinction matters: an empty `eligibleObjectIds` from a REACHED server is
 * a real "all of it is gone", and is honoured.
 */
export async function revalidateCachedObjects(
  objectIds: string[],
): Promise<{ ok: true; eligibleObjectIds: string[] } | { ok: false; error: string }> {
  const ids = [...new Set(objectIds)].filter((id) => typeof id === 'string' && id.length > 0);
  if (ids.length === 0) return { ok: true, eligibleObjectIds: [] };
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  const token = await tokenForWallOwner();
  if (!token) return { ok: false, error: 'not_authenticated' };
  try {
    const res = await fetch(`${apiBase()}/api/wall/revalidate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ objectIds: ids.slice(0, 50) }),
    });
    if (!res.ok) {
      const code = await readErrorCode(res);
      // The Wall being switched off is not a moderation verdict about the cache.
      return { ok: false, error: code };
    }
    const body = (await res.json()) as { eligibleObjectIds?: unknown };
    const eligible = Array.isArray(body?.eligibleObjectIds)
      ? body.eligibleObjectIds.filter((x): x is string => typeof x === 'string')
      : [];
    return { ok: true, eligibleObjectIds: eligible };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? tr('common.networkError') };
  }
}

/** Record a user action on an object. Carries ONLY ids + verb (never text). */
export async function sendAction(
  target: WallMutationTarget,
  action: WallActionEvent,
): Promise<boolean> {
  return postJson('/api/wall/action', {
    objectId: target.objectId,
    objectType: target.objectType,
    action,
    ...(target.session ? { session: target.session } : {}),
  });
}

// ── W71: the four outcomes of a session-intent parse ─────────────────────────
//
// APPENDED AT THE END OF THIS FILE ON PURPOSE. `docs/architecture/census-wall.md`
// cites this file by LINE NUMBER, and inserting these declarations next to the
// code that uses them silently moved four of those pointers. Everything new
// goes below the last pre-existing export so no existing citation shifts. That
// is not tidiness: a census pointer that has quietly slid a few lines is
// indistinguishable from one that was always wrong.

/**
 * Which of the four outcomes produced the server's interpretation (Wall §17 /
 * census W71). `engine_unavailable` is an OUTAGE of the shared Global Input
 * Intelligence engine: the request succeeded, the steer still applies, and
 * NOTHING was established about what the user said. It must never be rendered
 * as "nothing matched" — that reports an outage as a fact about the user.
 */
export type IntentResolution =
  | 'resolved'
  | 'resolved_no_entities'
  | 'no_text'
  | 'engine_unavailable';

const KNOWN_INTENT_RESOLUTIONS: readonly string[] = [
  'resolved',
  'resolved_no_entities',
  'no_text',
  'engine_unavailable',
];

/**
 * An unrecognised or absent value becomes null — "the server did not say" —
 * never a verdict. A server older than this field says nothing, and inventing
 * `resolved_no_entities` on its behalf would put words in its mouth about the
 * user's words.
 */
function readIntentResolution(raw: string | undefined): IntentResolution | null {
  return KNOWN_INTENT_RESOLUTIONS.includes(raw ?? '') ? (raw as IntentResolution) : null;
}


async function tokenForWallOwner(): Promise<string | null> {
  const scope = currentDiscoveryScope();
  const token = await freshToken();
  return isCurrentDiscoveryScope(scope) ? token : null;
}
