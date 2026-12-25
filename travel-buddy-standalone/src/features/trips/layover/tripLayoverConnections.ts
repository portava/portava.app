/**
 * Trips × Layover: the trip's flights and the layovers between them (Layover
 * spec §3 "Trips owns flight segments", §25 "Trips: detect connection; show
 * Layover card/status; pass flight segments into session creation"; census-
 * layover L11, L267).
 *
 *   GET  /trips/:tripId/flight-segments                 the trip's flights
 *   POST /trips/:tripId/flight-segments                 add a flight (local times at each airport)
 *   GET  /trips/:tripId/layover-connections             the connections, their risk, my session
 *   POST /trips/:tripId/layover-connections             start the layover for one connection
 *   POST /trips/:tripId/flight-segments/:id/status      what I see at the airport (gate, delay, ...)
 *
 * The server owns every judgement: which two flights connect, the gap, the
 * risk, the session's times. This file only carries the answers, and keeps the
 * three states apart (shared/tripApi.ts): a refusal is named, an unreachable
 * server is "unavailable", a gate that is off is "off" and draws nothing.
 */
import { errorCopy } from '../../../lib/errorCopy.ts'; import { showClock } from '../../../lib/meetupTime.ts'; import { mayBeStored, readTripJson, sendTripWrite, writeFailureText, type ApiRead, type ApiWrite } from '../shared/tripApi.ts'; import { dateWords, instantInZone, readDateText, readTypedTime, usableZone } from '../shared/tripLocalTime.ts'; import { listed } from '../../../components/layover/layoverWords.ts'; import { codeText, formatCountdown, formatDayFirst, formatSpan, inBrackets, inOrder, joinDateTime, joinSentences, latinDigits, tr } from '../../../i18n/index.ts'; import { hourWords, missedConnectionWords, movedWords, type TimeOf } from './flightNewsWords.ts';

export type TimeBasis = 'estimated' | 'scheduled' | 'unknown';
export interface KnownTime { at: string | null; basis: TimeBasis }

export interface TripFlight {
  id: string; /** Its trip, its leg, and who entered it. An older server may leave them out. */ tripId?: string; legId?: string | null; createdBy?: string | null;
  designator: string | null;
  departureAirport: string | null;
  arrivalAirport: string | null;
  scheduledDepartureAt: string | null;
  scheduledArrivalAt: string | null;
  departureTerminal: string | null;
  arrivalTerminal: string | null;
  departureGate: string | null;
  arrivalGate: string | null;
  status: string;
  bestKnownDeparture: KnownTime;
  bestKnownArrival: KnownTime;
}

export type MissedConnectionRisk = 'on_track' | 'at_risk' | 'missed' | 'unknown';

export interface LayoverConnection {
  key: string;
  status: 'detected' | 'undetermined';
  unknowns: string[];
  airport: string;
  arrivalSegment: TripFlight;
  departureSegment: TripFlight;
  scheduledGapMinutes: number | null;
  gapMinutes: number | null;
  connectionType: 'single_booking' | 'separate_bookings' | 'unknown';
  terminalChange: boolean | null;
  missedConnection: { risk: MissedConnectionRisk; slackMinutes: number | null; processMinutes: number | null; reasons: string[] };
  session: { sessionId: string; status: string; state: string | null } | null; /** Where it sits in the trip. An older server does not say. */ placement?: Placement;
}

export interface ConnectionsBody { connections: LayoverConnection[]; degraded: boolean; degradedReasons: string[]; /** The trip's legs (null: they could not be read) and the viewer's own live layovers on it. An older server sends neither. */ legs?: TripLeg[] | null; running?: RunningLayover[] }

const isConnections = (b: any): boolean => Boolean(b) && Array.isArray(b.connections);
const isFlights = (b: any): boolean => Boolean(b) && Array.isArray(b.segments);

export function fetchLayoverConnections(tripId: string): Promise<ApiRead<ConnectionsBody>> {
  return readTripJson<ConnectionsBody>(`/api/trips/${encodeURIComponent(tripId)}/layover-connections`, isConnections).then(withPlaces);
}

export function fetchTripFlights(tripId: string): Promise<ApiRead<{ segments: TripFlight[] }>> {
  return readTripJson<{ segments: TripFlight[] }>(`/api/trips/${encodeURIComponent(tripId)}/flight-segments`, isFlights);
}

export interface StartedLayover { session: { id: string }; existed: boolean }

/** Start the layover for one detected connection. The server re-reads both flights; nothing here is trusted. */
export function startLayoverFromConnection(tripId: string, c: Pick<LayoverConnection, 'arrivalSegment' | 'departureSegment'>): Promise<ApiWrite<StartedLayover>> {
  return sendTripWrite<StartedLayover>('POST', `/api/trips/${encodeURIComponent(tripId)}/layover-connections`, {
    arrivalSegmentId: c.arrivalSegment.id,
    departureSegmentId: c.departureSegment.id,
  });
}

export interface FlightEntry {
  flight: string;
  departureAirport: string;
  arrivalAirport: string;
  /** "YYYY-MM-DDTHH:mm" at the departure airport. */
  departureLocal: string;
  /** "YYYY-MM-DDTHH:mm" at the arrival airport. */
  arrivalLocal: string;
  departureTerminal?: string;
  arrivalTerminal?: string;
  bookingRef?: string;
}

const WALL_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/;
const IATA_RE = /^[A-Za-z]{3}$/;
const FLIGHT_RE = /^\s*(?:[A-Za-z]{3}|[A-Za-z][A-Za-z0-9]|[0-9][A-Za-z])[\s-]?\d{1,4}\s*$/;

/** What is wrong with an entry before it is sent, in words; null when it can be sent. Times stay the traveller's, read on the clocks of `zones` where those are known. */
export function flightEntryProblem(e: FlightEntry, zones: Pick<FlightClocks, 'departureZone' | 'arrivalZone'> = {}): string | null {
  if (!FLIGHT_RE.test(typed(e.flight))) return tr('layover.enterFlightAirlineCodeNumberEG');
  if (!IATA_RE.test(typed(e.departureAirport)) || !IATA_RE.test(typed(e.arrivalAirport))) return tr('layover.enterBothAirports3LetterCodesE');
  if (typed(e.departureAirport).toUpperCase() === typed(e.arrivalAirport).toUpperCase()) return tr('layover.aFlightLandsDifferentAirportFromOne');
  if (!WALL_RE.test(plain(e.departureLocal)) || !WALL_RE.test(plain(e.arrivalLocal))) return tr('layover.enterBothTimesYyyyMmDdHh');
  return typedFlightTimeProblem(e.departureLocal, zones.departureZone, e.departureAirport) ?? typedFlightTimeProblem(e.arrivalLocal, zones.arrivalZone, e.arrivalAirport);
}

