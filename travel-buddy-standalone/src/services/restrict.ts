import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { freshToken as freshApiToken } from './apiToken.ts'; import { tr } from '../i18n/index.ts'; import { errorCopy } from '../lib/errorCopy.ts';

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

async function freshToken(): Promise<string | null> {
  return freshApiToken();
}

export interface RestrictResult<T = void> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface RestrictedUser {
  id: string;
  handle: string | null;
  name: string | null;
  avatarUrl: string | null;
  restrictedAt: string;
}

export async function restrictUser(userId: string): Promise<RestrictResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('ui.notConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, error: tr('ui.notAuthenticated') };
  try {
    const res = await fetch(`${apiBase()}/api/users/${encodeURIComponent(userId)}/restrict`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as any).message ?? tr('ui.failedToRestrictUser') };
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: errorCopy(e?.message, tr('ui.couldNotReachServerPleaseCheckConnection')) };
  }
}

export async function unrestrictUser(userId: string): Promise<RestrictResult> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('ui.notConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, error: tr('ui.notAuthenticated') };
  try {
    const res = await fetch(`${apiBase()}/api/users/${encodeURIComponent(userId)}/restrict`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as any).message ?? tr('ui.failedToUnrestrictUser') };
    }
    return { ok: true };
  } catch (e: any) {
    return { ok: false, error: errorCopy(e?.message, tr('ui.couldNotReachServerPleaseCheckConnection')) };
  }
}

export async function getRestrictList(): Promise<RestrictResult<RestrictedUser[]>> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: tr('ui.notConfigured') };
  const token = await freshToken();
  if (!token) return { ok: false, error: tr('ui.notAuthenticated') };
  try {
    const res = await fetch(`${apiBase()}/api/me/restrictions`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return { ok: false, error: (body as any).message ?? tr('ui.failedLoadRestrictionList') };
    }
    const body = await res.json();
    return { ok: true, data: body.restricted ?? [] };
  } catch (e: any) {
    return { ok: false, error: errorCopy(e?.message, tr('ui.couldNotReachServerPleaseCheckConnection')) };
  }
}
