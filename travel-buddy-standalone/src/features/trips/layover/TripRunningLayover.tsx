/**
 * The person's own layover, at the top of the trip: where in the journey it is, when it ends on the clocks of that
 * airport, and the way into it. That somebody is in it right now is said by the Today card right above, and not again
 * here. Today can be off or come from an older server, so this has its own way in.
 *
 * It draws only what the server listed as this person's live layovers. No layover, the feature off, an older server or a
 * read that failed: nothing here. The connections card further down is the one that says a read failed.
 */
import React, { useCallback, useRef } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Plane } from 'lucide-react-native';
import { router } from 'expo-router';

import { usePrivateFocusEffect } from '../../../hooks/usePrivateSurfaceKey.ts';
import { color, radius, shadow, space, type as t } from '../../../theme/tokens.ts';
import { airportClock, layoverTitle, placementWords, type RunningLayover } from './tripLayoverConnections.ts';
import type { TripLayovers } from './useTripLayovers.ts';

interface Props {
  layovers: TripLayovers;
  /** Test seam. */
  open?: (sessionId: string) => void;
}

const openLayover = (sessionId: string): void => router.push(`/layover/${encodeURIComponent(sessionId)}` as any);

/** The one the person is in first, then in the order they begin. */
function inOrder(running: RunningLayover[]): RunningLayover[] {
  const begins = (r: RunningLayover) => (r.arrivalTime ? Date.parse(r.arrivalTime) || 0 : 0);
  return [...running].sort((a, b) => Number(b.handedOver) - Number(a.handedOver) || begins(a) - begins(b));
}

export function TripRunningLayover({ layovers, open = openLayover }: Props) {
  // A ref: the second tap of a double tap comes before the next render. Coming back to the page clears it.
  const opened = useRef(false);
  usePrivateFocusEffect(useCallback(() => { opened.current = false; return () => {}; }, []));
  const openOnce = (sessionId: string) => {
    if (opened.current) return;
    opened.current = true;
    open(sessionId);
  };

  const { read } = layovers;
  if (read?.state !== 'ok' || !read.data.running?.length) return null;
  const { connections, running } = read.data;

  return (
    <View style={s.wrap} testID="trip-running-layover">
      {inOrder(running).map((r, i) => {
        const title = layoverTitle(r, connections.find((c) => c.key === r.connectionKey));
        const place = r.city ?? r.iata;
        const placed = r.placement.status === 'within_leg' || r.placement.status === 'between_legs';
        const starts = r.handedOver ? null : airportClock(r.arrivalTime, r.timezone, place);
        const ends = airportClock(r.departureTime, r.timezone, place);
        return (
          <View key={r.sessionId} style={[s.row, i > 0 && s.next]} testID={`trip-running-layover-${r.sessionId}`}>
            <Plane size={16} color={color.deep} />
            <View style={{ flex: 1 }}>
              <Text style={s.title}>{title}</Text>
              {placed ? <Text style={s.detail} testID={`trip-running-layover-leg-${r.sessionId}`}>{placementWords(r.placement)}</Text> : null}
              {starts ? <Text style={s.detail}>Starts {starts}</Text> : null}
              {ends ? <Text style={s.detail} testID={`trip-running-layover-ends-${r.sessionId}`}>Ends {ends}</Text> : null}
              <Pressable
                onPress={() => openOnce(r.sessionId)} style={s.button} testID={`trip-running-layover-open-${r.sessionId}`}
                accessibilityRole="button" accessibilityLabel={`Open layover: ${title}`}
              >
                <Text style={s.buttonText}>Open layover</Text>
              </Pressable>
            </View>
          </View>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: space.lg, marginTop: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.deep, ...shadow.card, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md },
  next: { borderTopWidth: 1, borderTopColor: color.haze },
  title: { ...t.small, fontWeight: '600', color: color.ink },
  detail: { ...t.stamp, color: color.mute, marginTop: 2 },
  button: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: space.lg, borderRadius: radius.pill, backgroundColor: color.deep, marginTop: space.sm },
  buttonText: { ...t.small, fontWeight: '600', color: '#fff' },
});