/** Add one flight. `idempotencyKey` is minted once per tap and reused on a retry (shared/tripApi.ts intentKey). */
export function addTripFlight(tripId: string, e: FlightEntry, idempotencyKey: string): Promise<ApiWrite<{ segment: TripFlight }>> {
  const body: Record<string, string> = {
    flight: typed(e.flight),
    departureAirport: typed(e.departureAirport).toUpperCase(),
    arrivalAirport: typed(e.arrivalAirport).toUpperCase(),
    departureLocal: plain(e.departureLocal).replace(' ', 'T'),
    arrivalLocal: plain(e.arrivalLocal).replace(' ', 'T'),
  };
  for (const k of ['departureTerminal', 'arrivalTerminal', 'bookingRef'] as const) {
    const v = typed(e[k]);
    if (v) body[k] = v;
  }
  return sendTripWrite<{ segment: TripFlight }>('POST', `/api/trips/${encodeURIComponent(tripId)}/flight-segments`, body, { idempotencyKey });
}

/** The §4.1 state, in words a traveller reads. An unrecorded state says so. */
export const LAYOVER_STATE_WORDS: Record<string, string> = {
  DETECTED: tr('layover.connectionDetected'), NEEDS_INFO: tr('layover.needsDetailFrom'), EVALUATING: tr('layover.checkingYourTime'), AIRPORT_ONLY: tr('layover.airportOnly'),
  LANDSIDE_AVAILABLE: tr('layover.timeToGoOut'), PLAN_SELECTED: tr('layover.planChosen'), EXECUTING: tr('layover.outAndAbout'), RETURN_SOON: tr('layover.headBackSoon'),
  RETURN_NOW: tr('layover.headBackNow'), RETURNING: tr('layover.returningToTheAirport'), AIRPORT_REENTERED: tr('layover.backAtTheAirport'), BOARDING: tr('layover.connectionBoarding'),
  COMPLETED: tr('layover.completed'), DISRUPTED: tr('layover.flightChangedRechecking'), CANCELLED: tr('layover.flightCancelled'), ABANDONED: tr('layover.ended'), EXPIRED: tr('layover.ended'),
};

export function stateWords(state: string | null): string {
  return state ? LAYOVER_STATE_WORDS[state] ?? state : tr('layover.statusNotRecorded');
}

/** The risk, said plainly — with its number, so "tight" is never a mood. */
export function riskWords(m: LayoverConnection['missedConnection']): string {
  switch (m.risk) {
    case 'on_track': return tr('layover.connectionOnTrack');
    case 'at_risk': return tr('layover.tightConnectionShortAirportsTransfer', { span: formatSpan(Math.abs(m.slackMinutes ?? 0), 'minute', 'short') });
    case 'missed': return m.reasons.includes('onward_cancelled') ? tr('layover.yourOnwardFlightCancelled')
      : m.reasons.includes('inbound_cancelled') ? tr('layover.yourInboundFlightCancelled')
      : tr('layover.onLatestTimesConnectionMissed');
    default: return tr('layover.connectionRiskUnknownTimeMissing');
  }
}

export function bookingWords(t: LayoverConnection['connectionType']): string {
  return t === 'single_booking' ? tr('layover.oneBooking') : t === 'separate_bookings' ? tr('layover.separateBookingsMayNeedCollectReCheck') : tr('layover.bookingNotStated');
}

export function gapWords(minutes: number | null): string {
  if (minutes === null) return tr('layover.gapUnknown');
  const sign = minutes < 0 ? '−' : '';
  const m = Math.abs(minutes);
  return formatCountdown(`${sign}${Math.floor(m / 60)}`, 'hour', m % 60);
}

const UNKNOWN_WORDS: Record<string, string> = {
  inbound_scheduled_arrival_unknown: tr('layover.missingInboundLanding'),
  onward_scheduled_departure_unknown: tr('layover.missingOnwardDeparture'),
  inbound_arrival_unknown: tr('layover.missingInboundActual'),
  onward_departure_unknown: tr('layover.missingOnwardActual'),
};
export function unknownWords(unknowns: string[]): string {
  return listed(unknowns.map((u) => UNKNOWN_WORDS[u] ?? codeText(u)), '; ');
}

// ── census-layover L153: the traveller records the gate they see ─────────────
//
// POST /trips/:tripId/flight-segments/:segmentId/status (routes/layoverConnections.ts) records an observation on the
// Trips flight as source 'traveller' (the kernel refuses a user claiming to be a feed) and re-plans that traveller's
// OWN linked layover; the layover's offline bundle then caches the gate with who recorded it and when. The owner
// approved the traveller as a producer of flight facts on 2026-10-18. Nothing here decides anything: the value is sent
// as typed (trimmed) and the server's answer is shown.

export interface GateEntry { departureGate: string }

/** What is wrong with a gate before it is sent, in words; null when it can be sent (the server's limit is 32). */
export function gateEntryProblem(e: GateEntry): string | null {
  const g = typed(e.departureGate);
  if (g.length === 0) return tr('layover.enterGateShownDepartureBoardEG');
  if (g.length > 32) return tr('layover.aGateMost32Characters');
  return null;
}

/** Record the departure gate the traveller sees for one of their trip's flights. */
export function recordTripFlightGate(tripId: string, segmentId: string, e: GateEntry): Promise<ApiWrite<{ outcome: unknown }>> {
  return sendTripWrite<{ outcome: unknown }>(
    'POST',
    `/api/trips/${encodeURIComponent(tripId)}/flight-segments/${encodeURIComponent(segmentId)}/status`,
    { departureGate: typed(e.departureGate) },
  );
}

