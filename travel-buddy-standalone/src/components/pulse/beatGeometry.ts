/**
 * The heartbeat line as numbers. Pure geometry: from the times of the loaded activities to a line of a given width.
 *
 * The scale is the same to the left and to the right of "Now", so a beat stands at its real distance in time. Two
 * activities close together add up to one taller, wider beat. With nothing loaded there is no beat at all, only a long
 * low wave: a beat is never drawn for show.
 */
import { eventClock, splitIso } from '../../lib/eventDateTime.ts';
import { HOUR, MINUTE, type Phase } from './cityBeat.ts';

export interface Span { from: number; to: number }
export interface Beat { id: string; start: number; phase: Phase }
export interface Peak { id: string; x: number; y: number; phase: Phase; strength: number }
export interface HourMark { at: number; x: number; label: string }

/** How far the beat of each reaches up, of the whole height. What starts soon is the strongest. */
export const STRENGTH: Record<Phase, number> = { soon: 1, running: 0.74, later: 0.5, gone: 0 };
/** Points left and right of a start, and the height of the line there: a small lift, a dip, the beat, a deep dip, and home. */
const SHAPE = [[-17, 0], [-12, 0.1], [-8, 0], [-4, -0.17], [0, 1], [4, -0.4], [8, 0], [13, 0.14], [18, 0]] as const;
const DEEPEST = -0.4;
/** Between two numbers that `heights` hands to the animation. */
export const STEP = 2;
/** Room at each end of the line, so that no beat is cut by the edge of the screen. */
export const EDGE = 26;

/** From just before the oldest that still runs to just after the last that comes. At least three quarters of an hour back and four hours on. */
export function spanFor(starts: readonly number[], now: number): Span {
  const oldest = Math.min(now, ...starts), last = Math.max(now, ...starts);
  return {
    // What began longer ago than this (a market that opened in the morning) stands at the left end.
    from: now - Math.min(2 * HOUR, Math.max(0.75 * HOUR, now - oldest)),
    to: now + Math.max(4 * HOUR, last - now),
  };
}

export function xOf(at: number, { from, to }: Span, width: number): number {
  const share = Math.min(1, Math.max(0, (at - from) / (to - from)));
  return EDGE + share * Math.max(0, width - 2 * EDGE);
}

const shapeAt = (dx: number) => {
  for (let i = 1; i < SHAPE.length; i++) {
    const [x1, y1] = SHAPE[i]!, [x0, y0] = SHAPE[i - 1]!;
    if (dx >= x0 && dx <= x1) return y0 + ((y1 - y0) * (dx - x0)) / (x1 - x0);
  }
  return 0;
};
/** Several at the same minute reach higher and dip deeper than one, but never off the picture. */
const soft = (value: number) => {
  if (value > 1) return 1 + 0.16 * (1 - Math.exp(1 - value));
  return value < DEEPEST ? DEEPEST - 0.06 * (1 - Math.exp(value - DEEPEST)) : value;
};

export interface Line {
  path: string;
  peaks: Peak[];
  /** The height of the line at every STEP points, for the light that runs along it. */
  heights: number[];
  baseline: number;
}

export function lineFor(beats: readonly Beat[], span: Span, width: number, height: number): Line {
  const baseline = Math.round(height * 0.72), reach = baseline - 6;
  const stands = beats.map(beat => ({ ...beat, x: xOf(beat.start, span, width), strength: STRENGTH[beat.phase] })).filter(beat => beat.strength > 0);
  const yAt = (x: number) => baseline - reach / 1.16 * soft(stands.reduce((sum, beat) => sum + beat.strength * shapeAt(x - beat.x), 0));
  const steps = Array.from({ length: Math.floor(width / STEP) + 2 }, (_, i) => i * STEP);
  if (!stands.length || width <= 0) return { path: resting(width, baseline), peaks: [], heights: steps.map(x => round(restingAt(x, baseline))), baseline };
  // Straight between the corners of all beats: the sum of lines that are straight there is straight as well.
  const corners = [...new Set([0, width, ...stands.flatMap(beat => SHAPE.map(([dx]) => beat.x + dx))])].filter(x => x >= 0 && x <= width).sort((a, b) => a - b);
  const drawn = corners.map(x => ({ x, y: yAt(x) }));
  let at = 1;
  const heights = steps.map(x => {
    while (at < drawn.length - 1 && drawn[at]!.x < x) at++;
    const from = drawn[at - 1]!, to = drawn[at]!;
    return round(from.y + (to.y - from.y) * Math.min(1, (x - from.x) / (to.x - from.x)));
  });
  return {
    path: drawn.map(({ x, y }, i) => `${i ? 'L' : 'M'}${round(x)} ${round(y)}`).join(''),
    peaks: stands.map(({ id, x, phase, strength }) => ({ id, x, y: yAt(x), phase, strength })),
    heights, baseline,
  };
}

const round = (value: number) => Math.round(value * 10) / 10;
const WAVE = 190, SWELL = 5;
const restingAt = (x: number, baseline: number) => baseline - 14 + SWELL * Math.sin((x / WAVE) * 2 * Math.PI);
function resting(width: number, baseline: number): string {
  let path = '';
  for (let x = 0; x <= width + 6; x += 6) path += `${x ? 'L' : 'M'}${x} ${round(restingAt(x, baseline))}`;
  return path;
}

/** Full hours on the clock of the place, as many as have room, and none that "Now" would lie over. */
export function hourMarks(span: Span, zone: string | null, now: number, width: number, room = 58): HourMark[] {
  const minutes = Number(splitIso(new Date(now).toISOString(), zone).timeStr.slice(3, 5)) || 0;
  const first = Math.floor(now / MINUTE) * MINUTE + (60 - minutes) * MINUTE;
  const perHour = xOf(now + HOUR, span, width) - xOf(now, span, width);
  const every = perHour > 0 ? Math.max(1, Math.ceil(room / perHour)) : 24;
  const marks: HourMark[] = [];
  for (let at = first; at <= span.to; at += HOUR) {
    const x = xOf(at, span, width);
    if (marks.length ? (at - marks[marks.length - 1]!.at) < every * HOUR : x - xOf(now, span, width) < room * 0.75) continue;
    if (x > width - EDGE * 0.8) break;
    // "2 PM", or "14:00" on a phone that counts to 24.
    marks.push({ at, x, label: eventClock(new Date(at).toISOString(), zone, false).replace(/:00(?=\D)/, '') });
  }
  return marks;
}
