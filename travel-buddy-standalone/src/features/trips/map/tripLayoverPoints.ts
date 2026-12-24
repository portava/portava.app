/**
 * The viewer's own layover on their trip's map (census-trips TR425, "Layover nested in journey").
 *
 * WHERE IT COMES FROM. A layover's row in the plan has no coordinates, on purpose: with them, every route and distance of
 * the trip would be measured by way of the stopover. So a map that draws the plan cannot show it. The server puts the
 * viewer's own live layovers into the safety / logistics layer of the trip's map projection, one point at the airport
 * each. This reads them out of it, says them in words and turns them into something the map can draw.
 *
 * It is the viewer's own or nothing: the server sends nobody else's. An older server sends none of this, and then there
 * is nothing here to say. A position is never made up.
 *
 * PURE: it imports types and constants only, so that node:test can load it.
 */
import { RENDERING_PRIORITY, point, type MapObject } from '../../../types/mapObjects.ts';
import type { TripMapPayload } from './tripMapModel.ts';
import type { MapPoint, ProjectionRead, TripMapProjection } from './tripMapProjection.ts';

export interface TripLayoverPoint {
  sessionId: string;
  /** "Your layover in London (LHR)" */
  title: string;
  lat: number;
  lng: number;
  /** When it ends, as an instant. After it the layover is over and is not drawn any more. */
  endsAt: string | null;
  underWay: boolean;
}

/** A layover of the viewer's that the map cannot place, because nobody knows where its airport is. */
export interface TripLayoverNotDrawn { sessionId: string; title: string }

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);

/** `label` is the city and the code, "London (LHR)", or whichever of the two is known. */
export function layoverTitle(label: unknown, iata: unknown): string {
  const place = text(label);
  if (place === null) return 'Your layover';
  return place === text(iata) ? `Your layover at ${place}` : `Your layover in ${place}`;
}

function toPoint(p: MapPoint): TripLayoverPoint | null {
  const sessionId = text(p?.meta?.sessionId);
  if (p?.kind !== 'layover' || sessionId === null) return null;
  if (!Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return null;
  return { sessionId, title: layoverTitle(p.label, p.meta?.iata), lat: p.lat, lng: p.lng, endsAt: text(p.meta?.endsAt), underWay: p.meta?.underWay === true };
}

/** The layovers this projection puts on the map. None for an older server, and none for a layer that was not read (`layoversUnread`). */
export function ownLayovers(p: TripMapProjection): TripLayoverPoint[] {
  return p.safetyPoints.status === 'ok' ? p.safetyPoints.items.flatMap((item) => toPoint(item) ?? []) : [];
}

const listed = (p: TripMapProjection): unknown => (p as { layoversNotDrawn?: unknown }).layoversNotDrawn;

export function layoversNotDrawn(p: TripMapProjection): TripLayoverNotDrawn[] {
  const raw = listed(p);
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((l: { id?: unknown; label?: unknown; iata?: unknown } | null) => {
    const sessionId = text(l?.id);
    return sessionId === null ? [] : [{ sessionId, title: layoverTitle(l?.label, l?.iata) }];
  });
}

/** The server considered the request, and this person may not have the answer (shared/tripPanelRead.ts words it so). */
const REFUSED = /^HTTP 40[134]$/;

/**
 * Whether it could not be read if the viewer has a layover on this trip. A map must say that, because without a word it
 * looks as if there were none. Beside a layer it could not read the server sends an empty list. One that never speaks of
 * layovers (an older one, or one where they are switched off) sends no list, and then nothing is claimed. Nor is it when
 * the viewer is refused: somebody who looks at a trip they are not on has no layover on it.
 */
export function layoversUnread(read: ProjectionRead): boolean {
  if (read.state === 'ok') return Array.isArray(listed(read.projection)) && read.projection.safetyPoints.status === 'unread';
  return read.state === 'unavailable' && !REFUSED.test(read.detail);
}

/** The screen a layover opens. */
export const layoverRoute = (sessionId: string): string => `/layover/${encodeURIComponent(sessionId)}`;

/**
 * As the map draws it. It rides on the `trip_stop` kind, which belongs to the Trips layer and is legible from the whole
 * world inwards: the map's contract has no kind for a layover, just as it has none for a route (TRIP_ROUTE_MAP_KIND).
 * It is not one of the trip's stops: nothing that orders the day or draws a line reads it.
 */
export function layoverMapObject(tripId: string, l: TripLayoverPoint): MapObject<TripMapPayload> {
  return {
    id: `trip_layover:${l.sessionId}`,
    kind: 'trip_stop',
    geometry: point(l.lat, l.lng),
    title: l.title,
    ...(l.endsAt ? { expiresAt: l.endsAt } : {}),
    privacyClass: 'place_level',
    renderingPriority: RENDERING_PRIORITY.selected_destination,
    interaction: { actions: ['view'], detailRoute: layoverRoute(l.sessionId) },
    payload: { tripId, sourceId: l.sessionId, role: 'layover' },
  };
}

/** What a marker says and opens when it stands for the viewer's layover. Null for every other marker. */
export function layoverMarker(entity: { payload: unknown }): { title: string; route: string } | null {
  const obj = entity.payload as Partial<MapObject<TripMapPayload>> | null | undefined;
  const route = obj?.payload?.role === 'layover' ? obj.interaction?.detailRoute : undefined;
  return route && typeof obj?.title === 'string' ? { title: obj.title, route } : null;
}
