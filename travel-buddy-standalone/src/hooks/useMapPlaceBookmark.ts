/**
 * The bookmark of a place that only the map data knows (`node/123`).
 *
 * Collections accept nothing but a uuid, so this bookmark stands in the general place list. The list is read once for
 * all cards that need it, and they share the answer: what is tapped on one shows on every other card, sheet and page
 * of the place. A change that has not reached the server yet counts as made, and is marked as waiting.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { isMapPlaceId } from '../lib/tripPlaceId.ts';
import type { DiscoveryPlace } from '../services/discovery.ts';
import { onPendingPlaceChanges, pendingPlaceChanges, retryPendingPlaces, toggleSave, type PendingPlaceChange } from '../services/discoveryBookmarks.ts';
import { onDiscoveryScopeChange } from '../services/discoveryViewerScope.ts';
import { captureMessagingOwnerRequest } from '../services/messagingOwnerRequest.ts';
import { currentAccountKey, onObservedLoginChange } from '../services/observedOwnerSnapshot.ts';
import { fetchOwnedApi } from '../services/ownedApiRequest.ts';

interface Bookmark {
  saved: boolean;
  /** Changed on this device, not yet confirmed by the server. */
  waiting: boolean;
  /** A tap is being carried out. */
  busy: boolean;
  /** The last tap changed nothing. */
  failed: boolean;
}

const NONE: Bookmark = { saved: false, waiting: false, busy: false, failed: false };
/** One answer serves the cards that come within this time, such as while scrolling. */
const FRESH_MS = 60_000;

let account = currentAccountKey();
/** Another account gets a new map. What was begun before still holds the former one, and shows nothing. */
let bookmarks = new Map<string, Bookmark>();
/** The read on its way: the places whose change was confirmed since it began, which its answer may not know. */
let reading: Set<string> | null = null;
let readAt = 0;
const cards = new Set<() => void>();

function set(id: string, change: Partial<Bookmark>): void {
  bookmarks.set(id, { ...(bookmarks.get(id) ?? NONE), ...change });
}

function tell(): void {
  for (const card of [...cards]) card();
}

/** What this device has yet to send comes before the list, whoever changed it: a card, a chat, the saved places. */
function notePending(owner: string, changes: readonly PendingPlaceChange[]): void {
  if (account !== `u:${owner}`) return;
  const pending = new Set<string>();
  for (const { place, add, sent } of changes) {
    if (sent || (place.listId ?? 'global') !== 'global') continue;
    pending.add(place.id);
    set(place.id, { saved: add, waiting: true, failed: false });
  }
  for (const [id, { waiting }] of bookmarks) {
    if (waiting && !pending.has(id)) { set(id, { waiting: false }); reading?.add(id); }
  }
  tell();
}

async function read(): Promise<void> {
  const owner = captureMessagingOwnerRequest();
  if (!owner || reading || Date.now() - readAt < FRESH_MS) return;
  const mine = reading = new Set<string>();
  try {
    onPendingPlaceChanges(notePending);
    notePending(owner.ownerId, await pendingPlaceChanges(owner.ownerId));
    await retryPendingPlaces(owner.ownerId).catch(() => {});
    const response = await fetchOwnedApi('/api/wishlist?list=global', { owner });
    const places: unknown = response.ok ? (await response.json())?.places : null;
    if (!Array.isArray(places)) return;
    const listed = new Set<string>(places.map(place => place?.id));
    for (const id of new Set([...bookmarks.keys(), ...listed])) {
      const now = bookmarks.get(id) ?? NONE;
      if (!now.busy && !now.waiting && !mine.has(id)) set(id, { saved: listed.has(id) });
    }
    readAt = Date.now();
    tell();
  } catch {
    // An unreadable list replaces nothing. The next card asks again.
  } finally {
    if (reading === mine) reading = null;
  }
}

/** True once the server has confirmed an addition. */
async function change(id: string, { name, category, type, address, lat, lng }: DiscoveryPlace, saved: boolean): Promise<boolean> {
  const mine = bookmarks, before = mine.get(id) ?? NONE;
  if (before.busy) return false;
  if (!captureMessagingOwnerRequest()) { set(id, { failed: true }); tell(); return false; }
  onPendingPlaceChanges(notePending);
  set(id, { saved, busy: true, failed: false });
  tell();
  try {
    const { synced } = await toggleSave({ id, name, category, type: type ?? null, address: address ?? null, savedAt: Date.now(), lat, lng }, 'global', saved);
    if (mine !== bookmarks) return false;
    if (!synced) readAt = 0; // the next card that comes sends it again
    set(id, { busy: false });
    tell();
    return saved && synced;
  } catch {
    if (mine !== bookmarks) return false;
    set(id, { saved: before.saved, busy: false, failed: true });
    tell();
    return false;
  }
}

/** Another account has another list. A block or a mute keeps the list. Either ends the read on its way, whose request is bound to both. */
function startOver(): void {
  const next = currentAccountKey();
  if (next !== account) { account = next; bookmarks = new Map(); }
  else for (const [id, { failed }] of bookmarks) if (failed) set(id, { failed: false });
  tell();
  reading = null; readAt = 0;
  if (cards.size) void read();
}
onDiscoveryScopeChange(startOver);
onObservedLoginChange(startOver);

const watch = (card: () => void) => { cards.add(card); return () => { cards.delete(card); }; };
const ignore = () => () => {};

/** Null for a place with a uuid and for a pick that is no place: their bookmark is not kept here. */
export function useMapPlaceBookmark(id: string | null) {
  const here = id !== null && isMapPlaceId(id);
  const snapshot = () => (here && bookmarks.get(id)) || NONE;
  const { saved, waiting, busy, failed } = useSyncExternalStore(here ? watch : ignore, snapshot, snapshot);
  useEffect(() => { if (here) void read(); }, [here, id]); // a sheet stays, and shows the next place
  return here ? { saved, busy, failed, waiting: waiting && !busy, toggle: (place: DiscoveryPlace) => change(id, place, !saved) } : null;
}
