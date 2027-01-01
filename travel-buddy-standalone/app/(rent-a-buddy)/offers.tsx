import {ProductTerms} from '../../src/components/rentabuddy/ProductTerms';
import {appointmentCivilTime} from '../../src/lib/rentBuddyAppointmentTime';
import React, { useCallback, useRef, useState } from 'react';
import {
  View, Text, ScrollView, StyleSheet,
  RefreshControl, Alert,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../src/components/ui/RouteBackButton.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BadgeCheck, Clock, Inbox, MapPin, Star } from 'lucide-react-native';
import { brand, corner, voice } from '../../src/theme/brand.ts';
import { buddyServiceName } from '../../src/lib/buddyServices.ts';
import { EmptyState } from '../../src/components/ui/EmptyState.tsx';
import { ErrorState } from '../../src/components/ui/ErrorState.tsx';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx';
import { TicketTear } from '../../src/components/ui/Ticket.tsx';
import { SettingsButton } from '../../src/components/settings/SettingsUI.tsx';
import { Big, PAD, Words, column } from '../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader';
import {
  getRequestOffers, acceptOffer, declineOffer,
  isBookingUnavailable, bookingErrorCopy,
  type BuddyOffer, getRequest, type BuddyRequest,
} from '../../src/services/rentABuddy';
import { deadlinePassed, useDeadlineClock } from '../../src/hooks/useDeadlineClock';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey'; import { isTemporaryFailure } from '../../src/lib/refreshFailure'; import { changeNotice } from '../../src/services/rentABuddyBookingErrors'; import { StaleNote } from '../../src/components/rentabuddy/StaleNote';

