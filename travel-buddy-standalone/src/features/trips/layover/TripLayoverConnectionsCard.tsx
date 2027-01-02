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
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { AlertTriangle, ArrowRight, CheckCircle2, CircleHelp, Plane, PlaneLanding, PlaneTakeoff, Plus, Tickets } from 'lucide-react-native';
import { router } from 'expo-router'; import { useOncePerVisit } from '../../../hooks/useOncePerVisit.ts';

import { brand, corner, displayText, voice } from '../../../theme/brand.ts';
import { FieldInput, field as formField } from '../../../components/ui/formKit.tsx';
import { TicketTear } from '../../../components/ui/Ticket.tsx';
import { Outcome, PanelLead, PlanButton, PlanOutage, planCard } from '../planning/planKit.tsx';
import { CardWaiting, SIDE } from '../shared/tripLook.tsx';
import { intentKey, writeFailureText, type ApiWrite } from '../shared/tripApi.ts';
import { lengthWords } from '../shared/tripWords.ts';
import {
  addTripFlight, airportZone, airportsUnread, bookingWords, fetchLayoverConnections, flightEntryProblem, gapWords, recordTripFlightGate, riskWords,
  startLayoverFromConnection, stateWords, unknownWords, type FlightEntry, type LayoverConnection,
} from './tripLayoverConnections.ts';
import { Alarm, FlightField, Said, figureSize } from './layoverLook.tsx';
import { TripFlightGateControl } from './TripFlightGateControl.tsx';
import { TripFlightsList } from './TripFlightsList.tsx';
import { TripLayoverLegControl } from './TripLayoverLegControl.tsx';
import { useTripLayovers, type TripLayovers } from './useTripLayovers.ts';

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

  if (read === undefined) return <CardWaiting testID="trip-layovers-loading" />;
  if (read.state === 'off') return null;
  if (read.state === 'unavailable') {
    return (
      <PlanOutage
        testID="trip-layovers-unavailable" title="Layovers unavailable" detail="We couldn't read this trip's flights. Nothing about your connections was decided."
        onRetry={() => void retry()} retryTestID="trip-layovers-retry"
      />
    );
  }

  const { connections, legs } = read.data;
  const none = connections.length === 0;
  const field = (k: keyof FlightEntry, label: string, placeholder: string, more: { hint?: string; basis?: number; code?: boolean; time?: boolean } = {}) => (
    <FlightField label={label} hint={more.hint} basis={more.basis}>
      <FieldInput
        value={entry[k] ?? ''}
        onChangeText={(v) => { setEntry((e) => ({ ...e, [k]: v })); addKey.current = null; }}
        placeholder={placeholder}
        autoCapitalize="characters" autoCorrect={false} keyboardType={more.time ? 'numbers-and-punctuation' : 'default'}
        style={[s.input, more.code && s.codeInput, more.code && !entry[k] && s.codeEmpty]}
        testID={`trip-flight-${k}`}
        accessibilityLabel={label} accessibilityHint={more.hint}
      />
    </FlightField>
  );

  return (
    <View style={s.wrap} testID="trip-layovers-card">
      <Text accessibilityRole="header" style={s.heading}>Layovers on this trip</Text>
      {stale ? <NotFresh onRetry={() => void refresh()} /> : null}
      {airportsUnread(read.data) ? (
        <View style={s.told}>
          <AlertTriangle size={22} strokeWidth={2.3} color={brand.ink} />
          <Text style={s.toldText} testID="trip-layovers-degraded">Some airport details could not be read; a risk may show as unknown.</Text>
        </View>
      ) : null}
      {none ? (
        <View style={s.panel} testID="trip-layovers-none">
          <PanelLead icon={Plane} header={false} title="No connection between this trip's flights yet." />
          <Text style={planCard.detail}>Add your flights and a layover between them appears here.</Text>
        </View>
      ) : connections.map((c) => {
        const result = startResult[c.key];
        const risky = c.missedConnection.risk === 'at_risk' || c.missedConnection.risk === 'missed';
        const long = [c.arrivalSegment.arrivalTerminal, c.departureSegment.departureTerminal].some((x) => (x ?? '').length > 4);
        const RiskIcon = c.missedConnection.risk === 'on_track' ? CheckCircle2 : CircleHelp;
        return (
          <View key={c.key} style={s.ticket} testID={`trip-layover-${c.key}`}>
            <ConnectionHead c={c} />
            {risky && (c.status === 'detected' || flightLost(c)) ? <Alarm words={flightLost(c) === 'Diverted' ? 'Your inbound flight is diverted, so this connection is missed' : riskWords(c.missedConnection)} testID={`trip-layover-risk-${c.key}`} style={s.band} /> : null}
            <View style={s.stub}>
              {c.status === 'undetermined' ? (
                <View style={s.fact}>
                  <CircleHelp size={22} strokeWidth={2.3} color={brand.ink} />
                  <Text style={s.factText} testID={`trip-layover-undetermined-${c.key}`}>Not enough to go on: {unknownWords(c.unknowns)}.</Text>
                </View>
              ) : risky ? null : (
                <View style={s.fact}>
                  <RiskIcon size={22} strokeWidth={2.3} color={brand.ink} />
                  <Said words={riskWords(c.missedConnection)} testID={`trip-layover-risk-${c.key}`} style={s.factText} more={s.factMore} />
                </View>
              )}
              <View style={s.fact}>
                <Tickets size={22} strokeWidth={2.3} color={brand.ink} />
                <Said words={bookingWords(c.connectionType)} style={s.factText} more={s.factMore} />
              </View>
              {c.terminalChange ? (
                <View style={s.tile} accessible testID={`trip-layover-terminal-${c.key}`} accessibilityLabel={`Terminal change: ${c.arrivalSegment.arrivalTerminal} to ${c.departureSegment.departureTerminal}`}>
                  <Text style={s.tileName}>Terminal change</Text>
                  <View style={s.terminals}>
                    <Text style={[s.terminal, long && s.terminalLong]}>{c.arrivalSegment.arrivalTerminal}</Text>
                    <ArrowRight size={28} strokeWidth={2.6} color={brand.ink} />
                    <Text style={[s.terminal, long && s.terminalLong]}>{c.departureSegment.departureTerminal}</Text>
                  </View>
                </View>
              ) : null}
              <TripFlightGateControl tripId={tripId} flight={c.departureSegment} record={recordGate} onRecorded={() => void refresh()} />{/* census-layover L153: the gate the traveller sees */}
              {c.session ? (
                <>
                  <Text style={s.state} testID={`trip-layover-state-${c.key}`}>Layover: <Text style={s.stateName}>{stateWords(c.session.state).replace(' — ', ', ')}</Text></Text>
                  <PlanButton wide tone="ink" label="Open" onPress={() => openSession(c.session!.sessionId)} testID={`trip-layover-open-${c.key}`} />
                </>
              ) : c.status === 'detected' && c.departureSegment.status !== 'cancelled' ? (
                <PlanButton
                  wide tone="ink" label="Start this layover" accessibilityLabel="Start this layover" busy={starting === c.key}
                  onPress={() => void onStart(c)} disabled={starting !== null} style={s.start} testID={`trip-layover-start-${c.key}`}
                />
              ) : null}
              {result && result.state !== 'done' ? <View style={s.leg}><Outcome alert testID={`trip-layover-not-started-${c.key}`}>{writeFailureText(result)}</Outcome></View> : null}
              {legs !== undefined ? <View style={s.leg}><TripLayoverLegControl tripId={tripId} of={c} legs={legs} onSaved={() => void refresh()} /></View> : null}
            </View>
          </View>
        );
      })}
      {legs?.length === 0 && !none ? <Text style={s.note} testID="trip-layovers-no-legs">This trip has no legs yet. You can add one further up, under “Add a stage, leg, commitment or goal”.</Text> : null}
      {legs === null ? <Text style={s.note} testID="trip-layovers-legs-unread">We couldn&apos;t read this trip&apos;s legs just now.</Text> : null}
      {legs !== undefined ? <TripFlightsList key={tripId} tripId={tripId} currentUserId={currentUserId} isHost={isHost} legs={legs} connections={connections} ownLayovers={[...(read.data.running ?? []), ...connections.flatMap((c) => c.session ?? [])].map((l) => l.sessionId)} refreshKey={added} onChanged={() => void refresh()} /> : null}
      {entryOpen ? (
        <View style={[s.panel, s.entry]} testID="trip-flight-entry">
          <PanelLead icon={Plane} title="Add a flight" />
          {field('flight', 'Flight', 'BA286', { hint: 'Airline code and number, for example BA286' })}
          <View>
            <View style={s.pair}>{field('departureAirport', 'From', 'SFO', { basis: 104, code: true })}{field('arrivalAirport', 'To', 'LHR', { basis: 104, code: true })}</View>
            <Text style={[formField.hint, s.pairHint]}>3-letter airport codes, for example LHR</Text>
          </View>
          {field('departureLocal', 'Leaves (local time there)', 'YYYY-MM-DD HH:MM', { hint: WRITE_TIME, time: true })}
          {field('arrivalLocal', 'Lands (local time there)', 'YYYY-MM-DD HH:MM', { hint: WRITE_TIME, time: true })}
          <View style={s.pair}>{field('departureTerminal', 'Terminal (from)', 'optional', { basis: 124 })}{field('arrivalTerminal', 'Terminal (to)', 'optional', { basis: 124 })}</View>
          {field('bookingRef', 'Booking reference', 'optional')}
          <View>
            <PlanButton wide tone="ink" label="Add flight" accessibilityLabel="Add flight" busy={adding} onPress={() => void onAdd()} disabled={adding} testID="trip-flight-save" />
            {entryProblem ? <Outcome alert testID="trip-flight-problem">{entryProblem}</Outcome> : null}
            {addResult && addResult.state !== 'done' ? <Outcome alert testID="trip-flight-not-added">{writeFailureText(addResult)}</Outcome> : null}
          </View>
          {/* What was typed stays, for when the form is opened again. */}
          <PlanButton wide tone="paper" label="Close" accessibilityLabel="Close the flight form" onPress={() => setEntryOpen(false)} disabled={adding} testID="trip-flight-close" />
        </View>
      ) : <PlanButton wide tone={none ? 'ink' : 'soft'} icon={Plus} label="Add a flight" onPress={() => setEntryOpen(true)} testID="trip-flight-add" />}
    </View>
  );
}

