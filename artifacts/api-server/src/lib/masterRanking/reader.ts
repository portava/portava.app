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
