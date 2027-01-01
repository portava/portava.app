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
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { AlertTriangle, ChevronDown, ChevronUp, Plane, TicketsPlane } from 'lucide-react-native';

import { showAlert } from '../../../lib/showAlert.ts';
import { forThisAccount } from '../../../services/forThisAccount.ts';
import { brand, corner, voice } from '../../../theme/brand.ts';
import { FieldInput } from '../../../components/ui/formKit.tsx';
import { Outcome, PlanButton, planCard } from '../planning/planKit.tsx';
import { CardWaiting, TripRow } from '../shared/tripLook.tsx';
import { useLatestRead } from '../shared/latestRead.ts';
import { intentKey, keepsLast, writeFailureText, type ApiRead } from '../shared/tripApi.ts';
import {
  airportClock, airportWallTime, airportZone, changeTripFlightTimes, fetchTripFlights, flightRemovedWords, flightTimesChange, oneFlight, mayHaveMovedMine, removeTripFlight,
  timesSavedWords, type FlightTimes, type LayoverConnection, type TripFlight, type TripLeg,
} from './tripLayoverConnections.ts';
import { FlightField, PlainClock } from './layoverLook.tsx';
import { TripLayoverLegControl } from './TripLayoverLegControl.tsx';
import { renewReturnAlerts } from '../../../components/layover/layoverReturnAlerts.ts';
import { getLayoverOverview } from '../../../services/layover.ts';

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