const WRITE_TIME = 'Write it as YYYY-MM-DD HH:MM';

/** One of the two flights does not come. That is known also while a time is missing, so it is said with or without the times. */
function flightLost({ missedConnection: { reasons } }: LayoverConnection): 'Cancelled' | 'Diverted' | null {
  return reasons.includes('onward_cancelled') || reasons.includes('inbound_cancelled') ? 'Cancelled' : reasons.includes('inbound_diverted') ? 'Diverted' : null;
}

/**
 * The time in the airport, as large as it is good news. A next flight that leaves before the landing, or a flight that is
 * cancelled or diverted, leaves no time to show: that is said in words, never as a figure with a minus in front of it.
 */
function gapFigure(c: LayoverConnection): { words: string; most: number | null } {
  const lost = flightLost(c);
  if (lost) return { words: lost, most: 56 };
  if (c.status !== 'detected' || c.gapMinutes === null) return { words: 'Gap unknown', most: 44 };
  return c.gapMinutes < 0 ? { words: `Next flight leaves ${lengthWords(-c.gapMinutes)} before you land`, most: null } : { words: gapWords(c.gapMinutes), most: 76 };
}

/** The middle of a boarding pass: the airport, the time in it, and the flight on either side. */
function ConnectionHead({ c }: { c: LayoverConnection }) {
  const [width, setWidth] = useState(291);
  const { fontScale } = useWindowDimensions();
  const gap = gapFigure(c);
  const end = (f: LayoverConnection['arrivalSegment'], landing: boolean) => {
    const Icon = landing ? PlaneLanding : PlaneTakeoff, other = landing ? f.departureAirport : f.arrivalAirport;
    return (
      <View style={[s.end, !landing && s.next]} accessible>
        <Icon size={22} strokeWidth={2.2} color={brand.onInk} />
        <Text style={s.flight}>{f.designator ?? 'Flight'}</Text>
        {other ? <Text style={s.route}>{landing ? `from ${other}` : `to ${other}`}</Text> : null}
      </View>
    );
  };
  return (
    <View style={s.head}>
      <View onLayout={(event) => setWidth(event.nativeEvent.layout.width)} accessible>
        <Text style={[displayText(figureSize(c.airport, width, fontScale, 56)), s.onInk]}>{c.airport}</Text>
        <Text style={[displayText(gap.most ? figureSize(gap.words, width, fontScale, gap.most) : Math.round(33 / Math.max(1, Math.min(fontScale, 1.5)))), c.missedConnection.risk !== 'missed' && gap.most === 76 ? s.gap : gap.most ? s.gapUnknown : s.gapNone]}>{gap.words}</Text>
      </View>
      <View style={s.ends}>{end(c.arrivalSegment, true)}<View style={s.track} />{end(c.departureSegment, false)}</View>
      <View style={s.tear}><TicketTear ground={brand.paper} line="#5A5A62" /></View>
    </View>
  );
}

