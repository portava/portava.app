/** Trail payments that somebody has to settle: asking to cancel one that has no outcome, closing the case of one that was taken, and recording money that was sent back by hand. */
import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';
import { canClose, cancelTrailPayment, closeTrailPayment, correctReturnedByHand, isCaseReference, listReturnedByHand, listTrailPayments, reasonsOf, recordReturnedByHand, type OpenTrailPayment, type ReturnedByHand } from '../../src/services/adminTrailPayments.ts';
import { useSession } from '../../src/context/SessionContext';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import { displayAmount, minorAmount } from '../../src/features/eventMenu/api.ts';
import { newClientEventId } from '../../src/services/clientEventId.ts';
import { AdminButton, AdminEmpty, AdminError, AdminHeader, AdminLoading, adminStyles as a } from '../../src/components/admin/AdminConsoleParts';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; rows: OpenTrailPayment[]; next: string | null };
type Said = string | { error: string };
/** The amount in minor units, or null while it is not one. Never more than was charged. */
const amountOf = (text: string, row: OpenTrailPayment) => {
  try { const minor = minorAmount(text, row.currency); return minor > 0 && minor <= row.amount ? minor : null; } catch { return null; }
};
const stillOwed = (minor: number, currency: string) => minor ? `${currency} ${displayAmount(minor, currency)} still has to go back to the payer.` : 'Nothing more has to go back for a refund.';
/** What the processor said to a request to cancel. Only its own 'canceled' is called cancelled. */
const cancelled = (state: string) => state === 'withdrawn' ? 'The payment is cancelled. It was never sent to the card processor.'
  : state === 'canceled' ? 'The card processor confirmed it: the payment is cancelled and the hold is released.'
  : ['captured', 'partially_captured', 'refunded', 'partially_refunded'].includes(state) ? 'This payment was charged before it could be cancelled. It takes a refund.'
  : 'The request was recorded. The payment is not confirmed as cancelled. The release is tried again every minute.';

export default function AdminTrailPaymentsScreen() {
  const pending = useRequireAdmin();
  const { isAuthed, role, userId } = useSession();
  const scope = usePrivateSurfaceKey();
  if (pending) return <ActivityIndicator accessibilityLabel="Checking admin access" />;
  if (!isAuthed || role !== 'admin') return null;
  const operator = captureMessagingOwnerRequest();
  if (!operator || operator.ownerId !== userId) return <AdminHeader title="Reopen the Trail payments" />;
  return <TrailPaymentQueue key={scope} operator={operator} />;
}

