import { changeNotice, noReply, REPEAT_IS_SAFE } from '../../services/rentABuddyBookingErrors.ts';
import { isTemporaryFailure } from '../../lib/refreshFailure.ts';
import React, { useCallback, useRef, useState } from 'react';
import { Alert, StyleSheet, View } from 'react-native';
import { Star } from 'lucide-react-native';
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
import { brand, corner } from '../../theme/brand.ts';
import { dayTime } from '../../lib/dateTime/dayTime.ts';
import { SettingsButton } from '../settings/SettingsUI.tsx';
import { Choices, FieldBox } from './BookingForm.tsx';
import { Heading, Line, PriceLine, Words } from './BookingKit.tsx';
import { TryAgain } from '../ui/TryAgain.tsx';
import { formatMinorUnits, minorToTyped, typedToMinor } from '../../lib/currencyDigits.ts';

const money = (minor: number, currency: string) => formatMinorUnits(minor, currency, 'en', 'code');
const words = (code: string) => code.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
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
      else Alert.alert(...changeNotice(result, 'Appeal could not be filed', undefined, REPEAT_IS_SAFE));
      if (noReply(result)) refresh(); // a review has one appeal: the panel shows whether it was filed
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  return (
    <View style={s.card}>
      <Line icon={Star}>{receipt.authored ? 'Your review' : 'Review of your service'} · {receipt.rating}/5</Line>
      {receipt.body && <Words>{receipt.body}</Words>}
      {receipt.appeal_state ? (
        <Words as="strong">Appeal · {receipt.appeal_state.replace(/_/g, ' ')}</Words>
      ) : editing ? (
        <>
          <FieldBox
            style={s.many}
            accessibilityLabel="Reason for appeal"
            placeholder="Reason for appeal"
            maxLength={2000}
            multiline
            value={reason}
            onChangeText={setReason}
          />
          <SettingsButton tone="ink" label="Submit appeal" disabled={busy || !reason.trim()} onPress={send} />
        </>
      ) : (
        <SettingsButton tone="paper" label="Appeal this review" onPress={() => setEditing(true)} />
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
      else Alert.alert(...changeNotice(result, 'Cash report could not be saved', undefined, REPEAT_IS_SAFE));
      if (noReply(result)) refresh(); // the report carries its revision, so a repeat never counts twice
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return (
    <View style={s.card}>
      <Words as="strong">{transfer.mine ? 'Update your cash report' : 'Record the cash you exchanged'}</Words>
      <FieldBox label="Amount" placeholder="0.00" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
      <FieldBox label="Currency" placeholder="USD" value={code} autoCapitalize="characters" autoCorrect={false} maxLength={3} onChangeText={setCode} />
      <Choices paper options={[{ key: 'to_buddy' as const, label: 'Paid to the Buddy' }, { key: 'to_traveler' as const, label: 'Paid back to the traveler' }]} chosen={direction} onPick={setDirection} />
      <SettingsButton
        tone="ink"
        busy={busy}
        label="Save my cash report"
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
        <SettingsButton
          tone="ink"
          label="Leave a review"
          onPress={() => router.push({ pathname: '/(rent-a-buddy)/review', params: { bookingId } })}
        />
      )}
      {review?.reviews?.map((r) => (
        <ReviewReceipt key={r.id} receipt={r} refresh={refresh} />
      ))}
      {statement && (
        <View style={s.settlement}>
          <Heading>Service settlement</Heading>
          <Words as="lead">{words(statement.state)}</Words>
          {statement.currentPaymentState && statement.currentPaymentState !== 'current' && (
            <Words as="strong">Current payment status · {statement.currentPaymentState.replace(/_/g, ' ')}</Words>
          )}
          <View style={s.lines}>
            {statement.dueMinor != null && (
              <PriceLine label="Service amount" value={money(statement.dueMinor, statement.currency)} />
            )}
            <PriceLine label="Current card balance" value={money(statement.currentCardNetMinor ?? statement.cardNetMinor, statement.currency)} />
            <PriceLine label="Agreed cash balance" value={money(statement.cashNetMinor, statement.currency)} />
            {!!statement.confirmedCorrectionCount && (
              <PriceLine label="Linked payment corrections" value={String(statement.confirmedCorrectionCount)} />
            )}
          </View>
          {statement.nextUpdate && (
            <Words as="quiet">Next Finance update · {dayTime(statement.nextUpdate)}</Words>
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
                <SettingsButton
                  label="Report another completed cash exchange"
                  onPress={async () => {
                    const { uuid } = await import('expo-modules-core');
                    setExtra(uuid.v4());
                  }}
                />
              )}
            </>
          )}
          <SettingsButton label="Refresh settlement" onPress={refresh} />
        </View>
      )}
      {error && <Words as="strong" accessibilityRole="alert">
        {review || settlement ? 'Some of this could not be refreshed and may be out of date.' : 'Reviews and receipts of this booking could not be loaded.'}
      </Words>}
      {error && <View style={s.again}><TryAgain onPress={refresh} /></View>}
    </View>
  );
}
const s = StyleSheet.create({
  section: { gap: 14 },
  card: { padding: 20, gap: 12, backgroundColor: brand.soft, borderRadius: corner.card },
  settlement: { gap: 14, marginTop: 26 },
  lines: { gap: 6 },
  many: { minHeight: 104 },
  again: { alignItems: 'flex-start' },
});
