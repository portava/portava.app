/**
 * Tickets. The logo is two of them, so anything a person can go to (an event, a city, a trip) is drawn as one:
 * a body, a tear line with a bite out of each end, and a stub that carries the action.
 *
 *   <View style={{ borderRadius: corner.ticket, overflow: 'hidden', backgroundColor: brand.ink }}>
 *     <View>body</View>
 *     <TicketTear ground={brand.paper} line={brand.inkLine} />
 *     <View>stub</View>
 *   </View>
 */
import React from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Line, Path } from 'react-native-svg';
import { brand, TILT } from '../../theme/brand.ts';

interface TicketTearProps {
  /** The colour behind the ticket, which shows through the bites. */
  ground: string;
  /** The colour of the perforation. */
  line: string;
  /** Across a column (the default), or down a row. */
  vertical?: boolean;
  size?: number;
}

/** The tear line between the body and the stub. Its parent clips (`overflow: 'hidden'`) and has no padding of its own there. */
export function TicketTear({ ground, line, vertical, size = 22 }: TicketTearProps) {
  const bite = { position: 'absolute' as const, width: size, height: size, borderRadius: size / 2, backgroundColor: ground };
  const near = -size / 2;
  return (
    <View pointerEvents="none" aria-hidden style={vertical ? { width: size, alignSelf: 'stretch' } : { height: size, alignSelf: 'stretch' }}>
      <View style={vertical ? [s.down, { top: size * 0.75, bottom: size * 0.75 }] : [s.across, { left: size * 0.75, right: size * 0.75 }]}>
        <Svg width="100%" height="100%">
          {vertical
            ? <Line x1={1} y1="0%" x2={1} y2="100%" stroke={line} strokeWidth={2} strokeDasharray="1 7" strokeLinecap="round" />
            : <Line x1="0%" y1={1} x2="100%" y2={1} stroke={line} strokeWidth={2} strokeDasharray="1 7" strokeLinecap="round" />}
        </Svg>
      </View>
      <View style={[bite, vertical ? { top: near, left: 0 } : { left: near, top: 0 }]} />
      <View style={[bite, vertical ? { bottom: near, left: 0 } : { right: near, top: 0 }]} />
    </View>
  );
}

/** The small ticket of the logo, for behind an icon. Its bites are cut out, so it lies on any ground. */
export function TicketShape({ width, height, fill = brand.orange, tilted = false }: { width: number; height: number; fill?: string; tilted?: boolean }) {
  const r = Math.min(8, height * 0.27), bite = height * 0.15, mid = height / 2;
  const d = `M${r} 0H${width - r}Q${width} 0 ${width} ${r}V${mid - bite}A${bite} ${bite} 0 0 0 ${width} ${mid + bite}V${height - r}Q${width} ${height} ${width - r} ${height}` +
    `H${r}Q0 ${height} 0 ${height - r}V${mid + bite}A${bite} ${bite} 0 0 0 0 ${mid - bite}V${r}Q0 0 ${r} 0Z`;
  return (
    <Svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={tilted ? { transform: [{ rotate: `${TILT}deg` }] } : undefined} aria-hidden>
      <Path d={d} fill={fill} />
    </Svg>
  );
}

const s = StyleSheet.create({
  across: { position: 'absolute', top: '50%', height: 2, marginTop: -1 },
  down: { position: 'absolute', left: '50%', width: 2, marginLeft: -1 },
});
