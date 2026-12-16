import { freshToken, isCurrentSessionToken } from './apiToken.ts';

export type TrailHistoryOperation = 'get' | 'enable' | 'pause' | 'clear';
export interface TrailHistoryPreference {
  available: boolean;
  enabled: boolean;
  version: string | null;
  hasHistory: boolean;
}

export async function requestTrailHistoryPreference(ownerId: string, operation: TrailHistoryOperation, signal: AbortSignal): Promise<TrailHistoryPreference> {
  const base = process.env.EXPO_PUBLIC_API_BASE_URL;
  if (!base || !ownerId || signal.aborted) throw new Error('unavailable');
  const token = await freshToken();
  if (!token || !await isCurrentSessionToken(ownerId, token) || signal.aborted) throw new Error('session_changed');
  const writePreference = operation === 'enable' || operation === 'pause';
  const response = await fetch(`${base}/api/rank-events/trail-open/privacy`, {
    method: writePreference ? 'PATCH' : operation === 'clear' ? 'DELETE' : 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(writePreference ? { 'Content-Type': 'application/json' } : {}) },
    ...(writePreference ? { body: JSON.stringify({ enabled: operation === 'enable' }) } : {}), signal,
  });
  if (!response.ok) throw new Error('unavailable');
  const result = await response.json();
  if (signal.aborted || !await isCurrentSessionToken(ownerId, token) ||
      typeof result?.available !== 'boolean' || typeof result?.enabled !== 'boolean' || typeof result?.hasHistory !== 'boolean' ||
      (result.available && result.enabled ? typeof result.version !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(result.version) : result.version !== null)) {
    throw new Error('unavailable');
  }
  return result;
}
