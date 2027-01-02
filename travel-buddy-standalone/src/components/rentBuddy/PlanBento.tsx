import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { ArrowUpRight, Camera, Languages, MessageCirclePlus } from 'lucide-react-native';
import { brand, corner, fitDisplay, voice } from '../../theme/brand.ts';
import { cityPhotoUri } from '../../lib/visuals/cityPhotos.ts';
import { CityPhoto, SHADES } from '../ui/CityPhoto.tsx';
import { widthOf } from './widthOf.ts';

// Keep each service name and voice hint with the route key so the tiles have the same meaning by ear.
const PLANS = {
  city: { label: 'City Explorer', hint: 'Explore the city with a local' },
  nightlife: { label: 'Nightlife Guide', hint: 'Find someone to go out with' },
  language: { label: 'Language Bridge', hint: 'Get help with the local language' },
  shopping: { label: 'Shopping Helper', hint: 'Explore local shops and markets' },
  arrival: { label: 'Airport Arrival', hint: 'Get help arriving at the airport' },
  content: { label: 'Content Creator', hint: 'Take photos or film together' },
  adventure: { label: 'Group Adventures', hint: 'Join a group for an adventure' },
  other: { label: 'Custom Request', hint: 'Plan your own experience' },
} as const;
export type PlanKey = keyof typeof PLANS;

interface PlanBentoProps {
  /** The chosen city, whose photograph stands on the first tile. */
  city: string;
  onPick: (plan: PlanKey) => void;
}

/** A photograph that comes with the app, under the same shade as the others. */
function BundledPhoto({ source }: { source: number }) {
  return (
    <>
      <Image source={source} style={StyleSheet.absoluteFill} contentFit="cover" accessible={false} alt="" pointerEvents="none" />
      <LinearGradient colors={SHADES.foot.colors} locations={SHADES.foot.locations} style={StyleSheet.absoluteFill} pointerEvents="none" />
    </>
  );
}

/** The eight things to do with a Buddy. Each has its own size and ground, so it is found by its place and not only by its word. */
export function PlanBento({ city, onPick }: PlanBentoProps) {
  const { width: windowWidth, fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(Math.min(windowWidth, 720) - 32);
  // Large text gets the whole width. Two columns would break its words.
  const single = width / fontScale < 262;
  const tall = width > 520 ? 320 : 264;
  // Every word stays whole: even the longest one fits the narrow column less its padding.
  const letters = single ? 21 : fitDisplay(['Adventures'], ((width - 10) / 2.28 - 30) / fontScale, width > 520 ? 27 : 20, 15);
  const label = [s.label, { fontSize: letters, lineHeight: Math.ceil(letters * 1.15) }];

  const tile = (plan: PlanKey, look: { size: StyleProp<ViewStyle>; ground?: StyleProp<ViewStyle>; dark?: boolean; explain?: boolean; children?: React.ReactNode }) => {
    const { label: name, hint } = PLANS[plan];
    const quiet = look.dark ? s.onDark : s.onLight;
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={name} accessibilityHint={hint} onPress={() => onPick(plan)}
        style={({ pressed }) => [s.tile, look.ground, single ? s.alone : look.size, pressed && s.pressed]}>
        {look.children}
        <Text style={[label, look.dark && s.light]}>{name}</Text>
        {look.explain && <Text style={[s.explain, quiet]}>{hint}</Text>}
      </Pressable>
    );
  };

  const cityTile = tile('city', {
    dark: true, explain: true, size: [s.wide, { minHeight: tall }],
    children: cityPhotoUri(city)
      ? <CityPhoto city={city} width={620} height={760} style={StyleSheet.absoluteFill} />
      : <BundledPhoto source={require('../../../assets/fallbacks/attraction.webp')} />,
  });
  const nightlife = tile('nightlife', { dark: true, size: s.half, children: <CityPhoto scene="nightlife" width={520} height={420} style={StyleSheet.absoluteFill} /> });
  const language = tile('language', {
    size: s.half, ground: [s.marked, s.orange],
    children: <View style={s.mark} pointerEvents="none"><Languages size={70} strokeWidth={1.8} color={brand.ink} /></View>,
  });
  const arrival = tile('arrival', {
    dark: true, explain: true, size: s.strip,
    children: <CityPhoto scene="wing" width={900} height={420} style={StyleSheet.absoluteFill} />,
  });
  const content = tile('content', {
    dark: true, size: s.half, ground: s.marked,
    children: <View style={s.mark} pointerEvents="none"><Camera size={70} strokeWidth={1.8} color={brand.accent} /></View>,
  });
  const shopping = tile('shopping', { dark: true, size: s.half, children: <BundledPhoto source={require('../../../assets/fallbacks/shopping.webp')} /> });
  const adventure = tile('adventure', {
    dark: true, explain: true, size: [s.wide, { minHeight: tall }],
    children: <CityPhoto scene="trail" width={620} height={760} style={StyleSheet.absoluteFill} />,
  });
  const other = (
    <Pressable accessibilityRole="button" accessibilityLabel={PLANS.other.label} accessibilityHint={PLANS.other.hint} onPress={() => onPick('other')}
      style={({ pressed }) => [s.tile, s.request, pressed && s.pressed]}>
      <MessageCirclePlus size={27} strokeWidth={2.1} color={brand.ink} />
      <View style={s.requestWords}>
        <Text style={label}>{PLANS.other.label}</Text>
        <Text style={[s.explain, s.onLight]}>{PLANS.other.hint}</Text>
      </View>
      <ArrowUpRight size={22} strokeWidth={2.2} color={brand.ink} />
    </Pressable>
  );

  return (
    <View style={s.group} onLayout={widthOf(setWidth)}>
      <View style={single ? s.stack : s.row}>
        {cityTile}
        <View style={single ? s.stack : s.column}>{nightlife}{language}</View>
      </View>
      {arrival}
      <View style={single ? s.stack : s.row}>
        <View style={single ? s.stack : s.column}>{shopping}{content}</View>
        {adventure}
      </View>
      {other}
    </View>
  );
}

const s = StyleSheet.create({
  group: { gap: 10, marginHorizontal: 16 },
  row: { flexDirection: 'row', gap: 10 },
  stack: { gap: 10 },
  column: { flex: 1, gap: 10 },
  tile: { borderRadius: corner.tile, overflow: 'hidden', justifyContent: 'flex-end', padding: 15, backgroundColor: brand.ink },
  alone: { minHeight: 132 },
  wide: { flex: 1.28 },
  half: { flex: 1, minHeight: 127 },
  strip: { minHeight: 126 },
  orange: { backgroundColor: brand.orange },
  /** Room for the drawing above the words, also when they are set large. */
  marked: { paddingTop: 62 },
  mark: { position: 'absolute', right: -12, top: -12 },
  request: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-start', gap: 14, minHeight: 82, paddingVertical: 15, paddingHorizontal: 18, backgroundColor: brand.tint },
  requestWords: { flex: 1, minWidth: 0 },
  label: { ...voice.card, color: brand.ink },
  light: { color: brand.paper },
  explain: { fontSize: 14, lineHeight: 19, letterSpacing: -0.2, marginTop: 3 },
  onDark: { color: '#EDEDF0' },
  onLight: { color: brand.secondary },
  pressed: { transform: [{ scale: 0.975 }], opacity: 0.92 },
});
