import React, { useEffect, useMemo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming, type SharedValue } from 'react-native-reanimated';
import Svg, { Circle, Defs, Line, Path, RadialGradient, Rect, Stop } from 'react-native-svg';
import { MapPin } from 'lucide-react-native';
import { brand, TILT_DEG } from '../../theme/brand.ts';
import { avatar, dot } from '../../theme/tokens.ts';
import type { BuddyProfile } from '../../services/rentABuddy.ts';
import { TicketShape } from '../ui/Ticket.tsx';
import { BuddyPortrait, LIVE, nameOf } from './BuddyPortrait.tsx';
import { RadarMap } from './RadarMap';
import { glowAt, labelBearing, planRadar, ringLabel, RINGS, type Centre, type Point, type RadarPlan, type Spot } from './radarGeometry.ts';

/** One turn of the beam. Slow enough to look at a face while it is lit. */
const TURN_MS = 7000;
/** How far the light of the beam reaches back, in degrees, and in how many steps it fades. */
const TRAIL = 104, SLICES = 26;
const HUB = 27;
const RAD = Math.PI / 180;
const at = (c: number, r: number, deg: number) => ({ x: c + Math.sin(deg * RAD) * r, y: c - Math.cos(deg * RAD) * r });

/** Smaller faces for a crowd. */
export const faceSize = (count: number): number => (count <= 9 ? avatar.s52 : count <= 14 ? avatar.s44 : avatar.s36);

interface BuddyRadarProps {
  /** The width of the page and the size of the disc in it. */
  width: number;
  size: number;
  centre: Centre | null;
  /** From useRadarPlan, which the list under the radar reads too. */
  plan: RadarPlan | null;
  buddies: BuddyProfile[];
  /** The beam turns. Otherwise the radar stands still and everybody is lit. */
  turning: boolean;
  /** Only these are lit: the ones that match. Null for everybody. */
  lit: ReadonlySet<string> | null;
  chosen: string | null;
  onChoose: (id: string) => void;
  onTouch: (touched: boolean) => void;
  /** The streets under it. The questions show it without them. */
  map?: boolean;
}

/** Where everybody is drawn, and how far that is. */
export function useRadarPlan(centre: Centre | null, buddies: BuddyProfile[], areas: ReadonlyMap<string, Point>, size: number): RadarPlan | null {
  const face = faceSize(buddies.filter(b => areas.has(b.id)).length), outerPx = size / 2 - face / 2 - 3;
  const { lat, lng } = centre ?? {};
  return useMemo(() => {
    if (lat === undefined || lng === undefined) return null;
    return planRadar({ lat, lng }, buddies.flatMap(b => { const area = areas.get(b.id); return area ? [{ id: b.id, ...area }] : []; }), { outerPx, face, hub: HUB });
  }, [lat, lng, buddies, areas, outerPx, face]);
}

