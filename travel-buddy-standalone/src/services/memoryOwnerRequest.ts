import { captureObservedOwnerSnapshot } from './observedOwnerSnapshot.ts';
import { freshToken } from './apiToken.ts';
import { viewerKeyForToken } from './discoveryViewerScope.ts'; import { tr } from '../i18n/index.ts';

export interface MemoryOwnerRequest {
  memoryId: string;
  ownerId: string;
  signal: AbortSignal;
  isCurrent: () => boolean;
  acceptsSession: (sessionId: string | null) => boolean;
  invalidateSession: () => void;
}

export function memoryOwnerSessionId(token: string | null | undefined): string | null {
  try {
    const part = token?.split('.')[1];
    if (!part) return null;
    const encoded = part.replace(/-/g, '+').replace(/_/g, '/');
    const payload: unknown = JSON.parse(globalThis.atob(encoded + '='.repeat((4 - encoded.length % 4) % 4)));
    if (!payload || typeof payload !== 'object' || !('session_id' in payload)) return null;
    return typeof payload.session_id === 'string' && payload.session_id.length > 0 ? payload.session_id : null;
  } catch { return null; }
}

export function assertMemoryOwnerRequest(memoryId: string, request: MemoryOwnerRequest): void {
  if (request.memoryId !== memoryId || request.signal.aborted || !request.isCurrent()) {
    throw new Error(tr('memories.thisEditingSessionChangedReopenMemory'));
  }
}

export async function memoryOwnerHeaders(memoryId: string, request: MemoryOwnerRequest): Promise<Record<string, string>> {
  assertMemoryOwnerRequest(memoryId, request);
  const token = await freshToken();
  assertMemoryOwnerRequest(memoryId, request);
  if (!token || viewerKeyForToken(token) !== `u:${request.ownerId}` || !request.acceptsSession(memoryOwnerSessionId(token))) {
    request.invalidateSession();
    throw new Error(tr('memories.thisEditingSessionChangedReopenMemory'));
  }
  return { Authorization: `Bearer ${token}` };
}

export function assertMemoryOwnerResponse(value: unknown, request: MemoryOwnerRequest): void {
  if (!value || typeof value !== 'object' || !('id' in value) || value.id !== request.memoryId
    || !('ownerId' in value) || value.ownerId !== request.ownerId) {
    throw new Error(tr('memories.thisMemoryNotAvailableEdit'));
  }
}

/** Detail reads can belong to a permitted non-owner. The existing editor
 * requires the owner and therefore must not be used to authorize these. */
export interface MemoryDetailAccess {
  viewerId: string;
  signal: AbortSignal;
  isCurrent: () => boolean;
}

export function detailSession(access: MemoryDetailAccess) {
  const owner = captureObservedOwnerSnapshot();
  if (!owner || owner.ownerId !== access.viewerId || access.signal.aborted || !access.isCurrent()) {
    throw new Error(tr('memories.reopenThisMemory'));
  }
  return owner;
}

export async function detailToken(access: MemoryDetailAccess) {
  const owner = detailSession(access);
  const token = await freshToken();
  if (!token || !owner.isCurrent() || access.signal.aborted || !access.isCurrent()
      || viewerKeyForToken(token) !== `u:${owner.ownerId}` || memoryOwnerSessionId(token) !== owner.sessionId) {
    throw new Error(tr('memories.reopenThisMemory'));
  }
  return token;
}