function OfferCard({ offer, requestOpen, onAccept, onDecline, accepting, busy }: {
  offer: BuddyOffer;
  requestOpen: boolean;
  busy: boolean;
  onAccept: () => void;
  onDecline: () => void;
  accepting: boolean;
}) {
  const isActive = offer.status === 'pending' && requestOpen;

  const words = isActive ? brand.paper : brand.ink, quiet = isActive ? brand.onInk : '#5E5E65';
  return (
    <View style={[card.wrap, !isActive && card.inactive]}>
      <View style={card.body}>
        <View style={card.head}>
          <Text style={[card.name, { color: words }]}>{offer.buddy?.displayName ?? 'Buddy'}</Text>
          {isActive ? null : <View style={card.statusPill}><Text style={card.statusText}>{offer.status.charAt(0).toUpperCase() + offer.status.slice(1)}</Text></View>}
        </View>
        {offer.buddy?.verified || offer.buddy?.averageRating != null ? (
          <View style={card.trust}>
            {offer.buddy.verified && (
              <View style={card.fact}>
                <BadgeCheck size={20} strokeWidth={2.4} color={words} />
                <Text style={[card.factText, { color: words }]}>Verified</Text>
              </View>
            )}
            {offer.buddy.averageRating != null && (
              <View accessible accessibilityLabel={`Rated ${offer.buddy.averageRating.toFixed(1)} out of 5`} style={card.fact}>
                <Star size={17} color={words} fill={words} />
                <Text style={[card.factText, { color: words }]}>{offer.buddy.averageRating.toFixed(1)}</Text>
              </View>
            )}
          </View>
        ) : null}

        <View style={card.priceRow}>
          <Big most={46} inset={2 * PAD + 44} style={[card.price, { color: isActive ? brand.accent : brand.ink }]}>{`$${offer.proposedPriceUsd.toFixed(2)}`}</Big>
          <Text style={[card.factText, { color: words }]}>
            {offer.depositAmountUsd > 0
              ? `$${offer.depositAmountUsd.toFixed(2)} deposit`
              : offer.cashBalanceUsd > 0 ? '' : 'Full in-app'}
            {offer.cashBalanceUsd > 0 ? `${offer.depositAmountUsd > 0 ? ' + ' : ''}$${offer.cashBalanceUsd.toFixed(2)} cash` : ''}
          </Text>
        </View>

        {offer.meetupLocation ? (
          <View style={card.where}>
            <MapPin size={20} strokeWidth={2.3} color={words} />
            <Text style={[card.factText, { color: words, flex: 1 }]}>{offer.meetupLocation}</Text>
          </View>
        ) : null}

        {offer.message ? <Text style={[card.message, { color: words }]}>“{offer.message}”</Text> : null}

        {offer.includedServices.length > 0 && (
          <Text style={[card.services, { color: quiet }]}>Includes: {offer.includedServices.join(', ')}</Text>
        )}
      </View>

      {offer.gapPlan&&<View style={card.terms}><ProductTerms title="Proposed outing" value={offer.gapPlan}/></View>}

      {isActive ? (
        <>
          <TicketTear ground={brand.paper} line="#6B6B73" />
          <View style={card.stub}>
            {offer.expiresAt ? (
              <View style={card.where}>
                <Clock size={19} strokeWidth={2.4} color={brand.accent} />
                <Text style={[card.factText, { color: brand.accent, flex: 1 }]}>Expires {new Date(offer.expiresAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</Text>
              </View>
            ) : null}
            <SettingsButton tone="main" label="Review appointment" busy={accepting} disabled={busy} onPress={onAccept} />
            <SettingsButton tone="ink" style={card.decline} label="Decline" disabled={busy} onPress={onDecline} />
          </View>
        </>
      ) : null}
    </View>
  );
}

export default function Offers() {
  const { requestId } = useLocalSearchParams<{ requestId?: string }>();
  return <RequestOffers key={`${usePrivateSurfaceKey()}/${requestId}`} requestId={requestId} />;
}

function RequestOffers({ requestId }: { requestId?: string }) {
  const insets = useSafeAreaInsets();
  const [request, setRequest] = useState<BuddyRequest | null>(null);
  const [offers, setOffers] = useState<BuddyOffer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [acceptingId, setAcceptingId] = useState<string | null>(null);
  const [declining, setDeclining] = useState(false);
  const answering = useRef(false); // one answer at a time, across every card
  const reads = useRef(0); // the newest read wins
  const visits = useRef(0); // a reply that arrives after leaving must not navigate
  const loaded = useRef(false), [stale, setStale] = useState(false);
  const now = useDeadlineClock([request?.expiresAt, ...offers.map((offer) => offer.expiresAt)]);

  const load = useCallback(async (silent = false) => {
    if (!requestId) { setError('Open your offers from the request they belong to.'); setLoading(false); return; }
    const read = ++reads.current;
    if (!silent) setLoading(true);

    const [reqRes, offersRes] = await Promise.all([
      getRequest(requestId),
      getRequestOffers(requestId),
    ]);

    if (read !== reads.current) return;
    setLoading(false);
    setRefreshing(false);
    setError(null);
    const failed = !reqRes.ok ? reqRes : !offersRes.ok ? offersRes : null, unknown = failed ? isTemporaryFailure(failed) : offersRes.ok && offersRes.data.unavailable === true;
    setStale(loaded.current && unknown); if (loaded.current && unknown) return; // the offers that were shown stay
    if (!reqRes.ok || !offersRes.ok) { setError(bookingErrorCopy(failed!.error, 'Please try again.')); return; }
    if (offersRes.data.unavailable) { setError('Offers could not be checked. Please try again.'); return; }

    loaded.current = true;
    setRequest(reqRes.data.request);
    setOffers(offersRes.data.offers);
  }, [requestId]);

  // An offer can be withdrawn, answered or expire while this screen is covered
  // or in the background, so it re-reads each time it comes back.
  usePrivateFocusEffect(useCallback(() => {
    void load(loaded.current);
    return () => { reads.current++; visits.current++; };
  }, [load]));

  const handleAccept = useCallback(async (offer: BuddyOffer) => {
    if (answering.current) return;
    answering.current = true;
    const visit = visits.current;
    setAcceptingId(offer.id);
    const result=await acceptOffer(offer.id);
    answering.current = false;
    setAcceptingId(null);
    if (visit !== visits.current) return;
    if(!result.ok){
      if (isTemporaryFailure(result)) Alert.alert('Could not check this proposal', 'Rumazi did not answer, so nothing was accepted. Please try again.'); else Alert.alert(isBookingUnavailable(result.error)?'Not available yet':'Proposal unavailable',bookingErrorCopy(result.error));
      void load(true);
      return;
    }
    const {terms,version,zone,previousOuting}=result.data;
    const civil=terms.startsAt && zone ? appointmentCivilTime(Date.parse(terms.startsAt)/1000,zone) : null;
    const seconds=terms.startsAt && terms.endsAt ? (Date.parse(terms.endsAt)-Date.parse(terms.startsAt))/1000 :
      terms.durationMinutes ? terms.durationMinutes*60 : null;
    router.push({pathname:'/(rent-a-buddy)/checkout',params:{
      ...(terms.gap?{tripId:terms.gap.tripId,gapPreview:JSON.stringify({...terms.gap,feeMinor:terms.totalMinor}),previousOuting:previousOuting?JSON.stringify(previousOuting):undefined}:{}),
      buddyId:terms.buddy,marketOfferId:terms.offer,marketVersion:version,marketPrice:String(terms.totalMinor),
      marketCity:terms.city,marketPayment:terms.paymentMode,marketStartsAt:terms.startsAt??'',
      marketServices:JSON.stringify(terms.includedServices??[]),marketAddons:JSON.stringify(terms.addonsOffered??[]),marketMessage:terms.message??'',
      exactService:terms.category,exactParty:String(terms.party??1),publicPlace:terms.meetingPlace??'',
      exactDate:civil?.date??terms.desiredDate??'',exactTime:civil?.time??terms.desiredTime?.slice(0,5)??'',
      ...(zone?{timezone:zone}:{}),...(civil?.fold!=null?{exactFold:String(civil.fold)}:{}),...(seconds?{exactDuration:String(seconds)}:{}),
    }});
  }, [load]);

  const handleDecline = useCallback(async (offer: BuddyOffer) => {
    if (answering.current) return;
    answering.current = true;
    const visit = visits.current;
    setDeclining(true);
    const res = await declineOffer(offer.id);
    answering.current = false;
    setDeclining(false);
    if (visit !== visits.current) return;
    // Declining is not KYC-gated, but a raw code must not reach a user here
    // either.
    if (!res.ok && res.error === 'invalid_transition') Alert.alert('Offer already settled', 'This offer was accepted, withdrawn or expired before your answer arrived. Its current status is shown here.');
    else if (!res.ok) Alert.alert(...changeNotice(res, 'There was a problem'));
    void load(true); // also after a failure: the answer may have been recorded and only its reply lost
  }, [load]);

  const requestOpen = request?.status === 'open' && !deadlinePassed(request.expiresAt, now);
  const shown = offers.map((o) => (o.status === 'pending' && deadlinePassed(o.expiresAt, now) ? { ...o, status: 'expired' as const } : o));
  const pendingCount = requestOpen ? shown.filter((o) => o.status === 'pending').length : 0;

  return (
    <View style={s.root}>
      <BuddyPageHeader inColumn title="Buddy Offers" onBack={() => returnToPreviousScreen('/(rent-a-buddy)/my-bookings')} />
      {loading ? (
        <View accessible accessibilityLabel="Loading offers" accessibilityState={{ busy: true }} style={[column, s.content]}>
          <Text style={s.sub}>Loading offers…</Text>
          <ShimmerBox width="100%" height={330} borderRadius={corner.card} />
        </View>
      )
        : error ? <ErrorState message={`Failed to load offers. ${error}`} onRetry={() => load()} />
        : <>
      <StaleNote show={stale} onRetry={() => { void load(true); }} />
      <ScrollView
        contentContainerStyle={[column, s.content, { paddingBottom: insets.bottom + 40 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(true); }} tintColor={brand.orange} />}
      >
        {request && (
          <View style={s.about}>
            <Big most={40} inset={2 * PAD} style={s.city}>{request.city}</Big>
            <Text style={s.sub}>{buddyServiceName(request.category)} · {request.durationMinutes / 60}h</Text>
            {pendingCount > 0 ? <Text style={s.pending}>{pendingCount} pending</Text> : null}
          </View>
        )}
        {request && !requestOpen ? (
          <Words as="lead">This request is no longer open, so its offers can't be reviewed.</Words>
        ) : offers.length === 0 ? (
          <View style={s.empty}><EmptyState
            icon={Inbox}
            title="No offers yet"
            description="Eligible Buddies will see your request and can send you offers soon."
          /></View>
        ) : null}
        {shown.map((offer) => (
          <OfferCard
            key={offer.id}
            offer={offer}
            requestOpen={requestOpen}
            busy={acceptingId !== null || declining}
            onAccept={() => { void handleAccept(offer); }}
            onDecline={() => { void handleDecline(offer); }}
            accepting={acceptingId === offer.id}
          />
        ))}
      </ScrollView></>}
    </View>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  content: { paddingHorizontal: PAD, paddingTop: 10, gap: 16 },
  about: { marginBottom: 4 },
  city: { color: brand.ink },
  sub: { fontSize: 17, lineHeight: 24, letterSpacing: -0.3, color: '#5E5E65' },
  pending: { fontSize: 17, lineHeight: 24, fontWeight: '800', letterSpacing: -0.35, color: brand.strong, fontVariant: ['tabular-nums'] },
  empty: { marginHorizontal: -24 },
});

const card = StyleSheet.create({
  wrap: { borderRadius: corner.card, overflow: 'hidden', backgroundColor: brand.ink },
  inactive: { backgroundColor: brand.soft },
  body: { padding: 22, gap: 12 },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 8 },
  name: { ...voice.section, flexShrink: 1 },
  statusPill: { minHeight: 32, justifyContent: 'center', borderRadius: 16, paddingHorizontal: 14, paddingVertical: 5, backgroundColor: brand.paper },
  statusText: { fontSize: 14, lineHeight: 19, fontWeight: '800', letterSpacing: -0.25, color: brand.ink },
  trust: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 6, marginTop: -4 },
  fact: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  factText: { fontSize: 16, lineHeight: 22, fontWeight: '700', letterSpacing: -0.3 },
  priceRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 12 },
  price: { fontVariant: ['tabular-nums'] },
  where: { flexDirection: 'row', alignItems: 'flex-start', gap: 9 },
  message: { fontSize: 18, lineHeight: 26, fontWeight: '500', letterSpacing: -0.35 },
  services: { fontSize: 15, lineHeight: 21, letterSpacing: -0.15 },
  terms: { paddingHorizontal: 14, paddingBottom: 14 },
  decline: { backgroundColor: '#34343A' },
  stub: { paddingHorizontal: 22, paddingTop: 10, paddingBottom: 22, gap: 10 },
});
