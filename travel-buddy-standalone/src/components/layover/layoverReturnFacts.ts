/**
 * Layover §15 / §16 facts — the derivations behind the Safe Return card.
 *
 * ── WHY THIS FILE HAS NO IMPORTS THAT RUN ────────────────────────────────────
 * Everything here is pure and type-only-imported, so it can be exercised by the
 * node:test runner (`pnpm test`, scripts/run-node-tests.mjs) without dragging
 * react-native through esbuild. The staleness rule in particular is the kind of
 * thing that silently never fires, so it must be testable on its own.
 *
 * ── THE CLOCK ────────────────────────────────────────────────────────────────
 * `certifiedAt` and `staleAfter` are ABSOLUTE instants stamped by the server
 * (LayoverDegradedService.buildOfflineBundle). The comparison here is therefore
 * device-now against a server-issued instant, exactly as the server's own
 * `bundleFreshness` does it — not "bundle age measured from when this screen
 * mounted", which is the comparison that would make the stale badge never fire
 * on a bundle that was already old when it arrived.
 *
 * Device clock skew is real and NOT corrected for: there is no server-time
 * header on these responses to correct against, and inventing an offset would
 * be fabricating a freshness claim the server did not make. A device running
 * behind the server reads as "fresher"; that is clamped, not hidden — see
 * `bundleFreshness`.
 */
import type {
  AbortEffect,
  CrewNotifyUnavailableReason,
  LayoverAirportIntelligence,
  LayoverCertification,
  LayoverOfflineBundle,
  OfflineUnavailableReason,
  ReturnNowStatusCapability,
  SafeReturnPosture,
} from '../../services/layover.ts';

// ── §16 offline bundle freshness ──────────────────────────────────────────────

export interface BundleFreshness {
  /** Past `staleAfter`: the deadline in the bundle must be labelled stale. */
  stale: boolean;
  /** Whole minutes since the server certified the bundle. Never negative. */
  ageMinutes: number;
  /** Whole minutes until it goes stale; 0 once it has. */
  freshForMinutes: number;
  /** False when the bundle carries unparseable instants — treat as unknown. */
  known: boolean;
}

/**
 * Mirror of the server's `bundleFreshness` (LayoverDegradedService), including
 * the `>=` boundary: at exactly `staleAfter` the bundle IS stale.
 *
 * `known: false` is not the same as fresh. A bundle whose instants do not parse
 * cannot be claimed fresh, so callers must render it as "age unknown" rather
 * than as a live deadline — which is why staleness defaults to true there.
 */
export function bundleFreshness(
  bundle: Pick<LayoverOfflineBundle, 'certifiedAt' | 'staleAfter'> | null | undefined,
  nowMs: number,
): BundleFreshness {
  const certifiedMs = bundle ? new Date(bundle.certifiedAt).getTime() : NaN;
  const staleMs = bundle ? new Date(bundle.staleAfter).getTime() : NaN;
  if (!Number.isFinite(certifiedMs) || !Number.isFinite(staleMs)) {
    return { stale: true, ageMinutes: 0, freshForMinutes: 0, known: false };
  }
  return {
    stale: nowMs >= staleMs,
    ageMinutes: Math.max(0, Math.round((nowMs - certifiedMs) / 60_000)),
    freshForMinutes: Math.max(0, Math.round((staleMs - nowMs) / 60_000)),
    known: true,
  };
}

/**
 * What a screen is allowed to say about the deadline it is holding.
 *
 * `live` — inside the TTL; the deadline may be presented as current.
 * `stale` — past `staleAfter`; the deadline is the LAST CERTIFIED one and must
 *           be labelled as such, never shown as live truth (§16 L150).
 * `unknown` — the bundle did not parse; same treatment as stale.
 */
export type DeadlineStanding = 'live' | 'stale' | 'unknown';

export interface DeadlineTruth {
  standing: DeadlineStanding;
  freshness: BundleFreshness;
  /** Never null: the deadline survives everything else going dark. */
  hardReturnTime: string;
  /** Airport-local rendering the server sent with the bundle, when it did. */
  hardReturnLocal: string | null;
  /** The caption a stale/unknown deadline MUST carry. Null when live. */
  stalenessNotice: string | null;
}

/**
 * The bundle fields this reads, and only those.
 *
 * Widened from `LayoverOfflineBundle` so that a CACHED deadline
 * (`layoverDeadlineCache.cachedDeadlineAsBundle`) goes through THIS rule rather
 * than a second, gentler one written for the offline path. A whole bundle still
 * satisfies it; a second staleness rule is how a cache ends up presenting an
 * old answer as a current one.
 */
export type DeadlineBundle = Pick<
  LayoverOfflineBundle,
  'certifiedAt' | 'staleAfter' | 'returnDeadline'
>;

export function describeDeadline(
  bundle: DeadlineBundle | null | undefined,
  fallbackHardReturnTime: string,
  nowMs: number,
): DeadlineTruth {
  const freshness = bundleFreshness(bundle, nowMs);
  const hardReturnTime = bundle?.returnDeadline?.hardReturnTime ?? fallbackHardReturnTime;
  const hardReturnLocal = bundle?.returnDeadline?.hardReturnLocal ?? null;

  if (!freshness.known) {
    return {
      standing: 'unknown',
      freshness,
      hardReturnTime,
      hardReturnLocal,
      stalenessNotice: 'This is the last confirmed return time, but we do not know from when. Check again before you rely on it.',
    };
  }
  if (freshness.stale) {
    return {
      standing: 'stale',
      freshness,
      hardReturnTime,
      hardReturnLocal,
      stalenessNotice: `Last confirmed ${freshness.ageMinutes} min ago. This return time may be out of date.`,
    };
  }
  return { standing: 'live', freshness, hardReturnTime, hardReturnLocal, stalenessNotice: null };
}

