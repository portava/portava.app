/**
 * useCircleFlag — reads the `find_your_circle_enabled` feature flag.
 *
 * Follows the same caching + fail-safe pattern as useRentABuddyFlag.
 * Returns { enabled: false } while the flag is missing or could not be read. A
 * read that failed is not kept: it is asked again while the app is in front.
 */
import { useEffect, useState } from 'react'; import { askUntilRead } from '../lib/askUntilRead.ts'; import { readFlags } from './useRentABuddyFlag.ts';

const API_BASE = process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

let _cachedEnabled: boolean | null = null;
let _cacheTs = 0;
const CACHE_TTL_MS = 5 * 60 * 1000;

export function _resetCircleFlagCache(): void {
  _cachedEnabled = null;
  _cacheTs = 0;
}
/** Null: it could not be read. */
async function resolveCircleFlag(apiBase: string, nowMs = Date.now()): Promise<boolean | null> {
  if (_cachedEnabled !== null && nowMs - _cacheTs < CACHE_TTL_MS) {
    return _cachedEnabled;
  }

  try {
    const r = await readFlags(apiBase);
    const body = r.ok ? await r.json() as { flags?: Record<string, boolean> } | null : null;
    if (!body?.flags || typeof body.flags !== 'object') return null;
    _cachedEnabled = body.flags['find_your_circle_enabled'] === true;
    _cacheTs = nowMs;
    return _cachedEnabled;
  } catch {
    return null;
  }
}

export function useCircleFlag(): { enabled: boolean; loading: boolean } {
  const [enabled, setEnabled] = useState<boolean>(_cachedEnabled ?? false);
  const [loading, setLoading] = useState<boolean>(_cachedEnabled === null);

  useEffect(() => {
    const now = Date.now();
    if (_cachedEnabled !== null && now - _cacheTs < CACHE_TTL_MS) {
      setEnabled(_cachedEnabled);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    // Tabs stay open as long as the app runs, so a read that failed, as after a
    // start without a server, would hide the feature until the next start.
    const stop = askUntilRead(async () => {
      const read = await resolveCircleFlag(API_BASE);
      if (!cancelled) {
        setEnabled(read === true);
        setLoading(false);
      }
      return read !== null;
    });

    return () => { cancelled = true; stop(); };
  }, []);

  return { enabled, loading };
}
