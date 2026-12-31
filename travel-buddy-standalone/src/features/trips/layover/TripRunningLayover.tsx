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
import { StyleSheet, Text, View } from 'react-native';
import { AlertTriangle } from 'lucide-react-native';
import { router } from 'expo-router';

import { useOncePerVisit } from '../../../hooks/useOncePerVisit.ts';
import { brand, corner, voice } from '../../../theme/brand.ts';
import { PlanButton } from '../planning/planKit.tsx';
import { SIDE } from '../shared/tripLook.tsx';
import { Alarm, BigClock, PlainClock, Said } from './layoverLook.tsx';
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
    never && !cancelled ? `${arrival.designator ?? 'Your arriving flight'} ${arrival.status === 'cancelled' ? 'is cancelled in your trip.' : 'was diverted.'}` : null,
    c && (risk === 'missed' || risk === 'at_risk') && !named ? riskWords(c.missedConnection) : null,
    r.placement.status === 'flight_removed' ? placementWords(r.placement) : null,
  ].filter((x): x is string => !!x);
  return { said, urgent: PRESSING.get(r.state ?? '') === true || news?.urgent === true || risk === 'missed', leaves: !cancelled && !news?.leaves && !news?.missed && r.state !== 'CANCELLED' };
}

/** The name of the layover large, its flights on a line below it. */
function titleParts(title: string): [string, string] {
  const cut = title.search(/, (between|after|before) /);
  return cut < 0 ? [title, ''] : [title.slice(0, cut), title[cut + 2].toUpperCase() + title.slice(cut + 3)];
}

/**
 * The ground says how things stand before a word is read: ink for the layover the person is in, soft for one that is ahead,
 * the pale orange when there is something to act on, and the full orange when there is no time to lose.
 */
const LOOKS = {
  now: { ground: brand.ink, words: brand.paper, quiet: brand.onInk, hour: brand.accent, button: 'paper' },
  ahead: { ground: brand.soft, words: brand.ink, quiet: brand.secondary, hour: brand.ink, button: 'ink' },
  told: { ground: brand.tint, words: brand.ink, quiet: brand.secondary, hour: brand.ink, button: 'ink' },
  urgent: { ground: brand.orange, words: brand.ink, quiet: brand.ink, hour: brand.ink, button: 'ink' },
} as const;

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

  return (
    <View style={[s.wrap, part === 'now' ? s.now : s.apart]} testID={`trip-running-layover-${part}`}>
      {rows.map(({ r, title, first }) => {
        const place = r.city ?? r.iata;
        const placed = r.placement.status === 'within_leg' || r.placement.status === 'between_legs';
        const starts = r.handedOver ? null : airportClockToday(r.arrivalTime, r.timezone, place);
        const leaves = first.leaves ? airportClockToday(r.departureTime, r.timezone, place) : null;
        const look = LOOKS[first.urgent ? 'urgent' : r.handedOver ? 'now' : first.said.length > 0 ? 'told' : 'ahead'];
        const [name, flights] = titleParts(title);
        return (
          <View key={r.sessionId} style={[s.panel, { backgroundColor: look.ground }]} testID={`trip-running-layover-${r.sessionId}`}>
            <Text style={[s.title, { color: look.words }]}>{name}{flights ? <Text style={[s.flights, { color: look.quiet }]}>{`\n${flights}`}</Text> : null}</Text>
            {first.said.length > 0 ? (
              <View style={s.said}>
                {first.said.map((words) => (first.urgent ? (
                  <View key={words} style={s.urgent}>
                    <AlertTriangle size={26} strokeWidth={2.4} color={brand.ink} style={s.mark} />
                    <Said words={words} style={s.urgentText} more={s.urgentMore} />
                  </View>
                ) : <Alarm key={words} words={words} />))}
              </View>
            ) : null}
            {placed ? <Text style={[s.detail, { color: look.quiet }]} testID={`trip-running-layover-leg-${r.sessionId}`}>{placementWords(r.placement)}</Text> : null}
            {starts ? <Text style={[s.detail, s.starts, { color: look.words }]}>Starts <PlainClock at={starts} style={s.starts} quiet={look.quiet} /></Text> : null}
            {leaves ? <View style={s.leaves}><BigClock testID={`trip-running-layover-leaves-${r.sessionId}`} name="Next flight leaves" at={leaves} on={look.hour} quiet={look.quiet} size={r.handedOver ? 58 : 38} /></View> : null}
            <PlanButton
              wide tone={look.button} label="Open layover" onPress={() => once(() => open(r.sessionId))} style={s.button}
              testID={`trip-running-layover-open-${r.sessionId}`} accessibilityLabel={`Open layover: ${title}`}
            />
          </View>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { gap: 12 },
  /** On the edges of the boarding pass that stands under it. */
  now: { marginHorizontal: 12, marginTop: 16 },
  apart: { marginHorizontal: SIDE, marginTop: 12 },
  panel: { padding: 22, borderRadius: corner.card },
  title: { ...voice.section },
  flights: { fontSize: 17, lineHeight: 24, fontWeight: '600', letterSpacing: -0.3 },
  said: { gap: 10, marginTop: 16 },
  urgent: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  mark: { marginTop: 2 },
  urgentText: { flex: 1, fontSize: 24, lineHeight: 29, fontWeight: '900', letterSpacing: -0.8, color: brand.ink },
  urgentMore: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.3 },
  detail: { fontSize: 15.5, lineHeight: 21, letterSpacing: -0.15, marginTop: 14 },
  starts: { fontWeight: '700' },
  leaves: { marginTop: 16 },
  button: { marginTop: 20 },
});
