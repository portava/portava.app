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
import { listBookingPayments, refundBookingPayment, type AdminBookingPayment } from '../../services/rentABuddyAdmin.ts';

const format = (currency: string) => new Intl.NumberFormat('en', { style: 'currency', currency });
const digitsOf = (currency: string) => format(currency).resolvedOptions().maximumFractionDigits ?? 2;
const money = (minor: number, currency: string) => format(currency).format(minor / 10 ** digitsOf(currency));

/** What was typed, in minor units. Null where it is no amount of this currency. */
export function toMinor(text: string, currency: string): number | null {
  const digits = digitsOf(currency), m = /^(\d{1,9})(?:\.(\d+))?$/.exec(text.trim());
  if (!m || (m[2]?.length ?? 0) > digits) return null;
  const minor = Number(m[1] + (m[2] ?? '').padEnd(digits, '0'));
  return minor > 0 ? minor : null;
}

const words = (code: string) => code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const methodOf = (p: AdminBookingPayment) => (!p.method ? 'Payment method not known' : p.method.brand ? `${words(p.method.brand)} ${p.method.kind}` : words(p.method.kind));
const whenOf = (p: AdminBookingPayment) => (p.paidAt ? `Paid ${new Date(p.paidAt).toLocaleString()}` : `Started ${new Date(p.startedAt).toLocaleString()}, time of payment not known`);
const newKey = () => `refund-${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`}`;

export function BookingRefundPanel({ bookingId }: { bookingId: string }) {
  const [payments, setPayments] = useState<AdminBookingPayment[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [amount, setAmount] = useState('');
  const [sending, setSending] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  // One key for one decision: asked again after a lost answer it is the same refund, and another payment or amount is a new one.
  const decision = useRef<{ what: string; key: string } | null>(null);

  const load = useCallback(async () => {
    setFailed(null);
    const r = await listBookingPayments(bookingId);
    if (r.ok) setPayments(r.data.payments);
    else setFailed(r.error === 'forbidden' ? 'You may not see the payments of this booking.' : r.error);
  }, [bookingId]);
  useEffect(() => { void load(); }, [load]);

  const payment = payments?.find((p) => p.paymentId === chosen) ?? null;
  const minor = payment ? toMinor(amount, payment.currency) : null;
  const ready = payment !== null && minor !== null && minor <= payment.remainingMinor && !sending;

  const send = async (p: AdminBookingPayment, amountMinor: number) => {
    const what = `${p.paymentId}:${amountMinor}`;
    if (decision.current?.what !== what) decision.current = { what, key: newKey() };
    setSending(true);
    setSaid(null);
    const r = await refundBookingPayment(bookingId, { paymentId: p.paymentId, amountMinor, requestKey: decision.current.key });
    setSending(false);
    setSaid(r.ok ? r.data?.message ?? 'The refund was asked for.' : r.error);
    if (!r.ok) return;
    decision.current = null;
    setChosen(null);
    setAmount('');
    await load();
  };
  const confirm = () => {
    if (!payment || minor === null) return;
    Alert.alert('Refund this payment?', `${money(minor, payment.currency)} of the payment of ${money(payment.amountMinor, payment.currency)}. ${methodOf(payment)}. ${whenOf(payment)}.`, [
      { text: 'Cancel', style: 'cancel' }, { text: 'Refund', style: 'destructive', onPress: () => { void send(payment, minor); } },
    ]);
  };

  return (
    <View style={s.root}>
      <Text style={s.label}>PAYMENTS</Text>
      {failed ? (
        <Pressable onPress={() => { void load(); }} accessibilityRole="button"><Text style={s.error}>{failed} Tap to try again.</Text></Pressable>
      ) : !payments ? <ActivityIndicator color={color.signal} /> : payments.length === 0 ? <Text style={s.small}>No payment was taken.</Text> : null}
      {!failed && payments?.map((p) => {
        const on = p.paymentId === chosen, can = p.remainingMinor > 0 && !p.refundUnderWay;
        return (
          <Pressable key={p.paymentId} testID={`payment-${p.paymentId}`} disabled={!can || sending} accessibilityRole="radio" accessibilityState={{ selected: on, disabled: !can || sending }}
            onPress={() => { setChosen(p.paymentId); setAmount(''); setSaid(null); }} style={[s.payment, on && s.on, !can && s.off]}>
            <Text style={s.amount}>{money(p.amountMinor, p.currency)} · {methodOf(p)}</Text>
            <Text style={s.small}>{whenOf(p)}</Text>
            <Text style={s.small}>Refunded {money(p.refundedMinor, p.currency)}{p.paidOutsideMinor > 0 ? ` · Repaid another way ${money(p.paidOutsideMinor, p.currency)}` : ''}</Text>
            <Text style={s.small}>Can still be refunded: {money(p.remainingMinor, p.currency)}{p.refundUnderWay ? ' · A refund is under way' : ''}{p.inPayout ? ' · In a payout to the Buddy' : ''}</Text>
          </Pressable>
        );
      })}
      {!failed && payment && (
        <>
          <TextInput style={s.input} value={amount} onChangeText={setAmount} editable={!sending} keyboardType="decimal-pad" placeholder={`Amount in ${payment.currency}`} placeholderTextColor={color.faint} accessibilityLabel="Amount to refund" />
          {amount !== '' && (minor === null || minor > payment.remainingMinor) && <Text style={s.error}>Enter an amount up to {money(payment.remainingMinor, payment.currency)}.</Text>}
          <Pressable testID="refund-payment" disabled={!ready} onPress={confirm} accessibilityRole="button" accessibilityState={{ disabled: !ready }} style={[s.button, !ready && s.off]}>
            <Text style={s.buttonText}>{sending ? 'Refunding…' : 'Refund this payment'}</Text>
          </Pressable>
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
