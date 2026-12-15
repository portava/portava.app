import { checkSelectedTrip, rememberTripsMenu } from './tripsHandoff.js';
import { getServiceClient } from '../supabase.js';
import { RankingError } from './contract.js';
import type { MasterRankingShadow } from './shadow.js';

type ReadOwnerSnapshot = (args: {
  p_viewer: string; p_device: string; p_surface: string; p_trip: string | null; p_city: string | null;
  p_events: string[]; p_versions: Record<string, string>; p_now: number;
}) => Promise<Awaited<ReturnType<MasterRankingShadow['read']>>>;

const readOwnerSnapshot: ReadOwnerSnapshot = async args => {
  const client = getServiceClient();
  if (!client) throw new RankingError('OWNER_READ_UNAVAILABLE');
  const { data, error } = await client.rpc('read_event_menu_shadow', args);
  if (error) throw new RankingError('OWNER_READ_UNAVAILABLE');
  return data;
};

export function createEventMenuShadow(
  observe: MasterRankingShadow['observe'],
  read = readOwnerSnapshot,
  nowSeconds = () => Math.floor(Date.now() / 1000),
): MasterRankingShadow {
  return {
    observe, nowSeconds,
    async read(scope) {
      if (scope.eventIds.length > 256) throw new RankingError('CATALOG_LIMIT');
      if (!scope.deviceSession) throw new RankingError('MISSING_SESSION_SCOPE');
      const versions = scope.eventVersions;
      if (!versions || scope.eventIds.some(id => typeof versions[id] !== 'string')) {
        throw new RankingError('MISSING_EVENT_REVISION');
      }
      return read({ p_device: scope.deviceSession, p_viewer: scope.viewerId, p_surface: scope.surface, p_city: scope.city,
        p_trip: scope.tripId, p_events: scope.eventIds, p_versions: versions, p_now: nowSeconds() });
    },
  };
}

/** The mixed catalog is authorized by its own scoped database read. The
 * delivered legacy page supplies the comparison digest, never the search pool. */
export function createDiscoveryMenuShadow(observe: MasterRankingShadow['observe'],
  nowSeconds = () => Math.floor(Date.now()/1000)): MasterRankingShadow {
  // An event can open before the background list comparison finishes. Join
  // that specific in-flight receipt without delaying either public response.
  const pending = new Map<string, { viewer: string; device?: string | null; done: Promise<void> }>();
  return {
    trackResponse(id, completion, scope) {
      const entry = { viewer: scope.viewerId, device: scope.deviceSession, done: completion };
      pending.set(id, entry);
      void completion.finally(() => { if (pending.get(id) === entry) pending.delete(id); });
    },
    async pendingForDevice(viewer, device) {
      await Promise.all([...pending.values()].filter(entry => entry.viewer === viewer && entry.device === device)
        .map(entry => entry.done));
    },
    catalog:'discovery', observe, nowSeconds, remember: rememberTripsMenu,
    async reviewSelection(selection) {
      await pending.get(selection.response)?.done;
      return checkSelectedTrip(selection, undefined, nowSeconds);
    },
    async read(scope) {
      if (!scope.deviceSession) throw new RankingError('MISSING_SESSION_SCOPE');
      const db = getServiceClient();
      if (!db) throw new RankingError('OWNER_READ_UNAVAILABLE');
      const {data,error} = await db.rpc('read_discovery_menu_shadow',{
        p_viewer:scope.viewerId,p_device:scope.deviceSession,p_surface:scope.surface,p_trip:scope.tripId,
        p_city:scope.city,p_now:nowSeconds(),
      });
      if (error) throw new RankingError('OWNER_READ_UNAVAILABLE');
      return data;
    },
  };
}
