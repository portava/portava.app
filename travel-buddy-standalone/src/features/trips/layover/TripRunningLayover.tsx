/**
 * The person's own live layovers on the trip page: where in the journey each one is, when the next flight leaves on the
 * clocks of that airport, and the way into it. The one they are in right now (`now`) stands directly under the head of the
 * page, because the trip has handed over to it. Those that have not begun (`ahead`) stand under the Today card.
 *
 * What the person has to act on comes first: that it is time to head back, a flight that has another time than the
 * layover counts with, the next one cancelled, a connection that is tight or missed. All of it comes in the answer of the
 * page's one read.
 *
 * It draws only what the server listed as this person's live layovers. No layover, the feature off, an older server or a
 * read that failed: nothing here. The connections card further down is the one that says a read failed. That somebody is
 * in it right now is said by the Today card, and not again here.
 */
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AlertTriangle, Plane } from 'lucide-react-native';
import { router } from 'expo-router';

import { useOncePerVisit } from '../../../hooks/useOncePerVisit.ts';
import { color, radius, shadow, space, type as t } from '../../../theme/tokens.ts';
import {
  airportClockToday, flightNews, layoverTitle, placementWords, riskWords, stateWords, type LayoverConnection, type RunningLayover,
} from './tripLayoverConnections.ts';
import type { TripLayovers } from './useTripLayovers.ts';

interface Props {
  layovers: TripLayovers;
  part: 'now' | 'ahead';
  /** Test seam. */
  open?: (sessionId: string) => void;
}

const openLayover = (sessionId: string): void => router.push(`/layover/${encodeURIComponent(sessionId)}` as any);

/** In the order they begin. */
function inOrder(running: RunningLayover[]): RunningLayover[] {
  const begins = (r: RunningLayover) => (r.arrivalTime ? Date.parse(r.arrivalTime) || 0 : 0);
  return [...running].sort((a, b) => begins(a) - begins(b));
}

/** The states a person has to know of before anything else. True: there is no time to lose. */
const PRESSING = new Map([['RETURN_NOW', true], ['BOARDING', true], ['CANCELLED', true], ['RETURN_SOON', false], ['RETURNING', false], ['DISRUPTED', false]]);

/** What to act on, the most pressing first. `leaves`: the time the layover counts with is still the next flight's. */
function pressing(r: RunningLayover, c: LayoverConnection | undefined): { urgent: boolean; said: string[]; leaves: boolean } {
  const news = c ? flightNews({ arrival: c.arrivalSegment, departure: c.departureSegment }, r, r.timezone) : null;
  const risk = c?.missedConnection.risk;
  // That the next flight is cancelled is said once, with its name when that is known.
  const cancelled = news?.cancelled === true;
  const said = [
    r.state && PRESSING.has(r.state) && !(cancelled && r.state === 'CANCELLED') ? stateWords(r.state) : null,
    news?.said,
    c && (risk === 'missed' || risk === 'at_risk') && !cancelled ? riskWords(c.missedConnection) : null,
  ].filter((x): x is string => !!x);
  return { said, urgent: PRESSING.get(r.state ?? '') === true || news?.urgent === true || risk === 'missed', leaves: !cancelled && !news?.leaves && r.state !== 'CANCELLED' };
}

export function TripRunningLayover({ layovers, part, open = openLayover }: Props) {
  const once = useOncePerVisit();
  const { read } = layovers;
  if (read?.state !== 'ok') return null;
  const { connections, running = [] } = read.data;
  const shown = inOrder(running.filter((r) => r.handedOver === (part === 'now')));
  if (shown.length === 0) return null;
  const urgent = shown.some((r) => pressing(r, connections.find((c) => c.key === r.connectionKey)).urgent);

  return (
    <View style={[s.wrap, part === 'ahead' && s.apart, urgent && s.urgent]} testID={`trip-running-layover-${part}`}>
      {shown.map((r, i) => {
        const connection = connections.find((c) => c.key === r.connectionKey);
        const title = layoverTitle(r, connection), first = pressing(r, connection);
        const place = r.city ?? r.iata;
        const placed = r.placement.status === 'within_leg' || r.placement.status === 'between_legs';
        const starts = r.handedOver ? null : airportClockToday(r.arrivalTime, r.timezone, place);
        const leaves = first.leaves ? airportClockToday(r.departureTime, r.timezone, place) : null;
        return (
          <View key={r.sessionId} style={[s.row, i > 0 && s.next]} testID={`trip-running-layover-${r.sessionId}`}>
            <Plane size={16} color={color.deep} />
            <View style={s.body}>
              <Text style={s.title}>{title}</Text>
              {first.said.map((words) => (
                <View key={words} style={s.first}>
                  <AlertTriangle size={14} color={first.urgent ? color.signal : color.warn} style={s.mark} />
                  <Text style={s.firstText}>{words}</Text>
                </View>
              ))}
              {placed ? <Text style={s.detail} testID={`trip-running-layover-leg-${r.sessionId}`}>{placementWords(r.placement)}</Text> : null}
              {starts ? <Text style={s.detail}>Starts {starts}</Text> : null}
              {leaves ? <Text style={s.detail} testID={`trip-running-layover-leaves-${r.sessionId}`}>Next flight leaves {leaves}</Text> : null}
              <Pressable
                onPress={() => once(() => open(r.sessionId))} style={s.button} testID={`trip-running-layover-open-${r.sessionId}`}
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
  wrap: { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.deep, ...shadow.card, overflow: 'hidden' },
  apart: { marginHorizontal: space.lg, marginTop: space.md },
  urgent: { borderWidth: 2, borderColor: color.signal },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md },
  next: { borderTopWidth: 1, borderTopColor: color.haze },
  body: { flex: 1 },
  title: { ...t.small, fontWeight: '600', color: color.ink },
  first: { flexDirection: 'row', alignItems: 'flex-start', gap: space.xs, marginTop: space.xs },
  mark: { marginTop: 3 },
  firstText: { ...t.small, flex: 1, fontWeight: '700', color: color.ink },
  detail: { ...t.stamp, color: color.mute, marginTop: 2 },
  button: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.lg, backgroundColor: color.deep, marginTop: space.sm },
  buttonText: { ...t.small, fontWeight: '600', color: '#fff' },
});
