/**
 * The trip's flights, also the ones that make no connection, with what can be done about them: change the planned times,
 * take the flight out of the trip, or say which leg it belongs to.
 *
 * The first two are offered only where the server accepts them: to the person who entered the flight, and to the trip's
 * owner and co-hosts. Removing asks first, in words that are the same whether or not anybody has a layover on the flight.
 * After either, the trip is read again, and what became of the person's own layover is said. Never that somebody else has
 * one.
 *
 * Legs are the crew's shared plan, so anybody on the trip may choose one. A flight in a connection gets its leg there and
 * not here as well; here is the place for the others, such as the one flight a layover typed by hand can be tied to.
 *
 * Opened on a tap, because the page above has plenty to read already. Times are the airports' own: each airport's zone is
 * looked up when the list opens, and a time whose zone is not known is shown in UTC and says so.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { showAlert } from '../../../lib/showAlert.ts';
import { forThisAccount } from '../../../services/forThisAccount.ts';
import { color, radius, space, type as t } from '../../../theme/tokens.ts';
import { useLatestRead } from '../shared/latestRead.ts';
import { intentKey, keepsLast, writeFailureText, type ApiRead } from '../shared/tripApi.ts';
import {
  airportClock, airportWallTime, airportZone, changeTripFlightTimes, fetchTripFlights, flightRemovedWords, flightTimesChange, oneFlight, mayHaveMovedMine, removeTripFlight,
  timesSavedWords, type FlightTimes, type LayoverConnection, type TripFlight, type TripLeg,
} from './tripLayoverConnections.ts';
import { TripLayoverLegControl } from './TripLayoverLegControl.tsx';
import { renewReturnAlerts } from '../../../components/layover/layoverReturnAlerts.ts';
import { getLayoverOverview } from '../../../services/layover.ts'; import { inOrder, isolate, labelled, tr } from '../../../i18n/index.ts'; import { ltrInput } from '../../../i18n/direction.ts'; import { dotted } from '../../../lib/inLine.ts';

interface Props {
  tripId: string;
  /** Who is looking, and whether they are the trip's owner or a co-host. */
  currentUserId?: string | null;
  isHost?: boolean;
  /** The trip's legs and connections, as the page has read them. */
  legs?: TripLeg[] | null;
  connections?: LayoverConnection[];
  /** The person's own layovers on this trip. */
  ownLayovers?: string[];
  /** Changes when a flight was added on the card, so that an open list has it. */
  refreshKey?: number;
  /** A flight was, or may have been, changed or removed: read the connections again. */
  onChanged?: () => void;
  /** Test seams. */
  load?: typeof fetchTripFlights;
  change?: typeof changeTripFlightTimes;
  remove?: typeof removeTripFlight;
  zoneOf?: typeof airportZone;
}

/** null: asked for, and not known. */
type Zones = Record<string, string | null>;
/** `typed`: the fields that were touched. The other ones show the flight's own time, also when that is known only later. */
interface Editing { id: string; typed: Partial<FlightTimes>; key: string }

const nameOf = (f: TripFlight): string => f.designator ?? tr('layover.thisFlight');
const routeOf = (f: TripFlight): string => inOrder(f.departureAirport ?? '?', f.arrivalAirport ?? '?');