function TrailPaymentQueue({ operator }: { operator: MessagingOwnerRequest }) {
  const insets = useSafeAreaInsets();
  const owner = useRef(operator).current;
  const round = useRef(0), sending = useRef(false);
  const [data, setData] = useState<Load>({ state: 'loading' });
  const [cases, setCases] = useState<Record<string, string>>({});
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [returns, setReturns] = useState<{ rows: ReturnedByHand[]; next: string | null } | null>(null);
  // The same money sent again after a lost answer keeps its entry, so that it counts once.
  const entries = useRef<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; failed: boolean } | null>(null);

  const load = useCallback(async (after: string | null = null, keep: OpenTrailPayment[] = []) => {
    const mine = ++round.current, isCurrent = () => round.current === mine && owner.isCurrent();
    if (!after) setData({ state: 'loading' });
    const result = await listTrailPayments(after, { owner, isCurrent });
    if (isCurrent()) setData(result.ok ? { state: 'ready', rows: [...keep, ...result.data.payments], next: result.data.next } : { state: 'error', message: result.error });
  }, [owner]);
  usePrivateFocusEffect(useCallback(() => {
    void load();
    return () => { round.current++; setData({ state: 'loading' }); setCases({}); setAmounts({}); setReturns(null); setSaid(null); };
  }, [load]));

  /** One tap sends one request. What is shown afterwards is read again, never worked out from the answer. */
  async function send(key: string, request: (reference: string, session: { owner: MessagingOwnerRequest; isCurrent: () => boolean }) => Promise<Said>) {
    const reference = cases[key]?.trim() ?? '';
    if (sending.current || !isCaseReference(reference) || !owner.isCurrent()) return;
    const mine = round.current, session = { owner, isCurrent: () => round.current === mine && owner.isCurrent() };
    sending.current = true; setBusy(true); setSaid(null);
    try {
      const text = await request(reference, session);
      if (!session.isCurrent()) return;
      setSaid(typeof text === 'string' ? { text, failed: false } : { text: `Not confirmed: ${text.error}`, failed: true });
      setReturns(null);
      await load();
    } finally {
      sending.current = false;
      if (owner.isCurrent()) setBusy(false);
    }
  }
  const act = (row: OpenTrailPayment) => send(row.instruction, (reference, session) => row.taken
    ? closeTrailPayment(row.instruction, reference, row.seen, session).then(r => r.ok ? 'The case is closed. No money moved.' : { error: r.error })
    : cancelTrailPayment(row.instruction, reference, session).then(r => r.ok ? cancelled(r.data.state) : { error: r.error }));
  const record = (row: OpenTrailPayment, minor: number) => send(row.instruction, (reference, session) => {
    const key = `${row.instruction}:${reference}:${minor}`, entry = entries.current[key] ??= newClientEventId(), money = `${row.currency} ${displayAmount(minor, row.currency)}`;
    return recordReturnedByHand(row.instruction, { entry, case: reference, amount_minor: minor }, session).then(r => {
      if (!r.ok) return { error: r.error };
      delete entries.current[key];
      if (!minor) return `Recorded: nothing was sent back by hand. ${r.data.owed ? stillOwed(r.data.owed, row.currency) : 'The payer can ask for the refund now.'}`;
      return (r.data.entry === entry ? `Recorded: ${money} was sent back by hand. ` : `${money} was on record under this case already, and counts once. If you sent it a second time, record that under another case. `) + stillOwed(r.data.owed, row.currency);
    });
  });
  const correct = (row: ReturnedByHand) => send(row.entry, (reference, session) => correctReturnedByHand(row.entry, reference, session)
    .then(r => r.ok ? `The entry is corrected and counts no longer. ${stillOwed(r.data.owed, row.currency)}` : { error: r.error }));
  async function showReturns(before: string | null = null) {
    const mine = round.current, session = { owner, isCurrent: () => round.current === mine && owner.isCurrent() };
    const result = await listReturnedByHand(before, session);
    if (!session.isCurrent()) return;
    if (result.ok) setReturns(old => ({ rows: [...(before && old ? old.rows : []), ...result.data.returns], next: result.data.next }));
    else setSaid({ text: result.error, failed: true });
  }

  return (
    <View style={[a.screen, { paddingTop: insets.top }]}>
      <AdminHeader title="Trail payments" subtitle="Payments that somebody has to settle" />
      <ScrollView contentContainerStyle={a.body} refreshControl={<RefreshControl refreshing={false} onRefresh={() => { if (!sending.current) void load(); }} />}>
        <View style={a.card}>
          <Text style={a.meta}>Asking to cancel ends a payment that has no outcome yet. It counts as cancelled only when the card processor confirms it.</Text>
          <Text style={a.meta}>Closing a case takes a paid one off this list, unless money still has to go back. It moves no money, refunds nobody and allows no new charge. It comes back when something else has to be settled.</Text>
          <Text style={a.meta}>Check the processor and the bank dispute status before returning money. If either outcome is uncertain, pause and reconcile the payment.</Text>
          <Text style={a.meta}>Record any money already returned before closing the case. Closing alone does not record a return or prevent a late refund.</Text>
          <Text style={a.meta}>If the carrier credits money after that, nothing is refunded until you say what already went back by hand.</Text>
        </View>
        {said && <Text style={said.failed ? a.formError : a.notice} accessibilityRole={said.failed ? 'alert' : undefined} accessibilityLiveRegion="polite" testID="trail-payment-said">{said.text}</Text>}
        {data.state === 'loading' && <AdminLoading testID="trail-payments-loading" />}
        {data.state === 'error' && <AdminError message={data.message} onRetry={() => void load()} testID="trail-payments-error" />}
        {data.state === 'ready' && data.rows.length === 0 && <AdminEmpty message="No Trail payment waits for anybody." testID="trail-payments-empty" />}
        {data.state === 'ready' && data.rows.map(row => {
          const reference = cases[row.instruction] ?? '', typed = amounts[row.instruction] ?? '', minor = amountOf(typed, row);
          return (
            <View key={row.instruction} style={a.card} testID={`trail-payment-${row.instruction}`}>
              <Text style={a.cardTitle}>{row.provider} · {row.currency} {displayAmount(row.amount, row.currency)}</Text>
              {reasonsOf(row).map(why => <Text key={why} style={a.formError}>{why}</Text>)}
              {row.taken && row.dispute_open !== false && (
                <Text style={a.formError} accessibilityRole="alert">
                  {row.dispute_open ? 'A bank dispute is open.' : 'Bank dispute status is unavailable.'} Check with the processor before sending money. Record only money already returned.
                </Text>
              )}
              {row.return_owed > 0 && <Text style={a.meta}>{stillOwed(row.return_owed, row.currency)}</Text>}
              {row.returned_outside > 0 && <Text style={a.meta}>{row.currency} {displayAmount(row.returned_outside, row.currency)} is on record as sent back by hand.</Text>}
              <Text style={a.mono} selectable>Payment {row.instruction}</Text>
              <Text style={a.mono} selectable>Trip {row.trip}</Text>
              <Text style={a.mono} selectable>Payer {row.payer}</Text>
              <Text style={a.meta}>{row.last_verified ? `The processor last said “${row.last_verified.state.replace(/_/g, ' ')}”, ${new Date(row.last_verified.at).toLocaleString()}` : 'The processor has not confirmed this payment yet'}
                {row.release_tries ? ` · Release tried ${row.release_tries} times` : ''}</Text>
              {row.taken && row.refund_unanswered && <Text style={a.meta}>The refund may still go through. Do not send another payment while the outcome is unknown, even after closing the case.</Text>}
              {row.taken && (row.refund_accepted || row.refund_after_close) && <Text style={a.meta}>Do not send this money yourself: the refund is at the card processor, and closing the case does not stop it. Ask the processor how it ended, and to send its result again.</Text>}
              {row.taken && row.refund_waiting && <Text style={a.meta}>A refund was asked for or sent again a short time ago and may be on its way. Do not send the money yourself. The case can be closed later, at the latest in an hour.</Text>}
              {!!row.case_closed_ref && <Text style={a.meta}>Closed before, case {row.case_closed_ref}</Text>}
              {!!row.operator_case && <Text style={a.meta}>A cancellation was asked for before, case {row.operator_case}</Text>}
              <TextInput style={a.input} accessibilityLabel="Case reference" placeholder="Case reference, for example CASE-123" autoCapitalize="none" autoCorrect={false} value={reference} editable={!busy}
                onChangeText={value => setCases(old => ({ ...old, [row.instruction]: value }))} testID={`trail-payment-case-${row.instruction}`} />
              {(!row.taken || canClose(row)) && <AdminButton label={row.taken ? 'Close case' : 'Ask to cancel'} disabled={busy || !isCaseReference(reference.trim())} testID={`trail-payment-act-${row.instruction}`} onPress={() => void act(row)} />}
              {row.taken && !row.returned_twice && <>
                <TextInput style={a.input} accessibilityLabel={`Amount sent back by hand, in ${row.currency}`} placeholder={`Amount you sent back, in ${row.currency}`} keyboardType="decimal-pad" value={typed} editable={!busy}
                  onChangeText={value => setAmounts(old => ({ ...old, [row.instruction]: value }))} testID={`trail-payment-amount-${row.instruction}`} />
                {minor !== null && row.return_owed > 0 && minor > row.return_owed && <Text style={a.formError}>This is more than what still has to go back.</Text>}
                <AdminButton label="Record money sent back" disabled={busy || minor === null || !isCaseReference(reference.trim())} testID={`trail-payment-record-${row.instruction}`} onPress={() => { if (minor !== null) void record(row, minor); }} />
                {row.credit_held && <AdminButton label="Nothing was sent back by hand" disabled={busy || !isCaseReference(reference.trim())} testID={`trail-payment-nothing-${row.instruction}`} onPress={() => void record(row, 0)} />}
              </>}
            </View>
          );
        })}
        {data.state === 'ready' && data.next && <AdminButton label="Show more" disabled={busy} onPress={() => void load(data.next, data.rows)} testID="trail-payments-more" />}
        {data.state === 'ready' && !returns && <AdminButton label="Show money sent back by hand" disabled={busy} onPress={() => void showReturns()} testID="trail-returns-show" />}
        {data.state === 'ready' && returns?.rows.length === 0 && <AdminEmpty message="No money is on record as sent back by hand." testID="trail-returns-empty" />}
        {data.state === 'ready' && returns?.rows.map(row => {
          const reference = cases[row.entry] ?? '';
          return (
            <View key={row.entry} style={a.card} testID={`trail-return-${row.entry}`}>
              <Text style={a.cardTitle}>{row.provider} · {row.amount ? `${row.currency} ${displayAmount(row.amount, row.currency)} sent back by hand` : 'Nothing was sent back by hand'}</Text>
              <Text style={a.meta}>Case {row.case}, recorded {new Date(row.recorded_at).toLocaleString()}</Text>
              <Text style={a.mono} selectable>Payment {row.instruction}</Text>
              <Text style={a.mono} selectable>Payer {row.payer}</Text>
              {row.corrected_at ? <Text style={a.formError}>Corrected {new Date(row.corrected_at).toLocaleString()}, case {row.corrected_case}. It counts no longer.</Text> : <>
                <TextInput style={a.input} accessibilityLabel="Case reference for the correction" placeholder="Case reference for the correction" autoCapitalize="none" autoCorrect={false} value={reference} editable={!busy}
                  onChangeText={value => setCases(old => ({ ...old, [row.entry]: value }))} testID={`trail-return-case-${row.entry}`} />
                <AdminButton label="This entry is wrong" disabled={busy || !isCaseReference(reference.trim())} testID={`trail-return-correct-${row.entry}`} onPress={() => void correct(row)} />
              </>}
            </View>
          );
        })}
        {data.state === 'ready' && returns?.next && <AdminButton label="Show more entries" disabled={busy} onPress={() => void showReturns(returns.next)} testID="trail-returns-more" />}
      </ScrollView>
    </View>
  );
}