const nameOf = (f: TripFlight): string => f.designator ?? 'This flight';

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
  const [notice, setNotice] = useState<{ id: string | null; name: string; text: string; /** All of it went well, and nothing is left to look at. */ kept?: boolean } | null>(null);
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
    const answer = await load(tripId).catch((e: unknown): ApiRead<{ segments: TripFlight[] }> => ({ state: 'unavailable', detail: e instanceof Error ? e.message : 'unexpected error' }));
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

  const settled = (f: TripFlight, text: string, gone = false, kept = false) => { busy.current = false; setWriting(null); setNotice({ id: gone ? null : f.id, name: nameOf(f), text, kept }); };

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
    settled(f, w.state === 'done' ? timesSavedWords(w.data) : writeFailureText(w), false, w.state === 'done' && !w.data?.layovers?.notUpdated && !w.data?.degradedReasons?.length);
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
    settled(f, w.state === 'done' ? flightRemovedWords(nameOf(f), w.data) : writeFailureText(w), w.state === 'done', w.state === 'done' && !w.data?.layoversUnlinked && !w.data?.degradedReasons?.length);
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
    showAlert(`Remove ${f.designator ?? 'this flight'}?`, 'It goes for everybody on this trip. If someone has a layover on this flight, it keeps its times but is no longer tied to the flight.', [
      { text: 'Keep flight', style: 'cancel', onPress: answered },
      { text: 'Remove flight', style: 'destructive', onPress: () => { answered(); removeIt(); } },
    ], { cancelable: true, onDismiss: answered });
  }

  const field = (f: TripFlight, e: Editing, end: keyof FlightTimes, label: string) => (
    <FlightField label={label} hint="YYYY-MM-DD HH:MM">
      <FieldInput
        value={e.typed[end] ?? plannedAt(f)[end]} placeholder="YYYY-MM-DD HH:MM" autoCorrect={false} keyboardType="numbers-and-punctuation" maxLength={16} style={s.input}
        onChangeText={(v) => { setProblem(null); setEditing({ ...e, typed: { ...e.typed, [end]: v }, key: intentKey('trip-flight-times') }); }}
        testID={`trip-flight-${f.id}-${end}`} accessibilityLabel={`${nameOf(f)}: ${label}`} accessibilityHint="YYYY-MM-DD HH:MM"
      />
    </FlightField>
  );

  const times = (f: TripFlight, which: 'planned' | 'latest') => {
    const [from, to] = [f.departureAirport ?? '', f.arrivalAirport ?? ''];
    // A zone still being looked up is not the same as one that is not known: until then no time is shown.
    if ([from, to].some((a) => a !== '' && !(a in zones))) return null;
    const leaves = airportClock(which === 'planned' ? f.scheduledDepartureAt : f.bestKnownDeparture?.basis === 'estimated' ? f.bestKnownDeparture.at : null, zones[from], from);
    const lands = airportClock(which === 'planned' ? f.scheduledArrivalAt : f.bestKnownArrival?.basis === 'estimated' ? f.bestKnownArrival.at : null, zones[to], to);
    const said = [leaves && { name: 'Leaves', at: leaves }, lands && { name: 'Lands', at: lands }].filter((x) => !!x);
    return said.length > 0 ? said : null;
  };

  const connected = new Set(connections.flatMap((c) => [c.arrivalSegment.id, c.departureSegment.id]));
  const row = (f: TripFlight) => {
    const mayChange = isHost || (!!currentUserId && f.createdBy === currentUserId);
    const planned = times(f, 'planned'), latest = times(f, 'latest');
    const mine = editing?.id === f.id ? editing : null;
    const sending = writing === f.id;
    const off = f.status === 'cancelled';
    const clocks = (said: NonNullable<typeof planned>, name: string, testID: string, newer = false) => (
      <View style={[s.times, newer && s.newer]} testID={testID}>
        <Text style={[s.timesName, newer && s.newerName]}>{name}</Text>
        {said.map((x) => (
          <View key={x.name} style={s.time} accessible>
            <Text style={s.timeName}>{x.name}</Text>
            <PlainClock at={x.at} style={s.timeText} />
          </View>
        ))}
      </View>
    );
    return (
      <View key={f.id} style={s.flight} testID={`trip-flight-${f.id}`}>
        <View style={s.top}>
          <Text style={s.title}>{f.designator ?? 'Flight'}</Text>
          {off ? <View style={s.off}><AlertTriangle size={16} strokeWidth={2.5} color={brand.ink} /><Text style={s.offText}>Cancelled</Text></View> : null}
        </View>
        <View style={s.route} accessible accessibilityLabel={`From ${f.departureAirport ?? 'an airport that is not known'} to ${f.arrivalAirport ?? 'an airport that is not known'}`}>
          <Text style={s.code} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2}>{f.departureAirport ?? '?'}</Text>
          <View style={s.track} />
          <View style={s.plane}><Plane size={21} strokeWidth={2.2} color={brand.ink} fill={off ? 'transparent' : brand.ink} /></View>
          <View style={s.track} />
          <Text style={s.code} numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.2}>{f.arrivalAirport ?? '?'}</Text>
        </View>
        {planned ? clocks(planned, 'Planned', `trip-flight-planned-${f.id}`) : null}
        {latest ? clocks(latest, 'Latest', `trip-flight-latest-${f.id}`, true) : null}
        {legs?.length && !connected.has(f.id) ? <View style={s.leg}><TripLayoverLegControl tripId={tripId} of={oneFlight(f, legs)} legs={legs} onSaved={() => { void run(); onChanged?.(); }} /></View> : null}
        {mine ? (
          <View style={s.form} testID={`trip-flight-times-${f.id}`}>
            {field(f, mine, 'departureLocal', `Leaves (local time at ${f.departureAirport ?? 'that airport'})`)}
            {field(f, mine, 'arrivalLocal', `Lands (local time at ${f.arrivalAirport ?? 'that airport'})`)}
            <Text style={s.note}>A time you leave empty stays as it is.</Text>
            {problem ? <Outcome alert testID={`trip-flight-times-problem-${f.id}`}>{problem}</Outcome> : null}
            <View style={s.buttons}>
              <PlanButton
                tone="ink" label="Save times" accessibilityLabel={`Save the times of ${nameOf(f)}`} busy={sending} disabled={writing !== null}
                onPress={() => void saveTimes(f, mine)} style={s.save} testID={`trip-flight-times-save-${f.id}`}
              />
              <PlanButton label="Cancel" disabled={writing !== null} onPress={() => { setEditing(null); setProblem(null); }} testID={`trip-flight-times-cancel-${f.id}`} />
            </View>
          </View>
        ) : mayChange ? (
          <View style={s.buttons}>
            <PlanButton label="Change times" accessibilityLabel={`Change the times of ${nameOf(f)}`} disabled={writing !== null} onPress={() => edit(f)} testID={`trip-flight-edit-${f.id}`} />
            <Pressable
              onPress={() => askToRemove(f)} disabled={writing !== null} style={({ pressed }) => [s.remove, writing !== null && !sending && s.dim, pressed && s.dim]} testID={`trip-flight-remove-${f.id}`}
              accessibilityRole="button" accessibilityLabel={`Remove ${nameOf(f)} from this trip`} accessibilityState={{ disabled: writing !== null, busy: sending }}
            >
              {sending ? <ActivityIndicator size="small" color={brand.ink} /> : <Text style={s.removeText}>Remove</Text>}
            </Pressable>
          </View>
        ) : null}
        {notice?.id === f.id ? <Outcome kept={notice.kept} alert testID={`trip-flight-notice-${f.id}`}>{notice.text}</Outcome> : null}
      </View>
    );
  };

  const listed = read?.state === 'ok' && read.data.segments.some((f) => f.id === notice?.id);
  const above = notice === null || listed ? null : notice.id === null ? notice.text : `${notice.name}: ${notice.text}`;
  const Arrow = open ? ChevronUp : ChevronDown;
  return (
    <View>
      <TripRow icon={TicketsPlane} title={open ? 'Hide flights' : 'Flights on this trip'} last style={s.toggle} onPress={() => setOpen((v) => !v)} testID="trip-flights-toggle" accessibilityState={{ expanded: open }}>
        <Arrow size={24} strokeWidth={2.3} color={brand.ink} />
      </TripRow>
      {open && above ? <Outcome kept={notice?.kept} alert testID="trip-flights-notice">{above}</Outcome> : null}
      {open && oldAlerts ? <Outcome alert testID="trip-flights-old-alerts">Open your layover once, so that your return alerts get the new time.</Outcome> : null}
      {!open ? null : read === undefined ? (
        <CardWaiting testID="trip-flights-loading" label="Reading this trip's flights" style={s.waiting} />
      ) : read.state === 'off' ? (
        <View style={s.panel}><Text style={planCard.title} testID="trip-flights-off">The list of flights is not available right now.</Text></View>
      ) : read.state === 'unavailable' ? (
        <View style={s.panel} testID="trip-flights-unavailable">
          <Text style={planCard.title}>We couldn&apos;t read this trip&apos;s flights.</Text>
          <PlanButton label="Try again" accessibilityLabel="Read this trip's flights again" onPress={() => { setRead(undefined); void run(); }} style={s.again} testID="trip-flights-retry" />
        </View>
      ) : read.data.segments.length === 0 ? (
        <View style={s.panel}><Text style={planCard.title} testID="trip-flights-none">No flights yet.</Text></View>
      ) : <View style={s.list}>{read.data.segments.map(row)}</View>}
      {open && stale && read?.state === 'ok' ? <Outcome testID="trip-flights-stale">We couldn&apos;t read the flights again. This is what was read last.</Outcome> : null}
    </View>
  );
}

