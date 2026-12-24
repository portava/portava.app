import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi } from '../../../services/ownedApiRequest.ts';
import { apiBase } from './auth.ts';
import type { ApiRead } from './tripApi.ts'; import { tr } from '../../../i18n/index.ts';

// The detail screen mounts multiple readers of the same private projection.
// Only synchronous siblings may join. An edit, retry or later focus starts
// a new read even when an older request is still awaiting its response.
type PanelBody = ApiRead<unknown>;
const mounting = new Map<string, { owner: MessagingOwnerRequest; result: Promise<PanelBody> }>();

export async function readTripPanel(tripId: string, panel: 'structure' | 'map-projection'): Promise<PanelBody> {
  const owner = captureMessagingOwnerRequest();
  const base = apiBase();
  if (!owner || !base) return { state: 'off' };
  const path = `/api/trips/${encodeURIComponent(tripId)}/${panel}`;
  const key = JSON.stringify([base, owner.ownerId, owner.sessionId, path]);
  let entry = mounting.get(key);
  if (!entry?.owner.isCurrent()) {
    const current = () => owner.isCurrent() && base === apiBase();
    const result = (async (): Promise<PanelBody> => {
      try {
        const res = await fetchOwnedApi(path, { owner, isCurrent: current });
        const body = await res.json();
        if (!res.ok) {
          if (res.status === 404 && body?.error === 'feature_disabled') return { state: 'off' };
          return { state: 'unavailable', detail: `HTTP ${res.status}` };
        }
        if (body?.tripId !== tripId) return { state: 'unavailable', detail: tr('itinerary.unreadableResponse') };
        return { state: 'ok', data: body };
      } catch {
        return { state: 'unavailable', detail: tr('itinerary.couldNotLoadTripInformation') };
      }
    })();
    entry = { owner, result };
    mounting.set(key, entry);
    void Promise.resolve().then(() => {
      if (mounting.get(key) === entry) mounting.delete(key);
    });
  }
  const answer = await entry.result;
  return owner.isCurrent() && base === apiBase() ? answer : { state: 'off' };
}
