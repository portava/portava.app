/**
 * useContributions — data hook for the §20 Contribution reputation card.
 *
 * Fetches the reputation read route (`GET /api/passport/:userId/contributions`)
 * for `userId`, defaulting to the signed-in user. The hook never derives
 * reputation on the client — it only unwraps the already-privacy-filtered
 * server payload (see passportContributions.normalizeContributions). When the
 * route is absent or fails, `contributions` is null and the caller falls back to
 * the projection credentials.
 *
 * `enabled` is a test/perf seam: when false the hook does no I/O and stays inert
 * (used by surfaces driven entirely by an injected override so no network or
 * post-unmount setState leaks into the test).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TrustProjectionEnvelope } from './useTrustProjection.ts';
import { useSession } from '../../context/SessionContext.tsx';
import {
  getPassportContributions,
  type ContributionProjection, type VerifiedServiceReviews,
} from '../../services/passportContributions.ts';

export interface UseContributionsResult {
  contributions: ContributionProjection | null;
  serviceReviews: VerifiedServiceReviews | null;
  restricted: boolean;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
}

export function useContributions(
  userId?: string,
  opts: { enabled?: boolean; projection?: TrustProjectionEnvelope | null } = {},
): UseContributionsResult {
  const enabled = opts.enabled !== false;
  const session = useSession();
  const targetId = userId ?? session.userId ?? null;

  const projection = opts.projection;
  const generation = useRef(0);
  const scope = JSON.stringify([session.userId, targetId]);
  const [state, setState] = useState<Omit<UseContributionsResult, 'reload'> & {
    scope: string; projection: typeof projection;
  }>();
  const load = useCallback(async () => {
    const request = ++generation.current;
    setState(undefined);
    if (!enabled || !targetId) return;
    const res = await getPassportContributions(targetId, projection?.viewerContext);
    if (request !== generation.current) return;
    setState({
      scope, projection, loading: false,
      contributions: res.ok ? res.data : null,
      serviceReviews: res.ok ? res.serviceReviews ?? null : null,
      restricted: !res.ok && res.restricted === true,
      error: res.ok ? null : res.message,
    });
  }, [enabled, targetId, scope, projection]);

  useEffect(() => {
    void load();
    return () => { generation.current++; };
  }, [load]);

  if (enabled && state?.scope === scope && state.projection === projection) return { ...state, reload: load };
  return { contributions: null, serviceReviews: null, restricted: false,
    loading: enabled && !!targetId, error: null, reload: load };
}
