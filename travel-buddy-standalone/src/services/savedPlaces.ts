import AsyncStorage from '@react-native-async-storage/async-storage';
import { captureMessagingOwnerRequest } from './messagingOwnerRequest.ts';
import { currentDiscoveryScope, isCurrentDiscoveryScope } from './discoveryViewerScope.ts';
import { fetchOwnedApi } from './ownedApiRequest.ts';
import { pendingPlaceChanges, reconcileSavedPlaceRead, retryPendingPlaces, toggleSave, type PendingPlaceChange } from './discoveryBookmarks.ts';
import { unsaveItem } from './collections.ts';
import { bookmarkPlaceId, isMapPlaceId, tripPlaceIds } from '../lib/tripPlaceId.ts'; import { tr } from '../i18n/index.ts';

export type SavedPlaceSource = 'wishlist' | 'community' | 'collections';
export interface SavedPlaceSummary {
  savedPlaceKind?: 'place' | 'hidden_gem';
  key: string; placeId: string; collectionEntityId: string | null; title: string; city: string | null; country: string | null;
  latitude: number | null; longitude: number | null; savedAt: string | null; sources: SavedPlaceSource[]; listIds: string[]; collectionIds: string[]; pending: boolean;
}
export interface SavedPlaceRead {
  state: 'ready' | 'partial' | 'offline' | 'unavailable';
  places: SavedPlaceSummary[];
  unavailableSources: SavedPlaceSource[];
}

const sources: SavedPlaceSource[] = ['wishlist','community','collections'];
const unavailable = (): SavedPlaceRead => ({state:'unavailable',places:[],unavailableSources:[...sources]});
const cacheKey = (id:string) => `portava_saved_place_library_v1:${id}`;

function validPlace(value: any): value is SavedPlaceSummary {
  return value && typeof value.key==='string' && typeof value.placeId==='string' && typeof value.title==='string'
    && Array.isArray(value.sources) && value.sources.every((s:SavedPlaceSource)=>sources.includes(s))
    && Array.isArray(value.collectionIds) && Array.isArray(value.listIds);
}

export function mergePendingPlaces(places: SavedPlaceSummary[], changes: PendingPlaceChange[]): SavedPlaceSummary[] {
  const merged = places.map(row => ({...row,listIds:[...row.listIds],sources:[...row.sources]}));
  for (const change of changes) {
    const place=change.place;
    const listId=place.listId ?? 'global';
    let row=merged.find(r=>r.placeId===place.id || r.key===place.id);
    if (!row && !change.add) continue;
    if (!row) {
      row={key:place.id,placeId:place.id,collectionEntityId:null,
        ...(place.type === 'hidden_gem' ? { savedPlaceKind: 'hidden_gem' as const } : {}), title:place.name,city:null,country:null,latitude:place.lat ?? null,longitude:place.lng ?? null,
        savedAt:new Date(place.savedAt).toISOString(),sources:[],listIds:[],collectionIds:[],pending:true};
      merged.push(row);
    }
    row.pending=!change.sent;
    if (change.add) {
      if (!row.sources.includes('wishlist')) row.sources.push('wishlist');
      if (!row.listIds.includes(listId)) row.listIds.push(listId);
    } else {
      row.listIds=row.listIds.filter(id=>id!==listId);
      // The server also records a map place as a community save, and takes that back with its last list.
      if (!row.listIds.length) row.sources=row.sources.filter(s=>s!=='wishlist' && !(s==='community' && isMapPlaceId(place.id)));
    }
  }
  return merged.filter(row=>row.sources.length).sort((a,b)=>(b.savedAt??'').localeCompare(a.savedAt??'') || a.key.localeCompare(b.key));
}

export async function loadSavedPlaces(): Promise<SavedPlaceRead> {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return unavailable();
  const key = cacheKey(owner.ownerId);
  const scope = currentDiscoveryScope();
  const stillCurrent = () => owner.isCurrent();
  let receivedResponse = false;
  try {
    await retryPendingPlaces(owner.ownerId).catch(()=>{});
    const observed = await pendingPlaceChanges(owner.ownerId);
    const response = await fetchOwnedApi('/api/users/me/saved-places',{owner});
    receivedResponse = true;
    // An access refusal is authoritative; cached private rows must not replace it.
    if (response.status === 401 || response.status === 403) return unavailable();
    if (!response.ok) throw new Error(tr('discovery.savedPlacesServiceUnavailable'));
    const body = await response.json();
    if (!stillCurrent()) return unavailable();
    if (!['ready','partial'].includes(body?.state) || !Array.isArray(body.places) || !body.places.every(validPlace) || !Array.isArray(body.unavailableSources)) throw new Error(tr('discovery.invalidSavedPlacesResponse'));
    const changes = body.unavailableSources.includes('wishlist') ? await pendingPlaceChanges(owner.ownerId)
      : await reconcileSavedPlaceRead(owner.ownerId,observed,body.places);
    if (!stillCurrent()) return unavailable();
    // An acknowledged write missing from a current read can be held by moderation.
    const places = mergePendingPlaces(body.places,changes.filter(c=>!c.sent || body.places.some((p:SavedPlaceSummary)=>p.placeId===c.place.id)));
    await AsyncStorage.setItem(key,JSON.stringify(body.places)).catch(()=>{});
    return stillCurrent() ? {state:body.state,places,unavailableSources:body.unavailableSources} : unavailable();
  } catch (error) {
    const scopeMatches = () => {
      const current = captureMessagingOwnerRequest();
      return isCurrentDiscoveryScope(scope) && current?.isCurrent() && current.ownerId === owner.ownerId && current.sessionId === owner.sessionId;
    };
    if (!scopeMatches()) return unavailable();
    const cached=await AsyncStorage.getItem(key).catch(()=>null);
    const changes=await pendingPlaceChanges(owner.ownerId).catch(()=>[]);
    if (!scopeMatches() || (!cached && !changes.length)) return unavailable();
    try {
      const rows = cached ? JSON.parse(cached) : [];
      if (!Array.isArray(rows) || !rows.every(validPlace)) return unavailable();
      // A responding server (including HTML from an older deployment) is not
      // evidence that the phone is offline. Retain local saves without saying so.
      const state = !receivedResponse && error instanceof TypeError ? 'offline' : 'unavailable';
      return {state,places:mergePendingPlaces(rows,changes),unavailableSources:[...sources]};
    } catch { return unavailable(); }
  }
}

