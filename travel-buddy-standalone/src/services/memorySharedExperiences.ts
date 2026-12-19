/**
 * "Remember this together" — the client of §5's shared-experience anchor and
 * participant consent (server: routes/memorySharedExperiences.ts, migration
 * 3997, census-highlights-memories H53).
 *
 * Every function answers `{ ok: true, ... }` or `{ ok: false, kind, message }`.
 * `feature_disabled` is its own kind: the storage is not deployed (or the owner
 * has not switched it on), and the screen shows nothing rather than an error.
 * A read that FAILED is never returned as "no shared experience" (§28.11).
 */
import { detailSession, type MemoryDetailAccess } from './memoryOwnerRequest.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';

export type SharedErrorKind =
  | 'feature_disabled' | 'not_found' | 'forbidden' | 'conflict' | 'invalid_payload'
  | 'unauthenticated' | 'degraded_unavailable' | 'network_unreachable';

export type SharedResult<T> = ({ ok: true } & T) | { ok: false; kind: SharedErrorKind; message: string };

export interface SharedPerson { userId: string; name: string | null; handle: string | null; avatarUrl: string | null }
export interface SharedMember extends SharedPerson { role: 'host' | 'participant'; memoryId: string | null }
export interface SharedExperienceView {
  experienceId: string | null;
  viewerRole: 'host' | 'participant';
  hostMemoryId: string;
  members: SharedMember[];
  pending: SharedPerson[];
  invitable: SharedPerson[];
}
export interface SharedInvitation {
  invitationId: string;
  host: SharedPerson;
  memoryTitle: string | null;
  memoryId: string | null;
  invitedAt: string | null;
}

const KNOWN: readonly SharedErrorKind[] = [
  'feature_disabled', 'not_found', 'forbidden', 'conflict', 'invalid_payload', 'unauthenticated', 'degraded_unavailable',
];

const FALLBACK: Record<SharedErrorKind, string> = {
  feature_disabled: 'Remembering together is not available yet.',
  not_found: 'That shared memory or invitation is not available.',
  forbidden: 'That person cannot be invited to remember this together.',
  conflict: 'That Memory cannot be linked. Choose one of your own Memories that is not already shared.',
  invalid_payload: 'That request was not valid.',
  unauthenticated: 'Please sign in again.',
  degraded_unavailable: 'Shared memories could not be loaded right now. Please try again.',
  network_unreachable: 'You appear to be offline. Check your connection and try again.',
};

function kindOf(status: number, body: unknown): SharedErrorKind {
  const code = (body as { error?: unknown } | null)?.error;
  if (typeof code === 'string' && (KNOWN as readonly string[]).includes(code)) return code as SharedErrorKind;
  if (status === 404) return 'not_found';
  if (status === 403) return 'forbidden';
  if (status === 409) return 'conflict';
  if (status === 401) return 'unauthenticated';
  if (status === 400) return 'invalid_payload';
  return 'degraded_unavailable';
}

function unconfirmed(): SharedResult<never> {
  return { ok: false, kind: 'degraded_unavailable', message: 'We could not confirm this change. Check the current status before trying again.' };
}

