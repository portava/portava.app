/**
 * useRecentPlaces — fetch and save recent place selections for the authed user.
 * Falls back to a module-level in-memory list if the user is not authed or
 * the server is unavailable.
 */
import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import type { Place } from '../lib/location/placeTypes.ts';
import { supabase, isSupabaseConfigured } from '../lib/supabase.ts';
import {
  ANONYMOUS_VIEWER, currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange,
} from '../services/discoveryViewerScope.ts';
import {
  captureMessagingOwnerRequest, messagingOwnerToken, type MessagingOwnerRequest,
} from '../services/messagingOwnerRequest.ts';

function apiBase(): string {
  return process.env.EXPO_PUBLIC_API_BASE_URL ?? '';
}

type RecentContext = { owner: MessagingOwnerRequest | null; isCurrent: () => boolean };
type RecentCache = { context: RecentContext; places: Place[] };
const emptyPlaces: Place[] = [];
let localCache: RecentCache | null = null;
let cacheRevision = 0;
let anonymousObserved = false;
let anonymousRevision = 0;
let authObserved = false;
// A selection belongs to its initiating session even if its picker closes.
// All mounted pickers share the cache, so they also share in-flight saves.
const saving = new Map<RecentContext, () => void>();
const cacheListeners = new Set<() => void>();
const lifetimeListeners = new Set<() => void>();

function captureContext(): RecentContext | null {
  const owner = captureMessagingOwnerRequest();
  if (owner) return { owner, isCurrent: owner.isCurrent };
  const scope = currentDiscoveryScope();
  if (!anonymousObserved || scope.viewer !== ANONYMOUS_VIEWER) return null;
  const revision = anonymousRevision;
  return { owner: null, isCurrent: () => anonymousObserved && anonymousRevision === revision && isCurrentDiscoveryScope(scope) };
}

function readCache(): Place[] {
  return localCache?.context.isCurrent() ? localCache.places : emptyPlaces;
}

function publishCache(next: RecentCache | null): void {
  localCache = next;
  cacheRevision += 1;
  for (const listener of cacheListeners) listener();
}

function subscribeCache(listener: () => void): () => void {
  cacheListeners.add(listener);
  return () => { cacheListeners.delete(listener); };
}

function reconcileLifetime(): void {
  for (const [context, cancel] of saving) {
    if (!context.isCurrent()) { cancel(); saving.delete(context); }
  }
  if (localCache && !localCache.context.isCurrent()) publishCache(null);
  for (const listener of lifetimeListeners) listener();
}

onDiscoveryScopeChange(() => {
  if (currentDiscoveryScope().viewer !== ANONYMOUS_VIEWER) {
    anonymousObserved = false;
    anonymousRevision += 1;
  }
  reconcileLifetime();
});

if (isSupabaseConfigured) {
  try {
    supabase.auth.onAuthStateChange((event, session) => {
      if (event !== 'INITIAL_SESSION' || !authObserved) {
        authObserved = true;
        const anonymous = event === 'SIGNED_OUT' || (event === 'INITIAL_SESSION' && session === null);
        if (anonymous !== anonymousObserved || event === 'SIGNED_OUT') anonymousRevision += 1;
        anonymousObserved = anonymous;
      }
      queueMicrotask(reconcileLifetime);
    });
  } catch {}
}

// Only automatic reads of the same session and cache revision may join.
// A picker can close without cancelling another card's pending read.
type PendingRead = {
  attempt: MessagingOwnerRequest;
  revision: number;
  controller: AbortController;
  readers: number;
  result: Promise<Place[] | null>;
};
let shared: PendingRead | undefined;

async function fetchPlaces(attempt: MessagingOwnerRequest, signal: AbortSignal): Promise<Place[] | null> {
  const token = await messagingOwnerToken(attempt);
  if (!token || !attempt.isCurrent() || signal.aborted) return null;
  const res = await fetch(`${apiBase()}/api/me/recent-places`, {
    headers: { Authorization: `Bearer ${token}` }, signal,
  });
  if (!res.ok || !attempt.isCurrent() || signal.aborted) return null;
  const body = await res.json();
  const places = body.places ?? [];
  return Array.isArray(places) ? places : null;
}

