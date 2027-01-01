import React, { memo, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { Compass, Ticket, TramFront } from 'lucide-react-native';
import type { DiscoveryCategory } from '../../../services/discovery.ts';
import { useFeatureFlags } from '../../../context/FeatureFlagsContext.tsx';
import { DiscoveryExploreLinks } from '../../../features/discovery/DiscoveryExploreLinks.tsx';
import { fallbackUriFor } from '../../../lib/visuals/fallbackAssets.ts';
import type { SceneName } from '../../../lib/visuals/cityPhotos.ts';
import { brand, corner, displayText, displayWidth, TILT_DEG } from '../../../theme/brand.ts';
import { CityPhoto } from '../../ui/CityPhoto.tsx';
import { WordShade } from './WordShade.tsx';

const GAP = 10;
/** With words this large a tile takes the whole row. */
const STACKED_FROM = 1.35;

/** A photograph for a kind of place: a travel scene, or the bundled picture of the kind, which is there without a connection. */
function TilePhoto({ scene, slug, large = false }: { scene?: SceneName; slug?: string; large?: boolean }) {
  const uri = slug ? fallbackUriFor(slug) : null;
  return (
    <CityPhoto scene={scene} shade={large ? 'foot' : 'none'} width={700} height={620} style={StyleSheet.absoluteFill}>
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" cachePolicy="memory" accessible={false} alt="" pointerEvents="none" /> : null}
      {large ? null : <WordShade kind="tile" />}
    </CityPhoto>
  );
}

interface TileProps {
  label: string;
  /** The line under the label. */
  line?: string | null;
  /** How wide the tile is about to be, for the size of its label. */
  room: number;
  most: number;
  /** One line, so that the drawing above it stays free. */
  oneLine?: boolean;
  onPhoto?: boolean;
  role?: 'button' | 'link';
  testID: string;
  onPress: () => void;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}

function Tile({ label, line, room, most, oneLine = false, onPhoto = false, role = 'button', testID, onPress, style, children }: TileProps) {
  const { fontScale } = useWindowDimensions();
  const stacked = fontScale > STACKED_FROM;
  // The longest word fits its tile at every text size, so that no word is cut in two.
  const longest = oneLine ? displayWidth(label) : Math.max(...label.split(' ').map(displayWidth));
  const size = Math.max(17, Math.min(most, Math.floor((room - 34) / longest))) / Math.max(1, fontScale);
  return (
    <Pressable accessibilityRole={role} accessibilityLabel={[label, line].filter(Boolean).join(', ')} testID={testID} onPress={onPress}
      style={({ pressed }) => [s.tile, style, stacked && s.whole, pressed && s.pressed]}>
      {children}
      <Text style={[displayText(size), onPhoto && s.light]}>{label}</Text>
      {line ? <Text style={[s.line, onPhoto && s.light]}>{line}</Text> : null}
    </Pressable>
  );
}

interface CityBoardProps {
  city: string;
  /** From the server. A category that was not counted yet has no number here, and none is shown. */
  counts: Partial<Record<DiscoveryCategory, number>>;
  onCategory: (category: DiscoveryCategory) => void;
  onNavigate: (href: string) => void;
  onLayover: () => void;
}

/**
 * The whole city on one board: every kind of place as a tile of its own size and its own ground, so that each is found
 * by its place and not only by its word. A tile opens the tab or the page that was always there.
 */
export const CityBoard = memo(function CityBoard({ city, counts, onCategory, onNavigate, onLayover }: CityBoardProps) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720) - 32);
  const guidesOn = useFeatureFlags().isEnabled('local_guides_enabled');
  const number = (category: DiscoveryCategory, one: string, many: string) => {
    const count = counts[category];
    return count === undefined ? null : count === 0 ? 'None listed yet' : `${count.toLocaleString()} ${count === 1 ? one : many}`;
  };
  const places = (category: DiscoveryCategory) => number(category, 'place', 'places');
  const wide = width >= 560;
  const stacked = fontScale > STACKED_FROM;
  const row = [s.row, stacked && s.stacked], pair = [s.pair, stacked && s.whole];
  /** A tile that shares its column with another one. */
  const inPair = wide ? s.half : s.cell;
  const room = (share: number) => (stacked ? width : (width - GAP) * share);

  const eat = <Tile key="food" testID="city-board-food" label="Eat" line={places('food')} room={room(wide ? 0.36 : 0.54)} most={wide ? 62 : 58} onPhoto style={[s.eat, wide && s.eatWide]} onPress={() => onCategory('food')}><TilePhoto scene="dinner" large /></Tile>;
  const see = <Tile key="places" testID="city-board-places" label="See" line={places('places')} room={room(wide ? 0.3 : 0.46)} most={36} onPhoto style={s.half} onPress={() => onCategory('places')}><TilePhoto slug="landmark" /></Tile>;
  const out = <Tile key="nightlife" testID="city-board-nightlife" label="Go out" line={places('nightlife')} room={room(wide ? 0.3 : 0.46)} most={36} oneLine onPhoto style={s.half} onPress={() => onCategory('nightlife')}><TilePhoto scene="nightlife" /></Tile>;
  const events = (
    <Tile key="events" testID="city-board-events" label="What's on" line={number('events', 'listed', 'listed')} room={room(wide ? 0.26 : 0.58)} most={36} oneLine style={[s.cellWide, s.tall, s.orange]} onPress={() => onCategory('events')}>
      <View style={s.printed} pointerEvents="none"><Ticket size={84} strokeWidth={1.6} color={brand.ink} /></View>
    </Tile>
  );
  const water = <Tile key="beaches" testID="city-board-beaches" label="By the water" line={places('beaches')} room={room(0.42)} most={27} onPhoto style={inPair} onPress={() => onCategory('beaches')}><TilePhoto slug="beach" /></Tile>;
  const play = <Tile key="activities" testID="city-board-activities" label="Parks and play" line={places('activities')} room={room(0.42)} most={27} onPhoto style={inPair} onPress={() => onCategory('activities')}><TilePhoto slug="outdoor-adventure" /></Tile>;
  const around = (
    <Tile key="transport" testID="city-board-transport" label="Get around" line={places('transport')} room={room(wide ? 0.26 : 0.58)} most={34} oneLine onPhoto style={[s.cellWide, s.tall]} onPress={() => onCategory('transport')}>
      <View style={s.train} pointerEvents="none"><TramFront size={62} strokeWidth={1.7} color={brand.accent} /></View>
    </Tile>
  );
  const gems = <Tile key="gems" testID="city-board-gems" role="link" label="Hidden gems" line="Shared by travelers" room={room(wide ? 0.25 : guidesOn ? 0.58 : 1)} most={34} onPhoto style={s.cellWide} onPress={() => onNavigate('/gems')}><TilePhoto slug="generic-place" /></Tile>;
  const guides = guidesOn ? (
    <Tile key="guides" testID="city-board-guides" role="link" label="Be a local guide" room={room(wide ? 0.18 : 0.42)} most={wide ? 22 : 25} style={[s.cell, wide && s.high, s.tint]} onPress={() => onNavigate('/gems/become-guide')}>
      <View style={s.compass} pointerEvents="none"><Compass size={26} strokeWidth={2.1} color={brand.ink} /></View>
    </Tile>
  ) : null;

  return (
    <View testID="city-board">
      <View style={s.board} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
        {wide && !stacked ? (
          <>
            <View style={row}>{eat}<View style={pair}>{see}{out}</View><View style={pair}>{water}{play}</View></View>
            <View style={row}>{events}{around}{gems}{guides}</View>
          </>
        ) : (
          <>
            <View style={row}>{eat}<View style={pair}>{see}{out}</View></View>
            <View style={row}>{events}{water}</View>
            <View style={row}>{play}{around}</View>
            <View style={row}>{gems}{guides}</View>
          </>
        )}
      </View>
      <DiscoveryExploreLinks city={city} onNavigate={onNavigate} onLayover={onLayover} />
    </View>
  );
});

