/**
 * TRIP-F25 — a trip's saved places, synced to the trip (WP-10).
 *
 * Before this file the trip wishlist lived only on the device
 * (services/discoveryBookmarks.ts, AsyncStorage, `listId` = trip id) and in
 * the viewer's own /api/wishlist; GET/POST/DELETE /api/trips/:id/saved-places
 * had no caller, so a crew never saw each other's saves. The trip's list is
 * `trip_saved_places`: one row per (trip, member, place), a SET (census-trips
 * TR350, TR347: SAVE_IDEA / UNSAVE_IDEA are §18.3 set operations, not kernel
 * commands — the route is the architecture's write path for this table).
 *
 * THE MERGE RULE (decision WP10-D1, census-trips §77)
 * ==================================================
 * A device-only save is PENDING until the server acknowledges it — a 201
 * (created) or a 409 (this member already saved this place) — or until the
 * server list already carries it under THIS member. Then:
 *
 *   1. Pending saves are pushed on every sync, union only. The first sync of
 *      a trip therefore pushes every save the device holds for it, and a push
 *      that fails leaves the save pending, shown and counted, for the next
 *      sync. Nothing on the device is deleted by a first sync. No save is lost.
 *   2. Once acknowledged, the server is authoritative for that place: if it is
 *      later absent from the member's rows (removed on another device, or by
 *      the owner), the device copy is dropped rather than pushed back.
 *   3. Only the member's OWN rows acknowledge. A crewmate saving the same
 *      place does not, so their later removal cannot take this member's save
 *      with it.
 *   4. An unreadable server list decides nothing: no push, no drop.
 *   5. What this member removes is not pushed while the removal runs, nor from a
 *      device list that was read before its end: that list still has the place.
 *      Its acknowledgement is forgotten last. Until the device's copy is gone,
 *      a removal that stops halfway is finished by rule 2.
 *
 * ONE PLACE, SEVERAL IDS. Older apps stored a community place under another id
 * (lib/tripPlaceId.ts). The rules above work on the stored ids, which stay as
 * they are; the list SHOWN has one line per place. A member's removal deletes
 * every row that is theirs for the place, and a crewmate's row stays.
 *
 * The acknowledged set is kept per account per trip on the device
 * (`@travel_buddy/trip_saved_places_acked_v1:<account>:<trip>`). Losing it (a
 * reinstall) only returns saves to rule 1 — pushed again, answered 409,
 * acknowledged — so it can cost a request, never a save.
 */
import { isConfigured, apiBase, bearerToken } from '../shared/auth.ts';
import { readTripJson, sendTripWrite, type ApiWrite } from '../shared/tripApi.ts';
import type { BookmarkedPlace } from '../../../services/discoveryBookmarks.ts';
import { groupByTripPlace, tripPlaceIds } from '../../../lib/tripPlaceId.ts';
import { answerWithin, CHANGE_ANSWER_MS, READ_ANSWER_MS } from '../../../lib/answerWithin.ts'; import { tr } from '../../../i18n/index.ts';

export interface ServerSavedPlace {
  id: string; place_id: string | null; place_name: string; place_type: string | null;
  lat: number | null; lng: number | null; notes: string | null; user_id: string; saved_at: string;
}

export interface TripSavedPlace extends BookmarkedPlace {
  /** The trip_saved_places row id; null while the save is pending on this device. */
  entryId: string | null;
  /** Who saved it (user id); null when unknown. */
  savedBy: string | null;
  /** True when it is this member's save. */
  mine: boolean;
  /** True when it exists only on this device so far. */
  pending: boolean;
  /** Every row that is this member's for the place, `entryId` among them. */
  ownEntryIds?: string[];
  /** The ids this member holds the place under, when it is their save. */
  heldIds?: string[];
  /** The crewmates' saves of the place that this line stands for as well. */
  crewSaves?: TripSavedPlace[];
}

