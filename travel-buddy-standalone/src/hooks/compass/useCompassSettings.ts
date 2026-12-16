/** Compass data-use choices stay at the last acknowledged values during a write. */
import { useState, useEffect, useCallback, useRef } from 'react';
import {
  fetchCompassSettings, patchCompassSettings, deleteCompassContext, postCompassAnalyticsEvent,
  type CompassSettings,
} from '../../services/compass.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../services/messagingOwnerRequest.ts';
import { invalidateDiscoveryCaches } from '../../services/discoveryViewerScope.ts';

const switches = [
  'use_location', 'use_chosen_city', 'use_trip_data', 'use_saved_items', 'use_history',
  'show_buddy_recommendations', 'show_people_recommendations', 'allow_smart_notifications',
] as const;
function complete(settings?: CompassSettings): settings is CompassSettings {
  return !!settings && switches.every(key => typeof settings[key] === 'boolean');
}

export type RunCompassDecision = (
  write: (owner: MessagingOwnerRequest) => Promise<boolean>,
  onConfirmed?: (owner: MessagingOwnerRequest) => void,
) => Promise<boolean | undefined>;

export function useCompassSettings(isVisible: () => boolean) {
  const [settings, setSettings] = useState<CompassSettings | null>(null);
  const [stored, setStored] = useState<boolean>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const owner = useRef<MessagingOwnerRequest | null>(null);
  const busy = useRef(false);

  useEffect(() => {
    const identity = captureMessagingOwnerRequest();
    owner.current = identity;
    setLoading(true);
    setSettings(null);
    if (!identity) {
      setLoading(false);
      return;
    }
    fetchCompassSettings(identity).then(result => {
      if (owner.current !== identity || !isVisible()) return;
      if (identity.isCurrent() && result.ok && complete(result.data)) {
        setSettings(result.data);
        setStored(result.stored);
      }
      setLoading(false);
    });
    return () => { owner.current = null; };
  }, [attempt, isVisible]);

  // Serialize settings, reset and per-surface decisions. A lost reply can
  // still represent a committed withdrawal. Re-read under a new scope once.
  const runDecision: RunCompassDecision = useCallback(async (write, onConfirmed) => {
    const identity = owner.current;
    if (busy.current || !identity?.isCurrent() || !isVisible()) return;
    busy.current = true;
    setSaving(true);
    const confirmed = await write(identity).catch(() => false);
    const visible = owner.current === identity && isVisible();
    if (!identity.isCurrent()) {
      if (visible) {
        busy.current = false;
        setSaving(false);
        setAttempt(v => v + 1);
      }
      return;
    }
    invalidateDiscoveryCaches();
    const next = captureMessagingOwnerRequest();
    if (visible && next?.ownerId === identity.ownerId && next.sessionId === identity.sessionId) {
      if (confirmed) onConfirmed?.(next);
      return confirmed;
    }
  }, [isVisible]);

  const updateSetting = useCallback(async (key: keyof CompassSettings, value: boolean) => {
    if (!settings) return;
    return runDecision(async identity => {
      const result = await patchCompassSettings({ [key]: value }, identity);
      return result.ok && complete(result.data) && result.data[key] === value;
    }, current => {
      void postCompassAnalyticsEvent({
        event_name: 'compass_settings_changed', metadata: { setting: key, value },
      }, current);
    });
  }, [settings, runDecision]);

  const resetPersonalisation = useCallback(() =>
    runDecision(async identity => (await deleteCompassContext(identity)).ok), [runDecision]);

  return { settings, stored, loading, saving, retry: () => setAttempt(v => v + 1),
    updateSetting, resetPersonalisation, runDecision };
}