// ── which hour counts now ────────────────────────────────────────────────────

/**
 * True while the hour to be BACK BY counts for the traveller, false when it is the flight's.
 *
 * On the way back, and while the server's return posture is on (`due`), it is the hour to be back by, also once it has
 * passed: the clock must not turn to the hours until the flight then. A traveller who reports being back at the airport
 * keeps that hour while there is time to go out again (the report never relaxes the deadline). Once the posture is on, or
 * the hour has passed, there is nothing left to head back to, and the flight counts. When the flight itself has gone, no hour to be back by is left at all. With a
 * delay recorded (`late`) the departure time that has passed does not say that it has gone.
 */
export function countsToReturn(at: {
  due: boolean; returning: boolean; back: boolean; wantsToLeave: boolean; usableMinutes: number;
  hardReturnTime: string; departureTime: string; nowMs: number; late: boolean | null; /** Recorded as cancelled: somebody who is back is told that, not when to be back for it. */ off?: boolean;
}): boolean {
  if (Date.parse(at.departureTime) <= at.nowMs && at.late !== true) return false;
  const inHand = at.wantsToLeave && at.usableMinutes > 0;
  if (at.back) return !at.off && !at.due && (inHand || at.returning) && Date.parse(at.hardReturnTime) > at.nowMs;
  return at.due || at.returning || inHand;
}

/**
 * Where somebody stands on the way back. Every part of the page that speaks of it asks here, so that no two of them
 * tell a different story.
 *
 *   out   the hour to be back by counts. Also after ending a layover early while its flight can still be caught.
 *   back  they reported being back at the airport, and the report is stored. The flight is what counts.
 *   left  the departure time has passed on a layover that is still open. Nobody told Rumazi that the plane has gone: it
 *         has no flight feed, and a delay may be unreported.
 *   over  they said that they made the flight, or the layover has ended and its departure time has passed. The server
 *         closes a layover by itself soon after that hour, so with a delay recorded its closing ends nothing.
 *
 * A departure time that cannot be read is no reason to call anything over.
 */
export type ReturnMoment = 'out' | 'back' | 'left' | 'over';

/** `late`: a delay is recorded (`flightRunsLate`). A departure time that has passed then says nothing about the plane, and no alarm is taken back. `null`: nobody can tell, so nothing is called over. */
export function returnMoment(at: { status: string; back: boolean; departureTime: string; nowMs: number; late: boolean | null }): ReturnMoment {
  if (at.status === 'completed') return 'over';
  if (Date.parse(at.departureTime) <= at.nowMs && at.late !== true) return isOpen(at.status) || at.late === null ? 'left' : 'over';
  return at.back ? 'back' : 'out';
}

/** Open to the traveller and to the server: reports are taken, and the way back can still be started. */
const isOpen = (status: string) => status !== 'completed' && status !== 'cancelled' && status !== 'expired';

/**
 * "I'm back at the airport", as the server keeps it: when it was reported, or null. A report that was not stored, and
 * check-ins that could not be read, are no such report.
 */
export function reportedBack(reentry: { state: string; reportedAt?: string } | null | undefined): { at: string } | null {
  return reentry?.state === 'reentered' ? { at: reentry.reportedAt ?? '' } : null;
}

/** The hour to be back by, named for what it is now: ahead, passed, or no longer sure. Whoever is `back` is not told to be. */
export function returnHourName(standing: DeadlineStanding, hardReturnTime: string, nowMs: number, back = false, /** Its day, when that is not today (`dayAhead`). */ day: string | null = null): string {
  if (standing !== 'live') return `Last confirmed return time${day ? `, ${day}` : ''}`; const by = day ? `${day} by` : 'by';
  return Date.parse(hardReturnTime) <= nowMs ? 'You had to be back by' : back ? `If you go out again, be back ${by}` : `Be back ${by}`;
}

/** The same hour as a quiet line, where the flight counts. While it lies ahead it still holds for whoever goes out again. `due`: the return posture is on, and nobody should. */
export function returnHourAside(at: { moment: ReturnMoment; standing: DeadlineStanding; hardReturnTime: string; nowMs: number; hour: string; due?: boolean }): string {
  if (Date.parse(at.hardReturnTime) <= at.nowMs) return `The time to be back was ${at.hour}.`;
  if (at.moment !== 'back') return `The time to be back is ${at.hour}.`; if (at.due) return `${at.standing === 'live' ? 'The time to be back' : 'The last confirmed return time'} is ${at.hour}. Do not go out again.`;
  return at.standing === 'live' ? `If you go out again, be back by ${at.hour}.` : `If you go out again: the last confirmed return time is ${at.hour}.`;
}

