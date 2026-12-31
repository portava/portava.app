/**
 * Which disruption state the layover screen shows, and from whose memory
 * (census-layover L148, round 2).
 *
 * ── THE SERVER REMEMBERS, AND NOW IT SAYS SO ON EVERY READ ──────────────────
 * `GET /api/airport/sessions/:id/overview` carries a `disruption` member read
 * from the same ledger `POST /:id/disruption` writes (`layover_events`, through
 * `readDisruptionState`). So a reload shows the SERVER's memory of the flight,
 * including a report made from another device — not this phone's copy of the
 * last answer it happened to see.
 *
 * Three answers, three different facts:
 *   known, source `ledger`   a report is recorded; this is its state.
 *   known, source `default`  nothing has ever been reported for this layover.
 *   unknown                  the server could not read its ledger. NOT "no
 *                            disruption": the screen says it does not know.
 *
 * ── THE PHONE'S COPY IS A FALLBACK, NAMED AS ONE ────────────────────────────
 * `services/layoverDisruption.ts` keeps the server's last RECORDED answer on
 * the device. It is shown only when the server's member is unknown (or an older
 * server sent none), and the card captions it as this phone's copy. When the
 * server says what it remembers, the phone's copy is not shown at all — not
 * even when it disagrees, because the server's ledger is what the next report
 * starts from.
 *
 * ── A PRESS IN THIS MOUNT ───────────────────────────────────────────────────
 * The answer to a report the traveller just made IS the server's answer, and
 * carries what the overview member does not (the previous state, the recompute).
 * It stays on screen until the overview shows a LEDGER ROW RECORDED AFTER the
 * one it showed when the press was made, in a DIFFERENT state: a later report,
 * typically from another device. A re-read that merely catches up with the
 * press (same state) keeps the richer answer; an overview read that was already
 * in flight when the press was made (same or older row) cannot overwrite it.
 *
 * Pure, so the rule is pinned without a renderer.
 */
import type { DisruptionAnswer, DisruptionRecovery, RecoveryHelp } from '../../services/layoverDisruption.ts';

/** The overview member as this client reads it. `null` from the parser = the server sent none. */
export type OverviewDisruption =
  | {
      status: 'known';
      /** The state the server's ledger holds. A string: an unknown code is shown as itself. */
      state: string;
      /** `ledger` = a recorded report; `default` = nothing was ever reported. */
      source: 'ledger' | 'default';
      /** Who made the recorded report (`traveller` on this tree), or null when nothing was. */
      reportedBy: string | null;
      /** When the server recorded it (the ledger row's own time), or null. */
      recordedAt: string | null; /** The departure time before the first report, or null. */ baselineDepartureTime?: string | null;
      /** The server's recovery posture for that state (`recoveryPosture`). */
      recovery: DisruptionRecovery | null;
    }
  | {
      status: 'unknown';
      /** The server's reason code (`ledger_unreadable`), or `malformed` for a member this build cannot read. */
      reason: string;
      /** The server's sentence, when it sent one. */
      message: string | null;
    };

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null;
}

function helpOf(v: unknown): RecoveryHelp {
  // Only a literal `true` is help — the same rule `services/layoverDisruption.ts` applies to a report's answer.
  if (!isRecord(v)) return { available: false, reason: null };
  return { available: v.available === true, reason: str(v.reason) };
}

function recoveryOf(v: unknown): DisruptionRecovery | null {
  if (!isRecord(v)) return null;
  return {
    recoveryNeeded: v.recoveryNeeded === true,
    rebooking: helpOf(v.rebooking),
    airlineContact: helpOf(v.airlineContact),
    airportHelp: helpOf(v.airportHelp),
  };
}

const MALFORMED: OverviewDisruption = { status: 'unknown', reason: 'malformed', message: null };

/**
 * The overview's `disruption` member, read defensively.
 *
 * `null` ONLY when the member is absent (a server that predates it). Anything
 * present that this build cannot read is `unknown` — the server said something
 * about the flight, and "we could not read it" is the truthful rendering of
 * that, never "nothing reported".
 */
