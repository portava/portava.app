/**
 * LayoverJourneyCard: the trip around this layover, and the way back to it.
 *
 * Which trip and which leg, the flight before and the flight after, all from GET /airport/sessions/:id/journey. When a
 * flight and the layover count with different times it says both and offers to take the flight's. When a flight is missing
 * it lists the flights the server found for it, and "Attach" ties the layover to exactly those.
 *
 * It has its own read, which the dashboard never waits for, and it sits below the return cards. The feature off, an older
 * server and somebody else's layover draw nothing. A read that failed says so and keeps the way back. When a layover is
 * over, only its trip and the way back are left.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { Route } from 'lucide-react-native';
import { router } from 'expo-router';

import { color, radius, space, type as t } from '../../theme/tokens.ts';
import type { LayoverSession } from '../../services/layover.ts';
import { useLatestRead } from '../../features/trips/shared/latestRead.ts';
import { keepsLast, mayBeStored, writeFailureText, type ApiRead } from '../../features/trips/shared/tripApi.ts';
import {
  airportClock, candidateLink, fetchLayoverJourney, isOff, letGoBy, linkedAgain, otherFlights, placementWords, tieLayoverToFlights, timesApart,
  type FlightLink, type JourneyCandidate, type LayoverJourney, type TripFlight,
} from '../../features/trips/layover/tripLayoverConnections.ts';

interface Props {
  sessionId: string;
  status: LayoverSession['status'];
  /** The trip as the layover itself names it, for the way back when this card's own read failed. */
  tripId: string | null;
  timezone: string | null;
  /** What to call the airport's time: its city, or its code. */
  place: string | null;
  /** Changes when the dashboard was read again. */
  refreshKey?: number;
  /** The layover has, or may have, other times now: everything on the dashboard follows from them. */
  onChanged?: () => void;
  /** Test seams. */
  load?: typeof fetchLayoverJourney;
  tie?: typeof tieLayoverToFlights;
  openTrip?: (tripId: string) => void;
}

const nameOf = (f: TripFlight): string => f.designator ?? 'Flight';
const arriving = (f: TripFlight): string => `${nameOf(f)}${f.departureAirport ? ` from ${f.departureAirport}` : ''}`;
const leaving = (f: TripFlight): string => `${nameOf(f)}${f.arrivalAirport ? ` to ${f.arrivalAirport}` : ''}`;

/** Back to the trip that is under this screen when there is one, instead of another copy of it on top. */
const backToTrip = (tripId: string): void => router.dismissTo(`/trip/${encodeURIComponent(tripId)}` as any);

/** One card per layover: nothing that was read, sent or said for one can show up on the next. */
export function LayoverJourneyCard(props: Props) {
  return <Journey key={props.sessionId} {...props} />;
}