// ── The layover as part of the trip: its leg, its flights, and the way back ──
//
//   GET    /trips/:tripId/layover-connections         also the trip's legs, where each connection sits, my live layovers
//   PUT    /trips/:tripId/flight-segments/:id/leg     put one flight in a leg of the trip, or in none
//   PATCH  /trips/:tripId/flight-segments/:id         change a flight's planned times (local at each airport)
//   DELETE /trips/:tripId/flight-segments/:id         take a flight out of the trip
//   GET    /airport/sessions/:id/journey              the trip around one of my layovers
//   POST   /airport/sessions/:id/journey              tie that layover to flights, and take their times
//   DELETE /airport/sessions/:id/journey              take that layover out of its trip
//
// Where a layover sits comes from the legs of its two flights, and the server works it out. Nothing here guesses it from an
// airport or a time. An older server sends none of this: the fields are then absent, and a screen draws what it drew before.

export interface TripLeg {
  id: string;
  legType: string;
  fromStageId: string | null;
  toStageId: string | null;
  /** What the server knows of each end: a city, or only what kind of stage it is. */
  fromLabel: string | null;
  toLabel: string | null;
  startsAt: string | null;
  endsAt: string | null;
}

const PLACEMENTS = ['within_leg', 'between_legs', 'one_leg', 'legs_disagree', 'no_leg', 'flight_removed', 'not_linked', 'unknown'] as const;
export type PlacementStatus = (typeof PLACEMENTS)[number];
export interface Placement { status: PlacementStatus; arrivalLeg: TripLeg | null; departureLeg: TripLeg | null; stageId: string | null }

/** One of the viewer's own live layovers on the trip. The server never sends another member's. */
export interface RunningLayover {
  sessionId: string;
  status: string;
  state: string | null;
  iata: string | null;
  city: string | null;
  arrivalTime: string | null;
  departureTime: string | null;
  timezone: string | null;
  /** The connection it was started from, or null for one typed by hand. */
  connectionKey: string | null;
  placement: Placement;
  /** The person has landed and the next flight has not left. */
  handedOver: boolean;
  /** The flights it is tied to, as they are now. Null: none, or it is gone. Absent: an older server, which does not say. */
  arrivalFlight?: TripFlight | null;
  departureFlight?: TripFlight | null;
}

/** One end of the layover: what the flight says and what the layover counts with. `flight` is null when nobody knows the flight's time. */
export interface TimePair { flight: string | null; layover: string }
export interface JourneyCandidate { tripId: string; tripTitle: string | null; arrivalSegment: TripFlight | null; departureSegment: TripFlight | null }
export interface LayoverJourney {
  trip: { id: string; title: string | null } | null;
  placement: Placement;
  arrivalFlight: TripFlight | null;
  departureFlight: TripFlight | null;
  agreement: { inSync: boolean; arrival: TimePair | null; departure: TimePair | null };
  candidates: JourneyCandidate[];
}

// What arrives is read field by field, so that an answer in another shape can never break a screen.

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
function listOf<T>(v: unknown, read: (x: unknown) => T | null): T[] {
  return (Array.isArray(v) ? (v as unknown[]) : []).flatMap((x) => { const one = read(x); return one === null ? [] : [one]; });
}

function legOf(v: unknown): TripLeg | null {
  const l = obj(v), id = str(l?.id);
  return l && id ? {
    id, legType: str(l.legType) ?? 'other', fromStageId: str(l.fromStageId), toStageId: str(l.toStageId),
    fromLabel: str(l.fromLabel), toLabel: str(l.toLabel), startsAt: str(l.startsAt), endsAt: str(l.endsAt),
  } : null;
}

const NOT_KNOWN: Placement = { status: 'unknown', arrivalLeg: null, departureLeg: null, stageId: null };

function placementOf(v: unknown): Placement | undefined {
  const p = obj(v);
  return p ? {
    status: PLACEMENTS.find((s) => s === p.status) ?? 'unknown',
    arrivalLeg: legOf(p.arrivalLeg), departureLeg: legOf(p.departureLeg), stageId: str(p.stageId),
  } : undefined;
}

function runningOf(v: unknown): RunningLayover | null {
  const r = obj(v), sessionId = str(r?.sessionId);
  return r && sessionId ? {
    sessionId, status: str(r.status) ?? 'active', state: str(r.state), iata: str(r.iata), city: str(r.city),
    arrivalTime: str(r.arrivalTime), departureTime: str(r.departureTime), timezone: str(r.timezone),
    connectionKey: str(r.connectionKey), placement: placementOf(r.placement) ?? NOT_KNOWN, handedOver: r.handedOver === true,
    arrivalFlight: r.arrivalFlight === undefined ? undefined : flightOf(r.arrivalFlight), departureFlight: r.departureFlight === undefined ? undefined : flightOf(r.departureFlight),
  } : null;
}

const knownTimeOf = (v: unknown): KnownTime => {
  const k = obj(v), at = str(k?.at);
  return { at, basis: at && (k?.basis === 'estimated' || k?.basis === 'scheduled') ? k.basis : 'unknown' };
};

function flightOf(v: unknown): TripFlight | null {
  const f = obj(v), id = str(f?.id);
  return f && id ? {
    id, tripId: str(f.tripId) ?? undefined, legId: str(f.legId), createdBy: str(f.createdBy), designator: str(f.designator),
    departureAirport: str(f.departureAirport), arrivalAirport: str(f.arrivalAirport),
    scheduledDepartureAt: str(f.scheduledDepartureAt), scheduledArrivalAt: str(f.scheduledArrivalAt),
    departureTerminal: str(f.departureTerminal), arrivalTerminal: str(f.arrivalTerminal),
    departureGate: str(f.departureGate), arrivalGate: str(f.arrivalGate), status: str(f.status) ?? 'unknown',
    bestKnownDeparture: knownTimeOf(f.bestKnownDeparture), bestKnownArrival: knownTimeOf(f.bestKnownArrival),
  } : null;
}

/** Legs that could not be read come as an empty list with a reason beside it. That is not a trip without legs. */
const legsUnread = (reasons: unknown): boolean => Array.isArray(reasons) && reasons.some((r) => r === 'trip_legs_unreadable' || r === 'trip_stages_unreadable');

/** Whether an airport's details were what could not be read. The other reasons are about the legs and their names. */
export function airportsUnread(b: Pick<ConnectionsBody, 'degraded' | 'degradedReasons'>): boolean {
  return b.degraded && (!b.degradedReasons?.length || b.degradedReasons.some((r) => !legsUnread([r]) && r !== 'leg_labels_unreadable'));
}

