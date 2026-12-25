/**
 * Telegraph Intelligence Service Layer
 * API calls for: Daily Brief, Concierge Commands, Preferences, Feedback.
 *
 * Uses the same authedFetch / freshToken pattern as tripPlan.ts —
 * the token is fetched internally; callers do not need to pass it.
 */
import { Platform } from 'react-native';
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import { freshToken as freshApiToken } from './apiToken.ts'; import { appLocale } from '../i18n/index.ts';

import { currentDiscoveryScope, onDiscoveryScopeChange, viewerKeyForToken } from './discoveryViewerScope.ts';
// AsyncStorage v2.x needs TurboModules, so it is lazy-required on native only; requiring it on web crashes the bundle.
type AsyncStorageStub = { setItem(k: string, v: string): Promise<void>; getItem(k: string): Promise<string | null>; removeItem(k: string): Promise<void>; getAllKeys(): Promise<readonly string[]>; multiRemove(k: string[]): Promise<void> };
const getStorage = (): AsyncStorageStub | null => {
  if (Platform.OS === 'web') return null;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('@react-native-async-storage/async-storage').default as AsyncStorageStub;
};

const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

const WEATHER_PREFIX = 'weather_summary:'; const weatherKey = (tripId: string) => `${WEATHER_PREFIX}${tripId}`;

async function freshToken(): Promise<string | null> {
  return freshApiToken();
}

async function authedFetch(path: string, opts: RequestInit = {}): Promise<Response> {
  const token = await freshToken();
  return fetch(`${apiBase()}${path}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers ?? {}),
    },
  });
}

/* ── Daily Brief ──────────────────────────────────────────────────────────── */

export async function fetchDailyBrief(
  tripId: string,
  date?: string,
): Promise<{ ok: boolean; data?: any; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const qs = date ? `?date=${date}` : '';
    const refusals = weatherRefusals.get(tripId);
    const { res, data, owner } = await briefRequest(`/api/trips/${tripId}/daily-brief${qs}`);
    if (briefAccessLost(res.status, data)) {
      retireWeather(tripId);
    } else if (res.ok && data?.brief) { // the server nests it: { access, brief: { weatherSummary } }
      const about = JSON.stringify([owner, data.brief.date ?? date, data.brief.activeTripId, data.brief.destination]); // the server picks the active trip, which may not be :tripId
      if (data.brief.weatherSummary) { // persisted so it survives Open-Meteo downtime
        if (owner && weatherRefusals.get(tripId) === refusals) saveWeather(tripId, about, data.brief.weatherSummary, data.brief.weather_text);
      } else if (owner) { // Open-Meteo unavailable — restore the last known summary for exactly this brief
        Object.assign(data.brief, await lastKnownWeather(tripId, about));
      }
    }
    return { ok: res.ok, data };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

export async function refreshDailyBrief(
  tripId: string,
  date?: string,
): Promise<{ ok: boolean; data?: any; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const { res, data } = await briefRequest(`/api/trips/${tripId}/daily-brief/refresh`, {
      method: 'POST',
      body: JSON.stringify(date ? { date } : {}),
    });
    if (briefAccessLost(res.status, data)) retireWeather(tripId);
    return { ok: res.ok, data };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

export async function executeBriefAction(tripId: string, actionId: string): Promise<{ ok: boolean; data?: any; status?: number; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const { res, data } = await briefRequest(`/api/trips/${tripId}/daily-brief/actions/${encodeURIComponent(actionId)}`, { method: 'POST' });
    if (briefAccessLost(res.status, data)) retireWeather(tripId); // TM-live COMP-F14: only the server's `ok: true` is an executed action
    return { ok: res.ok && data?.ok === true, data, status: res.status, error: res.ok ? undefined : (data?.error ?? `http_${res.status}`) };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

export async function dismissBriefRecommendation(
  tripId: string,
  recommendationId: string,
  category: string,
): Promise<{ ok: boolean; data?: any; status?: number }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false };
  try {
    const { res, data } = await briefRequest(`/api/trips/${tripId}/daily-brief/dismiss/${encodeURIComponent(recommendationId)}`, {
      method: 'POST',
      body: JSON.stringify({ category }),
    });
    if (briefAccessLost(res.status, data)) retireWeather(tripId); return { ok: res.ok, data, status: res.status };
  } catch {
    return { ok: false };
  }
}

/* ── Concierge Commands ───────────────────────────────────────────────────── */

export async function sendConciergeCommand(
  text: string,
  opts?: {
    tripId?: string;
    destination?: string;
    meetupId?: string;
    meetupTime?: string;
    meetupLocation?: string;
  },
): Promise<{ ok: boolean; data?: any; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const body: Record<string, string | null | undefined> = {
      text,
      tripId: opts?.tripId ?? null,
      destination: opts?.destination,
    };
    if (opts?.meetupId) {
      body.meetupId = opts.meetupId;
      body.meetupTime = opts.meetupTime;
      body.meetupLocation = opts.meetupLocation;
    }
    const res = await authedFetch('/api/telegraph/commands', {
      method: 'POST',
      body: JSON.stringify(body),
    });
    const data = await res.json();
    return { ok: res.ok, data };
  } catch (e: any) {
    return { ok: false, error: e?.message ?? 'network_error' };
  }
}

export async function confirmCommandAction(
  commandId: string,
  actionId: string,
): Promise<{ ok: boolean; data?: any }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false };
  try {
    const res = await authedFetch(`/api/telegraph/commands/${commandId}/confirm-action`, {
      method: 'POST',
      body: JSON.stringify({ actionId }),
    });
    const data = await res.json();
    return { ok: res.ok, data };
  } catch {
    return { ok: false };
  }
}

export async function declineCommandAction(commandId: string): Promise<{ ok: boolean }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false };
  try {
    const res = await authedFetch(`/api/telegraph/commands/${commandId}/decline-action`, { method: 'POST' });
    return { ok: res.ok };
  } catch {
    return { ok: false };
  }
}

/* ── Preferences ─────────────────────────────────────────────────────────── */

export async function fetchPreferences(): Promise<{ ok: boolean; data?: any; error?: string }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false, error: 'not_configured' };
  try {
    const res = await authedFetch('/api/me/preferences');
    const data = await res.json();
    return { ok: res.ok, data };
  } catch (e: any) {
    return { ok: false, error: e?.message };
  }
}

export async function patchPreferences(patch: Record<string, any>): Promise<{ ok: boolean; data?: any }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false };
  try {
    const res = await authedFetch('/api/me/preferences', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    const data = await res.json();
    return { ok: res.ok, data };
  } catch {
    return { ok: false };
  }
}

export async function resetLearnedPreferences(): Promise<{ ok: boolean }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false };
  try {
    const res = await authedFetch('/api/me/preferences/reset-learned', { method: 'POST' });
    return { ok: res.ok };
  } catch {
    return { ok: false };
  }
}

/* ── Feedback ─────────────────────────────────────────────────────────────── */

export type FeedbackSignal = 'save' | 'add_to_plan' | 'more_like_this' | 'less_like_this' | 'not_for_me' | 'dismiss' | 'view' | 'share';

export async function sendFeedback(
  recommendationId: string,
  category: string,
  signal: FeedbackSignal,
  tripId?: string,
): Promise<{ ok: boolean }> {
  if (!isSupabaseConfigured || !apiBase()) return { ok: false };
  try {
    const { res } = await briefRequest(`/api/telegraph/recommendations/${encodeURIComponent(recommendationId)}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ category, signal, tripId: tripId ?? null }),
    });
    return { ok: res.ok };
  } catch {
    return { ok: false };
  }
}

