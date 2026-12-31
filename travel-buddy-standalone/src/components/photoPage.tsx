/**
 * What the pages about one photograph share: the round buttons that float on it, and a tile that is a photograph with
 * white words at its foot. A tile without a photograph is ink or orange with a ticket on it, never a grey box.
 */
import React, { createContext, useContext } from 'react';
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, ImageIcon, X, type LucideIcon } from 'lucide-react-native';
import { brand, corner } from '../theme/brand.ts';
import { lineGrowth } from '../theme/textRoom.ts';
import { avatar, layout, maxTextScale } from '../theme/tokens.ts';
import { SHADES } from './ui/CityPhoto.tsx';
import { DisplayMediaImage } from './ui/DisplayMediaImage.tsx';
import { IconTicket } from './WayTile.tsx';

/** White on this ink clears 4.5:1 over any photograph: 7.4:1 over pure white. */
export const GLASS = 'rgba(20,20,22,0.72)';

export function GlassButton({ icon: Icon, label, onPress, testID, disabled }: { icon: LucideIcon; label: string; onPress: () => void; testID?: string; disabled?: boolean }) {
  const onPaper = useContext(OnPaper);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} testID={testID} onPress={onPress} disabled={disabled} hitSlop={8}
      style={({ pressed }) => [s.glass, onPaper && s.soft, pressed && s.pressed]}>
      <Icon size={22} strokeWidth={2.3} color={onPaper ? brand.ink : brand.paper} />
    </Pressable>
  );
}
/** The buttons of a bar that has a ground of its own. */
const OnPaper = createContext(false);

/** Where the floating buttons begin: under the clock, or a little below the edge of a browser window. */
export const floatingTop = (inset: number) => (Platform.OS === 'web' ? inset + 14 : Math.max(inset + 6, 54));
export const FLOATING_BAR = avatar.s48;

/**
 * Way back and what can be done with the page. The buttons float on the photograph. Once it has been scrolled away
 * (`past`) they would lie on the words, so the bar gets a ground then, and says in `title` what the page is.
 */
export function FloatingBar({ onLeave, close, label, past = false, title, children }: { onLeave: () => void; close?: boolean; /** Where the way back has another name than Back. */ label?: string; past?: boolean; title?: string; children?: React.ReactNode }) {
  const insets = useSafeAreaInsets(), width = Math.min(useWindowDimensions().width, layout.maxWidth);
  return (
    <View pointerEvents="box-none" style={[s.bar, { paddingTop: floatingTop(insets.top) }, past && s.barPast]}>
      <OnPaper.Provider value={past}>
        <View pointerEvents="box-none" style={s.barRow}>
          <GlassButton icon={close ? X : ArrowLeft} label={label ?? (close ? 'Close' : 'Back')} onPress={onLeave} />
          {past && title ? <Text style={s.barTitle} numberOfLines={1} maxFontSizeMultiplier={Math.min(maxTextScale.title, lineGrowth(title, 17, width - 150))}>{title}</Text> : <View pointerEvents="none" style={s.barRoom} />}
          {children}
        </View>
      </OnPaper.Provider>
    </View>
  );
}

/** `cover`: a headline above, words below, and any photograph between them; the hanging word clears 3:1 over a white one. `words`: for a small tile, where the words begin at half its height. White on it clears 4.5:1 from there down over a white picture. */
export const TILE_SHADES = { ...SHADES, words: { colors: ['rgba(20,20,22,0.04)', 'rgba(20,20,22,0.66)', 'rgba(20,20,22,0.9)'], locations: [0.08, 0.46, 1] },
  cover: { colors: ['rgba(20,20,22,0.78)', 'rgba(20,20,22,0.72)', 'rgba(20,20,22,0.14)', 'rgba(20,20,22,0.66)', 'rgba(20,20,22,0.94)'], locations: [0, 0.36, 0.54, 0.74, 1] } } as const;

interface MediaTileProps {
  uri: string | null | undefined;
  /** The icon on the ticket, where there is no picture. */
  icon?: LucideIcon;
  /** Two grounds, so that a wall of tiles without pictures is not one block. */
  orange?: boolean;
  shade?: keyof typeof TILE_SHADES | 'none';
  /** The width in pixels at which the picture is fetched. */
  pixels?: number;
  /** What a screen reader says of the picture. Left out where the words on the tile say it. */
  alt?: string;
  /** The filter its author chose. */
  filterId?: string;
  filterIntensity?: number;
  /** A tile too small for a ticket shows its ground alone. */
  bare?: boolean;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}

export function MediaTile({ uri, icon = ImageIcon, orange, shade = 'foot', pixels = 600, alt, filterId, filterIntensity, bare, style, children }: MediaTileProps) {
  const ground = orange ? brand.orange : brand.ink;
  const nothing = (
    <View style={[StyleSheet.absoluteFill, s.nothing, { backgroundColor: ground }]}>
      {bare ? null : <IconTicket icon={icon} width={78} fill={orange ? brand.ink : brand.orange} tint={orange ? brand.paper : brand.ink} />}
    </View>
  );
  return (
    <View style={[s.tile, { backgroundColor: ground }, style]}>
      {uri ? <DisplayMediaImage uri={uri} width="100%" height="100%" thumbnailWidth={pixels} resizeMode="cover" alt={alt} filterId={filterId} filterIntensity={filterIntensity} style={StyleSheet.absoluteFill} fallback={nothing} /> : nothing}
      {uri && shade !== 'none' ? (
        <LinearGradient colors={TILE_SHADES[shade].colors} locations={TILE_SHADES[shade].locations as readonly [number, number, ...number[]]} style={StyleSheet.absoluteFill} pointerEvents="none" />
      ) : null}
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  glass: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: GLASS },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  soft: { backgroundColor: brand.soft },
  bar: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 5, paddingBottom: 8 },
  barPast: { backgroundColor: brand.paper },
  barRow: { width: '100%', maxWidth: layout.maxWidth, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16 },
  barTitle: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '800', letterSpacing: -0.4, color: brand.ink },
  barRoom: { flex: 1 },
  tile: { overflow: 'hidden', borderRadius: corner.tile },
  nothing: { alignItems: 'center', justifyContent: 'center' },
});
