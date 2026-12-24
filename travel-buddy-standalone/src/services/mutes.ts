import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { freshToken as freshApiToken } from './apiToken.ts';
import { noteAccessReduced } from './accessRevocation.ts'; import { invalidateDiscoveryCaches } from './discoveryViewerScope.ts'; import { tr } from '../i18n/index.ts'; import { errorCopy } from '../lib/errorCopy.ts';  // a block/mute changes what Discovery serves
function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function freshToken(): Promise<string | null> {
  return freshApiToken();
}

export interface MuteResult<T = void> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface MutedUser {
  id: string;
  handle: string | null;
  name: string | null;
  avatarUrl: string | null;
  muteTypes: string[];
  mutedAt: string;
}

export interface MuteStatus {
  userId: string;
  muted: boolean;
  muteTypes: string[];
}

export async function muteUser(userId: string, types: string[] = ['posts', 'stories']): Promise<MuteResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('ui.notConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, error: tr('ui.notAuthenticated') };
  try {
    const res = await fetch(`${apiBase()}/api/users/${encodeURIComponent(userId)}/mute`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ mute_types: types }),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as any).message ?? tr('ui.failedToMuteUser') };
    }
    noteAccessReduced(userId); return { ok: true };  // the next Discovery request reflects it; no cached page may predate it
  } catch (e: any) {
    return { ok: false, error: errorCopy(e?.message, tr('ui.couldNotReachServerPleaseCheckConnection')) };
  }
}

export async function unmuteUser(userId: string): Promise<MuteResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('ui.notConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, error: tr('ui.notAuthenticated') };
  try {
    const res = await fetch(`${apiBase()}/api/users/${encodeURIComponent(userId)}/mute`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as any).message ?? tr('ui.failedToUnmuteUser') };
    }
    invalidateDiscoveryCaches(); return { ok: true };  // the next Discovery request reflects it; no cached page may predate it
  } catch (e: any) {
    return { ok: false, error: errorCopy(e?.message, tr('ui.couldNotReachServerPleaseCheckConnection')) };
  }
}

export async function getMuteList(): Promise<MuteResult<MutedUser[]>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('ui.notConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, error: tr('ui.notAuthenticated') };
  try {
    const res = await fetch(`${apiBase()}/api/me/mutes`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as any).message ?? tr('ui.failedToLoadMutes') };
    }
    const body = await res.json();
    return { ok: true, data: body.muted ?? [] };
  } catch (e: any) {
    return { ok: false, error: errorCopy(e?.message, tr('ui.couldNotReachServerPleaseCheckConnection')) };
  }
}

export async function getMuteStatus(userId: string): Promise<MuteResult<MuteStatus>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('ui.notConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, error: tr('ui.notAuthenticated') };
  try {
    const res = await fetch(`${apiBase()}/api/users/${encodeURIComponent(userId)}/mute-status`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as any).message ?? tr('ui.failedFetchMuteStatus') };
    }
    const body = await res.json();
    return { ok: true, data: body as MuteStatus };
  } catch (e: any) {
    return { ok: false, error: errorCopy(e?.message, tr('ui.couldNotReachServerPleaseCheckConnection')) };
  }
}
