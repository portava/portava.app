import {ProductTerms} from '../../src/components/rentabuddy/ProductTerms';
import {appointmentCivilTime} from '../../src/lib/rentBuddyAppointmentTime';
import React, { useCallback, useRef, useState } from 'react';
import {
  View, Text, ScrollView, Pressable, StyleSheet,
  RefreshControl, Alert, ActivityIndicator,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, X, Clock, DollarSign, MapPin } from 'lucide-react-native'; import { ArrowLeft } from '../../src/components/icons/directional';
import { color, space, radius, type as t } from '../../src/theme/tokens';
import { buddyServiceName } from '../../src/lib/buddyServices.ts';
import { TravelLoadingState, TravelErrorState, TravelEmptyState } from '../../src/components/primitives';
import {
  getRequestOffers, acceptOffer, declineOffer,
  isBookingUnavailable, bookingErrorCopy,
  type BuddyOffer, getRequest, type BuddyRequest,
} from '../../src/services/rentABuddy';
import { deadlinePassed, useDeadlineClock } from '../../src/hooks/useDeadlineClock';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey'; import { isTemporaryFailure } from '../../src/lib/refreshFailure'; import { changeNotice } from '../../src/services/rentABuddyBookingErrors'; import { StaleNote } from '../../src/components/rentabuddy/StaleNote'; import { codeText, formatDateTime, formatDecimal, formatUsd, formatSpan, tr } from '../../src/i18n/index.ts'; import { commaList, factsLine } from '../../src/lib/factsLine';

function OfferCard({ offer, requestOpen, onAccept, onDecline, accepting, busy }: {
  offer: BuddyOffer;
  requestOpen: boolean;
  busy: boolean;
  onAccept: () => void;
  onDecline: () => void;
  accepting: boolean;
}) {
  const isActive = offer.status === 'pending' && requestOpen;

  const statusColors: Record<string, string> = {
    pending: color.warn,
    accepted: color.success,
    declined: color.signal,
    expired: color.mute,
    withdrawn: color.mute,
  };

  return (
    <View style={[card.wrap, !isActive && card.inactive]}>
      <View style={card.header}>
        <View style={card.buddyInfo}>
          <Text style={card.buddyName}>{offer.buddy?.displayName ?? tr('buddyHost.buddy')}</Text>
          {offer.buddy?.verified && (
            <View style={card.verifiedBadge}>
              <Text style={card.verifiedText}>{tr('buddyHost.verified')}</Text>
            </View>
          )}
          {offer.buddy?.averageRating != null && (
            <Text style={card.rating}>⭐ {formatDecimal(offer.buddy.averageRating.toFixed(1))}</Text>
          )}
        </View>
        <Text style={[card.status, { color: statusColors[offer.status] ?? color.mute }]}>
          {(STATUS_LABEL[offer.status] ?? codeText(offer.status)).toUpperCase()}
        </Text>
      </View>

      <View style={card.priceRow}>
        <DollarSign size={16} color={color.deep} />
        <Text style={card.price}>{formatUsd(offer.proposedPriceUsd.toFixed(2))}</Text>
        <Text style={card.priceSub}>
          {offer.depositAmountUsd > 0
            ? ` · ${tr('buddyHost.deposit', { usd: formatUsd(offer.depositAmountUsd.toFixed(2)) })}`
            : offer.cashBalanceUsd > 0 ? '' : ` · ${tr('buddyHost.fullInApp')}`}
          {offer.cashBalanceUsd > 0 ? (offer.depositAmountUsd > 0 ? ` ${tr('buddyHost.cash', { usd: formatUsd(offer.cashBalanceUsd.toFixed(2)) })}` : ` · ${tr('buddyHost.cashPart', { usd: formatUsd(offer.cashBalanceUsd.toFixed(2)) })}`) : ''}
        </Text>
      </View>

      {offer.meetupLocation ? (
        <View style={card.locationRow}>
          <MapPin size={14} color={color.mute} />
          <Text style={card.locationText}>{offer.meetupLocation}</Text>
        </View>
      ) : null}

      {offer.gapPlan&&<ProductTerms title={tr('buddyHost.proposedOuting')} value={offer.gapPlan}/>}
      {offer.message ? <Text style={card.message}>"{offer.message}"</Text> : null}

      {offer.includedServices.length > 0 && (
        <Text style={card.services}>{tr('buddyHost.includes', { includedServices: commaList(offer.includedServices.map(codeText)) })}</Text>
      )}

      {offer.expiresAt && isActive ? (
        <View style={card.expiryRow}>
          <Clock size={12} color={color.warn} />
          <Text style={card.expiryText}>{tr('buddyHost.expires', { dateTime: formatDateTime(offer.expiresAt, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) })}</Text>
        </View>
      ) : null}

      {isActive ? (
        <View style={card.actions}>
          <Pressable accessibilityRole="button" style={[card.btn, card.declineBtn]} onPress={onDecline} disabled={busy}>
            <X size={16} color={color.signal} />
            <Text style={[card.btnLabel, { color: color.signal }]}>{tr('common.decline')}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={[card.btn, card.acceptBtn]} onPress={onAccept} disabled={busy}>
            {accepting
              ? <ActivityIndicator size="small" color="#fff" />
              : (
                <>
                  <Check size={16} color="#fff" />
                  <Text style={[card.btnLabel, { color: '#fff' }]}>{tr('buddyHost.reviewAppointment')}</Text>
                </>
              )}
          </Pressable>
        </View>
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
    if (!requestId) { setError(tr('buddyHost.openOffersFromTheirRequest')); setLoading(false); return; }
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
    if (!reqRes.ok || !offersRes.ok) { setError(bookingErrorCopy(failed!.error, tr('common.pleaseTryAgain'))); return; }
    if (offersRes.data.unavailable) { setError(tr('buddyHost.offersCouldNotCheckedPleaseTryAgain')); return; }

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
      if (isTemporaryFailure(result)) Alert.alert(tr('buddyHost.couldNotCheckProposal'), tr('buddyHost.portavaDidNotAnswerSoNothingAccepted')); else Alert.alert(isBookingUnavailable(result.error)?tr('buddyHost.notAvailableYet'):tr('buddyHost.proposalUnavailable'),bookingErrorCopy(result.error));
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
    if (!res.ok && res.error === 'invalid_transition') Alert.alert(tr('buddyHost.offerAlreadySettled'), tr('buddyHost.thisOfferAcceptedWithdrawnExpiredBefore'));
    else if (!res.ok) Alert.alert(...changeNotice(res, tr('common.error')));
    void load(true); // also after a failure: the answer may have been recorded and only its reply lost
  }, [load]);

  const requestOpen = request?.status === 'open' && !deadlinePassed(request.expiresAt, now);
  const shown = offers.map((o) => (o.status === 'pending' && deadlinePassed(o.expiresAt, now) ? { ...o, status: 'expired' as const } : o));
  const pendingCount = requestOpen ? shown.filter((o) => o.status === 'pending').length : 0;

  return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} style={s.backBtn}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={s.title}>{tr('buddyHost.buddyOffers')}</Text>
          {request && (
            <Text style={s.sub}>{factsLine(request.city, buddyServiceName(request.category), formatSpan(request.durationMinutes / 60, 'hour'))}</Text>
          )}
        </View>
        {pendingCount > 0 && !error && (
          <View style={s.badge}>
            <Text style={s.badgeText}>{tr('buddyHost.pending', { pendingCount })}</Text>
          </View>
        )}
      </View>
      {loading ? <TravelLoadingState label={tr('buddyHost.loadingOffers')} />
        : error ? <View style={{ paddingTop: space.lg }}><TravelErrorState title={tr('buddyHost.failedToLoadOffers')} sub={error} onRetry={() => load()} /></View>
        : <>
      <StaleNote show={stale} onRetry={() => { void load(true); }} />
      <ScrollView
        contentContainerStyle={[s.content, { paddingBottom: insets.bottom + space.xxxl }]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); load(true); }} />}
      >
        {request && !requestOpen ? (
          <Text style={s.sub}>{tr('buddyHost.thisRequestNoLongerOpenSoOffers')}</Text>
        ) : offers.length === 0 ? (
          <TravelEmptyState
            title={tr('buddyHost.noOffersYet')}
            sub={tr('buddyHost.eligibleBuddiesWillSeeRequestCanSend')}
          />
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
  root: { flex: 1, backgroundColor: color.paper },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderBottomWidth: 1, borderBottomColor: color.haze },
  backBtn: { padding: space.xs },
  title: { ...t.heading, color: color.ink },
  sub: { ...t.small, color: color.mute },
  badge: { backgroundColor: color.warn, borderRadius: 20, paddingHorizontal: 10, paddingVertical: 3 },
  badgeText: { ...t.small, color: '#fff', fontWeight: '700' },
  content: { padding: space.lg, gap: space.md },
});

