/**
 * LayoverJourneyCard: the trip around this layover, and the way back to it.
 *
 * Which trip and which leg, the flight before and the flight after, all from GET /airport/sessions/:id/journey. When a
 * flight and the layover count with different times it says both and offers to take the flight's. When a flight is missing
 * it lists the flights the server found for it, and "Attach" ties the layover to exactly those. "Take it out of this trip"
 * undoes that, after a question; the answer lists the same flights, so that is easily undone.
 *
 * The read is the page's (useLayoverJourney), shared with the warning at the top, and the dashboard never waits for it. The
 * card sits below the return cards. The feature off, an older server and somebody else's layover draw nothing. A read that
 * failed says so and keeps the way back. When a layover is over, only its trip and the way back are left.
 */
import React, { useRef } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';

import { brand } from '../../theme/brand.ts';
import { lay, press } from './layoverKit.tsx';
import { showAlert } from '../../lib/showAlert.ts';
import { forThisAccount } from '../../services/forThisAccount.ts';
import type { LayoverSession } from '../../services/layover.ts';
import { keepsLast } from '../../features/trips/shared/tripApi.ts';
import {
  airportClock, candidateLink, isOff, letGoBy, linkedAgain, otherFlights, placementWords, timesApart, type FlightLink, type JourneyCandidate, type TripFlight,
} from '../../features/trips/layover/tripLayoverConnections.ts';
import { NEW_TIME, type LayoverJourneyState } from '../../features/trips/layover/useLayoverJourney.ts';

interface Props {
  journey: LayoverJourneyState;
  status: LayoverSession['status'];
  /** The trip as the layover itself names it, for the way back when this card's own read failed. */
  tripId: string | null;
  timezone: string | null;
  /** What to call the airport's time: its city, or its code. */
  place: string | null;
  /** The warning at the top of the page stands, and offers the flight's times already. */
  warned?: boolean;
  /** Test seam. */
  openTrip?: (tripId: string) => void;
}

const nameOf = (f: TripFlight): string => f.designator ?? 'Flight';
const arriving = (f: TripFlight): string => `${nameOf(f)}${f.departureAirport ? ` from ${f.departureAirport}` : ''}`;
const leaving = (f: TripFlight): string => `${nameOf(f)}${f.arrivalAirport ? ` to ${f.arrivalAirport}` : ''}`;

/** Back to the trip that is under this screen when there is one, instead of another copy of it on top. */
const backToTrip = (tripId: string): void => router.dismissTo(`/trip/${encodeURIComponent(tripId)}` as any);