/** A routing hint only. The destination still checks current visibility. */
export async function lookupSavedPlaceKind(targetId: string, signal: AbortSignal): Promise<'place' | 'hidden_gem' | 'ambiguous'> {
  const res = await fetchOwnedApi('/api/wishlist?reminderTarget=' + encodeURIComponent(targetId), { signal });
  if (!res.ok) throw new Error(tr('discovery.couldNotCheckSavedPlace'));
  const data = await res.json();
  if (data?.targetId === targetId) {
    if (data.kind === null || data.kind === 'place') return 'place';
    if (data.kind === 'hidden_gem' || data.kind === 'ambiguous') return data.kind;
  }
  // Older servers ignore the filter. Keep the original place link when
  // there is no saved entry. Never use their title or coordinates.
  if (Array.isArray(data?.places)) {
    const matches = data.places.filter((p: { id?: unknown }) => p?.id === targetId);
    const gems = matches.filter((p: { type?: unknown }) => p.type === 'hidden_gem').length;
    return !gems ? 'place' : gems === matches.length ? 'hidden_gem' : 'ambiguous';
  }
  throw new Error(tr('discovery.couldNotCheckSavedPlace'));
}

export async function fileSavedPlace(placeId: string, collectionId: string): Promise<{ok:boolean}> {
  const owner=captureMessagingOwnerRequest();
  if (!owner) return {ok:false};
  try {
    const res=await fetchOwnedApi('/api/users/me/saved-places/collection',{owner,method:'PUT',body:{placeId,collectionId}});
    const result=await res.json();
    return {ok:owner.isCurrent() && res.ok && result?.ok===true && result.collectionId===collectionId};
  } catch { return {ok:false}; }
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** What stays of a saved place without its bookmark and its collections, such as the trips that hold it. Null: nothing. */
function withoutBookmark(place: SavedPlaceSummary): SavedPlaceSummary | null {
  const listIds = place.listIds.filter(id => id !== 'global');
  const kept = place.sources.filter(source => source === 'wishlist' ? listIds.length > 0
    : source === 'community' && (listIds.length > 0 || !isMapPlaceId(place.placeId)));
  return kept.length ? { ...place, listIds, sources: kept, collectionIds: [] } : null;
}

/** Is there a bookmark or a collection to take the place out of, after which the list no longer shows it, or only for its trips? */
export function canRemoveSavedPlace(place: SavedPlaceSummary): boolean {
  if (!place.collectionIds.length && !place.listIds.includes('global')) return false;
  const left = withoutBookmark(place);
  return !left || left.listIds.length > 0;
}

export function afterRemoval(places: SavedPlaceSummary[], removed: SavedPlaceSummary): SavedPlaceSummary[] {
  return places.flatMap(row => row.key === removed.key ? withoutBookmark(row) ?? [] : [row]);
}

/** Takes a place out of the general list and of every collection; trips keep it. The general list also takes it offline, and sends it later. */
export async function removeSavedPlace(place: SavedPlaceSummary): Promise<{ok:boolean}> {
  const owner = captureMessagingOwnerRequest();
  if (!owner) return {ok:false};
  try {
    const bare = bookmarkPlaceId(place.placeId);
    // Collections first: as long as they do not answer, nothing is removed yet. They hold the place under the
    // registry's id, which the summary names when there is one, or under its own.
    if (place.collectionIds.length) for (const id of new Set([place.collectionEntityId, bare])) {
      if (id && uuid.test(id) && !(await unsaveItem('place', id))) return {ok:false};
    }
    if (place.listIds.includes('global')) {
      // A community place can stand in the list under each form of its id; the summary names one.
      for (const id of new Set([place.placeId, ...(uuid.test(bare) ? tripPlaceIds(`db/${bare}`) : [])])) await toggleSave({
        id,name:place.title,category:'places',type:null,address:null,savedAt:Date.now(),lat:place.latitude,lng:place.longitude,
      }, 'global', false);
    }
    // The copy for a phone without a connection must not bring it back.
    const key = cacheKey(owner.ownerId);
    await AsyncStorage.getItem(key).then(copy=>copy ? AsyncStorage.setItem(key,JSON.stringify(afterRemoval(JSON.parse(copy),place))) : undefined).catch(()=>{});
    return {ok:owner.isCurrent()};
  } catch { return {ok:false}; }
}
