/**
 * What somebody put away, as a wall: the tall tile of the story archive and the wide one of archived highlights, and
 * the top both pages share. `cover` is the picture as the page draws it, a MemoryCover or a post, so that a video
 * keeps its poster and its mark.
 */
import React from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowLeft, type LucideIcon } from 'lucide-react-native';
import { brand, corner } from '../theme/brand.ts';
import { avatar } from '../theme/tokens.ts';
import { TiltHeading } from './ui/TiltHeading.tsx';
import { TILE_SHADES } from './photoPage.tsx';

export function ArchiveHead({ lead, accent, onBack, backLabel = 'Go back' }: { lead: string; accent: string; onBack: () => void; backLabel?: string }) {
  return (
    <View style={s.head}>
      <Pressable accessibilityRole="button" accessibilityLabel={backLabel} onPress={onBack} hitSlop={8} style={({ pressed }) => [s.back, pressed && s.pressed]}>
        <ArrowLeft size={22} strokeWidth={2.3} color={brand.ink} />
      </Pressable>
      <TiltHeading lead={lead} accent={accent} size={52} accentColor={brand.strong} />
    </View>
  );
}

/** The picture fills it, and its words stand on a measured shade at its foot. `children`: what lies over the picture. */
export function ArchiveTile({ cover, words, style, testID, children }: { cover: React.ReactNode; words: React.ReactNode; style?: StyleProp<ViewStyle>; testID?: string; children?: React.ReactNode }) {
  return (
    <View style={[s.tile, style]} testID={testID}>
      <View style={StyleSheet.absoluteFill}>{cover}</View>
      <LinearGradient colors={TILE_SHADES.words.colors} locations={TILE_SHADES.words.locations} style={StyleSheet.absoluteFill} pointerEvents="none" />
      <View style={s.words}>{words}</View>
      {children}
    </View>
  );
}

/** The one thing to do with a tile: `name` says what it does and to what, and its word is what it holds. While it runs, the button keeps its name and its size. */
export function ArchiveButton({ name, icon: Icon, busy, disabled, light, onPress, testID, style, children }: { name: string; icon: LucideIcon; busy: boolean; disabled: boolean; light?: boolean; onPress: () => void; testID?: string; style?: StyleProp<ViewStyle>; children: React.ReactNode }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={name} accessibilityState={{ busy, disabled }} testID={testID} onPress={onPress} disabled={disabled}
      style={({ pressed }) => [s.button, light && s.light, disabled && !busy && s.off, pressed && s.pressed, style]}>
      {busy ? <ActivityIndicator size="small" color={brand.ink} /> : <Icon size={18} strokeWidth={2.3} color={brand.ink} />}
      {children}
    </Pressable>
  );
}

/** An empty state brings its own margin; here it begins at the edge of the page, under the headline. */
export const ArchiveEmpty = ({ children }: { children: React.ReactNode }) => <View style={s.empty}>{children}</View>;

export const archiveWords = StyleSheet.create({
  button: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, flexShrink: 1 },
  title: { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.4, color: brand.paper },
  titleLarge: { fontSize: 23, lineHeight: 27, fontWeight: '800', letterSpacing: -0.7, color: brand.paper },
  note: { fontSize: 14, lineHeight: 18, fontWeight: '600', letterSpacing: -0.15, color: brand.paper },
});

const s = StyleSheet.create({
  head: { alignItems: 'flex-start', gap: 22, paddingTop: 10 },
  back: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  tile: { overflow: 'hidden', borderRadius: corner.tile, backgroundColor: brand.ink },
  words: { flex: 1, justifyContent: 'flex-end', padding: 14, paddingTop: 72, gap: 3 },
  empty: { width: '100%', maxWidth: 480, marginHorizontal: -24, alignSelf: 'flex-start' },
  button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 46, borderRadius: 23, backgroundColor: brand.soft, paddingHorizontal: 12, paddingVertical: 11 },
  light: { backgroundColor: brand.paper },
  off: { opacity: 0.62 }, // its words stay at 4.5:1
});
