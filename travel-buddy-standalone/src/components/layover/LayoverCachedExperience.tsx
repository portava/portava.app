import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { readCachedExperience, type OfflineExperiencePlan } from '../../lib/layoverExperienceCache.ts';
import { fmtClock, travelModeWords } from './layoverFormat.ts'; import { tr, labelled } from '../../i18n/index.ts'; import { dotted, fromTo } from '../../lib/inLine.ts';

/** Timetable facts remain readable when stale; they never authorize a new departure offline. */
export function LayoverCachedExperience({ sessionId, timezone, nowMs }: { sessionId: string | undefined; timezone: string | null; nowMs: number }) {
  const [plan, setPlan] = useState<OfflineExperiencePlan | null>(null);
  useEffect(() => { let active = true; setPlan(null); if (sessionId) void readCachedExperience(sessionId).then(p => { if (active) setPlan(p); }); return () => { active = false; }; }, [sessionId]);
  if (!plan) return null;
  const c = plan.contract, at = (iso: string) => fmtClock(iso, timezone ?? 'UTC');
  return <View testID="layover-cached-experience">
    <Text>{tr('layover.savedExperienceTimetable')}</Text>
    <Text>{timezone ? tr('layover.timesAreTheAirports') : tr('layover.timesAreUtc')}</Text>
    <Text>{nowMs >= Date.parse(c.expiresAt) ? tr('layover.timingStaleDoNotStartFromSaved') : tr('layover.offlineCopyRefreshBeforeStarting')}</Text>
    <Text>{tr('layover.returnDeadlineUtc', { hardReturnBy: at(c.hardReturnBy) })}</Text>
    <Text>{tr('layover.leaveActivityUtc', { leaveActivityBy: at(c.leaveActivityBy) })}</Text>
    {c.itinerary.map((hop, i) => <Text key={i}>{labelled(dotted(hop.kind === 'experience' ? tr('layover.experience') : hop.kind === 'return' ? tr('layover.returnToAirport') : tr('layover.hopOnTheWay'), hop.mode && travelModeWords(hop.mode)), fromTo(at(hop.startsAt), at(hop.endsAt)))}</Text>)}
    <Text>{c.insideAirport ? tr('layover.remainInsideAirportStreetNavigation') : tr('layover.ifTimingWorsensReturnAirportStreetNavigation')}</Text>
  </View>;
}