export function overviewDisruptionOf(v: unknown): OverviewDisruption | null {
  if (v === undefined || v === null) return null;
  if (!isRecord(v)) return MALFORMED;
  if (v.status === 'unknown') {
    return { status: 'unknown', reason: str(v.reason) ?? 'unknown', message: str(v.message) };
  }
  if (v.status !== 'known') return MALFORMED;
  const state = str(v.state);
  if (!state || (v.source !== 'ledger' && v.source !== 'default')) return MALFORMED;
  return {
    status: 'known',
    state,
    source: v.source,
    reportedBy: str(v.reportedBy),
    recordedAt: str(v.recordedAt), baselineDepartureTime: str(v.baselineDepartureTime),
    recovery: recoveryOf(v.recovery),
  };
}

/** The ledger row's time the overview showed, or null when it showed none. */
export function ledgerRecordedAt(member: OverviewDisruption | null): string | null {
  return member && member.status === 'known' && member.source === 'ledger' ? member.recordedAt : null;
}

export type KnownLedgerDisruption = Extract<OverviewDisruption, { status: 'known' }>;

export type DisruptionView =
  /** The answer to a report made in this mount — the server's own reply. */
  | { from: 'press'; answer: DisruptionAnswer; serverUnknown: boolean }
  /** The server's memory, from the overview. */
  | { from: 'server'; member: KnownLedgerDisruption; serverUnknown: false }
  /** This phone's copy — ONLY because the server's memory is unknown or was not sent. */
  | { from: 'phone'; answer: DisruptionAnswer; serverUnknown: boolean }
  /** Nothing to show: the server says nothing was reported, or nobody knows anything. */
  | { from: 'none'; serverUnknown: boolean };

/** `a` strictly later than `b`; a row is later than no row; an unreadable instant is never later. */
function recordedLater(a: string | null, b: string | null): boolean {
  if (!a) return false;
  const am = Date.parse(a);
  if (!Number.isFinite(am)) return false;
  if (!b) return true;
  const bm = Date.parse(b);
  return !Number.isFinite(bm) || am > bm;
}

/** The page has a report that was stored after the one it had at a press. What became of a press without an answer can be read there then. */
export function laterReport(member: OverviewDisruption | null, against: string | null): boolean {
  return recordedLater(ledgerRecordedAt(member), against);
}

/**
 * Decide what the card shows.
 *
 * @param server       the overview member (`overviewDisruptionOf`), or null when absent
 * @param held         the answer the card holds: a press's answer, or this phone's copy
 * @param heldFrom     which of the two `held` is (`null` when nothing is held)
 * @param heldAgainst  for a press: the ledger row time the overview showed when the press was made
 */
export function chooseDisruptionView(
  server: OverviewDisruption | null,
  held: DisruptionAnswer | null,
  heldFrom: 'press' | 'phone' | null,
  heldAgainst: string | null,
): DisruptionView {
  const serverUnknown = server?.status === 'unknown';
  const ledger = server && server.status === 'known' && server.source === 'ledger' ? server : null;

  if (held && heldFrom === 'press') {
    if (ledger && recordedLater(ledger.recordedAt, heldAgainst) && ledger.state !== held.state) {
      return { from: 'server', member: ledger, serverUnknown: false };
    }
    return { from: 'press', answer: held, serverUnknown };
  }
  if (server && server.status === 'known') {
    return ledger ? { from: 'server', member: ledger, serverUnknown: false } : { from: 'none', serverUnknown: false };
  }
  if (held && heldFrom === 'phone') return { from: 'phone', answer: held, serverUnknown };
  return { from: 'none', serverUnknown };
}

/** The sentence for a server that could not read its own memory. Never "nothing reported". */
export function serverUnknownSentence(member: OverviewDisruption | null): string {
  const said = member && member.status === 'unknown' ? member.message : null;
  return said ?? 'Rumazi could not read this flight\'s disruption history just now, so it cannot say whether a delay or cancellation was reported.';
}

