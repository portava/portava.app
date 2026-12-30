import { useEffect, useSyncExternalStore } from 'react';
import { currentDiscoveryScope, onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';
import { defaults, normalizePreferences, type Preferences } from './browserTools.ts';

// One serial queue prevents a delayed visit from resurrecting cleared data.
// A snapshot is published only after its secure write, and only to its owner.
const empty = defaults();
let viewer = '';
let snapshot = empty;
let queue = Promise.resolve();
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
function publish(owner: string, prefs: Preferences) {
  viewer = owner;
  snapshot = prefs;
  for (const fn of listeners) fn();
}
function ownerId() {
  const key = currentDiscoveryScope().viewer;
  return key?.startsWith('u:') ? key.slice(2) : '';
}
onDiscoveryScopeChange(() => { if (viewer !== ownerId()) publish('', empty); });
const read = () => viewer && viewer === ownerId() ? snapshot : empty;
export function trustedBrowserOrigin(origin: string) {
  return read().trusted.includes(origin);
}
export function useBrowserPreferences() {
  const owner = useSyncExternalStore(onDiscoveryScopeChange, ownerId, ownerId);
  const value = useSyncExternalStore(subscribe, read, read);
  useEffect(() => {
    if (owner && viewer !== owner) void updatePreferences(owner).catch(() => {});
  }, [owner]);
  return value;
}
export function updatePreferences(owner: string, edit?: (previous: Preferences) => Preferences) {
  const job = queue.then(async () => {
    if (!owner || owner !== ownerId() || !/^[A-Za-z0-9_-]+$/.test(owner)) throw Error('Sign in again.');
    const key = 'rumazi.browser.v1.' + owner;
    const store = require('expo-secure-store') as typeof import('expo-secure-store');
    const options = { keychainAccessible: store.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
    const raw = viewer === owner ? null : await store.getItemAsync(key, options);
    if (owner !== ownerId()) return;
    const current = normalizePreferences(viewer === owner ? snapshot : raw ? JSON.parse(raw) : {});
    const next = normalizePreferences(edit ? edit(current) : current);
    // Keep a single atomic, bounded record, even on older Keychain versions.
    while (JSON.stringify(next).length > 1900 && next.visits.length) next.visits.pop();
    if (JSON.stringify(next) !== (raw ?? JSON.stringify(viewer === owner ? snapshot : defaults()))) {
      await store.setItemAsync(key, JSON.stringify(next), options);
    }
    if (owner === ownerId()) publish(owner, next);
  });
  queue = job.catch(() => {});
  return job;
}