/** True for a crewmate's save: removing it deletes what somebody else saved. */
export function isCrewSave(place: BookmarkedPlace): boolean {
  return (place as TripSavedPlace).mine === false;
}

/** The ids to drop from the device when this line is removed. None for a crewmate's save: a copy here would be this member's own. */
export function heldIds(place: BookmarkedPlace): string[] {
  const held = (place as TripSavedPlace).heldIds;
  return held?.length ? held : isCrewSave(place) ? [] : [place.id];
}

/** Every id the place of this line has, to tell that two lines are the same place. */
export function idsOfPlace(place: BookmarkedPlace): string[] {
  const saves: BookmarkedPlace[] = [place, ...((place as TripSavedPlace).crewSaves ?? [])];
  return saves.flatMap((s) => [...heldIds(s), ...tripPlaceIds(s.id)]);
}

/** What the trip still holds for the place once this line is removed: a crewmate's save, or nothing. */
export function savesLeftAfterRemoval(place: BookmarkedPlace): TripSavedPlace[] {
  const [next, ...rest] = (place as TripSavedPlace).crewSaves ?? [];
  return next ? [{ ...next, crewSaves: rest }] : [];
}

/** One line for all saves of one place: the member's own row, then their pending save, then a crewmate's. */
function oneLine(saves: TripSavedPlace[]): TripSavedPlace {
  const own = saves.filter((s) => s.mine).sort((a, b) => Number(a.pending) - Number(b.pending));
  const crew = saves.filter((s) => !s.mine);
  return {
    ...(own[0] ?? crew[0]!),
    ownEntryIds: own.flatMap((s) => (s.entryId ? [s.entryId] : [])),
    heldIds: [...new Set(own.map((s) => s.id))],
    crewSaves: own.length ? crew : crew.slice(1),
  };
}

export type TripSavesSync =
  | { state: 'ok'; places: TripSavedPlace[]; pending: number }
  | { state: 'off' }
  | { state: 'unavailable'; detail: string };

interface Deps {
  accountId(): Promise<string | null>;
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  /** Drop the device copy of a save for this trip. */
  removeLocal(placeId: string, tripId: string): Promise<void>;
  /** Make sure the device holds a copy (a pending save, or a rolled-back unsave). Adds only; never toggles. */
  ensureLocal(place: BookmarkedPlace, tripId: string): Promise<void>;
}
let _testDeps: Deps | null = null;
/** Test seam; null restores the real account, storage and bookmark store. */
export function _setTestDeps(d: Deps | null): void { _testDeps = d; removals.clear(); deletedRows.clear(); }

async function deps(): Promise<Deps> {
  if (_testDeps) return _testDeps;
  const [{ getCurrentAccountId }, s, bm] = await Promise.all([
    import('../../../services/accountId.ts'),
    import('@react-native-async-storage/async-storage'),
    import('../../../services/discoveryBookmarks.ts'),
  ]);
  const storage = s.default;
  return {
    accountId: getCurrentAccountId,
    getItem: (k) => storage.getItem(k),
    setItem: (k, v) => storage.setItem(k, v),
    removeLocal: (id, tripId) => bm.removeSavedFromList(id, tripId),
    ensureLocal: (p, tripId) => bm.ensureSavedInList(p, tripId),
  };
}

const ackKey = (account: string, tripId: string) => `@travel_buddy/trip_saved_places_acked_v1:${account}:${tripId}`;

async function readAcked(d: Deps, key: string): Promise<Set<string>> {
  try {
    const raw = await d.getItem(key);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x: unknown): x is string => typeof x === 'string') : []);
  } catch { return new Set(); }
}
/** Applies a change to what is stored now: a sync and a removal can run at the same time. */
async function changeAcked(d: Deps, key: string, add: readonly string[], drop: readonly string[]): Promise<void> {
  if (add.length + drop.length === 0) return;
  const acked = await readAcked(d, key);
  for (const id of drop) acked.delete(id);
  for (const id of add) acked.add(id);
  try { await d.setItem(key, JSON.stringify([...acked])); } catch { /* next sync re-derives it from 409s */ }
}

