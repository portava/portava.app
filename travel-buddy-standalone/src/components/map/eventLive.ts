/**
 * Whether an event on the map is happening now.
 *
 * That is the PROJECTOR's call (`hasStarted`, decided against its own clock), bounded by the object's own `expiresAt`:
 * the client does not work it out from start and end times (map spec §19). One rule for the card and for the pin, so
 * that a pin is never orange above a card that says a date.
 */
import type { MapObject } from '../../types/mapObjects.ts';
import { eventCardPayload } from '../../types/mapCardPayloads.ts';

export function eventLive(obj: MapObject | null, now = Date.now()): { live: boolean; minutesLeft: number | null } {
  const endsAt = obj?.expiresAt ? new Date(obj.expiresAt).getTime() : NaN;
  const known = Number.isFinite(endsAt);
  const live = eventCardPayload(obj)?.hasStarted === true && (!known || now <= endsAt);
  return { live, minutesLeft: live && known ? Math.round((endsAt - now) / 60000) : null };
}

/** The same for a component: the clock decides, so the answer is worked out at every drawing and not kept by the compiler. */
export function useEventLive(obj: MapObject | null): { live: boolean; minutesLeft: number | null } {
  'use no memo';
  return eventLive(obj);
}
