import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { ChevronLeft, ChevronRight, CalendarDays, Camera, UsersRound, WifiOff, type LucideIcon } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { getPlaceDay, getPlaceDayFeed } from '../../../src/services/places.ts';
import type { PlaceDay, PlaceDayFeedItem } from '../../../src/types/placeLiving.ts';
import { ContentMedia } from '../../../src/components/ui/ContentMedia.tsx';
import { AppHeader } from '../../../src/components/ui/AppHeader.tsx'; import { EmptyState } from '../../../src/components/ui/EmptyState.tsx'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { PillButton, TicketCard } from '../../../src/components/place/PhotoPage.tsx'; import { ShimmerBox } from '../../../src/components/ui/ShimmerBox.tsx';
import { brand, corner, displayText } from '../../../src/theme/brand.ts'; import { aspect, avatar } from '../../../src/theme/tokens.ts';
import { useWordGrowth } from '../../../src/theme/textRoom.ts';
import { useFeatureFlags } from '../../../src/context/FeatureFlagsContext.tsx';
import { createPlaceDayRecap } from '../../../src/services/placeRecaps.ts'; import { formatISODay } from '../../../src/lib/dateTime/formatters.ts';

function shiftDate(value: string, days: number): string {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export default function PlaceDayScreen() {
  'use no memo'; const growth = useWordGrowth(), { id, date: initialDate } = useLocalSearchParams<{ id: string; date?: string }>();
  const placeId = Array.isArray(id) ? id[0] : id;
  const [day, setDay] = useState<PlaceDay | null | undefined>(undefined);
  const [items, setItems] = useState<PlaceDayFeedItem[]>([]);
  // getPlaceDay / getPlaceDayFeed answer null for a failed read. That used to
  // read as "No Place Day yet" and "Nothing shared here yet".
  const [loadError, setLoadError] = useState<'day' | 'feed' | null>(null);
  const [selectedDate, setSelectedDate] = useState(Array.isArray(initialDate) ? initialDate[0] : initialDate);
  const [navigation, setNavigation] = useState<{ previousDate: string | null; nextDate: string | null }>({ previousDate: null, nextDate: null });
  const { isLivePlacesEnabled } = useFeatureFlags();
  const momentsEnabled = isLivePlacesEnabled('shared_moments_enabled');
  const recapsEnabled = isLivePlacesEnabled('place_recaps_enabled');

  const load = useCallback(async () => {
    if (!placeId) return;
    setDay(undefined);
    setLoadError(null);
    const lookup = await getPlaceDay(placeId, selectedDate);
    if (!lookup) { setLoadError('day'); setItems([]); setDay(null); return; }
    setDay(lookup.day ?? null);
    setNavigation(lookup.navigation ?? { previousDate: null, nextDate: null });
    if (lookup.day) {
      const feed = await getPlaceDayFeed(placeId, lookup.day.localDate);
      if (!feed) setLoadError('feed');
      setItems(feed?.items ?? []);
    } else setItems([]);
  }, [placeId, selectedDate]);

  useEffect(() => { void load(); }, [load]);
  // Which day it is stands large; whether it is over stands under it.
  const activeDate = day?.localDate ?? selectedDate ?? new Date().toISOString().slice(0, 10);

  const { bottom } = useSafeAreaInsets();
  const step = (label: string, testID: string, date: string | null, Icon: LucideIcon) => (
    <Pressable hitSlop={6} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: !date }} testID={testID} disabled={!date} onPress={() => date && setSelectedDate(date)}
      style={({ pressed }) => [styles.step, !date && styles.stepOff, pressed && styles.pressed]}>
      <Icon size={22} strokeWidth={2.4} color={brand.ink} />
    </Pressable>
  );

  const dayName = formatISODay(activeDate, undefined, { weekday: 'long', month: 'long', day: 'numeric' });
  return (
    <View style={styles.page}>
      <Stack.Screen options={{ title: day?.placeName ?? 'Place Day', headerShown: false }} />
      <AppHeader variant="detail" quiet title={day?.placeName ?? 'Place Day'} onBack={() => returnToPreviousScreen('/(tabs)/discovery')} />
      <View style={[styles.column, styles.dateBar]}>
        <View style={styles.flex}>
          <Text accessibilityRole="header" style={styles.date} maxFontSizeMultiplier={growth(dayName, 33, 156)}>{dayName}</Text>
          <Text style={styles.status}>{[day ? day.status === 'active' ? 'Happening today' : day.status === 'closing' ? 'Day is closing' : 'Archived day' : null, activeDate.slice(0, 4)].filter(Boolean).join(' · ')}</Text>
        </View>
        {step('Previous day', 'place-day-previous', navigation.previousDate, ChevronLeft)}
        {step('Next day', 'place-day-next', navigation.nextDate, ChevronRight)}
      </View>
      {day === undefined ? <DayLoading /> : loadError === 'day' ? (
        <View style={styles.middle} testID="place-day-error"><EmptyState icon={WifiOff} title="Couldn’t load this day" description="Check your connection and try again." primaryAction={{ label: 'Try again', onPress: () => void load() }} /></View>
      ) : !day ? (
        <View style={styles.middle}><EmptyState icon={CalendarDays} title="No Place Day yet" description="There’s no eligible activity for this local date." /></View>
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.column, styles.content, { paddingBottom: bottom + 40 }]}>
          {recapsEnabled && day.status !== 'active' ? <PillButton testID="create-place-recap" tone="main" label="Create travel recap" onPress={async () => { const result = await createPlaceDayRecap(day.id); if (result?.recap?.id) router.push(`/recaps/${result.recap.id}` as any); else Alert.alert('Recap not created', 'The travel recap could not be made right now. Try again.'); }} /> : null}
          {momentsEnabled ? <TicketCard testID="open-shared-moments" icon={UsersRound} title="Shared Moments" onPress={() => router.push({ pathname: '/place/[id]/moments', params: { id: placeId, placeDayId: day.id } } as any)} /> : null}
          {loadError === 'feed' ? <View testID="place-day-feed-error"><EmptyState icon={WifiOff} title="Couldn’t load what was shared" primaryAction={{ label: 'Try again', onPress: () => void load() }} /></View>
            : items.length === 0 ? <EmptyState icon={Camera} title="Nothing shared here yet" description="Posts appear here only when they’re already visible to you." />
            : items.map((item) => <DayPost key={item.id} item={item} timezone={day.timezone} />)}
        </ScrollView>
      )}
    </View>
  );
}

