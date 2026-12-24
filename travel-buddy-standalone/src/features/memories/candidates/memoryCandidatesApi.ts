/**
 * Client for the §7 candidate inbox (census-highlights-memories H18/H19/H23/H24):
 *
 *   GET  /api/me/memory-candidates
 *   POST /api/me/memory-candidates/detect          { tripId }
 *   POST /api/me/memory-candidates/:id/confirm     { title? }  (Idempotency-Key)
 *   POST /api/me/memory-candidates/:id/reject
 *
 * Three answers a read can have, kept apart: the candidates; `not_deployed`
 * (the server's storage is not there yet — 404 feature_disabled — and the inbox
 * shows nothing, because there is nothing to offer); and an error, which is
 * said with Try again. A failed read is never "no suggestions".
 */
import { detailSession, type MemoryDetailAccess } from '../../../services/memoryOwnerRequest.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts'; import { tr } from '../../../i18n/index.ts';

export interface MemoryCandidate {
  id: string;
  startedAt: string;
  endedAt: string | null;
  city: string | null;
  country: string | null;
  captureCount: number;
  previewUrls: string[];
  /** `interrupted`: kept, but the save did not finish — Keep completes it. */
  state?: 'candidate' | 'interrupted';
}

export interface DetectReport {
  tripId: string;
  capturesRead: number;
  capturesWithoutTime: number;
  capturesAlreadyInMemories: number;
  candidates: Array<{ episodeId: string; created: boolean; suppressedBy: string | null }>;
}

export type CandidatesFailure = { ok: false; kind: 'not_deployed' | 'not_found' | 'access_lost' | 'conflict' | 'unavailable' | 'network_unreachable'; message: string };

async function send<T extends object>(method: 'GET' | 'POST', path: string, pick: (b: Record<string, unknown>) => T | null, opts?: { access?: MemoryDetailAccess; body?: object; headers?: Record<string, string> }): Promise<({ ok: true } & T) | CandidatesFailure> {
  try {
    const access = opts?.access;
    const res = await fetchOwnedApi(path, {
      method, owner: access ? detailSession(access) : undefined, signal: access?.signal, isCurrent: access?.isCurrent,
      headers: opts?.headers, body: opts?.body,
    });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const message = typeof json?.message === 'string' && json.message ? json.message : tr('common.somethingWentWrongPleaseTryAgain');
    if (!res.ok) {
      if (json?.error === 'feature_disabled') return { ok: false, kind: 'not_deployed', message };
      if (res.status === 401 || res.status === 403) return { ok: false, kind: 'access_lost', message: tr('memories.reopenMemoriesCheckAccess') };
      if (res.status === 404) return { ok: false, kind: 'not_found', message };
      if (res.status === 409) return { ok: false, kind: 'conflict', message };
      return { ok: false, kind: 'unavailable', message };
    }
    const picked = json && typeof json === 'object' ? pick(json) : null;
    if (!picked) return { ok: false, kind: 'unavailable', message: tr('memories.theServerAnsweredShapeAppDoesNot') };
    return { ok: true, ...picked };
  } catch (e) {
    const m = (e instanceof Error ? e.message : String(e)).toLowerCase();
    const offline = m.includes('network request failed') || m.includes('failed to fetch') || m.includes('networkerror') || m.includes('load failed');
    return { ok: false, kind: offline ? 'network_unreachable' : 'unavailable', message: offline ? tr('memories.youAppearOffline') : tr('common.somethingWentWrongPleaseTryAgain') };
  }
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;

function validCandidate(c: MemoryCandidate) {
  return typeof c?.id === 'string' && uuid.test(c.id) && typeof c.startedAt === 'string' && Number.isFinite(Date.parse(c.startedAt))
    && (c.endedAt === null || (typeof c.endedAt === 'string' && Number.isFinite(Date.parse(c.endedAt))))
    && [c.city, c.country].every(label => label === null || typeof label === 'string')
    && count(c.captureCount) && Array.isArray(c.previewUrls) && c.previewUrls.length <= 4
    && c.previewUrls.every(url => typeof url === 'string' && !!url)
    && (c.state === undefined || c.state === 'candidate' || c.state === 'interrupted');
}

export function listMemoryCandidates(access?: MemoryDetailAccess) {
  return send('GET', '/api/me/memory-candidates', b => {
    const rows = b.candidates;
    if (!Array.isArray(rows) || !rows.every(validCandidate) || new Set(rows.map(c => c.id)).size !== rows.length) return null;
    return { candidates: rows as MemoryCandidate[] };
  }, { access });
}

export function detectMemoryCandidates(tripId: string, access?: MemoryDetailAccess) {
  return send('POST', '/api/me/memory-candidates/detect', b => {
    const report = b.report as DetectReport | undefined;
    if (report?.tripId !== tripId || !count(report.capturesWithoutTime) || !count(report.capturesRead)
      || !count(report.capturesAlreadyInMemories) || !Array.isArray(report.candidates)
      || !report.candidates.every(row => typeof row?.episodeId === 'string' && typeof row.created === 'boolean')) return null;
    return { report };
  }, { access, body: { tripId } });
}

/** The stable §19 key for keeping one candidate. */
export function candidateOperationId(candidateId: string): string {
  return `memory-candidate:${candidateId}`;
}

export function confirmMemoryCandidate(id: string, title: string | null, operationId?: string, access?: MemoryDetailAccess) {
  return send('POST', `/api/me/memory-candidates/${encodeURIComponent(id)}/confirm`,
    (b) => (b.ok === true && b.episodeId === id && b.state === 'confirmed'
      && typeof b.memoryId === 'string' && uuid.test(b.memoryId) ? { memoryId: b.memoryId } : null),
    // ONE key per candidate, not per tap: a second tap, a retry after a lost
    // response and a second device all carry the same key, so the server's
    // §19 receipt (kernel on) and its derived Memory id (kernel off) see one
    // command. The server keys the Memory on the candidate anyway; this makes
    // the client say the same thing.
    { access, body: title ? { title } : {}, headers: { 'Idempotency-Key': operationId || candidateOperationId(id) } });
}

export function rejectMemoryCandidate(id: string, access?: MemoryDetailAccess) {
  return send('POST', `/api/me/memory-candidates/${encodeURIComponent(id)}/reject`, (b) => (b.ok === true && b.episodeId === id && b.state === 'rejected' ? { state: 'rejected' as const } : null), { access, body: {} });
}
