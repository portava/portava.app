/** Trail payments that somebody has to settle: asking to cancel one that has no outcome, and closing the case of one that was taken. */
import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';
import { canClose, cancelTrailPayment, closeTrailPayment, isCaseReference, listTrailPayments, reasonsOf, type OpenTrailPayment } from '../../src/services/adminTrailPayments.ts';
import { useSession } from '../../src/context/SessionContext';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import { displayAmount } from '../../src/features/eventMenu/api.ts';
import { AdminButton, AdminEmpty, AdminError, AdminHeader, AdminLoading, adminStyles as a } from '../../src/components/admin/AdminConsoleParts';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; rows: OpenTrailPayment[]; next: string | null };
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
    return () => { round.current++; setData({ state: 'loading' }); setCases({}); setSaid(null); };
  }, [load]));

  /** One tap sends one request. What is shown afterwards is read again, never worked out from the answer. */
  async function act(row: OpenTrailPayment) {
    const reference = cases[row.instruction]?.trim() ?? '';
    if (sending.current || !isCaseReference(reference) || !owner.isCurrent()) return;
    const mine = round.current, session = { owner, isCurrent: () => round.current === mine && owner.isCurrent() };
    sending.current = true; setBusy(true); setSaid(null);
    try {
      const text = row.taken
        ? await closeTrailPayment(row.instruction, reference, session).then(r => r.ok ? 'The case is closed. No money moved.' : { error: r.error })
        : await cancelTrailPayment(row.instruction, reference, session).then(r => r.ok ? cancelled(r.data.state) : { error: r.error });
      if (!session.isCurrent()) return;
      setSaid(typeof text === 'string' ? { text, failed: false } : { text: `Not confirmed: ${text.error}`, failed: true });
      await load();
    } finally {
      sending.current = false;
      if (owner.isCurrent()) setBusy(false);
    }
  }

  return (
    <View style={[a.screen, { paddingTop: insets.top }]}>
      <AdminHeader title="Trail payments" subtitle="Payments that somebody has to settle" />
      <ScrollView contentContainerStyle={a.body} refreshControl={<RefreshControl refreshing={false} onRefresh={() => { if (!sending.current) void load(); }} />}>
        <View style={a.card}>
          <Text style={a.meta}>Asking to cancel ends a payment that has no outcome yet. It counts as cancelled only when the card processor confirms it.</Text>
          <Text style={a.meta}>Closing a case takes a paid one off this list. It moves no money, refunds nobody and allows no new charge. It comes back when something else has to be settled.</Text>
        </View>
        {said && <Text style={said.failed ? a.formError : a.notice} accessibilityRole={said.failed ? 'alert' : undefined} accessibilityLiveRegion="polite" testID="trail-payment-said">{said.text}</Text>}
        {data.state === 'loading' && <AdminLoading testID="trail-payments-loading" />}
        {data.state === 'error' && <AdminError message={data.message} onRetry={() => void load()} testID="trail-payments-error" />}
        {data.state === 'ready' && data.rows.length === 0 && <AdminEmpty message="No Trail payment waits for anybody." testID="trail-payments-empty" />}
        {data.state === 'ready' && data.rows.map(row => {
          const reference = cases[row.instruction] ?? '';
          return (
            <View key={row.instruction} style={a.card} testID={`trail-payment-${row.instruction}`}>
              <Text style={a.cardTitle}>{row.provider} · {row.currency} {displayAmount(row.amount, row.currency)}</Text>
              {reasonsOf(row).map(why => <Text key={why} style={a.formError}>{why}</Text>)}
              <Text style={a.mono} selectable>Payment {row.instruction}</Text>
              <Text style={a.mono} selectable>Trip {row.trip}</Text>
              <Text style={a.mono} selectable>Payer {row.payer}</Text>
              <Text style={a.meta}>{row.last_verified ? `The processor last said “${row.last_verified.state.replace(/_/g, ' ')}”, ${new Date(row.last_verified.at).toLocaleString()}` : 'The processor has not confirmed this payment yet'}
                {row.release_tries ? ` · Release tried ${row.release_tries} times` : ''}</Text>
              {row.taken && row.refund_unanswered && <Text style={a.meta}>Close the case before you send this money back yourself. Until then the refund is sent again automatically. After closing, wait a few minutes and check at the card processor whether it went through.</Text>}
              {!!row.case_closed_ref && <Text style={a.meta}>Closed before, case {row.case_closed_ref}</Text>}
              {!!row.operator_case && <Text style={a.meta}>A cancellation was asked for before, case {row.operator_case}</Text>}
              {(!row.taken || canClose(row)) && <><TextInput style={a.input} accessibilityLabel="Case reference" placeholder="Case reference, for example CASE-123" autoCapitalize="none" autoCorrect={false} value={reference} editable={!busy}
                onChangeText={value => setCases(old => ({ ...old, [row.instruction]: value }))} testID={`trail-payment-case-${row.instruction}`} />
              <AdminButton label={row.taken ? 'Close case' : 'Ask to cancel'} disabled={busy || !isCaseReference(reference.trim())} testID={`trail-payment-act-${row.instruction}`} onPress={() => void act(row)} /></>}
            </View>
          );
        })}
        {data.state === 'ready' && data.next && <AdminButton label="Show more" disabled={busy} onPress={() => void load(data.next, data.rows)} testID="trail-payments-more" />}
      </ScrollView>
    </View>
  );
}
