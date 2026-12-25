import { changeNotice, noReply, REPEAT_IS_SAFE } from '../../services/rentABuddyBookingErrors.ts'; import { ltrInput } from '../../i18n/direction.ts';
import { isTemporaryFailure } from '../../lib/refreshFailure.ts';
import React, { useCallback, useRef, useState } from 'react';
import { Alert, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import {
  appealServiceReview,
  getReviewRight,
  readSegmentSettlement,
  reportSegmentCash,
  type CashReport,
  type CashTransfer,
  type SegmentStatement,
  type ServiceReviewReceipt,
} from '../../services/rentABuddy.ts';
import { usePrivateSurfaceKey } from '../../hooks/usePrivateSurfaceKey.ts';
import { color, radius, space } from '../../theme/tokens.ts'; import { asTyped, codeLabel, codeText, formatMinorUnits, tr } from '../../i18n/index.ts';
import { dayTime } from '../../lib/dateTime/dayTime.ts';
import { SmallButton } from '../ui/SmallButton.tsx';
import { TextBox } from '../ui/TextBox.tsx';
import { TryAgain } from '../ui/TryAgain.tsx';
import { minorToTyped, typedToMinor } from '../../lib/currencyDigits.ts';

/** With the letters of the currency, "USD 40.00": the person may have typed another one than the booking has. */
const money = (minor: number, currency: string) => formatMinorUnits(minor, currency, { currencyDisplay: 'code' });
/** The most the server takes for one exchange. */
const MOST = 999_999_999;

function ReviewReceipt({ receipt, refresh }: { receipt: ServiceReviewReceipt; refresh: () => void }) {
  const [reason, setReason] = useState('');
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false); // a second tap can arrive before `busy` renders
  async function send() {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const result = await appealServiceReview(receipt.id, reason.trim());
      if (result.ok) refresh();
      else Alert.alert(...changeNotice(result, tr('buddyBooking.appealCouldNotFiled'), undefined, REPEAT_IS_SAFE));
      if (noReply(result)) refresh(); // a review has one appeal: the panel shows whether it was filed
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <View style={s.card}>
      <Text>
        {receipt.authored ? tr('buddyBooking.yourReview') : tr('buddyBooking.reviewOfYourService')} · {receipt.rating}/5
      </Text>
      {receipt.body && <Text>{receipt.body}</Text>}
      {receipt.appeal_state ? (
        <Text>{appealText(receipt.appeal_state)}</Text>
      ) : editing ? (
        <>
          <TextInput
            style={s.input}
            accessibilityLabel={tr('buddyBooking.reasonForAppeal')}
            placeholder={tr('buddyBooking.reasonForAppeal')}
            maxLength={2000}
            multiline
            value={reason}
            onChangeText={setReason}
          />
          <SmallButton label={tr('buddyBooking.submitAppeal')} disabled={busy || !reason.trim()} onPress={send} />
        </>
      ) : (
        <SmallButton label={tr('buddyBooking.appealThisReview')} onPress={() => setEditing(true)} />
      )}
    </View>
  );
}

function CashEntry({
  bookingId,
  transfer,
  currency,
  refresh,
}: {
  bookingId: string;
  transfer: CashTransfer;
  currency: string;
  refresh: () => void;
}) {
  const [amount, setAmount] = useState(transfer.mine ? minorToTyped(transfer.mine.amountMinor, transfer.mine.currency) : '');
  const [code, setCode] = useState(transfer.mine?.currency ?? currency);
  const [direction, setDirection] = useState<CashReport['direction']>(transfer.mine?.direction ?? 'to_buddy');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false); // a second tap can arrive before `busy` renders
  const amountMinor = /^[A-Z]{3}$/.test(code) ? typedToMinor(amount, code) : null;
  async function save() {
    if (saving.current || amountMinor === null) return;
    saving.current = true;
    setBusy(true);
    try {
      const result = await reportSegmentCash(bookingId, transfer.transferId, {
        amountMinor,
        currency: code,
        direction,
        revision: (transfer.mine?.revision ?? 0) + 1,
      });
      if (result.ok) refresh();
      else Alert.alert(...changeNotice(result, tr('buddyBooking.cashReportCouldNotSaved'), undefined, REPEAT_IS_SAFE));
      if (noReply(result)) refresh(); // the report carries its revision, so a repeat never counts twice
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <View style={s.card}>
      <Text>{transfer.mine ? tr('buddyBooking.updateYourCashReport') : tr('buddyBooking.recordCashExchanged')}</Text>
      <TextBox label={tr('buddyBooking.amount')} placeholder={asTyped('0.00')} keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
      <TextBox style={ltrInput()} label={tr('layover.currency')} placeholder={tr('buddyBooking.usd')} value={code} autoCapitalize="characters" autoCorrect={false} maxLength={3} onChangeText={setCode} />
      <View style={s.choices}>
        <SmallButton label={tr('buddyBooking.paidToTheBuddy')} selected={direction === 'to_buddy'} onPress={() => setDirection('to_buddy')} />
        <SmallButton label={tr('buddyBooking.paidBackToTheTraveler')} selected={direction === 'to_traveler'} onPress={() => setDirection('to_traveler')} />
      </View>
      <SmallButton
        label={tr('buddyBooking.saveMyCashReport')}
        onPress={save}
        disabled={busy || amountMinor === null || amountMinor > MOST}
      />
    </View>
  );
}

/** Only the two people on the booking may read this: another account on the same screen starts from nothing. */
export function ServiceReceiptPanel({ bookingId }: { bookingId: string }) {
  return <Receipts key={usePrivateSurfaceKey() + '/' + bookingId} bookingId={bookingId} />;
}

