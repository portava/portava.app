/**
 * Memory social and browse calls — testing mode WP-06.
 *
 * The server routes were built and unreached: participant tags (§17 ADD_PERSON
 * consent / REMOVE_PERSON), save, the share gate, the saved shelf, and the
 * owner-private projections (§18 MemoryTimelineProjection, PlaceMemoryProjection,
 * PeopleMemoryProjection, TripMemoryProjection). This module is their client.
 *
 * Every function answers `{ ok: true, ... }` or `{ ok: false, kind, message }`.
 * A read that failed is NEVER returned as an empty list: the server refuses with
 * `degraded_unavailable` precisely so "we could not build your timeline" and
 * "you have no memories" stay different sentences (DV-83), and this client keeps
 * them different.
 *
 * Kept apart from `memories.ts` so that file's cited lines do not move; the one
 * helper it shares (`newMemoryOperationId`) is imported, not copied.
 */
import { detailSession, type MemoryDetailAccess } from './memoryOwnerRequest.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';
import { freshToken } from './apiToken.ts';
import { newMemoryOperationId, type Memory, type MemoryWriteErrorKind } from './memories.ts'; import { tr } from '../i18n/index.ts';

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

export type MemorySocialErrorKind = MemoryWriteErrorKind;

export type MemorySocialResult<T> =
  | ({ ok: true } & T)
  | { ok: false; kind: MemorySocialErrorKind; message: string };

const KNOWN: readonly MemorySocialErrorKind[] = [
  'conflict', 'not_found', 'forbidden', 'invalid_payload', 'unauthenticated',
  'degraded_unavailable', 'feature_disabled', 'db_error', 'network_unreachable',
];

function kindOf(status: number, body: unknown): MemorySocialErrorKind {
  const code = (body as { error?: unknown } | null)?.error;
  if (typeof code === 'string' && (KNOWN as readonly string[]).includes(code)) return code as MemorySocialErrorKind;
  if (status === 409) return 'conflict';
  if (status === 404) return 'not_found';
  if (status === 403) return 'forbidden';
  if (status === 401) return 'unauthenticated';
  if (status === 400) return 'invalid_payload';
  if (status === 503) return 'degraded_unavailable';
  return 'db_error';
}

const FALLBACK_MESSAGE: Record<MemorySocialErrorKind, string> = {
  conflict: tr('memories.thisChangedWhileWereLookingReloadTry'),
  not_found: tr('memories.thisIsNotAvailable'),
  forbidden: tr('memories.youCannotDoHere'),
  invalid_payload: tr('memories.thatRequestNotValid'),
  unauthenticated: tr('memories.pleaseSignInAgain'),
  degraded_unavailable: tr('memories.thisCouldNotLoadedRightNowPlease'),
  feature_disabled: tr('memories.thisNotAvailableYet'),
  db_error: tr('common.somethingWentWrongPleaseTryAgain'),
  network_unreachable: tr('memories.youAppearOfflineCheckConnectionTryAgain'),
};

function fail(kind: MemorySocialErrorKind, message?: unknown): { ok: false; kind: MemorySocialErrorKind; message: string } {
  return { ok: false, kind, message: typeof message === 'string' && message ? message : FALLBACK_MESSAGE[kind] };
}

/**
 * One request. `pick` turns a 200 body into the success payload, or null when
 * the body is not the shape this route promises — a malformed 200 is an error,
 * not an empty result.
 */
async function call<T extends object>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  pick: (body: any) => T | null,
  opts?: { body?: object; headers?: Record<string, string>; access?: MemoryDetailAccess },
): Promise<MemorySocialResult<T>> {
  try {
    const access = opts?.access;
    const res = access
      ? await fetchOwnedApi(path, {
        owner: detailSession(access), signal: access.signal, isCurrent: access.isCurrent,
        method, headers: opts.headers, body: opts.body,
      })
      : await send(method, path, opts);
    const json = await res.json().catch(() => null);
    if (!res.ok) return fail(kindOf(res.status, json), access ? undefined : (json as { message?: unknown } | null)?.message);
    const picked = json === null ? null : pick(json);
    if (picked === null) return fail('db_error', tr('memories.theServerAnsweredShapeAppDoesNot'));
    return { ok: true, ...picked };
  } catch (e) {
    const m = (e instanceof Error ? e.message : String(e)).toLowerCase();
    const offline = m.includes('network request failed') || m.includes('failed to fetch')
      || m.includes('networkerror') || m.includes('load failed');
    return fail(offline ? 'network_unreachable' : 'db_error');
  }
}

