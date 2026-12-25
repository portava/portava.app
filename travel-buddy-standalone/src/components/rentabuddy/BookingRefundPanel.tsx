/**
 * What was paid for a booking, and support's refund of one of the payments (owner, 2026-12-22):
 *
 *   "Require explicit payment selection before issuing a refund. Show payment date, method, amount and remaining
 *    refundable balance."
 *
 * Nothing is chosen beforehand, also where there is only one payment. The server decides whether the refund may be made.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { color, radius, space, type as t } from '../../theme/tokens.ts';
import { listBookingPayments, refundBookingPayment, refundIsAnswered, type AdminBookingPayment } from '../../services/rentABuddyAdmin.ts';
import { closeOpenRefund, keepOpenRefund, readOpenRefund, type OpenRefund } from '../../services/openRefund.ts';
import { currencyDigits, formatMinorUnits } from '../../lib/currencyDigits.ts'; import { staffErrorCopy } from '../../lib/errorCopy.ts';

const money = (minor: number, currency: string) => formatMinorUnits(minor, currency, 'en');

/** What was typed, in minor units, with a point or a comma before the decimals. Null where it is no amount of this currency. */
export function toMinor(text: string, currency: string): number | null {
  const digits = currencyDigits(currency), m = /^(\d{1,9})(?:[.,](\d+))?$/.exec(text.trim());
  if (!m || (m[2]?.length ?? 0) > digits) return null;
  const minor = Number(m[1] + (m[2] ?? '').padEnd(digits, '0'));
  return minor > 0 ? minor : null;
}

const words = (code: string) => code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const methodOf = (p: AdminBookingPayment) => (!p.method ? 'Payment method not known' : p.method.brand ? `${words(p.method.brand)} ${p.method.kind}` : words(p.method.kind));
const whenOf = (p: AdminBookingPayment) => (p.paidAt ? `Paid ${new Date(p.paidAt).toLocaleString()}` : `Started ${new Date(p.startedAt).toLocaleString()}, time of payment not known`);
/** What was repaid another way, by what is known of it. */
const outsideOf = (p: AdminBookingPayment) => {
  const sure = p.confirmedOutsideMinor ?? 0, twice = p.perhapsTwiceMinor ?? 0, entered = p.paidOutsideMinor - sure - twice;
  return [sure > 0 && `${money(sure, p.currency)} confirmed`, entered > 0 && `${money(entered, p.currency)} entered but not confirmed`,
    twice > 0 && `${money(twice, p.currency)} that the traveller may have twice, because that refund went through after all`].filter(Boolean).join(', ');
};
/** What is open after a refund failed. The traveller can have its money by bank transfer, and then it is not owed. */
const openAfter = (f: AdminBookingPayment['failedRefunds'][number], currency: string) => {
  const has = f.alreadyHasMinor ?? 0;
  return has <= 0 ? ' and may still be owed' : has >= f.amountMinor ? ', but the traveller has that money by bank transfer' : `. The traveller has ${money(has, currency)} of it by bank transfer, and the rest may still be owed`;
};
const newKey = () => `refund-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`;