const s = StyleSheet.create({
  board: { gap: GAP, marginHorizontal: 16 },
  row: { flexDirection: 'row', gap: GAP },
  stacked: { flexDirection: 'column' },
  pair: { flex: 1, minWidth: 0, gap: GAP },
  tile: { minWidth: 0, minHeight: 112, borderRadius: corner.tile, overflow: 'hidden', justifyContent: 'flex-end', padding: 15, backgroundColor: brand.ink },
  eat: { flexGrow: 1.18, flexShrink: 1, flexBasis: 0, minHeight: 238, borderRadius: corner.card, padding: 18 },
  eatWide: { flexGrow: 1.3 },
  half: { flexGrow: 1 },
  whole: { flexGrow: 0, flexShrink: 0, flexBasis: 'auto', minHeight: 108 },
  cell: { flexGrow: 1, flexShrink: 1, flexBasis: 0 },
  cellWide: { flexGrow: 1.4, flexShrink: 1, flexBasis: 0 },
  tall: { minHeight: 122 },
  high: { minHeight: 144 },
  orange: { backgroundColor: brand.orange },
  tint: { backgroundColor: brand.tint },
  printed: { position: 'absolute', right: -10, top: -22, transform: [{ rotate: TILT_DEG }] },
  train: { position: 'absolute', right: 8, top: -12 },
  compass: { position: 'absolute', left: 15, top: 15 },
  line: { marginTop: 1, fontSize: 15, lineHeight: 20, fontWeight: '600', letterSpacing: -0.2, color: brand.ink },
  light: { color: brand.paper },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
});