export function TripFlightsList({
  tripId, currentUserId = null, isHost = false, legs, connections = [], ownLayovers = [], refreshKey = 0, onChanged,
  load = fetchTripFlights, change = changeTripFlightTimes, remove = removeTripFlight, zoneOf = airportZone,
}: Props) {
  const [open, setOpen] = useState(false);
  const [read, setRead] = useState<ApiRead<{ segments: TripFlight[] }> | undefined>(undefined);
  /** The newest read failed, and what is shown is from before it. */
  const [stale, setStale] = useState(false);
  const [zones, setZones] = useState<Zones>({});
  const [editing, setEditing] = useState<Editing | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [writing, setWriting] = useState<string | null>(null);
  /** What became of a change, said at its flight. Without an id, or once that flight is not in the list, it stands above it. */
  const [notice, setNotice] = useState<{ id: string | null; name: string; text: string } | null>(null);
  /** The phone may still hold "Head back" alerts for the old times. */
  const [oldAlerts, setOldAlerts] = useState(false);
  // Set at once, so that the second of two quick taps finds it. `asking`: the question before a removal is on screen.
  const busy = useRef(false);
  const asking = useRef(false);
  const removal = useRef<{ id: string; key: string } | null>(null);
  const known = useRef<Zones>({});

  const begin = useLatestRead();
  const run = useCallback(async () => {
    const current = begin();
    const answer = await load(tripId).catch((e: unknown): ApiRead<{ segments: TripFlight[] }> => ({ state: 'unavailable', detail: e instanceof Error ? e.message : tr('itinerary.unexpectedError') }));
    if (!current()) return;
    setRead((last) => (keepsLast(answer) && last?.state === 'ok' ? last : answer));
    setStale(keepsLast(answer));
    if (answer.state !== 'ok') return;
    // Each airport once: a zone that was found is not asked for again when the list is read again.
    const airports = [...new Set(answer.data.segments.flatMap((f) => [f.departureAirport, f.arrivalAirport]))].filter((a): a is string => !!a && !known.current[a]);
    const found = await Promise.all(airports.map(async (a) => [a, await zoneOf(a).catch(() => null)] as const));
    if (!current()) return;
    known.current = { ...known.current, ...Object.fromEntries(found) };
    setZones(known.current);
  }, [tripId, load, zoneOf, begin]);
  useEffect(() => { if (open) void run(); }, [open, run, refreshKey]);

  const settled = (f: TripFlight, text: string, gone = false) => { busy.current = false; setWriting(null); setNotice({ id: gone ? null : f.id, name: nameOf(f), text }); };

  const plannedAt = (f: TripFlight): FlightTimes => ({
    departureLocal: airportWallTime(f.scheduledDepartureAt, zones[f.departureAirport ?? '']),
    arrivalLocal: airportWallTime(f.scheduledArrivalAt, zones[f.arrivalAirport ?? '']),
  });

  function edit(f: TripFlight) {
    setNotice(null); setProblem(null);
    setEditing({ id: f.id, typed: {}, key: intentKey('trip-flight-times') });
  }

  async function saveTimes(f: TripFlight, e: Editing) {
    if (busy.current) return;
    const was = plannedAt(f), next = flightTimesChange({ ...was, ...e.typed }, was, { ...f, departureZone: zones[f.departureAirport ?? ''], arrivalZone: zones[f.arrivalAirport ?? ''] });
    setProblem(next.ok ? null : next.problem);
    if (!next.ok) return;
    busy.current = true;
    setWriting(f.id); setNotice(null);
    const w = await change(tripId, f.id, next.times, e.key);
    settled(f, w.state === 'done' ? timesSavedWords(w.data) : writeFailureText(w));
    if (mayHaveMovedMine(w)) void renewReturnAlerts(ownLayovers, getLayoverOverview).then((all) => setOldAlerts(!all));
    if (w.state === 'refused' && w.status !== 404) return; // a flight that somebody else removed goes from the list
    if (w.state === 'done') setEditing(null);
    void run();
    onChanged?.();
  }

  async function removeNow(f: TripFlight) {
    if (busy.current) return;
    busy.current = true;
    if (removal.current?.id !== f.id) removal.current = { id: f.id, key: intentKey('trip-flight-remove') };
    setWriting(f.id); setNotice(null); setEditing(null);
    const w = await remove(tripId, f.id, removal.current.key);
    settled(f, w.state === 'done' ? flightRemovedWords(f.designator, w.data) : writeFailureText(w), w.state === 'done');
    if (w.state !== 'unavailable') removal.current = null;
    if (w.state === 'refused' && w.status !== 404) return; // a flight that somebody else removed goes from the list
    if (w.state === 'done') setRead((last) => (last?.state === 'ok' ? { state: 'ok', data: { segments: last.data.segments.filter((x) => x.id !== f.id) } } : last));
    void run();
    onChanged?.();
  }

  function askToRemove(f: TripFlight) {
    if (busy.current || asking.current) return;
    asking.current = true;
    const answered = () => { asking.current = false; }, removeIt = forThisAccount(() => { void removeNow(f); });
    showAlert(f.designator ? tr('layover.removeFlightQuestion', { flight: f.designator }) : tr('layover.removeThisFlightQuestion'), tr('layover.removingFlightGoesForEverybody'), [
      { text: tr('layover.keepFlight'), style: 'cancel', onPress: answered },
      { text: tr('layover.removeFlight'), style: 'destructive', onPress: () => { answered(); removeIt(); } },
    ], { cancelable: true, onDismiss: answered });
  }

  const field = (f: TripFlight, e: Editing, end: keyof FlightTimes, label: string) => (
    <View>
      <Text style={s.label}>{label}</Text>
      <TextInput
        value={e.typed[end] ?? plannedAt(f)[end]} placeholder={tr('time.dateAndTimeHint')} placeholderTextColor={color.mute} autoCorrect={false} maxLength={16} style={[s.input, ltrInput()]}
        onChangeText={(v) => { setProblem(null); setEditing({ ...e, typed: { ...e.typed, [end]: v }, key: intentKey('trip-flight-times') }); }}
        testID={`trip-flight-${f.id}-${end}`} accessibilityLabel={labelled(nameOf(f), label)}
      />
    </View>
  );

  const times = (f: TripFlight, which: 'planned' | 'latest') => {
    const [from, to] = [f.departureAirport ?? '', f.arrivalAirport ?? ''];
    // A zone still being looked up is not the same as one that is not known: until then no time is shown.
    if ([from, to].some((a) => a !== '' && !(a in zones))) return null;
    const leaves = airportClock(which === 'planned' ? f.scheduledDepartureAt : f.bestKnownDeparture?.basis === 'estimated' ? f.bestKnownDeparture.at : null, zones[from], from);
    const lands = airportClock(which === 'planned' ? f.scheduledArrivalAt : f.bestKnownArrival?.basis === 'estimated' ? f.bestKnownArrival.at : null, zones[to], to);
    if (leaves && lands) return tr(which === 'planned' ? 'layover.plannedLeavesLands' : 'layover.latestLeavesLands', { leaves, lands });
    return leaves ? tr(which === 'planned' ? 'layover.plannedLeaves' : 'layover.latestLeaves', { leaves }) : lands ? tr(which === 'planned' ? 'layover.plannedLands' : 'layover.latestLands', { lands }) : null;
  };

  const connected = new Set(connections.flatMap((c) => [c.arrivalSegment.id, c.departureSegment.id]));
  const row = (f: TripFlight) => {
    const mayChange = isHost || (!!currentUserId && f.createdBy === currentUserId);
    const planned = times(f, 'planned'), latest = times(f, 'latest');
    const mine = editing?.id === f.id ? editing : null;
    const sending = writing === f.id;
    return (
      <View key={f.id} style={s.flight} testID={`trip-flight-${f.id}`}>
        <Text style={s.title}>{dotted(f.designator ?? tr('layover.flightUnnamed'), routeOf(f), f.status === 'cancelled' && tr('layover.cancelled'))}</Text>
        {planned ? <Text style={s.detail} testID={`trip-flight-planned-${f.id}`}>{planned}</Text> : null}
        {latest ? <Text style={s.detail} testID={`trip-flight-latest-${f.id}`}>{latest}</Text> : null}
        {legs?.length && !connected.has(f.id) ? <TripLayoverLegControl tripId={tripId} of={oneFlight(f, legs)} legs={legs} onSaved={() => { void run(); onChanged?.(); }} /> : null}
        {mine ? (
          <View testID={`trip-flight-times-${f.id}`}>
            {field(f, mine, 'departureLocal', f.departureAirport ? tr('layover.leavesLocalTimeAt', { airport: f.departureAirport }) : tr('layover.leavesLocalTimeThatAirport'))}
            {field(f, mine, 'arrivalLocal', f.arrivalAirport ? tr('layover.landsLocalTimeAt', { airport: f.arrivalAirport }) : tr('layover.landsLocalTimeThatAirport'))}
            <Text style={s.detail}>{tr('layover.timeLeftEmptyStays')}</Text>
            {problem ? <Text style={s.problem} accessibilityRole="alert" testID={`trip-flight-times-problem-${f.id}`}>{problem}</Text> : null}
            <View style={s.buttons}>
              <Pressable
                onPress={() => void saveTimes(f, mine)} disabled={writing !== null} style={[s.button, s.primary]} testID={`trip-flight-times-save-${f.id}`}
                accessibilityRole="button" accessibilityLabel={f.designator ? tr('layover.saveTimesOf', { flight: f.designator }) : tr('layover.saveTimesOfThisFlight')} accessibilityState={{ disabled: writing !== null, busy: sending }}
              >
                {sending ? <ActivityIndicator size="small" color="#fff" /> : <Text style={[s.buttonText, s.primaryText]}>{tr('layover.saveTimes')}</Text>}
              </Pressable>
              <Pressable onPress={() => { setEditing(null); setProblem(null); }} disabled={writing !== null} style={s.button} testID={`trip-flight-times-cancel-${f.id}`} accessibilityRole="button" accessibilityState={{ disabled: writing !== null }}>
                <Text style={s.buttonText}>{tr('common.cancel')}</Text>
              </Pressable>
            </View>
          </View>
        ) : mayChange ? (
          <View style={s.buttons}>
            <Pressable
              onPress={() => edit(f)} disabled={writing !== null} style={s.button} testID={`trip-flight-edit-${f.id}`}
              accessibilityRole="button" accessibilityLabel={f.designator ? tr('layover.changeTimesOf', { flight: f.designator }) : tr('layover.changeTimesOfThisFlight')} accessibilityState={{ disabled: writing !== null }}
            >
              <Text style={s.buttonText}>{tr('layover.changeTimes')}</Text>
            </Pressable>
            <Pressable
              onPress={() => askToRemove(f)} disabled={writing !== null} style={s.button} testID={`trip-flight-remove-${f.id}`}
              accessibilityRole="button" accessibilityLabel={f.designator ? tr('layover.removeFlightFromTrip', { flight: f.designator }) : tr('layover.removeThisFlightFromTrip')} accessibilityState={{ disabled: writing !== null, busy: sending }}
            >
              {sending ? <ActivityIndicator size="small" color={color.signalStrong} /> : <Text style={[s.buttonText, { color: color.signalStrong }]}>{tr('common.remove')}</Text>}
            </Pressable>
          </View>
        ) : null}
        {notice?.id === f.id ? <Text style={s.problem} accessibilityRole="alert" testID={`trip-flight-notice-${f.id}`}>{notice.text}</Text> : null}
      </View>
    );
  };

  const listed = read?.state === 'ok' && read.data.segments.some((f) => f.id === notice?.id);
  const above = notice === null || listed ? null : notice.id === null ? notice.text : labelled(isolate(notice.name), notice.text);
  return (
    <View style={s.wrap}>
      <Pressable onPress={() => setOpen((v) => !v)} style={s.button} testID="trip-flights-toggle" accessibilityRole="button" accessibilityState={{ expanded: open }}>
        <Text style={s.buttonText}>{open ? tr('layover.hideFlights') : tr('layover.flightsOnThisTrip')}</Text>
      </Pressable>
      {open && above ? <Text style={s.problem} accessibilityRole="alert" testID="trip-flights-notice">{above}</Text> : null}
      {open && oldAlerts ? <Text style={s.problem} accessibilityRole="alert" testID="trip-flights-old-alerts">{tr('layover.openLayoverOnceForAlerts')}</Text> : null}
      {!open ? null : read === undefined ? (
        <ActivityIndicator size="small" color={color.signal} style={s.waiting} testID="trip-flights-loading" accessibilityLabel={tr('layover.readingTripsFlights')} />
      ) : read.state === 'off' ? (
        <Text style={s.detail} testID="trip-flights-off">{tr('layover.listOfFlightsNotAvailable')}</Text>
      ) : read.state === 'unavailable' ? (
        <View testID="trip-flights-unavailable">
          <Text style={s.detail}>{tr('layover.couldntReadTripsFlights')}</Text>
          <Pressable onPress={() => { setRead(undefined); void run(); }} style={s.button} testID="trip-flights-retry" accessibilityRole="button" accessibilityLabel={tr('layover.readTripsFlightsAgain')}>
            <Text style={s.buttonText}>{tr('common.tryAgain')}</Text>
          </Pressable>
        </View>
      ) : read.data.segments.length === 0 ? (
        <Text style={s.detail} testID="trip-flights-none">{tr('layover.noFlightsYet')}</Text>
      ) : read.data.segments.map(row)}
      {open && stale && read?.state === 'ok' ? <Text style={s.detail} testID="trip-flights-stale">{tr('layover.couldntReadFlightsAgain')}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginTop: space.sm },
  waiting: { alignSelf: 'flex-start', margin: space.sm },
  flight: { marginTop: space.sm, paddingTop: space.sm, borderTopWidth: 1, borderTopColor: color.haze },
  title: { ...t.small, fontWeight: '600', color: color.ink },
  detail: { ...t.stamp, color: color.mute, marginTop: 2 },
  problem: { ...t.stamp, color: color.ink, marginTop: space.xs },
  label: { ...t.stamp, color: color.mute, marginTop: space.xs },
  input: { ...t.small, lineHeight: undefined, color: color.ink, borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, minHeight: 44, paddingHorizontal: space.sm, marginTop: 2 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', columnGap: space.sm },
  button: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, marginTop: space.xs },
  buttonText: { ...t.small, color: color.ink },
  primary: { backgroundColor: color.deep, borderColor: color.deep },
  primaryText: { color: '#fff' },
});
