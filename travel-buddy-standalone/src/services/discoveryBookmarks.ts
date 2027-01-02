/**
 * Discovery bookmarks — persists saved places in Supabase (via the API server)
 * when the user is authenticated, with AsyncStorage as an offline fallback.
 *
 * Write path  : AsyncStorage is updated first (fast, offline-safe), then the
 *               API is called to persist the change to Supabase.
 * Read path   : API is tried first; on failure (network error, unauthenticated,
 *               server down) AsyncStorage is used instead.
 *
 * Storage shape (v2):
 *   Each entry carries a `listId` field so per-trip saves are independent.
 *   The same place can appear in multiple lists (trips); existence checks are
 *   scoped to (id, listId). Legacy v1 entries (no listId) are treated as
 *   belonging to the 'global' list.
 *
 * Test isolation: The supabase module is lazy-loaded inside getAuthToken() so
 * the native @supabase/supabase-js packages are never imported when running
 * node:test in a pure Node.js environment.  Tests that only exercise local
 * storage continue to work unchanged via _setTestStorage().  Tests that want
 * to exercise the API path can call _setTestToken(token) to bypass supabase.
 */
import { currentDiscoveryScope, isCurrentDiscoveryScope, onDiscoveryScopeChange, viewerKeyForToken } from './discoveryViewerScope.ts';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { categoryStorageKey, resolveCategoryStorageKey, type StorageLike } from '../components/savedPlacesMapFilterStorage.ts';
import { filterMappable, uniqueCategories } from '../components/savedPlacesMapHelpers.ts';
import { isAccountScopedStorageEnabled } from '../config/accountScopedStorageFlag.ts';
import { getCurrentAccountId } from './accountId.ts';
import { answerWithin, CHANGE_ANSWER_MS, READ_ANSWER_MS } from '../lib/answerWithin.ts';

const STORAGE_KEY = 'discovery_bookmarks_v1';

const GLOBAL_FILTER_KEY = categoryStorageKey('global');

/**
 * Per-account key, used only when isAccountScopedStorageEnabled() is true.
 * STORAGE_KEY above stays the sole key while the flag is off, so flag-off
 * behavior stays byte-identical.
 */
function scopedBookmarksKey(accountId: string): string {
  return `discovery_bookmarks_scoped_v1:${accountId}`;
}

const migratedAccountIds = new Set<string>();

/** Test seam — clear the migration-attempted cache between test cases. */
export function _resetMigratedBookmarksAccountIds(): void {
  migratedAccountIds.clear();
}

/**
 * One-time migration: attribute the existing unscoped bookmarks blob to
 * whichever account is currently signed in, then delete the legacy key.
 *
 * THIS IS A ONE-TIME BEST GUESS — the legacy storage format has no field
 * identifying which account saved each place, so if two different accounts
 * previously used this device the data is attributed to whichever one
 * happens to be signed in the first time this runs post-upgrade. There is no
 * field anywhere to do better. Unlike reminders, there is no OS-scheduled
 * side effect to clean up here — bookmarks are inert data.
 */
async function migrateLegacyBookmarksIfNeeded(accountId: string): Promise<void> {
  if (migratedAccountIds.has(accountId)) return;
  migratedAccountIds.add(accountId);

  const scopedKey = scopedBookmarksKey(accountId);
  const existingScoped = await _storage.getItem(scopedKey);
  if (existingScoped !== null) return; // already migrated, or already has its own scoped data

  const legacyRaw = await _storage.getItem(STORAGE_KEY);
  if (!legacyRaw) return; // nothing to migrate

  await _storage.setItem(scopedKey, legacyRaw);
  await _storage.removeItem(STORAGE_KEY);
}

/**
 * Resolves which key to read/write for this call.
 *  - Flag off: always the legacy unscoped key (unchanged behavior).
 *  - Flag on, account resolvable: the per-account scoped key (running the
 *    one-time migration first if needed).
 *  - Flag on, no account resolvable: null. Callers must treat this as "no
 *    data available" for reads and skip the write — never fall back to the
 *    unscoped legacy key.
 */
async function resolveKey(): Promise<string | null> {
  if (!isAccountScopedStorageEnabled()) return STORAGE_KEY;
  const accountId = await getCurrentAccountId();
  if (!accountId) return null;
  await migrateLegacyBookmarksIfNeeded(accountId);
  return scopedBookmarksKey(accountId);
}

