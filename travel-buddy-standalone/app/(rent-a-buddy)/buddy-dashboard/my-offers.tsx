/**
 * Buddy — My offers (testing mode, lane tm-rab, WP-01 / PLAT-F50).
 *
 * A buddy could send offers on travellers' requests but never see them again
 * or take one back: getMyOffers and withdrawOffer had no caller. This lists the
 * buddy's own offers (GET /rent-a-buddy/me/offers, newest 50) and lets them
 * withdraw a PENDING one. The server withdraws compare-and-set on `pending`, so
 * an offer the traveller has already accepted (a booking exists) answers 409
 * and is not withdrawn; the screen says so and reloads. It also re-reads on
 * return, because the traveller answers from another device.
 *
 * States: loading · error with retry · a gate refusal as its own state · a
 * true empty.
 */
import React, { useCallback, useRef, useState } from 'react';
import { View, Text, FlatList, StyleSheet, Alert, RefreshControl } from 'react-native';
import { router } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowRight, Send, Undo2 } from 'lucide-react-native';
import { brand, corner } from '../../../src/theme/brand.ts';
import { TravelErrorState } from '../../../src/components/primitives';
import { EmptyState } from '../../../src/components/ui/EmptyState.tsx';
import { TicketTear } from '../../../src/components/ui/Ticket.tsx';
import { SettingsButton } from '../../../src/components/settings/SettingsUI.tsx';
import { Big, Words, column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { WorkLoading } from '../../../src/components/buddyWork/WorkKit.tsx';
import { getMyOffers, withdrawOffer, bookingErrorCopy, type BuddyOffer } from '../../../src/services/rentABuddy';
import { describeGateRefusal, type GateRefusal } from '../../../src/services/rentABuddyGates';
import { RabGateRefusalState } from '../../../src/components/rentabuddy/RabGateRefusalState';
import { deadlinePassed, useDeadlineClock } from '../../../src/hooks/useDeadlineClock';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import { changeNotice } from '../../../src/services/rentABuddyBookingErrors';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../../src/hooks/usePrivateSurfaceKey';

const OFFER_STATUS_LABEL: Record<string, string> = {
  pending: 'Waiting for the traveler',
  accepted: 'Accepted',
  declined: 'Declined',
  expired: 'Expired',
  withdrawn: 'Withdrawn',
};

function when(iso: string | null): string {
  if (!iso) return 'Time to be agreed';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export default function MyOffers() {
  return <BuddyOffers key={usePrivateSurfaceKey()} />;
}

function BuddyOffers() {
  const insets = useSafeAreaInsets();
  const [offers, setOffers] = useState<BuddyOffer[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gate, setGate] = useState<GateRefusal | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const lock = useRef(false);
  const reads = useRef(0); // the newest read wins
  const visits = useRef(0);
  const loaded = useRef(false);
  const [stale, setStale] = useState(false);
  const now = useDeadlineClock(offers.map((offer) => offer.expiresAt));

  const load = useCallback(async (silent = false) => {
    const read = ++reads.current;
    if (!silent) setLoading(true);
    const res = await getMyOffers();
    if (read !== reads.current) return;
    setLoading(false); setRefreshing(false);
    setError(null); setGate(null);
    setStale(false);
    if (res.ok) { loaded.current = true; setOffers(res.data.offers ?? []); return; }
    const g = describeGateRefusal(res.error, res.gate);
    if (g) { setGate(g); return; }
    if (loaded.current && isTemporaryFailure(res)) { setStale(true); return; }
    setError(bookingErrorCopy(res.error, 'Please try again.'));
  }, []);

  usePrivateFocusEffect(useCallback(() => {
    void load(loaded.current);
    return () => { reads.current++; visits.current++; };
  }, [load]));

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    void load(true);
  }, [load]);

  const doWithdraw = useCallback(async (offer: BuddyOffer) => {
    if (lock.current) return;
    lock.current = true;
    setActing(offer.id);
    const visit = visits.current;
    try {
      const res = await withdrawOffer(offer.id);
      if (visit !== visits.current) return; // left meanwhile: coming back re-reads the result
      if (res.ok) {
        Alert.alert('Offer withdrawn', 'The traveler can no longer accept it.');
        await load(true);
        return;
      }
      const g = describeGateRefusal(res.error, res.gate);
      if (g) { setGate(g); return; }
      if (res.error === 'invalid_transition') {
        Alert.alert('Offer already settled', 'This offer was already answered or has expired, so it can no longer be withdrawn.');
        await load(true);
        return;
      }
      Alert.alert(...changeNotice(res, "Couldn't withdraw", 'Please try again.'));
      await load(true); // the withdrawal may have been recorded and only its reply lost
    } finally {
      lock.current = false;
      setActing(null);
    }
  }, [load]);

  const header = <BuddyPageHeader inColumn title="My offers" onBack={() => (router.canGoBack() ? router.back() : router.push('/(rent-a-buddy)/buddy-dashboard' as any))} />;

  let body: React.ReactNode;
  if (loading) body = <WorkLoading label="Loading your offers…" tall={230} rows={2} />;
  else if (gate) body = <RabGateRefusalState refusal={gate} onRetry={() => { void load(); }} testID="offers-gate" />;
  else if (error) body = <TravelErrorState title="Couldn't load your offers" sub={error} onRetry={() => { void load(); }} />;
  else {
    body = (
      <FlatList
        data={offers.map((o) => (o.status === 'pending' && deadlinePassed(o.expiresAt, now) ? { ...o, status: 'expired' as const } : o))}
        keyExtractor={(o) => o.id}
        contentContainerStyle={[column, s.list, { paddingBottom: insets.bottom + 40 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={brand.orange} />}
        ListEmptyComponent={
          <EmptyState
            icon={Send}
            title="No offers yet"
            description="Offers you send on travelers' requests appear here."
            primaryAction={{ label: 'See open requests', onPress: () => router.push('/(rent-a-buddy)/buddy-dashboard/requests-inbox' as any) }}
          />
        }
        renderItem={({ item }) => {
          const on = item.status === 'pending' || item.status === 'accepted';
          return (
            <View style={s.card} testID={`offer-${item.id}`}>
              <View style={s.top}>
                <View style={[s.pill, on && s.pillOn]}>
                  <Text style={s.pillText}>{OFFER_STATUS_LABEL[item.status] ?? item.status}</Text>
                </View>
                <Big most={50} inset={64} style={s.price}>{`$${item.proposedPriceUsd.toFixed(2)}`}</Big>
                <Words as="strong">{when(item.proposedStart)}{item.meetupLocation ? ` · ${item.meetupLocation}` : ''}</Words>
                {item.message ? <Words numberOfLines={3}>{item.message}</Words> : null}
              </View>
              <TicketTear ground={brand.paper} line="#A9A9B1" />
              <View style={s.stub}>
                <Words as="quiet">No payment goes through the app. You and the traveler settle it directly.</Words>
                {item.status === 'pending' ? (
                  <SettingsButton tone="paper" icon={Undo2} label="Withdraw offer" busy={acting === item.id} disabled={acting !== null} testID={`offer-withdraw-${item.id}`}
                    onPress={() => Alert.alert('Withdraw this offer?', 'The traveler will no longer be able to accept it.', [
                      { text: 'Keep it', style: 'cancel' },
                      { text: 'Withdraw', style: 'destructive', onPress: () => { void doWithdraw(item); } },
                    ])} />
                ) : null}
                {item.status === 'accepted' && item.acceptedBookingId ? (
                  <SettingsButton tone="ink" icon={ArrowRight} label="Open the booking"
                    onPress={() => router.push({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: item.acceptedBookingId } })} />
                ) : null}
              </View>
            </View>
          );
        }}
      />
    );
  }

  return (
    <View style={s.wrap}>
      {header}
      <StaleNote show={stale} onRetry={() => { void load(true); }} />
      {body}
    </View>
  );
}

const s = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: brand.paper },
  list: { flexGrow: 1, paddingHorizontal: 12, paddingTop: 10, gap: 14 },
  card: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.soft },
  top: { padding: 18, paddingBottom: 6, gap: 8 },
  pill: { alignSelf: 'flex-start', minHeight: 34, justifyContent: 'center', borderRadius: 17, paddingHorizontal: 15, paddingVertical: 5, backgroundColor: brand.paper },
  pillOn: { backgroundColor: brand.orange },
  pillText: { fontSize: 15, lineHeight: 20, fontWeight: '800', letterSpacing: -0.3, color: brand.ink },
  price: { color: brand.ink, fontVariant: ['tabular-nums'], marginTop: 6 },
  stub: { paddingHorizontal: 18, paddingTop: 6, paddingBottom: 18, gap: 14 },
});
