/**
 * The area the full map is about: a name together with the position it belongs to. The header, "Ask Compass", the search
 * and the layers that ask by city all read it here. It counts only while the map shows that position, so nobody reads,
 * or asks with, the name of a city that is not on the screen. Of two that are on it, the nearer one counts.
 *
 * Every move that the traveler asks for passes through here as well: "centre on me", "Show my location", a search result,
 * an answer of Compass, a link, a new choice. The latest one wins. A lookup or a position that comes later than it no
 * longer takes the map away.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import type { CameraRef } from '@maplibre/maplibre-react-native';
import { haversineKm } from '../utils/geoDistance.ts';
import type { Place, PlaceType } from '../lib/location/placeTypes.ts';

type Point = { lat: number; lng: number };
type View = { center: [number, number]; zoom: number; duration: number };
type Wide = Extract<PlaceType, 'country' | 'region'>;
/** `wide`: what was found is a country or a region. `town`: its English name when it is a town, for Compass knows "Florence" and not "Firenze". */
export type FoundPlace = Point & { wide?: Wide; town?: string };
/** Finds a text on the map and takes the map there; null when it did not. It stops when `signal` says so. */
export type LookUp = (query: string, signal: AbortSignal) => Promise<FoundPlace | null>;

/** How far from its position a city is still what the map shows. */
const CITY_KM = 40;
/** A map that shows more than this shows no place in particular. */
const WORLD_KM = 600;
/** A country and a region reach further, but only as far as the map shows: from close by they are as near as a city. */
const WIDER_KM: Record<Wide, number> = { region: 150, country: 600 };
const NOTICE_MS = 8000;
/** A lookup that has not answered by now counts as "not found". */
const LOOKUP_MS = 6000;

const wideOf = (type: PlaceType): Wide | undefined => (type === 'country' || type === 'region' ? type : undefined);
/** The same for what Nominatim calls it, as routes/places.ts of the server reads it. */
export const wideFound = (addresstype: string | undefined): Wide | undefined => (
  addresstype === 'country' ? 'country' : ['state', 'province', 'region', 'county'].includes(addresstype ?? '') ? 'region' : undefined);
