import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useSession } from '../context/SessionContext.tsx';
import { useTrailHistory } from '../context/TrailHistoryContext.tsx';
import { useFeatureFlags } from '../context/FeatureFlagsContext.tsx';
import { newClientEventId } from '../services/discoveryDwell.ts';
import { DISCOVERY_TRAIL_OPEN_FLAG, DISCOVERY_TRAIL_PRIVACY_FLAG, sendTrailOpen, type TrailOpenEmission } from '../services/discoveryTrailOpen.ts';

/** Send only a loaded, foreground, focused visit. Disabled means zero token/network work. */
export function useDiscoveryTrailOpen(trailId: string, loaded: boolean, visible: boolean) {
  const { userId } = useSession();
  const { isEnabled } = useFeatureFlags();
  const { owner, preference } = useTrailHistory();
  const consent = owner === userId && preference?.enabled && preference.available ? preference.version : null;
  const enabled = isEnabled(DISCOVERY_TRAIL_OPEN_FLAG) && isEnabled(DISCOVERY_TRAIL_PRIVACY_FLAG) && !!consent;
  const [foreground, setForeground] = useState(AppState.currentState === 'active');
  const allowed = enabled && !!userId && loaded && visible && foreground;
  const current = useRef({ allowed, userId, trailId, consent });
  current.current = { allowed, userId, trailId, consent };
  const visited = useRef<{ key: string; emission: TrailOpenEmission | null; sent: boolean } | null>(null);

  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => setForeground(state === 'active'));
    return () => listener.remove();
  }, []);

  useEffect(() => { if (!visible) visited.current = null; }, [visible]);

  useEffect(() => {
    if (!userId || !loaded || !visible || !foreground) return;
    const key = `${userId}:${trailId}`;
    if (visited.current?.key !== key) {
      // Consent must already be known when this visit starts. A new grant,
      // clear, or late response must never backfill an earlier screen visit.
      const emission = allowed && consent
        ? { trail_id: trailId, client_event_id: newClientEventId(), consent_version: consent }
        : null;
      visited.current = { key, emission, sent: false };
    }
    const visit = visited.current;
    if (!allowed || !visit.emission || visit.sent || visit.emission.consent_version !== consent) return;
    const controller = new AbortController();
    void sendTrailOpen(visit.emission, {
      ownerId: userId,
      signal: controller.signal,
      isAllowed: () => current.current.allowed && current.current.userId === userId && current.current.trailId === trailId && current.current.consent === consent,
    }).then((result) => { if (result === 'sent') visit.sent = true; });
    return () => controller.abort();
  }, [allowed, userId, trailId, consent, loaded, visible, foreground]);
}