export interface BookmarkedPlace {
  id: string;
  name: string;
  category: string;
  type: string | null;
  address: string | null;
  savedAt: number;
  lat?: number | null;
  lng?: number | null;
  /** Which list (trip id or 'global') this entry belongs to. */
  listId?: string;
}

// ── Test seams ─────────────────────────────────────────────────────────────────
// Production code uses AsyncStorage and real supabase auth.
// Tests call _setTestStorage() to inject a fake storage and optionally
// _setTestToken() to control the auth token without loading supabase.

let _storage: StorageLike = AsyncStorage;
export function _setTestStorage(s: StorageLike): void {
  _storage = s;
  // Reset the write queue so tests start with a clean serial chain
  _writeQueue = Promise.resolve();
}

// undefined  = use real supabase auth (default)
// null       = unauthenticated (skip API calls)
// '<token>'  = authenticated, use this token
let _testToken: string | null | undefined = undefined;
export function _setTestToken(t: string | null | undefined): void {
  _testToken = t;
}

// ── Write queue ────────────────────────────────────────────────────────────────
// Serialises concurrent toggleSave calls so a rapid save→unsave pair cannot
// both read stale state and both try to remove the same item (which would call
// removeItem for the category-filter key twice and leave the UI with a stale
// filter).  The queue is reset in _setTestStorage so each test starts clean.

let _writeQueue: Promise<void> = Promise.resolve();

function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = _writeQueue.then(() => fn());
  // Absorb errors so a rejected fn() doesn't poison the queue for future callers
  _writeQueue = next.then(
    () => {},
    () => {},
  );
  return next;
}

// ── Internal helpers ───────────────────────────────────────────────────────────

async function readAll(): Promise<BookmarkedPlace[]> {
  try {
    const key = await resolveKey();
    if (key === null) return []; // flag on, no signed-in account — never fall back to the legacy key
    const raw = await _storage.getItem(key);
    return raw ? (JSON.parse(raw) as BookmarkedPlace[]) : [];
  } catch {
    return [];
  }
}

async function writeAll(items: BookmarkedPlace[]): Promise<void> {
  try {
    const key = await resolveKey();
    if (key === null) return; // flag on, no signed-in account — silently skip (matches this file's existing best-effort contract)
    await _storage.setItem(key, JSON.stringify(items));
    badgeReads.delete(key);
  } catch {
    // silently fail — non-critical
  }
}

// ── API helpers (only used when Supabase is configured) ────────────────────────

const apiBase = (): string => process.env.EXPO_PUBLIC_API_BASE_URL ?? '';

/**
 * Returns a valid bearer token, or null when unauthenticated / not configured.
 *
 * Supabase is lazy-imported so the native @supabase/supabase-js packages are
 * never required in a pure Node.js test environment.  If the import fails for
 * any reason the function silently returns null (treated as unauthenticated).
 */
async function getAuthToken(): Promise<string | null> {
  // Test seam: bypass supabase entirely
  if (_testToken !== undefined) return _testToken;

  // Guard: no API base URL — skip all remote calls
  if (!apiBase()) return null;

  try {
    // Dynamic import keeps native Expo/RN modules out of the test bundle
    const { isSupabaseConfigured } = await import('../lib/supabase.ts');
    if (!isSupabaseConfigured) return null;
    // Shared refresh-first token helper (also dynamically imported — it pulls in supabase).
    const { freshToken } = await import('./apiToken.ts');
    return freshToken();
  } catch {
    return null;
  }
}

export interface PendingPlaceChange { operationId: string; place: BookmarkedPlace; add: boolean; sent: boolean }
let readVersion = 0;
let appliedReadVersion = 0;

function pendingKey(owner: string) { return `portava_saved_place_pending_v1:${owner}`; }
async function journal(owner: string): Promise<PendingPlaceChange[]> {
  const raw = await _storage.getItem(pendingKey(owner));
  return raw ? JSON.parse(raw) : [];
}
async function setJournal(owner: string, values: PendingPlaceChange[]) {
  if (values.length) await _storage.setItem(pendingKey(owner), JSON.stringify(values));
  else await _storage.removeItem(pendingKey(owner)); for (const hear of pendingListeners) try { hear(owner, values); } catch { /* a screen that fails must not stop the save */ }
}
const samePair = (a: BookmarkedPlace, b: BookmarkedPlace) => a.id === b.id && (a.listId ?? 'global') === (b.listId ?? 'global');
function knownOwner() {
  const key = currentDiscoveryScope().viewer;
  return key?.startsWith('u:') ? key.slice(2) : null;
}
async function remember(owner: string | null, place: BookmarkedPlace, add: boolean) {
  if (!owner) return;
  const rows = (await journal(owner)).filter(change => !samePair(change.place, place));
  rows.push({operationId:`${Date.now()}-${Math.random().toString(36).slice(2)}`,place,add,sent:false});
  await setJournal(owner,rows);
}