/** The rings, the beam and the faces. Decoration for a screen reader: the list under it has the same people, nearest first. */
export function BuddyRadar({ width, size, centre, plan, buddies, turning, lit, chosen, onChoose, onTouch, map = true }: BuddyRadarProps) {
  const face = faceSize(plan?.spots.length ?? 0), outer = size / 2 - face / 2 - 3, c = size / 2;
  const sweep = useSharedValue(0);
  useEffect(() => {
    if (!turning) { cancelAnimation(sweep); return; }
    const from = sweep.value % 360;
    sweep.value = from; // it goes on where it stood
    sweep.value = withRepeat(withTiming(from + 360, { duration: TURN_MS, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(sweep);
  }, [turning, sweep]);
  const beam = useAnimatedStyle(() => ({ transform: [{ rotate: `${sweep.value % 360}deg` }] }));
  const byId = useMemo(() => new Map(buddies.map(b => [b.id, b])), [buddies]);
  const words = plan ? labelBearing(plan.spots.map(s => s.face), outer) : 90;

  return (
    // Hidden from screen readers, which get the same people as a list in order of distance under it.
    <View testID="buddy-radar" style={{ width, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden
      onTouchStart={() => onTouch(true)} onTouchEnd={() => onTouch(false)} onTouchCancel={() => onTouch(false)}>
      {/* The disc itself, which the map covers where there is one. */}
      <View style={[s.disc, { width: outer * 2, height: outer * 2, borderRadius: outer, left: width / 2 - outer, top: c - outer }]} />
      {map && centre && plan && plan.spots.length > 0 ? (
        <View style={s.ground}><RadarMap centre={centre} zoom={plan.zoom} width={width} height={size}><Shade width={width} height={size} reach={outer} /></RadarMap></View>
      ) : null}

      <View style={{ position: 'absolute', left: (width - size) / 2, top: 0, width: size, height: size }}>
        <Svg width={size} height={size} style={StyleSheet.absoluteFill} pointerEvents="none">
          {Array.from({ length: RINGS }, (_, i) => (
            // The outer ring is a tear line: this radar was cut out of a ticket.
            <Circle key={i} cx={c} cy={c} r={((i + 1) / RINGS) * outer} fill="none" stroke={brand.paper}
              strokeOpacity={i === RINGS - 1 ? 0.62 : 0.22} strokeWidth={i === RINGS - 1 ? 2 : 1.25} strokeDasharray={i === RINGS - 1 ? '1 7' : undefined} strokeLinecap="round" />
          ))}
          {plan?.spots.filter(moved).map(({ id, at: true_, face: drawn }) => (
            <React.Fragment key={id}>
              <Line x1={c + true_.x} y1={c + true_.y} x2={c + drawn.x} y2={c + drawn.y} stroke={brand.accent} strokeOpacity={0.75} strokeWidth={1.5} />
              <Circle cx={c + true_.x} cy={c + true_.y} r={3.5} fill={brand.accent} />
            </React.Fragment>
          ))}
        </Svg>

        {turning && <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, beam]}><Beam size={size} reach={outer} /></Animated.View>}

        {/* Without anybody on it a distance would say nothing. */}
        {plan && plan.spots.length > 0 && Array.from({ length: RINGS }, (_, i) => {
          const p = at(c, ((i + 1) / RINGS) * outer, words);
          return (
            <View key={i} pointerEvents="none" style={[s.km, { left: p.x - 32, top: p.y - 10 }]}>
              <Text allowFontScaling={false} style={s.kmText}>{ringLabel((i + 1) * plan.stepKm)}</Text>
            </View>
          );
        })}

        <View pointerEvents="none" style={[s.hub, { left: c - HUB, top: c - 18 }]}>
          <TicketShape width={HUB * 2} height={36} tilted />
          <View style={s.hubMark}>
            {centre?.kind === 'you' || centre?.kind === 'last'
              ? <Text allowFontScaling={false} style={s.hubText}>You</Text>
              : <MapPin size={19} strokeWidth={2.4} color={brand.ink} />}
          </View>
        </View>

        {plan?.spots.map(spot => {
          const buddy = byId.get(spot.id);
          return buddy ? (
            <Face key={spot.id} buddy={buddy} spot={spot} size={face} middle={c} sweep={sweep} turning={turning}
              dim={lit !== null && !lit.has(spot.id)} fits={lit !== null} behind={chosen !== null && chosen !== spot.id} chosen={chosen === spot.id} onPress={() => onChoose(spot.id)} />
          ) : null;
        })}
      </View>
    </View>
  );
}

/** A face that stands more than a hair beside its area is tied to it. */
const moved = ({ at: a, face: f }: Spot) => Math.hypot(a.x - f.x, a.y - f.y) > 9;

function Face({ buddy, spot, size, middle, sweep, turning, dim, fits, behind, chosen, onPress }: {
  buddy: BuddyProfile; spot: Spot; size: number; middle: number; sweep: SharedValue<number>; turning: boolean; dim: boolean; fits: boolean; behind: boolean; chosen: boolean; onPress: () => void;
}) {
  // The beam lights what it passes on the screen, so this is the direction of the face and not of the area.
  const angle = (Math.atan2(spot.face.x, -spot.face.y) / RAD + 360) % 360;
  const moving = turning && !dim && !chosen;
  // Whoever fits the answers stays lit between two turns of the beam, and whoever does not is never lit.
  const rest = fits ? 0.72 : 0;
  const body = useAnimatedStyle(() => {
    const glow = moving ? Math.max(rest, glowAt(sweep.value, angle)) : 0.5;
    return { transform: [{ scale: dim ? 0.8 : 0.94 + 0.14 * glow }] };
  });
  const light = useAnimatedStyle(() => ({ opacity: dim || behind ? 0 : moving ? Math.max(rest, glowAt(sweep.value, angle)) : 1 }));
  // The rings and the lines must not be seen through a face, so what is not lit is darkened and not made transparent.
  const dark = useAnimatedStyle(() => ({ opacity: dim ? 0.68 : behind ? 0.5 : moving ? 0.36 * (1 - Math.max(rest, glowAt(sweep.value, angle))) : 0 }));
  const half = size / 2;
  return (
    <Pressable focusable={false} tabIndex={-1} accessibilityRole="button" accessibilityLabel={nameOf(buddy)} onPress={onPress} hitSlop={size < 44 ? 4 : 0}
      style={[s.face, { left: middle + spot.face.x - half, top: middle + spot.face.y - half, width: size, height: size }, chosen && s.chosen]}>
      <Animated.View style={[StyleSheet.absoluteFill, body]}>
        <Animated.View style={[s.halo, { borderRadius: half + 6 }, light]} />
        <View style={[s.portrait, { borderRadius: half }]}>
          <BuddyPortrait buddy={buddy} letter={Math.round(size * 0.36)} initials />
          <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, s.veil, dark]} />
        </View>
        <View style={[s.edge, { borderRadius: half }]} />
        <Animated.View style={[s.ring, { borderRadius: half }, light]} />
        <View style={[s.live, (dim || behind) && s.dimLive]} />
      </Animated.View>
    </Pressable>
  );
}

/** Fans on top of each other, each a little shorter than the one under it: there is no gradient around a circle here, and
 * slices beside each other show their seams. */
const Beam = React.memo(function Beam({ size, reach }: { size: number; reach: number }) {
  const c = size / 2, tip = at(c, reach, 0);
  return (
    <Svg width={size} height={size}>
      {Array.from({ length: SLICES }, (_, i) => {
        const end = at(c, reach, -TRAIL * ((i + 1) / SLICES) ** 1.5);
        return <Path key={i} d={`M${c} ${c}L${tip.x} ${tip.y}A${reach} ${reach} 0 0 0 ${end.x} ${end.y}Z`} fill={brand.orange} fillOpacity={0.026} />;
      })}
      <Line x1={c} y1={c} x2={tip.x} y2={tip.y} stroke={brand.accent} strokeWidth={2.5} strokeLinecap="round" />
    </Svg>
  );
});

/** Ink around the disc, so that a map ends softly in the page, and a little of it over the streets. */
const Shade = React.memo(function Shade({ width, height, reach }: { width: number; height: number; reach: number }) {
  const far = Math.max(width, height) * 0.62, clear = (reach / far) * 0.8;
  return (
    <Svg width={width} height={height} style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <RadialGradient id="rab-radar-shade" gradientUnits="userSpaceOnUse" cx={width / 2} cy={height / 2} r={far} fx={width / 2} fy={height / 2}>
          <Stop offset={0} stopColor={brand.ink} stopOpacity={0.2} />
          <Stop offset={clear} stopColor={brand.ink} stopOpacity={0.36} />
          <Stop offset={Math.min(0.98, reach / far + 0.06)} stopColor={brand.ink} stopOpacity={1} />
        </RadialGradient>
      </Defs>
      <Rect x={0} y={0} width={width} height={height} fill="url(#rab-radar-shade)" />
    </Svg>
  );
});

const s = StyleSheet.create({
  ground: { ...StyleSheet.absoluteFillObject },
  disc: { position: 'absolute', backgroundColor: '#1C1C20' },
  veil: { backgroundColor: brand.ink },
  edge: { ...StyleSheet.absoluteFillObject, borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.34)' },
  km: { position: 'absolute', width: 64, height: 20, alignItems: 'center', justifyContent: 'center' },
  kmText: { fontSize: 12, lineHeight: 16, fontWeight: '700', letterSpacing: -0.2, color: brand.paper, backgroundColor: brand.ink, borderRadius: 8, paddingHorizontal: 6, overflow: 'hidden' },
  hub: { position: 'absolute', width: HUB * 2, height: 36, alignItems: 'center', justifyContent: 'center' },
  hubMark: { position: 'absolute', transform: [{ rotate: TILT_DEG }] },
  hubText: { fontSize: 16, lineHeight: 20, fontWeight: '900', letterSpacing: -0.6, color: brand.ink },
  face: { position: 'absolute' },
  dimLive: { backgroundColor: '#2C7A59' },
  chosen: { zIndex: 2, transform: [{ scale: 1.16 }] },
  halo: { position: 'absolute', left: -6, top: -6, right: -6, bottom: -6, backgroundColor: 'rgba(255,77,46,0.3)' },
  portrait: { ...StyleSheet.absoluteFillObject, overflow: 'hidden', backgroundColor: brand.dark },
  ring: { ...StyleSheet.absoluteFillObject, borderWidth: 2.5, borderColor: brand.accent },
  live: { position: 'absolute', right: -1, bottom: -1, width: dot.s12 + 2, height: dot.s12 + 2, borderRadius: 7, borderWidth: 2.5, borderColor: brand.ink, backgroundColor: LIVE },
});
