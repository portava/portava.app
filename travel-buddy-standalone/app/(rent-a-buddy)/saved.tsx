import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, FlatList, Pressable, StyleSheet, Alert,
  RefreshControl,
} from 'react-native';
import { router } from 'expo-router';
import { useReadAfterLeaving } from '../../src/hooks/useRefreshOnReturn.ts';
import { Bookmark, Star } from 'lucide-react-native';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { EmptyState } from '../../src/components/ui/EmptyState.tsx';
import { ErrorState } from '../../src/components/ui/ErrorState.tsx';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx';
import { PhotoShade } from '../../src/components/events/PhotoShade.tsx';
import { WordShade } from '../../src/components/rentBuddy/BuddyCover.tsx';
import { BuddyPortrait, groundOf, nameOf, priceOf, ratingOf, spokenFacts } from '../../src/components/rentBuddy/BuddyPortrait.tsx';
import { Big, PAD, column } from '../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader';
import { buddyServiceName } from '../../src/lib/buddyServices.ts';
import {
  getMySavedBuddies, unsaveBuddy, type BuddyProfile,
} from '../../src/services/rentABuddy';
import { isTemporaryFailure } from '../../src/lib/refreshFailure';
import { StaleNote } from '../../src/components/rentabuddy/StaleNote';
import { bookingErrorCopy, changeNotice, noReply } from '../../src/services/rentABuddyBookingErrors';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

function SavedBuddyRow({ buddy, onBook, onCustom, onViewHistory, onRemove }: {
  buddy: BuddyProfile;
  onBook: () => void;
  onCustom: () => void;
  onViewHistory: () => void;
  onRemove: () => void;
}) {
  const name = nameOf(buddy), rating = ratingOf(buddy), place = [buddy.city, buddy.country].filter(Boolean).join(', ');
  const services = buddy.categories.slice(0, 2).map(buddyServiceName).join(', ');
  const words = buddy.coverPhotoUrl ? brand.paper : groundOf(buddy.id).words;
  const [foot, setFoot] = useState(122); // how tall the words are: the letter without a photograph stands above them
  return (
    <View style={styles.card}>
      <Pressable accessibilityRole="button" accessibilityLabel={spokenFacts(buddy, false, place, services)}
        style={({ pressed }) => [styles.photo, pressed && styles.pressed]}
        onPress={() => router.push(`/(rent-a-buddy)/buddy/${buddy.id}` as any)}
      >
        <BuddyPortrait buddy={buddy} letter={Math.max(56, Math.min(150, Math.round((292 - foot) / 1.08)))} below={foot} />
        {buddy.coverPhotoUrl ? <PhotoShade shade="foot" /> : null}
        <View style={styles.words} onLayout={(e) => { if (e.nativeEvent.layout.height > 0) setFoot(Math.round(e.nativeEvent.layout.height)); }}>
          {/* The shade of the photograph follows its height, this one follows the words, however tall they grow. */}
          {buddy.coverPhotoUrl ? <WordShade /> : null}
          <Big most={34} inset={2 * PAD + 36} style={{ color: words }}>{name}</Big>
          <Text style={[styles.place, { color: words }]}>{[place, services].filter(Boolean).join(' · ')}</Text>
          <View style={styles.facts}>
            {rating ? (
              <View style={styles.rating}>
                <Star size={17} color={words} fill={words} />
                <Text style={[styles.fact, { color: words }]}>{rating.stars}</Text>
                {rating.count > 0 && <Text style={[styles.fact, { color: words }]}>({rating.count} {rating.count === 1 ? 'review' : 'reviews'})</Text>}
              </View>
            ) : <Text style={[styles.fact, { color: words }]}>No reviews yet</Text>}
            <Text style={[styles.fact, { color: words }]}>{priceOf(buddy)}</Text>
          </View>
        </View>
      </Pressable>

      <View style={styles.actions}>
        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.action, styles.book, pressed && styles.pressed]} onPress={onBook}>
          <Text style={[styles.actionText, styles.bookText]}>Book again</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.action, pressed && styles.pressed]} onPress={onCustom}>
          <Text style={styles.actionText}>Custom</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.action, pressed && styles.pressed]} onPress={onViewHistory}>
          <Text style={styles.actionText}>History</Text>
        </Pressable>
        <Pressable accessibilityRole="button" style={({ pressed }) => [styles.action, pressed && styles.pressed]} onPress={onRemove}>
          <Text style={[styles.actionText, { color: brand.strong }]}>Remove</Text>
        </Pressable>
      </View>
    </View>
  );
}

