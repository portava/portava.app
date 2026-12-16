import { AppState } from 'react-native';
import { freshToken } from './apiToken.ts';
import { onDiscoveryScopeChange, viewerKeyForToken } from './discoveryViewerScope.ts';
import { setTagDisplayGrant, tagDisplayState } from './tagDisplayPrivacy.ts';

const readers = new Set<() => void>();
let reloadTimer: ReturnType<typeof setTimeout> | undefined;
let consumers = 0;
const mountedGrants = new Map<string, number>();
let previousReload = 0;
let active = false;
let subscription: ReturnType<typeof AppState.addEventListener> | undefined;
let scopeSubscription: (() => void) | undefined;
let session: AbortController | undefined;
let viewer: string | null = null;

export function onTagDisplayRevision(read: () => void) {
  readers.add(read);
  return () => { readers.delete(read); };
}

function requestCurrentReaders() {
  if (reloadTimer) return;
  reloadTimer = setTimeout(() => {
    reloadTimer = undefined;
    previousReload = Date.now();
    for (const read of readers) read();
  }, Math.max(250, previousReload + 2000 - Date.now()));
}

function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    if (signal.aborted) done();
  });
}

async function tokenUntilAbort(signal: AbortSignal): Promise<string | null> {
  if (signal.aborted) return null;
  return new Promise(resolve => {
    const finish = (token: string | null) => { signal.removeEventListener('abort', stop); resolve(token); };
    const stop = () => finish(null);
    signal.addEventListener('abort', stop, { once: true });
    void freshToken().then(finish, stop);
  });
}

async function observe(owner: string, lifetime: AbortSignal) {
  let previous: string | null = null;
  let failures = 0;
  while (!lifetime.aborted) {
    const pending = new AbortController();
    const stop = () => pending.abort();
    lifetime.addEventListener('abort', stop, { once: true });
    const timeout = setTimeout(() => {
      if (!lifetime.aborted) setTagDisplayGrant(owner, null);
      stop();
    }, 20_000);
    try {
      const token = await tokenUntilAbort(pending.signal);
      if (lifetime.aborted) return;
      if (!token || viewerKeyForToken(token) !== 'u:' + owner) throw new Error();
      const res: Response = await fetch((process.env.EXPO_PUBLIC_API_BASE_URL ?? '') + '/api/tags/display-watch', {
        method: 'POST', signal: pending.signal,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ after: failures ? null : previous }),
      });
      if (!res.ok) throw new Error();
      const { grant }: { grant?: unknown } = await res.json();
      if (typeof grant !== 'string' || !/^[a-f0-9]{64}$/.test(grant) || pending.signal.aborted) throw new Error();
      if (lifetime.aborted) return;
      setTagDisplayGrant(owner, grant);
      if ((previous && previous !== grant) || (!previous && [...mountedGrants.keys()].some(stamp => stamp !== grant))) requestCurrentReaders();
      previous = grant;
      failures = 0;
    } catch {
      if (lifetime.aborted) return;
      setTagDisplayGrant(owner, null);
      failures = Math.min(5, failures + 1);
    } finally {
      clearTimeout(timeout);
      lifetime.removeEventListener('abort', stop);
    }
    if (failures) await delay(Math.min(15_000, (2 ** failures) * 250), lifetime);
  }
}

function reconcile() {
  const next = consumers > 0 && active && globalThis.navigator?.onLine !== false
    ? tagDisplayState().ownerId : null;
  if (next === viewer) return;
  if (reloadTimer) { clearTimeout(reloadTimer); reloadTimer = undefined; }
  session?.abort();
  if (viewer) setTagDisplayGrant(viewer, null);
  viewer = next;
  if (next) {
    session = new AbortController();
    void observe(next, session.signal);
  }
}

/** Only mounted views containing a saved user mention hold the shared connection. */
export function retainTagDisplayWatch(grants: readonly string[]) {
  consumers++;
  for (const grant of grants) mountedGrants.set(grant, (mountedGrants.get(grant) ?? 0) + 1);
  if (consumers === 1) {
    active = AppState.currentState === 'active';
    subscription = AppState.addEventListener('change', state => { active = state === 'active'; reconcile(); });
    scopeSubscription = onDiscoveryScopeChange(reconcile);
    globalThis.addEventListener?.('offline', reconcile);
    globalThis.addEventListener?.('online', reconcile);
    reconcile();
  }
  return () => {
    for (const grant of grants) {
      const left = (mountedGrants.get(grant) ?? 1) - 1;
      if (left) mountedGrants.set(grant, left); else mountedGrants.delete(grant);
    }
    if (--consumers !== 0) return;
    subscription?.remove();
    scopeSubscription?.();
    globalThis.removeEventListener?.('online', reconcile);
    globalThis.removeEventListener?.('offline', reconcile);
    reconcile();
  };
}