/** The hour of the flight, named the same way. `off`: it is recorded as cancelled, and no plane leaves at that hour. `sure`: false while a delay or a new flight is recorded that the hour may not know. */
export function departureName(at: { departureTime: string; nowMs: number; off: boolean; sure: boolean; /** Its day, when that is not today (`dayAhead`). */ day?: string | null }): string {
  const day = at.day ? ` ${at.day} at` : ''; if (at.off) return `Your cancelled flight was planned for${day.replace(/^ on /, ' ')}`; const passed = Date.parse(at.departureTime) <= at.nowMs;
  return !at.sure ? `The departure time we have ${passed ? 'was' : 'is'}${day}` : passed ? 'Your flight was due to leave at' : `Your flight leaves${day || ' at'}`;
}

/** Whether the dock sends somebody to the airport. While the server's return posture is on, unless they are there already. */
export function dockOffersReturn(at: { returnFirst: boolean; back: boolean }): boolean {
  return at.returnFirst && !at.back;
}

/**
 * The buttons of the dock. Nobody who is back at the airport is sent there, and no reminder to go back is offered to them:
 * its press could only say that there is nothing to remind them of. On the way back the plan is closed and the way is
 * what is left, so its directions stand there alone. While the flight is recorded as cancelled (`off`), an hour to be
 * back by for it is nothing to be reminded of: the way to the airport, where the airline is, takes that place. The same
 * holds with a new flight while the hours are still those of the old one. Once its time is entered, the reminder is there.
 */
export function dockButtons(at: { canEdit: boolean; returnFirst: boolean; back: boolean; /** The airport's place is known. */ directions: boolean; /** The flight is recorded as cancelled, and no new one since, or the new one's time is not known. */ off?: boolean }): { main: 'return' | 'remind' | 'directions' | null; side: 'directions' | 'locals' | null } {
  if (!at.canEdit) return { main: null, side: !at.back && at.directions ? 'directions' : null };
  if (at.back) return { main: null, side: at.returnFirst ? null : 'locals' }; if (at.off && !at.returnFirst) return { main: at.directions ? 'directions' : null, side: 'locals' };
  return { main: dockOffersReturn(at) ? 'return' : 'remind', side: at.returnFirst && at.directions ? 'directions' : 'locals' };
}

/**
 * Whether the plan can still be closed from here. The server takes it while the layover is open. On the way back it is
 * offered only while a stop outside the airport is left: closing can fail half way, mark the way back and leave them.
 * `done`: somebody who is back has just closed it. The server may keep the layover open, and the button would ask again.
 */
export function canClosePlan(at: { status: string; stopsOutside: number; done?: boolean }): boolean {
  return (at.status === 'active' && !(at.done && at.stopsOutside === 0)) || (at.status === 'returning' && at.stopsOutside > 0);
}

/**
 * Whether "Can I leave the airport?" is still a question. If not, why not: its answer comes from the clock alone, and
 * the clock says "yes" also to somebody on the way back, or back, whose plan is closed.
 */
export function leaveQuestion(at: { status: string; moment: ReturnMoment }): 'open' | 'returning' | 'back' | 'left' | 'over' {
  if (at.moment !== 'out') return at.moment;
  return at.status === 'returning' ? 'returning' : isOpen(at.status) ? 'open' : 'over';
}

/** Said in place of the answer. A "no" is said even then: it still holds for whoever thinks of going out again. */
export function leaveClosedWords(closed: Exclude<ReturnType<typeof leaveQuestion>, 'open'>, refused: boolean): string {
  switch (closed) {
    case 'returning': return `You are on your way back. ${refused ? 'Do not go out again: the answer is no.' : 'The answer below comes from the clock alone and does not know that.'}`;
    case 'back': return `You are back at the airport. ${refused ? 'Do not go out again: the answer is no.' : 'The answer below comes from the clock alone and does not know that.'}`;
    case 'left': return 'Your departure time has passed. Going out is no longer the question.';
    case 'over': return 'This layover has ended, so this is no longer the question.';
  }
}

// ── §2.1 certification, said plainly ─────────────────────────────────────────

/**
 * The one honest line about WHEN an answer was computed.
 *
 * It states `computedAt` and the versions that produced it. It deliberately
 * does NOT say "up to date", "live", or "just now" — the server publishes an
 * instant, not a freshness claim, and turning one into the other is exactly the
 * fabrication §2.1 forbids. `computedAt` is returned as an ISO instant; the
 * caller formats it in the airport's timezone.
 */
export interface CertificationSummary {
  computedAt: string;
  /** e.g. "engine 2026.09.02-3 · feasibility 2026.09.05-1" */
  versionLine: string;
  /** e.g. "confidence LOW · buffer p90" — the server's own words, lowered. */
  qualityLine: string;
  /** First 8 characters of the input digest itself, without the name of its method: what a support screenshot needs. */
  inputHashShort: string;
}

export function summarizeCertification(cert: LayoverCertification | null | undefined): CertificationSummary | null {
  if (!cert) return null;
  return {
    computedAt: cert.computedAt,
    versionLine: `engine ${cert.engineVersion} · feasibility ${cert.feasibilityVersion}`,
    qualityLine: `confidence ${cert.confidence.toLowerCase()} · buffer ${cert.bufferPercentile}`,
    inputHashShort: cert.inputHash.replace(/^sha256:/, '').slice(0, 8),
  };
}

// ── §15 posture, said plainly ────────────────────────────────────────────────

export type PostureTone = 'calm' | 'warn' | 'urgent' | 'critical';

export interface PostureHeadline {
  title: string;
  body: string;
  tone: PostureTone;
  /** Label for the abort control at this state. */
  actionLabel: string;
}

