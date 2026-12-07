import React, { useEffect, useRef, useState } from 'react';
import { Animated, Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Camera, ChevronLeft, ChevronRight, Flag, Landmark, MapPin, Mountain, ShoppingBasket, Trees, Utensils } from 'lucide-react-native';
import { color, dot, radius, space } from '../../../theme/tokens.ts';
import { useReducedMotionSetting } from '../../wall/hooks/useReducedMotionSetting.ts';
import { LandmarkPhoto } from './LandmarkPhoto.tsx';
import type { PreviewStop, TourStop, TourPhotoSource } from './types.ts';

const PIN_SIZE = 44;
const PIN_GAP = 18;
const PIN_STEP = PIN_SIZE + PIN_GAP;

const icons = { landmark: MapPin, museum: Landmark, market: ShoppingBasket, park: Trees, viewpoint: Mountain, food: Utensils };
export function LandmarkIcon({ kind, size = 24, selected = false }: { kind: PreviewStop['kind']; size?: number; selected?: boolean }) {
  const Icon = icons[kind] ?? Camera;
  return <Icon size={size} color={selected ? color.onInk : color.deep} />;
}

/** Each pin selects a landmark. Motion is user-triggered and the content remains navigable without animation. */
export function TourRoute({ stops, totalStops, booked = false, city, photoFor }: { stops: (PreviewStop | TourStop)[]; totalStops: number; booked?: boolean; city?: string | null; photoFor?: (index: number) => TourPhotoSource | undefined }) {
  const [active, setActive] = useState(0);
  const reduced = useReducedMotionSetting();
  const opacity = useRef(new Animated.Value(1)).current;
  const index = Math.min(active, Math.max(stops.length - 1, 0));
  const stop = stops[index];
  const lastIndex = useRef(index);
  const scroll = useRef<ScrollView>(null);
  const markerX = useRef(new Animated.Value(0)).current;
  const [mapError, setMapError] = useState(false);
  useEffect(() => {
    const moved = index !== lastIndex.current;
    lastIndex.current = index; setMapError(false);
    if (moved) scroll.current?.scrollTo({ x: Math.max(0, index * PIN_STEP - PIN_STEP), animated: !reduced });
    if (!moved || reduced) { opacity.setValue(1); markerX.setValue(index * PIN_STEP); return; }
    opacity.setValue(0.45);
    const animation = Animated.parallel([
      Animated.timing(opacity, { toValue: 1, duration: 220, useNativeDriver: true }),
      Animated.timing(markerX, { toValue: index * PIN_STEP, duration: 380, useNativeDriver: true }),
    ]);
    animation.start();
    return () => animation.stop();
  }, [index, reduced, opacity, markerX]);

  if (!stop) return null;
  const photo = photoFor?.(index);
  return <View style={s.panel}>
    <View style={s.row}><Flag size={16} color={color.deep} /><Text style={s.heading}>{booked ? 'Tour itinerary' : 'Landmark preview'}</Text></View>
    <Text style={s.meta}>{booked ? `${totalStops} tour stops` : `${stops.length} featured · ${totalStops} tour stops`}</Text>
    <ScrollView ref={scroll} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.pins}>
      <View><View style={s.pinRow}>{stops.map((item, i) => <View key={i} style={s.pinRow}>
        {i > 0 && <View style={s.connector} />}
        <Pressable accessibilityRole="button" accessibilityState={{ selected: i === index }} accessibilityLabel={`Landmark ${i + 1}, ${item.landmark}`}
          onPress={() => setActive(i)} style={[s.pin, i === index && s.activePin]}>
          <LandmarkIcon kind={item.kind} size={20} selected={i === index} />
        </Pressable>
      </View>)}</View>
      {stops.length > 1 && <View style={s.progressTrack} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <Animated.View testID="tour-route-marker" style={[s.marker, { transform: [{ translateX: markerX }] }]} />
      </View>}</View>
    </ScrollView>
    <Animated.View style={{ opacity }} accessibilityLiveRegion="polite">
      <Text style={s.landmark}>{stop.landmark}</Text>
      {photo && <LandmarkPhoto source={photo} landmark={stop.landmark} />}
      {!!stop.teaser && <Text style={s.description}>{stop.teaser}</Text>}
      {booked && 'minutes' in stop && stop.minutes != null && <Text style={s.meta}>{stop.minutes} min</Text>}
      {booked && 'details' in stop && !!stop.details && <Text style={s.description}>{stop.details}</Text>}
      {!booked && city && <Pressable accessibilityRole="link" accessibilityLabel={`View ${stop.landmark} in maps`} style={{ paddingVertical: space.sm }} onPress={() => {
        const query = encodeURIComponent([stop.landmark, city].join(', '));
        Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${query}`).catch(() => setMapError(true));
      }}><Text style={s.heading}>View landmark in maps</Text></Pressable>}
      {mapError && <Text accessibilityRole="alert" style={s.meta}>Maps could not open on this device.</Text>}
    </Animated.View>
    {stops.length > 1 && <View style={s.controls}>
      <Pressable accessibilityRole="button" accessibilityLabel="Previous landmark" disabled={index === 0} style={[s.step, index === 0 && s.disabled]} onPress={() => setActive(index - 1)}><ChevronLeft size={20} color={color.deep}/></Pressable>
      <Text style={s.meta}>{index + 1} of {stops.length}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Next landmark" disabled={index === stops.length - 1} style={[s.step, index === stops.length - 1 && s.disabled]} onPress={() => setActive(index + 1)}><ChevronRight size={20} color={color.deep}/></Pressable>
    </View>}
  </View>;
}
const s = StyleSheet.create({
  panel: { backgroundColor: color.paper, padding: space.md, borderRadius: radius.md, gap: space.xs, marginVertical: space.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: space.sm }, heading: { color: color.deep, fontSize: 15, fontWeight: '700' },
  meta: { color: color.mute, fontSize: 13 }, pins: { paddingVertical: space.sm, flexGrow: 1 }, pinRow: { flexDirection: 'row', alignItems: 'center' },
  pin: { width: PIN_SIZE, height: PIN_SIZE, borderRadius: PIN_SIZE / 2, backgroundColor: color.paperRaised, borderWidth: 1, borderColor: color.deep, alignItems: 'center', justifyContent: 'center' },
  activePin: { backgroundColor: color.deep }, connector: { width: PIN_GAP, height: 2, backgroundColor: color.deep },
  progressTrack: { height: 2, backgroundColor: color.haze, marginHorizontal: PIN_SIZE / 2, marginTop: space.sm, marginBottom: space.xs },
  marker: { position: 'absolute', left: -dot.s10 / 2, top: -4, width: dot.s10, height: dot.s10, borderRadius: dot.s10 / 2, backgroundColor: color.signalStrong },
  landmark: { color: color.ink, fontWeight: '700', fontSize: 20 }, description: { marginTop: space.xs, color: color.ink, lineHeight: 21 },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, step: { padding: 12 }, disabled: { opacity: 0.3 },
});
