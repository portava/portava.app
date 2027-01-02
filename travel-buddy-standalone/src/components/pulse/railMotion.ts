/**
 * How the rail of tickets moves: numbers in, numbers out, so that the frame callback on the UI thread and the tests run
 * the same lines. Every function here is a worklet.
 */

/** Points in a second. A ticket takes some twelve seconds to pass: slow enough to read it on the way. */
export const DRIFT = 20;
/** How fast a throw of the hand turns back into the drift. */
const SETTLE_MS = 420;
/** After a pause of the app the first frame would else jump by all the time that went by. */
const LONGEST_FRAME = 64;

export interface RailState { offset: number; velocity: number; direction: 1 | -1 }
export interface RailTrack {
  /** Enough tickets to go round without a gap. Else the rail goes to its end and comes back. */
  loops: boolean;
  /** How far it can go when it does not go round. */
  room: number;
}

/** Whether the tickets fill the screen while one of them, off the screen, moves from one end of the row to the other. */
export function trackFor(count: number, pitch: number, viewport: number, edge: number, gap: number): RailTrack {
  return { loops: count * pitch >= viewport + pitch, room: Math.max(0, 2 * edge + count * pitch - gap - viewport) };
}

export function driftStep({ offset, velocity, direction }: RailState, elapsed: number, track: RailTrack, rests: boolean): RailState {
  'worklet';
  if (rests || (!track.loops && track.room <= 0)) return { offset, velocity: 0, direction };
  const ms = Math.min(Math.max(elapsed, 0), LONGEST_FRAME);
  const cruise = DRIFT * direction;
  const speed = cruise + (velocity - cruise) * Math.exp(-ms / SETTLE_MS);
  const next = offset + (speed * ms) / 1000;
  if (track.loops) return { offset: next, velocity: speed, direction };
  if (next >= track.room) return { offset: track.room, velocity: 0, direction: -1 };
  if (next <= 0) return { offset: 0, velocity: 0, direction: 1 };
  return { offset: next, velocity: speed, direction };
}

/** Where the hand may take it. */
export function withinTrack(offset: number, track: RailTrack): number {
  'worklet';
  return track.loops ? offset : Math.min(track.room, Math.max(0, offset));
}

/**
 * Each ticket is drawn once. One that has left on the left is moved, out of sight, to the end of the row on the right,
 * by a whole number of rows. `left` is its place in the row.
 */
export function shiftFor(left: number, offset: number, total: number, pitch: number, loops: boolean): number {
  'worklet';
  if (!loops || total <= 0) return 0;
  const x = left - offset;
  const seen = ((((x + pitch) % total) + total) % total) - pitch;
  return Math.round((seen - x) / total) * total;
}

/** 1 for the ticket that is in front, 0 for all others, and in between while one takes over from the other. */
export function frontness(index: number, count: number, offset: number, pitch: number, track: RailTrack): number {
  'worklet';
  if (count <= 1) return 1;
  if (!track.loops) return Math.max(0, 1 - Math.abs((track.room > 0 ? (offset / track.room) * (count - 1) : 0) - index));
  const away = ((((offset / pitch - index) % count) + count) % count);
  return Math.max(0, 1 - Math.min(away, count - away));
}