function Receipts({ bookingId }: { bookingId: string }) {
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion((v) => v + 1);
  const [review, setReview] = useState<{ eligible: boolean; reviews: ServiceReviewReceipt[] } | null>(null);
  const [settlement, setSettlement] = useState<{
    statement: SegmentStatement | null;
    transfers: CashTransfer[];
  } | null>(null);
  const [error, setError] = useState(false);
  const [extra, setExtra] = useState<string | null>(null);
  useFocusEffect(
    useCallback(() => {
      let active = true;
      setError(false);
      // Each read is independently authorized. A missing settlement does not hide review rights.
      void Promise.allSettled([getReviewRight(bookingId), readSegmentSettlement(bookingId)]).then(
        ([rights, finance]) => {
          if (!active) return;
          // A read without an answer says nothing about what was shown: it stays, above the retry.
          const unread = (read: typeof rights | typeof finance) => read.status === 'rejected' || isTemporaryFailure(read.value);
          setReview((was) => (rights.status === 'fulfilled' && rights.value.ok ? rights.value.data : unread(rights) ? was : null));
          setSettlement((was) => (finance.status === 'fulfilled' && finance.value.ok ? finance.value.data : unread(finance) ? was : null));
          setError(
            rights.status === 'rejected' ||
              !rights.value.ok ||
              finance.status === 'rejected' ||
              !finance.value.ok,
          );
        },
      );
      return () => {
        active = false;
      };
    }, [bookingId, version]),
  );
  const statement = settlement?.statement;
  const transfers = settlement?.transfers ?? [];
  // Both parties reporting the first exchange independently use the same stable identity.
  const entries = transfers.length ? transfers : [{ transferId: bookingId, mine: null }];
  return (
    <View style={s.section}>
      {review?.eligible && (
        <SmallButton
          label={tr('buddyBooking.leaveAReview2')}
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/review', params: { bookingId } })}
        />
      )}
      {review?.reviews?.map((r) => (
        <ReviewReceipt key={r.id} receipt={r} refresh={refresh} />
      ))}
      {statement && (
        <View style={s.card}>
          <Text style={s.title}>{tr('buddyBooking.serviceSettlement')}</Text>
          <Text>{codeLabel(statement.state)}</Text>
          {statement.currentPaymentState && statement.currentPaymentState !== 'current' && (
            <Text>{tr('buddyBooking.currentPaymentStatus', { currentPaymentState: codeText(statement.currentPaymentState) })}</Text>
          )}
          {statement.dueMinor != null && (
            <Text>{tr('buddyBooking.serviceAmount', { money: money(statement.dueMinor, statement.currency) })}</Text>
          )}
          <Text>{tr('buddyBooking.currentCardBalance', { money: money(statement.currentCardNetMinor ?? statement.cardNetMinor, statement.currency) })}</Text>
          <Text>{tr('buddyBooking.agreedCashBalance', { money: money(statement.cashNetMinor, statement.currency) })}</Text>
          {statement.nextUpdate && (
            <Text>{tr('buddyBooking.nextFinanceUpdate', { dateTime: dayTime(statement.nextUpdate) })}</Text>
          )}
          {!!statement.confirmedCorrectionCount && (
            <Text>{tr('buddyBooking.linkedPaymentCorrections', { confirmedCorrectionCount: statement.confirmedCorrectionCount })}</Text>
          )}
          {statement.state !== 'reconciled' && (
            <>
              {entries.map((t) => (
                <CashEntry
                  key={t.transferId + '/' + (t.mine?.revision ?? 0)}
                  transfer={t}
                  bookingId={bookingId}
                  currency={statement.currency}
                  refresh={refresh}
                />
              ))}
              {extra && !entries.some((t) => t.transferId === extra) && (
                <CashEntry
                  key={extra}
                  transfer={{ transferId: extra, mine: null }}
                  bookingId={bookingId}
                  currency={statement.currency}
                  refresh={refresh}
                />
              )}
              {transfers.length > 0 && (!extra || transfers.some((t) => t.transferId === extra)) && (
                <SmallButton
                  label={tr('buddyBooking.reportAnotherCompletedCashExchange')}
                  onPress={async () => {
                    const { uuid } = await import('expo-modules-core');
                    setExtra(uuid.v4());
                  }}
                />
              )}
            </>
          )}
          <SmallButton label={tr('buddyBooking.refreshSettlement')} onPress={refresh} />
        </View>
      )}
      {error && <Text accessibilityRole="alert" style={s.failed}>
        {review || settlement ? tr('buddyBooking.someCouldNotRefreshedMayOutDate') : tr('buddyBooking.reviewsReceiptsCouldNotBeLoaded')}
      </Text>}
      {error && <TryAgain onPress={refresh} />}
    </View>
  );
}
const s = StyleSheet.create({
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
  section: { gap: space.md },
  card: { padding: space.md, gap: space.sm, backgroundColor: color.paper, borderRadius: radius.md },
  input: { borderWidth: 1, borderColor: color.mute, borderRadius: radius.md, padding: space.sm },
  title: { fontWeight: '600' },
  failed: { textAlign: 'center' },
});

// The server says it of the review, not of the appeal: `upheld` is a review that stays.
const APPEALS: Record<string, string> = { pending: tr('buddyBooking.appealPending'), removed: tr('buddyBooking.appealReviewRemoved'), upheld: tr('buddyBooking.appealReviewKept') };
const appealText = (state: string) => APPEALS[state] ?? tr('buddyBooking.appeal', { appealstate: codeText(state) });
