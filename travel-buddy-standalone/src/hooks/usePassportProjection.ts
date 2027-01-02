/**
 * §31 Passport Home. Warm reads belong to one viewer, observed session and
 * scope. Only the owner's static half is persisted. A failed revalidation
 * retires the preview even if storage or a previous request finishes later.
 * It has failed when the server's answer is not this Passport, or when no answer
 * came within the time of one question (passportProjectionAsk).
 */
import { useCallback, useEffect, useState } from 'react';
import { currentSocialVersion, useSocialVersion } from './useSocialVersion.ts';
import { usePrivateSurfaceKey } from './usePrivateSurfaceKey.ts';
import { captureObservedOwnerSnapshot } from '../services/observedOwnerSnapshot.ts';
import { recordScreen } from '../lib/perf/deviceTiming.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  getPassportProjection,
  type PassportProjectionView,
} from '../services/passportProjection.ts'; import { askAgainAfter, timeLeft, type PassportNo } from '../services/passportProjectionAsk.ts';
import {
  projectionStorageKey,
  readMemoryCache, forgetProjection, scrubVolatile, volatileDeadline,
  resolveCached,
  writeMemoryCache,
  type CachedProjection,
} from './passportProjectionCache.ts';

export interface UsePassportProjectionResult {
  data: PassportProjectionView | null;
  loading: boolean;
  error: string | null; /** Why the server said no. Null when it did not: also when it is broken or was not reached. */ refused?: PassportNo | null;
  reload: () => void;
}

async function readStorage(userId: string): Promise<CachedProjection | null> {
  try {
    const raw = await AsyncStorage.getItem(projectionStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedProjection;
    if (!parsed || typeof parsed.fetchedAt !== 'number' || !parsed.data) return null;
    return parsed;
  } catch {
    return null;
  }
}

async function writeStorage(userId: string, entry: CachedProjection): Promise<void> {
  try {
    await AsyncStorage.setItem(projectionStorageKey(userId), JSON.stringify(entry));
  } catch {
    // Cache persistence is best-effort; a failure never surfaces to the user.
  }
}

export function usePassportProjection(
  userId: string | null | undefined,
): UsePassportProjectionResult {
  const scope = usePrivateSurfaceKey();
  const id = userId?.trim() ?? '';
  const social = useSocialVersion();
  const key = JSON.stringify([scope, id, social]);
  const [state, setState] = useState<{ key: string; data: PassportProjectionView | null; loading: boolean; error: string | null; refused?: PassportNo | null }>();
  const [nonce, setNonce] = useState(0);
  const reload = useCallback(() => setNonce(n => n + 1), []);

  useEffect(() => {
    const viewer = captureObservedOwnerSnapshot();
    if (!id || !viewer) {
      setState({ key, data: null, loading: false, error: id ? 'Sign in to see this Passport.' : null });
      return;
    }
    const openedAt = Date.now();
    let cancelled = false;
    let settled = false;
    let shown = false;
    let expiry: ReturnType<typeof setTimeout> | undefined, again: ReturnType<typeof setTimeout> | undefined;
    const active = () => !cancelled && viewer.isCurrent() && currentSocialVersion() === social;
    const own = viewer.ownerId === id;
    const show = (entry: CachedProjection, loading: boolean) => {
      if (!active()) return;
      const resolved = resolveCached(entry, Date.now());
      if (!resolved) return;
      shown = true;
      clearTimeout(expiry);
      setState({ key, data: resolved.data, loading: loading && !resolved.fresh, error: null });
      if (resolved.fresh) {
        const at = volatileDeadline(entry);
        expiry = setTimeout(() => {
          if (active()) setState({ key, data: scrubVolatile(entry.data), loading: false, error: null });
        }, Math.max(0, at - Date.now()));
      }
    };

    // No old target-only record is safe to display, including on a cold start.
    void AsyncStorage.removeItem(`passport:projection:${id}`).catch(() => {});
    const mem = readMemoryCache(id);
    if (mem && resolveCached(mem, Date.now())) show(mem, true);
    else {
      setState({ key, data: null, loading: true, error: null });
      if (own) void readStorage(id).then(stored => {
        if (!settled && active() && stored?.data.userId === id && stored.data.identity?.userId === id
          && stored.data.viewerContext === 'self' && !stored.data.restricted) {
          show({ ...stored, data: scrubVolatile(stored.data) }, true);
          recordScreen('Passport details', 'cold', 'saved', openedAt);
        }
      });
    }
    const refuse = (no: PassportNo | null) => {
      if (!active()) return;
      settled = true;
      clearTimeout(expiry);
      forgetProjection(id);
      if (own) void AsyncStorage.removeItem(projectionStorageKey(id)).catch(() => {});
      setState({ key, data: null, loading: false, error: 'Could not verify this Passport. Try again.', refused: no });
    };
    const ask = (tries: number) => void (tries === 1 ? getPassportProjection(id) : getPassportProjection(id, timeLeft(openedAt, Date.now()))).then(res => {
      if (!active()) return;
      // Nobody answered, and somebody is reading this Passport: the same question once more, within its ten seconds.
      const pause = !res.ok && res.unanswered && shown ? askAgainAfter(openedAt, Date.now(), tries) : null;
      if (pause !== null) { again = setTimeout(() => { if (active()) ask(tries + 1); }, pause); return; }
      settled = true;
      if (!res.ok || res.data.restricted || res.data.userId !== id || res.data.identity?.userId !== id) return refuse(res.ok ? (res.data.restricted ? 'blocked' : null) : res.refused ?? null);
      const fetchedAt = Date.now();
      writeMemoryCache(id, res.data, fetchedAt);
      if (own && res.data.viewerContext === 'self') {
        void writeStorage(id, { data: scrubVolatile(res.data), fetchedAt });
      }
      show({ data: res.data, fetchedAt }, false);
    }).catch(() => refuse(null));
    ask(1);
    return () => { cancelled = true; clearTimeout(expiry); clearTimeout(again); };
  }, [id, key, nonce, social]);

  const visible = state?.key === key ? state : null;
  return { data: visible?.data ?? null, error: visible?.error ?? null, loading: visible?.loading ?? !!id, refused: visible?.refused ?? null, reload };
}