export async function pendingPlaceChanges(owner: string): Promise<PendingPlaceChange[]> {
  if (knownOwner() !== owner) return [];
  return withWriteLock(() => journal(owner));
}
/** A successful, complete wishlist read can acknowledge only intents that
 * precede that request. A newer tap with the same place/list remains pending. */
export async function reconcileSavedPlaceRead(owner: string, observed: readonly PendingPlaceChange[], currentRows: readonly {placeId: string; listIds: string[]}[]) {
  return withWriteLock(async () => {
    if (knownOwner() !== owner) return [];
    const previous = new Set(observed.map(change=>change.operationId));
    const pending = (await journal(owner)).filter(change=>{
      if (!previous.has(change.operationId)) return true;
      const present = currentRows.some(row=>row.placeId===change.place.id && row.listIds.includes(change.place.listId ?? 'global'));
      // An acknowledged addition that did not survive current place governance
      // is unavailable. Its old device snapshot must not recreate its preview.
      return !change.sent && present !== change.add;
    });
    await setJournal(owner,pending);
    return pending;
  });
}
function overlay(rows: BookmarkedPlace[], changes: PendingPlaceChange[]): BookmarkedPlace[] {
  const result = rows.filter(place => !changes.some(change => samePair(change.place,place)));
  return [...changes.filter(change => change.add).map(change => change.place), ...result];
}

async function writePair(token: string, place: BookmarkedPlace, add: boolean): Promise<boolean> {
  const list = place.listId ?? 'global';
  const url = add ? `${apiBase()}/api/wishlist` : `${apiBase()}/api/wishlist/${encodeURIComponent(place.id)}?list=${encodeURIComponent(list)}`;
  const res = await answerWithin(CHANGE_ANSWER_MS, (signal) => fetch(url, {
    method:add ? 'POST' : 'DELETE',
    headers:{Authorization:`Bearer ${token}`, ...(add ? {'Content-Type':'application/json'} : {})},
    ...(add ? {body:JSON.stringify({placeId:place.id,placeData:place,listId:list})} : {}),
    signal,
  }), null);
  if (!res) throw new Error('The wishlist did not answer in time.');
  return res.ok;
}

