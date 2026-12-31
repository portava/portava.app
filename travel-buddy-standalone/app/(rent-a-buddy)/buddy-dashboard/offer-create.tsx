import {uuid} from 'expo-modules-core';
import {ProductTerms} from '../../../src/components/rentabuddy/ProductTerms';
import React, { useState, useCallback, useEffect, useRef } from 'react';
import { View, StyleSheet, Alert } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router'; import { returnToPreviousScreen } from '../../../src/components/ui/RouteBackButton.tsx';
import { Lightbulb } from 'lucide-react-native';
import { brand } from '../../../src/theme/brand.ts';
import { TravelErrorState } from '../../../src/components/primitives';
import { Choices, FieldBox, FootButton, FormPage } from '../../../src/components/rentabuddy/BookingForm.tsx';
import { Line, Words, column } from '../../../src/components/rentabuddy/BookingKit.tsx';
import { BuddyPageHeader } from '../../../src/components/rentabuddy/BuddyPageHeader';
import { AskLabel } from '../../../src/components/buddyWork/WorkForm.tsx';
import { PassHead, WorkLoading } from '../../../src/components/buddyWork/WorkKit.tsx';
import {
  rabProduct,submitOffer, getRequest, getPricingSuggestion,
  getMyBuddyProfile, type BuddyRequest, type PricingSuggestion, bookingErrorCopy, findSentOffer
} from '../../../src/services/rentABuddy';
import { changeNotice, noReply, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors';
import { SentCheckNotice, useSentCheck } from '../../../src/components/rentabuddy/SentCheck';
import { DollarsInput, StopsInput, WhenInput, type Stop } from '../../../src/features/trips/shared/PlainInputs.tsx';
import { SmallButton } from '../../../src/components/ui/SmallButton.tsx';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts'; import { typedNumber } from '../../../src/lib/typedNumber.ts';

const EXPIRY_OPTIONS = [
  { label: '6 hours', key: 6 },
  { label: '12 hours', key: 12 },
  { label: '24 hours', key: 24 },
];

const PAYMENT_MODES = [
  { label: 'Full in-app', key: 'full_in_app' },
  { label: 'Deposit + cash', key: 'deposit_plus_cash' },
] as const;

/** Rows left empty are no stops. A row with only one half stays, so that it is refused and not lost. */
const stopsOf = (rows: Stop[], required: boolean) => rows.filter((r) => r.area.trim() || r.minutes.trim())
  .map((r) => ({ area: r.area.trim(), minutes: Number(r.minutes), required }));

export default function OfferCreate() {
  const { requestId } = useLocalSearchParams<{ requestId: string }>();
  const [request, setRequest] = useState<BuddyRequest | null>(null);
  const [priceSuggestion, setPriceSuggestion] = useState<PricingSuggestion | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const [route,setRoute]=useState({start:'',end:'',fallback:'',expenses:''});
  const [required,setRequired]=useState<Stop[]>([{area:'',minutes:''}]);
  const [optional,setOptional]=useState<Stop[]>([]);
  const [effort,setEffort]=useState('');const effortId=useRef('');
  const recordEffort=async(outcome:'submitted'|'abandoned')=>{if(!request?.gap||!effort.trim())return;effortId.current||=uuid.v4();return rabProduct('proposal-effort',{id:effortId.current,request:requestId,seconds:Math.round((typedNumber(effort)??NaN)*60),outcome});};
  const [proposedPriceUsd, setProposedPriceUsd] = useState('');
  const [depositAmountUsd, setDepositAmountUsd] = useState('');
  const [meetupLocation, setMeetupLocation] = useState('');
  const [message, setMessage] = useState('');
  const [includedServices, setIncludedServices] = useState('');
  const [paymentMode, setPaymentMode] = useState<'full_in_app' | 'deposit_plus_cash'>('full_in_app');
  const [expiresInHours, setExpiresInHours] = useState(12);
  const submitLockRef = useRef(false);
  const form = JSON.stringify([route, required, optional, proposedPriceUsd, depositAmountUsd, meetupLocation, message, includedServices, paymentMode, expiresInHours]);
  const check = useSentCheck(form), { look, clear } = check;
  const price = typedNumber(proposedPriceUsd), deposit = paymentMode === 'deposit_plus_cash' && depositAmountUsd.trim() ? typedNumber(depositAmountUsd) : 0;
  const cashDue = paymentMode === 'deposit_plus_cash' ? Math.max(0, Math.round((price ?? 0) * 100) - Math.round((deposit ?? 0) * 100)) / 100 : 0;

  useEffect(() => {
    async function init() {
      if (!requestId) { setLoading(false); return; }
      const [reqRes, profileRes] = await Promise.all([
        getRequest(requestId),
        getMyBuddyProfile(),
      ]);
      setLoading(false);
      if (!reqRes.ok) return;
      const req = reqRes.data.request;
      setRequest(req);
      if(req.gap){setMeetupLocation(req.gap.shared.startArea);setRoute(s=>({...s,start:req.gap!.opens_at,end:new Date(Date.parse(req.gap!.opens_at)+(req.durationMinutes??60)*60000).toISOString()}));}

      const buddyLevel = profileRes.ok ? (profileRes.data.profile?.buddyLevel ?? 'new') : 'new';
      const suggRes = await getPricingSuggestion({
        city: req.city,
        category: req.category,
        durationMinutes: req.durationMinutes,
        buddyLevel,
        groupSize: req.groupSize,
      });
      if (suggRes.ok) setPriceSuggestion(suggRes.data);
    }
    init();
  }, [requestId, attempt]);

  const submit = useCallback(async () => {
    if (submitLockRef.current) return;
    if (!requestId || !price) {
      Alert.alert('Missing info', 'Please enter a proposed price.');
      return;
    }
    if (deposit === null) { Alert.alert('Check the deposit', 'Enter it as an amount, for example 20 or 12.50.'); return; }
    submitLockRef.current = true;
    setSubmitting(true); clear();
    try {
      const offer = {
        ...(request?.gap?{proposedStart:route.start,proposedEnd:route.end,gapPlan:{finishArea:request.gap.shared.finishArea,expensesMinor:Number(route.expenses),fallback:route.fallback,
          stops:[...stopsOf(required,true),...stopsOf(optional,false)]}}:{}),
        proposedPriceUsd: price,
        depositAmountUsd: paymentMode === 'deposit_plus_cash' ? deposit : undefined,
        cashBalanceDue: cashDue,
        meetupLocation: meetupLocation.trim() || undefined,
        message: message.trim() || undefined,
        includedServices: includedServices.trim() ? includedServices.split(',').map((sv) => sv.trim()) : [],
        paymentMode,
        expiresInHours:request?.gap?Math.min(expiresInHours,(Date.parse(route.start)-Date.now()-60000)/3600000):expiresInHours,
      }, at = Date.now(), result = await submitOffer(requestId, offer);
      if (!result.ok && result.error === 'not_found') { Alert.alert('Request no longer open', 'This request was filled, cancelled or expired, so the offer was not sent.', [{ text: 'Back to Inbox', onPress: () => router.back() }]); return; }
      if (noReply(result)) { await look(() => findSentOffer(requestId, offer, at)); return; } // a second one would be a second offer
      if (!result.ok) { Alert.alert('There was a problem', bookingErrorCopy(result.error)); return; }
      const diary=await recordEffort('submitted');
      Alert.alert('Offer Sent!', diary&&!diary.ok?'The offer was sent. Your optional time entry could not be saved.':'Your proposal is available for the traveler to review.', [
        { text: 'Back to Inbox', onPress: () => router.back() },
      ]);
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  }, [request,effort,route,required,optional,requestId, price, deposit, cashDue, meetupLocation, message, includedServices, paymentMode, expiresInHours, look, clear]);

  const header = <BuddyPageHeader inColumn title="Create Offer" onBack={() => returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard/requests-inbox')} />;

  // Without the request there is nothing to price, so the form is not offered.
  if (!request) return (
    <View style={s.root}>
      {header}
      {loading ? <WorkLoading label="Loading request…" tall={200} rows={2} />
        : <View style={[column, { paddingTop: 16 }]}><TravelErrorState title="Request unavailable" sub="It may have been filled, cancelled or expired. If you're offline, try again." onRetry={() => { setLoading(true); setAttempt((n) => n + 1); }} /></View>}
    </View>
  );

  return (
    <FormPage
      header={header}
      foot={(
        <>
          <SentCheckNotice check={check} what="offer" onOpen={(_, sure) => router[sure ? 'replace' : 'push']('/(rent-a-buddy)/buddy-dashboard/my-offers' as any)} />
          <FootButton label={submitting ? 'Sending…' : 'Send Offer'} ready={!(submitting || check.locked || !proposedPriceUsd)} busy={submitting} onPress={() => { void submit(); }} />
        </>
      )}
    >
      <View style={s.request}>
        <PassHead service={request.category} city={request.city} photo="city" line={`${request.city} · ${buddyServiceName(request.category)} · ${request.durationMinutes / 60}h`} title={null} />
        {request.notes ? <Words style={s.note}>{`“${request.notes}”`}</Words> : null}
      </View>

      {request.gap&&<><ProductTerms title="Traveler-approved brief" value={request.gap}/>
        <WhenInput label="Your start" value={route.start} set={start=>setRoute(old=>({...old,start}))} testID="offer-start"/>
        <WhenInput label="Your finish" value={route.end} set={end=>setRoute(old=>({...old,end}))} testID="offer-end"/>
        <StopsInput label="Required stops, with the minutes including the way there" stops={required} set={setRequired}/>
        <StopsInput label="Optional stops, with the minutes including the way there" stops={optional} set={setOptional}/>
        <DollarsInput label="Costs on the way, such as tickets and transport (USD)" value={route.expenses} set={expenses=>setRoute(old=>({...old,expenses}))}/>
        <FieldBox label="If something falls through (fallback)" accessibilityLabel="If something falls through" multiline style={s.tall} value={route.fallback} onChangeText={fallback=>setRoute(old=>({...old,fallback}))}/>
        <View style={s.field}>
          <FieldBox label="Optional time spent preparing this offer (minutes)" accessibilityLabel="Preparation minutes" keyboardType="decimal-pad" value={effort} onChangeText={setEffort}/>
          <SmallButton label="Leave without submitting" onPress={async()=>{const r=await recordEffort('abandoned');if(r&&!r.ok)Alert.alert(...changeNotice(r,'Time entry could not be saved',undefined,REPEAT_IS_SAFE));else returnToPreviousScreen('/(rent-a-buddy)/buddy-dashboard/requests-inbox');}}/>
        </View>
      </>}

      <View style={s.field}>
        <FieldBox label="Your price (total, USD) *" accessibilityLabel="Your price (total), dollars" placeholder="e.g. 80" keyboardType="decimal-pad" style={s.price} value={proposedPriceUsd} onChangeText={setProposedPriceUsd} />
        {priceSuggestion ? <Line icon={Lightbulb}>{`Suggested range: $${priceSuggestion.minUsd} to $${priceSuggestion.maxUsd} for ${buddyServiceName(request.category)} in ${request.city}`}</Line> : null}
      </View>

      <View style={s.field}>
        <AskLabel>Payment mode</AskLabel>
        <Choices options={PAYMENT_MODES} chosen={paymentMode} onPick={setPaymentMode} />
      </View>

      {paymentMode === 'deposit_plus_cash' ? (
        <View style={s.field}>
          <FieldBox label="Deposit amount (USD)" accessibilityLabel="Deposit amount, dollars" placeholder="e.g. 20" keyboardType="decimal-pad" style={s.price} value={depositAmountUsd} onChangeText={setDepositAmountUsd} />
          {cashDue > 0 ? <Words as="strong">Cash balance due at meetup: ${cashDue.toFixed(2)}</Words> : null}
        </View>
      ) : null}

      <FieldBox label="Meetup location" placeholder="Suggest a public meeting point…" value={meetupLocation} onChangeText={setMeetupLocation} />
      <FieldBox label="Message to traveler" placeholder="Introduce yourself, describe your plan…" value={message} onChangeText={setMessage} multiline numberOfLines={3} style={s.tall} />
      <FieldBox label="Included services (comma-separated)" placeholder="e.g. City tour, translation, dinner recs" value={includedServices} onChangeText={setIncludedServices} />

      <View style={s.field}>
        <AskLabel>Offer expires in</AskLabel>
        <Choices options={EXPIRY_OPTIONS} chosen={expiresInHours} onPick={setExpiresInHours} />
      </View>
    </FormPage>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: brand.paper },
  request: { borderRadius: 28, overflow: 'hidden', backgroundColor: brand.ink },
  note: { color: brand.paper, paddingHorizontal: 18, paddingVertical: 16 },
  field: { gap: 10 },
  price: { minHeight: 72, fontSize: 30, fontWeight: '900', letterSpacing: -1, color: brand.ink },
  tall: { minHeight: 112, textAlignVertical: 'top' },
});