async function call<T>(method: string, path: string, access?: MemoryDetailAccess, body?: object): Promise<SharedResult<{ body: T }>> {
  let res: Awaited<ReturnType<typeof fetchOwnedApi>>;
  let parsed: unknown;
  try {
    res = await fetchOwnedApi('/api' + path, {
      owner: access ? detailSession(access) : undefined, signal: access?.signal, isCurrent: access?.isCurrent,
      method, body,
    });
    parsed = await res.json().catch(() => null);
    if (access && !access.isCurrent()) return unconfirmed();
  } catch {
    if (method !== 'GET') return unconfirmed();
    return { ok: false, kind: 'network_unreachable', message: FALLBACK.network_unreachable };
  }
  if (!res.ok) {
    const kind = kindOf(res.status, parsed);
    const msg = (parsed as { message?: unknown } | null)?.message;
    return { ok: false, kind, message: typeof msg === 'string' && msg.length > 0 && kind !== 'feature_disabled' ? msg : FALLBACK[kind] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || ('ok' in parsed && parsed.ok !== true) || 'error' in parsed) {
    return method === 'GET' ? { ok: false, kind: 'degraded_unavailable', message: FALLBACK.degraded_unavailable } : unconfirmed();
  }
  return { ok: true, body: parsed as T };
}

const enc = encodeURIComponent;
const hasId = (id: unknown): id is string => typeof id === 'string' && !!id.trim();
const person = (p: SharedPerson) => hasId(p?.userId) && (p.name == null || typeof p.name === 'string')
  && (p.handle == null || typeof p.handle === 'string');

function matchesMemory(view: SharedExperienceView, id: string, viewer?: string) {
  if (!view || !hasId(view.hostMemoryId) || (view.experienceId !== null && !hasId(view.experienceId))
    || ![view.members, view.pending, view.invitable].every(list => Array.isArray(list) && list.every(person))) return false;
  // A viewer can open the host album or any linked album they may read.
  // The latter must appear in this projection before we show the other names.
  if (view.hostMemoryId !== id && !view.members.some(m => m.role === 'participant' && m.memoryId === id)) return false;
  if (view.viewerRole === 'host') return view.members.some(m =>
    m.role === 'host' && (!viewer || m.userId === viewer) && m.memoryId === view.hostMemoryId);
  return view.viewerRole === 'participant' && hasId(view.experienceId) && !view.invitable.length && !view.pending.length
    && view.members.some(m => m.role === 'participant' && (!viewer || m.userId === viewer));
}

/** The shared experience this Memory is in, as I may see it — or null when I am in none. */
export async function getSharedExperience(memoryId: string, access?: MemoryDetailAccess): Promise<SharedResult<{ sharedExperience: SharedExperienceView | null }>> {
  const r = await call<{ sharedExperience?: SharedExperienceView | null }>('GET', `/memories/${enc(memoryId)}/shared-experience`, access);
  if (!r.ok) return r;
  if (!('sharedExperience' in r.body) || (r.body.sharedExperience !== null
    && (!r.body.sharedExperience || !matchesMemory(r.body.sharedExperience, memoryId, access?.viewerId)))) return { ok: false, kind: 'degraded_unavailable', message: FALLBACK.degraded_unavailable };
  return { ok: true, sharedExperience: r.body.sharedExperience ?? null };
}

export async function inviteToRememberTogether(memoryId: string, userId: string, access?: MemoryDetailAccess): Promise<SharedResult<{ outcome: string }>> {
  const r = await call<{ outcome?: string }>('POST', `/memories/${enc(memoryId)}/shared-experience/invitations`, access, { userId });
  if (!r.ok) return r;
  const outcome = r.body.outcome;
  return outcome === 'invited' || outcome === 'already_invited' || outcome === 'already_member'
    ? { ok: true, outcome } : unconfirmed();
}

export async function withdrawInvitation(memoryId: string, userId: string, access?: MemoryDetailAccess): Promise<SharedResult<{ withdrawn: boolean }>> {
  const r = await call<{ withdrawn?: boolean }>('DELETE', `/memories/${enc(memoryId)}/shared-experience/invitations/${enc(userId)}`, access);
  if (!r.ok) return r;
  return r.body.withdrawn === true ? { ok: true, withdrawn: true } : unconfirmed();
}

export async function endSharedExperience(memoryId: string, access?: MemoryDetailAccess): Promise<SharedResult<{ ended: boolean }>> {
  const r = await call<{ ended?: boolean }>('DELETE', `/memories/${enc(memoryId)}/shared-experience`, access);
  if (!r.ok) return r;
  return r.body.ended === true ? { ok: true, ended: true } : unconfirmed();
}

export async function leaveSharedExperience(experienceId: string, access?: MemoryDetailAccess): Promise<SharedResult<{ left: boolean }>> {
  const r = await call<{ left?: boolean }>('POST', `/shared-experiences/${enc(experienceId)}/leave`, access, {});
  if (!r.ok) return r;
  return r.body.left === true ? { ok: true, left: true } : unconfirmed();
}

export async function listSharedInvitations(access?: MemoryDetailAccess): Promise<SharedResult<{ invitations: SharedInvitation[] }>> {
  const r = await call<{ invitations?: SharedInvitation[] }>('GET', '/me/shared-experience-invitations', access);
  if (!r.ok) return r;
  if (!Array.isArray(r.body.invitations) || !r.body.invitations.every(i => hasId(i?.invitationId) && person(i.host)
    && (i.memoryId === null || hasId(i.memoryId)) && (i.memoryTitle === null || (hasId(i.memoryId) && typeof i.memoryTitle === 'string')))) return { ok: false, kind: 'degraded_unavailable', message: FALLBACK.degraded_unavailable };
  return { ok: true, invitations: r.body.invitations };
}

/** Consent. `memoryId` is one of MY Memories to link, or null to join without linking one. */
export async function acceptSharedInvitation(invitationId: string, memoryId: string | null, access?: MemoryDetailAccess): Promise<SharedResult<{ experienceId: string | null }>> {
  const r = await call<{ outcome?: string; experienceId?: string | null }>('POST', `/shared-experience-invitations/${enc(invitationId)}/accept`, access, memoryId ? { memoryId } : {});
  if (!r.ok) return r;
  return r.body.outcome === 'accepted' && hasId(r.body.experienceId)
    ? { ok: true, experienceId: r.body.experienceId } : unconfirmed();
}

export async function declineSharedInvitation(invitationId: string, access?: MemoryDetailAccess): Promise<SharedResult<{ declined: true }>> {
  const r = await call<{ outcome?: string; experienceId?: string | null }>('POST', `/shared-experience-invitations/${enc(invitationId)}/decline`, access, {});
  if (!r.ok) return r;
  return r.body.outcome === 'declined' && r.body.experienceId === null ? { ok: true, declined: true } : unconfirmed();
}

/** A person's display name, never empty. */
export function personLabel(p: SharedPerson): string {
  return p.name?.trim() || (p.handle ? `@${p.handle}` : 'Someone');
}

/**
 * My ways OUT — readable even while remembering together is switched off
 * (H53, "never trap a person"). Only my own rows, as ids: experiences I joined,
 * invitations I have not answered, and my own Memories that host one. Nothing
 * about anyone else. A malformed body is a failure, never "nothing to leave".
 */
export interface SharedExits {
  memberships: Array<{ experienceId: string; myMemoryId: string | null }>;
  invitations: Array<{ invitationId: string }>;
  hosting: Array<{ hostMemoryId: string }>;
}

export async function listMySharedExits(access?: MemoryDetailAccess): Promise<SharedResult<{ exits: SharedExits }>> {
  const r = await call<Partial<SharedExits>>('GET', '/me/shared-experience-exits', access);
  if (!r.ok) return r;
  const b = r.body;
  const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
  if (!b || !Array.isArray(b.memberships) || !Array.isArray(b.invitations) || !Array.isArray(b.hosting)
    || !b.memberships.every((m) => isStr(m?.experienceId)) || !b.invitations.every((i) => isStr(i?.invitationId))
    || !b.hosting.every((h) => isStr(h?.hostMemoryId))) {
    return { ok: false, kind: 'degraded_unavailable', message: FALLBACK.degraded_unavailable };
  }
  return { ok: true, exits: { memberships: b.memberships, invitations: b.invitations, hosting: b.hosting } };
}
