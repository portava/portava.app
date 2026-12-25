/**
 * The words for a flight around a layover that has another time now (flightNews in tripLayoverConnections.ts), and for an
 * hour at an airport. Every sentence exists with the number of the flight and without one: "your next flight" would not fit
 * into the place of a number in every language.
 */
import { tr } from '../../../i18n/index.ts'; import { showClock } from '../../../lib/meetupTime.ts';

/** "5:20 PM (London time)": an hour on the clocks of an airport, or "5:20 PM UTC" when nobody knows how far the two are apart. */
export function hourWords(time: string, there: boolean, place?: string | null): string {
  const hour = showClock(time, 'numeric');
  return !there ? tr('layover.clockUtc', { time: hour }) : place ? tr('layover.clockInPlace', { time: hour, place }) : tr('layover.clockThere', { time: hour });
}

/** The time has changed and is still to come, has not changed and is to come, or is over. */
export type TimeOf = 'now' | 'plain' | 'was';

/** "BA560 now leaves at 15:50, not at 17:20." `when` and `notWhen` are finished phrases, "at 15:50". */
export function movedWords(what: 'leave' | 'land', flight: string | null, over: boolean, when: string, notWhen: string): string {
  const at = { when, when2: notWhen };
  if (what === 'leave') {
    if (flight === null) return over ? tr('layover.nextFlightWasDueToLeave', at) : tr('layover.nextFlightNowLeaves', at);
    return over ? tr('layover.flightWasDueToLeave', { flight, ...at }) : tr('layover.flightNowLeaves', { flight, ...at });
  }
  if (flight === null) return over ? tr('layover.arrivingFlightWasDueToLand', at) : tr('layover.arrivingFlightNowLands', at);
  return over ? tr('layover.flightWasDueToLand', { flight, ...at }) : tr('layover.flightNowLands', { flight, ...at });
}

/** One half of the sentence below: "BA560 leaves at 17:20". */
function half(what: 'leave' | 'land', flight: string | null, time: TimeOf, when: string): string {
  if (what === 'leave') {
    if (flight === null) return tr(time === 'now' ? 'layover.halfNextFlightNowLeaves' : time === 'plain' ? 'layover.halfNextFlightLeaves' : 'layover.halfNextFlightWasDueToLeave', { when });
    return tr(time === 'now' ? 'layover.halfFlightNowLeaves' : time === 'plain' ? 'layover.halfFlightLeaves' : 'layover.halfFlightWasDueToLeave', { flight, when });
  }
  if (flight === null) return tr(time === 'now' ? 'layover.halfArrivingFlightNowLands' : time === 'plain' ? 'layover.halfArrivingFlightLands' : 'layover.halfArrivingFlightWasDueToLand', { when });
  return tr(time === 'now' ? 'layover.halfFlightNowLands' : time === 'plain' ? 'layover.halfFlightLands' : 'layover.halfFlightWasDueToLand', { flight, when });
}

interface End { flight: string | null; time: TimeOf; when: string }

/** "BA286 now lands at 21:40, after BA560 leaves at 21:13. This connection is missed." What changed comes first; `together`: both at the same minute. */
export function missedConnectionWords(landing: End, leaving: End, landingChanged: boolean, together: boolean): string {
  const halves = { landing: half('land', landing.flight, landing.time, landing.when), leaving: half('leave', leaving.flight, leaving.time, leaving.when) };
  if (landingChanged) return tr(together ? 'layover.missedLandsAsLeaves' : 'layover.missedLandsAfterLeaves', halves);
  return tr(together ? 'layover.missedLeavesAsLands' : 'layover.missedLeavesBeforeLands', halves);
}

/** The arriving flight does not land here any more: it is cancelled, or was diverted. */
export function arrivesNoMoreWords(flight: string | null, cancelled: boolean): string {
  if (flight === null) return cancelled ? tr('layover.arrivingFlightCancelledInTrip') : tr('layover.arrivingFlightWasDiverted');
  return cancelled ? tr('layover.flightCancelledInTrip', { flight }) : tr('layover.flightWasDiverted', { flight });
}

/** "BA286 lands Wed 2 Jun 2027, 17:20 (London time)", or that the flight has no such time yet. */
export function landsLine(flight: string | null, time: string | null): string {
  if (flight === null) return time === null ? tr('layover.yourFlightHasNoLandingTime') : tr('layover.yourFlightLandsTime', { time });
  return time === null ? tr('layover.flightHasNoLandingTime', { flight }) : tr('layover.flightLandsTime', { flight, time });
}

/** The same for the departure. */
export function leavesLine(flight: string | null, time: string | null): string {
  if (flight === null) return time === null ? tr('layover.yourNextFlightHasNoDepartureTime') : tr('layover.yourNextFlightLeavesTime', { time });
  return time === null ? tr('layover.flightHasNoDepartureTime', { flight }) : tr('layover.flightLeavesTime', { flight, time });
}
