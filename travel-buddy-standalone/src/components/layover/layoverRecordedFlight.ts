/**
 * layoverRecordedFlight — the words for the traveller's onward flight as Trips
 * last RECORDED it (census-layover L153 offline, L43 after re-entry). Pure, so
 * the copy is tested without rendering, and shared by the offline plan card and
 * the re-entry card so the two cannot word the same record differently.
 *
 * Every value printed is the server's. A value nobody recorded is said as "not
 * recorded", never left blank (blank reads as "none") and never filled from the
 * schedule. Who recorded it and when is always said, and an observation past
 * the server's `staleAfter` (the bundle TTL from the OBSERVATION instant) is
 * said to be old: gates and times change, and the departure board wins.
 */
import { fmtClock } from './layoverFormat.ts'; import { formatAgo, tr } from '../../i18n/index.ts';

export interface RecordedFlightValues {
  designator: string | null;
  gate: string | null;
  terminal: string | null;
  status: string;
  estimatedDepartureAt: string | null;
  scheduledDepartureAt: string | null;
  source: string;
  observedAt: string;
}

const STATUS_WORDS: Record<string, string> = {
  unknown: tr('layover.flightWordUnknown'),
  scheduled: tr('layover.flightWordScheduled'),
  delayed: tr('layover.flightWordDelayed'),
  boarding: tr('layover.flightWordBoarding'),
  departed: tr('layover.flightWordDeparted'),
  landed: tr('layover.flightWordLanded'),
  cancelled: tr('layover.flightWordCancelled'),
  diverted: tr('layover.flightWordDiverted'),
};

// Below, each case is a sentence of its own: "recorded by you" and "not recorded" cannot be put into a gap in every language.

function own<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

export interface RecordedFlightCopy {
  lines: string[];
  /** True once `nowMs` is at or past `staleAfter`, or when either instant is unreadable (unknown age is not fresh). */
  stale: boolean;
  staleLine: string | null;
}

export function describeRecordedFlight(
  f: RecordedFlightValues,
  opts: { timezone: string | null; nowMs: number; staleAfter: string | null },
): RecordedFlightCopy {
  const name = f.designator ?? tr('layover.yourFlight');
  const status = own(STATUS_WORDS, f.status) ?? f.status;
  const { gate, terminal } = f;
  const gateLine = gate
    ? (terminal ? tr('layover.gateTerminal', { name, gate, terminal }) : tr('layover.gateNoTerminal', { name, gate }))
    : (terminal ? tr('layover.terminalNoGate', { name, terminal }) : tr('layover.noGateNoTerminal', { name }));
  const statusLine = f.estimatedDepartureAt
    ? tr('layover.statusDeparts', { status, clock: fmtClock(f.estimatedDepartureAt, opts.timezone) })
    : f.scheduledDepartureAt
      ? tr('layover.statusScheduled', { status, clock: fmtClock(f.scheduledDepartureAt, opts.timezone) })
      : tr('layover.status', { status });
  const clock = fmtClock(f.observedAt, opts.timezone);
  const lines = [gateLine, statusLine, f.source === 'traveller' ? tr('layover.recordedByYouAt', { clock }) : f.source === 'feed' ? tr('layover.recordedByFeedAt', { clock }) : tr('layover.recordedByAt', { by: f.source, clock })];
  const observedMs = Date.parse(f.observedAt);
  const staleMs = opts.staleAfter === null ? NaN : Date.parse(opts.staleAfter);
  const stale = !Number.isFinite(observedMs) || !Number.isFinite(staleMs) || opts.nowMs >= staleMs;
  const age = Number.isFinite(observedMs) ? Math.max(0, Math.round((opts.nowMs - observedMs) / 60_000)) : null;
  const staleLine = stale
    ? (age === null ? tr('layover.recordedUnknownTimeGatesTimesChange') : tr('layover.recordedGatesTimesChangeCheckDeparture', { ago: formatAgo(age, 'minute', 'short') }))
    : null;
  return { lines, stale, staleLine };
}

/** The server's reasons there is no recorded flight, in a traveller's words. Unknown reasons are said as themselves. */
const NO_FLIGHT_WORDS: Record<string, string | null> = {
  no_flight_feed: null, // the feature is off: say nothing, as before
  not_linked_to_a_trip_flight: tr('layover.thisLayoverNotLinkedFlightTripSo'),
  no_flight_observation: tr('layover.noUpdateHasBeenRecordedFlightSo'),
  flight_unreadable: tr('layover.yourFlightCouldNotReadWhenSaved'),
};

/** `null` = nothing to say (the feature is off). */
export function noRecordedFlightSentence(reason: string | null): string | null {
  if (reason === null) return null;
  const w = own(NO_FLIGHT_WORDS, reason);
  return w === undefined ? tr('layover.noFlightDetailsSaved', { reason }) : w;
}