async function send(method: string, path: string, opts?: { body?: object; headers?: Record<string, string> }) {
  const token = await freshToken();
  return fetch(`${apiBase()}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...opts?.headers,
    },
    ...(opts?.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
}

const enc = encodeURIComponent;

// ── Save (HM-F13) ─────────────────────────────────────────────────────────────

export function saveMemory(memoryId: string, access?: MemoryDetailAccess): Promise<MemorySocialResult<{ savedByMe: boolean }>> {
  return call('POST', `/api/memories/${enc(memoryId)}/save`, (b) => (b.savedByMe === true ? { savedByMe: b.savedByMe } : null), { access });
}

export function unsaveMemory(memoryId: string, access?: MemoryDetailAccess): Promise<MemorySocialResult<{ savedByMe: boolean }>> {
  return call('DELETE', `/api/memories/${enc(memoryId)}/save`, (b) => (b.savedByMe === false ? { savedByMe: b.savedByMe } : null), { access });
}

/** The caller's saved shelf. Every row was re-judged readable by the server. */
export function getSavedMemories(access?: MemoryDetailAccess): Promise<MemorySocialResult<{ memories: Memory[]; truncated: boolean }>> {
  return call('GET', '/api/me/saved-memories', (b) => {
    if (!Array.isArray(b.memories) || typeof b.truncated !== 'boolean') return null;
    if (b.memories.some((row: Memory) => !validRowId(row?.id) || row.state === 'deleted'
      || (access && (!validRowId(row.ownerId) || row.savedByMe !== true || (row.owner && row.owner.id !== row.ownerId))))) return null;
    return { memories: b.memories, truncated: b.truncated };
  }, { access });
}

// ── Share gate (HM-F13) ───────────────────────────────────────────────────────

export interface MemoryShareReference {
  objectType: 'MEMORY';
  objectId: string;
  deepLink: string;
  /** True when the Memory is public, so a link outside Portava can open it. */
  public: boolean;
}

/**
 * Ask the server whether this caller may share this Memory, and get the
 * Telegraph §5 object reference to share. The share itself goes into a thread
 * as a REFERENCE (resolved per reader at read time), never as a snapshot.
 */
export function prepareMemoryShare(memoryId: string, access?: MemoryDetailAccess): Promise<MemorySocialResult<{ share: MemoryShareReference }>> {
  return call('POST', `/api/memories/${enc(memoryId)}/share`, (b) => {
    const s = b?.share;
    if (b.ok !== true || s?.objectType !== 'MEMORY' || s.objectId !== memoryId
      || s.deepLink !== '/memory/' + enc(memoryId) || typeof s.public !== 'boolean') return null;
    return { share: { objectType: 'MEMORY', objectId: s.objectId, deepLink: s.deepLink, public: s.public } };
  }, { access });
}

// ── Participants (HM-F12) ─────────────────────────────────────────────────────

export type MemoryTagStatus = 'pending' | 'approved' | 'removed' | string;

/** One participant as the server discloses them to THIS viewer (§10 rungs). */
export interface MemoryParticipant {
  userId: string;
  status: MemoryTagStatus | null;
  rung: string;
  name: string | null;
  handle: string | null;
}

export function getMemoryTags(memoryId: string, access?: MemoryDetailAccess): Promise<MemorySocialResult<{ tags: MemoryParticipant[]; anonymousParticipants: number }>> {
  return call('GET', `/api/memories/${enc(memoryId)}/tags`, (b) => (Array.isArray(b.tags)
    ? { tags: b.tags as MemoryParticipant[], anonymousParticipants: typeof b.anonymousParticipants === 'number' ? b.anonymousParticipants : 0 }
    : null), { access });
}

/**
 * §17 ADD_PERSON as consent ('approve', the tagged person only) or
 * REMOVE_PERSON ('remove', the tagged person or the Memory's owner). The server
 * and the kernel decide who may; this only carries the decision.
 */
export function respondToMemoryTag(
  memoryId: string,
  userId: string,
  action: 'approve' | 'remove',
  opts?: { operationId?: string | null; access?: MemoryDetailAccess },
): Promise<MemorySocialResult<{ status: MemoryTagStatus }>> {
  if (opts?.access && action === 'approve' && opts.access.viewerId !== userId) return Promise.resolve(fail('forbidden'));
  const operationId = opts?.operationId || newMemoryOperationId('tag');
  return call('PATCH', `/api/memories/${enc(memoryId)}/tags/${enc(userId)}`,
    (b) => (b.status === (action === 'approve' ? 'approved' : 'removed') ? { status: b.status } : null),
    { access: opts?.access, body: { action }, headers: { 'Idempotency-Key': operationId } });
}

// ── Owner-private browse projections (HM-F11) ─────────────────────────────────

/** A §18 MemoryTimelineProjection row (the server's field whitelist). */
export interface MemoryTimelineRow {
  memory_id: string;
  occurred_at: string;
  ended_at?: string | null;
  title: string | null;
  caption?: string | null;
  place_id?: string | null;
  location_city: string | null;
  location_country: string | null;
  trip_id?: string | null;
  media_count?: number | null;
  people?: string[] | null;
  visibility?: string | null;
  state?: string | null;
  significance_tier?: string | null;
}

/** PlaceMemoryProjection: the owner's own visits to one place. */
export interface MemoryPlaceHistoryRow {
  memory_id: string;
  occurred_at: string;
  title: string | null;
  location_city: string | null;
  location_country: string | null;
  visit_index: number | null;
}

/** PeopleMemoryProjection: the owner's Memories one person APPROVED a tag on. */
export interface MemoryPeopleHistoryRow {
  memory_id: string;
  occurred_at: string;
  title: string | null;
  location_city: string | null;
  location_country: string | null;
}

/** TripMemoryProjection: a trip's recap as this crew member may see it. */
export interface TripRecapRow {
  memory_id: string;
  occurred_at: string;
  title: string | null;
  place_id?: string | null;
  location_city: string | null;
  location_country: string | null;
  media_count: number | null;
  people: string[] | null;
}

function validRowId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
}

function rowsOf<R>(container: any): { rows: R[]; truncated: boolean } | null {
  if (!container || !Array.isArray(container.rows) || typeof container.truncated !== 'boolean'
    || container.rows.some((row: MemoryTimelineRow) => !validRowId(row?.memory_id)
      || (row.title != null && typeof row.title !== 'string') || row.state === 'deleted')) return null;
  return { rows: container.rows as R[], truncated: container.truncated === true };
}

export function getMemoryTimeline(access?: MemoryDetailAccess): Promise<MemorySocialResult<{ rows: MemoryTimelineRow[]; truncated: boolean }>> {
  return call('GET', '/api/memories/timeline', (b) => rowsOf<MemoryTimelineRow>(b.timeline), { access });
}

export function getMemoryPlaceHistory(placeId: string, access?: MemoryDetailAccess): Promise<MemorySocialResult<{ rows: MemoryPlaceHistoryRow[]; truncated: boolean }>> {
  return call('GET', `/api/memories/places/${enc(placeId)}`, (b) =>
    b.history?.placeId === placeId ? rowsOf<MemoryPlaceHistoryRow>(b.history) : null, { access });
}

export function getMemoryPeopleHistory(personId: string, access?: MemoryDetailAccess): Promise<MemorySocialResult<{ rows: MemoryPeopleHistoryRow[]; truncated: boolean }>> {
  return call('GET', `/api/memories/people/${enc(personId)}`, (b) =>
    b.sharedHistory?.personId === personId ? rowsOf<MemoryPeopleHistoryRow>(b.sharedHistory) : null, { access });
}

// ── Trip recap (HM-F15) ───────────────────────────────────────────────────────

export function getTripMemoryRecap(tripId: string, access?: MemoryDetailAccess): Promise<MemorySocialResult<{ rows: TripRecapRow[] }>> {
  return call('GET', `/api/trips/${enc(tripId)}/memories/recap`, (body) => {
    const recap = body?.recap;
    if (recap?.tripId !== tripId || !Array.isArray(recap.rows)
      || (recap.projectionId != null && recap.projectionId !== 'TripMemoryProjection')
      || (recap.audience != null && recap.audience !== 'TRIP_RECAP')) return null;
    const seen = new Set<string>();
    for (const row of recap.rows) {
      if (!validRowId(row?.memory_id) || seen.has(row.memory_id)
        || typeof row.occurred_at !== 'string' || !Number.isFinite(Date.parse(row.occurred_at))
        || row.state === 'removed' || row.state === 'deleted'
        || [row.title, row.location_city, row.location_country].some(v => v != null && typeof v !== 'string')
        || (row.media_count != null && (!Number.isSafeInteger(row.media_count) || row.media_count < 0))
        || (row.people != null && (!Array.isArray(row.people) || !row.people.every(validRowId)
          || new Set(row.people).size !== row.people.length))) return null;
      seen.add(row.memory_id);
    }
    return { rows:recap.rows as TripRecapRow[] };
  }, { access });
}

/** `GET /memories/:id` also carries the participants disclosed to this viewer. */
export type MemoryWithParticipants = Memory & { tags?: MemoryParticipant[]; anonymousParticipants?: number };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The id `GET /memories/places/:placeId` can answer for: the canonical location
 * when there is one, else a place id that is a uuid. Anything else has no
 * place history to ask for.
 */
export function memoryPlaceHistoryId(m: Pick<Memory, 'canonicalLocationId' | 'placeId'>): string | null {
  if (m.canonicalLocationId && UUID_RE.test(m.canonicalLocationId)) return m.canonicalLocationId;
  if (m.placeId && UUID_RE.test(m.placeId)) return m.placeId;
  return null;
}