/** A newer read failed, so what is shown is from before it, the risk too. */
function NotFresh({ onRetry }: { onRetry: () => void }) {
  return (
    <View style={s.stale} testID="trip-layovers-stale">
      <View style={s.fact}>
        <AlertTriangle size={22} strokeWidth={2.3} color={brand.ink} />
        <Text style={s.factText}>We couldn&apos;t check your layovers again. This is what was read last.</Text>
      </View>
      <PlanButton label="Try again" onPress={onRetry} testID="trip-layovers-check-again" accessibilityLabel="Check your layovers again" />
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { marginHorizontal: SIDE, marginTop: 36, gap: 12 },
  heading: { ...voice.section, color: brand.ink, marginBottom: 2 },
  panel: { padding: 20, borderRadius: corner.card, backgroundColor: brand.soft },
  note: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  told: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 16, borderRadius: 20, backgroundColor: brand.tint },
  toldText: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.ink },
  stale: { gap: 12, padding: 18, borderRadius: corner.tile, backgroundColor: brand.tint },

  ticket: { borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.soft },
  head: { paddingHorizontal: 22, paddingTop: 20, backgroundColor: brand.ink },
  onInk: { color: brand.paper },
  gap: { color: brand.accent, marginTop: -2 },
  gapUnknown: { color: brand.paper },
  gapNone: { color: brand.paper, marginTop: 6 },
  ends: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginTop: 20, marginBottom: 8 },
  end: { gap: 2, maxWidth: '100%' },
  /** With large letters it takes a line of its own, still on the right. */
  next: { alignItems: 'flex-end', marginLeft: 'auto' },
  track: { flexGrow: 1, minWidth: 12, height: 2, borderRadius: 1, backgroundColor: '#5A5A62' },
  flight: { ...voice.card, color: brand.paper, marginTop: 4 },
  route: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.onInk },
  tear: { marginHorizontal: -22 },
  band: { borderRadius: 0, paddingHorizontal: 22, paddingVertical: 18 },

  stub: { gap: 12, padding: 16, paddingTop: 18 },
  fact: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingHorizontal: 6 },
  factText: { flex: 1, fontSize: 18, lineHeight: 23, fontWeight: '700', letterSpacing: -0.4, color: brand.ink },
  factMore: { fontSize: 15, lineHeight: 21, fontWeight: '400', letterSpacing: -0.15, color: brand.secondary },
  tile: { padding: 16, borderRadius: 20, backgroundColor: brand.paper },
  tileName: { fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary },
  terminals: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, marginTop: 2 },
  terminal: { ...voice.code, color: brand.ink, flexShrink: 1 },
  /** Some airports give their terminals names. */
  terminalLong: { ...voice.card },
  state: { fontSize: 16, lineHeight: 26, fontWeight: '600', letterSpacing: -0.25, color: brand.secondary, paddingHorizontal: 6, marginTop: 8 },
  stateName: { ...voice.card, color: brand.ink },
  start: { marginTop: 6 },
  leg: { paddingHorizontal: 6, marginTop: 2 },

  entry: { gap: 20 },
  pair: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 20 },
  pairHint: { marginTop: 7 },
  input: { backgroundColor: brand.paper },
  codeInput: { minHeight: 68, fontSize: 28, fontWeight: '800', letterSpacing: -0.6 },
  /** An example, and not yet an airport. */
  codeEmpty: { fontWeight: '500' },
});