function withPlaces(read: ApiRead<ConnectionsBody>): ApiRead<ConnectionsBody> {
  if (read.state !== 'ok') return read;
  const body = read.data as ConnectionsBody & { legs?: unknown; running?: unknown };
  return { state: 'ok', data: {
    ...body,
    connections: body.connections.map((c) => ({ ...c, placement: placementOf(c.placement) })),
    legs: !Array.isArray(body.legs) ? undefined : legsUnread(body.degradedReasons) ? null : listOf(body.legs, legOf),
    running: Array.isArray(body.running) ? listOf(body.running, runningOf) : undefined,
  } };
}

// ── In words ─────────────────────────────────────────────────────────────────

const STAGE_WORDS = new Map([['city', tr('tripPayments.stageCityType')], ['transit', tr('tripPayments.stageTransit')], ['lodging', tr('tripPayments.typeLodging')], ['excursion', tr('tripPayments.stageExcursion')], ['layover', tr('tripPayments.stageLayover')]]);
const LEG_WORDS = new Map([['flight', tr('layover.legByFlight')], ['train', tr('layover.legByTrain')], ['bus', tr('layover.legByBus')], ['ferry', tr('layover.legByFerry')], ['car', tr('layover.legByCar')], ['walk', tr('layover.legByWalk')]]);

/** "Rome → Paris", or as much of it as the server knows. */
export function legName(leg: TripLeg): string {
  const [from, to] = [leg.fromLabel, leg.toLabel].map((l) => l && (STAGE_WORDS.get(l) ?? l));
  if (from && to) return inOrder(from, to);
  const leading = LEG_WORDS.get(leg.legType) ?? tr('layover.legAny');
  // "Train leg from Transit" says no place, so the kind of a stage is left out.
  return from && from === leg.fromLabel ? tr('layover.legFrom', { leg: leading, place: from }) : to && to === leg.toLabel ? tr('layover.legTo', { leg: leading, place: to }) : leading;
}

/** Where a layover sits in its trip, in one sentence. */
export function placementWords(p: Placement): string {
  const a = p.arrivalLeg && legName(p.arrivalLeg), d = p.departureLeg && legName(p.departureLeg);
  switch (p.status) {
    case 'within_leg': return a || d ? tr('layover.partOfThisLeg', { leg: a || d || '' }) : tr('layover.partOfOneLeg');
    case 'between_legs': return a && d ? tr('layover.betweenTwoLegsNamed', { leg1: a, leg2: d }) : tr('layover.betweenTwoLegs');
    case 'one_leg': return a ? tr('layover.onlyArrivingFlightInLeg', { leg: a }) : d ? tr('layover.onlyNextFlightInLeg', { leg: d }) : tr('layover.onlyOneFlightInLeg');
    case 'legs_disagree': return a && d ? tr('layover.flightsInLegsThatDoNotMeetNamed', { leg1: a, leg2: d }) : tr('layover.flightsInLegsThatDoNotMeet');
    case 'no_leg': return tr('layover.notPartOfLegYet');
    case 'flight_removed': return tr('layover.flightWasRemovedFromTrip');
    case 'not_linked': return tr('layover.notTiedToFlightYet');
    default: return tr('layover.couldNotCheckWhichLeg');
  }
}

/** "Layover in London (LHR), between BA286 and BA1442", with only what is known. */
export function layoverTitle(at: { city: string | null; iata: string | null }, c?: Pick<JourneyCandidate, 'arrivalSegment' | 'departureSegment'> | null): string {
  const where = at.city ? (at.iata ? tr('layover.layoverInAirport', { city: at.city, airport: at.iata }) : tr('layover.layoverIn', { city: at.city })) : at.iata ? tr('layover.layoverAtAirport', { airport: at.iata }) : tr('layover.yourLayover');
  const from = c?.arrivalSegment?.designator, to = c?.departureSegment?.designator;
  return from && to ? tr('layover.layoverBetweenFlights', { layover: where, flight: from, flight2: to }) : from ? tr('layover.layoverAfterFlight', { layover: where, flight: from }) : to ? tr('layover.layoverBeforeFlight', { layover: where, flight: to }) : where;
}

/** An instant on the clocks of an airport, the hour as the phone writes hours: "Wed 2 Jun 2027, 5:20 PM (London time)". Never the phone's own time: without a usable zone it is UTC, and says so. */
export function airportClock(iso: string | null | undefined, zone: string | null | undefined, place: string | null | undefined): string | null {
  const local = instantInZone(iso, zone), at = local ?? instantInZone(iso, 'UTC');
  if (!at) return null;
  return joinDateTime(dateWords(at.date), hourWords(at.time, local !== null, place));
}

/** The same without the day when that is today there: "5:20 PM (London time)". */
export function airportClockToday(iso: string | null | undefined, zone: string | null | undefined, place: string | null | undefined, now: number = Date.now()): string | null {
  const full = airportClock(iso, zone, place), known = usableZone(zone) ?? 'UTC';
  const today = instantInZone(new Date(now).toISOString(), known)?.date, at = instantInZone(iso, known);
  return full && at && at.date === today ? hourWords(at.time, usableZone(zone) !== null, place) : full;
}

/** Only the hour on those clocks, "5:20 PM", for a text that is about one day. */
export function airportHour(iso: string | null | undefined, zone: string | null | undefined): string {
  const local = instantInZone(iso, zone), at = local ?? instantInZone(iso, 'UTC');
  return local ? showClock(local.time, 'numeric') : at ? hourWords(at.time, false) : tr('layover.clockUtc', { time: '--:--' });
}

/** The same instant as somebody types it, "2027-06-02 17:20", or empty when it cannot be shown in that airport's time. */
export function airportWallTime(iso: string | null | undefined, zone: string | null | undefined): string {
  const local = instantInZone(iso, zone);
  return local ? `${local.date} ${local.time}` : '';
}

/** An airport's time zone, or null when it cannot be told now. A flight carries instants, and people read and type local times. */
export async function airportZone(iata: string): Promise<string | null> {
  // Loaded on demand: services/layover.ts reaches lib/supabase.ts, which node:test cannot load.
  const lookUp = (await import('../../../services/layover.ts')).resolveAirportByIata;
  const airport = await lookUp(iata);
  return airport?.iataCode?.toUpperCase() === iata.toUpperCase() ? usableZone(airport.timezone) : null;
}

