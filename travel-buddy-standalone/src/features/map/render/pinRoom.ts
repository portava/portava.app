/**
 * Where the camera has to stand so that a chosen pin can be seen.
 *
 * The middle of the full map lies behind the buttons for the chosen pin ("Ask Compass · Meet Here …") while the card of
 * nearby places is open, so a camera put on the pin hid exactly the pin that was chosen. The point goes to the middle of
 * the strip that stays free. No camera padding: the SDK keeps a padding, and everything that asks what lies in the middle
 * of the map (choosing an area, the city on screen) would be off by it.
 */
import { projectToWorld, unprojectFromWorld } from './collision.ts';

/** The free strip, in points from the top of a map that fills the screen. */
export interface PinRoom { top: number; bottom: number; height: number }
type Point = { lat: number; lng: number };

/** Half a pin with its ring. */
const PIN_HALF = 24;
const isRoom = (room: PinRoom) => room.bottom - room.top >= 2 * PIN_HALF;

/** The middle of the map that shows `pin` in the middle of the free strip. `bearing`: the heading that is up, in degrees. */
export function centreForPin(pin: Point, zoom: number, bearing: number, room: PinRoom): Point {
  const down = room.height / 2 - (room.top + room.bottom) / 2;
  if (!isRoom(room) || down === 0) return { lat: pin.lat, lng: pin.lng };
  const at = projectToWorld(pin.lat, pin.lng, zoom), turn = (bearing * Math.PI) / 180;
  const { lat, lng } = unprojectFromWorld(at.x - Math.sin(turn) * down, at.y + Math.cos(turn) * down, zoom);
  return { lat, lng: turn === 0 ? pin.lng : lng };
}

/** Whether the controls lie over a pin of a map that stands at `camera`. Without a strip no move would help. */
export function pinIsCovered(pin: Point, camera: Point & { zoom: number }, bearing: number, room: PinRoom): boolean {
  if (!isRoom(room)) return false;
  const at = projectToWorld(pin.lat, pin.lng, camera.zoom), middle = projectToWorld(camera.lat, camera.lng, camera.zoom);
  const turn = (bearing * Math.PI) / 180;
  const y = room.height / 2 - (at.x - middle.x) * Math.sin(turn) + (at.y - middle.y) * Math.cos(turn);
  return y - PIN_HALF < room.top || y + PIN_HALF > room.bottom;
}