/**
 * The posture is the server's statement of what to do now. This maps it to
 * words and a tone; it never re-derives the state from the clock, because a
 * second derivation is a second answer.
 *
 * THE SERVER KNOWS ONE HOUR, the one to BE BACK AT THE AIRPORT (`LayoverSafetyEngine`: the cutoff less every buffer),
 * and never one to set off: that hangs on where somebody is. So no sentence here names an hour to start back.
 *   RETURN_SOON         that hour is less than 30 minutes away
 *   RETURN_NOW          it has come
 *   CONNECTION_AT_RISK  it has passed, and so has the extra time that was kept for traffic and a late hour
 */
export function postureHeadline(posture: SafeReturnPosture | null | undefined, returning = false, /** The button that closes the plan stands below. */ canClose = true): PostureHeadline {
  const state = posture?.returnState ?? 'NORMAL', actionLabel = 'Return to airport';
  switch (state) {
    case 'CONNECTION_AT_RISK':
      return {
        title: 'Your connection is at risk',
        body: 'The time to be back at the airport has passed, and there is no spare time left. Go to the airport now and talk to your airline.',
        tone: 'critical',
        actionLabel,
      };
    case 'RETURN_NOW':
      return {
        title: 'Head back to the airport now',
        body: `${(posture?.minutesToHardReturn ?? 0) > 0 ? 'Go straight to the airport.' : 'You should be at the airport by now.'}${returning ? '' : ' Anything still on your plan will not fit.'}`,
        tone: 'urgent',
        actionLabel,
      };
    case 'RETURN_SOON':
      return {
        title: returning ? 'Go straight to the airport' : 'Start heading back soon',
        body: `The time below is when you must be back at the airport, not when to set off. ${returning ? 'Allow' : 'Finish what you are doing, and allow'} for the way.`,
        tone: 'warn',
        actionLabel,
      };
    default:
      return {
        title: returning ? 'You are on your way back' : 'You have time',
        body: returning || !canClose ? 'The time below is when you must be back at the airport.' : 'Tap below any time to cancel your plan outside the airport and head straight back.',
        tone: 'calm',
        actionLabel,
      };
  }
}

/** What the return card says once the hour to be back by is no longer the one that counts. Null while it is. */
export interface MomentWords { state: string; title: string; body: string | null }

export function momentWords(at: { moment: ReturnMoment; status: string; /** The hour of the report, in the airport's time. */ reported: string | null; /** Recorded as cancelled. */ off: boolean; /** A new flight is recorded, and the hour here is still the old one. */ renewed?: boolean; /** Recorded as departed. */ gone?: boolean; /** Past the departure time, with a delay recorded (`planeMayWait`). */ waits?: boolean; /** The airport is one that Rumazi knows the clocks of. Without them no departure time can be entered. */ clocks?: boolean }): MomentWords | null {
  const reported = at.reported ? `You reported being back at ${at.reported}` : 'You reported being back at the airport', next = `A new flight is recorded, but not when it leaves. ${at.clocks !== false && (at.status === 'active' || at.status === 'returning') ? 'Under Your flight you can enter its departure time.' : 'Ask your airline.'}`;
  switch (at.moment) {
    case 'out':
      return null;
    case 'back':
      return { state: 'Back at the airport', title: reported, body: at.off ? 'Your flight is recorded as cancelled. Talk to your airline.' : at.renewed ? next : at.gone ? 'Your flight is recorded as departed. If you missed it, talk to your airline.' : at.waits ? 'The departure time has passed, but a delay is recorded. Check the departure board.' : 'Your flight is next.' };
    case 'left':
      return at.off
        ? { state: 'Departure time passed', title: 'Your flight is recorded as cancelled', body: `${at.reported ? `${reported}. ` : ''}Talk to your airline.` }
        : at.renewed ? { state: 'Departure time passed', title: 'The time of your old flight has passed', body: `${at.reported ? `${reported}. ` : ''}${next}` } : { state: 'Departure time passed', title: 'Your flight may have left', body: `${at.reported ? `${reported}. If the plane is still there, go to your gate now.` : 'If the plane is still there, go to the airport now.'} If you missed it, talk to your airline.` };
    case 'over':
      return { state: 'This layover is over', title: endedWords(at.status), body: null };
  }
}

/** How a layover came to its end, for the traveller and never as the server's own word for it. */
export function endedWords(status: string): string {
  switch (status) {
    case 'completed': return 'You told us you made your flight';
    case 'cancelled': return 'You ended this layover early';
    case 'expired': return 'This layover closed when its departure time had passed';
    default: return 'This layover is closed';
  }
}

/** Why the card has no button that closes the plan: one sentence for each state it can be missing in. */
export function nothingToCancel(at: { status: string; moment: ReturnMoment }): string {
  if (at.moment === 'over') return 'There is nothing left to cancel.';
  if (at.status === 'returning') return `${at.moment === 'out' ? 'You are on your way back, and your' : 'Your'} plan is closed. There is nothing left to cancel.`;
  return `${endedWords(at.status)}. There is nothing left to cancel${at.moment === 'out' ? ', but the time above still counts for your flight' : ''}.`;
}

/**
 * The button that closes the plan, in the words of where somebody is: nobody who is back is told to return. Its press is
 * the same everywhere. `note` stands above it where the button alone would not say what it does.
 */
