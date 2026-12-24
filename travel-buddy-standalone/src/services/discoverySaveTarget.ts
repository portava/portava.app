import type { DiscoveryPlace } from './discovery.ts';
import { getSavedListIds, toggleSave } from './discoveryBookmarks.ts';

// Discovery IDs belong to the global place list. Collections require UUIDs.
export function discoveryTarget(place: DiscoveryPlace) {
  return /^(?:node|way|relation|db)\//.test(place.id);
}
export async function readGlobal(place: DiscoveryPlace) {
  return {ok:true, saved:(await getSavedListIds(place.id)).has('global')};
}
export async function writeGlobal(place: DiscoveryPlace, desired: boolean) {
  const {id,name,category,type,address,lat,lng} = place;
  if ((await readGlobal(place)).saved === desired) return desired;
  const result = await toggleSave({id,name,category,type,address,lat,lng,savedAt:Date.now()});
  if (!result.synced) throw new Error('Bookmark pending sync');
  return result.added;
}
