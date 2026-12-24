/**
 * Visuals service — typed wrappers over /api/visuals/*.
 *
 * Covers the generate → poll → accept flow for AI-generated event/place
 * header images.  Authorization is server-enforced; the client only passes
 * the entity identifiers and an optional style preference.
 */
import { freshToken as freshApiToken, isCurrentSessionToken, matchesCurrentSession } from './apiToken.ts';
import { isSupabaseConfigured } from '../lib/supabase.ts'; import { tr } from '../i18n/index.ts'; import { inOurWords } from '../lib/errorCopy.ts';

const BASE = (() => {
  const domain = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
  return domain.endsWith('/') ? domain.slice(0, -1) : domain;
})();

// ── Shared types ──────────────────────────────────────────────────────────────

export type VisualStatus =
  | 'queued'
  | 'generating'
  | 'ready'
  | 'failed'
  | 'blocked'
  | 'replaced';

export type VisualEntityType = 'event' | 'place' | 'trip' | 'city_guide' | 'group' | 'content';

export type VisualPurpose =
  | 'event_header'
  | 'place_header'
  | 'trip_cover'
  | 'city_guide_cover'
  | 'group_cover'
  | 'generic_content_header';

/** Raw shape returned by GET /api/visuals/:id — DB column names preserved. */
export interface GeneratedVisual {
  id: string;
  entity_type: VisualEntityType;
  entity_id: string;
  purpose: VisualPurpose;
  status: VisualStatus;
  style: string | null;
  /** Hero-size image URL (source_image_url from the DB row). */
  source_image_url: string | null;
  hero_path: string | null;
  moderation_status: string | null;
  failure_code: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Why a call did not succeed.
 *   refused      — the server (or a changed session) said no; repeating it is pointless
 *   missing      — the visual no longer exists, or the feature is off
 *   rate_limited — try again later
 *   unconfirmed  — no trustworthy answer; a write may or may not have happened
 */
export type VisualFailure = 'refused' | 'missing' | 'rate_limited' | 'unconfirmed';

export interface VisualApiResult<T = void> {
  ok: boolean;
  data?: T;
  message?: string;
  failure?: VisualFailure;
}

/** Who a request is made for, and how to abandon it. */
export interface VisualRequestContext {
  /** The viewer the request belongs to. It is never sent under another session. */
  viewerId: string | null;
  signal?: AbortSignal;
}

// ── Auth helper ───────────────────────────────────────────────────────────────

async function freshToken(): Promise<string | null> {
  if (!isSupabaseConfigured) return null;
  try {
    return freshApiToken();
  } catch {
    return null;
  }
}

const REQUEST_TIMEOUT_MS = 20_000;
const SESSION_CHANGED = tr('ui.yourSessionChangedCloseOpenAgain');

function unconfirmed(message: string): { ok: false; message: string; failure: VisualFailure } {
  return { ok: false, message, failure: 'unconfirmed' };
}

function failureForStatus(status: number): VisualFailure {
  if (status === 404) return 'missing';
  if (status === 429) return 'rate_limited';
  return status >= 400 && status < 500 && status !== 408 ? 'refused' : 'unconfirmed';
}

/**
 * One request for one viewer. `read` turns the reply body into a typed result
 * and returns null when it is not the reply that was asked for: an HTTP success
 * alone (an empty, malformed or unrelated body) is never reported as ok.
 */
async function apiCall<T>(
  path: string,
  context: VisualRequestContext,
  options: RequestInit,
  read: (body: any) => VisualApiResult<T> | null,
): Promise<VisualApiResult<T>> {
  const { viewerId, signal } = context;
  const token = await freshToken();
  if (!token) return { ok: false, message: tr('ui.notAuthenticated') };
  if (!viewerId || !(await isCurrentSessionToken(viewerId, token))) {
    return { ok: false, message: SESSION_CHANGED, failure: 'refused' };
  }
  if (signal?.aborted) return unconfirmed(tr('ui.requestCancelled2'));

  const controller = new AbortController();
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, REQUEST_TIMEOUT_MS);
  signal?.addEventListener('abort', cancel);
  try {
    const r = await fetch(`${BASE}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...(options.headers ?? {}),
      },
    });
    const json = await r.json().catch(() => null);
    if (!(await matchesCurrentSession((session) => session.user.id === viewerId))) {
      return { ok: false, message: SESSION_CHANGED, failure: 'refused' };
    }
    if (!r.ok) {
      return {
        ok: false,
        message: json?.message ?? tr('ui.couldNotCompleteRequest'),
        failure: failureForStatus(r.status),
      };
    }
    return (json && typeof json === 'object' ? read(json) : null)
      ?? unconfirmed(tr('ui.theServerSentUnexpectedReplyPleaseTry'));
  } catch (err: any) {
    return unconfirmed(controller.signal.aborted
      ? tr('ui.theRequestTookTooLongPleaseTry')
      : inOurWords(err?.message ?? tr('common.networkError')));
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0;

/** A real place without verified references is answered with 200 and no job. */
function skippedGeneration(body: any): VisualApiResult<never> | null {
  if (body.status !== 'no_reference_fallback') return null;
  return {
    ok: false,
    failure: 'refused',
    message: typeof body.message === 'string' ? body.message : tr('ui.anImageCannotGeneratedPlace'),
  };
}

// ── API wrappers ──────────────────────────────────────────────────────────────

export interface GenerateVisualInput {
  entityType: VisualEntityType;
  entityId: string;
  purpose: VisualPurpose;
  style?: string;
  preferences?: {
    people?: 'auto' | 'people' | 'no_people';
    timeOfDay?: 'auto' | 'morning' | 'afternoon' | 'sunset' | 'evening' | 'night';
    renderMode?: 'realistic' | 'illustrated';
    mood?: string;
  };
}

export interface GenerateVisualResponse {
  id: string;
  status: VisualStatus;
  entityType: VisualEntityType;
  entityId: string;
  purpose: VisualPurpose;
  style: string | null;
  imageUrl: string | null;
}

/** Request a new AI-generated visual. Returns immediately; poll for completion. */
export async function generateVisual(
  input: GenerateVisualInput,
  context: VisualRequestContext,
): Promise<VisualApiResult<GenerateVisualResponse>> {
  return apiCall<GenerateVisualResponse>(
    '/api/visuals/generate',
    context,
    { method: 'POST', body: JSON.stringify(input) },
    (body) => skippedGeneration(body)
      ?? (isId(body.id) && body.entityType === input.entityType && body.entityId === input.entityId
        ? { ok: true, data: body }
        : null),
  );
}

/** Poll the status of a visual by ID. */
export async function getVisual(
  visualId: string,
  context: VisualRequestContext,
): Promise<VisualApiResult<{ visual: GeneratedVisual }>> {
  return apiCall<{ visual: GeneratedVisual }>(
    `/api/visuals/${visualId}`,
    context,
    {},
    (body) => (body.visual?.id === visualId ? { ok: true, data: body } : null),
  );
}

/** Accept the visual. `ok` only when the server confirms it recorded the acceptance. */
export async function acceptVisual(
  visualId: string,
  context: VisualRequestContext,
): Promise<VisualApiResult<{ ok: boolean }>> {
  return apiCall<{ ok: boolean }>(
    `/api/visuals/${visualId}/accept`,
    context,
    { method: 'POST' },
    (body) => (body.ok === true
      ? { ok: true, data: { ok: true } }
      : unconfirmed(tr('ui.couldNotConfirmImageAppliedPleaseTry'))),
  );
}

/** Regenerate: retire the current visual and queue a fresh one with the same settings. */
export async function regenerateVisual(
  visualId: string,
  context: VisualRequestContext,
): Promise<VisualApiResult<{ id: string; status: VisualStatus }>> {
  return apiCall<{ id: string; status: VisualStatus }>(
    `/api/visuals/${visualId}/regenerate`,
    context,
    { method: 'POST' },
    (body) => skippedGeneration(body) ?? (isId(body.id) ? { ok: true, data: body } : null),
  );
}
