/**
 * useHiddenGems — React hooks for the Hidden Gems feature.
 * All hooks poll/cache via useState + useEffect; no external state library needed.
 */
import { useState, useEffect, useCallback, useRef } from 'react';
import { notDone } from '../lib/notDone.ts';
import { useInputAccountEpoch } from '../platform/input-assistance/hooks/useInputAccountEpoch.ts'; import { errorCopy } from '../lib/errorCopy.ts';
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
        setPage({ key, gems: [], error: errorCopy(error, fallback) });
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

  const request = useRef(0);
  const read = useCallback(async (quiet: boolean) => {
    const current = ++request.current;
    if (!gemId) { setLoading(false); return; }
    if (!quiet) setLoading(true);
    try {
      const data = await getGem(gemId, tripId);
      if (request.current !== current) return;
      setError(null);
      setGem(data.gem);
      setSavedByMe(data.savedByMe);
      setGuideProfile(data.guideProfile);
    } catch (e: any) {
      if (request.current !== current) return;
      // Drop a previously visible gem if access is no longer available.
      if (e?.status === 404 && e?.code === 'not_found') {
        setGem(null);
        setGuideProfile(null);
        setSavedByMe(false);
        setError(null);
      } else if (!quiet) {
        setError(errorCopy(e, 'Failed to load gem'));
      }
    } finally {
      if (request.current === current) setLoading(false);
    }
  }, [gemId, tripId]);

  const load = useCallback(() => read(false), [read]);
  const refreshQuietly = useCallback(() => read(true), [read]);
  useEffect(() => {
    void load();
    return () => { request.current++; };
  }, [load]);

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
    } catch (error) { notDone(savedByMe ? 'remove this gem' : 'save this gem', error); }
  }, [gem, savedByMe]);

  return { gem, savedByMe, guideProfile, loading, error, refresh: load, refreshQuietly, toggleSave };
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

/** The server's own words when it refused the check-in; not those of an outage or of the network layer. */
function refusedCheckinMessage(e: unknown): string {
  const { status, code, message } = (e ?? {}) as { status?: number; code?: string; message?: string };
  const refused = (status !== undefined && status >= 400 && status < 500) || code === 'degraded_unavailable';
  return errorCopy(refused && message, 'We could not check you in right now. Please try again.');
}

export function useGemCheckin() {
  const [loading, setLoading]   = useState(false);
  const [result, setResult]     = useState<Awaited<ReturnType<typeof verifyGemVisit>> | null>(null);
  const [error, setError]       = useState<string | null>(null);

  const checkin = useCallback(async (
    gemId: string,
    lat: number,
    lng: number,
    tripId?: string,
  ) => {
    setLoading(true);
    setError(null);
    try {
      const r = await verifyGemVisit(gemId, lat, lng, tripId);
      setResult(r);
      return r;
    } catch (e) {
      setError(refusedCheckinMessage(e));
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  return { checkin, loading, result, error };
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
    } catch (error) { notDone('send this report', error); // also when the sheet was closed before the answer
    } finally {
      setLoading(false);
    }
  }, []);

  return { report, loading, done };
}
