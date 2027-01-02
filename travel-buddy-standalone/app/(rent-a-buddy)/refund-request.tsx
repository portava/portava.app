/**
 * A traveller asks for a refund from the booking (owner decision, 2026-12-18). The page says what the server knows
 * about the payment and about the last request. It never calls a payment cancelled or refunded by itself: those words
 * come only with the payment provider's confirmation, through buddyCancelledPaymentText.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { brand, corner } from '../../src/theme/brand.ts';
import { ErrorState } from '../../src/components/ui/ErrorState.tsx';
import { ShimmerBox } from '../../src/components/ui/ShimmerBox.tsx';
import { RadioMark, SettingsButton, TextField } from '../../src/components/settings/SettingsUI.tsx';
import { BuddyPageHeader } from '../../src/components/rentabuddy/BuddyPageHeader.tsx';
import { Heading, PAD, Words, column } from '../../src/components/rentabuddy/BookingKit.tsx';
import { FootButton, FormPage } from '../../src/components/rentabuddy/BookingForm.tsx';
import { RabGateRefusalState } from '../../src/components/rentabuddy/RabGateRefusalState';
import { useSession } from '../../src/context/SessionContext';
import { useOneAtATime } from '../../src/hooks/useOneAtATime';
import { buddyCancelledPaymentText, buddyPaymentSettled } from '../../src/lib/buddyCancelledPayment';
import { bookingErrorCopy, getRefundRequest, submitRefundRequest, type RefundReason, type RefundRequestView } from '../../src/services/rentABuddy';
import { noReply } from '../../src/services/rentABuddyBookingErrors';
import { describeGateRefusal, type GateRefusal } from '../../src/services/rentABuddyGates';
import { dayTime } from '../../src/lib/dateTime/dayTime.ts';
import { webState } from '../../src/lib/spokenOnWeb.ts';

const REASONS: readonly { value: RefundReason; label: string }[] = [
  { value: 'cancelled', label: 'The booking was cancelled' },
  { value: 'no_show', label: 'The Buddy did not come' },
  { value: 'not_as_agreed', label: 'The service was not as agreed' },
  { value: 'wrong_charge', label: 'The amount or the number of payments is wrong' },
  { value: 'other', label: 'Something else' },
];
const PROGRESS: Record<string, string> = {
  waiting: 'We are waiting for the payment provider to confirm. This can take a while, and you do not need to ask again. Until it is confirmed, the payment above is what counts.',
  support: 'Our support team has your request and will decide on it. Nothing is decided yet.',
  finished: 'This request is closed. The payment above shows what happened.',
};
/** With support, after all the money came back or nothing was taken: that much is certain, whatever they still decide. */
const SUPPORT_SETTLED = 'Our support team has your request. The payment above shows what is certain by now. They will close the request, or answer what is still open.';
const DETAILS_MAX = 2000; // the server's limit

export default function RefundRequest() {
  const { userId } = useSession(), { bookingId } = useLocalSearchParams<{ bookingId?: string }>();
  // One page per person and booking: an answer that arrives late belongs to the page it was asked on.
  return <RefundRequestFor key={[userId, bookingId].join('/')} bookingId={bookingId ?? ''} />;
}

