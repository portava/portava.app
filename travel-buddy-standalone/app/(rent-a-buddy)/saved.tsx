import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  View, Text, FlatList, Pressable, StyleSheet, Alert,
  RefreshControl,
} from 'react-native';
import { router } from 'expo-router';
import { useReadAfterLeaving } from '../../src/hooks/useRefreshOnReturn.ts';
import { Calendar, Trash2, Star, MessageSquarePlus } from 'lucide-react-native'; import { ArrowLeft } from '../../src/components/icons/directional';
import { color, space, radius, type as t, shadow, layout, avatar } from '../../src/theme/tokens';
import {
  TravelEmptyState, TravelErrorState, TravelLoadingState,
} from '../../src/components/primitives';
import { Stamp } from '../../src/components/ui';
import { buddyServiceName } from '../../src/lib/buddyServices.ts';
import {
  getMySavedBuddies, unsaveBuddy, type BuddyProfile,
} from '../../src/services/rentABuddy';
import { isTemporaryFailure } from '../../src/lib/refreshFailure';
import { StaleNote } from '../../src/components/rentabuddy/StaleNote';
import { bookingErrorCopy, changeNotice, noReply } from '../../src/services/rentABuddyBookingErrors';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { dollarsText } from '../../src/lib/currencyDigits.ts'; import { formatDecimal, placeWithCountry, tr } from '../../src/i18n/index.ts'; import { letterOf } from '../../src/lib/signNames.ts';