/* ── Daily Brief: whose request, whose weather ────────────────────────────── */

/** The server could not read the membership: an outage, not a refusal. */
export function briefAccessUnreadable(data: any): boolean {
  return data?.denialReason === 'db_error' || data?.denialReason === 'unexpected_error';
}

/**
 * The server answered that this viewer may not read this trip's brief: the
 * reads say so in `access`, the action and dismiss routes with 403
 * `not_member`. Those two routes answer 503 when membership is unreadable.
 */
export function briefAccessLost(status: number | undefined, data: any): boolean {
  if (status === 403) return data?.error === 'not_member';
  return status === 200 && typeof data?.access === 'string' && data.access !== 'full' && !briefAccessUnreadable(data);
}

/**
 * One brief request, made as the viewer who asked for it. The token is read
 * asynchronously, so without this a tap or a read begun by one account could
 * be sent as, or answered to, the next account signed in on the phone.
 * `owner` is the account the token names, or null when it names none.
 */
async function briefRequest(path: string, opts: RequestInit = {}): Promise<{ res: Response; data: any; owner: string | null }> {
  const { viewer } = currentDiscoveryScope();
  const token = await freshToken();
  const sender = viewerKeyForToken(token);
  const owner = sender.startsWith('u:') ? sender : null;
  const assertSameViewer = () => {
    if (currentDiscoveryScope().viewer !== viewer) throw new Error('viewer_changed');
  };
  assertSameViewer();
  if (owner && viewer?.startsWith('u:') && owner !== viewer) throw new Error('viewer_changed');
  const res = await fetch(`${apiBase()}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  const data = await res.json().catch(() => null);
  assertSameViewer();
  return { res, data, owner };
}

/** Bumped per trip by a refusal, so a success already on its way cannot save again. */
const weatherRefusals = new Map<string, number>();

function saveWeather(tripId: string, about: string, summary: string, text?: string): void { // `text`: the same in the language the app is in; English has none
  getStorage()?.setItem(weatherKey(tripId), JSON.stringify({ about, summary, ...(text ? { text, language: appLocale() } : {}) })).catch(() => {});
}

/** The saved summary if it describes exactly this brief. A value with no owner (the old bare text) is removed. */
async function lastKnownWeather(tripId: string, about: string): Promise<{ weatherSummary: string | null; weather_text?: string }> {
  const raw = await getStorage()?.getItem(weatherKey(tripId)).catch(() => null);
  if (!raw) return { weatherSummary: null };
  try {
    const saved = JSON.parse(raw);
    if (typeof saved?.about === 'string') return saved.about === about ? { weatherSummary: saved.summary, ...(saved.text && saved.language === appLocale() ? { weather_text: saved.text } : {}) } : { weatherSummary: null };
  } catch { /* the old bare text */ }
  getStorage()?.removeItem(weatherKey(tripId)).catch(() => {});
  return { weatherSummary: null };
}

function retireWeather(tripId: string): void {
  weatherRefusals.set(tripId, (weatherRefusals.get(tripId) ?? 0) + 1);
  getStorage()?.removeItem(weatherKey(tripId)).catch(() => {});
}

// Signing out or switching account removes every saved summary. The scope also
// moves when the same account blocks or dismisses something, which does not.
let weatherViewer = currentDiscoveryScope().viewer;
onDiscoveryScopeChange(() => {
  const outgoing = weatherViewer;
  weatherViewer = currentDiscoveryScope().viewer;
  if (outgoing === weatherViewer || !outgoing?.startsWith('u:')) return;
  void (async () => {
    const storage = getStorage();
    const keys = (await storage?.getAllKeys())?.filter((k) => k.startsWith(WEATHER_PREFIX)) ?? [];
    if (keys.length) await storage?.multiRemove(keys);
  })().catch(() => {});
});
