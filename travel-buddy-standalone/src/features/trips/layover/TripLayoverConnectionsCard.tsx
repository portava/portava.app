/**
 * TripLayoverConnectionsCard — Layover spec §25 "Trips: detect connection;
 * show Layover card/status; pass flight segments into session creation"
 * (census-layover L267, with L11's flight entry). Lane B1-F.
 *
 * What it shows, all of it the server's word:
 *   * every layover the trip's flights make (an arriving and a departing flight
 *     at one airport, within a day) — the airport, the gap, the two flights,
 *     what the bookings say, and the missed-connection risk WITH its number;
 *   * an UNDETERMINED connection as exactly that, naming the missing time —
 *     never a guessed gap;
 *   * the traveller's own layover for it, by §4.1 state ("Flight changed —
 *     rechecking"), with Open; or Start, which hands the two flights to the
 *     server, which re-reads them and starts the DETECTED session;
 *   * the leg of the trip it belongs to, and the trip's flights, with "Add a
 *     flight" (each time in its own airport's local time; the server converts).
 * Off (either flag): nothing is drawn. A failed read says so, with a retry. An
 * older server sends no legs: then neither a leg nor the list of flights.
 */
import React, { useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { Plane, CloudOff, AlertTriangle } from 'lucide-react-native';
import { router } from 'expo-router'; import { useOncePerVisit } from '../../../hooks/useOncePerVisit.ts';

import { color, radius, shadow, space, type as t } from '../../../theme/tokens.ts';
import { intentKey, writeFailureText, type ApiWrite } from '../shared/tripApi.ts';
import {
  addTripFlight, airportZone, airportsUnread, bookingWords, fetchLayoverConnections, flightEntryProblem, gapWords, recordTripFlightGate, riskWords,
  startLayoverFromConnection, stateWords, unknownWords, type FlightEntry, type LayoverConnection,
} from './tripLayoverConnections.ts';
import { TripFlightGateControl } from './TripFlightGateControl.tsx';
import { TripFlightsList } from './TripFlightsList.tsx';
import { TripLayoverLegControl } from './TripLayoverLegControl.tsx';
import { useTripLayovers, type TripLayovers } from './useTripLayovers.ts'; import { inOrder, tr } from '../../../i18n/index.ts'; import { ltrInput } from '../../../i18n/direction.ts';

interface Props {
  tripId: string;
  /** The page's read, shared with the running layover. Without it the card reads for itself. */
  layovers?: TripLayovers;
  /** Who is looking, and whether they are the trip's owner or a co-host: what they may change about a flight. */
  currentUserId?: string | null;
  isHost?: boolean;
  /** Test seams. */
  load?: typeof fetchLayoverConnections;
  start?: typeof startLayoverFromConnection;
  addFlight?: typeof addTripFlight;
  open?: (sessionId: string) => void;
  recordGate?: typeof recordTripFlightGate; zoneOf?: typeof airportZone;
}

const EMPTY_ENTRY: FlightEntry = { flight: '', departureAirport: '', arrivalAirport: '', departureLocal: '', arrivalLocal: '' };

export function TripLayoverConnectionsCard({ tripId, layovers, currentUserId = null, isHost = false, load = fetchLayoverConnections, start = startLayoverFromConnection, addFlight = addTripFlight, open, recordGate = recordTripFlightGate, zoneOf = airportZone }: Props) {
  const own = useTripLayovers(layovers ? undefined : tripId, 0, load), { read, stale, refresh, retry } = layovers ?? own;
  const [starting, setStarting] = useState<string | null>(null);
  const [startResult, setStartResult] = useState<Record<string, ApiWrite<unknown>>>({});
  const [entryOpen, setEntryOpen] = useState(false);
  const [entry, setEntry] = useState<FlightEntry>(EMPTY_ENTRY);
  const [entryProblem, setEntryProblem] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addResult, setAddResult] = useState<ApiWrite<unknown> | null>(null);
  const addKey = useRef<string | null>(null), addBusy = useRef(false); // set at once, so that the second of two quick taps finds it
  const [added, setAdded] = useState(0); // an open list of flights reads again

  const once = useOncePerVisit(), openSession = (id: string) => once(() => (open ? open(id) : router.push(`/layover/${id}` as any)));

  async function onStart(c: LayoverConnection) {
    setStarting(c.key);
    const w = await start(tripId, c);
    setStarting(null);
    setStartResult((r) => ({ ...r, [c.key]: w }));
    if (w.state === 'done') {
      const id = (w.data as any)?.session?.id;
      if (typeof id === 'string') openSession(id);
      void refresh();
    }
  }

  async function onAdd() {
    if (addBusy.current) return;
    addBusy.current = true; setAdding(true); setAddResult(null);
    const key = addKey.current ?? intentKey('trip-flight'); addKey.current = key; // before anything is waited for: what is typed meanwhile is another flight
    // The times are read on the clocks of their own airports. One that cannot be looked up now is left to the server.
    const zones = flightEntryProblem(entry) ? [] : await Promise.all([entry.departureAirport, entry.arrivalAirport].map((a) => zoneOf(a.trim().toUpperCase()).catch(() => null)));
    const problem = flightEntryProblem(entry, { departureZone: zones[0], arrivalZone: zones[1] });
    const w = problem ? null : await addFlight(tripId, entry, key);
    addBusy.current = false; setAdding(false); setEntryProblem(problem); if (!w) return;
    setAddResult(w);
    if (w.state === 'done') {
      addKey.current = null; // the next flight is a new intent
      setEntry(EMPTY_ENTRY);
      setEntryOpen(false);
      setAdded((n) => n + 1); void refresh();
    }
  }

  if (read === undefined) {
    return <View style={s.wrap} testID="trip-layovers-loading"><ActivityIndicator size="small" color={color.signal} style={{ margin: space.lg }} /></View>;
  }
  if (read.state === 'off') return null;
  if (read.state === 'unavailable') {
    return (
      <View style={s.wrap} testID="trip-layovers-unavailable">
        <View style={s.row}>
          <CloudOff size={14} color={color.mute} />
          <View style={{ flex: 1 }}>
            <Text style={s.title}>{tr('layover.layoversUnavailable')}</Text>
            <Text style={s.detail}>{tr('layover.weCouldntReadTripsFlightsNothingAbout')}</Text>
            <Pressable onPress={() => void retry()} style={s.button} testID="trip-layovers-retry" accessibilityRole="button">
              <Text style={s.buttonText}>{tr('common.tryAgain')}</Text>
            </Pressable>
          </View>
        </View>
      </View>
    );
  }

  const { connections, legs } = read.data;
  const field = (k: keyof FlightEntry, label: string, placeholder: string) => (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <TextInput
        value={entry[k] ?? ''}
        onChangeText={(v) => { setEntry((e) => ({ ...e, [k]: v })); addKey.current = null; }}
        placeholder={placeholder}
        autoCapitalize="characters"
        style={[s.input, ltrInput()]}
        testID={`trip-flight-${k}`}
        accessibilityLabel={label}
      />
    </View>
  );

  return (
    <View style={s.wrap} testID="trip-layovers-card">
      <View style={s.row}>
        <Plane size={14} color={color.deep} />
        <View style={{ flex: 1 }}>
          <Text style={s.title}>{tr('layover.layoversOnThisTrip')}</Text>
          {airportsUnread(read.data) ? <Text style={s.detail} testID="trip-layovers-degraded">{tr('layover.someAirportDetailsCouldNotReadRisk')}</Text> : null}{stale ? <NotFresh onRetry={() => void refresh()} /> : null}
          {connections.length === 0 ? (
            <Text style={s.detail} testID="trip-layovers-none">{tr('layover.noConnectionBetweenTripsFlightsYetAdd')}</Text>
          ) : connections.map((c) => {
            const result = startResult[c.key];
            const risky = c.missedConnection.risk === 'at_risk' || c.missedConnection.risk === 'missed';
            return (
              <View key={c.key} style={s.connection} testID={`trip-layover-${c.key}`}>
                <Text style={s.connTitle}>{c.airport} · {c.status === 'detected' ? gapWords(c.gapMinutes) : tr('layover.gapUnknown')}</Text>
                <Text style={s.detail}>{inOrder(c.arrivalSegment.designator ?? tr('layover.arrivingFlight'), c.departureSegment.designator ?? tr('layover.onwardFlight'))} · {bookingWords(c.connectionType)}</Text>
                {c.terminalChange ? <Text style={s.detail} testID={`trip-layover-terminal-${c.key}`}>{tr('layover.terminalChange', { inOrder: inOrder(String(c.arrivalSegment.arrivalTerminal), String(c.departureSegment.departureTerminal)) })}</Text> : null}
                <TripFlightGateControl tripId={tripId} flight={c.departureSegment} record={recordGate} onRecorded={() => void refresh()} />{/* census-layover L153: the gate the traveller sees */}
                {c.status === 'undetermined' ? (
                  <Text style={s.detail} testID={`trip-layover-undetermined-${c.key}`}>{tr('layover.notEnoughGo', { unknownWords: unknownWords(c.unknowns) })}</Text>
                ) : (
                  <View style={s.inline}>
                    {risky ? <AlertTriangle size={12} color={color.warn} /> : null}
                    <Text style={[s.detail, s.shrink, risky && { color: color.ink, fontWeight: '600' }]} testID={`trip-layover-risk-${c.key}`}>{riskWords(c.missedConnection)}</Text>
                  </View>
                )}
                {c.session ? (
                  <View style={s.session}>
                    <Text style={s.status} testID={`trip-layover-state-${c.key}`}>{tr('layover.layover2', { stateWords: stateWords(c.session.state) })}</Text>
                    <Pressable onPress={() => openSession(c.session!.sessionId)} style={s.button} testID={`trip-layover-open-${c.key}`} accessibilityRole="button">
                      <Text style={s.buttonText}>{tr('layover.open')}</Text>
                    </Pressable>
                  </View>
                ) : c.status === 'detected' && c.departureSegment.status !== 'cancelled' ? (
                  <Pressable
                    accessibilityLabel={tr('layover.startThisLayover')}
                    accessibilityState={{ busy: Boolean(starting === c.key) }}
                    onPress={() => void onStart(c)} disabled={starting !== null} style={[s.button, s.primary]} testID={`trip-layover-start-${c.key}`} accessibilityRole="button">
                    {starting === c.key ? <ActivityIndicator size="small" color="#fff" /> : <Text style={[s.buttonText, s.primaryText]}>{tr('layover.startThisLayover')}</Text>}
                  </Pressable>
                ) : null}
                {result && result.state !== 'done' ? <Text style={[s.detail, { color: color.ink, fontWeight: '600' }]} testID={`trip-layover-not-started-${c.key}`}>{writeFailureText(result)}</Text> : null}
                {legs !== undefined ? <TripLayoverLegControl tripId={tripId} of={c} legs={legs} onSaved={() => void refresh()} /> : null}
              </View>
            );
          })}
          {legs?.length === 0 && connections.length > 0 ? <Text style={s.detail} testID="trip-layovers-no-legs">{tr('layover.tripHasNoLegsYet', { section: tr('tripPayments.addStageLegCommitmentGoal') })}</Text> : null}
          {legs === null ? <Text style={s.detail} testID="trip-layovers-legs-unread">{tr('layover.couldntReadTripsLegs')}</Text> : null}
          {legs !== undefined ? <TripFlightsList key={tripId} tripId={tripId} currentUserId={currentUserId} isHost={isHost} legs={legs} connections={connections} ownLayovers={[...(read.data.running ?? []), ...connections.flatMap((c) => c.session ?? [])].map((l) => l.sessionId)} refreshKey={added} onChanged={() => void refresh()} /> : null}
          {entryOpen ? (
            <View style={s.entry} testID="trip-flight-entry">
              {field('flight', tr('layover.fieldFlight'), 'BA286')}
              <View style={s.pair}>{field('departureAirport', tr('layover.fieldFrom'), 'SFO')}{field('arrivalAirport', tr('layover.fieldTo'), 'LHR')}</View>
              {field('departureLocal', tr('layover.leavesLocalTimeThere'), tr('time.dateAndTimeHint'))}
              {field('arrivalLocal', tr('layover.landsLocalTimeThere'), tr('time.dateAndTimeHint'))}
              <View style={s.pair}>{field('departureTerminal', tr('layover.terminalFrom'), tr('layover.fieldOptional'))}{field('arrivalTerminal', tr('layover.terminalTo'), tr('layover.fieldOptional'))}</View>
              {field('bookingRef', tr('layover.bookingReference'), tr('layover.fieldOptional'))}
              {entryProblem ? <Text style={[s.detail, { color: color.ink, fontWeight: '600' }]} testID="trip-flight-problem">{entryProblem}</Text> : null}
              <Pressable
                accessibilityLabel={tr('layover.addFlight')}
                accessibilityState={{ busy: Boolean(adding) }}
                onPress={() => void onAdd()} disabled={adding} style={[s.button, s.primary]} testID="trip-flight-save" accessibilityRole="button">
                {adding ? <ActivityIndicator size="small" color="#fff" /> : <Text style={[s.buttonText, s.primaryText]}>{tr('layover.addFlight')}</Text>}
              </Pressable>
              {addResult && addResult.state !== 'done' ? <Text style={[s.detail, { color: color.ink, fontWeight: '600' }]} testID="trip-flight-not-added">{writeFailureText(addResult)}</Text> : null}
            </View>
          ) : (
            <Pressable onPress={() => setEntryOpen(true)} style={s.button} testID="trip-flight-add" accessibilityRole="button">
              <Text style={s.buttonText}>{tr('layover.addAFlight')}</Text>
            </Pressable>
          )}
        </View>
      </View>
    </View>
  );
}