/**
 * Recorded as cancelled, by a report made here or by Trips for the flight of somebody who is back at the airport, and
 * no new flight confirmed since. Nothing leaves at the departure time then, and no part of the page may say so.
 */
export function flightCalledOff(member: OverviewDisruption | null, reentry?: { state: string; flight?: { state: string; flight?: { status: string } } } | null): boolean {
  if (member?.status === 'known' && member.source === 'ledger') {
    if (member.state === 'CANCELLED' || member.state === 'REBOOKING') return true;
    if (member.state === 'RECOVERY') return false;
  }
  return reentry?.state === 'reentered' && reentry.flight?.state === 'observed' && reentry.flight.flight?.status === 'cancelled';
}

/**
 * A delay is recorded, or Trips expects the flight of somebody who is back later than now. A delay reported in minutes
 * leaves the layover's departure time as it was, so the plane can still be there once that time has passed.
 *
 * `null`: the reports could not be read, so nobody can tell. Both answers end with the longest delay that they can stand
 * for (`LATE_HOURS`, counted from the first departure time): a page that is opened days later warns of nothing.
 */
export function flightRunsLate(member: OverviewDisruption | null, reentry: { state: string; flight?: { state: string; flight?: { estimatedDepartureAt?: string | null } } } | null | undefined, nowMs: number, departureTime: string): boolean | null {
  if (reentry?.state === 'reentered' && reentry.flight?.state === 'observed' && Date.parse(reentry.flight.flight?.estimatedDepartureAt ?? '') > nowMs) return true;
  const within = (from: string, hours: number) => nowMs - Date.parse(from) < hours * 3_600_000;
  if (member?.status === 'unknown') return within(departureTime, LATE_HOURS.OVERNIGHT) ? null : false;
  if (member?.status !== 'known' || member.source !== 'ledger' || !Object.hasOwn(LATE_HOURS, member.state)) return false;
  return within(Number.isFinite(Date.parse(member.baselineDepartureTime ?? '')) ? member.baselineDepartureTime! : departureTime, LATE_HOURS[member.state]);
}

/** The server's own limits for its three kinds of delay: under 3 hours, under 8 hours, and the longest that it takes. */
const LATE_HOURS: Record<string, number> = { DELAYED: 3, SEVERE_DELAY: 8, OVERNIGHT: 72 };

type TripsFlight = { state: string; flight?: { state: string; flight?: { status: string; estimatedDepartureAt?: string | null } } } | null | undefined;

/** What is recorded about the flight, for every part of the page that names it: one reading, so that no two of them differ. */
export interface FlightRecord {
  /** Cancelled, and no new flight since. */ off: boolean;
  /** Delayed. `null`: the reports could not be read. */ late: boolean | null;
  /** A new flight is recorded, and the departure time here is still that of the old one. */ renewed: boolean;
  /** Trips has it as departed. */ gone: boolean;
  /** Whether the departure time here is the one that the flight is known by now. False with a new flight (its hour may never have been entered), with a delay that did not move it, with a flight on schedule whose time a delay has moved, and beside another hour from Trips. */ sure: boolean;
}

export function flightRecord(at: { disruption: OverviewDisruption | null; reentry: TripsFlight; departureTime: string; nowMs: number }): FlightRecord {
  const { disruption: told, reentry } = at, state = told?.status === 'known' && told.source === 'ledger' ? told.state : null;
  const trips = reentry?.state === 'reentered' && reentry.flight?.state === 'observed' ? reentry.flight.flight : undefined;
  const expected = Date.parse(trips?.estimatedDepartureAt ?? ''), elsewhere = Number.isFinite(expected) && Math.abs(expected - Date.parse(at.departureTime)) >= 60_000;
  return {
    off: flightCalledOff(told, reentry), late: flightRunsLate(told, reentry, at.nowMs, at.departureTime),
    renewed: state === 'RECOVERY' && sameHourAsBefore(told, at.departureTime), gone: trips?.status === 'departed' || trips?.status === 'landed',
    sure: state !== 'RECOVERY' && !(state !== null && Object.hasOwn(LATE_HOURS, state) && sameHourAsBefore(told, at.departureTime)) && !(state === 'CONNECTION' && movedSince(told, at.departureTime)) && !elsewhere,
  };
}

