/**
 * What was paid for a booking, and support's refund of one of the payments (owner, 2026-12-22):
 *
 *   "Require explicit payment selection before issuing a refund. Show payment date, method, amount and remaining
 *    refundable balance."
 *
 * Nothing is chosen beforehand, also where there is only one payment. The server decides whether the refund may be made.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native'; import { Check, RefreshCw } from 'lucide-react-native';
import { brand, corner } from '../../theme/brand.ts'; import { icon } from '../../theme/tokens.ts'; import { AdminButton, AdminField, AdminLine, AdminLoading, AdminNotice, adminLook } from '../admin/AdminKit.tsx';
import { listBookingPayments, refundBookingPayment, refundIsAnswered, type AdminBookingPayment } from '../../services/rentABuddyAdmin.ts';
import { closeOpenRefund, keepOpenRefund, readOpenRefund, type OpenRefund } from '../../services/openRefund.ts';
import { formatMinorUnits, typedToMinor } from '../../lib/currencyDigits.ts'; import { staffErrorCopy } from '../../lib/errorCopy.ts';
import { dayTime } from '../../lib/dateTime/dayTime.ts';
import { webState } from '../../lib/spokenOnWeb.ts';

const money = (minor: number, currency: string) => formatMinorUnits(minor, currency, 'en');

/** What was typed, in minor units. Null where it is no amount of this currency, or nothing: a refund of nothing is none. */
export const toMinor = (text: string, currency: string): number | null => typedToMinor(text, currency) || null;