export function LayoverJourneyCard({ journey, status, tripId, timezone, place, warned = false, openTrip = backToTrip }: Props) {
  const { read, stale, sending, refresh } = journey;
  // What came of a change made in the warning is said there.
  const result = journey.result && journey.result.by !== NEW_TIME ? journey.result : null;
  // Set at once, so that two quick taps ask one question.
  const asking = useRef(false);

  function askToLeave(title: string | null) {
    if (sending !== null || asking.current) return;
    asking.current = true;
    const answered = () => { asking.current = false; };
    const leave = forThisAccount(() => { void journey.leave('leave', `Done. This layover is no longer part of ${title ?? 'that trip'}.`); });
    showAlert(`Take this layover out of ${title ?? 'this trip'}?`, 'It keeps its times. Your flights stay in the trip.', [
      { text: 'Keep it in the trip', style: 'cancel', onPress: answered },
      { text: 'Take it out', onPress: () => { answered(); leave(); } },
    ], { cancelable: true, onDismiss: answered });
  }

  if (read === undefined || read.state === 'off') return null;
  const failed = (
    <View style={styles.part} testID="layover-journey-unavailable">
      <Text style={lay.quiet}>We couldn&apos;t check this layover&apos;s trip just now.</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Check this layover's trip again" testID="layover-journey-retry" style={press(lay.button, lay.start)} onPress={() => void refresh()}>
        <Text style={lay.buttonText}>Try again</Text>
      </Pressable>
    </View>
  );
  const back = (id: string, title: string | null) => (
    <Pressable accessibilityRole="button" accessibilityLabel={title ? `Back to trip ${title}` : 'Back to trip'} testID="layover-journey-back-to-trip" style={press(lay.second, lay.start)} onPress={() => openTrip(id)}>
      <Text style={lay.secondText}>Back to trip</Text>
    </Pressable>
  );

  if (read.state === 'unavailable') {
    // Not found is somebody else's layover, or a server that does not know the question yet. Neither is a failure to report.
    if (!keepsLast(read)) return null;
    return <View style={lay.panel} testID="layover-journey-card">{failed}{tripId ? back(tripId, null) : null}</View>;
  }

  const j = read.data;
  const live = status === 'active' || status === 'returning', canTie = status === 'active';
  const offers = canTie ? otherFlights(j) : [];
  if (!j.trip && offers.length === 0 && result === null) return null;

  const { arrivalFlight: from, departureFlight: to } = j;
  // "Not yet" is for a layover that can still get there.
  const placed = live || !['no_leg', 'not_linked', 'unknown'].includes(j.placement.status);
  // The person has just said when the next flight leaves, and the trip is being told: its old time is no difference.
  const differ = timesApart(j), apart = journey.telling ? { ...differ, departure: null } : differ, again = canTie && !warned && !journey.telling ? linkedAgain(j) : null;
  const clock = (iso: string | null) => airportClock(iso, timezone, place) ?? 'at a time we cannot read';
  const button = (key: string, label: string, a11y: string, link: FlightLink) => (
    <Pressable
      accessibilityRole="button" accessibilityLabel={a11y} accessibilityState={{ disabled: sending !== null, busy: sending === key }}
      testID={`layover-journey-${key}`} style={press(lay.button, lay.start, sending !== null && sending !== key && lay.off)} disabled={sending !== null}
      onPress={() => void journey.attach(key, link)}
    >
      {sending === key ? <ActivityIndicator size="small" color={brand.paper} /> : <Text style={lay.buttonText}>{label}</Text>}
    </Pressable>
  );

  // Said inside the suggestion that was pressed, as long as it is still one.
  const keyOf = (c: JourneyCandidate) => `attach-${c.arrivalSegment?.id ?? 'none'}-${c.departureSegment?.id ?? 'none'}`;
  const said = result ? <Text style={lay.body} accessibilityRole="alert" testID="layover-journey-notice">{result.text}</Text> : null;

  const offer = (c: JourneyCandidate) => {
    const { arrivalSegment: a, departureSegment: d } = c;
    const key = keyOf(c);
    const names = [a, d].filter((f): f is TripFlight => f !== null).map(nameOf).join(' and ');
    const gone = letGoBy(c, j).map(nameOf);
    const other = c.tripId !== j.trip?.id;
    return (
      <View key={`${c.tripId}:${key}`} style={styles.offer} testID={`layover-journey-offer-${a?.id ?? 'none'}-${d?.id ?? 'none'}`}>
        {a ? <Text style={lay.body}>{arriving(a)} lands {clock(a.bestKnownArrival.at)}</Text> : null}
        {d ? <Text style={lay.body}>{leaving(d)} leaves {clock(d.bestKnownDeparture.at)}</Text> : null}
        {other ? <Text style={lay.quiet}>From your trip{c.tripTitle ? ` ${c.tripTitle}` : ''}.{j.trip ? ' The layover moves to that trip.' : ''}</Text> : null}
        {gone.length > 0 ? <Text style={lay.quiet}>{gone.join(' and ')} will no longer be tied to this layover.</Text> : null}
        {button(key, 'Attach', `Attach ${names} to this layover`, candidateLink(c))}
        {result?.by === key ? said : null}
      </View>
    );
  };

  return (
    <View style={lay.panel} testID="layover-journey-card">
      <View style={lay.head}>
        <Text style={lay.title}>{j.trip ? `Part of your trip${j.trip.title ? `: ${j.trip.title}` : ''}` : offers.length > 0 ? 'Is this layover part of a trip?' : 'Not part of a trip'}</Text>
      </View>
      {from || to ? (
        <Text style={lay.body} testID="layover-journey-flights">
          {from ? arriving(from) : 'Arriving flight not known'} → this layover → {to ? leaving(to) : 'next flight not known'}
        </Text>
      ) : null}
      {j.trip && placed ? <Text style={lay.quiet} testID="layover-journey-placement">{placementWords(j.placement)}{j.placement.status === 'flight_removed' ? ' The layover keeps its times.' : ''}</Text> : null}
      {live ? [from, to].filter(isOff).map((f) => (
        <Text key={f.id} style={lay.body} testID={`layover-journey-off-${f.id}`}>{nameOf(f)} {f.status === 'cancelled' ? 'is cancelled.' : 'was diverted.'}</Text>
      )) : null}
      {live && (apart.arrival || apart.departure) ? (
        <View style={styles.part} testID="layover-journey-times">
          <Text style={lay.lead}>{apart.arrival?.flight || apart.departure?.flight ? 'The flight and this layover have different times' : 'A flight time is missing'}</Text>
          {apart.arrival && from ? <Text style={lay.body}>{from.designator ?? 'Your flight'} {apart.arrival.flight ? `lands ${clock(apart.arrival.flight)}` : 'has no landing time yet'}</Text> : null}
          {apart.arrival ? <Text style={lay.body}>This layover starts {clock(apart.arrival.layover)}</Text> : null}
          {apart.departure && to ? <Text style={lay.body}>{to.designator ?? 'Your next flight'} {apart.departure.flight ? `leaves ${clock(apart.departure.flight)}` : 'has no departure time yet'}</Text> : null}
          {apart.departure ? <Text style={lay.body}>This layover ends {clock(apart.departure.layover)}</Text> : null}
          {again ? button('use-flight-times', 'Use the flight’s times', 'Use the flight’s times for this layover', again) : null}
        </View>
      ) : null}
      {offers.length > 0 ? (
        <View style={styles.part} testID="layover-journey-offers">
          <Text style={lay.lead}>{from || to ? 'Other flights that fit this layover' : 'Flights that fit this layover'}</Text>
          <Text style={lay.quiet}>When you attach a flight, this layover takes its times.</Text>
          {offers.map(offer)}
        </View>
      ) : j.trip && canTie && (!from || !to || isOff(from) || isOff(to)) ? <Text style={lay.quiet} testID="layover-journey-no-offers">Add your flights to the trip, and you can attach them here.</Text> : null}
      {offers.some((c) => keyOf(c) === result?.by) ? null : said}
      {stale ? failed : null}
      {j.trip ? back(j.trip.id, j.trip.title) : null}
      {j.trip && canTie ? (
        <Pressable
          accessibilityRole="button" accessibilityLabel="Take it out of this trip" accessibilityState={{ disabled: sending !== null, busy: sending === 'leave' }} testID="layover-journey-leave"
          style={press(lay.second, lay.start, styles.quiet)} disabled={sending !== null} onPress={() => askToLeave(j.trip?.title ?? null)}
        >
          {sending === 'leave' ? <ActivityIndicator size="small" color={brand.ink} /> : <Text style={lay.secondText}>Take it out of this trip</Text>}
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  part:        { gap: 9 },
  offer:       { ...lay.inset, gap: 9 },
  quiet:       { backgroundColor: 'transparent', paddingHorizontal: 4 },
});
