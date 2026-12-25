/**
 * A traveller asks for a refund from the booking (owner decision, 2026-12-18). The page says what the server knows
 * about the payment and about the last request. It never calls a payment cancelled or refunded by itself: those words
 * come only with the payment provider's confirmation, through buddyCancelledPaymentText.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft } from '../../src/components/icons/directional';
import { TravelErrorState, TravelLoadingState } from '../../src/components/primitives';
import { RabGateRefusalState } from '../../src/components/rentabuddy/RabGateRefusalState';
import { KeyboardSafeScrollView } from '../../src/components/ui/KeyboardSafeView';
import { useSession } from '../../src/context/SessionContext';
import { usePlainBottomInset } from '../../src/hooks/useBottomInset';
import { useOneAtATime } from '../../src/hooks/useOneAtATime';
import { buddyCancelledPaymentText, buddyPaymentSettled } from '../../src/lib/buddyCancelledPayment';
import { bookingErrorCopy, getRefundRequest, submitRefundRequest, type RefundReason, type RefundRequestView } from '../../src/services/rentABuddy';
import { noReply } from '../../src/services/rentABuddyBookingErrors';
import { describeGateRefusal, type GateRefusal } from '../../src/services/rentABuddyGates';
import { color, layout, radius, space, type as t } from '../../src/theme/tokens';
import { dayTime } from '../../src/lib/dateTime/dayTime.ts'; import { formatSpan, tr } from '../../src/i18n/index.ts';

const REASONS: readonly { value: RefundReason; label: string }[] = [
  { value: 'cancelled', label: tr('buddyBooking.theBookingWasCancelled') },
  { value: 'no_show', label: tr('buddyBooking.theBuddyDidNotCome') },
  { value: 'not_as_agreed', label: tr('buddyBooking.theServiceNotAgreed') },
  { value: 'wrong_charge', label: tr('buddyBooking.theAmountNumberPaymentsWrong') },
  { value: 'other', label: tr('buddyBooking.somethingElse') },
];
const PROGRESS: Record<string, string> = {
  waiting: tr('buddyBooking.weWaitingPaymentProviderConfirmCanTake'),
  support: tr('buddyBooking.ourSupportTeamHasRequestWillDecide'),
  finished: tr('buddyBooking.thisRequestClosedPaymentAboveShowsWhat'),
};
/** With support, after all the money came back or nothing was taken: that much is certain, whatever they still decide. */
const SUPPORT_SETTLED = tr('buddyBooking.ourSupportTeamHasRequestPaymentAbove');
const DETAILS_MAX = 2000; // the server's limit

export default function RefundRequest() {
  const { userId } = useSession(), { bookingId } = useLocalSearchParams<{ bookingId?: string }>();
  // One page per person and booking: an answer that arrives late belongs to the page it was asked on.
  return <RefundRequestFor key={[userId, bookingId].join('/')} bookingId={bookingId ?? ''} />;
}

