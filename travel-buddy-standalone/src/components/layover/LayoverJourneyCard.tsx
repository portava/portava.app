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
import { Route } from 'lucide-react-native';
import { router } from 'expo-router';

import { color, radius, space, type as t } from '../../theme/tokens.ts';
import { showAlert } from '../../lib/showAlert.ts';
import { forThisAccount } from '../../services/forThisAccount.ts';
import type { LayoverSession } from '../../services/layover.ts';
import { keepsLast } from '../../features/trips/shared/tripApi.ts';
import {
  airportClock, candidateLink, isOff, letGoBy, linkedAgain, otherFlights, placementWords, timesApart, type FlightLink, type JourneyCandidate, type TripFlight,
} from '../../features/trips/layover/tripLayoverConnections.ts';
import { NEW_TIME, type LayoverJourneyState } from '../../features/trips/layover/useLayoverJourney.ts'; import { formatList, inOrder, isolate, joinSentences, tr } from '../../i18n/index.ts'; import { landsLine, leavesLine } from '../../features/trips/layover/flightNewsWords.ts';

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

const numbersOf = (flights: TripFlight[]): string | null => (flights.every((f) => f.designator) ? formatList(flights.map((f) => isolate(f.designator ?? ''))) : null); // null: a sentence without numbers
const arriving = (f: TripFlight): string => (!f.departureAirport ? f.designator ?? tr('layover.arrivingFlight') : f.designator ? tr('layover.flightFrom', { flight: f.designator, airport: f.departureAirport }) : tr('layover.flightFromUnnamed', { airport: f.departureAirport }));
const leaving = (f: TripFlight): string => (!f.arrivalAirport ? f.designator ?? tr('layover.onwardFlight') : f.designator ? tr('layover.flightTo', { flight: f.designator, airport: f.arrivalAirport }) : tr('layover.flightToUnnamed', { airport: f.arrivalAirport }));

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
    const leave = forThisAccount(() => { void journey.leave('leave', title ? tr('layover.layoverNoLongerPartOf', { trip: title }) : tr('layover.layoverNoLongerPartOfThatTrip')); });
    showAlert(title ? tr('layover.takeLayoverOutOf', { trip: title }) : tr('layover.takeLayoverOutOfThisTrip'), tr('layover.layoverKeepsTimesFlightsStay'), [
      { text: tr('layover.keepItInTheTrip'), style: 'cancel', onPress: answered },
      { text: tr('layover.takeItOut'), onPress: () => { answered(); leave(); } },
    ], { cancelable: true, onDismiss: answered });
  }

  if (read === undefined || read.state === 'off') return null;
  const failed = (
    <View style={styles.part} testID="layover-journey-unavailable">
      <Text style={styles.mute}>{tr('layover.couldntCheckLayoversTrip')}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('layover.checkLayoversTripAgain')} testID="layover-journey-retry" style={styles.btn} onPress={() => void refresh()}>
        <Text style={styles.btnText}>{tr('common.tryAgain')}</Text>
      </Pressable>
    </View>
  );
  const back = (id: string, title: string | null) => (
    <Pressable accessibilityRole="button" accessibilityLabel={title ? tr('layover.backToTripNamed', { trip: title }) : tr('layover.backToTrip')} testID="layover-journey-back-to-trip" style={styles.btn} onPress={() => openTrip(id)}>
      <Text style={styles.btnText}>{tr('layover.backToTrip')}</Text>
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
  if (!j.trip && offers.length === 0 && result === null) return null;

  const { arrivalFlight: from, departureFlight: to } = j;
  // "Not yet" is for a layover that can still get there.
  const placed = live || !['no_leg', 'not_linked', 'unknown'].includes(j.placement.status);
  // The person has just said when the next flight leaves, and the trip is being told: its old time is no difference.
  const differ = timesApart(j), apart = journey.telling ? { ...differ, departure: null } : differ, again = canTie && !warned && !journey.telling ? linkedAgain(j) : null;
  const clock = (iso: string | null) => airportClock(iso, timezone, place) ?? tr('layover.timeUnreadable');
  const button = (key: string, label: string, a11y: string, link: FlightLink) => (
    <Pressable
      accessibilityRole="button" accessibilityLabel={a11y} accessibilityState={{ disabled: sending !== null, busy: sending === key }}
      testID={`layover-journey-${key}`} style={[styles.btn, styles.primary]} disabled={sending !== null}
      onPress={() => void journey.attach(key, link)}
    >
      {sending === key ? <ActivityIndicator size="small" color="#fff" /> : <Text style={[styles.btnText, styles.primaryText]}>{label}</Text>}
    </Pressable>
  );

  // Said inside the suggestion that was pressed, as long as it is still one.
  const keyOf = (c: JourneyCandidate) => `attach-${c.arrivalSegment?.id ?? 'none'}-${c.departureSegment?.id ?? 'none'}`;
  const said = result ? <Text style={styles.line} accessibilityRole="alert" testID="layover-journey-notice">{result.text}</Text> : null;

  const offer = (c: JourneyCandidate) => {
    const { arrivalSegment: a, departureSegment: d } = c;
    const key = keyOf(c);
    const numbers = numbersOf([a, d].filter((f): f is TripFlight => f !== null));
    const gone = letGoBy(c, j), goneNumbers = numbersOf(gone);
    const other = c.tripId !== j.trip?.id;
    return (
      <View key={`${c.tripId}:${key}`} style={styles.offer} testID={`layover-journey-offer-${a?.id ?? 'none'}-${d?.id ?? 'none'}`}>
        {a ? <Text style={styles.line}>{!a.designator && a.departureAirport ? tr('layover.flightFromLandsTime', { airport: a.departureAirport, time: clock(a.bestKnownArrival.at) }) : landsLine(a.designator && arriving(a), clock(a.bestKnownArrival.at))}</Text> : null}
        {d ? <Text style={styles.line}>{!d.designator && d.arrivalAirport ? tr('layover.flightToLeavesTime', { airport: d.arrivalAirport, time: clock(d.bestKnownDeparture.at) }) : leavesLine(d.designator && leaving(d), clock(d.bestKnownDeparture.at))}</Text> : null}
        {other ? <Text style={styles.mute}>{joinSentences(c.tripTitle ? tr('layover.fromYourTrip', { trip: c.tripTitle }) : tr('layover.fromYourTripUnnamed'), j.trip && tr('layover.layoverMovesToThatTrip'))}</Text> : null}
        {gone.length > 0 ? <Text style={styles.mute}>{goneNumbers ? tr('layover.flightsNoLongerTied', { count: gone.length, flights: goneNumbers }) : tr(gone.length > 1 ? 'layover.bothFlightsNoLongerTied' : gone[0] === from ? 'layover.arrivingFlightNoLongerTied' : 'layover.nextFlightNoLongerTied')}</Text> : null}
        {button(key, tr('layover.attach'), numbers ? tr('layover.attachFlightsToLayover', { flights: numbers }) : tr(a && d ? 'layover.attachBothFlightsToLayover' : 'layover.attachThisFlightToLayover'), candidateLink(c))}
        {result?.by === key ? said : null}
      </View>
    );
  };

  return (
    <View style={styles.card} testID="layover-journey-card">
      <View style={styles.head}>
        <Route size={16} color={color.deep} />
        <Text style={styles.title}>{j.trip ? (j.trip.title ? tr('layover.partOfYourTripNamed', { trip: j.trip.title }) : tr('layover.partOfYourTrip')) : offers.length > 0 ? tr('layover.isLayoverPartOfTrip') : tr('layover.notPartOfATrip')}</Text>
      </View>
      {from || to ? (
        <Text style={styles.line} testID="layover-journey-flights">
          {inOrder(from ? arriving(from) : tr('layover.arrivingFlightNotKnown'), tr('layover.thisLayoverInRow'), to ? leaving(to) : tr('layover.nextFlightNotKnown'))}
        </Text>
      ) : null}
      {j.trip && placed ? <Text style={styles.mute} testID="layover-journey-placement">{joinSentences(placementWords(j.placement), j.placement.status === 'flight_removed' && tr('layover.layoverKeepsItsTimes'))}</Text> : null}
      {live ? [from, to].filter(isOff).map((f) => (
        <Text key={f.id} style={styles.line} testID={`layover-journey-off-${f.id}`}>{f.designator ? tr(f.status === 'cancelled' ? 'layover.flightIsCancelled' : 'layover.flightWasDiverted', { flight: f.designator }) : tr(f.status === 'cancelled' ? 'layover.thisFlightIsCancelled' : 'layover.thisFlightWasDiverted')}</Text>
      )) : null}
      {live && (apart.arrival || apart.departure) ? (
        <View style={styles.part} testID="layover-journey-times">
          <Text style={styles.strong}>{apart.arrival?.flight || apart.departure?.flight ? tr('layover.flightAndLayoverDiffer') : tr('layover.aFlightTimeIsMissing')}</Text>
          {apart.arrival && from ? <Text style={styles.line}>{landsLine(from.designator, apart.arrival.flight && clock(apart.arrival.flight))}</Text> : null}
          {apart.arrival ? <Text style={styles.line}>{tr('layover.layoverStartsTime', { time: clock(apart.arrival.layover) })}</Text> : null}
          {apart.departure && to ? <Text style={styles.line}>{leavesLine(to.designator, apart.departure.flight && clock(apart.departure.flight))}</Text> : null}
          {apart.departure ? <Text style={styles.line}>{tr('layover.layoverEndsTime', { time: clock(apart.departure.layover) })}</Text> : null}
          {again ? button('use-flight-times', tr('layover.useFlightsTimes'), tr('layover.useFlightsTimesForLayover'), again) : null}
        </View>
      ) : null}
      {offers.length > 0 ? (
        <View style={styles.part} testID="layover-journey-offers">
          <Text style={styles.strong}>{from || to ? tr('layover.otherFlightsThatFit') : tr('layover.flightsThatFit')}</Text>
          <Text style={styles.mute}>{tr('layover.whenAttachFlightTakesTimes')}</Text>
          {offers.map(offer)}
        </View>
      ) : j.trip && canTie && (!from || !to || isOff(from) || isOff(to)) ? <Text style={styles.mute} testID="layover-journey-no-offers">{tr('layover.addFlightsThenAttachHere')}</Text> : null}
      {offers.some((c) => keyOf(c) === result?.by) ? null : said}
      {stale ? failed : null}
      {j.trip ? back(j.trip.id, j.trip.title) : null}
      {j.trip && canTie ? (
        <Pressable
          accessibilityRole="button" accessibilityState={{ disabled: sending !== null, busy: sending === 'leave' }} testID="layover-journey-leave"
          style={styles.quiet} disabled={sending !== null} onPress={() => askToLeave(j.trip?.title ?? null)}
        >
          {sending === 'leave' ? <ActivityIndicator size="small" color={color.mute} /> : <Text style={styles.quietText}>{tr('layover.takeItOutOfThisTrip')}</Text>}
        </Pressable>
      ) : null}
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
  offer:       { gap: space.xs, marginTop: space.sm, paddingTop: space.md, borderTopWidth: 1, borderTopColor: color.haze },
  btn:         { alignSelf: 'flex-start', minHeight: 44, minWidth: 64, alignItems: 'center', justifyContent: 'center', paddingHorizontal: space.lg, paddingVertical: space.sm, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  btnText:     { ...t.small, color: color.ink, fontWeight: '600' },
  primary:     { backgroundColor: color.deep, borderColor: color.deep },
  primaryText: { color: '#fff' },
  quiet:       { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  quietText:   { ...t.small, color: color.mute, textDecorationLine: 'underline' },
});