export function closePlanWords(at: { status: string; back: boolean; stopsOutside: number }): { label: string; spoken: string; note: string | null } {
  const n = at.stopsOutside, one = n === 1;
  if (at.status === 'active' && !at.back) return { label: 'Return to airport', spoken: 'Return to airport now', note: null };
  return {
    label: 'Close my plan', spoken: 'Close my plan',
    note: n > 0
      ? `Your plan still has ${one ? 'a stop' : `${n} stops`} outside the airport. Closing it removes ${one ? 'it' : 'them'}.`
      : 'You can close your plan now. You do not need to for your flight.',
  };
}

/** A report that this phone could not hand in. The page goes on as if it had not been made, and says so. `unsure`: no answer came, and it may have been stored all the same. */
export function reportNotSaved(type: 'AIRPORT_REENTRY' | 'LANDSIDE_EXIT', unsure = false): string {
  if (unsure) return type === 'AIRPORT_REENTRY'
    ? 'We could not confirm your report that you are back. Rumazi may still count you as away from the airport. Please try again below.'
    : 'We could not confirm your report that you left. Rumazi may still count you as back at the airport. The time to be back has not changed. Please try again below.';
  return type === 'AIRPORT_REENTRY'
    ? 'Your report that you are back was not saved. Rumazi still counts you as away from the airport. Please try again below.'
    : 'Your report that you left was not saved. Rumazi still counts you as back at the airport. The time to be back has not changed. Please try again below.';
}

// ── §15.1 abort effects, said plainly ────────────────────────────────────────

/**
 * What actually happened, from `effects` — reported, never swallowed.
 *
 * Only the effects a traveller can act on or would be misled by are given a
 * line. `crew_notify_unavailable` is always present on this tree and says
 * nothing a traveller can use, so it is dropped rather than dressed up.
 */
export function describeAbortEffects(effects: readonly AbortEffect[]): string[] {
  const lines: string[] = [];
  for (const e of effects) {
    switch (e) {
      case 'itinerary_cancel_failed':
        lines.push('Your stops outside the airport could NOT be removed. Check your plan.');
        break;
      case 'status_write_failed':
        lines.push('Rumazi could not note that you are on your way back.');
        break;
      case 'ledger_write_failed':
        lines.push('Your way back could not be written into the history of this layover.');
        break;
      default:
        break;
    }
  }
  return lines;
}

/**
 * `statusCapability` is an OPERATOR fact, not a traveller one: it says why the
 * session was or was not flipped to "returning". It is surfaced only when the
 * status was NOT applied, and only as an explanation for why the layover still
 * shows as active — never as a failure the traveller could fix.
 */
export function statusCapabilityNote(
  capability: ReturnNowStatusCapability | null | undefined,
  statusApplied: boolean,
): string | null {
  if (statusApplied) return null;
  switch (capability) {
    case 'flag_off':
    case 'flag_on_readers_not_widened':
      return 'Your layover stays open so you keep the countdown.';
    default:
      return null;
  }
}

// ── §16 L154 — the crew meeting point, cached ────────────────────────────────

/**
 * The server's `OfflineUnavailableReason` words, for a traveller.
 *
 * Same shape and same justification as `LayoverCrewSection`'s `REASON_TEXT`:
 * every one of these is a true state of the bundle and none of them is a
 * fault, so showing the raw code would make an honest absence look like a bug.
 *
 * EACH SENTENCE SAYS ONLY WHAT THE REASON KNOWS. `no_crew_storage` (what a
 * bundle cached before §48 still carries) and `crew_not_read` say nothing is
 * cached here; they do NOT say the traveller has no crew. Since §48 the server
 * reads the traveller's own crew and says which "no" it is — and
 * `crew_unreadable` is said as a failed read, never as "you are not in a crew".
 */
const OFFLINE_REASON_TEXT: Record<OfflineUnavailableReason, string> = {
  no_routing_provider: 'no route was saved with it',
  no_envelope_geometry: 'no map area was saved with it',
  no_flight_feed: 'no confirmed flight status was saved with it', not_linked_to_a_trip_flight: 'this layover is not linked to a flight on your trip', no_flight_observation: 'no update had been recorded for your flight', flight_unreadable: 'your flight could not be read when this was saved', // §16 L153
  no_crew_storage: 'none was saved with this layover',
  crew_not_read: 'none was saved with this layover',
  not_in_crew: 'you were not in a crew when this was saved',
  no_meeting_point_set: 'your crew has not set one',
  crew_unreadable: 'your crew could not be read when this was saved',
  no_phrase_catalogue: 'no phrases were saved with it',
  language_not_in_catalogue: 'Rumazi has no phrases in the language spoken here yet',
  plan_stays_airside: 'your plan stays inside the airport, so none were needed',
};

export interface CrewMeetingPointFacts {
  /** The server's label, trimmed. Null whenever there is not one to show. */
  label: string | null;
  /** The server's own reason word when it marked the capability unavailable. */
  reason: OfflineUnavailableReason | null;
  /** Never empty — an absent meeting point is still a sentence, not a blank. */
  sentence: string;
}