function RefundRequestFor({ bookingId }: { bookingId: string }) {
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
    setError(res.error === 'forbidden' ? 'Only the traveler on this booking can ask for a refund.' : bookingErrorCopy(res.error, 'We could not load the payment of this booking.'));
    return false;
  }, [bookingId]);
  useEffect(() => { void load(); }, [load]);

  const refresh = async () => {
    setNotice('');
    if (!(await load())) setNotice('We could not check again. What you see may be out of date.');
  };
  const send = async () => {
    if (!view || !reason) return;
    setBusy('send'); setNotice('');
    const res = await submitRefundRequest(bookingId, { reason, details: details.trim(), after: view.request?.id ?? null });
    setBusy(null);
    if (res.ok) {
      setView(res.data);
      // These words are not in the request that is shown, so they stay on the page.
      if (res.data.received === false) { setNotice(res.data.mayAsk ? 'What you wrote was not sent, because your last request was closed in the meantime. Look at what happened, and send it again if you still need to.' : 'What you wrote could not be added to the request you already have. Contact support if they need to know it.'); return; }
      setReason(null); setDetails(''); setNotice('Your request was received.'); return;
    }
    if (noReply(res)) {
      // It may have been stored. The page is read again and shows whether it was. Sending it twice is one request.
      setNotice(await load() ? 'No reply came back. If your request is not shown here, send it again.' : 'No reply came back. Your request may have been received. Check again before you send it again.');
    } else if (res.error === 'report_window_expired') await load();
    else setNotice(bookingErrorCopy(res.error, 'Your request was not sent. Please try again.'));
  };

  const back = () => router.canGoBack() ? router.back() : router.replace({ pathname: '/(rent-a-buddy)/booking/[id]' as any, params: { id: bookingId } });
  // A page about money: its title is small and still.
  const header = <BuddyPageHeader inColumn quiet title="Ask for a refund" onBack={back} />;
  if (!view) {
    return (
      <View style={s.page}>
        {header}
        {busy ? (
          <View accessible accessibilityLabel="Checking the payment…" accessibilityState={{ busy: true }} style={[column, s.loading]}>
            <Words as="quiet">Checking the payment…</Words>
            <ShimmerBox width="100%" height={132} borderRadius={corner.card} />
            <ShimmerBox width="64%" height={26} borderRadius={13} />
            {[0, 1, 2, 3].map((i) => <ShimmerBox key={i} width="100%" height={60} borderRadius={corner.ticket} />)}
          </View>
        ) : gate ? <RabGateRefusalState refusal={gate} onRetry={() => void load()} />
          : <ErrorState message={error ?? "Couldn't load this page"} onRetry={() => void load()} />}
      </View>
    );
  }

  const { request, mayAsk } = view;
  const payment = buddyCancelledPaymentText(view.payment, view.moneyBack) ?? buddyCancelledPaymentText('unknown')!;
  const needsWords = reason === 'other' && !details.trim();
  const ready = reason !== null && !needsWords && busy === null;
  // What came of the last press stands where the eye is: above the button while there is one, else on the page.
  const said = notice ? <Text accessibilityRole="alert" style={s.notice}>{notice}</Text> : null;
  return (
    <FormPage
      header={header}
      foot={mayAsk ? <>
        {said}
        {needsWords && <Words as="strong">Please say what happened.</Words>}
        <FootButton label={busy === 'send' ? 'Sending…' : 'Send request'} busy={busy === 'send'} ready={ready} onPress={() => void once(send)} />
      </> : undefined}
    >
      <View style={s.part}>
        <Heading>Your payment</Heading>
        <View style={[s.payment, !buddyPaymentSettled(view.payment) && s.paymentOpen]}>
          <Words as="lead" accessibilityLiveRegion="polite">{payment}</Words>
        </View>
        <SettingsButton label={busy === 'load' ? 'Checking…' : 'Check again'} busy={busy === 'load'} disabled={busy !== null} onPress={() => void refresh()} />
      </View>

      {request && <View style={s.part}>
        <Heading>{request.progress === 'finished' ? 'Your last request' : 'Your request'}</Heading>
        <Words as="quiet">Sent {dayTime(request.createdAt)}</Words>
        {!!request.details && <Words as="strong">{request.details}</Words>}
        <Words accessibilityLiveRegion="polite">{request.progress in PROGRESS && request.progress !== 'support' ? PROGRESS[request.progress] : buddyPaymentSettled(view.payment) ? SUPPORT_SETTLED : PROGRESS['support']}</Words>
      </View>}
      {mayAsk ? null : said}

      {mayAsk ? <View style={s.part}>
        <Heading>{request ? 'Ask again' : 'Why do you want a refund?'}</Heading>
        {view.bookingCancelled === false && <Words>This does not cancel your booking. To cancel it, go back to the booking.</Words>}
        <View accessibilityRole="radiogroup" style={s.reasons}>
          {REASONS.map((r) => (
            <Pressable key={r.value} accessibilityRole="radio" accessibilityState={{ checked: reason === r.value, disabled: busy !== null }} {...webState({ checked: reason === r.value, disabled: busy !== null }, 'radio')} disabled={busy !== null}
              style={({ pressed }) => [s.reason, reason === r.value && s.chosen, pressed && s.pressed]} onPress={() => setReason(r.value)}>
              <Text style={s.reasonText}>{r.label}</Text>
              <RadioMark on={reason === r.value} />
            </Pressable>
          ))}
        </View>
        <TextField style={s.many} accessibilityLabel="What happened" value={details} onChangeText={setDetails} editable={busy === null} maxLength={DETAILS_MAX} multiline textAlignVertical="top"
          placeholder={reason === 'other' ? 'Tell us what happened' : 'Tell us what happened (optional)'} />
        <Words as="quiet">We ask the payment provider to cancel any payment that is still open. If the booking was cancelled before its start, or your Buddy cancelled it, money that was taken is refunded. If your Buddy cancelled and a refund failed or the payment was disputed, our support team checks it first. In all other cases our support team decides.</Words>
      </View> : !(request && request.progress !== 'finished') && <Words as="lead">A refund can be asked for until {view.windowHours} hours after the booking was completed.</Words>}
    </FormPage>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: brand.paper },
  loading: { paddingHorizontal: PAD, paddingTop: 12, gap: 14 },
  part: { gap: 14 },
  payment: { borderRadius: corner.card, padding: PAD, backgroundColor: brand.soft },
  /** Money that is still open. */
  paymentOpen: { backgroundColor: brand.tint },
  notice: { fontSize: 16, lineHeight: 23, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  reasons: { gap: 8 },
  reason: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 62, borderRadius: corner.ticket, borderWidth: 2, borderColor: 'transparent', paddingHorizontal: 18, paddingVertical: 14, backgroundColor: brand.soft },
  reasonText: { fontSize: 17, lineHeight: 23, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, flex: 1 },
  chosen: { borderColor: brand.ink, backgroundColor: brand.paper },
  pressed: { transform: [{ scale: 0.985 }], opacity: 0.88 },
  many: { minHeight: 124 },
});
