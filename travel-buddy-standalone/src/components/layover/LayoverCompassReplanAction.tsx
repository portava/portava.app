import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { applyCompassReplan, compassReplanAction } from '../../services/layoverCompassReplan.ts';
import { color, space, type as t } from '../../theme/tokens.ts'; import { tr } from '../../i18n/index.ts';

export function LayoverCompassReplanAction({ sessionId, action: value, onRechecked }: { sessionId: string; action: unknown; onRechecked: (message: string) => void }) {
  'use no memo'; const action = compassReplanAction(value);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const [busy, setBusy] = useState(false), [finished, setFinished] = useState(false), [message, setMessage] = useState<string | null>(null);
  if (!action) return null;
  const expired = Date.parse(action.expiresAt) <= Date.now();
  const apply = async () => {
    if (busyRef.current || finished) return;
    if (Date.parse(action.expiresAt) <= Date.now()) { setMessage(tr('layover.thisRecheckOfferExpiredAskCompassAgain')); return; }
    busyRef.current = true; setBusy(true); setMessage(null);
    const result = await applyCompassReplan(sessionId, action.id);
    if (!mounted.current) return;
    busyRef.current = false; setBusy(false); setMessage(result.message);
    if (result.ok) {
      setFinished(true);
      if (result.state !== 'failed') onRechecked(result.message);
    }
  };
  return <View style={{ gap: space.sm }} testID="compass-replan-action">
    <Text style={{ ...t.small, color: color.mute }}>{tr('layover.refreshRecommendationsUsingSavedFlight')}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={tr('layover.recheckPlanSavedDetails')} testID="compass-replan-apply" disabled={busy || finished || expired} onPress={apply}>
      {busy ? <ActivityIndicator /> : <Text style={{ ...t.bodyStrong, color: color.deep }}>{tr('layover.recheckPlanSavedDetails')}</Text>}
    </Pressable>
    {message || expired ? <Text accessibilityRole="alert" testID="compass-replan-result" style={{ ...t.small, color: color.mute }}>{message ?? tr('layover.thisRecheckOfferExpiredAskCompassAgain')}</Text> : null}
  </View>;
}
