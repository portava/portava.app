/**
 * countryEssentials.ts — client for travel-readiness reference data
 * (plug types, voltage, drive side, emergency numbers).
 * Fail-soft: null when the API is unconfigured or the feature flag is off, so
 * the readiness screen simply omits the section.
 *
 * IMPORTANT: always render `disclaimer` alongside emergency numbers — they are
 * safety-relevant and can vary/change.
 */
import { isSupabaseConfigured } from '../lib/supabase.ts';
import { freshToken as freshApiToken } from './apiToken.ts';

const apiBase = () => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

async function authedFetch(url: string, opts: RequestInit = {}): Promise<Response> {
  const token = await freshApiToken();
  return fetch(url, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers ?? {}),
    },
  });
}

export interface CountryEssentials {
  code: string;
  plugTypes: string[];
  voltage: number | null;
  frequency: number | null;
  driveSide: 'left' | 'right' | null;
  emergency: { all?: string; police?: string; ambulance?: string; fire?: string };
  confidence: string;
  source: string;
  lastVerifiedAt: string;
  disclaimer: string;
}

export interface TripEssentialsItem {
  country: string;
  essentials: CountryEssentials | null;
}

/**
 * One country's essentials, as the server answered. Null: no answer, so it is worth asking again. `essentials` null: an
 * answer, that there is nothing (not covered, or no country it knows). `enabled` false is none: the server says that also
 * when it could not read whether they are switched on.
 */
export async function readCountryEssentials(code: string): Promise<{ essentials: CountryEssentials | null } | null> {
  if (!isSupabaseConfigured || !apiBase() || !code) return { essentials: null };
  try {
    const res = await authedFetch(`${apiBase()}/api/countries/${encodeURIComponent(code)}/essentials`);
    if (!res.ok) return res.status === 400 ? { essentials: null } : null;
    const body = await res.json();
    return body?.enabled === false ? null : { essentials: (body?.essentials as CountryEssentials) ?? null };
  } catch {
    return null;
  }
}
/** One country's essentials. Null when unavailable OR not covered (honest unknown). */
export const getCountryEssentials = async (code: string): Promise<CountryEssentials | null> => (await readCountryEssentials(code))?.essentials ?? null;

/** Essentials for every destination country on a trip. Null = feature unavailable. */
export async function getTripEssentials(tripId: string): Promise<TripEssentialsItem[] | null> {
  if (!isSupabaseConfigured || !apiBase() || !tripId) return null;
  try {
    const res = await authedFetch(`${apiBase()}/api/trips/${encodeURIComponent(tripId)}/essentials`);
    if (!res.ok) return null;
    const body = await res.json();
    if (body?.enabled === false) return null;
    return Array.isArray(body?.items) ? (body.items as TripEssentialsItem[]) : [];
  } catch {
    return null;
  }
}