// ── The leg of a connection, or of one flight ────────────────────────────────

/** What is put in a leg: a connection, which is two flights, or one flight that is in no connection. */
export interface LegHolder { key: string; airport?: string; placement?: Placement; arrivalSegment: TripFlight; departureSegment: TripFlight | null }

/** One flight, and the leg the server says it is in. A leg that is not among the ones the page has read is not "no leg". */
export function oneFlight(f: TripFlight, legs: TripLeg[]): LegHolder {
  const leg = legs.find((l) => l.id === f.legId) ?? null;
  return {
    key: f.id, arrivalSegment: f, departureSegment: null,
    placement: { status: leg ? 'within_leg' : f.legId ? 'unknown' : 'no_leg', arrivalLeg: leg, departureLeg: leg, stageId: null },
  };
}

/** What it can be put in: no leg, one leg, or, with two flights, two legs that meet where the person waits. */
export interface LegChoice { key: string; label: string; arrivalLegId: string | null; departureLegId: string | null }

export function legChoices(legs: TripLeg[], twoFlights = true): LegChoice[] {
  const names = legs.map(legName);
  // Two legs can carry the same name ("City → City"): then they are numbered.
  const name = (i: number) => (names.indexOf(names[i]!) === names.lastIndexOf(names[i]!) ? names[i]! : `${names[i]}${inBrackets(names.slice(0, i + 1).filter((n) => n === names[i]).length)}`);
  const starts = (l: TripLeg) => (l.startsAt ? Date.parse(l.startsAt) : NaN);
  const meeting = legs.flatMap((a, i) => legs.flatMap((d, j) => (i !== j && a.toStageId !== null && a.toStageId === d.fromStageId && !(starts(a) > starts(d))
    ? [{ key: `${a.id}:${d.id}`, label: tr('layover.betweenLegs', { leg1: name(i), leg2: name(j) }), arrivalLegId: a.id, departureLegId: d.id }] : [])));
  return [
    { key: 'none', label: tr('layover.notPartOfALeg'), arrivalLegId: null, departureLegId: null },
    ...legs.map((l, i) => ({ key: l.id, label: name(i), arrivalLegId: l.id, departureLegId: l.id })),
    ...(twoFlights ? meeting : []),
  ];
}

export function isChosen(choice: LegChoice, p: Placement): boolean {
  return p.status !== 'unknown' && (p.arrivalLeg?.id ?? null) === choice.arrivalLegId && (p.departureLeg?.id ?? null) === choice.departureLegId;
}

const segmentPath = (tripId: string, segmentId: string): string => `/api/trips/${encodeURIComponent(tripId)}/flight-segments/${encodeURIComponent(segmentId)}`;

/** Put one flight in a leg of its trip, or in none. */
export function setTripFlightLeg(tripId: string, segmentId: string, legId: string | null, idempotencyKey: string): Promise<ApiWrite<{ segment: TripFlight }>> {
  return sendTripWrite<{ segment: TripFlight }>('PUT', `${segmentPath(tripId, segmentId)}/leg`, { legId }, { idempotencyKey });
}

export type FailedWrite = Exclude<ApiWrite<unknown>, { state: 'done' }>;
export type LegSave = { state: 'saved' } | { state: 'partly' | 'failed'; failed: FailedWrite };

/**
 * A leg belongs to a flight, not to a layover, so a connection is written as its two flights, one after the other. When the
 * first is not saved the second is not sent. `partly`: the arriving flight is saved, and of the next one that is not certain.
 */
export async function saveLeg(
  tripId: string, of: Pick<LegHolder, 'arrivalSegment' | 'departureSegment'>, choice: Pick<LegChoice, 'arrivalLegId' | 'departureLegId'>,
  idempotencyKey: string, put: typeof setTripFlightLeg = setTripFlightLeg,
): Promise<LegSave> {
  const first = await put(tripId, of.arrivalSegment.id, choice.arrivalLegId, `${idempotencyKey}:in`);
  if (first.state !== 'done') return { state: 'failed', failed: first };
  if (!of.departureSegment) return { state: 'saved' };
  const second = await put(tripId, of.departureSegment.id, choice.departureLegId, `${idempotencyKey}:out`);
  return second.state === 'done' ? { state: 'saved' } : { state: 'partly', failed: second };
}

export function legSaveWords(save: LegSave, of: Pick<LegHolder, 'arrivalSegment' | 'departureSegment'>): string {
  if (save.state === 'saved') return of.departureSegment ? tr('layover.legSavedBothFlights') : tr('layover.legSaved');
  if (save.state === 'failed') return writeFailureText(save.failed);
  const first = of.arrivalSegment.designator, second = of.departureSegment?.designator, saved = first ? tr('layover.onlyFlightWasSaved', { flight: first }) : tr('layover.onlyArrivingFlightWasSaved');
  const why = save.failed.state === 'refused' ? errorCopy(save.failed.detail, '', '') : ''; return joinSentences(saved, save.failed.state !== 'refused' ? (second ? tr('layover.couldNotConfirmFlightLeg', { flight: second }) : tr('layover.couldNotConfirmNextFlightLeg')) : why ? (second ? tr('layover.flightWasRefusedWhy', { flight: second, reason: why }) : tr('layover.nextFlightWasRefusedWhy', { reason: why })) : second ? tr('layover.flightWasRefused', { flight: second }) : tr('layover.nextFlightWasRefused'));
}

// ── Changing and removing a flight ───────────────────────────────────────────

/** "YYYY-MM-DD HH:MM" at each airport. */
export interface FlightTimes { departureLocal: string; arrivalLocal: string }

/** Whose clocks a flight's two times are typed on. A zone that is not known leaves the judgement to the server. */
export interface FlightClocks { departureAirport?: string | null; arrivalAirport?: string | null; departureZone?: string | null; arrivalZone?: string | null }

const plain = (text: string): string => typed(text).replace('T', ' ').replace(/^\S+/, (date) => readDateText(date) ?? date); // a year of the Thai calendar goes out as the one that the server knows