function RefundRequestFor({ bookingId }: { bookingId: string }) {
  const insets = useSafeAreaInsets(), bottom = usePlainBottomInset();
  const [view, setView] = useState<RefundRequestView | null>(null);
  const [gate, setGate] = useState<GateRefusal | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<'load' | 'send' | null>('load');
  const [notice, setNotice] = useState('');
  const [reason, setReason] = useState<RefundReason | null>(null);
  const [details, setDetails] = useState('');
  const once = useOneAtATime();

  /** False when the page could not be read. What was read before stays on it, because it is still the latest known. */
  const load = useCallback(async (): Promise<boolean> => {
    setBusy('load'); setError(null); setGate(null);
    const res = await getRefundRequest(bookingId);
    setBusy(null);
    if (res.ok) { setView(res.data); return true; }
    setGate(describeGateRefusal(res.error, res.gate));
    setError(res.error === 'forbidden' ? tr('buddyBooking.onlyTravelerBookingCanAskRefund') : bookingErrorCopy(res.error, tr('buddyBooking.weCouldNotLoadPaymentBooking')));
    return false;
  }, [bookingId]);
  useEffect(() => { void load(); }, [load]);

  const refresh = async () => {
    setNotice('');
    if (!(await load())) setNotice(tr('buddyBooking.weCouldNotCheckAgainWhatSee'));
  };
  const send = async () => {
    if (!view || !reason) return;
    setBusy('send'); setNotice('');
    const res = await submitRefundRequest(bookingId, { reason, details: details.trim(), after: view.request?.id ?? null });
    setBusy(null);
    if (res.ok) {
      setView(res.data);
      // These words are not in the request that is shown, so they stay on the page.
      if (res.data.received === false) { setNotice(res.data.mayAsk ? tr('buddyBooking.whatWroteNotSentBecauseLastRequest') : tr('buddyBooking.whatWroteCouldNotAddedRequestAlready')); return; }
      setReason(null); setDetails(''); setNotice(tr('buddyBooking.yourRequestWasReceived')); return;
    }
    if (noReply(res)) {
      // It may have been stored. The page is read again and shows whether it was. Sending it twice is one request.
      setNotice(await load() ? tr('buddyBooking.noReplyCameBackIfRequestNot') : tr('buddyBooking.noReplyCameBackRequestMayHave'));
    } else if (res.error === 'report_window_expired') await load();
    else setNotice(bookingErrorCopy(res.error, tr('buddyBooking.yourRequestNotSentPleaseTryAgain')));
  };

  const back = () => router.canGoBack() ? router.back() : router.replace({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId } });
  const header = (
    <View style={[s.header, { paddingTop: insets.top + space.sm }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('common.back')} style={s.back} onPress={back}><ArrowLeft size={20} color={color.ink} /></Pressable>
      <Text accessibilityRole="header" style={s.title}>{tr('buddyBooking.askForARefund')}</Text>
    </View>
  );
  if (!view) {
    return (
      <View style={s.page}>
        {header}
        {busy ? <TravelLoadingState label={tr('buddyBooking.checkingThePayment')} /> : gate ? <RabGateRefusalState refusal={gate} onRetry={() => void load()} />
          : <TravelErrorState title={tr('buddyBooking.couldntLoadThisPage')} sub={error ?? undefined} onRetry={() => void load()} />}
      </View>
    );
  }

  const { request, mayAsk } = view;
  const payment = buddyCancelledPaymentText(view.payment, view.moneyBack) ?? buddyCancelledPaymentText('unknown')!;
  const needsWords = reason === 'other' && !details.trim();
  const ready = reason !== null && !needsWords && busy === null;
  return (
    <KeyboardSafeScrollView style={s.page}>
      {header}
      <FormScrollView contentContainerStyle={[s.body, { paddingBottom: bottom + space.xl }]} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={s.heading}>{tr('buddyBooking.yourPayment')}</Text>
        <Text accessibilityLiveRegion="polite" style={[s.text, s.card, !buddyPaymentSettled(view.payment) && { borderColor: color.warn }]}>{payment}</Text>

        {request && <View style={s.card}>
          <Text accessibilityRole="header" style={s.heading}>{request.progress === 'finished' ? tr('buddyBooking.yourLastRequest') : tr('buddyBooking.yourRequest')}</Text>
          <Text style={s.small}>{tr('buddyBooking.sent', { dateTime: dayTime(request.createdAt) })}</Text>
          {!!request.details && <Text style={s.text}>{request.details}</Text>}
          <Text accessibilityLiveRegion="polite" style={s.text}>{request.progress in PROGRESS && request.progress !== 'support' ? PROGRESS[request.progress] : buddyPaymentSettled(view.payment) ? SUPPORT_SETTLED : PROGRESS['support']}</Text>
        </View>}
        {!!notice && <Text accessibilityRole="alert" style={s.text}>{notice}</Text>}

        {mayAsk ? <>
          <Text accessibilityRole="header" style={s.heading}>{request ? tr('buddyBooking.askAgain') : tr('buddyBooking.whyDoWantRefund')}</Text>
          {view.bookingCancelled === false && <Text style={s.small}>{tr('buddyBooking.thisDoesNotCancelBookingCancelGo')}</Text>}
          <View accessibilityRole="radiogroup" style={s.reasons}>
            {REASONS.map((r) => (
              <Pressable key={r.value} accessibilityRole="radio" accessibilityState={{ checked: reason === r.value, disabled: busy !== null }} disabled={busy !== null}
                style={[s.reason, reason === r.value && s.chosen]} onPress={() => setReason(r.value)}>
                <Text style={s.text}>{r.label}</Text>
              </Pressable>
            ))}
          </View>
          <TextInput style={s.input} accessibilityLabel={tr('buddyBooking.whatHappened')} value={details} onChangeText={setDetails} editable={busy === null} maxLength={DETAILS_MAX} multiline
            placeholder={reason === 'other' ? tr('buddyBooking.tellUsWhatHappened') : tr('buddyBooking.tellUsWhatHappenedOptional')} placeholderTextColor={color.mute} />
          <Text style={s.small}>{tr('buddyBooking.weAskPaymentProviderCancelAnyPayment')}</Text>
          <Pressable accessibilityRole="button" accessibilityState={{ disabled: !ready }} disabled={!ready} style={({ pressed }) => [s.send, !ready && { opacity: 0.4 }, pressed && { opacity: layout.pressedOpacity }]}
            onPress={() => void once(send)}>
            <Text style={s.sendText}>{busy === 'send' ? tr('common.sending') : tr('buddyBooking.sendRequest')}</Text>
          </Pressable>
          {needsWords && <Text style={s.small}>{tr('buddyBooking.pleaseSayWhatHappened')}</Text>}
        </> : !(request && request.progress !== 'finished') && <Text style={s.text}>{tr('buddyBooking.aRefundCanAskedUntilAfterBooking', { span: formatSpan(view.windowHours, 'hour', 'long') })}</Text>}

        <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy !== null }} disabled={busy !== null} style={({ pressed }) => [s.again, pressed && { opacity: layout.pressedOpacity }]} onPress={() => void refresh()}>
          <Text style={s.againText}>{busy === 'load' ? tr('buddyBooking.checking') : tr('buddyBooking.checkAgain')}</Text>
        </Pressable>
      </FormScrollView>
    </KeyboardSafeScrollView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.paper },
  header: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingHorizontal: space.lg, paddingBottom: space.md, borderBottomWidth: 1, borderBottomColor: color.haze },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { ...t.heading, color: color.ink, flex: 1 },
  body: { padding: space.lg, gap: space.md },
  heading: { ...t.bodyStrong, color: color.ink },
  text: { ...t.body, color: color.ink },
  small: { ...t.small, color: color.mute, lineHeight: 18 },
  card: { gap: space.sm, padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  reasons: { gap: space.sm },
  reason: { minHeight: 44, justifyContent: 'center', padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  chosen: { borderColor: color.deep, backgroundColor: `${color.deep}12` },
  input: { ...t.body, color: color.ink, minHeight: 96, textAlignVertical: 'top', padding: space.md, borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  send: { minHeight: 48, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md, backgroundColor: color.ink },
  sendText: { ...t.bodyStrong, color: color.onInk },
  again: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md, borderWidth: 1, borderColor: color.haze, backgroundColor: color.paperRaised },
  againText: { ...t.bodyStrong, color: color.ink },
});