/** A newer read failed, so what is shown is from before it, the risk too. */
function NotFresh({ onRetry }: { onRetry: () => void }) {
  return (
    <View testID="trip-layovers-stale">
      <Text style={[s.detail, { color: color.ink }]}>{tr('layover.couldntCheckLayoversAgain')}</Text>
      <Pressable onPress={onRetry} style={s.button} testID="trip-layovers-check-again" accessibilityRole="button" accessibilityLabel={tr('layover.checkYourLayoversAgain')}>
        <Text style={s.buttonText}>{tr('common.tryAgain')}</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: space.lg, marginTop: space.md, backgroundColor: color.paperRaised, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, ...shadow.card, overflow: 'hidden' },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: space.sm, paddingHorizontal: space.lg, paddingVertical: space.md },
  title: { ...t.small, fontWeight: '600', color: color.ink },
  detail: { ...t.stamp, color: color.mute, marginTop: 2 },
  connection: { marginTop: space.sm, paddingTop: space.sm, borderTopWidth: 1, borderTopColor: color.haze },
  connTitle: { ...t.small, fontWeight: '600', color: color.ink },
  status: { ...t.small, color: color.deep, flexShrink: 1 },
  inline: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginTop: 2 }, shrink: { flexShrink: 1 },
  button: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: space.md, paddingVertical: space.xs, borderRadius: radius.lg, borderWidth: 1, borderColor: color.haze, marginTop: space.xs },
  session: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: space.sm },
  buttonText: { ...t.small, color: color.ink },
  primary: { backgroundColor: color.deep, borderColor: color.deep },
  primaryText: { color: '#fff' },
  entry: { marginTop: space.sm, gap: space.xs },
  pair: { flexDirection: 'row', gap: space.sm },
  field: { flex: 1 },
  label: { ...t.stamp, color: color.mute },
  input: { ...t.small, lineHeight: undefined, color: color.ink, borderWidth: 1, borderColor: color.haze, borderRadius: radius.sm, minHeight: 44, paddingHorizontal: space.sm, paddingVertical: space.xs, marginTop: 2 },
});
