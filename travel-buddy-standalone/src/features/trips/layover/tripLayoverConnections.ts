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
import { readTripJson, sendTripWrite, type ApiRead, type ApiWrite } from '../shared/tripApi.ts'; import { listed } from '../../../components/layover/layoverWords.ts'; import { codeText, formatCountdown, formatSpan, latinDigits, tr } from '../../../i18n/index.ts';

export type TimeBasis = 'estimated' | 'scheduled' | 'unknown';
export interface KnownTime { at: string | null; basis: TimeBasis }

export interface TripFlight {
  id: string;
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
  session: { sessionId: string; status: string; state: string | null } | null;
}

export interface ConnectionsBody { connections: LayoverConnection[]; degraded: boolean; degradedReasons: string[] }

const isConnections = (b: any): boolean => Boolean(b) && Array.isArray(b.connections);
const isFlights = (b: any): boolean => Boolean(b) && Array.isArray(b.segments);

export function fetchLayoverConnections(tripId: string): Promise<ApiRead<ConnectionsBody>> {
  return readTripJson<ConnectionsBody>(`/api/trips/${encodeURIComponent(tripId)}/layover-connections`, isConnections);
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

/** What is wrong with an entry before it is sent, in words; null when it can be sent. Times stay the traveller's. */
export function flightEntryProblem(e: FlightEntry): string | null {
  if (!FLIGHT_RE.test(typed(e.flight))) return tr('layover.enterFlightAirlineCodeNumberEG');
  if (!IATA_RE.test(typed(e.departureAirport)) || !IATA_RE.test(typed(e.arrivalAirport))) return tr('layover.enterBothAirports3LetterCodesE');
  if (typed(e.departureAirport).toUpperCase() === typed(e.arrivalAirport).toUpperCase()) return tr('layover.aFlightLandsDifferentAirportFromOne');
  if (!WALL_RE.test(typed(e.departureLocal)) || !WALL_RE.test(typed(e.arrivalLocal))) return tr('layover.enterBothTimesYyyyMmDdHh');
  return null;
}

/** Add one flight. `idempotencyKey` is minted once per tap and reused on a retry (shared/tripApi.ts intentKey). */
export function addTripFlight(tripId: string, e: FlightEntry, idempotencyKey: string): Promise<ApiWrite<{ segment: TripFlight }>> {
  const body: Record<string, string> = {
    flight: typed(e.flight),
    departureAirport: typed(e.departureAirport).toUpperCase(),
    arrivalAirport: typed(e.arrivalAirport).toUpperCase(),
    departureLocal: typed(e.departureLocal).replace(' ', 'T'),
    arrivalLocal: typed(e.arrivalLocal).replace(' ', 'T'),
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

/** What was typed, with the digits 0-9: a flight, a time or a gate is a code, also where the keyboard has its own digits. */
function typed(text: string | undefined): string {
  return latinDigits(text ?? '').trim();
}
