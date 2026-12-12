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
interface Snapshot {
  city: string | null;
  tripId: string | null;
  context: { viewer_id: string; surface: RankingSurface; now_s: number };
  candidates: { candidate_id: string }[];
}
type Comparison = { status: 'ranked'; menu: ReturnType<typeof rankMasterMenu> }
  | { status: 'unavailable'; reason: string };

export type ShadowDiagnostic =
  | { mode: 'SHADOW'; served: false; policy_version: string; candidate_result_digest: string; legacy_bytes_sha256: string }
  | { mode: 'SHADOW'; served: false; error: string };

/** Installed by the server host, never from a request. The default is OFF. */
export interface MasterRankingShadow {
  read(scope: SurfaceRead): Promise<Snapshot | null>;
  nowSeconds(): number;
  observe(result: Comparison, diagnostic?: ShadowDiagnostic): void | Promise<void>;
}

export async function compareEventMenu(host: MasterRankingShadow, scope: SurfaceRead, legacyDigest?: string) {
  let comparison: Comparison;
  try {
    const data = await host.read(scope);
    if (!data) throw new RankingError('MISSING_OWNER_FACTS');
    const x = data.context;
    if (x.viewer_id !== scope.viewerId || x.surface !== scope.surface ||
        data.tripId !== scope.tripId || data.city !== scope.city) throw new RankingError('SCOPE_MISMATCH');
    const allowed = new Set(scope.eventIds);
    if (data.candidates.length !== allowed.size || data.candidates.some(c => !allowed.has(c.candidate_id))) {
      throw new RankingError('CATALOG_MISMATCH');
    }
    if (x.now_s !== host.nowSeconds()) throw new RankingError('FRESH_RANKING_REQUIRED');
    const menu = rankMasterMenu(data.candidates, x);
    if (x.now_s !== host.nowSeconds()) throw new RankingError('FRESH_RANKING_REQUIRED');
    comparison = { status: 'ranked', menu };
  } catch (error) {
    comparison = { status: 'unavailable', reason: error instanceof RankingError ? error.code : 'OWNER_READ_UNAVAILABLE' };
  }
  // Standalone owner reads have no HTTP response to attest to.
  if (legacyDigest === undefined) return host.observe(comparison);
  const diagnostic: ShadowDiagnostic = comparison.status === 'ranked'
    ? { mode: 'SHADOW', served: false, policy_version: comparison.menu.result.policy_version,
        candidate_result_digest: rankingDigest(comparison.menu.result), legacy_bytes_sha256: legacyDigest }
    : { mode: 'SHADOW', served: false, error: comparison.reason };
  await host.observe(comparison, diagnostic);
}