/** From the middle of the map to its side, on a phone held upright. */
const shownKm = ({ lat, zoom }: Point & { zoom: number }) => (0.4 * 40075 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;

/** A name and where it belongs: undefined is wherever the map stands, null is nowhere any more. */
interface Named { name: string; /** What to ask by city with. A country or a region is none. */ city: string | null; at: Point | null | undefined; wide?: Wide; /** It is also what the map shows at any of these: a city can be wide. */ pins?: readonly Point[] }

function onScreen(all: (Named | null)[], live: (Point & { zoom: number }) | null): Named | null {
  let best: Named | null = null, bestKm = Infinity;
  for (const one of all) {
    if (!one) continue;
    const reach = one.wide && live ? Math.min(WIDER_KM[one.wide], Math.max(CITY_KM, shownKm(live))) : CITY_KM;
    const km = !live || one.at === undefined ? 0 : Math.min(...[one.at, ...(one.pins ?? [])].map((at) => (at ? haversineKm(at.lat, at.lng, live.lat, live.lng) : Infinity)));
    if (km <= reach && km < bestKm) { best = one; bestKm = km; }
  }
  return best;
}

export function useMapCity({ live, title, titleCity, destination, opened, homeAt, camera, me, zoom }: {
  /** Where the map came to rest; null before the first report. */
  live: (Point & { zoom: number }) | null;
  /** The name and the position that a link gave. */
  title: string | null | undefined;
  /** The city to ask with when the link is about one thing, as far as it is known. Left out, the name itself is a city. */
  titleCity?: string | null;
  destination: Point | null;
  /** The traveler's own place, where the map opens without a link. */
  opened: { name: string | null | undefined; at: Point } | null;
  /** The same place, also with a link and when it is only the last one that was known. Null: none is. */
  homeAt: Point | null;
  camera: RefObject<CameraRef | null>;
  /** Where the phone is, once that is known. */
  me: Point | null;
  /** How close the map goes to the phone, or to the place of a link. */
  zoom: number;
}) {
  const [chosen, setChosen] = useState<Named | null>(null);
  const [looking, setLooking] = useState(false);
  const [notFound, setNotFound] = useState<string | null>(null);
  const [moved, setMoved] = useState(false);
  const [wantsMe, setWantsMe] = useState(false);
  // Some links give a name without a position. It belongs to where the map stood before somebody took it elsewhere.
  const [leftFrom, setLeftFrom] = useState<Point | null | undefined>(undefined);
  const lookup = useRef<AbortController | null>(null);
  /** The lookup belongs to an answer of Compass and not to a choice of the traveler. */
  const forAnswer = useRef(false);
  /** Goes up with each place that the traveler asks for. */
  const wishes = useRef(0);
  /** Somebody took the map away from where the last link opened it. */
  const taken = useRef(false);

  useEffect(() => {
    if (!notFound) return;
    const timer = setTimeout(() => setNotFound(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notFound]);
  useEffect(() => () => { lookup.current?.abort(); lookup.current = null; }, []);

  // Another link while the map is open: its name and its place are the latest wish.
  const toLat = destination?.lat, toLng = destination?.lng;
  const link = `${title ?? ''}|${toLat}|${toLng}`;
  const [linkNow, setLinkNow] = useState(link);
  if (link !== linkNow) {
    setLinkNow(link);
    setChosen(null); setLooking(false); setNotFound(null); setWantsMe(false); setLeftFrom(undefined);
    if (destination) setMoved(true);
  }
  const wentTo = useRef(link);
  useEffect(() => {
    if (wentTo.current === link) return;
    wentTo.current = link;
    wishes.current += 1; taken.current = false;
    lookup.current?.abort();
    lookup.current = null;
    if (toLat !== undefined && toLng !== undefined) camera.current?.easeTo({ center: [toLng, toLat], zoom, duration: 600 });
  }, [camera, link, toLat, toLng, zoom]);

  // "Show my location" has been tapped, and here the position is.
  const meLat = me?.lat, meLng = me?.lng;
  useEffect(() => {
    if (!wantsMe || looking || meLat === undefined || meLng === undefined) return;
    camera.current?.easeTo({ center: [meLng, meLat], zoom, duration: 600 });
    setWantsMe(false);
    setMoved(true);
  }, [camera, wantsMe, looking, meLat, meLng, zoom]);

  const shown = onScreen([
    chosen,
    title ? { name: title, city: titleCity === undefined ? title : titleCity, at: destination ?? leftFrom } : null,
    opened?.name ? { name: opened.name, city: opened.name, at: opened.at } : null,
  ], live);

  const home = homeAt ?? me ?? opened?.at ?? null, fromHome = live && home ? haversineKm(home.lat, home.lng, live.lat, live.lng) : null;
  /** What a link without a position named is not at the traveler's own place: the map has only not gone to it. */
  const isAtHome = fromHome !== null && fromHome <= CITY_KM;

  const callOff = () => { lookup.current?.abort(); lookup.current = null; setLooking(false); setNotFound(null); };
  /** The answer that is being looked up is no longer the one on the map. A place that the traveler chose is still looked up. */
  const dropAnswer = () => { if (forAnswer.current) callOff(); };
  /** The map leaves where it stands, by a hand too: then nobody waits for "Show my location" any more. */
  const leave = () => { taken.current = true; setWantsMe(false); setLeftFrom((from) => (from === undefined ? (isAtHome ? null : live) : from)); };
  /** The one end of all that was asked for before. A chosen city keeps its name for as long as the map shows it. */
  const goElsewhere = () => { callOff(); leave(); setMoved(true); setChosen((was) => (was?.wide ? null : was)); };
  /** "Centre on me": back to the traveler, whatever was chosen. */
  const goToMe = () => { goElsewhere(); setChosen(null); };
  /** The same while no position is known: the map goes there when one comes, unless it is moved meanwhile. */
  const findMe = () => { callOff(); leave(); setChosen(null); setWantsMe(true); };

  /** Asks where to go. Not for ever, and only until the traveler asks for something else: then `done` is not called. */
  const find = async (ask: (signal: AbortSignal) => Promise<FoundPlace | null>, done: (at: FoundPlace | null) => void, ofAnswer = false) => {
    callOff();
    forAnswer.current = ofAnswer;
    const ours = new AbortController();
    lookup.current = ours;
    setLooking(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLate = new Promise<null>((resolve) => { timer = setTimeout(() => { ours.abort(); resolve(null); }, LOOKUP_MS); });
    const at = await Promise.race([ask(ours.signal).catch(() => null), tooLate]);
    clearTimeout(timer);
    if (lookup.current !== ours) return;
    if (at) goElsewhere(); else callOff();
    done(at);
  };

  /** Goes to a chosen place, or to one that was named in a question (`ofAnswer`). `lookUp` finds one without a position. */
  const choose = (place: Place, view: View | null, lookUp: LookUp, ofAnswer = false) => {
    const arrive = (at: FoundPlace | null) => {
      if (at) {
        const wide = wideOf(place.type) ?? at.wide, name = wide ? place.name : place.city ?? place.name;
        setChosen({ name, city: wide ? null : name, at: { lat: at.lat, lng: at.lng }, wide });
        return;
      }
      const message = `Could not find “${place.name}”.`;
      setNotFound(message);
      if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message); // Android reads the notice itself
    };
    if (!view) { void find((signal) => lookUp(place.displayName || place.name, signal), arrive, ofAnswer); return; }
    if (typeof camera.current?.easeTo !== 'function') { callOff(); arrive(null); return; }
    goElsewhere();
    camera.current.easeTo(view);
    arrive({ lat: view.center[1], lng: view.center[0] });
  };

  /**
   * Lets an answer of Compass move the map. `fly` gets a camera and a lookup that work only until the traveler asks for
   * something else. A question that names no place leaves the map where it is, and that is nothing to report. With a `name`
   * it is what the map then stands at, and only a town is asked about.
   */
  const answer = (lookUp: LookUp, fly: (camera: { current: { easeTo: CameraRef['easeTo'] } | null }, lookUp: (query: string) => Promise<FoundPlace | null>) => Promise<unknown>, name: string | null = null) => {
    void find(async (signal) => {
      let at: FoundPlace | null = null;
      const own: Parameters<typeof fly>[0] = {
        get current() {
          const now = signal.aborted ? null : camera.current;
          return now && { easeTo: (stop: Parameters<CameraRef['easeTo']>[0]) => { at = { lat: stop.center[1], lng: stop.center[0] }; now.easeTo(stop); } };
        },
      };
      await fly(own, async (query) => { at = signal.aborted ? null : await lookUp(query, signal); return at; });
      return at;
    }, (at) => {
      if (!at || !name) return;
      const written = name.replace(/(^|\s)(\S)/g, (_, gap: string, letter: string) => gap + letter.toUpperCase());
      setChosen({ name: written, city: at.town ?? null, at: { lat: at.lat, lng: at.lng }, wide: at.wide });
    }, true);
  };

  /** Compass answered with what it found in this city, and the map goes to its pins: it is about this city now, as after a choice. */
  const answeredIn = (city: string, pins: readonly Point[]) => { goElsewhere(); setChosen({ name: city, city, at: pins[0], pins }); };
  /** The map shows neither a city that is known nor the traveler: then nobody may take the city of the traveler for the one that is asked about. */
  const elsewhere = live !== null && !shown?.city && (fromHome === null ? shownKm(live) < WORLD_KM : fromHome > Math.max(CITY_KM, shownKm(live)));

  const wish = <A extends unknown[]>(go: (...to: A) => void) => (...to: A) => { wishes.current += 1; go(...to); };

  return {
    name: shown?.name ?? null, city: shown?.city ?? null, elsewhere, looking, notFound, moved, wantsMe,
    choose: wish(choose), goElsewhere: wish(goElsewhere), goToMe: wish(goToMe), findMe: wish(findMe), answer, answeredIn, dropAnswer, leave,
    /** For what is asked now and answered later: whether the traveler has asked for another place meanwhile. */
    question: () => { const asked = wishes.current; return () => wishes.current !== asked; },
    /** Whether the map still stands where the last link opened it, as far as the traveler is concerned. */
    untaken: () => !taken.current,
    /** After a choice, the search looks around what the map shows and not around the traveler. */
    searchFrom: chosen ? live ?? chosen.at ?? null : null,
  };
}
