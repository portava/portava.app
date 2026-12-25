import React, { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { CalendarDays, UsersRound } from 'lucide-react-native'; import { ChevronLeft, ChevronRight } from '../../../src/components/icons/directional';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getPlaceDay, getPlaceDayFeed } from '../../../src/services/places.ts';
import type { PlaceDay, PlaceDayFeedItem } from '../../../src/types/placeLiving.ts';
import { ContentMedia } from '../../../src/components/ui/ContentMedia.tsx';
import { color, radius, space, type as t, typography } from '../../../src/theme/tokens.ts';
import { useFeatureFlags } from '../../../src/context/FeatureFlagsContext.tsx';
import { createPlaceDayRecap } from '../../../src/services/placeRecaps.ts'; import { formatISODay } from '../../../src/lib/dateTime/formatters.ts'; import { formatTime, tr } from '../../../src/i18n/index.ts';

function shiftDate(value: string, days: number): string {
  const date = new Date(`${value}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export default function PlaceDayScreen() {
  'use no memo'; const { id, date: initialDate } = useLocalSearchParams<{ id: string; date?: string }>();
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
  const activeDate = day?.localDate ?? selectedDate ?? new Date().toISOString().slice(0, 10);

  return (
    <SafeAreaView style={styles.safe} edges={['bottom']}>
      <Stack.Screen options={{ title: day?.placeName ?? tr('discovery.placeDay'), headerShown: true }} />
      <View style={styles.dateBar}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('discovery.previousDay')} testID="place-day-previous" disabled={!navigation.previousDate} onPress={() => navigation.previousDate && setSelectedDate(navigation.previousDate)}><ChevronLeft color={navigation.previousDate ? color.deep : color.haze} /></Pressable>
        <View style={styles.dateTitle}><CalendarDays size={16} color={color.deep} /><Text style={styles.dateText}>{formatISODay(activeDate, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</Text></View>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('discovery.nextDay')} testID="place-day-next" disabled={!navigation.nextDate} onPress={() => navigation.nextDate && setSelectedDate(navigation.nextDate)}><ChevronRight color={navigation.nextDate ? color.deep : color.haze} /></Pressable>
      </View>
      {day === undefined ? <View style={styles.center}><ActivityIndicator color={color.signal} /></View> : loadError === 'day' ? (
        <View style={styles.center} testID="place-day-error"><Text style={styles.emptyTitle}>{tr('discovery.couldntLoadThisDay')}</Text><Text style={styles.emptyBody}>{tr('common.checkConnectionTryAgain')}</Text><Pressable onPress={() => void load()} accessibilityRole="button" hitSlop={8}><Text style={styles.retry}>{tr('common.tryAgain')}</Text></Pressable></View>
      ) : !day ? (
        <View style={styles.center}><Text style={styles.emptyTitle}>{tr('discovery.noPlaceDayYet')}</Text><Text style={styles.emptyBody}>{tr('discovery.theresNoEligibleActivityLocalDate')}</Text></View>
      ) : (
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
          <Text style={styles.status}>{day.status === 'active' ? tr('discovery.happeningToday') : day.status === 'closing' ? tr('discovery.dayIsClosing') : tr('discovery.archivedDay')}</Text>
          {recapsEnabled && day.status !== 'active' ? <Pressable testID="create-place-recap" style={styles.recap} onPress={async () => { const result = await createPlaceDayRecap(day.id); if (result?.recap?.id) router.push(`/recaps/${result.recap.id}` as any); else Alert.alert(tr('discovery.recapNotCreated'), tr('discovery.theTravelRecapCouldNotMadeRight')); }}><Text style={styles.recapText}>{tr('discovery.createTravelRecap')}</Text></Pressable> : null}
           {momentsEnabled ? <Pressable testID="open-shared-moments" style={styles.moments} onPress={() => router.push({ pathname: '/place/[id]/moments', params: { id: placeId, placeDayId: day.id } } as any)}><UsersRound size={16} color={color.deep} /><Text style={styles.momentsText}>{tr('discovery.sharedMoments')}</Text></Pressable> : null}
          {loadError === 'feed' ? <View style={styles.empty} testID="place-day-feed-error"><Text style={styles.emptyTitle}>{tr('discovery.couldntLoadWhatShared')}</Text><Pressable onPress={() => void load()} accessibilityRole="button" hitSlop={8}><Text style={styles.retry}>{tr('common.tryAgain')}</Text></Pressable></View> : items.length === 0 ? <View style={styles.empty}><Text style={styles.emptyTitle}>{tr('discovery.nothingSharedHereYet')}</Text><Text style={styles.emptyBody}>{tr('discovery.postsAppearHereOnlyWhenTheyreAlready')}</Text></View> : items.map((item) => <DayPost key={item.id} item={item} timezone={day.timezone} />)}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

function DayPost({ item, timezone }: { item: PlaceDayFeedItem; timezone: string }) {
  return <View style={styles.card}>
    <ContentMedia uri={item.mediaUrl} thumbnailUri={item.thumbnailUrl} mediaType={item.mediaType} style={styles.image} alt={item.caption ?? tr('discovery.placeDayPhoto')} />
    {item.caption ? <Text style={styles.caption}>{item.caption}</Text> : <Text style={styles.muted}>{tr('discovery.sharedAMoment')}</Text>}
    <Text style={styles.muted}>{formatTime(item.createdAt, { timeZone: timezone, hour: 'numeric', minute: '2-digit' })}</Text>
  </View>;
}

const styles = StyleSheet.create({
  retry: { ...t.bodyStrong, color: color.signal, marginTop: space.sm },
  safe: { flex: 1, backgroundColor: color.paper },
  dateBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: space.md, borderBottomWidth: 1, borderBottomColor: color.haze },
  dateTitle: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  dateText: { ...t.bodyStrong, color: color.deep },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: space.xl },
  content: { padding: space.lg, gap: space.md },
  status: { ...typography.label, color: color.deep, textAlign: 'center' },
  recap: { backgroundColor: color.signal, borderRadius: radius.md, padding: space.md, alignItems: 'center' },
  recapText: { ...t.bodyStrong, color: color.paper },
  moments: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: space.sm, borderWidth: 1, borderColor: color.haze, borderRadius: radius.pill, paddingVertical: space.sm },
  momentsText: { ...t.bodyStrong, color: color.deep, flexShrink: 1 },
  empty: { padding: space.xl, alignItems: 'center' },
  emptyTitle: { ...t.bodyStrong, color: color.ink, textAlign: 'center' },
  emptyBody: { ...typography.body, color: color.mute, textAlign: 'center', marginTop: space.sm },
  card: { backgroundColor: color.paperRaised, borderRadius: radius.md, padding: space.md, gap: space.sm, borderWidth: 1, borderColor: color.haze },
  image: { width: '100%', height: 220, borderRadius: radius.sm },
  caption: { ...typography.body, color: color.ink },
  muted: { ...typography.caption, color: color.mute },
});