/**
 * §16 L154 "Crew — cache meeting point", read off the bundle.
 *
 * THREE OUTCOMES AND THE LAST TWO ARE THE POINT.
 *
 *   a label      surfaced verbatim. It is the crew's own
 *                `meeting_point_label`, which a crewmate typed; this does not
 *                reformat, geocode or abbreviate it.
 *   unavailable  the server said so and said why. Named, not blank.
 *   no bundle    nothing was cached at all, which is its own sentence.
 *
 * `available: true` WITH A BLANK VALUE IS TREATED AS NO LABEL. A meeting point
 * of `"   "` on screen is the empty-result failure this tree has already paid
 * for three times today: it looks like an answer and is not one.
 */
export function describeCrewMeetingPoint(
  bundle: LayoverOfflineBundle | null | undefined,
): CrewMeetingPointFacts {
  return describeCrewMeetingPointCapability(bundle?.crewMeetingPoint);
}

/**
 * The same three outcomes from the capability alone — what the device cache
 * keeps (`CachedLayoverPlan.crewMeetingPoint`), so the offline card and the
 * online card say a meeting point, or its absence, in the same words.
 */
export function describeCrewMeetingPointCapability(
  cap: LayoverOfflineBundle['crewMeetingPoint'] | null | undefined,
): CrewMeetingPointFacts {
  if (!cap) {
    return {
      label: null,
      reason: null,
      sentence: 'No crew meeting point is saved on this device.',
    };
  }
  const label = typeof cap.value === 'string' ? cap.value.trim() : '';
  if (cap.available && label) {
    return { label, reason: cap.reason ?? null, sentence: `Meet your crew at ${label}.` };
  }
  const why = cap.reason ? OFFLINE_REASON_TEXT[cap.reason] : null;
  return {
    label: null,
    reason: cap.reason ?? null,
    sentence: why
      ? `No crew meeting point saved: ${why}.`
      : 'No crew meeting point is saved on this device.',
  };
}

// ── §16 L155 — the return phrases, offline ──────────────────────────────────

/**
 * What the offline card says about the cached return phrases: the set to show,
 * or one sentence saying why there is none. A record cached before L155 (no
 * field) and a server reason are each said, never rendered as an empty list.
 */
export function describeCachedPhrases(
  cap: LayoverOfflineBundle['translationPhrases'] | null | undefined,
): { set: LayoverOfflineBundle['translationPhrases']['value']; sentence: string | null } {
  if (cap?.available && cap.value && cap.value.phrases.length > 0) return { set: cap.value, sentence: null };
  if (!cap) return { set: null, sentence: 'No phrases are saved on this device for this layover.' };
  const why = cap.reason ? OFFLINE_REASON_TEXT[cap.reason] : null;
  return { set: null, sentence: why ? `No phrases saved: ${why}.` : 'No phrases are saved on this device for this layover.' };
}

// ── §15.1 L144 — whether the crew was told ───────────────────────────────────

/**
 * The server's crew-notify reasons, for a traveller.
 *
 * Deliberately NOT exhaustive over a union: `CrewNotifyUnavailableReason` is
 * open because the vocabulary is the server's (see its docblock). A reason this
 * client has not been taught still produces the FACT — the crew was not told —
 * and simply omits the cause, rather than showing a raw code to a traveller or
 * inventing one that sounds plausible.
 */
const CREW_NOTIFY_REASON_TEXT: Record<string, string> = {
  no_crew_storage: 'there is nothing set up to reach them', crew_notify_not_enabled: 'Rumazi does not message your crew for you, so let them know yourself', not_requested: 'you did not ask us to', not_in_a_crew: 'you are not in a crew on this layover', no_crewmate_to_tell: 'there is no one in your crew we can reach for you',
  sharing_not_allowed: 'your location sharing is paused or off', crew_unreadable: 'your crew could not be checked just now', blocks_unreadable: 'your crew could not be checked just now', sharing_preferences_unreadable: 'your crew could not be checked just now', notify_failed: 'the message could not be sent',
};

/**
 * §15.1 L144's CLIENT half — what the traveller is told about their own abort.
 *
 * ── THE BOUNDARY THIS FUNCTION IS CAREFUL ABOUT ──────────────────────────────
 * Notifying a crew that a member aborted is a DISCLOSURE ABOUT THAT MEMBER, and
 * whether it should happen at all is an owner decision (OQ-3) that is NOT taken
 * here: the server holds it behind a flag seeded OFF, and the only control this
 * client has is the traveller's own per-abort "tell my crew" choice
 * (LayoverCrewAbortToggle), offered only when the server says it would honour it.
 *
 * What it does is the other half, and that half is not optional: when the
 * server reports that the traveller's abort WAS broadcast to other people, the
 * traveller is entitled to know it happened. A surface that silently swallows
 * `crewNotifiedCount` is deciding — by omission — that a traveller need not be told
 * who was told about them.
 *
 * ── WHY IT READS THE FIELDS AND NOT `effects` ────────────────────────────────
 * `crew_notify_unavailable` is an effect MARKER present on every abort that told
 * nobody (before L144, on every abort this tree served); `describeAbortEffects`
 * drops it for exactly that reason and two tests pin that it keeps doing so.
 * `crewNotifiedCount` and `crewNotifyUnavailableReason` are the VALUES, and a value
 * is what this reads.
 *
 * Returns `null` when the server reported neither — nothing happened, so
 * nothing is said. An empty string would be a sentence-shaped blank.
 */
