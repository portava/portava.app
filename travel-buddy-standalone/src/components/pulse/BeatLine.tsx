import React, { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';
import { brand } from '../../theme/brand.ts';
import { dot } from '../../theme/tokens.ts';
import { eventClock } from '../../lib/eventDateTime.ts';
import { phaseOf, type Activity } from './cityBeat.ts';
import { hourMarks, lineFor, spanFor, STEP, xOf, type Line, type Peak } from './beatGeometry.ts';
import { frontness } from './railMotion.ts';
import { PITCH, type BeatMotion } from './useBeatMotion.ts';

export const LINE = 96;
const UNDER = 26;
/** The light crosses the city in this time, then the line rests for a moment, as between two beats of a heart. */
const CROSS = 5200, REST = 900, SLOW = 11_000;
const TAIL = 120;
export const BREATH = 2400;

interface BeatLineProps {
  /** In the order of the rail. None: the line rests. */
  activities: readonly Activity[];
  now: number;
  zone: string | null;
  width: number;
  motion: BeatMotion;
  /** Nothing moves by itself: the line is drawn, the light stays away. */
  still: boolean;
}

/**
 * The city's heartbeat: one beat for each activity at its own time, "Now" fixed among them, and a light that runs along.
 * All of it is said in words by the tickets and by the count below, so a screen reader passes it by.
 */
export function BeatLine({ activities, now, zone, width, motion, still }: BeatLineProps) {
  const rests = activities.length === 0;
  const span = useMemo(() => spanFor(activities.map(one => one.start), now), [activities, now]);
  const line = useMemo(() => lineFor(activities.map(one => ({ id: one.id, start: one.start, phase: phaseOf(one, now) })), span, width, LINE), [activities, now, span, width]);
  const marks = useMemo(() => (rests ? [] : hourMarks(span, zone, now, width)), [rests, span, zone, now, width]);
  const at = xOf(now, span, width);
  return (
    <View style={[s.box, rests && s.resting]} pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants" testID="beat-line">
      <Trace line={line} width={width} color="rgba(255,255,255,0.62)" thick={2} />
      {!rests && (
        // What has begun is lit for good.
        <View style={[s.lit, { width: at }]}><Trace line={line} width={width} color={brand.orange} thick={3} /></View>
      )}
      {!still && (
        <>
          <Light line={line} width={width} time={motion.time} length={TAIL} faint rests={rests} />
          <Light line={line} width={width} time={motion.time} length={44} rests={rests} />
          <Head line={line} width={width} time={motion.time} rests={rests} />
        </>
      )}
      {!rests && (
        <>
          <View style={[s.now, { left: at - 1 }]} />
          <View style={[s.nowName, { left: Math.max(0, at - 40) }]}><Text style={s.nowText} maxFontSizeMultiplier={1.3}>Now</Text></View>
          {marks.map(mark => <Text key={mark.at} style={[s.hour, { left: mark.x - 30 }]} maxFontSizeMultiplier={1.2} numberOfLines={1}>{mark.label}</Text>)}
          {line.peaks.map(peak => {
            const index = activities.findIndex(one => one.id === peak.id), one = activities[index]!;
            return <Beat key={peak.id} peak={peak} index={index} width={width} motion={motion} still={still} clock={eventClock(one.startAt, one.zone, false)} />;
          })}
        </>
      )}
    </View>
  );
}

const Trace = React.memo(function Trace({ line, width, color, thick }: { line: Line; width: number; color: string; thick: number }) {
  return (
    <Svg width={width} height={LINE}>
      <Path d={line.path} fill="none" stroke={color} strokeWidth={thick} strokeLinejoin="round" strokeLinecap="round" />
    </Svg>
  );
});

/** Where the light is, from the left end to where its tail has left on the right. */
function lightAt(time: number, width: number, rests: boolean): number {
  'worklet';
  const cross = rests ? SLOW : CROSS;
  return Math.min(1, (time % (cross + REST)) / cross) * (width + TAIL);
}

interface LightProps { line: Line; width: number; time: SharedValue<number>; rests: boolean }

/** A window that glides over a bright copy of the line. Two transforms and no drawing: cheap on every phone. */
function Light({ line, width, time, length, faint, rests }: LightProps & { length: number; faint?: boolean }) {
  const window = useAnimatedStyle(() => ({ transform: [{ translateX: lightAt(time.value, width, rests) - length }] }));
  const under = useAnimatedStyle(() => ({ transform: [{ translateX: length - lightAt(time.value, width, rests) }] }));
  return (
    <Animated.View style={[s.lit, { width: length, opacity: faint ? 0.45 : 1 }, window]}>
      <Animated.View style={under}><Trace line={line} width={width} color={brand.accent} thick={faint ? 3 : 4} /></Animated.View>
    </Animated.View>
  );
}

function Head({ line, width, time, rests }: LightProps) {
  const { heights } = line;
  const style = useAnimatedStyle(() => {
    const x = lightAt(time.value, width, rests), at = Math.min(heights.length - 2, Math.max(0, Math.floor(x / STEP)));
    const y = heights[at]! + (heights[at + 1]! - heights[at]!) * Math.min(1, x / STEP - at);
    return { opacity: x > width ? 0 : 1, transform: [{ translateX: x }, { translateY: y }] };
  });
  return <Animated.View style={[s.head, style]} />;
}

interface BeatProps { peak: Peak; index: number; width: number; motion: BeatMotion; still: boolean; clock: string }

function Beat({ peak, index, width, motion, still, clock }: BeatProps) {
  const { offset, time, track, count } = motion, { x, strength } = peak;
  const point = useAnimatedStyle(() => {
    const front = frontness(index, count, offset.value, PITCH, track);
    const passed = still ? 1000 : lightAt(time.value, width, false) - x;
    const flash = passed >= 0 && passed < 90 ? 1 - passed / 90 : 0;
    return { transform: [{ scale: 0.72 + 0.5 * front + 0.75 * flash * strength }] };
  });
  const name = useAnimatedStyle(() => ({ opacity: Math.min(1, Math.max(0, 7 * frontness(index, count, offset.value, PITCH, track) - 3.5)) }));
  return (
    <>
      {peak.phase === 'running' && <View style={[s.at, { left: x, top: peak.y }]}><Breathing time={motion.time} still={still} size={34} color={brand.orange} /></View>}
      <Animated.View style={[s.point, { left: x - 5, top: peak.y - 5 }, peak.phase === 'soon' && s.soon, peak.phase === 'later' && s.later, point]} />
      <Animated.View style={[s.clock, { left: Math.min(width - 84, Math.max(4, x - 40)), top: Math.max(-19, peak.y - 34) }, name]}>
        <Text style={s.clockText} maxFontSizeMultiplier={1.2} numberOfLines={1}>{clock}</Text>
      </Animated.View>
    </>
  );
}

/** What is on now breathes: a soft ring that opens around its point and fades. Without motion the ring stands half open. */
export function Breathing({ time, still, size, color }: { time: SharedValue<number>; still: boolean; size: number; color: string }) {
  const ring = useAnimatedStyle(() => {
    const open = still ? 0.45 : (time.value % BREATH) / BREATH;
    return { opacity: 0.75 * (1 - open), transform: [{ scale: 0.25 + 0.75 * Math.sqrt(open) }] };
  });
  return <Animated.View style={[s.ring, { width: size, height: size, borderRadius: size / 2, left: -size / 2, top: -size / 2, backgroundColor: color }, ring]} />;
}

const s = StyleSheet.create({
  box: { height: LINE + UNDER, marginTop: 26 },
  resting: { height: LINE, marginTop: 10 },
  lit: { position: 'absolute', left: 0, top: 0, height: LINE, overflow: 'hidden' },
  head: { position: 'absolute', left: -6, top: -6, width: dot.s12, height: dot.s12, borderRadius: dot.s12 / 2, backgroundColor: brand.paper, boxShadow: '0 0 14px 5px rgba(255,121,84,0.85)' },
  now: { position: 'absolute', top: 0, width: 2, height: LINE, backgroundColor: 'rgba(255,255,255,0.9)' },
  nowName: { position: 'absolute', top: LINE, width: 80, alignItems: 'center' },
  nowText: { fontSize: 13, lineHeight: 18, fontWeight: '800', letterSpacing: -0.2, color: brand.ink, backgroundColor: brand.paper, borderRadius: 9, overflow: 'hidden', paddingHorizontal: 8 },
  hour: { position: 'absolute', top: LINE + 1, width: 60, textAlign: 'center', fontSize: 13, lineHeight: 18, fontWeight: '600', letterSpacing: -0.2, fontVariant: ['tabular-nums'], color: brand.paper },
  at: { position: 'absolute', width: 0, height: 0 },
  ring: { position: 'absolute' },
  point: { position: 'absolute', width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: brand.paper, borderWidth: 2.5, borderColor: brand.orange },
  soon: { backgroundColor: brand.orange, borderColor: brand.paper },
  later: { borderColor: brand.paper },
  clock: { position: 'absolute', width: 80, alignItems: 'center' },
  clockText: { fontSize: 13, lineHeight: 18, fontWeight: '800', letterSpacing: -0.2, fontVariant: ['tabular-nums'], color: brand.paper, backgroundColor: brand.ink, borderRadius: 9, overflow: 'hidden', paddingHorizontal: 7 },
});
