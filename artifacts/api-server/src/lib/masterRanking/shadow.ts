import { type RankingSurface, RankingError } from './contract.js';
import { rankMasterMenu, rankingDigest } from './rank.js';

export interface SurfaceRead {
  viewerId: string;
  surface: RankingSurface;
  city: string | null;
  tripId: string | null;
  eventIds: string[];
  deviceSession?: string | null;
  eventVersions?: Record<string, string>;
}
interface RetrievalDiagnostics {
  truncated_channels: string[];
  pool_truncated: boolean;
  conflicts: number;
  examined: number;
}
type SearchStatus = 'ok' | 'partial' | 'incomplete' | 'no_verified_candidates';
type SearchReceipt = RetrievalDiagnostics & { status: SearchStatus };

export interface Snapshot {
  retrieval?: RetrievalDiagnostics;
  guards?: Record<string,unknown>;
  city: string | null;
  tripId: string | null;
  context: { viewer_id: string; surface: RankingSurface; now_s: number };
  candidates: { candidate_id: string }[];
}
type Comparison = { status: 'ranked'; menu: ReturnType<typeof rankMasterMenu> }
  | { status: 'unavailable'; reason: string };

export type ShadowDiagnostic =
  | { mode: 'SHADOW'; served: false; policy_version: string; candidate_result_digest: string; legacy_bytes_sha256: string; retrieval?: SearchReceipt }
  | { mode: 'SHADOW'; served: false; error: string };

/** Installed by the server host, never from a request. The default is OFF. */
export interface MasterRankingShadow {
  catalog?: 'discovery';
  read(scope: SurfaceRead): Promise<Snapshot | null>;
  nowSeconds(): number;
  observe(result: Comparison, diagnostic?: ShadowDiagnostic): void | Promise<void>;
}

export async function compareEventMenu(host: MasterRankingShadow, scope: SurfaceRead, legacyDigest?: string) {
  let comparison: Comparison;
  let retrieval: SearchReceipt | undefined;
  try {
    const data = await host.read(scope);
    if (!data) throw new RankingError('MISSING_OWNER_FACTS');
    const x = data.context;
    if (x.viewer_id !== scope.viewerId || x.surface !== scope.surface ||
        data.tripId !== scope.tripId || data.city !== scope.city) throw new RankingError('SCOPE_MISMATCH');
    const ids = new Set(data.candidates.map(row => row.candidate_id));
    if (ids.size !== data.candidates.length) throw new RankingError('CATALOG_MISMATCH');
    if (host.catalog === 'discovery') {
      const guards = data.guards;
      if (!data.retrieval || !guards || data.retrieval.examined !== ids.size ||
          Object.keys(guards).length !== ids.size || [...ids].some(id => !Object.hasOwn(guards, id))) {
        throw new RankingError('MISSING_OWNER_FACTS');
      }
    } else {
      const allowed = new Set(scope.eventIds);
      if (ids.size !== allowed.size || [...ids].some(id => !allowed.has(id))) throw new RankingError('CATALOG_MISMATCH');
    }
    if (x.now_s !== host.nowSeconds()) throw new RankingError('FRESH_RANKING_REQUIRED');
    const menu = rankMasterMenu(data.candidates, x);
    if (host.catalog === 'discovery' && data.retrieval) {
      const current = await host.read(scope);
      if (!current || rankingDigest(current) !== rankingDigest(data)) throw new RankingError('FRESH_RANKING_REQUIRED');
      const partial = data.retrieval.pool_truncated || data.retrieval.truncated_channels.length > 0;
      const status = menu.result.items.length ? (partial ? 'partial' : 'ok') : (partial ? 'incomplete' : 'no_verified_candidates');
      retrieval = {...data.retrieval,status};
    }
    if (x.now_s !== host.nowSeconds()) throw new RankingError('FRESH_RANKING_REQUIRED');
    comparison = { status: 'ranked', menu };
  } catch (error) {
    comparison = { status: 'unavailable', reason: error instanceof RankingError ? error.code : 'OWNER_READ_UNAVAILABLE' };
  }
  // Standalone owner reads have no HTTP response to attest to.
  if (legacyDigest === undefined) return host.observe(comparison);
  const diagnostic: ShadowDiagnostic = comparison.status === 'ranked'
    ? { mode: 'SHADOW', served: false, policy_version: comparison.menu.result.policy_version,
        candidate_result_digest: rankingDigest(comparison.menu.result), legacy_bytes_sha256: legacyDigest, ...(retrieval ? {retrieval} : {}) }
    : { mode: 'SHADOW', served: false, error: comparison.reason };
  await host.observe(comparison, diagnostic);
}
