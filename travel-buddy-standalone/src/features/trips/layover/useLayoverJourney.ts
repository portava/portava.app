/**
 * The trip around one layover, read once for its whole page: the warning at the top and the journey card further down.
 * Both change it through here too, so what one of them sends and hears is never at odds with the other.
 *
 * While the layover is live it is also read every minute. Somebody else on the trip can move a flight at any time, and
 * nobody should have to touch the phone, or leave the page, to find out.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { usePrivateFocusEffect } from '../../../hooks/usePrivateSurfaceKey.ts';
import { mayBeStored, writeFailureText, type ApiRead, type ApiWrite } from '../shared/tripApi.ts';
import { useKeptRead, type KeptRead } from '../shared/useKeptRead.ts';
import {
  departureReportWords, fetchLayoverJourney, reportFlightDeparture, takeLayoverOutOfTrip, tieLayoverToFlights, type FlightLink, type LayoverJourney,
} from './tripLayoverConnections.ts'; import { tr } from '../../../i18n/index.ts';

const EVERY_MS = 60_000;

/** The control of the warning at the top of the page. What comes of it is said there, and not on the card. */
export const NEW_TIME = 'new-time';

export interface LayoverJourneyState extends Omit<KeptRead<LayoverJourney>, 'take'> {
  /** The control whose change is on its way. */
  sending: string | null;
  /** What came of the last change, for the control that made it. */
  result: { by: string; saved: boolean; text: string } | null;
  /** Tie the layover to these flights, and give it their times. */
  attach: (by: string, link: FlightLink) => Promise<void>;
  /** Take the layover out of its trip. `done` is said when it is out. */
  leave: (by: string, done: string) => Promise<void>;
  /**
   * The layover has a new departure time, by the person's own word about the next flight: tell that flight in the trip too.
   * `at`: the airport of the layover. Answers with what to say when the trip may still have the old time, or null.
   */
  tell: (departsAt: string, at: { iata: string | null; zone: string | null }) => Promise<string | null>;
  /** That is on its way, or has arrived and was not read back yet: what `read` has as the next flight's time is outdated. */
  telling: boolean;
  /** There is a flight in the trip that `tell` reaches. */
  tells: boolean;
  /** The departure that the trip could not be told, or did not confirm. */
  untold: string | null;
}

interface Options {
  live: boolean;
  /** Changes when the page itself was read again. */
  refreshKey?: number;
  /** The layover has other times or another trip now, or is over: read the page again. */
  onChanged?: () => void;
  /** Nobody knows whether it has. What is on the page is still the best there is: it stays while it is read again. */
  onUnsure?: () => void;
  /** Test seams. */
  load?: typeof fetchLayoverJourney;
  tie?: typeof tieLayoverToFlights;
  takeOut?: typeof takeLayoverOutOfTrip;
  report?: typeof reportFlightDeparture;
}

/** The server's reasons for refusing a layover that ended while its page was open. */
const OVER = ['session_not_active', 'session_not_found'];

export function useLayoverJourney(sessionId: string | undefined, options: Options): LayoverJourneyState {
  const { live, refreshKey = 0, onChanged, onUnsure, load = fetchLayoverJourney, tie = tieLayoverToFlights, takeOut = takeLayoverOutOfTrip, report = reportFlightDeparture } = options;
  const { take, ...kept } = useKeptRead(sessionId, refreshKey, load);
  const { refresh } = kept;
  usePrivateFocusEffect(useCallback(() => {
    if (!live) return () => {};
    const timer = setInterval(() => { void refresh(); }, EVERY_MS);
    return () => clearInterval(timer);
  }, [live, refresh]));

  const [change, setChange] = useState<{ sessionId: string; sending: string | null; result: LayoverJourneyState['result']; times?: boolean } | null>(null);
  // Set at once, so that the second of two quick taps finds it.
  const busy = useRef(false);
  const shown = useRef(sessionId);
  useEffect(() => { shown.current = sessionId; }, [sessionId]);

  async function send(by: string, write: (id: string) => Promise<ApiWrite<LayoverJourney>>, done: string, times = false) {
    if (busy.current || sessionId === undefined) return;
    busy.current = true;
    setChange({ sessionId, sending: by, result: null });
    const w = await write(sessionId);
    busy.current = false;
    if (shown.current !== sessionId) return;
    setChange({ sessionId, sending: null, result: { by, saved: w.state === 'done', text: w.state === 'done' ? done : writeFailureText(w) }, times });
    if (w.state === 'done') take(w.data);
    else void refresh(); // a refusal can mean that a flight changed or went meanwhile
    if (w.state === 'done' || (w.state === 'refused' && OVER.includes(w.reason))) onChanged?.();
    else if (mayBeStored(w)) onUnsure?.();
  }

  // `read`: what was known when the trip had the time. The next answer has it too.
  const [told, setTold] = useState<{ sessionId: string; read: ApiRead<LayoverJourney> | undefined | 'sending' } | null>(null);
  const [untold, setUntold] = useState<{ sessionId: string; departsAt: string } | null>(null);
  const newest = useRef(kept.read);
  useEffect(() => { newest.current = kept.read; }, [kept.read]);
  const j = kept.read?.state === 'ok' ? kept.read.data : null, flight = j?.departureFlight;
  // Who changes the time of a flight that is cancelled speaks of another one.
  const tells = !!j?.trip && !!flight && flight.status !== 'cancelled';
  async function tell(departsAt: string, at: { iata: string | null; zone: string | null }): Promise<string | null> {
    if (sessionId === undefined || !tells || !j?.trip || !flight) return null;
    setTold({ sessionId, read: 'sending' });
    const w = await report(j.trip.id, flight.id, departsAt, flight.departureAirport === at.iata ? at.zone : null)
      .catch((): ApiWrite<never> => ({ state: 'unavailable', detail: tr('itinerary.unexpectedError') }));
    setTold(w.state === 'done' ? { sessionId, read: newest.current } : null);
    setUntold(w.state === 'done' ? null : { sessionId, departsAt });
    void refresh();
    return departureReportWords(flight.designator, w);
  }

  // "It has the flight's times" is over once the two differ again.
  if (change?.times && change.result?.saved && kept.read?.state === 'ok' && !kept.read.data.agreement.inSync) setChange(null);
  const mine = change?.sessionId === sessionId ? change : null;
  const telling = told !== null && told.sessionId === sessionId && (told.read === 'sending' || told.read === kept.read);
  return {
    ...kept, sending: mine?.sending ?? null, result: mine?.result ?? null,
    attach: (by, link) => send(by, (id) => tie(id, link), tr('layover.savedLayoverHasFlightsTimes'), true),
    leave: (by, done) => send(by, takeOut, done), tell, telling, tells,
    untold: untold !== null && untold.sessionId === sessionId ? untold.departsAt : null,
  };
}
