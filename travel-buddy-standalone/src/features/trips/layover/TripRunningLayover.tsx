/**
 * The person's own live layovers on the trip page: where in the journey each one is, when the next flight leaves on the
 * clocks of that airport, and the way into it. The one they are in right now (`now`) stands directly under the head of the
 * page, because the trip has handed over to it. Those that have not begun (`ahead`) stand under the Today card.
 *
 * What the person has to act on comes first: that it is time to head back, a flight that has another time than the
 * layover counts with, that is cancelled or was removed, a connection that is tight or missed. All of it comes in the
 * answer of the page's one read.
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
import type { TripLayovers } from './useTripLayovers.ts'; import { tr } from '../../../i18n/index.ts'; import { arrivesNoMoreWords } from './flightNewsWords.ts';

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

type Flights = Parameters<typeof flightNews>[0];
/** The flights it is tied to, one or both. An older server names them only through the trip's connection. */
function flightsOf(r: RunningLayover, c: LayoverConnection | undefined): Flights {
  if (r.arrivalFlight === undefined && r.departureFlight === undefined) return { arrival: c?.arrivalSegment ?? null, departure: c?.departureSegment ?? null };
  return { arrival: r.arrivalFlight ?? null, departure: r.departureFlight ?? null };
}

/** What to act on, the most pressing first. `leaves`: nothing the trip knows contradicts the time the layover has for the next flight. */
function pressing(r: RunningLayover, { arrival, departure }: Flights, c: LayoverConnection | undefined): { urgent: boolean; said: string[]; leaves: boolean } {
  const news = flightNews({ arrival, departure }, r, r.timezone, Date.now());
  const risk = c?.missedConnection.risk, reasons: string[] = c?.missedConnection.reasons ?? [];
  // What is wrong with a flight is said once, with its name when that is known.
  const cancelled = news?.cancelled === true, never = arrival?.status === 'cancelled' || arrival?.status === 'diverted';
  const named = cancelled || news?.missed === true || (never && reasons.includes('inbound_cancelled'));
  const said = [
    r.state && PRESSING.has(r.state) && !(cancelled && r.state === 'CANCELLED') ? stateWords(r.state) : null,
    news?.said,
    never && !cancelled ? arrivesNoMoreWords(arrival.designator, arrival.status === 'cancelled') : null,
    c && (risk === 'missed' || risk === 'at_risk') && !named ? riskWords(c.missedConnection) : null,
    r.placement.status === 'flight_removed' ? placementWords(r.placement) : null,
  ].filter((x): x is string => !!x);
  return { said, urgent: PRESSING.get(r.state ?? '') === true || news?.urgent === true || risk === 'missed', leaves: !cancelled && !news?.leaves && !news?.missed && r.state !== 'CANCELLED' };
}

export function TripRunningLayover({ layovers, part, open = openLayover }: Props) {
  'use no memo'; const once = useOncePerVisit();
  const { read } = layovers;
  if (read?.state !== 'ok') return null;
  const { connections, running = [] } = read.data;
  const shown = inOrder(running.filter((r) => r.handedOver === (part === 'now')));
  if (shown.length === 0) return null;
  const rows = shown.map((r) => {
    const connection = connections.find((c) => c.key === r.connectionKey), flights = flightsOf(r, connection);
    return { r, title: layoverTitle(r, { arrivalSegment: flights.arrival, departureSegment: flights.departure }), first: pressing(r, flights, connection) };
  });
  const urgent = rows.some((row) => row.first.urgent);

  return (
    <View style={[s.wrap, part === 'ahead' && s.apart, urgent && s.urgent]} testID={`trip-running-layover-${part}`}>
      {rows.map(({ r, title, first }, i) => {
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
              {starts ? <Text style={s.detail}>{tr('layover.startsAtClock', { time: starts })}</Text> : null}
              {leaves ? <Text style={s.detail} testID={`trip-running-layover-leaves-${r.sessionId}`}>{tr('layover.nextFlightLeavesAtClock', { time: leaves })}</Text> : null}
              <Pressable
                onPress={() => once(() => open(r.sessionId))} style={s.button} testID={`trip-running-layover-open-${r.sessionId}`}
                accessibilityRole="button" accessibilityLabel={tr('layover.openLayoverNamed', { title })}
              >
                <Text style={s.buttonText}>{tr('layover.openLayover')}</Text>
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
