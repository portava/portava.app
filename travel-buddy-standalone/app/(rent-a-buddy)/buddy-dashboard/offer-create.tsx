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
import { SentCheckNotice, useSentCheck } from '../../../src/components/rentabuddy/SentCheck'; import { codeText, formatSpan, formatUsd, numberProblem, plainNumber, parseTypedNumber, tr } from '../../../src/i18n/index.ts'; import { factsLine } from '../../../src/lib/factsLine';

const EXPIRY_OPTIONS = [
  { label: formatSpan(6, 'hour', 'long'), value: 6 },
  { label: formatSpan(12, 'hour', 'long'), value: 12 },
  { label: formatSpan(24, 'hour', 'long'), value: 24 },
];

const PAYMENT_MODES = [
  { label: tr('buddyHost.fullInApp'), value: 'full_in_app' },
  { label: tr('buddyHost.depositCash'), value: 'deposit_plus_cash' },
];

export default function OfferCreate() {
  const insets = useSafeAreaInsets();
  const { requestId } = useLocalSearchParams<{ requestId: string }>();
  const [request, setRequest] = useState<BuddyRequest | null>(null);
  const [priceSuggestion, setPriceSuggestion] = useState<PricingSuggestion | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const [route,setRoute]=useState({start:'',end:'',required:'',optional:'',fallback:'',expenses:''});
  const [effort,setEffort]=useState('');const effortId=useRef('');
  const recordEffort=async(outcome:'submitted'|'abandoned')=>{if(!request?.gap||!effort.trim())return;effortId.current||=uuid.v4();return rabProduct('proposal-effort',{id:effortId.current,request:requestId,seconds:Math.round(Number(plainNumber(effort, 2))*60),outcome});};
  const [proposedPriceUsd, setProposedPriceUsd] = useState(''); const price = parseTypedNumber(proposedPriceUsd, 2);
  const [depositAmountUsd, setDepositAmountUsd] = useState(''); const deposit = depositAmountUsd.trim() === '' ? 0 : parseTypedNumber(depositAmountUsd, 2); // null: typed, and no amount
  const [meetupLocation, setMeetupLocation] = useState('');
  const [message, setMessage] = useState('');
  const [includedServices, setIncludedServices] = useState('');
  const [paymentMode, setPaymentMode] = useState<'full_in_app' | 'deposit_plus_cash'>('full_in_app');
  const [expiresInHours, setExpiresInHours] = useState(12);
  const submitLockRef = useRef(false);
  const form = JSON.stringify([route, proposedPriceUsd, depositAmountUsd, meetupLocation, message, includedServices, paymentMode, expiresInHours]);
  const check = useSentCheck(form), { look, clear } = check;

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
    if (submitLockRef.current) return; const unread = numberProblem([tr('buddyHost.proposedPriceUsd'), proposedPriceUsd, 2], ...(paymentMode === 'deposit_plus_cash' ? [[tr('buddyHost.depositAmount'), depositAmountUsd, 2] as const] : []), ...(request?.gap ? [[tr('buddyHost.preparationMinutes'), effort, 2] as const, [tr('buddyHost.estimatedExternalExpensesUsd'), route.expenses, 2] as const] : [])); if (unread) { Alert.alert(tr('buddyHost.missingInfo'), unread); return; }
    if (!requestId || price === null || deposit === null && paymentMode === 'deposit_plus_cash') {
      Alert.alert(tr('buddyHost.missingInfo'), tr('buddyHost.pleaseEnterProposedPrice'));
      return;
    }
    submitLockRef.current = true;
    setSubmitting(true); clear();
    try {
      const offer = {
        ...(request?.gap?{proposedStart:route.start,proposedEnd:route.end,gapPlan:{finishArea:request.gap.shared.finishArea,expensesMinor:Math.round(Number(plainNumber(route.expenses, 2))*100),fallback:route.fallback,
          stops:[...[...route.required.split('\n')].filter(Boolean).map(v=>({v,required:true})),...route.optional.split('\n').filter(Boolean).map(v=>({v,required:false}))].map(({v,required})=>{const i=Math.max(v.lastIndexOf('|'),v.lastIndexOf('｜'));return {area:i<0?'':v.slice(0,i).trim(),minutes:Number(plainNumber(v.slice(i+1), 0)),required};})}}:{}),
        proposedPriceUsd: price,
        depositAmountUsd: paymentMode === 'deposit_plus_cash' ? deposit! : undefined,
        cashBalanceDue: paymentMode === 'deposit_plus_cash'
          ? Math.max(0, price - deposit!)
          : 0,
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
  }, [request,effort,route,requestId, proposedPriceUsd, depositAmountUsd, meetupLocation, message, includedServices, paymentMode, expiresInHours, look, clear]);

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

  const cashDue = paymentMode === 'deposit_plus_cash' && deposit !== null
    ? Math.max(0, (price ?? 0) - deposit)
    : 0;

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
            <Text style={s.requestTitle}>{factsLine(request.city, codeText(request.category), formatSpan(request.durationMinutes / 60, 'hour'))}</Text>
            {request.notes ? <Text style={s.requestNote}>"{request.notes}"</Text> : null}
          </View>
        ) : null}

        {priceSuggestion ? (
          <View style={s.suggestionBanner}>
            <DollarSign size={14} color={color.deep} />
            <Text style={s.suggestionText}>{priceSuggestion.label}</Text>
          </View>
        ) : null}

        {request?.gap&&<><ProductTerms title={tr('buddyHost.travelerApprovedBrief')} value={request.gap}/>{Object.entries({start:tr('buddyHost.startTimeWithOffset'),end:tr('buddyHost.finishTimeWithOffset'),required:tr('buddyHost.requiredStopsOnePerLineAreaMinutes'),optional:tr('buddyHost.optionalStopsOnePerLineAreaMinutes'),expenses:tr('buddyHost.estimatedExternalExpensesUsd'),fallback:tr('buddyHost.fallbackRoute')}).map(([k,l])=><View key={k}><Text style={s.label}>{l}</Text><TextInput accessibilityLabel={l} style={s.input} multiline value={route[k as keyof typeof route]} onChangeText={v=>setRoute(old=>({...old,[k]:v}))}/></View>)}</>}
        {request?.gap&&<><Text style={s.label}>{tr('buddyHost.optionalTimeSpentPreparingOfferMinutes')}</Text><TextInput accessibilityLabel={tr('buddyHost.preparationMinutes')} keyboardType="decimal-pad" style={s.input} value={effort} onChangeText={setEffort}/>
        <Pressable onPress={async()=>{const r=await recordEffort('abandoned');if(r&&!r.ok)Alert.alert(...changeNotice(r,tr('buddyHost.timeEntryCouldNotSaved'),undefined,REPEAT_IS_SAFE));else router.back();}}><Text>{tr('buddyHost.leaveWithoutSubmitting')}</Text></Pressable></>}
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
  input: { ...t.body, color: color.ink, backgroundColor: color.haze, borderRadius: radius.md, padding: space.md, borderWidth: 1, borderColor: color.haze },
  inputFlex: { flex: 1, minWidth: 0, borderWidth: 0, borderRadius: 0 },
  textarea: { minHeight: 70 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  calcNote: { ...t.small, color: color.mute, marginTop: space.sm },
  submitBtn: { marginTop: space.xl, backgroundColor: color.deep, borderRadius: radius.md, paddingVertical: space.lg, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: space.sm },
  submitBtnDisabled: { opacity: 0.4 },
  submitBtnLabel: { ...t.body, color: '#fff', fontWeight: '700', flexShrink: 1 },
});