/** Tells the wishlist server what this device has already removed. Best effort: a refusal or no answer reverts nothing here. False: no answer. */
async function deleteFromWishlist(path: string): Promise<boolean> {
  const token = await getAuthToken();
  if (!token) return false;
  return answerWithin(CHANGE_ANSWER_MS, (signal) => fetch(`${apiBase()}/api/wishlist${path}`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${token}` }, signal,
  }).then(() => true), false).catch(() => false);
}

/** Pending changes survive process restarts. A matching owner and token are
 * required for replay, and only a successful later read clears an intent. */
export async function retryPendingPlaces(owner: string): Promise<void> {
  const scope = currentDiscoveryScope();
  if (scope.viewer !== `u:${owner}`) return;
  await withWriteLock(async () => {
    const changes = await journal(owner);
    if (!changes.some(change=>!change.sent)) return;
    const token = await getAuthToken();
    if (!token || viewerKeyForToken(token) !== scope.viewer || !isCurrentDiscoveryScope(scope)) return;
    for (const change of changes) {
      if (!isCurrentDiscoveryScope(scope)) return;
      if (!change.sent) change.sent = await writePair(token,change.place,change.add);
    }
    await setJournal(owner,changes);
  });
}

// ── Public API ─────────────────────────────────────────────────────────────────

export async function isSaved(id: string): Promise<boolean> {
  const all = await readAll();
  return all.some((b) => b.id === id);
}

/**
 * Result of a toggleSave call.
 * `added`  — true when the place was added, false when removed.
 * `synced` — true when the API call succeeded (or auth is absent so local is canonical).
 *            false means the change is local-only and will reconcile on next listSaved().
 */
export interface ToggleSaveResult {
  added: boolean;
  synced: boolean;
}

// A stale chip would silently become active again if a pin in the same
// category were saved later. Only expire the removed pin's own category.
async function expireRemovedFilter(listId: string, removed: BookmarkedPlace, remaining: BookmarkedPlace[]) {
  const scope = currentDiscoveryScope();
  const [category] = uniqueCategories(filterMappable([removed]));
  if (remaining.length && (!category || uniqueCategories(filterMappable(remaining)).includes(category))) return;
  try {
    const key = await resolveCategoryStorageKey(_storage, listId);
    if (!key || !isCurrentDiscoveryScope(scope)) return;
    if (remaining.length && await _storage.getItem(key) !== category) return;
    if (isCurrentDiscoveryScope(scope)) await _storage.removeItem(key);
  } catch {
    // Filter preferences are best effort. The bookmark write already succeeded.
  }
}

/**
 * Toggle a place in/out of a specific list (trip id or 'global').
 * Existence is checked by (place.id, listId) so the same place can be saved
 * independently to multiple trips without interfering.
 *
 * Returns { added, synced } — callers can surface a "saved offline" indicator
 * when synced is false. With `saved` the caller names the state to reach, whatever this device's copy says.
 */
export function toggleSave(place: BookmarkedPlace, listId = 'global', saved?: boolean): Promise<ToggleSaveResult> {
  // Wrap the storage read+write in the write queue so concurrent calls (e.g. a
  // rapid save→unsave tap) are serialised.  Without this, both calls could read
  // the same stale list, both decide to remove the item, and both fire
  // removeItem for the category-filter key — leaving a stale filter in storage.
  const owner = knownOwner();
  const scope = currentDiscoveryScope();
  return withWriteLock(async () => {
    if (!isCurrentDiscoveryScope(scope)) throw new Error('The account changed.');
    // 1. Update AsyncStorage first — fast, works offline
    const all = await readAll();
    const idx = all.findIndex((b) => b.id === place.id && (b.listId ?? 'global') === listId);
    const removing = saved === undefined ? idx >= 0 : !saved;
    const changedPlace = {...place,listId,savedAt: Date.now()};
    await remember(owner, changedPlace, !removing);
    if (removing) {
      // remove just this (place, list) pair — other trips keep their copy
      const removed = idx >= 0 ? all.splice(idx, 1)[0] : undefined;
      await writeAll(all);
      if (removed && isCurrentDiscoveryScope(scope)) {
        await expireRemovedFilter(listId, removed, all.filter(b => (b.listId ?? 'global') === listId));
      }
    } else {
      // add, tagging with listId so per-trip filtering works
      if (idx >= 0) all.splice(idx, 1); all.unshift({ ...place, listId, savedAt: Date.now() });
      await writeAll(all);
    }

    // 2. Sync to Supabase via API (best-effort; failure does not revert local state)
    const token = await getAuthToken();
    if (!token) {
      // Unauthenticated — local storage is canonical; treat as synced
      return { added: !removing, synced: !owner };
    }

    try {
      if (!isCurrentDiscoveryScope(scope) || owner && viewerKeyForToken(token) !== scope.viewer) return {added: !removing,synced:false};
      const synced = await writePair(token,changedPlace,!removing);
      if (synced && owner) {
        const rows = await journal(owner);
        for (const change of rows) if (samePair(change.place,changedPlace)) change.sent = true;
        await setJournal(owner,rows);
      }
      return {added: !removing,synced};
    } catch {
      // Network error — local state already updated
      return { added: !removing, synced: false };
    }
  });
}

/**
 * Return all saved places, optionally scoped to a specific list.
 * When no listId is given, returns every entry across all lists sorted newest first.
 *
 * Tries Supabase first (authoritative when online & authenticated); falls back
 * to AsyncStorage on network error or when unauthenticated.
 */
export async function listSaved(listId?: string): Promise<BookmarkedPlace[]> {
  const request = ++readVersion;
  const scope = currentDiscoveryScope();
  const owner = knownOwner();
  if (owner) await retryPendingPlaces(owner).catch(() => {});

  // Try Supabase first — authoritative source when online & authenticated
  const token = await getAuthToken();
  if (token && (!owner || viewerKeyForToken(token) === scope.viewer) && isCurrentDiscoveryScope(scope)) {
    try {
      const json = await answerWithin(READ_ANSWER_MS, async (signal) => {
        const res = await fetch(`${apiBase()}/api/wishlist`, { headers: { Authorization: `Bearer ${token}` }, signal });
        return res.ok ? (await res.json()) as { places: BookmarkedPlace[] } : null;
      }, null);
      if (json) {
        if (!Array.isArray(json.places) || !isCurrentDiscoveryScope(scope)) throw new Error('Wishlist unavailable');
        const places = await withWriteLock(async () => {
          if (!isCurrentDiscoveryScope(scope)) return [];
          if (request < appliedReadVersion) return readAll();
          appliedReadVersion = request;
          const changes = owner ? await journal(owner) : [];
          const merged = overlay(json.places,changes);
          if (owner) await setJournal(owner, changes.filter(change => !change.sent || json.places.some(row=>samePair(row,change.place)) !== change.add));
          await writeAll(merged);
          return merged;
        });
        const filtered = listId
          ? places.filter((b) => (b.listId ?? 'global') === listId)
          : places;
        return filtered.sort((a, b) => b.savedAt - a.savedAt);
      }
    } catch {
      // Network error — fall through to AsyncStorage
    }
  }

  // Fallback: local AsyncStorage
  if (!isCurrentDiscoveryScope(scope)) return [];
  const all = await readAll();
  const filtered = listId
    ? all.filter((b) => (b.listId ?? 'global') === listId)
    : all;
  return filtered.sort((a, b) => b.savedAt - a.savedAt);
}

/**
 * Return the set of list IDs (trip ids or 'global') that already contain the
 * given place id. Used by TripWishlistPicker to pre-populate saved state.
 */
// A mounted list requests several badges at once. Share just the in-flight
// storage read and index, then discard both so a later refresh sees edits.
const badgeReads = new Map<string, Promise<Map<string, Set<string>>>>();
onDiscoveryScopeChange(() => badgeReads.clear());

export async function getSavedListIds(placeId: string): Promise<Set<string>> {
  const scope = currentDiscoveryScope();
  try {
    const key = await resolveKey();
    if (key === null || !isCurrentDiscoveryScope(scope)) return new Set();
    let read = badgeReads.get(key);
    if (!read) {
      read = _storage.getItem(key).then(raw => {
        const byPlace = new Map<string, Set<string>>();
        const rows: BookmarkedPlace[] = raw ? JSON.parse(raw) : [];
        for (const row of rows) {
          let lists = byPlace.get(row.id);
          if (!lists) byPlace.set(row.id, lists = new Set());
          lists.add(row.listId ?? 'global');
        }
        return byPlace;
      });
      badgeReads.set(key, read);
    }
    try {
      const index = await read;
      return isCurrentDiscoveryScope(scope) ? new Set(index.get(placeId)) : new Set();
    } finally {
      if (badgeReads.get(key) === read) badgeReads.delete(key);
    }
  } catch { return new Set(); }
}

/**
 * Remove every saved place of one list (trip id or 'global'). The saves of other lists stay, also one that still
 * waits to be sent. A storage failure reaches the caller, who can roll back and say so.
 */
export async function clearAllSaved(listId = 'global'): Promise<void> {
  const inList = (b: BookmarkedPlace) => (b.listId ?? 'global') === listId;
  const key = await resolveKey(), owner = knownOwner();
  const removed = key === null ? [] : await withWriteLock(async () => {
    const all = JSON.parse((await _storage.getItem(key)) ?? '[]') as BookmarkedPlace[];
    const gone = all.filter(inList), rest = all.filter((b) => !inList(b));
    for (const place of gone) await remember(owner, place, false);
    if (rest.length) await _storage.setItem(key, JSON.stringify(rest));
    else await _storage.removeItem(key);
    badgeReads.delete(key);
    return gone;
  });
  const filterKey = await resolveCategoryStorageKey(_storage, listId);
  if (filterKey !== null) await _storage.removeItem(filterKey);
  // Also drop the legacy unscoped global filter key so it never lingers
  // once every account has migrated away from it.
  if (listId === 'global' && filterKey !== GLOBAL_FILTER_KEY) {
    await _storage.removeItem(GLOBAL_FILTER_KEY).catch(() => {});
  }

  // The server is told place by place: its DELETE /wishlist without one clears every list.
  if (owner) await retryPendingPlaces(owner).catch(() => {}); // What gets no answer goes with the next read.
  else for (const { id } of removed) if (!(await deleteFromWishlist(`/${encodeURIComponent(id)}?list=${encodeURIComponent(listId)}`))) break;
}

/**
 * Remove a saved place from one specific list (trip id or 'global').
 *
 * Reads and writes directly — bypassing the silent-catch helpers — so that any
 * AsyncStorage failure propagates to the caller.  The caller can then roll back
 * optimistic UI state and show an error to the user.
 *
 * Unlike toggleSave (which swallows write errors) and removeSaved (which removes
 * the place from every list it appears in), this function is both error-throwing
 * and list-scoped: it removes only the (id, listId) pair and leaves all other
 * (id, otherList) entries intact.
 */
export async function removeSavedFromList(id: string, listId: string): Promise<void> {
  const scope = currentDiscoveryScope();
  const key = await resolveKey();
  if (key === null) {
    // Matches this function's existing "propagate failures to the caller"
    // contract (see doc comment above) rather than the silent-catch used by
    // readAll/writeAll — an optimistic-UI caller must know the write did not
    // happen so it can roll back.
    throw new Error('Cannot remove saved place: account-scoped storage is enabled but no account is signed in.');
  }
  const raw = await _storage.getItem(key);
  const all: BookmarkedPlace[] = raw ? (JSON.parse(raw) as BookmarkedPlace[]) : [];
  const removed = all.find(b=>b.id === id && (b.listId ?? 'global') === listId);
  if (removed) await withWriteLock(()=>remember(knownOwner(),removed,false));
  const remaining = all.filter(
    (b) => !(b.id === id && (b.listId ?? 'global') === listId),
  );
  await _storage.setItem(key, JSON.stringify(remaining));
  badgeReads.delete(key);

  if (removed && isCurrentDiscoveryScope(scope)) {
    await expireRemovedFilter(listId, removed, remaining.filter(b => (b.listId ?? 'global') === listId));
  }

  await deleteFromWishlist(`/${encodeURIComponent(id)}?list=${encodeURIComponent(listId)}`);
}

export async function removeSaved(id: string): Promise<void> {
  // Read and write directly — bypassing the silent-catch helpers — so that
  // any AsyncStorage failure propagates to the caller. The saved.tsx
  // handleRemove relies on a rejected promise to trigger its optimistic
  // rollback and error toast.
  const key = await resolveKey();
  if (key === null) {
    throw new Error('Cannot remove saved place: account-scoped storage is enabled but no account is signed in.');
  }
  const raw = await _storage.getItem(key);
  const all: BookmarkedPlace[] = raw ? (JSON.parse(raw) as BookmarkedPlace[]) : [];
  for (const place of all.filter(b=>b.id===id)) await withWriteLock(()=>remember(knownOwner(),place,false));
  const remaining = all.filter((b) => b.id !== id);
  await _storage.setItem(key, JSON.stringify(remaining));
  badgeReads.delete(key);

  // When the last place is removed, the category-filter key for the global
  // bookmark list becomes stale. Clear it as a fire-and-forget cleanup so
  // keys don't accumulate across place-by-place removals.
  if (remaining.length === 0) {
    resolveCategoryStorageKey(_storage, 'global')
      .then((filterKey) => { if (filterKey) return _storage.removeItem(filterKey); })
      .catch(() => {});
  }

  await deleteFromWishlist(`/${encodeURIComponent(id)}`);
}

// ── WP-10 (census-trips §77, decision WP10-D1): local-only access for the
// trip saved-places merge in src/features/trips/savedPlaces/. listSaved()
// replaces the device list with /api/wishlist's when that read succeeds, so a
// trip save that has not reached the server yet must be read — and, while it
// is pending, kept — without going through it.

/** This device's saves for one list, never the server's. A failed read is []: nothing is pushed or dropped on it. */
export async function listLocalSaved(listId: string): Promise<BookmarkedPlace[]> {
  const all = await readAll();
  return all.filter((b) => (b.listId ?? 'global') === listId);
}

/** Add a device copy of `place` to `listId` if it is not already there. Local only; never removes. */
export function ensureSavedInList(place: BookmarkedPlace, listId: string): Promise<void> {
  return withWriteLock(async () => {
    const all = await readAll();
    if (all.some((b) => b.id === place.id && (b.listId ?? 'global') === listId)) return;
    all.unshift({ ...place, listId, savedAt: place.savedAt || Date.now() });
    await writeAll(all);
  });
}

type PendingListener = (owner: string, changes: readonly PendingPlaceChange[]) => void;
const pendingListeners = new Set<PendingListener>();

/** Hear what this device still has to tell the server, each time that changes. Returns an unsubscribe. */
export function onPendingPlaceChanges(listener: PendingListener): () => void {
  pendingListeners.add(listener);
  return () => { pendingListeners.delete(listener); };
}
