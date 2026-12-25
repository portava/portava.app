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
import { closeOpenRefund, keepOpenRefund, readOpenRefund, type OpenRefund } from '../../services/openRefund.ts'; import { staffErrorCopy } from '../../lib/errorCopy.ts'; import { codeLabel, tr, formatMinorUnits, joinSentences, sentenceGap } from '../../i18n/index.ts';
import { typedToMinor } from '../../lib/currencyDigits.ts'; import { commaList } from '../../lib/inLine.ts';
import { dayTime } from '../../lib/dateTime/dayTime.ts';

// The server counts in the smallest unit of the currency, and VND has none below the dong.
const money = (minor: number, currency: string) => formatMinorUnits(minor, currency);

/** What was typed, in minor units. Null where it is no amount of this currency, or nothing: a refund of nothing is none. */
export const toMinor = (text: string, currency: string): number | null => typedToMinor(text, currency) || null;

/** The server names a brand only for a card. */
const methodOf = (p: AdminBookingPayment) => (!p.method ? tr('buddyBooking.paymentMethodNotKnown') : p.method.brand ? tr('buddyBooking.cardOf', { brand: codeLabel(p.method.brand) }) : codeLabel(p.method.kind));
const whenOf = (p: AdminBookingPayment) => (p.paidAt ? tr('buddyBooking.paid', { dateTime: dayTime(p.paidAt) }) : tr('buddyBooking.startedTimePaymentNotKnown', { dateTime: dayTime(p.startedAt) }));
/** What was repaid another way, by what is known of it. */
const outsideOf = (p: AdminBookingPayment) => {
  const sure = p.confirmedOutsideMinor ?? 0, twice = p.perhapsTwiceMinor ?? 0, entered = p.paidOutsideMinor - sure - twice;
  return commaList([sure > 0 && tr('buddyBooking.amountConfirmed', { money: money(sure, p.currency) }), entered > 0 && tr('buddyBooking.amountEnteredNotConfirmed', { money: money(entered, p.currency) }),
    twice > 0 && tr('buddyBooking.amountPerhapsTwice', { money: money(twice, p.currency) })].filter((part): part is string => !!part));
};
/** What is open after a refund failed: owed, had whole or had in part. The traveller can have its money by bank transfer, and then it is not owed. */
const openAfter = (f: AdminBookingPayment['failedRefunds'][number]) => {
  const has = f.alreadyHasMinor ?? 0;
  return has <= 0 ? 'owed' : has >= f.amountMinor ? 'whole' : 'part';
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
    if (!r.ok) setFailed(r.error === 'forbidden' ? tr('buddyBooking.youMayNotSeePaymentsBooking') : staffErrorCopy(r.error, tr('buddyBooking.thePaymentsOfThisBookingCouldNotBeRead')));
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
      try { kept = await keepOpenRefund(bookingId, asked); } catch { setSaid(tr('buddyBooking.theRefundCouldNotNotedDeviceSo')); return; }
      if (kept.requestKey !== asked.requestKey) { setSaid(tr('buddyBooking.anotherRefundBookingHasNoAnswerYet')); return; }
      const r = await refundBookingPayment(bookingId, kept);
      if (refundIsAnswered(r, again)) {
        await closeOpenRefund(bookingId, kept.requestKey).catch(() => undefined);
        setSaid(staffErrorCopy(r.ok ? r.data?.message : r.error, r.ok ? tr('buddyBooking.theRefundAsked') : tr('buddyBooking.theRefundWasNotAccepted')));
      } else setSaid(r.ok ? null : staffErrorCopy(r.error, tr('buddyBooking.theRefundIsNotConfirmed')));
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
    const warning = failures.map((f) => `${sentenceGap()}${failedBeforeWords(f, f.currency)}`).join('');
    // The server asks for this figure back, so that nobody refunds this without knowing it (`already_has_money`).
    const has = payment.alreadyHasMinor ?? 0, onTop = has > 0 ? `${sentenceGap()}${tr('buddyBooking.refundComesOnTop', { money: money(has, payment.currency) })}` : '';
    const asked = { paymentId: payment.paymentId, amountMinor: minor, currency: payment.currency, seenRemainingMinor: payment.remainingMinor, seenFailedRefundIds: failures.map((f) => f.refundId), alreadyHasMinor: payment.alreadyHasMinor, requestKey: newKey() };
    Alert.alert(tr('buddyBooking.refundThisPayment'), tr('buddyBooking.ofThePaymentOf', { money: money(minor, payment.currency), money2: money(payment.amountMinor, payment.currency), methodOf: methodOf(payment), whenOf: whenOf(payment), warning: `${warning}${onTop}` }), [
      { text: tr('common.cancel'), style: 'cancel' }, { text: tr('buddyBooking.refund'), style: 'destructive', onPress: () => { void send(asked, false); } },
    ]);
  };

  return (
    <View style={s.root}>
      <Text style={s.label}>{tr('buddyBooking.payments')}</Text>
      {failed ? (
        <Pressable onPress={() => { void load(); }} accessibilityRole="button"><Text style={s.error}>{payments?.length ? tr('buddyBooking.belowWhatReadBeforeNothingCanRefunded', { failed }) : tr('buddyBooking.tapToTryAgain', { failed })}</Text></Pressable>
      ) : !payments ? <ActivityIndicator color={color.signal} /> : payments.length === 0 ? <Text style={s.small}>{tr('buddyBooking.noPaymentWasTaken')}</Text> : null}
      {payments?.map((p) => {
        const on = p.paymentId === chosen, can = p.remainingMinor > 0 && !p.refundUnderWay && !open && !unread && !own && !failed;
        return (
          <Pressable key={p.paymentId} testID={`payment-${p.paymentId}`} disabled={!can || sending} accessibilityRole="radio" accessibilityState={{ selected: on, disabled: !can || sending }}
            onPress={() => { setChosen(p.paymentId); setAmount(''); setSaid(null); }} style={[s.payment, on && s.on, !can && s.off]}>
            <Text style={s.amount}>{money(p.amountMinor, p.currency)} · {methodOf(p)}</Text>
            <Text style={s.small}>{whenOf(p)}</Text>
            <Text style={s.small}>{p.refundNotReportedMinor > 0 ? tr('buddyBooking.refundedNotBookedYet', { money: money(p.refundedMinor, p.currency), money2: money(p.refundNotReportedMinor, p.currency) }) : tr('buddyBooking.refunded', { money: money(p.refundedMinor, p.currency) })}</Text>
            {p.paidOutsideMinor > 0 && <Text style={s.small}>{tr('buddyBooking.repaidAnotherWay', { parts: outsideOf(p) })}</Text>}
            {p.failedRefunds.map((f) => <Text key={f.refundId} style={s.error}>{joinSentences(failedWords(f, p.currency), f.refundedElsewhereSinceMinor > 0 && tr('buddyBooking.refundedOnAnotherPaymentSince', { money: money(f.refundedElsewhereSinceMinor, p.currency) }))}</Text>)}
            <Text style={s.small}>{p.refundUnderWay ? p.inPayout ? tr('buddyBooking.canStillRefundedRefundUnderWayPayout', { money: money(p.remainingMinor, p.currency), money2: money(p.underWayMinor, p.currency) }) : tr('buddyBooking.canStillRefundedRefundUnderWay', { money: money(p.remainingMinor, p.currency), money2: money(p.underWayMinor, p.currency) }) : p.inPayout ? tr('buddyBooking.canStillRefundedPayoutBuddy', { money: money(p.remainingMinor, p.currency) }) : tr('buddyBooking.canStillBeRefunded', { money: money(p.remainingMinor, p.currency) })}</Text>
          </Pressable>
        );
      })}
      {payment && (
        <>
          <TextInput style={s.input} value={amount} onChangeText={setAmount} editable={!sending} keyboardType="decimal-pad" placeholder={tr('buddyBooking.amountIn', { currency: payment.currency })} placeholderTextColor={color.faint} accessibilityLabel={tr('buddyBooking.amountToRefund')} />
          {amount !== '' && (minor === null || minor > payment.remainingMinor) && <Text style={s.error}>{tr('buddyBooking.enterAmountUp', { money: money(payment.remainingMinor, payment.currency) })}</Text>}
          <Pressable testID="refund-payment" disabled={!ready} onPress={confirm} accessibilityRole="button" accessibilityState={{ disabled: !ready }} style={[s.button, !ready && s.off]}>
            <Text style={s.buttonText}>{sending ? tr('buddyBooking.refunding') : tr('buddyBooking.refundThisPayment2')}</Text>
          </Pressable>
        </>
      )}
      {!failed && payments && own && <Text style={s.small}>{tr('buddyBooking.thisBookingOwnAnotherAdministratorHas')}</Text>}
      {!failed && unread && <Pressable onPress={() => { void load(); }} accessibilityRole="button"><Text style={s.error}>{tr('buddyBooking.thisDeviceCannotSayWhetherRefundBooking')}</Text></Pressable>}
      {open && !unread && (
        <>
          <Text style={s.error}>{own ? tr('buddyBooking.itNotKnownWhetherRefundMadeAnother', { money: money(open.amountMinor, open.currency) }) : tr('buddyBooking.itNotKnownWhetherRefundMadeAsk', { money: money(open.amountMinor, open.currency) })}</Text>
          {!own && <Pressable testID="ask-again" disabled={sending} onPress={() => { void send(open, true); }} accessibilityRole="button" accessibilityState={{ disabled: sending }} style={[s.button, sending && s.off]}>
            <Text style={s.buttonText}>{sending ? tr('buddyBooking.asking') : tr('buddyBooking.askServerAgain')}</Text>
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
  input: { backgroundColor: color.haze, borderRadius: radius.sm, paddingHorizontal: space.md, paddingVertical: 8, ...t.body, lineHeight: undefined, minHeight: 44, color: color.ink },
  button: { backgroundColor: color.ink, borderRadius: radius.md, padding: space.md, alignItems: 'center' },
  buttonText: { ...t.bodyStrong, color: color.onInk },
});

/** openAfter() as a sentence, for the payment it belongs to. */
function failedWords(f: AdminBookingPayment['failedRefunds'][number], currency: string): string {
  const is = openAfter(f), said = { money: money(f.amountMinor, currency) };
  return is === 'owed' ? tr('buddyBooking.aRefundFailedMayStillOwed', said) : is === 'whole' ? tr('buddyBooking.refundFailedTravellerHasIt', said) : tr('buddyBooking.refundFailedTravellerHasPart', { ...said, has: money(f.alreadyHasMinor ?? 0, currency) });
}
/** And in the question before another refund, with what was refunded on another payment since. */
function failedBeforeWords(f: AdminBookingPayment['failedRefunds'][number], currency: string): string {
  const is = openAfter(f), since = f.refundedElsewhereSinceMinor > 0, said = { money: money(f.amountMinor, currency), money2: money(f.refundedElsewhereSinceMinor, currency), has: money(f.alreadyHasMinor ?? 0, currency) };
  if (is === 'owed') return since ? tr('buddyBooking.aRefundFailedBeforeMayStillOwed', said) : tr('buddyBooking.aRefundFailedBeforeMayStillOwed2', said);
  if (is === 'whole') return since ? tr('buddyBooking.refundFailedBeforeTravellerHasItRefunded', said) : tr('buddyBooking.refundFailedBeforeTravellerHasIt', said);
  return since ? tr('buddyBooking.refundFailedBeforeTravellerHasPartRefunded', said) : tr('buddyBooking.refundFailedBeforeTravellerHasPart', said);
}