function Journey({
  sessionId, status, tripId, timezone, place, refreshKey = 0, onChanged,
  load = fetchLayoverJourney, tie = tieLayoverToFlights, openTrip = backToTrip,
}: Props) {
  const [read, setRead] = useState<ApiRead<LayoverJourney> | undefined>(undefined);
  /** The newest read failed, and what is shown is from before it. */
  const [stale, setStale] = useState(false);
  const [sending, setSending] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Set at once, so that the second of two quick taps finds it.
  const busy = useRef(false);

  const begin = useLatestRead();
  const run = useCallback(async () => {
    const current = begin();
    const answer = await load(sessionId).catch((e: unknown): ApiRead<LayoverJourney> => ({ state: 'unavailable', detail: e instanceof Error ? e.message : 'unexpected error' }));
    if (!current()) return;
    setRead((last) => (keepsLast(answer) && last?.state === 'ok' ? last : answer));
    setStale(keepsLast(answer));
  }, [sessionId, load, begin]);
  useEffect(() => { void run(); }, [run, refreshKey]);

  async function send(key: string, link: FlightLink) {
    if (busy.current) return;
    busy.current = true;
    setSending(key);
    setNotice(null);
    const w = await tie(sessionId, link);
    busy.current = false;
    setSending(null);
    setNotice(w.state === 'done' ? 'Saved. This layover now has the flight’s times.' : writeFailureText(w));
    if (w.state === 'done') {
      begin(); // a read that was asked for before this change is older than it
      setRead({ state: 'ok', data: w.data });
      setStale(false);
    } else void run(); // a refusal can mean that a flight changed or went meanwhile
    if (w.state === 'done' || mayBeStored(w)) onChanged?.();
  }

  if (read === undefined || read.state === 'off') return null;
  const failed = (
    <View style={styles.part} testID="layover-journey-unavailable">
      <Text style={styles.mute}>We couldn&apos;t check this layover&apos;s trip just now.</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Check this layover's trip again" testID="layover-journey-retry" style={styles.btn} onPress={() => void run()}>
        <Text style={styles.btnText}>Try again</Text>
      </Pressable>
    </View>
  );
  const back = (id: string, title: string | null) => (
    <Pressable accessibilityRole="button" accessibilityLabel={title ? `Back to trip ${title}` : 'Back to trip'} testID="layover-journey-back-to-trip" style={styles.btn} onPress={() => openTrip(id)}>
      <Text style={styles.btnText}>Back to trip</Text>
    </Pressable>
  );

  if (read.state === 'unavailable') {
    // Not found is somebody else's layover, or a server that does not know the question yet. Neither is a failure to report.
    if (!keepsLast(read)) return null;
    return <View style={styles.card} testID="layover-journey-card">{failed}{tripId ? back(tripId, null) : null}</View>;
  }

  const j = read.data;
  const live = status === 'active' || status === 'returning', canTie = status === 'active';
  const offers = canTie ? otherFlights(j) : [];
  if (!j.trip && offers.length === 0) return null;

  const { arrivalFlight: from, departureFlight: to } = j;
  // "Not yet" is for a layover that can still get there.
  const placed = live || !['no_leg', 'not_linked', 'unknown'].includes(j.placement.status);
  const apart = timesApart(j), again = canTie ? linkedAgain(j) : null;
  const clock = (iso: string | null) => airportClock(iso, timezone, place) ?? 'at a time we cannot read';
  const button = (key: string, label: string, a11y: string, link: FlightLink) => (
    <Pressable
      accessibilityRole="button" accessibilityLabel={a11y} accessibilityState={{ disabled: sending !== null, busy: sending === key }}
      testID={`layover-journey-${key}`} style={[styles.btn, styles.primary]} disabled={sending !== null} onPress={() => void send(key, link)}
    >
      {sending === key ? <ActivityIndicator size="small" color="#fff" /> : <Text style={[styles.btnText, styles.primaryText]}>{label}</Text>}
    </Pressable>
  );

  const offer = (c: JourneyCandidate) => {
    const { arrivalSegment: a, departureSegment: d } = c;
    const key = `attach-${a?.id ?? 'none'}-${d?.id ?? 'none'}`;
    const names = [a, d].filter((f): f is TripFlight => f !== null).map(nameOf).join(' and ');
    const gone = letGoBy(c, j).map(nameOf);
    const other = c.tripId !== j.trip?.id;
    return (
      <View key={`${c.tripId}:${key}`} style={styles.part} testID={`layover-journey-offer-${a?.id ?? 'none'}-${d?.id ?? 'none'}`}>
        {a ? <Text style={styles.line}>{arriving(a)} lands {clock(a.bestKnownArrival.at)}</Text> : null}
        {d ? <Text style={styles.line}>{leaving(d)} leaves {clock(d.bestKnownDeparture.at)}</Text> : null}
        {other ? <Text style={styles.mute}>From your trip{c.tripTitle ? ` ${c.tripTitle}` : ''}.{j.trip ? ' The layover moves to that trip.' : ''}</Text> : null}
        {gone.length > 0 ? <Text style={styles.mute}>{gone.join(' and ')} will no longer be tied to this layover.</Text> : null}
        {button(key, 'Attach', `Attach ${names} to this layover`, candidateLink(c))}
      </View>
    );
  };

  return (
    <View style={styles.card} testID="layover-journey-card">
      <View style={styles.head}>
        <Route size={16} color={color.deep} />
        <Text style={styles.title}>{j.trip ? `Part of your trip${j.trip.title ? `: ${j.trip.title}` : ''}` : 'Is this layover part of a trip?'}</Text>
      </View>
      {from || to ? (
        <Text style={styles.line} testID="layover-journey-flights">
          {from ? arriving(from) : 'Arriving flight not known'} → this layover → {to ? leaving(to) : 'next flight not known'}
        </Text>
      ) : null}
      {j.trip && placed ? <Text style={styles.mute} testID="layover-journey-placement">{placementWords(j.placement)}{j.placement.status === 'flight_removed' ? ' The layover keeps its times.' : ''}</Text> : null}
      {live ? [from, to].filter(isOff).map((f) => (
        <Text key={f.id} style={styles.line} testID={`layover-journey-off-${f.id}`}>{nameOf(f)} {f.status === 'cancelled' ? 'is cancelled.' : 'was diverted.'}</Text>
      )) : null}
      {live && (apart.arrival || apart.departure) ? (
        <View style={styles.part} testID="layover-journey-times">
          <Text style={styles.strong}>{apart.arrival?.flight || apart.departure?.flight ? 'The flight and this layover have different times' : 'A flight time is missing'}</Text>
          {apart.arrival && from ? <Text style={styles.line}>{from.designator ?? 'Your flight'} {apart.arrival.flight ? `lands ${clock(apart.arrival.flight)}` : 'has no landing time yet'}</Text> : null}
          {apart.arrival ? <Text style={styles.line}>This layover starts {clock(apart.arrival.layover)}</Text> : null}
          {apart.departure && to ? <Text style={styles.line}>{to.designator ?? 'Your next flight'} {apart.departure.flight ? `leaves ${clock(apart.departure.flight)}` : 'has no departure time yet'}</Text> : null}
          {apart.departure ? <Text style={styles.line}>This layover ends {clock(apart.departure.layover)}</Text> : null}
          {again ? button('use-flight-times', 'Use the flight’s times', 'Use the flight’s times for this layover', again) : null}
        </View>
      ) : null}
      {offers.length > 0 ? (
        <View style={styles.part} testID="layover-journey-offers">
          <Text style={styles.strong}>{from || to ? 'Other flights that fit this layover' : 'Flights that fit this layover'}</Text>
          <Text style={styles.mute}>When you attach a flight, this layover takes its times.</Text>
          {offers.map(offer)}
        </View>
      ) : canTie && (!from || !to || isOff(from) || isOff(to)) ? <Text style={styles.mute} testID="layover-journey-no-offers">Add your flights to the trip, and you can attach them here.</Text> : null}
      {notice ? <Text style={styles.line} accessibilityRole="alert" testID="layover-journey-notice">{notice}</Text> : null}
      {stale ? failed : null}
      {j.trip ? back(j.trip.id, j.trip.title) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card:        { backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, paddingHorizontal: space.lg, paddingVertical: space.md, gap: space.sm },
  head:        { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  title:       { ...t.bodyStrong, color: color.ink, flex: 1 },
  strong:      { ...t.small, color: color.ink, fontWeight: '700' },
  line:        { ...t.small, color: color.ink },
  mute:        { ...t.small, color: color.mute },
  part:        { gap: space.xs },
  btn:         { alignSelf: 'flex-start', minHeight: 44, minWidth: 64, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg, borderRadius: radius.pill, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  btnText:     { ...t.small, color: color.ink, fontWeight: '600' },
  primary:     { backgroundColor: color.deep, borderColor: color.deep },
  primaryText: { color: '#fff' },
});
