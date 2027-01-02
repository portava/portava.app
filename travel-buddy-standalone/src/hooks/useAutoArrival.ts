/**
 * Marks a stop of a started route as arrived when the person is within 80 m of it, without a press.
 *
 * Everybody on the route sees an arrival and its time. So Settings are asked right before each one: while sharing is
 * paused or the location mode is Off, or when that cannot be read, nothing is marked. `heldBack` names the stop, and
 * the person can still press Arrived.
 */
import { useEffect, useRef, useState } from 'react';
import { answerWithin, READ_ANSWER_MS } from '../lib/answerWithin.ts';
import { hidesFromCrew } from '../services/changeLocationPrivacy.ts';
import { getMyLocationPrivacy } from '../services/map.ts';

export const ARRIVAL_RADIUS_M = 80;
/** Positions come every few seconds; Settings are asked again for the same stop at most this often. */
export const ASK_AGAIN_MS = 30_000;

export interface AutoArrivalInput {
  started: boolean;
  lat: number | null;
  lng: number | null;
  stops: ReadonlyArray<{ id: string; lat: number; lng: number }>;
  markArrived: (stopId: string) => Promise<void>;
  distance: (lat1: number, lng1: number, lat2: number, lng2: number) => number;
}

export function useAutoArrival({ started, lat, lng, stops, markArrived, distance }: AutoArrivalInput): { heldBack: string | null } {
  const [heldBack, setHeldBack] = useState<string | null>(null);
  const done = useRef(new Set<string>()), askedAt = useRef(new Map<string, number>());
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);

  useEffect(() => {
    if (!started || lat == null || lng == null) return;
    for (const stop of stops) {
      if (done.current.has(stop.id) || distance(lat, lng, stop.lat, stop.lng) > ARRIVAL_RADIUS_M) continue;
      const now = Date.now(), last = askedAt.current.get(stop.id);
      if (last !== undefined && now - last < ASK_AGAIN_MS) continue;
      askedAt.current.set(stop.id, now);
      void (async () => {
        const settings = await answerWithin(READ_ANSWER_MS, () => getMyLocationPrivacy(), null);
        if (!here.current) return;
        if (!settings || hidesFromCrew(settings)) { setHeldBack(stop.id); return; }
        done.current.add(stop.id);
        setHeldBack(held => (held === stop.id ? null : held));
        await markArrived(stop.id).catch(() => { done.current.delete(stop.id); });
      })();
    }
  }, [started, lat, lng, stops, markArrived, distance]);

  return { heldBack };
}
