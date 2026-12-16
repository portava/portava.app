/**
 * useHiddenGems — React hooks for the Hidden Gems feature.
 * All hooks poll/cache via useState + useEffect; no external state library needed.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { useInputAccountEpoch } from '../platform/input-assistance/hooks/useInputAccountEpoch.ts';
import {
  listGems,
  getGem,
  getSavedGems,
  saveGem,
  unsaveGem,
  verifyGemVisit,
  reportGem,
  getTripcityGems,
  getLayoverGems,
  type HiddenGem,
  type ListGemsOptions,
  type GuideProfile,
} from '../services/hiddenGems.ts';

// ── useGemList ─────────────────────────────────────────────────────────────────

// Keep existing list owners and requests. Bind the rendered rows to the exact
// audience and query, and only settle the latest refresh within that scope.
function useGemRows(query: string, read: () => Promise<HiddenGem[]>, fallback: string, enabled = true) {
  const audience = useInputAccountEpoch();
  const key = JSON.stringify([audience, query, enabled]);
  const sequence = useRef(0);
  const [page, setPage] = useState<{ key: string; gems: HiddenGem[]; error: string | null } | null>(null);
  const refresh = useCallback(async () => {
    const request = ++sequence.current;
    setPage(null);
    if (!enabled) return;
    try {
      const gems = await read();
      if (sequence.current === request) setPage({ key, gems, error: null });
    } catch (error) {
      if (sequence.current === request)
        setPage({ key, gems: [], error: error instanceof Error ? error.message : fallback });
    }
    // The query contains every argument to the reader.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled, fallback]);

  useEffect(() => {
    void refresh();
    return () => { sequence.current++; };
  }, [refresh]);
  const current = page?.key === key ? page : null;
  return { gems: current?.gems ?? [], loading: enabled && !current, error: current?.error ?? null, refresh };
}

export function useGemList(opts: ListGemsOptions = {}) {
  return useGemRows(JSON.stringify(opts), async () => {
    const gems = await listGems(opts);
    if (opts.submittedBy && gems.some(gem => gem.submittedBy !== opts.submittedBy))
      throw new Error('Guide contributions could not be verified.');
    return gems;
  }, 'Failed to load gems');
}

// ── useGemDetail ───────────────────────────────────────────────────────────────

export function useGemDetail(gemId: string, tripId?: string) {
  const [gem, setGem]                 = useState<HiddenGem | null>(null);
  const [savedByMe, setSavedByMe]     = useState(false);
  const [guideProfile, setGuideProfile] = useState<GuideProfile | null>(null);
  const [loading, setLoading]         = useState(true);
  const [error, setError]             = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!gemId) return;
    setLoading(true);
    setError(null);
    try {
      const data = await getGem(gemId, tripId);
      setGem(data.gem);
      setSavedByMe(data.savedByMe);
      setGuideProfile(data.guideProfile);
    } catch (e: any) {
      setError(e.message ?? 'Failed to load gem');
    } finally {
      setLoading(false);
    }
  }, [gemId, tripId]);

  useEffect(() => { load(); }, [load]);

  const toggleSave = useCallback(async () => {
    if (!gem) return;
    try {
      if (savedByMe) {
        await unsaveGem(gem.id);
        setSavedByMe(false);
        setGem((g) => g ? { ...g, saveCount: Math.max(0, g.saveCount - 1) } : g);
      } else {
        await saveGem(gem.id);
        setSavedByMe(true);
        setGem((g) => g ? { ...g, saveCount: g.saveCount + 1 } : g);
      }
    } catch { /* ignore */ }
  }, [gem, savedByMe]);

  return { gem, savedByMe, guideProfile, loading, error, refresh: load, toggleSave };
}

// ── useSavedGems ───────────────────────────────────────────────────────────────

export function useSavedGems() {
  return useGemRows('saved', getSavedGems, 'Failed to load saved gems');
}

export function useTripCityGems(tripId: string) {
  return useGemRows(tripId, () => getTripcityGems(tripId), 'Failed to load trip gems', !!tripId);
}

export function useLayoverGems(availableMinutes: number, city?: string) {
  return useGemRows(JSON.stringify([availableMinutes, city]), () => getLayoverGems(availableMinutes, city),
    'Failed to load layover gems', availableMinutes > 0);
}

// ── useGemCheckin ──────────────────────────────────────────────────────────────

export function useGemCheckin() {
  const [loading, setLoading]   = useState(false);
  const [result, setResult]     = useState<Awaited<ReturnType<typeof verifyGemVisit>> | null>(null);

  const checkin = useCallback(async (
    gemId: string,
    lat: number,
    lng: number,
    tripId?: string,
  ) => {
    setLoading(true);
    try {
      const r = await verifyGemVisit(gemId, lat, lng, tripId);
      setResult(r);
      return r;
    } finally {
      setLoading(false);
    }
  }, []);

  return { checkin, loading, result };
}

// ── useGemReport ───────────────────────────────────────────────────────────────

export function useGemReport() {
  const [loading, setLoading] = useState(false);
  const [done, setDone]       = useState(false);

  const report = useCallback(async (gemId: string, reason: string, notes?: string) => {
    setLoading(true);
    try {
      await reportGem(gemId, reason, notes);
      setDone(true);
    } finally {
      setLoading(false);
    }
  }, []);

  return { report, loading, done };
}
