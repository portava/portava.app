/**
 * The trip around one layover, read once for its whole page: the warning at the top and the journey card further down.
 * Both change it through here too, so what one of them sends and hears is never at odds with the other.
 *
 * While the layover is live it is also read every minute. Somebody else on the trip can move a flight at any time, and
 * nobody should have to touch the phone, or leave the page, to find out.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { usePrivateFocusEffect } from '../../../hooks/usePrivateSurfaceKey.ts';
import { mayBeStored, writeFailureText, type ApiWrite } from '../shared/tripApi.ts';
import { useKeptRead, type KeptRead } from '../shared/useKeptRead.ts';
import { fetchLayoverJourney, takeLayoverOutOfTrip, tieLayoverToFlights, type FlightLink, type LayoverJourney } from './tripLayoverConnections.ts';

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
}

interface Options {
  live: boolean;
  /** Changes when the page itself was read again. */
  refreshKey?: number;
  /** The layover has, or may have, other times or another trip now: read the page again. */
  onChanged?: () => void;
  /** Test seams. */
  load?: typeof fetchLayoverJourney;
  tie?: typeof tieLayoverToFlights;
  takeOut?: typeof takeLayoverOutOfTrip;
}

export function useLayoverJourney(sessionId: string | undefined, options: Options): LayoverJourneyState {
  const { live, refreshKey = 0, onChanged, load = fetchLayoverJourney, tie = tieLayoverToFlights, takeOut = takeLayoverOutOfTrip } = options;
  const { take, ...kept } = useKeptRead(sessionId, refreshKey, load);
  const { refresh } = kept;
  usePrivateFocusEffect(useCallback(() => {
    if (!live) return () => {};
    const timer = setInterval(() => { void refresh(); }, EVERY_MS);
    return () => clearInterval(timer);
  }, [live, refresh]));

  const [change, setChange] = useState<{ sessionId: string; sending: string | null; result: LayoverJourneyState['result'] } | null>(null);
  // Set at once, so that the second of two quick taps finds it.
  const busy = useRef(false);
  const shown = useRef(sessionId);
  useEffect(() => { shown.current = sessionId; }, [sessionId]);

  async function send(by: string, write: (id: string) => Promise<ApiWrite<LayoverJourney>>, done: string) {
    if (busy.current || sessionId === undefined) return;
    busy.current = true;
    setChange({ sessionId, sending: by, result: null });
    const w = await write(sessionId);
    busy.current = false;
    if (shown.current !== sessionId) return;
    setChange({ sessionId, sending: null, result: { by, saved: w.state === 'done', text: w.state === 'done' ? done : writeFailureText(w) } });
    if (w.state === 'done') take(w.data);
    else void refresh(); // a refusal can mean that a flight changed or went meanwhile
    if (w.state === 'done' || mayBeStored(w)) onChanged?.();
  }

  const mine = change?.sessionId === sessionId ? change : null;
  return {
    ...kept, sending: mine?.sending ?? null, result: mine?.result ?? null,
    attach: (by, link) => send(by, (id) => tie(id, link), 'Saved. This layover now has the flight’s times.'),
    leave: (by, done) => send(by, takeOut, done),
  };
}