export default function RentABuddySaved() {
  const insets = useSafeAreaInsets();
  const [saved, setSaved] = useState<BuddyProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const loaded = useRef(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (isRefresh = false) => {
    if (!isRefresh) setLoading(true);
    setError(null);
    const res = await getMySavedBuddies();
    setLoading(false);
    setRefreshing(false);
    const kept = loaded.current && isTemporaryFailure(res);
    setStale(kept);
    if (kept) return;
    if (!res.ok) { setError(bookingErrorCopy(res.error, 'Please try again.')); return; }
    loaded.current = true;
    setSaved(res.data.saved);
  }, []);

  useEffect(() => { load(); }, [load]);
  useReadAfterLeaving(useCallback(() => { void load(true); }, [load]));

  const handleRemove = (buddy: BuddyProfile) => {
    Alert.alert(
      'Remove saved Buddy?',
      `Remove ${buddy.displayName ?? 'this Buddy'} from your saved list?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove', style: 'destructive',
          onPress: async () => {
            const res = await unsaveBuddy(buddy.id);
            if (res.ok) setSaved(prev => prev.filter(b => b.id !== buddy.id));
            else { Alert.alert(...changeNotice(res, 'Could not remove', 'Please try again.')); if (noReply(res)) void load(true); }
          },
        },
      ]
    );
  };

  return (
    <View style={styles.page}>
      <BuddyPageHeader inColumn title="Saved Buddies" onBack={() => router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/' as any)} />
      <StaleNote show={stale} onRetry={() => { void load(true); }} />

      {loading ? (
        <View accessible accessibilityLabel="Loading saved Buddies" accessibilityState={{ busy: true }} style={[column, styles.loading]}>
          <ShimmerBox width="100%" height={300} borderRadius={corner.card} />
          <ShimmerBox width="100%" height={300} borderRadius={corner.card} />
        </View>
      ) : error ? (
        <ErrorState message={`Couldn't load saved Buddies. ${error}`} onRetry={() => load()} />
      ) : (
        <FlatList
          data={saved}
          keyExtractor={b => b.id}
          contentContainerStyle={[column, styles.list, { paddingBottom: 40 + insets.bottom }]}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { setRefreshing(true); load(true); }}
              tintColor={brand.orange}
            />
          }
          ListHeaderComponent={saved.length > 0 ? <Text style={styles.count}>{saved.length === 1 ? '1 Buddy' : `${saved.length} Buddies`} to book again</Text> : null}
          ListEmptyComponent={
            <View style={styles.empty}><EmptyState
              icon={Bookmark}
              title="No saved Buddies yet"
              description="After a great meetup, save a Buddy to book again quickly. Your saved Buddies appear here."
              primaryAction={{ label: 'Find a Buddy', onPress: () => router.push('/(rent-a-buddy)/search' as any) }}
            /></View>
          }
          renderItem={({ item }) => (
            <SavedBuddyRow
              buddy={item}
              onBook={() => router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: item.id } })}
              onCustom={() => router.push({ pathname: '/(rent-a-buddy)/checkout' as any, params: { buddyId: item.id } })}
              onViewHistory={() => router.push(`/(rent-a-buddy)/buddy/${item.id}` as any)}
              onRemove={() => handleRemove(item)}
            />
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  pressed: { transform: [{ scale: 0.98 }], opacity: 0.88 },
  loading: { padding: PAD, gap: 28 },
  list: { paddingHorizontal: PAD, paddingTop: 8, gap: 30 },
  count: { ...voice.card, color: brand.ink, marginBottom: -14 },
  card: { gap: 10 },
  empty: { marginHorizontal: -24 },
  photo: { minHeight: 300, borderRadius: corner.card, overflow: 'hidden', justifyContent: 'flex-end', backgroundColor: brand.soft },
  words: { padding: 18, gap: 3 },
  place: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3 },
  facts: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14, rowGap: 2, marginTop: 3 },
  rating: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  fact: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3, fontVariant: ['tabular-nums'] },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  action: { flexGrow: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 24, paddingHorizontal: 18, paddingVertical: 10, backgroundColor: brand.soft },
  book: { flexBasis: '100%', minHeight: 54, borderRadius: 27, backgroundColor: brand.ink },
  actionText: { ...voice.button, color: brand.ink },
  bookText: { color: brand.paper },
});