export function describeCrewNotification(input: {
  crewNotified?: readonly string[]; /** census-layover L144: the server's COUNT (preferred); `crewNotified` is a pre-L144 server's always-empty list */ crewNotifiedCount?: number;
  crewNotifyUnavailableReason: CrewNotifyUnavailableReason | null; /** They reported being back at the airport since (`reportedBack`): that they are on their way is over then. */ back?: boolean; /** The page has just been told that they are in no crew. The server gives the reason that crews are not messaged at all also to somebody without one. */ noCrew?: boolean;
}): string | null { if (input.noCrew && !(input.crewNotifiedCount ?? input.crewNotified?.length)) return null; if (input.back) return crewNoticeOnceBack(input);
  const notified = typeof input.crewNotifiedCount === 'number' ? input.crewNotifiedCount : (input.crewNotified?.length ?? 0);
  if (notified > 0) {
    const told = notified === 1
      ? 'One crewmate was told you are heading back.' : `${notified} crewmates were told you are heading back.`;
    return input.crewNotifyUnavailableReason === 'notify_partially_failed' ? `${told} Not everyone in your crew could be reached.` : told;
  }
  const reason = input.crewNotifyUnavailableReason;
  if (!reason) return null; if (reason === 'notify_timed_out') return 'We could not confirm in time whether your crew was told you are heading back.'; // census-layover L144 fix round 1 (F3): past the abort's bound the server cannot say, so neither does this
  const why = CREW_NOTIFY_REASON_TEXT[reason];
  return why
    ? `Your crew was not told you are heading back: ${why}.`
    : 'Your crew was not told you are heading back.';
}

// ── §2.1 "degrades VISIBLY" · §22 airport maturity, said plainly ─────────────

/**
 * The traveller-facing sentence for where these minutes came from.
 *
 * Census L9 and L250 are one gap: the fallback ladder has always been real and
 * a traveller could never see which rung they were standing on. This turns the
 * server's derived provenance into words. It does NOT re-derive the provenance
 * — every branch below is keyed on `intel.tier`, which the server computed off
 * the certified record's own estimates.
 *
 * EVERY SENTENCE IS A CLAIM THE TREE CAN SUPPORT.
 *  - GENERIC says nothing about the airport went in, because nothing did.
 *  - AIRPORT_RECORD says addressable-not-curated rather than "configured for
 *    this airport": `airport_profiles`' buffer columns are `NOT NULL DEFAULT
 *    60/90/120/180/30/15/20`, so an uncurated row holds exactly the generic
 *    numbers and claiming otherwise would be the fabrication §2.1 forbids.
 *  - The live line is stated on EVERY rung but the last, because "we have no
 *    live airport conditions" is the half of L9 the ladder could never show.
 */
export type AirportIntelligenceTone = 'generic' | 'partial' | 'curated' | 'live';

export interface AirportIntelligenceSummary {
  tone: AirportIntelligenceTone;
  /** Short label for the rung, e.g. "Generic timings". */
  title: string;
  /** One sentence naming what the minutes are, and what they are not. */
  detail: string;
  /** Stated separately because its absence is the requirement, not a footnote. */
  liveLine: string;
}

export function summarizeAirportIntelligence(
  intel: LayoverAirportIntelligence | null | undefined,
  iataCode: string,
): AirportIntelligenceSummary | null {
  if (!intel) return null;
  const code = iataCode ? iataCode.toUpperCase() : 'this airport';
  const liveLine = intel.liveObserved
    ? 'They count with the current conditions at this airport.'
    : 'No live airport conditions. Queues and traffic today are not measured.';

  switch (intel.tier) {
    case 'LIVE':
      return { tone: 'live', title: 'Live airport conditions', detail: `A current report from ${code} went into these minutes.`, liveLine };
    case 'VERIFIED_RECORD':
      return {
        tone: 'curated',
        title: 'Verified airport record',
        detail: `${code} has a verified record and these minutes come from it.`,
        liveLine,
      };
    case 'AIRPORT_RECORD':
      return {
        tone: 'partial',
        title: 'Unverified airport record',
        detail: `${code} has a record of its own, but nobody has verified it. These minutes may simply be the defaults.`,
        liveLine,
      };
    default:
      return {
        tone: 'generic',
        title: 'Generic timings',
        detail: `Nothing about ${code} went into these minutes. They are this app's standard allowances for any airport.`,
        liveLine,
      };
  }
}

// ── an answer that has grown old ─────────────────────────────────────────────

const RUNGS = ['NORMAL', 'RETURN_SOON', 'RETURN_NOW', 'CONNECTION_AT_RISK'] as const;

/**
 * The posture that the return card speaks from.
 *
 * A press answers with a posture of its own. It counts until the page has read a later one, and not for the rest of the
 * visit: a calm answer from an hour ago must not stand over an hour that has come.
 *
 * Both are as old as their reading. Offline, and after a layover has ended, no new one comes, and the hour runs on. So the
 * clock may make the answer more urgent, at the same two marks as the server's (30 minutes before the hour, and the hour
 * itself). It never makes it calmer.
 */
export function postureNow(at: {
  read: SafeReturnPosture | null | undefined; readAt: string | null | undefined;
  pressed: SafeReturnPosture | null | undefined; pressedAt: string | null | undefined;
  hardReturnTime: string; nowMs: number;
}): SafeReturnPosture | null {
  const outdated = Date.parse(at.pressedAt ?? '') < Date.parse(at.readAt ?? '');
  const said = at.pressed && !outdated ? at.pressed : at.read ?? null;
  const left = minutesUntil(at.hardReturnTime, at.nowMs);
  if (!said || left === null) return said;
  const due = left <= 0 ? 'RETURN_NOW' : left <= 30 ? 'RETURN_SOON' : 'NORMAL';
  return { ...said, minutesToHardReturn: left, returnState: RUNGS.indexOf(due) > RUNGS.indexOf(said.returnState) ? due : said.returnState };
}