function acquireRead(owner: MessagingOwnerRequest, automatic: boolean) {
  let read = automatic ? shared : undefined;
  if (!read || !read.attempt.isCurrent() || read.revision !== cacheRevision ||
      read.attempt.ownerId !== owner.ownerId || read.attempt.sessionId !== owner.sessionId) {
    const attempt = captureMessagingOwnerRequest();
    if (!attempt || attempt.ownerId !== owner.ownerId || attempt.sessionId !== owner.sessionId) {
      attempt?.invalidate();
      return null;
    }
    const controller = new AbortController();
    read = { attempt, revision: cacheRevision, controller, readers: 0,
      result: fetchPlaces(attempt, controller.signal).finally(() => {
        if (shared === read) shared = undefined;
      }) };
    if (automatic) shared = read;
  }
  const entry = read;
  entry.readers++;
  let released = false;
  return { result: entry.result, revision: entry.revision, cancel() {
    if (released) return;
    released = true;
    if (--entry.readers === 0) {
      if (shared === entry) shared = undefined;
      entry.controller.abort();
      entry.attempt.invalidate();
    }
  } };
}

export function useRecentPlaces(autoLoad = true) {
  const recents = useSyncExternalStore(subscribeCache, readCache, readCache);
  const [loading, setLoading] = useState(false);
  const mounted = useRef(false);
  const readGeneration = useRef(0);
  const lifetime = useRef<RecentContext | null>(null);
  const pending = useRef(new Set<() => void>());

  const load = useCallback(async (automatic = false) => {
    if (!mounted.current) return;
    const generation = ++readGeneration.current;
    const context = captureContext();
    lifetime.current = context;
    if (!context?.owner || Array.from(saving.keys()).some(save => save.isCurrent())) {
      setLoading(false);
      return;
    }
    const read = acquireRead(context.owner, automatic);
    if (!read) { setLoading(false); return; }
    const { cancel, revision, result } = read;
    pending.current.add(cancel);
    setLoading(true);
    try {
      const places = await result;
      if (places && mounted.current && generation === readGeneration.current &&
          context.isCurrent() && revision === cacheRevision) publishCache({ context, places });
    } catch {} finally {
      pending.current.delete(cancel);
      cancel();
      if (mounted.current && generation === readGeneration.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    // Dismissing a picker after selection must not cancel its pending save.
    return () => {
      mounted.current = false;
      readGeneration.current += 1;
      for (const cancel of pending.current) cancel();
    };
  }, []);

  useEffect(() => {
    let waitingForObservation = autoLoad && captureContext() === null;
    const changed = () => {
      if (lifetime.current?.isCurrent()) return;
      readGeneration.current += 1;
      for (const cancel of pending.current) cancel();
      setLoading(false);
      lifetime.current = captureContext();
      if (waitingForObservation && lifetime.current) {
        waitingForObservation = false;
        void load(true);
      }
    };
    lifetimeListeners.add(changed);
    if (autoLoad) void load(true);
    return () => { lifetimeListeners.delete(changed); };
  }, [autoLoad, load]);

  const saveRecent = useCallback(async (place: Place, usedFor?: string) => {
    if (!mounted.current) return;
    const context = captureContext();
    if (!context) return;
    lifetime.current = context;
    const places = [place, ...readCache().filter(item => item.id !== place.id)].slice(0, 10);
    publishCache({ context, places });
    if (!context.owner) return;
    const attempt = captureMessagingOwnerRequest();
    if (!attempt || attempt.ownerId !== context.owner.ownerId || attempt.sessionId !== context.owner.sessionId) {
      attempt?.invalidate();
      return;
    }
    const controller = new AbortController();
    const cancel = () => { controller.abort(); attempt.invalidate(); };
    saving.set(context, cancel);
    const isCurrent = () => context.isCurrent() && !controller.signal.aborted;
    try {
      const token = await messagingOwnerToken(attempt);
      if (!token || !isCurrent()) return;
      await fetch(`${apiBase()}/api/me/recent-places`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ place, usedFor }),
        signal: controller.signal,
      });
    } catch {} finally {
      saving.delete(context);
      attempt.invalidate();
    }
  }, []);

  const reload = useCallback(() => load(), [load]);
  return { recents, loading, saveRecent, reload };
}