/** What is wrong with a time that is written as it should be: no such day or hour, or one that the clocks of the airport skip or show twice. Sent all the same, it would be stored as another time. */
function typedFlightTimeProblem(text: string, zone: string | null | undefined, airport: string | null | undefined): string | null {
  const [date = '', time = ''] = plain(text).split(' '), at = typed(airport ?? undefined).toUpperCase(), both = `${date} ${time}`;
  switch (readTypedTime({ date, time, pick: null }, zone).kind) {
    case 'bad_date': return tr('layover.notARealDate', { date });
    case 'bad_time': return tr('layover.notATime', { time });
    case 'skipped': return at ? tr('layover.timeSkippedAtAirport', { time: both, airport: at }) : tr('layover.timeSkippedThere', { time: both });
    case 'twice': return at ? tr('layover.timeTwiceAtAirport', { time: both, airport: at }) : tr('layover.timeTwiceThere', { time: both });
    default: return null;
  }
}

/** What a change of times sends: only what is no longer as it was. A time left empty stays as it is. */
export function flightTimesChange(typed: FlightTimes, was: FlightTimes, at: FlightClocks = {}): { ok: true; times: Partial<FlightTimes> } | { ok: false; problem: string } {
  const times: Partial<FlightTimes> = {};
  for (const end of ['departureLocal', 'arrivalLocal'] as const) {
    const now = plain(typed[end]);
    if (!now || now === plain(was[end])) continue;
    if (!WALL_RE.test(now)) return { ok: false, problem: tr('layover.enterTimeAirportsOwnLocal') };
    const problem = end === 'departureLocal' ? typedFlightTimeProblem(now, at.departureZone, at.departureAirport) : typedFlightTimeProblem(now, at.arrivalZone, at.arrivalAirport);
    if (problem) return { ok: false, problem };
    times[end] = now.replace(' ', 'T');
  }
  return Object.keys(times).length > 0 ? { ok: true, times } : { ok: false, problem: tr('layover.nothingChangedYet') };
}

/**
 * What followed a change that is saved. Every count is of the person's OWN live layovers on the flight: that somebody else
 * on the trip has one is not theirs to know, so no words here may hint at it. `degradedReasons` names what could not be
 * done or looked at, and then the counts beside it say nothing.
 */
export interface TimesChanged {
  /** `updated`: they have the new times. `notUpdated`: they kept other ones. */
  layovers?: { updated?: number; notUpdated?: number };
  degradedReasons?: string[];
}
export interface FlightRemoved { layoversUnlinked?: number; degradedReasons?: string[] }

export function changeTripFlightTimes(tripId: string, segmentId: string, times: Partial<FlightTimes>, idempotencyKey: string): Promise<ApiWrite<TimesChanged>> {
  return sendTripWrite('PATCH', segmentPath(tripId, segmentId), times, { idempotencyKey });
}

export function removeTripFlight(tripId: string, segmentId: string, idempotencyKey: string): Promise<ApiWrite<FlightRemoved>> {
  return sendTripWrite('DELETE', segmentPath(tripId, segmentId), undefined, { idempotencyKey });
}

const layoversUnread = (reasons: string[] | undefined): boolean => (reasons ?? []).some((r) => r === 'layovers_unreadable' || r === 'follow_up_failed');

/** What became of the person's own layovers. One flight can end one layover and begin the next, and only one of them follow. */
function followedWords(moved: number, kept: number): string {
  if (kept === 0) return moved === 0 ? '' : tr('layover.yourLayoverHasNewTimes', { count: moved });
  // Why it kept them is not in the answer. No time left between the flights is the usual reason, not the only one.
  return moved === 0 ? tr('layover.yourLayoverKeptOldTimes', { count: kept })
    : tr('layover.notAllLayoversHaveNewTimes');
}

/** Whether a change of times moved a layover of the person, or nobody can say. Then what their phone keeps for it is old. */
export function mayHaveMovedMine(w: ApiWrite<TimesChanged>): boolean {
  return w.state === 'done' ? count(w.data?.layovers?.updated) > 0 || layoversUnread(w.data?.degradedReasons) : mayBeStored(w);
}

export function timesSavedWords(changed: TimesChanged | null | undefined): string {
  return joinSentences(tr('layover.timesSaved'),
    layoversUnread(changed?.degradedReasons) ? tr('layover.couldNotCheckLayoverOnThisFlight') : followedWords(count(changed?.layovers?.updated), count(changed?.layovers?.notUpdated)),
    changed?.degradedReasons?.includes('older_estimate_kept') ? tr('layover.earlierEstimateStillUsed') : '',
  );
}

export function flightRemovedWords(name: string | null, removed: FlightRemoved | null | undefined): string {
  const n = count(removed?.layoversUnlinked);
  const after = layoversUnread(removed?.degradedReasons) ? tr('layover.couldNotCheckLayoverOnIt')
    : n > 0 ? tr('layover.yourLayoverNoLongerTied', { count: n }) : '';
  return joinSentences(name === null ? tr('layover.thisFlightWasRemoved') : tr('layover.flightWasRemoved', { flight: name }), after);
}

// ── The trip around one layover ──────────────────────────────────────────────

const timePairOf = (v: unknown): TimePair | null => {
  const p = obj(v), layover = str(p?.layover);
  return layover ? { flight: str(p?.flight), layover } : null;
};

const isJourney = (b: unknown): boolean => obj(obj(b)?.placement) !== null;

function journeyOf(b: unknown): LayoverJourney {
  const j = obj(b) ?? {}, trip = obj(j.trip), tripId = str(trip?.id), agreement = obj(j.agreement);
  return {
    trip: tripId ? { id: tripId, title: str(trip?.title) } : null,
    placement: placementOf(j.placement) ?? NOT_KNOWN,
    arrivalFlight: flightOf(j.arrivalFlight), departureFlight: flightOf(j.departureFlight),
    // Only the server's word makes the times disagree. When it says nothing about them, neither does the screen.
    agreement: { inSync: agreement?.inSync !== false, arrival: timePairOf(agreement?.arrival), departure: timePairOf(agreement?.departure) },
    candidates: listOf(j.candidates, (v) => {
      const c = obj(v), id = str(c?.tripId), arrivalSegment = flightOf(c?.arrivalSegment), departureSegment = flightOf(c?.departureSegment);
      return id && (arrivalSegment || departureSegment) ? { tripId: id, tripTitle: str(c?.tripTitle), arrivalSegment, departureSegment } : null;
    }),
  };
}

