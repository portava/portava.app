import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { isTemporaryFailure } from '../../lib/refreshFailure.ts';
import { useIsOnScreen } from '../../hooks/useIsOnScreen.ts';
import { useRefreshOnReturn } from '../../hooks/useRefreshOnReturn.ts';
import { bookingErrorCopy } from '../../services/rentABuddyBookingErrors.ts';
import { describeGateRefusal, type GateRefusal } from '../../services/rentABuddyGates.ts';
import { getAvailableNow, getLaunchStatus, listBuddies, type BuddyProfile } from '../../services/rentABuddy.ts';
import { isPoint, type Point } from './radarGeometry.ts';

/** Somebody goes free or stops being it at any minute, so the radar asks again while it is looked at. */
const AGAIN_MS = 60_000;
/** The list of who is free ends here on the server. */
const LIST_ENDS_AT = 20;

export interface RadarPeople {
  state: 'idle' | 'loading' | 'ready' | 'failed';
  buddies: BuddyProfile[];
  /** The approximate meeting area each of them chose. Whoever chose none is not in here. */
  areas: ReadonlyMap<string, Point>;
  /** The areas could not be read, which is not the same as "they share none". */
  areasUnread: boolean;
  /** How many are free in all, when the list holds fewer. */
  inAll: number | null;
  error: string | null;
  refusal: GateRefusal | null;
  /** The last read got no answer: what is shown is from the one before. */
  stale: boolean;
}

const NONE: RadarPeople = { state: 'idle', buddies: [], areas: new Map(), areasUnread: false, inAll: null, error: null, refusal: null, stale: false };

/** The approximate, neighbourhood-level area a Buddy chose for meeting, as the server returns it. Never where they are. */
const areaOf = (b: BuddyProfile): Point | null => {
  const at = { lat: b.meetupBaseLat, lng: b.meetupBaseLng };
  return isPoint(at) ? at : null;
};

/**
 * Who is free now in a city, and the meeting areas they chose.
 *
 * Two reads, because each knows one half. `getAvailableNow` is the list of who may be offered: it leaves out blocked
 * people and Buddies who do not want to be recommended, and it carries no areas. The public list carries the areas; from
 * it only those are taken whose Buddy is on the first list. Neither sends a position.
 */
export function useRadarPeople(city: string) {
  const [people, setPeople] = useState<RadarPeople>(NONE);
  const generation = useRef(0);
  const onScreen = useIsOnScreen();

  const read = useCallback(async (quiet: boolean) => {
    if (!city.trim()) { setPeople(NONE); return; }
    const mine = ++generation.current;
    if (!quiet) setPeople({ ...NONE, state: 'loading' });
    const [free, listed] = await Promise.all([
      getAvailableNow(city).catch(() => ({ ok: false as const, error: 'network_error', transportFailed: true })),
      listBuddies({ city, available: 'now', perPage: 100 }).catch(() => ({ ok: false as const, error: 'network_error', transportFailed: true })),
    ]);
    if (mine !== generation.current) return;
    if (!free.ok) {
      const failure = free as { error: string; gate?: string };
      setPeople(old => (quiet && old.state === 'ready' && isTemporaryFailure(free) ? { ...old, stale: true } : {
        ...NONE, state: 'failed', error: bookingErrorCopy(failure.error, 'The radar could not be loaded. Please try again.'), refusal: describeGateRefusal(failure.error, failure.gate),
      }));
      return;
    }
    const buddies = free.data.buddies, areas = new Map<string, Point>();
    const byId = new Map(listed.ok ? listed.data.buddies.map(b => [b.id, b] as const) : []);
    for (const b of buddies) {
      const area = areaOf(b) ?? (byId.has(b.id) ? areaOf(byId.get(b.id)!) : null);
      if (area) areas.set(b.id, area);
    }
    let inAll: number | null = null;
    if (buddies.length >= LIST_ENDS_AT) {
      const launch = await getLaunchStatus(city).catch(() => null);
      if (mine !== generation.current) return;
      if (launch?.ok && (launch.data.availableNowCount ?? 0) > buddies.length) inAll = launch.data.availableNowCount ?? null;
    }
    // Somebody whom the public list left out has an area nobody knows here, which is not the same as none.
    const unread = !listed.ok || buddies.some(b => !areas.has(b.id) && !byId.has(b.id));
    // A quiet read without the areas keeps the ones it knows: they do not move by the minute.
    setPeople(old => ({
      ...NONE, state: 'ready', buddies, inAll,
      areas: listed.ok || !quiet ? areas : new Map([...old.areas, ...areas]),
      areasUnread: quiet && !listed.ok ? old.areasUnread : unread,
    }));
  }, [city]);

  useEffect(() => {
    void read(false);
    return () => { generation.current += 1; };
  }, [read]);
  const quietly = useCallback(() => { void read(true); }, [read]);
  useRefreshOnReturn(quietly, false);
  useEffect(() => {
    if (!city.trim()) return;
    const timer = setInterval(() => { if (AppState.currentState !== 'background' && onScreen()) quietly(); }, AGAIN_MS);
    return () => clearInterval(timer);
  }, [city, quietly, onScreen]);

  return { ...people, again: () => { void read(false); } };
}
