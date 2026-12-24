/**
 * useSharedContext — data hook for the Shared Context (ME ↔ THEM) surface
 * (spec §17 / §18).
 *
 * Reads §17 overlap and §30 action rights from a single §29 projection.
 * The endpoint computes overlap FOR THE VIEWER RELATIONSHIP each call, so this
 * hook rechecks on focus, target change, scope change and dynamic expiry.
 * It re-shapes nothing: Shared Context is an explainable, server-owned fact set
 * and a qualitative label — the client must never synthesise a numeric match
 * score (§18 / TABLE 18).
 *
 * `buildCompassPrompt` is a pure function exported for the "See What You Could
 * Do" CTA (§18) and for direct unit/component testing. It turns the permitted
 * Compass-handoff seed (shared city, tonight's overlap window, shared intents)
 * into a natural-language prompt Compass can answer — the identity→action
 * bridge the spec's North Star (§35) describes.
 */
import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import type { SharedContextProjection } from '../../services/passportSharedContext.ts';
import { getPassportProjection } from '../../services/passportProjection.ts'; import { tr } from '../../i18n/index.ts';

export interface UseSharedContextResult {
  /** The viewer↔owner overlap, or null (own passport / no relationship). */
  data: SharedContextProjection | null;
  /** Server reason when `data` is null (e.g. 'self'). */
  reason: string | null;
  /**
   * Server-projected (§30): whether this viewer may start a plan with the owner
   * (`capabilities.actions.can_make_plan`). Fail-closed — the "See What You
   * Could Do" make-plan action is never offered on a client guess; if the
   * capability can't be confirmed it stays false and the CTA is withheld.
   */
  canMakePlan: boolean;
  loading: boolean;
  error: string | null;
  name?: string | null;
  operator?: MessagingOwnerRequest;
  current?: () => boolean;
  reload: () => Promise<void>;
}

export { buildCompassPrompt } from './passportPlanHandoff.ts';

/**
 * Fetch shared context for the OTHER traveler `userId`. Fails soft: on error
 * `data` is null and `error` carries a message the screen can surface with a
 * retry affordance.
 */
export function useSharedContext(userId: string | undefined): UseSharedContextResult {
  const [state, setState] = useState<Pick<UseSharedContextResult, 'data' | 'reason' | 'canMakePlan' | 'loading' | 'error' | 'name' | 'operator'>>({
    data: null, reason: null, loading: true, error: null, canMakePlan: false,
  });
  const generation = useRef(0);
  const focused = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const load = useCallback(async () => {
    if (!focused.current) return;
    clearTimeout(timer.current);
    const request = ++generation.current;
    const empty = { data: null, reason: null, canMakePlan: false, loading: false, error: null };
    const operator = captureMessagingOwnerRequest();
    const fail = () => setState({ ...empty, error: tr('passport.thisSharedContextCouldNotVerifiedTry') });
    if (!operator || !userId) { fail(); return; }
    setState({ ...empty, loading: true });
    try {
      const result = await getPassportProjection(userId);
      if (request !== generation.current || !focused.current || !operator.isCurrent()) return;
      if (!result.ok || result.data.restricted) { fail(); return; }
      const { data, overlap } = result;
      if (data.viewerContext === 'self') { setState({ ...empty, reason: 'self' }); return; }
      if (!overlap || overlap.viewerId !== operator.ownerId || overlap.ownerId !== data.userId || data.identity.userId !== data.userId) {
        fail(); return;
      }
      const end = overlap.compassHandoff.overlapWindow?.expiresAt;
      const remaining = end ? Math.min(30_000, Date.parse(end) - Date.now()) : 30_000;
      if (!(remaining > 0)) { fail(); return; }
      setState({ ...empty, data: overlap, canMakePlan: data.actions.can_make_plan === true,
        name: data.identity.name, operator });
      timer.current = setTimeout(() => { if (request === generation.current) void load(); }, remaining);
    } catch {
      if (request === generation.current && focused.current) fail();
    }
  }, [userId]);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    void load();
    return () => {
      focused.current = false;
      generation.current++;
      clearTimeout(timer.current);
    };
  }, [load]));
  const revision = generation.current;
  return { ...state, reload: load, current: () => focused.current && revision === generation.current && !!state.operator?.isCurrent() };
}