const journeyPath = (sessionId: string): string => `/api/airport/sessions/${encodeURIComponent(sessionId)}/journey`;

export async function fetchLayoverJourney(sessionId: string): Promise<ApiRead<LayoverJourney>> {
  const read = await readTripJson<unknown>(journeyPath(sessionId), isJourney);
  return read.state === 'ok' ? { state: 'ok', data: journeyOf(read.data) } : read;
}

const sameMinute = (a: string, b: string): boolean => Math.round((Date.parse(a) - Date.parse(b)) / 60_000) === 0;

/** The ends where the flight has another time than the layover, or none that is known. Null: that end agrees, or has no flight. */
export function timesApart(j: LayoverJourney): { arrival: TimePair | null; departure: TimePair | null } {
  const apart = (p: TimePair | null) => (!j.agreement.inSync && p && (p.flight === null || !sameMinute(p.flight, p.layover)) ? p : null);
  return { arrival: apart(j.agreement.arrival), departure: apart(j.agreement.departure) };
}

/** A flight that is not going to be this layover's any more, whatever its times say. */
export function isOff(f: TripFlight | null): f is TripFlight {
  return f?.status === 'cancelled' || f?.status === 'diverted';
}

// ── What a layover must not miss about its flights ───────────────────────────
//
// Somebody else on the trip can change a flight, and that never moves anybody's layover. So the two can part, and whoever
// trusts the layover's times has to be told: on its own page, and on the trip's.

export interface FlightNews {
  /** The same for the same news: which flights, and the times it is about. */
  key: string;
  /** The next flight leaves earlier than counted with, or not at all, or before the first one lands: the old time is too late. */
  urgent: boolean;
  /** It is about the next flight's time. */
  leaves: boolean;
  /**
   * In the trip that is a later one than counted with. The earlier time is the safe one, and can be the person's own word:
   * so the later one is only stated, never called new. The same for any time of a trip that the person's own word did not reach.
   */
  later: boolean;
  /** It is about the time the arriving flight lands. */
  lands: boolean;
  /** The arriving flight lands when the next one has left. Nothing is left between them that could be counted with. */
  missed: boolean;
  cancelled: boolean;
  /** By its new time the next flight has left. */
  gone: boolean;
  said: string;
  /** What a button says that takes the flights' times over. */
  use: string;
}

/** Two times as they are said together, "at 3:50 PM" and "at 5:20 PM": on the airport's clocks, and with the days only when they are not the same. Behind them the times alone, "3:50 PM" and "5:20 PM". */
function saidTogether(one: string, other: string, zone: string | null): [string, string, string, string] | null {
  const known = usableZone(zone), a = instantInZone(one, known ?? 'UTC'), b = instantInZone(other, known ?? 'UTC');
  if (!a || !b) return null;
  const hour = (x: { time: string }) => (known ? showClock(x.time, 'numeric') : hourWords(x.time, false)), day = (x: { date: string }) => formatDayFirst(`${x.date}T00:00:00Z`, { weekday: 'short', timeZone: 'UTC' });
  const at = (x: { date: string; time: string }) => (a.date === b.date ? tr('layover.atTime', { time: hour(x) }) : tr('layover.onDayAtTime', { day: day(x), time: hour(x) }));
  const bare = (x: { date: string; time: string }) => (a.date === b.date ? hour(x) : tr('layover.dayAtTime', { day: day(x), time: hour(x) }));
  return [at(a), at(b), bare(a), bare(b)];
}

/** What its flights say that `counts`, the times a screen counts with, do not. Null when they agree, or nobody knows better. */
export function flightNews(
  flights: { arrival: TripFlight | null; departure: TripFlight | null }, counts: { arrivalTime: string | null; departureTime: string | null },
  zone: string | null, now: number,
  /** The departure that the person told this layover and that did not reach the trip: then the trip has nothing newer. */
  untold: string | null = null,
): FlightNews | null {
  const { arrival, departure } = flights;
  const known = (time: string | null | undefined) => (time && Number.isFinite(Date.parse(time)) ? time : null);
  const other = (time: string | null | undefined, counted: string | null) => (known(time) && counted && !sameMinute(time!, counted) ? time! : null);
  const cancelled = departure?.status === 'cancelled', comes = !cancelled && arrival?.status !== 'cancelled' && arrival?.status !== 'diverted';
  const leaves = departure && !cancelled ? other(departure.bestKnownDeparture.at, counts.departureTime) : null;
  const lands = arrival && comes ? other(arrival.bestKnownArrival.at, counts.arrivalTime) : null;
  // A flight nobody named, or without a time: then it is the time that is counted with.
  const landing = comes ? known(arrival?.bestKnownArrival.at) ?? known(counts.arrivalTime) : null, leaving = known(departure?.bestKnownDeparture.at) ?? known(counts.departureTime);
  const missed = (leaves !== null || lands !== null) && landing !== null && leaving !== null && Date.parse(landing) >= Date.parse(leaving);
  const later = !missed && leaves !== null && Date.parse(leaves) > Date.parse(counts.departureTime!);

  const first = arrival?.designator ?? null, next = departure?.designator ?? null;
  const verb = (time: string, moved: boolean): TimeOf => (Date.parse(time) > now ? (moved ? 'now' : 'plain') : 'was');
  const moved = (name: string | null, what: 'leave' | 'land', to: string, from: string) => { const at = saidTogether(to, from, zone); return at && movedWords(what, name, verb(to, true) === 'was', at[0], at[1]); };
  const missedWords = () => {
    const at = saidTogether(landing!, leaving!, zone), together = Date.parse(landing!) === Date.parse(leaving!);
    if (!at) return null;
    const [l, d] = [{ flight: first, time: verb(landing!, lands !== null), when: at[0] }, { flight: next, time: verb(leaving!, lands === null), when: at[1] }];
    return missedConnectionWords(l, d, lands !== null, together);
  };
  const own = !missed && leaves !== null && untold !== null && sameMinute(untold, counts.departureTime!);
  const inTrip = later || own ? saidTogether(leaves!, counts.departureTime!, zone) : null;
  const said = (cancelled ? [next === null ? tr('layover.nextFlightCancelledInTrip') : tr('layover.flightCancelledInTrip', { flight: next })] : missed ? [missedWords()] : [
    inTrip ? (next === null ? tr('layover.inYourTripNextFlightLeaves', { when: inTrip[0], time: inTrip[3] }) : tr('layover.inYourTripFlightLeaves', { flight: next, when: inTrip[0], time: inTrip[3] })) : leaves ? moved(next, 'leave', leaves, counts.departureTime!) : null,
    lands ? moved(first, 'land', lands, counts.arrivalTime!) : null,
  ]).filter((x): x is string => x !== null).map((x) => x[0]!.toUpperCase() + x.slice(1));
  const about = (flight: TripFlight | null, to: string | null, from: string | null) => (to ? [flight?.id, Date.parse(to), Date.parse(from ?? '')] : null);
  return said.length === 0 ? null : {
    key: JSON.stringify([cancelled ? departure.id : null, about(departure, leaves, counts.departureTime), about(arrival, lands, counts.arrivalTime)]),
    urgent: cancelled || missed || (leaves !== null && !later), leaves: leaves !== null, later: later || own, lands: lands !== null, missed, cancelled,
    gone: leaves !== null && Date.parse(leaves) <= now, said: joinSentences(...said),
    use: !inTrip ? tr('layover.useTheNewTime') : lands ? tr('layover.useTheTripsTimes') : tr('layover.useThisTime', { time: inTrip[2] }),
  };
}

