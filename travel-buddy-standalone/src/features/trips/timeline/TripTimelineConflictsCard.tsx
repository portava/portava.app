/**
 * TripTimelineConflictsCard — §7.3 conflicts on screen. census-trips TR130:
 * "a conflict is not silently rendered as a normal itinerary".
 *
 * The plan section keeps rendering the itinerary; this card, mounted above
 * it, names every day that carries a temporal conflict, the plans in it and
 * the §7.3 kind, in the server's words. A clean timeline renders nothing —
 * that is the one case silence is right, because it was measured. A
 * timeline that could not be read is not a clean one, and says so.
 */
import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { AlertTriangle, CloudOff } from 'lucide-react-native';

import { brand, voice } from '../../../theme/brand.ts';
import { CardWaiting, tripCard } from '../shared/tripLook.tsx';
import { fetchTripTimeline, conflictedDays, conflictKindLabel, type TimelineRead } from './tripTimeline.ts'; import { errorCopy } from '../../../lib/errorCopy.ts';

interface Props {
  tripId: string;
  /** Test seam — the real fetcher by default. */
  load?: typeof fetchTripTimeline;
}

export function TripTimelineConflictsCard({ tripId, load = fetchTripTimeline }: Props) {
  const [answer, setAnswer] = useState<{ tripId: string; read: TimelineRead }>();
  useEffect(() => {
    let current = true;
    setAnswer(undefined);
    async function refresh() {
      try {
        const read = await load(tripId);
        if (current) setAnswer({ tripId, read });
      } catch (e) {
        if (current) setAnswer({ tripId, read: { state: 'unavailable', detail: e instanceof Error ? e.message : '' } });
      }
    }
    void refresh();
    return () => { current = false; };
  }, [tripId, load]);

  const read = answer?.tripId === tripId ? answer.read : undefined;
  if (read === undefined) {
    return <CardWaiting testID="trip-conflicts-loading" />;
  }
  if (read.state === 'off') return null;
  if (read.state === 'unavailable') {
    return (
      <View style={s.wrap} testID="trip-conflicts-unavailable">
        <View style={s.row}>
          <CloudOff size={22} strokeWidth={2.2} color={brand.ink} />
          <View style={{ flex: 1 }}>
            <Text style={tripCard.title}>Conflict check unavailable</Text>
            <Text style={s.detail}>A timeline that could not be read is not a clean one. {errorCopy(read.detail, '')}</Text>
          </View>
        </View>
      </View>
    );
  }
  const days = conflictedDays(read.timeline);
  // Measured and clean: the one case a card may say nothing.
  if (days.length === 0) return null;

  return (
    <View style={[s.wrap, s.wrapAlarm]} testID="trip-conflicts-card">
      <View style={s.row}>
        <AlertTriangle size={22} strokeWidth={2.2} color={brand.strong} />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>
            {days.length === 1 ? '1 day has a conflict' : `${days.length} days have conflicts`}
          </Text>
          {days.map((d) => (
            <View key={d.iso} style={s.day} testID={`trip-conflict-day-${d.iso}`}>
              <Text style={s.dayLabel}>{d.dateLabel}{d.dateSub ? `, ${d.dateSub}` : ''}</Text>
              {d.kinds.map((kind) => <Text key={kind} style={s.detail}>{conflictKindLabel(kind)}</Text>)}
              <Text style={s.plans}>{d.plans.map((p) => p.title).join(', ')}</Text>
            </View>
          ))}
          <Text style={s.reading}>Open one of them in the plan below to change its time.</Text>
        </View>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: tripCard.wrap,
  wrapAlarm: tripCard.wrapAlarm,
  row: tripCard.row,
  title: { ...voice.card, color: brand.ink },
  detail: { ...tripCard.body, marginTop: 1 },
  plans: { ...tripCard.body, fontWeight: '600', marginTop: 3 },
  day: { marginTop: 12 },
  dayLabel: tripCard.title,
  reading: { ...tripCard.body, marginTop: 12 },
});
