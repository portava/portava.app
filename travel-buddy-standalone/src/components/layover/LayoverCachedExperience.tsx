import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { readCachedExperience, type OfflineExperiencePlan } from '../../lib/layoverExperienceCache.ts';
import { fmtClock, travelModeWords } from './layoverFormat.ts';
import { lay, Notice } from './layoverKit.tsx';

/** Timetable facts remain readable when stale; they never authorize a new departure offline. */
export function LayoverCachedExperience({ sessionId, timezone, nowMs }: { sessionId: string | undefined; timezone: string | null; nowMs: number }) {
  const [plan, setPlan] = useState<OfflineExperiencePlan | null>(null);
  useEffect(() => { let active = true; setPlan(null); if (sessionId) void readCachedExperience(sessionId).then(p => { if (active) setPlan(p); }); return () => { active = false; }; }, [sessionId]);
  if (!plan) return null;
  const c = plan.contract, at = (iso: string) => fmtClock(iso, timezone ?? 'UTC');
  return <View testID="layover-cached-experience" style={lay.panel}>
    <Text accessibilityRole="header" style={styles.title}>Saved experience timetable</Text>
    <Text style={lay.quiet}>{timezone ? 'Times are the airport\'s own.' : 'The times are in UTC, not in airport time: the airport\'s clocks are not known offline.'}</Text>
    <Notice alarm={nowMs >= Date.parse(c.expiresAt)}>{nowMs >= Date.parse(c.expiresAt) ? 'These times are out of date. Do not start from this saved plan.' : 'Offline copy. Refresh before starting.'}</Notice>
    <Text style={styles.title}>Return deadline: {at(c.hardReturnBy)}</Text>
    <Text style={lay.lead}>Leave the activity by: {at(c.leaveActivityBy)}</Text>
    {c.itinerary.map((hop, i) => <Text key={i} style={lay.body}>{hop.kind === 'experience' ? 'Experience' : hop.kind === 'return' ? 'Return to airport' : 'On the way'}{hop.mode ? ` · ${travelModeWords(hop.mode)}` : ''}: {at(hop.startsAt)} to {at(hop.endsAt)}</Text>)}
    <Text style={lay.lead}>{c.insideAirport ? 'Remain inside the airport.' : 'If timing worsens, return to the airport.'} Street navigation is not saved.</Text>
  </View>;
}
const styles = StyleSheet.create({ title: { ...lay.title, flex: undefined } });