/** Whole minutes until an hour, counted now as the clock at the top counts them, and below zero once it has passed. Null: it cannot be read. */
export function minutesUntil(iso: string | null | undefined, nowMs: number): number | null {
  const left = Math.round((Date.parse(iso ?? '') - nowMs) / 60_000);
  return Number.isFinite(left) ? left : null;
}

/** The departure time has passed, and a delay is recorded: why the alarm goes on is said beside it. */
export function planeMayWait(at: { departureTime: string; nowMs: number; late: boolean | null }): boolean {
  return at.late === true && Date.parse(at.departureTime) <= at.nowMs;
}

/** A press that got no answer, or a refusal, in the words of where somebody is. Nobody who is back is told to head back. */
export function closeFailedWords(kind: 'offline' | 'error', back: boolean, /** What the server said of it. */ said = 'Your plan could not be closed.'): string {
  if (back) return `${kind === 'offline' ? 'We could not reach Rumazi, so your plan may still be open.' : 'Your plan could not be closed.'} You do not need to close it for your flight. You can try again.`;
  return kind === 'offline'
    ? 'We could not reach Rumazi, so your plan may still be open. Head back all the same. The return time above is the last one confirmed.'
    : `${said.trim().replace(/[^.!?]$/, '$&.')} Head back all the same.`;
}

/** What the clock at the top says while the flight counts. `word` stands in the largest print in place of the time that is left. */
export function flightFigure(at: { departureTime: string; nowMs: number; off: boolean; late: boolean | null }): { label: string; word: string | null } {
  if (at.off) return { label: 'Your flight is recorded as', word: 'Cancelled' };
  if ((minutesUntil(at.departureTime, at.nowMs) ?? 0) > 0) return { label: 'Time until departure', word: null };
  return at.late ? { label: 'Your flight is recorded as', word: 'Delayed' } : { label: 'By the departure time we have', word: 'Departed' };
}

/** The return posture is on: no time is left to go out, or to stay out. */
export const postureDue = (posture: Pick<SafeReturnPosture, 'returnState'> | null | undefined) => posture?.returnState === 'RETURN_NOW' || posture?.returnState === 'CONNECTION_AT_RISK';

/** A report that is stored, while the page could not be read again: what stands around it is from before the report. */
export function reportAhead(type: 'AIRPORT_REENTRY' | 'LANDSIDE_EXIT'): string {
  return `Your report that you ${type === 'AIRPORT_REENTRY' ? 'are back' : 'left'} is saved. This page does not show it yet.`;
}

/**
 * What a press on the way back came to, said where the press was made: the dock and the map stand far from the return
 * card, which has the whole answer. Null where the page changes by itself.
 */
export function pressAnswer(kind: 'ok' | 'partial' | 'already_ended' | 'offline' | 'error', back: boolean): string | null {
  if (kind === 'already_ended' || (kind === 'ok' && back)) return null; // the banner at the top, and the card under the button
  const plan = kind === 'ok' ? 'Your plan is closed.' : kind === 'offline' ? 'We could not reach Rumazi. Your plan may still be open.' : 'Your plan could not be closed.';
  return `${plan} ${back ? 'You can try again.' : kind === 'ok' ? 'Head back to the airport.' : 'Head back all the same.'}`;
}

/** Reasons that nobody was told with which there is no crew waiting for a word, or the traveller chose to send none. */
const NOBODY_WAITS: ReadonlySet<string> = new Set(['not_requested', 'not_in_a_crew', 'no_crewmate_to_tell', 'no_crew_storage']);

/** The same notice for somebody who is back: who was told is still said, and an untold crew is a reason to write to it. */
function crewNoticeOnceBack(input: { crewNotified?: readonly string[]; crewNotifiedCount?: number; crewNotifyUnavailableReason: CrewNotifyUnavailableReason | null }): string | null {
  const told = input.crewNotifiedCount ?? input.crewNotified?.length ?? 0, reason = input.crewNotifyUnavailableReason;
  if (told > 0) return `${told === 1 ? 'One crewmate was' : `${told} crewmates were`} told that you were heading back.${reason === 'notify_partially_failed' ? ' Not everyone in your crew could be reached.' : ''}`;
  if (!reason || NOBODY_WAITS.has(reason)) return null;
  return `${reason === 'notify_timed_out' ? 'We could not confirm whether your crew was told that you were heading back.' : 'Your crew was not told that you were heading back.'} Let them know yourself that you are at the airport.`;
}

/**
 * Whether the return card itself has the directions to the airport. The dock has them while the layover is open. It is
 * gone once the layover has ended, and the server ends one by itself soon after the departure time: with a delay recorded,
 * or reports that nobody could read, the card goes on sending people back. The phone's map opens, the server is not asked.
 */
export function cardHasDirections(at: { open: boolean; moment: ReturnMoment; back: boolean; /** The airport's place is known. */ directions: boolean }): boolean {
  return !at.open && !at.back && at.directions && (at.moment === 'out' || at.moment === 'left');
}
