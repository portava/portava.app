import { bookingErrorCopy } from '../../../src/services/rentABuddyBookingErrors.ts';
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Button, ScrollView, Text, TextInput, View } from 'react-native';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { RabAdminScaffold, adminCard as c } from '../../../src/components/rentabuddy/RabAdminScaffold';
import {
  updateFinanceFollowup,
  getPaymentCaseEvidence,
  type PaymentCaseEvidence,
  listServiceAppeals,
  decideServiceAppeal,
  listSegmentCases,
  decideSegmentCase,
  type SegmentCase,
  type ReviewAppealCase,
} from '../../../src/services/rentABuddy';

function Appeal({ item, refresh }: { item: ReviewAppealCase; refresh: () => void }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  async function decide(keep: boolean) {
    setBusy(true);
    try {
      const r = await decideServiceAppeal(item.id, keep, reason.trim());
      if (r.ok) refresh();
      else Alert.alert('Decision could not be saved', bookingErrorCopy(r.error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={c.card}>
      <Text style={c.title}>Review {item.review_id}</Text>
      <Text>{item.reason}</Text>
      <TextInput
        accessibilityLabel="Decision reason"
        placeholder="Decision reason"
        value={reason}
        onChangeText={setReason}
        maxLength={2000}
      />
      <Button title="Keep review" disabled={busy || !reason.trim()} onPress={() => decide(true)} />
      <Button title="Remove review" disabled={busy || !reason.trim()} onPress={() => decide(false)} />
    </View>
  );
}
function Settlement({ item, refresh }: { item: SegmentCase; refresh: () => void }) {
  const [evidence, setEvidence] = useState<PaymentCaseEvidence | null>(null);
  const served = item.rab_served_segments;
  const [deadline, setDeadline] = useState('');
  async function follow(body: { nextUpdate: string } | { transactionId: string }) {
    const saved = await updateFinanceFollowup(item.id, body);
    if (!saved.ok) {
      Alert.alert('Follow-up could not be saved', bookingErrorCopy(saved.error));
      return;
    }
    const latest = await getPaymentCaseEvidence(item.id);
    if (latest.ok) setEvidence(latest.data);
  }
  const [amount, setAmount] = useState(served.agreed_minor == null ? '' : String(served.agreed_minor));
  const [reference, setReference] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    try {
      const r = await decideSegmentCase(item.id, Number(amount), reference.trim());
      if (r.ok) {
        Alert.alert('Settlement status', r.data.state.replace(/_/g, ' '));
        refresh();
      } else Alert.alert('Settlement needs attention', bookingErrorCopy(r.error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={c.card}>
      <Text style={c.title}>Booking {item.id}</Text>
      <Text>
        {new Date(served.began_at).toLocaleString()} – {new Date(served.ended_at).toLocaleString()}
      </Text>
      <Text>
        Reviewed booking total · {item.reviewed_total_minor} {served.currency} minor units
      </Text>
      <Button
        title="Read payment evidence"
        onPress={async () => {
          const r = await getPaymentCaseEvidence(item.id);
          if (r.ok) setEvidence(r.data);
          else Alert.alert('Evidence unavailable', bookingErrorCopy(r.error));
        }}
      />
      <TextInput
        accessibilityLabel="Next Finance update (ISO date and time)"
        placeholder="Next update with time zone"
        value={deadline}
        onChangeText={setDeadline}
      />
      <Button
        title="Own case and set next update"
        disabled={!Number.isFinite(Date.parse(deadline))}
        onPress={() => void follow({ nextUpdate: deadline })}
      />
      {evidence?.followup && (
        <Text>Next update · {new Date(evidence.followup.nextUpdate).toLocaleString()}</Text>
      )}
      {evidence?.payments.map((p) => (
        <View key={p.paymentId}>
          <Text>
            Attempt {p.attempt} · {p.state} · {p.capturedMinor} captured / {p.refundedMinor} refunded (
            {p.currency} minor units)
          </Text>
          {p.payoutId && (
            <Text>
              Payout {p.payoutId} · {p.payoutState}
            </Text>
          )}
          {p.refunds.map((r) => (
            <Text key={r.id}>
              Refund {r.id} · {r.amountMinor} · {r.state}
            </Text>
          ))}
        </View>
      ))}
      {evidence?.followup &&
        evidence.ledger
          .filter((l) => ['refund', 'chargeback', 'reversal'].includes(l.kind))
          .map((l) => (
            <Button
              key={l.id}
              title={
                evidence.corrections?.includes(l.id)
                  ? 'Correction linked'
                  : 'Link posted ' + l.kind + ' ' + l.amountMinor + ' ' + l.currency
              }
              disabled={evidence.corrections?.includes(l.id)}
              onPress={() => void follow({ transactionId: l.id })}
            />
          ))}
      {evidence?.ledger.map((l) => (
        <Text key={l.id}>
          {l.kind} · {l.amountMinor} {l.currency} minor units · {l.id}
        </Text>
      ))}
      <TextInput
        accessibilityLabel="Service amount due in minor units"
        placeholder="Amount due in minor units"
        value={amount}
        keyboardType="number-pad"
        editable={served.agreed_minor == null}
        onChangeText={setAmount}
      />
      <TextInput
        accessibilityLabel="Finance decision reference"
        placeholder="Finance decision reference"
        value={reference}
        onChangeText={setReference}
        maxLength={500}
      />
      <Button
        title="Review settlement decision"
        disabled={
          busy || !/^\d+$/.test(amount) || Number(amount) > item.reviewed_total_minor || !reference.trim()
        }
        onPress={() =>
          Alert.alert(
            'Apply this Finance decision?',
            `${amount} ${served.currency} minor units for the verified service. Any excess card payment eligible for a refund will be submitted to the processor.`,
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Apply decision', onPress: submit },
            ],
          )
        }
      />
    </View>
  );
}
export default function ServiceCases() {
  const loadingAdmin = useRequireAdmin();
  const [tab, setTab] = useState('appeals');
  const [appeals, setAppeals] = useState<ReviewAppealCase[]>([]);
  const [cases, setCases] = useState<SegmentCase[]>([]);
  const [state, setState] = useState('Loading…');
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((v) => v + 1), []);
  useEffect(() => {
    if (loadingAdmin) return;
    let active = true;
    setState('Loading…');
    setAppeals([]);
    setCases([]);
    async function load() {
      if (tab === 'appeals') {
        const r = await listServiceAppeals();
        if (!active) return;
        if (r.ok) setAppeals(r.data);
        setState(r.ok ? (r.data.length ? '' : 'No open appeals') : bookingErrorCopy(r.error));
      } else {
        const r = await listSegmentCases();
        if (!active) return;
        if (r.ok) setCases(r.data);
        setState(r.ok ? (r.data.length ? '' : 'No open segment settlements') : bookingErrorCopy(r.error));
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [tab, loadingAdmin, revision]);
  return (
    <RabAdminScaffold
      title="Service cases"
      tabs={[
        { key: 'appeals', label: 'Review appeals' },
        { key: 'finance', label: 'Settlement' },
      ]}
      activeTab={tab}
      onTab={setTab}
    >
      <ScrollView contentContainerStyle={c.list}>
        {!!state && <Text>{state}</Text>}
        {tab === 'appeals'
          ? appeals.map((item) => <Appeal key={item.id} item={item} refresh={refresh} />)
          : cases.map((item) => <Settlement key={item.id} item={item} refresh={refresh} />)}
        <Button title="Refresh cases" onPress={refresh} />
      </ScrollView>
    </RabAdminScaffold>
  );
}