/** The departure time is still the one from before the first report. */
function sameHourAsBefore(told: OverviewDisruption | null, departureTime: string): boolean {
  return told?.status === 'known' && Date.parse(told.baselineDepartureTime ?? '') === Date.parse(departureTime);
}

/** The departure time is known to be another one than before the first report. */
function movedSince(told: OverviewDisruption | null, departureTime: string): boolean {
  return told?.status === 'known' && Number.isFinite(Date.parse(told.baselineDepartureTime ?? '')) && !sameHourAsBefore(told, departureTime);
}

const RECORDED: Record<string, string> = {
  CONNECTION: 'Flight recorded as on schedule',
  DELAYED: 'Delay recorded',
  SEVERE_DELAY: 'Long delay recorded',
  OVERNIGHT: 'Overnight delay recorded',
  CANCELLED: 'Cancellation recorded',
  REBOOKING: 'Offer of a new flight recorded',
  RECOVERY: 'New flight recorded',
};
/** Without a flight: what to do now, and what to report next. */
const NEXT_STEP: Record<string, string> = { CANCELLED: 'Talk to your airline, and report a new flight here', REBOOKING: 'Report here when your new flight is confirmed' };

/**
 * What the short way to "Your flight" says, near the flight times. A report that is recorded is named with its time;
 * one that could not be read is not passed over as if nobody had made one. What Trips recorded for somebody who is back
 * (`reentry`) is named too: the card above speaks of it. An hour that does not know the report yet is said to be such a one.
 */
export function flightNews(member: OverviewDisruption | null, clock: (iso: string) => string, about?: { reentry: TripsFlight; departureTime: string; /** The airport is one that Rumazi knows the clocks of. Without them no new time can be entered. */ clockKnown?: boolean }): { title: string; detail: string; recorded: boolean } {
  const ledger = member?.status === 'known' && member.source === 'ledger' ? member : null, trips = about?.reentry?.state === 'reentered' && about.reentry.flight?.state === 'observed' ? about.reentry.flight.flight?.status : null;
  if ((trips === 'cancelled' && !['CANCELLED', 'REBOOKING', 'RECOVERY'].includes(ledger?.state ?? '')) || (trips === 'delayed' && !ledger)) {
    return { title: trips === 'cancelled' ? 'Your trip has this flight as cancelled' : 'Your trip has this flight as delayed', detail: member?.status === 'unknown' ? 'We could not read earlier reports' : 'Report it here too', recorded: true };
  }
  if (ledger) {
    const what = Object.hasOwn(RECORDED, ledger.state) ? RECORDED[ledger.state] : 'Flight change recorded', old = !!about && sameHourAsBefore(ledger, about.departureTime);
    const detail = ledger.state === 'RECOVERY' ? (old ? `The times above are from your old flight.${about?.clockKnown === false ? '' : ' Enter the new time'}` : 'Check that the times above are the new ones') : Object.hasOwn(NEXT_STEP, ledger.state) ? NEXT_STEP[ledger.state] : old && Object.hasOwn(LATE_HOURS, ledger.state) ? 'Not in the times above yet' : ledger.state === 'CONNECTION' && about && movedSince(ledger, about.departureTime) ? 'Check that the times above are right' : 'See it or change it';
    return { title: ledger.recordedAt ? `${what} at ${clock(ledger.recordedAt)}` : what, detail, recorded: true };
  }
  return {
    title: 'Has your flight changed?',
    detail: member?.status === 'unknown' ? 'We could not read earlier reports' : 'Delayed, moved or cancelled',
    recorded: false,
  };
}