const s = StyleSheet.create({
  toggle: { marginHorizontal: 0 },
  waiting: { marginHorizontal: 0, marginTop: 4 },
  list: { gap: 10, marginTop: 4 },
  panel: { padding: 20, borderRadius: corner.tile, backgroundColor: brand.soft, marginTop: 4 },
  again: { marginTop: 14 },
  flight: { padding: 20, borderRadius: corner.tile, backgroundColor: brand.soft },
  top: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  title: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink },
  off: { flexDirection: 'row', alignItems: 'center', gap: 6, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: brand.orange },
  offText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.25, color: brand.ink },
  route: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  code: { ...voice.code, color: brand.ink, flexShrink: 1 },
  track: { flexGrow: 1, flexShrink: 1, height: 2, borderRadius: 1, backgroundColor: '#C6C7CF' },
  plane: { transform: [{ rotate: '45deg' }] },
  times: { gap: 4, marginTop: 14 },
  timesName: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  newer: { padding: 14, borderRadius: 18, backgroundColor: brand.tint },
  newerName: { fontWeight: '800' },
  time: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 10 },
  timeName: { fontSize: 15.5, lineHeight: 22, fontWeight: '600', letterSpacing: -0.2, color: brand.secondary, minWidth: 54 },
  timeText: { flexGrow: 1, flexShrink: 1, flexBasis: 170, fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, fontVariant: ['tabular-nums'] },
  leg: { marginTop: 12 },
  form: { gap: 16, marginTop: 18 },
  input: { backgroundColor: brand.paper },
  note: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15, color: brand.secondary },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, marginTop: 16 },
  save: { flexGrow: 1 },
  remove: { minHeight: 48, minWidth: 64, justifyContent: 'center', paddingHorizontal: 8 },
  removeText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink, textDecorationLine: 'underline' },
  dim: { opacity: 0.5 },
});