/** Signed in, configured, and whose account? null = off. */
async function context(): Promise<{ d: Deps; account: string } | null> {
  if (!isConfigured() || !apiBase()) return null;
  if (!(await bearerToken())) return null;
  const d = await deps();
  const account = await d.accountId();
  return account ? { d, account } : null;
}

/** This member's removals by trip and place id: without an end while one runs, then in the order in which they ended. */
const removals = new Map<string, number>();
let lastEnded = 0;
/** The trip's rows that were deleted from here. A list that was read before still holds them. */
const deletedRows = new Set<string>();

/** Where the removals stand. Ask it BEFORE the device's list is read. */
export const removalsSoFar = (): number => lastEnded;

/** What became of this member's removal of a place since then. */
export function removalSince(readAt: number, tripId: string, placeId: string): 'running' | 'ended' | null {
  const end = removals.get(`${tripId}:${placeId}`) ?? 0;
  return end === Infinity ? 'running' : end > readAt ? 'ended' : null;
}

/** This member's saves of these places are being removed. Call what it returns when that is over: `done` when they are gone, the device's copies included. */
export function beginRemoval(tripId: string, placeIds: readonly string[]): (done: boolean) => void {
  const keys = placeIds.map((id) => `${tripId}:${id}`);
  for (const key of keys) removals.set(key, Infinity);
  return (done) => {
    if (done) lastEnded += 1;
    for (const key of keys) if (done) removals.set(key, lastEnded); else removals.delete(key);
  };
}

/** The rows that a removal of this line deletes: all of this member's for the place, or the crewmate's shown. */
function rowsOf(place: BookmarkedPlace): string[] {
  const { ownEntryIds, entryId } = place as Partial<TripSavedPlace>;
  return ownEntryIds?.length ? ownEntryIds : entryId ? [entryId] : [];
}

/** Whether they are all deleted. A list that was read before still has the line. */
export function isDeleted(place: BookmarkedPlace): boolean {
  const rows = rowsOf(place);
  return rows.length > 0 && rows.every((id) => deletedRows.has(id));
}

/** A request that nobody answers. Without an end to the wait, its place could not be changed again. */
const NO_ANSWER = { state: 'unavailable', detail: tr('itinerary.noAnswer') } as const;

function readServer(tripId: string) {
  return answerWithin(READ_ANSWER_MS, () => readTripJson<{ savedPlaces: ServerSavedPlace[] }>(
    `/api/trips/${tripId}/saved-places`,
    (b) => Array.isArray(b?.savedPlaces) && b.savedPlaces.every((r: any) => r && typeof r.id === 'string' && typeof r.user_id === 'string'),
  ), NO_ANSWER);
}

function pushBody(p: BookmarkedPlace) {
  return {
    placeId: p.id,
    placeName: p.name,
    ...(p.category ? { placeType: p.category } : {}),
    lat: typeof p.lat === 'number' ? p.lat : null,
    lng: typeof p.lng === 'number' ? p.lng : null,
  };
}

/** 201 or 409 acknowledges; anything else leaves the save pending. */
async function push(tripId: string, p: BookmarkedPlace): Promise<ServerSavedPlace | 'acked' | null> {
  const w = await answerWithin(CHANGE_ANSWER_MS, (signal) => sendTripWrite<ServerSavedPlace>('POST', `/api/trips/${tripId}/saved-places`, pushBody(p), { signal }), NO_ANSWER);
  if (w.state === 'done') return w.data && typeof w.data.id === 'string' ? w.data : 'acked';
  if (w.state === 'refused' && w.status === 409) return 'acked';
  return null;
}

