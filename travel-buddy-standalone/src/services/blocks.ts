import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { freshToken as freshApiToken } from './apiToken.ts';
import { serviceFailure, thrownFailure } from './serviceFailure.ts';
import { captureObservedOwnerSnapshot } from './observedOwnerSnapshot.ts';
import { messagingOwnerToken } from './messagingOwnerRequest.ts';
import { noteAccessReduced } from './accessRevocation.ts'; import { currentDiscoveryScope, isCurrentDiscoveryScope, invalidateDiscoveryCaches } from './discoveryViewerScope.ts'; import { tr } from '../i18n/index.ts';  // a block/mute changes what Discovery serves
function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function freshToken(): Promise<string | null> {
  return freshApiToken();
}

export interface BlockResult<T = void> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface BlockedUser {
  id: string;
  handle: string | null;
  name: string | null;
  avatarUrl: string | null;
  blockedAt: string;
}

export interface BlockStatus {
  userId: string;
  iBlocked: boolean;
  theyBlockedMe: boolean;
}

export async function blockUser(userId: string): Promise<BlockResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('ui.notConfigured') };
  const owner = captureObservedOwnerSnapshot();
  const scope = currentDiscoveryScope();
  const current = () => owner ? owner.isCurrent() : isCurrentDiscoveryScope(scope);
  const token = owner ? await messagingOwnerToken(owner) : await freshToken();
  if (!token || !current()) return { ok: false, error: tr('ui.notAuthenticated') };

  try {
    const res = await fetch(`${apiBase()}/api/users/${encodeURIComponent(userId)}/block`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as any).message ?? tr('ui.failedToBlockUser') };
    }
    const receipt = await res.json().catch(() => null);
    if (!current()) return { ok: false, error: tr('ui.sessionChanged') };
    // Even an unreadable success may have committed. Do not reuse cached
    // visibility or tell the user that a different person's block succeeded.
    noteAccessReduced(userId, { blocked: true });
    if (receipt?.blocked !== true || receipt.userId !== userId) {
      return { ok: false, error: tr('ui.blockNotConfirmedCheckBlockedAccounts') };
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: thrownFailure('blocks', e) };
  }
}

export async function unblockUser(userId: string): Promise<BlockResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('ui.notConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, error: tr('ui.notAuthenticated') };

  try {
    const res = await fetch(`${apiBase()}/api/users/${encodeURIComponent(userId)}/block`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as any).message ?? tr('ui.failedToUnblockUser') };
    }
    invalidateDiscoveryCaches(); return { ok: true };  // the next Discovery request reflects it; no cached page may predate it
  } catch (e: any) {
    return { ok: false, error: thrownFailure('blocks', e) };
  }
}

export async function getBlockList(): Promise<BlockResult<BlockedUser[]>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('ui.notConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, error: tr('ui.notAuthenticated') };

  try {
    const res = await fetch(`${apiBase()}/api/me/blocks`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as any).message ?? tr('ui.failedLoadBlockList') };
    }
    const body = await res.json();
    return { ok: true, data: body.blocked ?? [] };
  } catch (e: any) {
    return { ok: false, error: thrownFailure('blocks', e) };
  }
}

export async function getBlockerIds(): Promise<BlockResult<string[]>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('ui.notConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, error: tr('ui.notAuthenticated') };
  try {
    const res = await fetch(`${apiBase()}/api/me/blocker-ids`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as any).message ?? tr('ui.failedLoadBlockerIds') };
    }
    const body = await res.json();
    return { ok: true, data: body.ids ?? [] };
  } catch (e: any) {
    return { ok: false, error: thrownFailure('blocks', e) };
  }
}

export async function getBlockStatus(userId: string): Promise<BlockResult<BlockStatus>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('ui.notConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, error: tr('ui.notAuthenticated') };

  try {
    const res = await fetch(`${apiBase()}/api/users/${encodeURIComponent(userId)}/block-status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as any).message ?? tr('ui.failedFetchBlockStatus') };
    }
    const body = await res.json();
    return { ok: true, data: body as BlockStatus };
  } catch (e: any) {
    return { ok: false, error: thrownFailure('blocks', e) };
  }
}