function SavedBuddyRow({ buddy, onBook, onCustom, onViewHistory, onRemove }: {
  buddy: BuddyProfile;
  onBook: () => void;
  onCustom: () => void;
  onViewHistory: () => void;
  onRemove: () => void;
}) {
  return (
    <View style={styles.card}>
      <Pressable
        style={styles.cardMain}
        onPress={() => router.push(`/(rent-a-buddy)/buddy/${buddy.id}` as any)}
      >
        <View style={styles.avatarWrap}>
          <Text style={styles.avatarInitial}>{letterOf(buddy.displayName ?? '?')}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.name}>{buddy.displayName ?? tr('buddy.localBuddy')}</Text>
          <Text style={styles.city}>{placeWithCountry(buddy.city, buddy.country)}</Text>
          <View style={styles.tagsRow}>
            {buddy.categories.slice(0, 2).map(cat => (
              <Stamp key={cat} label={buddyServiceName(cat)} tone="deep" rotate={0} />
            ))}
          </View>
          <View style={styles.ratingRow}>
            <Star size={11} color={color.warn} fill={color.warn} />
            <Text style={styles.rating}>
              {buddy.averageRating != null ? formatDecimal(buddy.averageRating.toFixed(1)) : '—'}
            </Text>
            {buddy.reviewCount > 0 && (
              <Text style={styles.ratingCount}>{tr('buddy.reviews', { count: buddy.reviewCount })}</Text>
            )}
            {buddy.hourlyRateUsd != null && (
              <Text style={styles.price}>{'· '}{tr('buddy.fromHr', { usd: dollarsText(buddy.hourlyRateUsd) })}</Text>
            )}
          </View>
        </View>
      </Pressable>

      <View style={styles.cardActions}>
        <Pressable
          style={({ pressed }) => [styles.actionBtn, styles.actionBtnPrimary, pressed && { opacity: layout.pressedOpacity }]}
          onPress={onBook}
        >
          <Text style={styles.actionBtnTextPrimary}>{tr('buddy.bookAgain')}</Text>
        </Pressable>
        <Pressable
          style={({ pressed }) => [styles.actionBtn, pressed && { opacity: layout.pressedOpacity }]}
          onPress={onCustom}
        >
          <MessageSquarePlus size={13} color={color.deep} />
          <Text style={[styles.actionBtnText, { color: color.deep }]}>{tr('buddy.custom')}</Text>
        </Pressable>
        <Pressable
          style={({ pressed }) => [styles.actionBtn, pressed && { opacity: layout.pressedOpacity }]}
          onPress={onViewHistory}
        >
          <Calendar size={13} color={color.ink} />
          <Text style={styles.actionBtnText}>{tr('buddy.history')}</Text>
        </Pressable>
        <Pressable
          style={({ pressed }) => [styles.actionBtn, { borderEndWidth: 0 }, pressed && { opacity: layout.pressedOpacity }]}
          onPress={onRemove}
        >
          <Trash2 size={13} color={color.signal} />
          <Text style={[styles.actionBtnText, { color: color.signal }]}>{tr('common.remove')}</Text>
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
    if (!res.ok) { setError(bookingErrorCopy(res.error, tr('common.pleaseTryAgain'))); return; }
    loaded.current = true;
    setSaved(res.data.saved);
  }, []);

  useEffect(() => { load(); }, [load]);
  useReadAfterLeaving(useCallback(() => { void load(true); }, [load]));

  const handleRemove = (buddy: BuddyProfile) => {
    Alert.alert(
      tr('buddy.removeSavedBuddy'),
      buddy.displayName ? tr('buddy.removeFromSavedList', { displayName: buddy.displayName }) : tr('buddy.removeThisBuddyFromSavedList'),
      [
        { text: tr('common.cancel'), style: 'cancel' },
        {
          text: tr('common.remove'), style: 'destructive',
          onPress: async () => {
            const res = await unsaveBuddy(buddy.id);
            if (res.ok) setSaved(prev => prev.filter(b => b.id !== buddy.id));
            else { Alert.alert(...changeNotice(res, tr('buddy.couldNotRemove'), tr('common.pleaseTryAgain'))); if (noReply(res)) void load(true); }
          },
        },
      ]
    );
  };

  return (
    <View style={styles.page}>
      <View style={[styles.header, { paddingTop: insets.top + space.sm }]}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} style={styles.backBtn} onPress={() => router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/' as any)}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <Text style={styles.headerTitle}>{tr('buddy.savedBuddies')}</Text>
        {saved.length > 0 && <Text style={styles.headerCount}>{saved.length}</Text>}
      </View>
      <StaleNote show={stale} onRetry={() => { void load(true); }} />

      {loading ? (
        <TravelLoadingState label={tr('buddy.loadingSavedBuddies')} />
      ) : error ? (
        <TravelErrorState title={tr('buddy.couldntLoadSavedBuddies')} sub={error} onRetry={() => load()} />
      ) : (
        <FlatList
          data={saved}
          keyExtractor={b => b.id}
          contentContainerStyle={{ padding: space.lg, paddingBottom: 40 + insets.bottom, gap: space.md }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => { setRefreshing(true); load(true); }}
              tintColor={color.signal}
            />
          }
          ListEmptyComponent={
            <TravelEmptyState
              title={tr('buddy.noSavedBuddiesYet')}
              sub={tr('buddy.afterGreatMeetupSaveBuddyBookAgain')}
              action={tr('buddy.findABuddy')}
              onAction={() => router.push('/(rent-a-buddy)/search' as any)}
            />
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
  page: { flex: 1, backgroundColor: color.paper },
  header: {
    flexDirection: 'row', alignItems: 'center', gap: space.md,
    paddingHorizontal: space.lg, paddingBottom: space.md,
    backgroundColor: color.paper, borderBottomWidth: 1, borderBottomColor: color.haze,
  },
  backBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  headerTitle: { ...t.heading, color: color.ink, flex: 1 },
  headerCount: { ...t.stamp, color: color.mute, fontFamily: 'Courier' },
  card: {
    backgroundColor: color.paperRaised, borderRadius: radius.md,
    borderWidth: 1, borderColor: color.haze, ...shadow.card, overflow: 'hidden',
  },
  cardMain: { flexDirection: 'row', gap: space.md, padding: space.lg },
  avatarWrap: {
    width: avatar.s56, height: avatar.s56, borderRadius: avatar.s56 / 2,
    backgroundColor: color.deep, alignItems: 'center', justifyContent: 'center',
  },
  avatarInitial: { fontSize: 22, fontWeight: '700', color: color.onInk },
  name: { ...t.bodyStrong, color: color.ink },
  city: { ...t.small, color: color.mute, marginTop: 2 },
  tagsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: space.xs, marginTop: space.xs },
  ratingRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: space.xs },
  rating: { ...t.small, fontWeight: '700', color: color.ink },
  ratingCount: { ...t.small, color: color.mute, flexShrink: 1 },
  price: { ...t.small, color: color.mute, flexShrink: 1 },
  cardActions: {
    flexDirection: 'row', borderTopWidth: 1, borderTopColor: color.haze,
  },
  actionBtn: {
    flex: 1, paddingHorizontal: space.xs, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 5, paddingVertical: space.md,
    borderEndWidth: 1, borderEndColor: color.haze,
  },
  actionBtnPrimary: { backgroundColor: color.signal },
  actionBtnText: { ...t.small, fontWeight: '700', color: color.ink, flexShrink: 1 },
  actionBtnTextPrimary: { ...t.small, fontWeight: '800', color: color.onInk },
});
