/**
 * A traveller asks for a refund from the booking (owner decision, 2026-12-18). The page says what the server knows
 * about the payment and about the last request. It never calls a payment cancelled or refunded by itself: those words
 * come only with the payment provider's confirmation, through buddyCancelledPaymentText.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft } from 'lucide-react-native';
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
import { dayTime } from '../../src/lib/dateTime/dayTime.ts';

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
  const header = (
    <View style={[s.header, { paddingTop: insets.top + space.sm }]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back" style={s.back} onPress={back}><ArrowLeft size={20} color={color.ink} /></Pressable>
      <Text accessibilityRole="header" style={s.title}>Ask for a refund</Text>
    </View>
  );
  if (!view) {
    return (
      <View style={s.page}>
        {header}
        {busy ? <TravelLoadingState label="Checking the payment…" /> : gate ? <RabGateRefusalState refusal={gate} onRetry={() => void load()} />
          : <TravelErrorState title="Couldn't load this page" sub={error ?? undefined} onRetry={() => void load()} />}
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
        <Text accessibilityRole="header" style={s.heading}>Your payment</Text>
        <Text accessibilityLiveRegion="polite" style={[s.text, s.card, !buddyPaymentSettled(view.payment) && { borderColor: color.warn }]}>{payment}</Text>

        {request && <View style={s.card}>
          <Text accessibilityRole="header" style={s.heading}>{request.progress === 'finished' ? 'Your last request' : 'Your request'}</Text>
          <Text style={s.small}>Sent {dayTime(request.createdAt)}</Text>
          {!!request.details && <Text style={s.text}>{request.details}</Text>}
          <Text accessibilityLiveRegion="polite" style={s.text}>{request.progress in PROGRESS && request.progress !== 'support' ? PROGRESS[request.progress] : buddyPaymentSettled(view.payment) ? SUPPORT_SETTLED : PROGRESS['support']}</Text>
        </View>}
        {!!notice && <Text accessibilityRole="alert" style={s.text}>{notice}</Text>}

        {mayAsk ? <>
          <Text accessibilityRole="header" style={s.heading}>{request ? 'Ask again' : 'Why do you want a refund?'}</Text>
          {view.bookingCancelled === false && <Text style={s.small}>This does not cancel your booking. To cancel it, go back to the booking.</Text>}
          <View accessibilityRole="radiogroup" style={s.reasons}>
            {REASONS.map((r) => (
              <Pressable key={r.value} accessibilityRole="radio" accessibilityState={{ checked: reason === r.value, disabled: busy !== null }} disabled={busy !== null}
                style={[s.reason, reason === r.value && s.chosen]} onPress={() => setReason(r.value)}>
                <Text style={s.text}>{r.label}</Text>
              </Pressable>
            ))}
          </View>
          <TextInput style={s.input} accessibilityLabel="What happened" value={details} onChangeText={setDetails} editable={busy === null} maxLength={DETAILS_MAX} multiline
            placeholder={reason === 'other' ? 'Tell us what happened' : 'Tell us what happened (optional)'} placeholderTextColor={color.mute} />
          <Text style={s.small}>We ask the payment provider to cancel any payment that is still open. If the booking was cancelled before its start, or your Buddy cancelled it, money that was taken is refunded. If your Buddy cancelled and a refund failed or the payment was disputed, our support team checks it first. In all other cases our support team decides.</Text>
          <Pressable accessibilityRole="button" accessibilityState={{ disabled: !ready }} disabled={!ready} style={({ pressed }) => [s.send, !ready && { opacity: 0.4 }, pressed && { opacity: layout.pressedOpacity }]}
            onPress={() => void once(send)}>
            <Text style={s.sendText}>{busy === 'send' ? 'Sending…' : 'Send request'}</Text>
          </Pressable>
          {needsWords && <Text style={s.small}>Please say what happened.</Text>}
        </> : !(request && request.progress !== 'finished') && <Text style={s.text}>A refund can be asked for until {view.windowHours} hours after the booking was completed.</Text>}

        <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy !== null }} disabled={busy !== null} style={({ pressed }) => [s.again, pressed && { opacity: layout.pressedOpacity }]} onPress={() => void refresh()}>
          <Text style={s.againText}>{busy === 'load' ? 'Checking…' : 'Check again'}</Text>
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