function DayPost({ item, timezone }: { item: PlaceDayFeedItem; timezone: string }) {
  return <View style={styles.post}>
    <ContentMedia uri={item.mediaUrl} thumbnailUri={item.thumbnailUrl} mediaType={item.mediaType} style={styles.image} alt={item.caption ?? 'Place Day photo'} />
    <View style={styles.words}>
      <Text style={[styles.caption, !item.caption && styles.quiet]}>{item.caption || 'Shared a moment'}</Text>
      <Text style={styles.time}>{new Intl.DateTimeFormat(undefined, { timeZone: timezone, hour: 'numeric', minute: '2-digit' }).format(new Date(item.createdAt))}</Text>
    </View>
  </View>;
}

const DayLoading = () => (
  <View style={[styles.column, styles.content]} accessible accessibilityRole="progressbar" accessibilityLabel="Loading">
    <ShimmerBox width="100%" height={88} borderRadius={corner.card} /><ShimmerBox width="100%" height={360} borderRadius={corner.card} />
  </View>
);

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  flex: { flex: 1, minWidth: 0 },
  column: { width: '100%', maxWidth: 720, alignSelf: 'center', paddingHorizontal: 20 },
  dateBar: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingTop: 6, paddingBottom: 18 },
  date: { ...displayText(33), lineHeight: 36, color: brand.ink },
  status: { fontSize: 16, lineHeight: 22, fontWeight: '600', letterSpacing: -0.25, color: brand.secondary, marginTop: 4 },
  step: { width: avatar.s48, height: avatar.s48, borderRadius: avatar.s48 / 2, backgroundColor: brand.soft, alignItems: 'center', justifyContent: 'center' },
  stepOff: { opacity: 0.4 },
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  middle: { flex: 1, justifyContent: 'center', paddingBottom: 48 },
  content: { gap: 24 },
  post: { gap: 12 },
  image: { width: '100%', aspectRatio: aspect.portrait, maxHeight: 560, borderRadius: corner.card, overflow: 'hidden' },
  words: { flexDirection: 'row', alignItems: 'flex-start', gap: 14 },
  caption: { flex: 1, fontSize: 18, lineHeight: 25, fontWeight: '700', letterSpacing: -0.4, color: brand.ink },
  quiet: { fontWeight: '500', color: brand.secondary },
  time: { fontSize: 15, lineHeight: 25, color: brand.secondary, fontVariant: ['tabular-nums'] },
});