export function BookingRefundPanel({ bookingId }: { bookingId: string }) {
  const [payments, setPayments] = useState<AdminBookingPayment[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  /** A refund without an answer, kept on the device. While there is one, only that one can be asked about. */
  const [open, setOpen] = useState<OpenRefund | null>(null);
  /** The device could not say whether one is open: the payments are shown, and nothing is refunded. */
  const [unread, setUnread] = useState(false);
  /** The administrator is the traveller or the Buddy here. The server refuses the refund; the panel says so beforehand. */
  const [own, setOwn] = useState(false);
  const busy = useRef(false);

  const load = useCallback(async () => {
    setFailed(null);
    try { setOpen(await readOpenRefund(bookingId)); setUnread(false); } catch { setUnread(true); }
    const r = await listBookingPayments(bookingId);
    if (r.ok) { setPayments(r.data.payments); setOwn(r.data.ownBooking); }
    else if (r.error === 'forbidden') setPayments(null);
    if (!r.ok) setFailed(r.error === 'forbidden' ? 'You may not see the payments of this booking.' : staffErrorCopy(r.error, 'The payments of this booking could not be read.'));
  }, [bookingId]);
  useEffect(() => { void load(); }, [load]);

  const payment = open || unread || own || failed ? null : payments?.find((p) => p.paymentId === chosen) ?? null;
  const minor = payment ? toMinor(amount, payment.currency) : null;
  const ready = payment !== null && minor !== null && minor <= payment.remainingMinor && !sending;
  const failures = payments?.flatMap((p) => p.failedRefunds.map((f) => ({ ...f, currency: p.currency }))) ?? [];

  const send = async (asked: OpenRefund, again: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setSending(true);
    setSaid(null);
    try {
      // Before it leaves: the app may be closed, or the panel, before an answer arrives.
      let kept: OpenRefund;
      try { kept = await keepOpenRefund(bookingId, asked); } catch { setSaid('The refund could not be noted on this device, so it was not sent. Nothing was refunded.'); return; }
      if (kept.requestKey !== asked.requestKey) { setSaid('Another refund of this booking has no answer yet. Ask about that one first. Nothing else was refunded.'); return; }
      const r = await refundBookingPayment(bookingId, kept);
      if (refundIsAnswered(r, again)) {
        await closeOpenRefund(bookingId, kept.requestKey).catch(() => undefined);
        setSaid(staffErrorCopy(r.ok ? r.data?.message : r.error, r.ok ? 'The refund was asked for.' : 'The refund was not accepted. Check the payments of this booking.'));
      } else setSaid(r.ok ? null : staffErrorCopy(r.error, 'The refund is not confirmed. Ask about it again before you refund anything else.'));
      if (r.ok) {
        setChosen(null);
        setAmount('');
      }
    } finally {
      busy.current = false;
      setSending(false);
      // Also after a refusal: what is shown may be what was refused.
      await load();
    }
  };
  const confirm = () => {
    if (!payment || minor === null) return;
    const warning = failures.map((f) => ` A refund of ${money(f.amountMinor, f.currency)} failed before${openAfter(f, f.currency)}${f.refundedElsewhereSinceMinor > 0 ? `, and ${money(f.refundedElsewhereSinceMinor, f.currency)} was refunded on another payment since, perhaps in its place` : ''}.`).join('');
    // The server asks for this figure back, so that nobody refunds this without knowing it (`already_has_money`).
    const has = payment.alreadyHasMinor ?? 0, onTop = has > 0 ? ` This refund comes on top of the ${money(has, payment.currency)} that the traveller already has by bank transfer.` : '';
    const asked = { paymentId: payment.paymentId, amountMinor: minor, currency: payment.currency, seenRemainingMinor: payment.remainingMinor, seenFailedRefundIds: failures.map((f) => f.refundId), alreadyHasMinor: payment.alreadyHasMinor, requestKey: newKey() };
    Alert.alert('Refund this payment?', `${money(minor, payment.currency)} of the payment of ${money(payment.amountMinor, payment.currency)}. ${methodOf(payment)}. ${whenOf(payment)}.${warning}${onTop}`, [
      { text: 'Cancel', style: 'cancel' }, { text: 'Refund', style: 'destructive', onPress: () => { void send(asked, false); } },
    ]);
  };

  return (
    <View style={s.root}>
      <Text style={s.label}>PAYMENTS</Text>
      {failed ? (
        <Pressable onPress={() => { void load(); }} accessibilityRole="button"><Text style={s.error}>{failed}{payments?.length ? ' Below is what was read before, and nothing can be refunded from it.' : ''} Tap to try again.</Text></Pressable>
      ) : !payments ? <ActivityIndicator color={color.signal} /> : payments.length === 0 ? <Text style={s.small}>No payment was taken.</Text> : null}
      {payments?.map((p) => {
        const on = p.paymentId === chosen, can = p.remainingMinor > 0 && !p.refundUnderWay && !open && !unread && !own && !failed;
        return (
          <Pressable key={p.paymentId} testID={`payment-${p.paymentId}`} disabled={!can || sending} accessibilityRole="radio" accessibilityState={{ selected: on, disabled: !can || sending }}
            onPress={() => { setChosen(p.paymentId); setAmount(''); setSaid(null); }} style={[s.payment, on && s.on, !can && s.off]}>
            <Text style={s.amount}>{money(p.amountMinor, p.currency)} · {methodOf(p)}</Text>
            <Text style={s.small}>{whenOf(p)}</Text>
            <Text style={s.small}>Refunded {money(p.refundedMinor, p.currency)}{p.refundNotReportedMinor > 0 ? ` (${money(p.refundNotReportedMinor, p.currency)} of it not booked yet)` : ''}</Text>
            {p.paidOutsideMinor > 0 && <Text style={s.small}>Repaid another way: {outsideOf(p)}</Text>}
            {p.failedRefunds.map((f) => <Text key={f.refundId} style={s.error}>A refund of {money(f.amountMinor, p.currency)} failed{openAfter(f, p.currency)}.{f.refundedElsewhereSinceMinor > 0 ? ` ${money(f.refundedElsewhereSinceMinor, p.currency)} was refunded on another payment since.` : ''}</Text>)}
            <Text style={s.small}>Can still be refunded: {money(p.remainingMinor, p.currency)}{p.refundUnderWay ? ` · A refund of ${money(p.underWayMinor, p.currency)} is under way` : ''}{p.inPayout ? ' · In a payout to the Buddy' : ''}</Text>
          </Pressable>
        );
      })}
      {payment && (
        <>
          <TextInput style={s.input} value={amount} onChangeText={setAmount} editable={!sending} keyboardType="decimal-pad" placeholder={`Amount in ${payment.currency}`} placeholderTextColor={color.faint} accessibilityLabel="Amount to refund" />
          {amount !== '' && (minor === null || minor > payment.remainingMinor) && <Text style={s.error}>Enter an amount up to {money(payment.remainingMinor, payment.currency)}.</Text>}
          <Pressable testID="refund-payment" disabled={!ready} onPress={confirm} accessibilityRole="button" accessibilityState={{ disabled: !ready }} style={[s.button, !ready && s.off]}>
            <Text style={s.buttonText}>{sending ? 'Refunding…' : 'Refund this payment'}</Text>
          </Pressable>
        </>
      )}
      {!failed && payments && own && <Text style={s.small}>This is a booking of your own. Another administrator has to refund it.</Text>}
      {!failed && unread && <Pressable onPress={() => { void load(); }} accessibilityRole="button"><Text style={s.error}>This device cannot say whether a refund of this booking is still open, so nothing can be refunded here. Tap to try again.</Text></Pressable>}
      {open && !unread && (
        <>
          <Text style={s.error}>It is not known whether the refund of {money(open.amountMinor, open.currency)} was made. {own ? 'Another administrator has to ask again about it.' : 'Ask again about it before anything else is refunded. Asking again does not refund it twice.'}</Text>
          {!own && <Pressable testID="ask-again" disabled={sending} onPress={() => { void send(open, true); }} accessibilityRole="button" accessibilityState={{ disabled: sending }} style={[s.button, sending && s.off]}>
            <Text style={s.buttonText}>{sending ? 'Asking…' : 'Ask again'}</Text>
          </Pressable>}
        </>
      )}
      {said && <Text style={s.small} accessibilityLiveRegion="polite">{said}</Text>}
    </View>
  );
}

const s = StyleSheet.create({
  root: { gap: space.sm, marginTop: space.md },
  label: { fontFamily: 'Courier', fontSize: 10, fontWeight: '700', color: color.faint, letterSpacing: 1.5 },
  payment: { borderWidth: 1, borderColor: color.haze, borderRadius: radius.md, padding: space.md, gap: 2 },
  on: { borderColor: color.ink, borderWidth: 2 },
  off: { opacity: 0.5 },
  amount: { ...t.bodyStrong, color: color.ink },
  small: { ...t.small, color: color.mute },
  error: { ...t.small, color: '#EF4444' },
  input: { backgroundColor: color.haze, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: 8, ...t.body, color: color.ink },
  button: { backgroundColor: color.ink, borderRadius: radius.md, padding: space.md, alignItems: 'center' },
  buttonText: { ...t.bodyStrong, color: color.onInk },
});
