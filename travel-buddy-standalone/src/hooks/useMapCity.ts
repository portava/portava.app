/**
 * The area the full map is about: a name together with the position it belongs to. The header, "Ask Compass", the search
 * and the layers that ask by city all read this one name. It counts only while the map shows that position, so nobody
 * reads, or asks with, the name of a city that is not on the screen.
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import { AccessibilityInfo, Platform } from 'react-native';
import type { CameraRef } from '@maplibre/maplibre-react-native';
import { haversineKm } from '../utils/geoDistance.ts';
import type { Place, PlaceType } from '../lib/location/placeTypes.ts';

type Point = { lat: number; lng: number };
type View = { center: [number, number]; zoom: number; duration: number };

/** How far from its position a city is still what the map shows. */
const CITY_KM = 40;
const WIDER_KM: Partial<Record<PlaceType, number>> = { region: 150, country: 600 };
const NOTICE_MS = 8000;

const near = (a: Point, b: Point, km = CITY_KM) => haversineKm(a.lat, a.lng, b.lat, b.lng) <= km;

export function useMapCity({ live, title, destination, opened }: {
  /** Where the map came to rest; null before the first report. */
  live: Point | null;
  /** The name and the position that a link gave. */
  title: string | null | undefined;
  destination: Point | null;
  /** The traveler's own place, where the map opens without a link. */
  opened: { name: string | null | undefined; at: Point } | null;
}) {
  const [chosen, setChosen] = useState<{ name: string; at: Point; km?: number } | null>(null);
  const [looking, setLooking] = useState(false);
  const [notFound, setNotFound] = useState<string | null>(null);
  // Some links give a name without a position. It belongs to where the map stood before somebody took it elsewhere.
  const [leftFrom, setLeftFrom] = useState<Point | null | undefined>(undefined);
  const turn = useRef(0);

  useEffect(() => {
    if (!notFound) return;
    const timer = setTimeout(() => setNotFound(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notFound]);

  const linked = destination ?? leftFrom;
  const name = chosen && (!live || near(chosen.at, live, chosen.km)) ? chosen.name
    : title && (!live || linked === undefined || (linked !== null && near(linked, live))) ? title
      : opened?.name && (!live || near(opened.at, live)) ? opened.name : null;

  /** The map is about to leave where it stands: a hand, a search, an answer or "centre on me" takes it. */
  const leave = () => setLeftFrom((from) => (from === undefined ? live : from));
  /** The same, and a city that is still being looked up no longer takes the map. */
  const goElsewhere = () => { turn.current += 1; setLooking(false); setNotFound(null); leave(); };

  /** Goes to a chosen city. `lookUp` finds one without a position and takes the map there; null when it did not. */
  const choose = async (
    place: Place, view: View | null, camera: RefObject<CameraRef | null>,
    lookUp: (query: string, wanted: () => boolean) => Promise<Point | null>,
  ) => {
    goElsewhere();
    const mine = turn.current;
    let at: Point | null = null;
    if (!view) {
      setLooking(true);
      at = await lookUp(place.displayName || place.name, () => mine === turn.current);
      if (mine !== turn.current) return;
      setLooking(false);
    } else if (typeof camera.current?.easeTo === 'function') {
      camera.current.easeTo(view);
      at = { lat: view.center[1], lng: view.center[0] };
    }
    if (at) {
      setChosen({ name: place.city ?? place.name, at, km: WIDER_KM[place.type] });
      return;
    }
    const message = `Could not find “${place.name}”.`;
    setNotFound(message);
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(message); // Android reads the notice itself
  };

  return {
    name, looking, notFound, choose, leave, goElsewhere,
    chosen: chosen !== null,
    /** After a choice, the search looks around what the map shows and not around the traveler. */
    searchFrom: chosen ? live ?? chosen.at : null,
  };
}
