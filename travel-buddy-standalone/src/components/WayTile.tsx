import React from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions, type AccessibilityRole, type StyleProp, type ViewStyle } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { brand, corner, displayText, displayWidth, voice } from '../theme/brand.ts';
import { layout } from '../theme/tokens.ts';
import type { SceneName } from '../lib/visuals/cityPhotos.ts';
import { spokenValue } from '../lib/spokenValue.ts';
import { CityPhoto } from './ui/CityPhoto.tsx';
import { TicketShape } from './ui/Ticket.tsx';

/** The ticket of the logo with an icon on it. The icon has a box of its own: on web a bare drawing lies under the ticket. */
export function IconTicket({ icon: Icon, width = 74, fill = brand.orange, tint = brand.ink }: { icon: LucideIcon; width?: number; fill?: string; tint?: string }) {
  const height = Math.round(width * 0.7);
  return (
    <View style={[s.ticket, { width, height }]} pointerEvents="none">
      <View style={StyleSheet.absoluteFill}><TicketShape width={width} height={height} fill={fill} tilted /></View>
      <View style={s.ticketIcon}><Icon size={Math.round(width * 0.38)} strokeWidth={2.2} color={tint} /></View>
    </View>
  );
}

const MAIN = 38;

/** How a tile looks: a flat ground, or a photograph with white words. */
const GROUND = {
  ink: { fill: brand.ink, words: brand.paper, sub: brand.onInk, icon: brand.accent },
  orange: { fill: brand.orange, words: brand.ink, sub: brand.ink, icon: brand.ink },
  soft: { fill: brand.soft, words: brand.ink, sub: brand.secondary, icon: brand.ink },
} as const;

interface WayTileProps {
  label: string;
  sub?: string;
  icon: LucideIcon;
  onPress: () => void;
  ground?: keyof typeof GROUND;
  scene?: SceneName;
  /** The one of a wall that a person most likely came for: larger words, and its icon on a ticket. */
  main?: boolean;
  testID?: string;
  accessibilityRole?: AccessibilityRole;
  style?: StyleProp<ViewStyle>;
  /** Drawn on the ground, under the words. */
  children?: React.ReactNode;
}

/** A way into a part of the app, as large as what it leads to. A wall of them has tiles of several sizes and grounds. */
export function WayTile({ label, sub, icon: Icon, onPress, ground = 'soft', scene, main, testID, accessibilityRole = 'button', style, children }: WayTileProps) {
  const look = GROUND[ground];
  // Room for the longest word of a name at the reader's text size. Where two tiles no longer have it, each takes a row.
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const minWidth = Math.min(280, 120 * Math.max(1, fontScale));
  // The large name grows with the reader's text size until its longest word fills the tile.
  const mainScale = Math.max(1, (Math.min(windowWidth, layout.maxWidth) - 80) / (MAIN * Math.max(...label.split(' ').map(displayWidth))));
  return (
    <Pressable accessibilityRole={accessibilityRole} accessibilityLabel={label} accessibilityValue={spokenValue(sub)} testID={testID} onPress={onPress}
      style={({ pressed }) => [s.tile, { minWidth }, main && s.main, { backgroundColor: scene ? brand.ink : look.fill }, style, pressed && s.pressed]}>
      {scene ? <CityPhoto scene={scene} shade={main ? 'foot' : 'hero'} width={main ? 900 : 520} height={main ? 700 : 520} style={StyleSheet.absoluteFill} /> : null}
      {children}
      <View style={s.top}>
        {main ? <IconTicket icon={Icon} width={84} /> : <Icon size={27} strokeWidth={2.2} color={scene ? brand.paper : look.icon} />}
      </View>
      <View>
        <Text maxFontSizeMultiplier={main ? mainScale : undefined} style={[main ? s.mainLabel : s.label, { color: scene ? brand.paper : look.words }]}>{label}</Text>
        {sub ? <Text style={[main ? s.mainSub : s.sub, { color: scene ? brand.paper : look.sub }]}>{sub}</Text> : null}
      </View>
    </Pressable>
  );
}

/** For a wall: rows of two, one of them wider. The share of a row starts at nothing, so the words inside do not decide it. */
export const wall = StyleSheet.create({
  wall: { gap: 10 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  wide: { flexGrow: 1.22, flexShrink: 1, flexBasis: 0 },
  narrow: { flexGrow: 1, flexShrink: 1, flexBasis: 0 },
});

const s = StyleSheet.create({
  tile: { borderRadius: corner.tile, overflow: 'hidden', padding: 16, minHeight: 156, justifyContent: 'space-between', gap: 18 },
  main: { minHeight: 262, borderRadius: corner.card, padding: 20 },
  top: { alignItems: 'flex-start' },
  mainLabel: { ...displayText(MAIN) },
  mainSub: { fontSize: 17, lineHeight: 23, fontWeight: '600', letterSpacing: -0.3, marginTop: 5 },
  label: { ...voice.card },
  sub: { fontSize: 14, lineHeight: 19, fontWeight: '500', letterSpacing: -0.15, marginTop: 3 },
  pressed: { opacity: 0.88, transform: [{ scale: 0.975 }] },
  ticket: { alignItems: 'center', justifyContent: 'center' },
  ticketIcon: { alignItems: 'center', justifyContent: 'center' },
});
