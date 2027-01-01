/**
 * MapView.web.tsx — web-safe stub for ItineraryMapView.
 * react-native-maps uses codegenNativeComponent (TurboModules) which is not
 * available in react-native-web. Metro automatically picks this file over
 * MapView.tsx when bundling for web, so the native file is unchanged.
 */
import React from 'react';
import { View, Text, Pressable, ScrollView, StyleSheet, ActivityIndicator } from 'react-native';
import { MapPin, Smartphone } from 'lucide-react-native';
import type { TripPlanItem } from '../../types/models.ts';
import { filterByDay } from '../../utils/planUtils.ts';
import { brand, corner, voice } from '../../theme/brand.ts'; import { SIDE, tripCard } from '../../features/trips/shared/tripLook.tsx'; import { router } from 'expo-router'; import { layoverRoute } from '../../features/trips/map/tripLayoverPoints.ts'; import { usePlanMapLayovers } from '../../features/trips/map/usePlanMapLayovers.ts'; import { PlanMapLayoverLines } from './PlanMapLayoverLines.tsx'; import { CAT_STYLE } from './TimelineView.tsx';

export interface MapViewProps {
  items: TripPlanItem[];
  onItemPress: (item: TripPlanItem) => void;
  selectedDay: string;
  loading?: boolean;
}

export function ItineraryMapView({ items, onItemPress, selectedDay, loading }: MapViewProps) {
  const { stops: filtered, ...own } = usePlanMapLayovers(filterByDay(items, selectedDay)); // TR425: the viewer's own layovers, in words

  if (loading) {
    return (
      <View style={s.empty}>
        <ActivityIndicator color={brand.ink} />
      </View>
    );
  }

  if (filtered.length === 0 && !own.any) {
    return (
      <View style={s.empty}>
        <Text style={s.emptyTitle}>No items for this day</Text>
        <Text style={s.emptyBody}>Add places or activities to see them here.</Text>
      </View>
    );
  }

  return (
    <ScrollView contentContainerStyle={s.list} showsVerticalScrollIndicator={false}>
      <View style={s.banner}>
        <Smartphone size={24} strokeWidth={2.1} color={brand.ink} />
        <Text style={s.bannerText}>Map view is available in the mobile app.</Text>
      </View>
      <PlanMapLayoverLines own={own} open={(id) => router.push(layoverRoute(id) as never)} drawn={false} />{filtered.map((item) => {
        const Kind = CAT_STYLE[item.category]?.icon ?? MapPin;
        return (
          <Pressable accessibilityRole="button" accessibilityLabel={[item.title, CAT_STYLE[item.category]?.label, item.locationName].filter(Boolean).join(', ')} key={item.id} style={({ pressed }) => [s.card, pressed && s.pressed]} onPress={() => onItemPress(item)}>
            <Kind size={24} strokeWidth={2.1} color={brand.ink} />
            <View style={s.cardText}>
              <Text style={s.cardTitle} numberOfLines={2}>{item.title}</Text>
              {item.locationName && (
                <Text style={s.cardLoc} numberOfLines={2}>{item.locationName}</Text>
              )}
            </View>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

const s = StyleSheet.create({
  list:      { paddingHorizontal: SIDE, paddingBottom: 24 },
  empty:     { paddingHorizontal: SIDE, paddingVertical: 36, gap: 4 },
  emptyTitle:{ ...voice.section, color: brand.ink },
  emptyBody: { ...tripCard.body, color: brand.secondary },
  banner:    { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 18, marginBottom: 10, borderRadius: corner.tile, backgroundColor: brand.soft },
  bannerText:{ ...tripCard.body, flex: 1 },
  card:      { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 64, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: brand.line },
  pressed:   { opacity: 0.7 },
  cardText:  { flex: 1 },
  cardTitle: tripCard.title,
  cardLoc:   tripCard.detail,
});