function fromServer(r: ServerSavedPlace, tripId: string, account: string): TripSavedPlace {
  return {
    id: r.place_id ?? `entry:${r.id}`,
    name: r.place_name,
    category: r.place_type ?? 'other',
    type: null,
    address: null,
    savedAt: Date.parse(r.saved_at) || 0,
    lat: r.lat,
    lng: r.lng,
    listId: tripId,
    entryId: r.id,
    savedBy: r.user_id,
    mine: r.user_id === account,
    pending: false,
  };
}

/**
 * Read the trip's list, apply the merge rule to this device's saves for the
 * trip, and return what to show: the crew's saves (one per place, the
 * member's own row preferred) plus anything still pending here. `readAt` is what
 * removalsSoFar() said before this device's saves were read.
 */
export async function syncTripSavedPlaces(tripId: string, localForTrip: readonly BookmarkedPlace[], readAt = removalsSoFar()): Promise<TripSavesSync> {
  const ctx = await context();
  if (!ctx) return { state: 'off' };
  const { d, account } = ctx;
  const read = await readServer(tripId);
  if (read.state === 'off') return { state: 'off' };
  if (read.state === 'unavailable') return { state: 'unavailable', detail: read.detail };
  const rows = read.data.savedPlaces.filter((r) => !deletedRows.has(r.id));

  const key = ackKey(account, tripId);
  const acked = await readAcked(d, key);
  const before = new Set(acked);
  const mine = new Set(rows.filter((r) => r.user_id === account && r.place_id).map((r) => r.place_id as string));
  const pending: BookmarkedPlace[] = [];
  const myGems = new Set<string>();

  for (const p of localForTrip) {
    if ((p.listId ?? tripId) !== tripId) continue;
    if (p.type === 'hidden_gem' && p.listId === tripId) myGems.add(p.id);
    if (mine.has(p.id)) { acked.add(p.id); continue; }              // rule 3: only my rows acknowledge
    if (acked.has(p.id)) {                                          // rule 2: removed on the server
      acked.delete(p.id);
      try { await d.removeLocal(p.id, tripId); } catch { /* dropped next time */ }
      continue;
    }
    if (removalSince(readAt, tripId, p.id)) continue;               // rule 5
    const pushed = await push(tripId, p);                           // rule 1: union
    // Rule 5, for a place that was removed while it was being sent: the new row goes too. When it cannot, it is shown.
    if (removalSince(readAt, tripId, p.id)
      && (pushed === null || pushed === 'acked' || (await deleteEntries(tripId, [pushed.id])).state === 'done')) continue;
    if (pushed === null) {
      // Kept on the device until acknowledged, whatever else rewrote the device list meanwhile.
      pending.push(p);
      try { await d.ensureLocal(p, tripId); } catch { /* still in `pending` for this read */ }
      continue;
    }
    acked.add(p.id);
    if (pushed !== 'acked') rows.push(pushed);
  }
  // Every row of mine is acknowledged, wherever it was saved from.
  for (const id of mine) acked.add(id);
  await changeAcked(d, key, [...acked].filter((id) => !before.has(id)), [...before].filter((id) => !acked.has(id)));

  const saves = rows.map((r): TripSavedPlace => {
    const t = fromServer(r, tripId, account);
    // The shared row stores category in place_type. Keep the local page
    // kind only for my own matching save, never a crewmate's row.
    if (t.mine && r.place_id && myGems.has(r.place_id)) t.type = 'hidden_gem';
    return t;
  });
  for (const p of pending) saves.push({ ...p, listId: tripId, entryId: null, savedBy: account, mine: true, pending: true });
  const places = groupByTripPlace(saves).map(oneLine).sort((a, b) => b.savedAt - a.savedAt);
  return { state: 'ok', places, pending: pending.length };
}

/**
 * DELETE these rows and answer `done` only when none of them is left. A row that
 * is already gone (`not_found`) counts as deleted, so that a removal which stopped
 * halfway can be finished.
 */