const card = StyleSheet.create({
  wrap: { backgroundColor: color.paper, borderRadius: radius.lg, borderWidth: 1.5, borderColor: color.haze, padding: space.lg, marginBottom: space.md },
  inactive: { opacity: 0.6 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.md },
  buddyInfo: { flexDirection: 'row', alignItems: 'center', gap: space.sm, flexShrink: 1 },
  buddyName: { ...t.body, color: color.ink, fontWeight: '700', flexShrink: 1 },
  verifiedBadge: { backgroundColor: `${color.deep}15`, borderRadius: 20, paddingHorizontal: 6, paddingVertical: 2 },
  verifiedText: { ...t.small, color: color.deep, fontWeight: '600' },
  rating: { ...t.small, color: color.mute },
  status: { ...t.small, fontWeight: '700' },
  priceRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginBottom: space.sm },
  price: { ...t.bodyStrong, color: color.ink },
  priceSub: { ...t.small, color: color.mute },
  locationRow: { flexDirection: 'row', alignItems: 'center', gap: space.sm, marginBottom: space.sm },
  locationText: { ...t.small, color: color.mute },
  message: { ...t.body, color: color.mute, fontStyle: 'italic', marginBottom: space.sm },
  services: { ...t.small, color: color.mute, marginBottom: space.sm },
  expiryRow: { flexDirection: 'row', alignItems: 'center', gap: space.xs, marginBottom: space.md },
  expiryText: { ...t.small, color: color.warn },
  actions: { flexDirection: 'row', gap: space.md, marginTop: space.md },
  btn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm, paddingVertical: space.md, paddingHorizontal: space.sm, borderRadius: radius.md, borderWidth: 1.5 },
  declineBtn: { borderColor: `${color.signal}40`, backgroundColor: `${color.signal}08` },
  acceptBtn: { flex: 1.9, borderColor: color.deep, backgroundColor: color.deep },
  btnLabel: { ...t.body, fontWeight: '700', flexShrink: 1 },
});

const STATUS_LABEL: Record<string, string> = {
  pending: tr('buddyHost.offerPending'), accepted: tr('buddyHost.offerAccepted2'), declined: tr('buddyHost.offerDeclined'),
  expired: tr('buddyHost.offerExpired'), withdrawn: tr('buddyHost.offerWithdrawn2'),
};