const words = (code: string) => code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const methodOf = (p: AdminBookingPayment) => (!p.method ? 'Payment method not known' : p.method.brand ? `${words(p.method.brand)} ${p.method.kind}` : words(p.method.kind));
const whenOf = (p: AdminBookingPayment) => (p.paidAt ? `Paid ${dayTime(p.paidAt)}` : `Started ${dayTime(p.startedAt)}, time of payment not known`);
/** What was repaid another way, by what is known of it. */
const outsideOf = (p: AdminBookingPayment) => {
  const sure = p.confirmedOutsideMinor ?? 0, twice = p.perhapsTwiceMinor ?? 0, entered = p.paidOutsideMinor - sure - twice;
  return [sure > 0 && `${money(sure, p.currency)} confirmed`, entered > 0 && `${money(entered, p.currency)} entered but not confirmed`,
    twice > 0 && `${money(twice, p.currency)} that the traveler may have twice, because that refund went through after all`].filter(Boolean).join(', ');
};
/** What is open after a refund failed. The traveller can have its money by bank transfer, and then it is not owed. */
const openAfter = (f: AdminBookingPayment['failedRefunds'][number], currency: string) => {
  const has = f.alreadyHasMinor ?? 0;
  return has <= 0 ? ' and may still be owed' : has >= f.amountMinor ? ', but the traveler has that money by bank transfer' : `. The traveler has ${money(has, currency)} of it by bank transfer, and the rest may still be owed`;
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
  const ready = payment !== null && minor !== null && minor <= payment.remainingMinor && !sending; const wrong = payment !== null && amount !== '' && (minor === null || minor > payment.remainingMinor);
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
    const has = payment.alreadyHasMinor ?? 0, onTop = has > 0 ? ` This refund comes on top of the ${money(has, payment.currency)} that the traveler already has by bank transfer.` : '';
    const asked = { paymentId: payment.paymentId, amountMinor: minor, currency: payment.currency, seenRemainingMinor: payment.remainingMinor, seenFailedRefundIds: failures.map((f) => f.refundId), alreadyHasMinor: payment.alreadyHasMinor, requestKey: newKey() };
    Alert.alert('Refund this payment?', `${money(minor, payment.currency)} of the payment of ${money(payment.amountMinor, payment.currency)}. ${methodOf(payment)}. ${whenOf(payment)}.${warning}${onTop}`, [
      { text: 'Cancel', style: 'cancel' }, { text: 'Refund', style: 'destructive', onPress: () => { void send(asked, false); } },
    ]);
  };

  return (
    <View style={s.root}>
      <Text accessibilityRole="header" style={adminLook.title}>Payments</Text>
      {failed ? (
        <AdminNotice alert tone="bad" action={<AdminButton icon={RefreshCw} label="Try again" accessibilityLabel="Try again. Read the payments" onPress={() => { void load(); }} style={s.again} />}>
          {`${failed}${payments?.length ? ' Below is what was read before, and nothing can be refunded from it.' : ''}`}
        </AdminNotice>
      ) : !payments ? <AdminLoading rows={2} label="Loading the payments" /> : payments.length === 0 ? <Text style={adminLook.body}>No payment was taken.</Text> : null}
      {payments?.map((p) => {
        const on = p.paymentId === chosen, can = p.remainingMinor > 0 && !p.refundUnderWay && !open && !unread && !own && !failed;
        return (
          <Pressable key={p.paymentId} testID={`payment-${p.paymentId}`} disabled={!can || sending} accessibilityRole="radio" accessibilityState={{ selected: on, disabled: !can || sending }} {...webState({ selected: on, disabled: !can || sending }, 'radio')}
            onPress={() => { setChosen(p.paymentId); setAmount(''); setSaid(null); }} style={({ pressed }) => [s.payment, on && s.on, pressed && s.pressed]}>
            <View style={s.head}>
              <Text style={[adminLook.title, s.amount]}>{money(p.amountMinor, p.currency)} · {methodOf(p)}</Text>
              {/* A payment that cannot be chosen keeps its words in full ink, and has no mark to press. */}
              {can && <View style={[s.mark, on && s.marked]}>{on && <Check size={15} color={brand.paper} strokeWidth={3} />}</View>}
            </View>
            <Text style={adminLook.meta}>{whenOf(p)}</Text>
            <Text style={adminLook.meta}>Refunded {money(p.refundedMinor, p.currency)}{p.refundNotReportedMinor > 0 ? ` (${money(p.refundNotReportedMinor, p.currency)} of it not booked yet)` : ''}</Text>
            {p.paidOutsideMinor > 0 && <Text style={adminLook.meta}>Repaid another way: {outsideOf(p)}</Text>}
            {p.failedRefunds.map((f) => <AdminLine key={f.refundId} tone="bad">A refund of {money(f.amountMinor, p.currency)} failed{openAfter(f, p.currency)}.{f.refundedElsewhereSinceMinor > 0 ? ` ${money(f.refundedElsewhereSinceMinor, p.currency)} was refunded on another payment since.` : ''}</AdminLine>)}
            <Text style={adminLook.bodyStrong}>Can still be refunded: {money(p.remainingMinor, p.currency)}</Text>
            {p.refundUnderWay && <AdminLine>{`A refund of ${money(p.underWayMinor, p.currency)} is under way`}</AdminLine>}
            {p.inPayout && <Text style={adminLook.meta}>In a payout to the Buddy</Text>}
          </Pressable>
        );
      })}
      {payment && (
        <>
          <AdminField draft label="Amount to refund" hint={wrong ? undefined : `In ${payment.currency}, up to ${money(payment.remainingMinor, payment.currency)}`} value={amount} onChangeText={setAmount} editable={!sending} keyboardType="decimal-pad"
            error={wrong ? `Enter an amount up to ${money(payment.remainingMinor, payment.currency)}.` : null} />
          <AdminButton large tone="primary" testID="refund-payment" disabled={!ready} busy={sending} label={sending ? 'Refunding…' : 'Refund this payment'} onPress={confirm} />
        </>
      )}
      {!failed && payments && own && <AdminNotice>This is a booking of your own. Another administrator has to refund it.</AdminNotice>}
      {!failed && unread && (
        <AdminNotice alert tone="bad" action={<AdminButton icon={RefreshCw} label="Try again" accessibilityLabel="Try again. Ask this device about open refunds" onPress={() => { void load(); }} style={s.again} />}>
          This device cannot say whether a refund of this booking is still open, so nothing can be refunded here.
        </AdminNotice>
      )}
      {open && !unread && (
        <AdminNotice tone="warn" action={own ? undefined : <AdminButton testID="ask-again" icon={RefreshCw} disabled={sending} busy={sending} label={sending ? 'Asking…' : 'Ask again'} onPress={() => { void send(open, true); }} style={s.again} />}>
          {`It is not known whether the refund of ${money(open.amountMinor, open.currency)} was made. ${own ? 'Another administrator has to ask again about it.' : 'Ask again about it before anything else is refunded. Asking again does not refund it twice.'}`}
        </AdminNotice>
      )}
      {said && <AdminNotice polite>{said}</AdminNotice>}
    </View>
  );
}

const s = StyleSheet.create({
  root: { gap: 12, marginTop: 8 },
  // The ring is always there, so that a choice moves nothing.
  payment: { backgroundColor: brand.soft, borderRadius: corner.tile, borderWidth: 2, borderColor: brand.soft, paddingHorizontal: 16, paddingVertical: 16, gap: 4 },
  on: { borderColor: brand.ink },
  pressed: { opacity: 0.85 },
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  amount: { flex: 1 },
  mark: { width: icon.s24, height: icon.s24, borderRadius: icon.s24 / 2, borderWidth: 2, borderColor: brand.secondary, alignItems: 'center', justifyContent: 'center' },
  marked: { borderColor: brand.ink, backgroundColor: brand.ink },
  again: { alignSelf: 'flex-start', marginTop: 8 },
});