export interface FlightLink { tripId: string; arrivalSegmentId?: string; departureSegmentId?: string }

const linkTo = (tripId: string, arrival: TripFlight | null, departure: TripFlight | null): FlightLink => ({
  tripId, ...(arrival ? { arrivalSegmentId: arrival.id } : {}), ...(departure ? { departureSegmentId: departure.id } : {}),
});

/** The flights the layover is tied to already, to take their times over. Null when that would change nothing or be refused. */
export function linkedAgain(j: LayoverJourney): FlightLink | null {
  const { arrival, departure } = timesApart(j);
  if (!j.trip || (!arrival && !departure) || arrival?.flight === null || departure?.flight === null || isOff(j.arrivalFlight) || isOff(j.departureFlight)) return null;
  const lands = j.agreement.arrival?.flight, leaves = j.agreement.departure?.flight;
  if (lands && leaves && Date.parse(lands) >= Date.parse(leaves)) return null; // no layover is left between them
  return linkTo(j.trip.id, j.arrivalFlight, j.departureFlight);
}

/** What else the layover could be tied to. The flights it has already are not an offer, and neither is one of them without the other. */
export function otherFlights(j: LayoverJourney): JourneyCandidate[] {
  const has = (f: TripFlight | null) => f === null || f.id === j.arrivalFlight?.id || f.id === j.departureFlight?.id;
  return j.candidates.filter((c) => !has(c.arrivalSegment) || !has(c.departureSegment));
}

/** The server ties the layover to exactly the flights named. A flight it has now and that is not among them is let go. */
export const candidateLink = (c: JourneyCandidate): FlightLink => linkTo(c.tripId, c.arrivalSegment, c.departureSegment);

export function letGoBy(c: JourneyCandidate, j: LayoverJourney): TripFlight[] {
  const taken = [c.arrivalSegment?.id, c.departureSegment?.id];
  return [j.arrivalFlight, j.departureFlight].filter((f): f is TripFlight => f !== null && !taken.includes(f.id));
}

async function changeJourney(sessionId: string, method: 'POST' | 'DELETE', link?: FlightLink): Promise<ApiWrite<LayoverJourney>> {
  const w = await sendTripWrite<unknown>(method, journeyPath(sessionId), link);
  if (w.state !== 'done') return w;
  return isJourney(w.data) ? { ...w, data: journeyOf(w.data) } : { state: 'unavailable', detail: tr('itinerary.unreadableResponse') };
}

/** Tie the layover to these flights and give it their times. The server reads every flight again and answers with the new journey. */
export const tieLayoverToFlights = (sessionId: string, link: FlightLink): Promise<ApiWrite<LayoverJourney>> => changeJourney(sessionId, 'POST', link);

/** Take the layover out of its trip. It keeps its times, and the answer says what it can be tied to again. */
export const takeLayoverOutOfTrip = (sessionId: string): Promise<ApiWrite<LayoverJourney>> => changeJourney(sessionId, 'DELETE');

// ── The traveller says when the next flight leaves ───────────────────────────

/** How long the answer is waited for. After that nobody knows whether the trip has the time. */
const REPORT_WAIT_MS = 20_000;

/**
 * Tell the trip when one of its flights leaves now. The door is the one for a gate: what a traveller sees at the airport,
 * recorded as theirs. It takes a time on the clocks of the airport the flight leaves from. A time that those clocks show
 * twice, or that cannot be told in them, is not sent: it could be stored as another one.
 */
export async function reportFlightDeparture(tripId: string, segmentId: string, departsAt: string, zone: string | null): Promise<ApiWrite<{ outcome: unknown }>> {
  const local = airportWallTime(departsAt, zone), [date = '', time = ''] = local.split(' ');
  if (readTypedTime({ date, time, pick: null }, zone).kind !== 'ok') return { state: 'unavailable', detail: 'no single local time', sent: false }; // i18n-ignore: never shown
  const wait = new AbortController(), timer = setTimeout(() => wait.abort(), REPORT_WAIT_MS);
  try {
    return await sendTripWrite<{ outcome: unknown }>('POST', `${segmentPath(tripId, segmentId)}/status`, { estimatedDepartureLocal: local.replace(' ', 'T') }, { signal: wait.signal });
  } finally { clearTimeout(timer); }
}

/** What is said when the layover has the new time, and the trip has not or may have not. Null: both have it. */
export function departureReportWords(name: string | null, w: ApiWrite<unknown>): string | null {
  const flight = name;
  return w.state === 'done' ? null
    : mayBeStored(w) ? (flight === null ? tr('layover.couldNotConfirmTimeForTripNextFlight') : tr('layover.couldNotConfirmTimeForTrip', { flight }))
    : flight === null ? tr('layover.tripStillHasOldTimeNextFlight') : tr('layover.tripStillHasOldTime', { flight });
}

/** What was typed, with the digits 0-9: a flight, a time or a gate is a code, also where the keyboard has its own digits. */
function typed(text: string | undefined): string {
  return latinDigits(text ?? '').trim();
}
