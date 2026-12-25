import {uuid} from 'expo-modules-core';
import {ProductTerms} from '../../../src/components/rentabuddy/ProductTerms'; import { splitTyped } from '../../../src/lib/typedList';
import React, { useState, useCallback, useEffect, useRef } from 'react';
import {
  View, Text, TextInput, Pressable, StyleSheet, Alert,
} from 'react-native'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardSafeScrollView } from '../../../src/components/ui/KeyboardSafeView';
import { DollarSign } from 'lucide-react-native'; import { ArrowLeft, Send } from '../../../src/components/icons/directional';
import { color, space, radius, type as t } from '../../../src/theme/tokens';
import { TravelChip, TravelErrorState, TravelLoadingState } from '../../../src/components/primitives';
import {
  rabProduct,submitOffer, getRequest, getPricingSuggestion,
  getMyBuddyProfile, type BuddyRequest, type PricingSuggestion, bookingErrorCopy, findSentOffer
} from '../../../src/services/rentABuddy';
import { changeNotice, noReply, REPEAT_IS_SAFE } from '../../../src/services/rentABuddyBookingErrors';
import { SentCheckNotice, useSentCheck } from '../../../src/components/rentabuddy/SentCheck';
import { DollarsInput, StopsInput, WhenInput, type Stop } from '../../../src/features/trips/shared/PlainInputs.tsx';
import { SmallButton } from '../../../src/components/ui/SmallButton.tsx';
import { buddyServiceName } from '../../../src/lib/buddyServices.ts'; import { fromTo } from '../../../src/lib/inLine.ts'; import { asTyped, formatSpan, formatUsd, numberProblem, plainNumber, parseTypedNumber, tr } from '../../../src/i18n/index.ts'; import { factsLine } from '../../../src/lib/factsLine';

const EXPIRY_OPTIONS = [
  { label: formatSpan(6, 'hour', 'long'), value: 6 },
  { label: formatSpan(12, 'hour', 'long'), value: 12 },
  { label: formatSpan(24, 'hour', 'long'), value: 24 },
];

const PAYMENT_MODES = [
  { label: tr('buddyHost.fullInApp'), value: 'full_in_app' },
  { label: tr('buddyHost.depositCash'), value: 'deposit_plus_cash' },
];

/** Rows left empty are no stops. A row with only one half stays, so that it is refused and not lost. */
const stopsOf = (rows: Stop[], required: boolean) => rows.filter((r) => r.area.trim() || r.minutes.trim())
  .map((r) => ({ area: r.area.trim(), minutes: Number(plainNumber(r.minutes, 0)), required })); const amountIn = (text: string) => { const n = parseTypedNumber(text, 2); return n !== null && n >= 0 ? n : null; };