async function deleteEntries(tripId: string, entryIds: readonly string[]): Promise<ApiWrite<null>> {
  for (const entryId of entryIds) {
    const w = await answerWithin(CHANGE_ANSWER_MS, (signal) => sendTripWrite<null>('DELETE', `/api/trips/${tripId}/saved-places/${entryId}`, undefined, { signal }), NO_ANSWER);
    if (w.state !== 'done' && !(w.state === 'refused' && w.reason === 'not_found')) return w;
    deletedRows.add(entryId);
  }
  return { state: 'done', data: null, status: 204 };
}

/**
 * Remove a save from the trip: DELETE every row that is this member's for the
 * place, or as the owner the crewmate's row shown; a pending one exists only
 * here. The acknowledgements stay until forgetRemoved(), so that after a removal
 * in part the next sync drops the device copy of a deleted row (rule 2) and does
 * not push it back.
 */
export function removeTripSavedPlace(tripId: string, place: TripSavedPlace): Promise<ApiWrite<null>> {
  return deleteEntries(tripId, rowsOf(place));
}

/** The last step of a removal, once the device's copies are gone: a later save that stays pending must not read as removed elsewhere (rule 2). */
export async function forgetRemoved(tripId: string, places: readonly BookmarkedPlace[]): Promise<void> {
  const ids = places.filter((p) => rowsOf(p).length > 0).flatMap(heldIds);
  const ctx = ids.length > 0 ? await context() : null;
  if (ctx) await changeAcked(ctx.d, ackKey(ctx.account, tripId), [], ids);
}

export type ToggleSync = { state: 'synced' } | { state: 'pending' } | { state: 'off' } | { state: 'failed'; detail: string };

/**
 * The picker's toggle, after it changed the device copy: carry the change to
 * the trip. A save that cannot be pushed stays pending (rule 1). An unsave
 * the server did not take is rolled back on the device, so the picker never
 * shows removed what the crew still sees.
 */
export async function applyTripSaveToggle(tripId: string, place: BookmarkedPlace, added: boolean): Promise<ToggleSync> {
  const ctx = await context();
  if (!ctx) return { state: 'off' };
  const key = ackKey(ctx.account, tripId), ids = tripPlaceIds(place.id);
  if (added) {
    for (const id of ids) removals.delete(`${tripId}:${id}`); // It was removed before, and is wanted again.
    const pushed = await push(tripId, place);
    // While it waits it has no acknowledgement, not even one from an earlier save (rule 2).
    await changeAcked(ctx.d, key, pushed ? [place.id] : [], pushed ? [] : [place.id]);
    return { state: pushed ? 'synced' : 'pending' };
  }
  const end = beginRemoval(tripId, ids);
  let result: ToggleSync | null = null;
  try { return result = await unsave(ctx, tripId, place, ids); } finally { end(result?.state === 'synced'); }
}

async function unsave(ctx: { d: Deps; account: string }, tripId: string, place: BookmarkedPlace, ids: string[]): Promise<ToggleSync> {
  const rollback = async (detail: string): Promise<ToggleSync> => {
    try { await ctx.d.ensureLocal(place, tripId); } catch { /* the next sync restores it from the server */ }
    return { state: 'failed', detail };
  };
  const read = await readServer(tripId);
  if (read.state !== 'ok') return rollback(read.state === 'unavailable' ? read.detail : tr('itinerary.notSignedIn'));
  const own = read.data.savedPlaces.filter((r) => r.user_id === ctx.account && r.place_id !== null && ids.includes(r.place_id));
  const w = await deleteEntries(tripId, own.map((r) => r.id));
  if (w.state !== 'done') return rollback(w.detail);
  // Forgotten under every id: a later save that stays pending must not read as removed elsewhere (rule 2).
  await changeAcked(ctx.d, ackKey(ctx.account, tripId), [], ids);
  return { state: 'synced' };
}
