/**
 * telegraphSuggestionCache — pure key-resolution/migration logic for
 * TelegraphSuggestionTray's per-thread suggestion cache, split out so it can
 * be unit-tested under node:test without loading 'react-native'
 * (TelegraphSuggestionTray.tsx statically imports it and cannot run under
 * node:test — same wall documented for other component files in
 * scripts/run-node-tests.mjs's KNOWN_BROKEN list).
 */
import { isAccountScopedStorageEnabled } from '../config/accountScopedStorageFlag.ts';
import { getCurrentAccountId } from './accountId.ts';

/** Minimal AsyncStorage-like surface needed here. */
export interface TelegraphCacheStorageLike {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export function telegraphCacheKey(threadId: string): string {
  return `telegraph_suggestions_${threadId}`;
}

/**
 * Per-account key, used only when isAccountScopedStorageEnabled() is true.
 * telegraphCacheKey() above stays the sole key while the flag is off.
 */
export function scopedTelegraphCacheKey(threadId: string, accountId: string): string {
  return `telegraph_suggestions_scoped_v1_${threadId}_${accountId}`;
}

const migratedThreadAccountPairs = new Set<string>();

/** Test seam — clear the migration-attempted cache between test cases. */
export function _resetMigratedThreadAccountPairs(): void {
  migratedThreadAccountPairs.clear();
}

/**
 * One-time migration: attribute the existing unscoped per-thread cache to
 * whichever account is currently signed in, then delete the legacy key.
 *
 * THIS IS A ONE-TIME BEST GUESS — the legacy cache has no account field, so
 * if two accounts both belong to this thread and previously used this
 * device, whichever one opens the thread first post-upgrade claims the
 * cached suggestions. There is no field anywhere to do better. The cache is
 * inert (just suggestion cards), so unlike reminders there's no OS side
 * effect to clean up.
 */
export async function migrateLegacyTelegraphCacheIfNeeded(
  storage: TelegraphCacheStorageLike,
  threadId: string,
  accountId: string,
): Promise<void> {
  const pairKey = `${threadId}::${accountId}`;
  if (migratedThreadAccountPairs.has(pairKey)) return;
  migratedThreadAccountPairs.add(pairKey);

  const scoped = scopedTelegraphCacheKey(threadId, accountId);
  const existingScoped = await storage.getItem(scoped);
  if (existingScoped !== null) return; // already migrated, or already has its own scoped data

  const legacyRaw = await storage.getItem(telegraphCacheKey(threadId));
  if (!legacyRaw) return; // nothing to migrate

  await storage.setItem(scoped, legacyRaw);
  await storage.removeItem(telegraphCacheKey(threadId));
}

/**
 * Resolves which key to read/write for this thread's cache.
 *  - Flag off: always the legacy per-thread key (unchanged behavior).
 *  - Flag on, account resolvable: the per-thread-per-account scoped key
 *    (running the one-time migration first if needed).
 *  - Flag on, no account resolvable: null — treat as cache-miss for reads,
 *    skip the write. Never fall back to the unscoped legacy key.
 */
export async function resolveTelegraphCacheKey(
  storage: TelegraphCacheStorageLike,
  threadId: string,
): Promise<string | null> {
  if (!isAccountScopedStorageEnabled()) return telegraphCacheKey(threadId);
  const accountId = await getCurrentAccountId();
  if (!accountId) return null;
  await migrateLegacyTelegraphCacheIfNeeded(storage, threadId, accountId);
  return scopedTelegraphCacheKey(threadId, accountId);
}

const TELEGRAPH_KEY_PREFIX = telegraphCacheKey('');
const SCOPED_KEY_PREFIX = scopedTelegraphCacheKey('', '').slice(0, -1);
export const TELEGRAPH_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const suggestionId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isLiveIdEntry(raw: string | null): boolean {
  try {
    const entry = raw ? JSON.parse(raw) : null;
    // A valid version and timestamp alone can also describe a record containing chat text.
    if (entry?.version !== 2 || Object.keys(entry).length !== 3 || !Number.isSafeInteger(entry.savedAt)) return false;
    const age = Date.now() - entry.savedAt;
    return age >= 0 && age < TELEGRAPH_CACHE_TTL_MS && Array.isArray(entry.ids)
      && entry.ids.every((id: unknown) => typeof id === 'string' && suggestionId.test(id));
  } catch { return false; }
}

/**
 * Erase entries for threads that may never be opened again. Opening a thread
 * only cleans that thread's keys, so the unowned legacy entries (which hold
 * suggestion text) would otherwise outlive an opt-out, a logout and restarts.
 *
 * Unowned entries always go. A scoped entry stays only while scoping is on, it
 * belongs to `accountId` and it is an unexpired ID-only record. `openThreadId`
 * is left to its own mounted tray, which may be writing it now. Scoped entries
 * are untouched once `isCurrent` fails: they may be the next account's.
 */
export async function sweepTelegraphCache(
  storage: TelegraphCacheStorageLike & { getAllKeys(): Promise<readonly string[]> },
  openThreadId: string,
  accountId: string | null,
  isCurrent: () => boolean,
): Promise<void> {
  const keys = (await storage.getAllKeys()).filter(key => key.startsWith(TELEGRAPH_KEY_PREFIX));
  const open = accountId ? scopedTelegraphCacheKey(openThreadId, accountId) : null;
  await Promise.all(keys.map(async key => {
    if (key.startsWith(SCOPED_KEY_PREFIX)) {
      if (!isCurrent() || key === open) return;
      const owned = isAccountScopedStorageEnabled() && accountId && key.endsWith(`_${accountId}`);
      if (owned && isLiveIdEntry(await storage.getItem(key))) return;
      if (!isCurrent()) return;
    }
    await storage.removeItem(key).catch(() => {});
  }));
}
