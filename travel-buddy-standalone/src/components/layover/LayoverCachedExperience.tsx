import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { readCachedExperience, type OfflineExperiencePlan } from '../../lib/layoverExperienceCache.ts'; import { modeWord } from './layoverWords.ts'; import { formatStoredInstant, tr, labelled } from '../../i18n/index.ts';

/** Timetable facts remain readable when stale; they never authorize a new departure offline. */
export function LayoverCachedExperience({ sessionId, nowMs }: { sessionId: string | undefined; nowMs: number }) {
  const [plan, setPlan] = useState<OfflineExperiencePlan | null>(null);
  useEffect(() => { let active = true; setPlan(null); if (sessionId) void readCachedExperience(sessionId).then(p => { if (active) setPlan(p); }); return () => { active = false; }; }, [sessionId]);
  if (!plan) return null;
  const c = plan.contract;
  return <View testID="layover-cached-experience">
    <Text>{tr('layover.savedExperienceTimetable')}</Text>
    <Text>{nowMs >= Date.parse(c.expiresAt) ? tr('layover.timingStaleDoNotStartFromSaved') : tr('layover.offlineCopyRefreshBeforeStarting')}</Text>
    <Text>{tr('layover.returnDeadlineUtc', { hardReturnBy: formatStoredInstant(c.hardReturnBy) })}</Text>
    <Text>{tr('layover.leaveActivityUtc', { leaveActivityBy: formatStoredInstant(c.leaveActivityBy) })}</Text>
    {c.itinerary.map((hop, i) => <Text key={i}>{hop.kind === 'experience' ? tr('layover.experience') : hop.kind === 'return' ? tr('layover.returnToAirport') : tr('layover.travel2')}{labelled(hop.mode ? ` · ${modeWord(hop.mode)}` : '', formatStoredInstant(hop.startsAt))} – {formatStoredInstant(hop.endsAt)}</Text>)}
    <Text>{c.insideAirport ? tr('layover.remainInsideAirportStreetNavigation') : tr('layover.ifTimingWorsensReturnAirportStreetNavigation')}</Text>
  </View>;
}