export default function OfferCreate() {
  const insets = useSafeAreaInsets();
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
  const recordEffort=async(outcome:'submitted'|'abandoned')=>{if(!request?.gap||!effort.trim())return;effortId.current||=uuid.v4();return rabProduct('proposal-effort',{id:effortId.current,request:requestId,seconds:Math.round((parseTypedNumber(effort, 2)??NaN)*60),outcome});};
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
  const price = amountIn(proposedPriceUsd), deposit = paymentMode === 'deposit_plus_cash' && depositAmountUsd.trim() ? amountIn(depositAmountUsd) : 0; // null: typed, and no amount
  const cashDue = paymentMode === 'deposit_plus_cash' && deposit !== null ? Math.max(0, Math.round((price ?? 0) * 100) - Math.round(deposit * 100)) / 100 : 0;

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
    if (submitLockRef.current) return; const unread = numberProblem([tr('buddyHost.proposedPriceUsd'), proposedPriceUsd, 2], ...(request?.gap ? [[tr('buddyHost.preparationMinutes'), effort, 2] as const, [tr('buddyHost.costsOnTheWayUsd'), route.expenses, 2] as const] : [])); if (unread) { Alert.alert(tr('buddyHost.missingInfo'), unread); return; }
    if (!requestId || !price) {
      Alert.alert(tr('buddyHost.missingInfo'), tr('buddyHost.pleaseEnterProposedPrice'));
      return;
    }
    if (deposit === null || deposit > price) { Alert.alert(tr('buddyHost.checkTheDeposit'), deposit === null ? tr('buddyHost.enterItAsAmountForExample', { whole: 20, cents: asTyped('12.50', 2) }) : tr('buddyHost.depositNotMoreThanPrice')); return; }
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
        includedServices: splitTyped(includedServices),
        paymentMode,
        expiresInHours:request?.gap?Math.min(expiresInHours,(Date.parse(route.start)-Date.now()-60000)/3600000):expiresInHours,
      }, at = Date.now(), result = await submitOffer(requestId, offer);
      if (!result.ok && result.error === 'not_found') { Alert.alert(tr('buddyHost.requestNoLongerOpen'), tr('buddyHost.thisRequestFilledCancelledExpiredSo'), [{ text: tr('buddyHost.backToInbox'), onPress: () => router.back() }]); return; }
      if (noReply(result)) { await look(() => findSentOffer(requestId, offer, at)); return; } // a second one would be a second offer
      if (!result.ok) { Alert.alert(tr('common.error'), bookingErrorCopy(result.error)); return; }
      const diary=await recordEffort('submitted');
      Alert.alert(tr('buddyHost.offerSent'), diary&&!diary.ok?tr('buddyHost.theOfferSentOptionalTimeEntryCould'):tr('buddyHost.yourProposalAvailableTravelerReview'), [
        { text: tr('buddyHost.backToInbox'), onPress: () => router.back() },
      ]);
    } finally {
      submitLockRef.current = false;
      setSubmitting(false);
    }
  }, [request,effort,route,required,optional,requestId, price, deposit, cashDue, meetupLocation, message, includedServices, paymentMode, expiresInHours, look, clear]);

  // Without the request there is nothing to price, so the form is not offered.
  if (!request) return (
    <View style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Pressable onPress={() => router.back()} style={s.backBtn} accessibilityRole="button" accessibilityLabel={tr('common.goBack')}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <Text style={s.title}>{tr('buddyHost.createOffer')}</Text>
      </View>
      {loading ? <TravelLoadingState label={tr('buddyHost.loadingRequest')} />
        : <TravelErrorState title={tr('buddyHost.requestUnavailable')} sub={tr('buddyHost.itMayHaveBeenFilledCancelledExpired')} onRetry={() => { setLoading(true); setAttempt((n) => n + 1); }} />}
    </View>
  );

  return (
    <KeyboardSafeScrollView style={[s.root, { paddingTop: insets.top }]}>
      <View style={s.header}>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} onPress={() => router.back()} style={s.backBtn}>
          <ArrowLeft size={20} color={color.ink} />
        </Pressable>
        <Text style={s.title}>{tr('buddyHost.createOffer')}</Text>
      </View>

      <FormScrollView style={s.body} contentContainerStyle={s.content} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {request ? (
          <View style={s.requestSummary}>
            <Text style={s.requestTitle}>{factsLine(request.city, buddyServiceName(request.category), formatSpan(request.durationMinutes / 60, 'hour'))}</Text>
            {request.notes ? <Text style={s.requestNote}>"{request.notes}"</Text> : null}
          </View>
        ) : null}

        {priceSuggestion ? (
          <View style={s.suggestionBanner}>
            <DollarSign size={14} color={color.deep} />
            <Text style={s.suggestionText}>
              {request
                ? tr('buddyHost.suggestedRangeForServiceInCity', { range: fromTo(formatUsd(priceSuggestion.minUsd), formatUsd(priceSuggestion.maxUsd), '–'), service: buddyServiceName(request.category), city: request.city })
                : priceSuggestion.label}
            </Text>
          </View>
        ) : null}

        {request?.gap&&<><ProductTerms title={tr('buddyHost.travelerApprovedBrief')} value={request.gap}/>
          <WhenInput label={tr('buddyHost.yourStart')} value={route.start} set={start=>setRoute(old=>({...old,start}))} testID="offer-start"/>
          <WhenInput label={tr('buddyHost.yourFinish')} value={route.end} set={end=>setRoute(old=>({...old,end}))} testID="offer-end"/>
          <StopsInput id="required" label={tr('buddyHost.requiredStopsWithMinutes')} stops={required} set={setRequired}/>
          <StopsInput id="optional" label={tr('buddyHost.optionalStopsWithMinutes')} stops={optional} set={setOptional}/>
          <DollarsInput label={tr('buddyHost.costsOnTheWayUsd')} value={route.expenses} set={expenses=>setRoute(old=>({...old,expenses}))}/>
          <Text style={s.label}>{tr('buddyHost.ifSomethingFallsThroughFallback')}</Text>
          <TextInput accessibilityLabel={tr('buddyHost.ifSomethingFallsThrough')} style={s.input} multiline value={route.fallback} onChangeText={fallback=>setRoute(old=>({...old,fallback}))}/>
        </>}
        {request?.gap&&<><Text style={s.label}>{tr('buddyHost.optionalTimeSpentPreparingOfferMinutes')}</Text><TextInput accessibilityLabel={tr('buddyHost.preparationMinutes')} keyboardType="decimal-pad" style={s.input} value={effort} onChangeText={setEffort}/>
        <SmallButton label={tr('buddyHost.leaveWithoutSubmitting')} onPress={async()=>{const r=await recordEffort('abandoned');if(r&&!r.ok)Alert.alert(...changeNotice(r,tr('buddyHost.timeEntryCouldNotSaved'),undefined,REPEAT_IS_SAFE));else router.back();}}/></>}
        <Text style={s.label}>{tr('buddyHost.yourPriceTotal')}</Text>
        <View style={s.inputRow}>
          <Text style={s.currencySign}>$</Text>
          <TextInput
            style={[s.input, s.inputFlex]}
            placeholder={tr('buddyHost.forExample', { value: 80 })}
            placeholderTextColor={color.mute}
            keyboardType="decimal-pad"
            value={proposedPriceUsd}
            onChangeText={setProposedPriceUsd}
          />
        </View>

        <Text style={s.label}>{tr('buddyHost.paymentMode')}</Text>
        <View style={s.chips}>
          {PAYMENT_MODES.map((pm) => (
            <TravelChip
              key={pm.value}
              label={pm.label}
              active={paymentMode === pm.value}
              onPress={() => setPaymentMode(pm.value as 'full_in_app' | 'deposit_plus_cash')}
            />
          ))}
        </View>

        {paymentMode === 'deposit_plus_cash' ? (
          <>
            <Text style={s.label}>{tr('buddyHost.depositAmount')}</Text>
            <View style={s.inputRow}>
              <Text style={s.currencySign}>$</Text>
              <TextInput
                style={[s.input, s.inputFlex]}
                placeholder={tr('buddyHost.forExample', { value: 20 })}
                placeholderTextColor={color.mute}
                keyboardType="decimal-pad"
                value={depositAmountUsd}
                onChangeText={setDepositAmountUsd}
              />
            </View>
            {cashDue > 0 ? (
              <Text style={s.calcNote}>{tr('buddyHost.cashBalanceDueMeetup', { usd: formatUsd(cashDue.toFixed(2)) })}</Text>
            ) : null}
          </>
        ) : null}

        <Text style={s.label}>{tr('buddyHost.meetupLocation')}</Text>
        <TextInput
          style={s.input}
          placeholder={tr('buddyHost.suggestPublicMeetingPoint')}
          placeholderTextColor={color.mute}
          value={meetupLocation}
          onChangeText={setMeetupLocation}
        />

        <Text style={s.label}>{tr('buddyHost.messageToTraveler')}</Text>
        <TextInput
          style={[s.input, s.textarea]}
          placeholder={tr('buddyHost.introduceYourselfDescribePlan')}
          placeholderTextColor={color.mute}
          value={message}
          onChangeText={setMessage}
          multiline
          numberOfLines={3}
          textAlignVertical="top"
        />

        <Text style={s.label}>{tr('buddyHost.includedServicesCommaSeparated')}</Text>
        <TextInput
          style={s.input}
          placeholder={tr('buddyHost.eGCityTourTranslationDinnerRecs')}
          placeholderTextColor={color.mute}
          value={includedServices}
          onChangeText={setIncludedServices}
        />

        <Text style={s.label}>{tr('buddyHost.offerExpiresIn')}</Text>
        <View style={s.chips}>
          {EXPIRY_OPTIONS.map((opt) => (
            <TravelChip
              key={opt.value}
              label={opt.label}
              active={expiresInHours === opt.value}
              onPress={() => setExpiresInHours(opt.value)}
            />
          ))}
        </View>

        <SentCheckNotice check={check} what="offer" onOpen={(_, sure) => router[sure ? 'replace' : 'push']('/(rent-a-buddy)/buddy-dashboard/my-offers' as any)} />
        <Pressable
          style={[s.submitBtn, (submitting || check.locked || !proposedPriceUsd) && s.submitBtnDisabled]}
          onPress={() => { void submit(); }}
          disabled={submitting || check.locked || !proposedPriceUsd}
        >
          <Send size={16} color="#fff" />
          <Text style={s.submitBtnLabel}>{submitting ? tr('common.sending') : tr('buddyHost.sendOffer')}</Text>
        </Pressable>
      </FormScrollView>
    </KeyboardSafeScrollView>
  );
}

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: color.paper },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, padding: space.lg, borderBottomWidth: 1, borderBottomColor: color.haze },
  backBtn: { padding: space.xs },
  title: { ...t.heading, color: color.ink },
  body: { flex: 1 },
  content: { padding: space.lg, paddingBottom: 60 },
  requestSummary: { backgroundColor: color.haze, borderRadius: radius.md, padding: space.md, marginBottom: space.lg },
  requestTitle: { ...t.body, color: color.ink, fontWeight: '600' },
  requestNote: { ...t.small, color: color.mute, fontStyle: 'italic', marginTop: space.xs },
  suggestionBanner: { flexDirection: 'row', alignItems: 'center', gap: space.sm, backgroundColor: `${color.deep}10`, borderRadius: radius.sm, padding: space.md, marginBottom: space.lg },
  suggestionText: { ...t.small, color: color.deep },
  label: { ...t.small, color: color.mute, fontWeight: '600', marginBottom: space.sm, marginTop: space.lg },
  inputRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: color.haze, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, overflow: 'hidden' },
  currencySign: { ...t.body, color: color.mute, paddingHorizontal: space.md },
  input: { ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink, backgroundColor: color.haze, borderRadius: radius.md, padding: space.md, borderWidth: 1, borderColor: color.haze },
  inputFlex: { flex: 1, minWidth: 0, borderWidth: 0, borderRadius: 0 },
  textarea: { minHeight: 70 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  calcNote: { ...t.small, color: color.mute, marginTop: space.sm },
  submitBtn: { marginTop: space.xl, backgroundColor: color.deep, borderRadius: radius.md, paddingVertical: space.lg, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  submitBtnDisabled: { opacity: 0.4 },
  submitBtnLabel: { ...t.body, color: '#fff', fontWeight: '700', flexShrink: 1 },
});
