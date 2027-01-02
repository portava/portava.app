import { useEffect, useMemo } from 'react';
import { useFrameCallback, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { driftStep, trackFor, type RailTrack } from './railMotion.ts';

export const TICKET = 236;
export const GAP = 12;
export const PITCH = TICKET + GAP;
export const RAIL_EDGE = 20;

export interface BeatMotion {
  /** How far the rail of tickets has gone, in points. */
  offset: SharedValue<number>;
  velocity: SharedValue<number>;
  /** Milliseconds that the page was in front. The light on the line and the breathing are read from it. */
  time: SharedValue<number>;
  /** A finger is on the rail. */
  held: SharedValue<boolean>;
  /** The mouse or the keyboard is on a ticket. */
  over: SharedValue<boolean>;
  track: RailTrack;
  count: number;
}

/** One clock for all that moves at the top of Pulse. With `moves` off there are no frames at all, and nothing is computed. */
export function useBeatMotion(count: number, viewport: number, moves: boolean): BeatMotion {
  const offset = useSharedValue(0), velocity = useSharedValue(0), time = useSharedValue(0);
  const held = useSharedValue(false), over = useSharedValue(false), direction = useSharedValue<1 | -1>(1);
  const { loops, room } = trackFor(count, PITCH, viewport, RAIL_EDGE, GAP);
  const track = useMemo(() => ({ loops, room }), [loops, room]);
  const frames = useFrameCallback(({ timeSincePreviousFrame }) => {
    'worklet';
    const elapsed = timeSincePreviousFrame ?? 0;
    time.value += Math.min(elapsed, 64);
    const next = driftStep({ offset: offset.value, velocity: velocity.value, direction: direction.value }, elapsed, track, held.value || over.value);
    // Each write wakes all that reads it. While the rail rests, for a mouse or for the keyboard, there is nothing to write.
    if (next.offset !== offset.value) offset.value = next.offset;
    velocity.value = next.velocity;
    direction.value = next.direction;
  }, false);
  useEffect(() => {
    frames.setActive(moves);
    return () => frames.setActive(false);
  }, [frames, moves]);
  return { offset, velocity, time, held, over, track, count };
}
