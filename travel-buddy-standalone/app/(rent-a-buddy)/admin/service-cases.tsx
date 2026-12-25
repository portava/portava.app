import { bookingErrorCopy, changeNotice, noReply } from '../../../src/services/rentABuddyBookingErrors.ts';
import { StaleNote } from '../../../src/components/rentabuddy/StaleNote';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Text, View } from 'react-native'; import { FormScrollView } from '../../../src/components/ui/FormScrollView.tsx';
import { TextBox } from '../../../src/components/ui/TextBox.tsx';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { useOneAtATime } from '../../../src/hooks/useOneAtATime';
import { RabAdminScaffold, adminCard as c } from '../../../src/components/rentabuddy/RabAdminScaffold';
import {
  updateFinanceFollowup,
  recordPayoutDecision,
  type PayoutDisposition,
  getPaymentCaseEvidence,
  type PaymentCaseEvidence,
  listServiceAppeals,
  decideServiceAppeal,
  listSegmentCases,
  readSegmentCaseReaders,
  decideSegmentCase,
  type SegmentCase,
  type ReviewAppealCase,
} from '../../../src/services/rentABuddy'; import { formatDateTime, latinDigits } from '../../../src/i18n/index.ts';
import { SmallButton } from '../../../src/components/ui/SmallButton.tsx';

const REREAD = 'Portava did not answer, so this may or may not have been saved. The payment evidence is read again now. Check it before you save this again.';

/** `locked`: the list is being read again, or could not be. Nothing is decided from cases that were read before. */
function Appeal({ item, refresh, locked }: { item: ReviewAppealCase; refresh: () => void; locked: boolean }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  async function decide(keep: boolean) {
    setBusy(true);
    try {
      const r = await decideServiceAppeal(item.id, keep, reason.trim());
      if (r.ok || noReply(r)) refresh(); // a decided appeal leaves this list
      if (!r.ok) Alert.alert(...changeNotice(r, 'Decision could not be saved'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={c.card}>
      <Text style={c.title}>Review {item.review_id}</Text>
      {item.hold_basis && <Text>Eligibility hold · {item.hold_basis.replace(/_/g, ' ')}</Text>}
      <Text>{item.reason}</Text>
      <TextBox
        label="Decision reason"
        placeholder="Decision reason"
        value={reason}
        onChangeText={setReason}
        maxLength={2000}
      />
      <SmallButton label="Keep review" disabled={locked || busy || !reason.trim()} onPress={() => decide(true)} />
      <SmallButton label="Remove review" disabled={locked || busy || !reason.trim()} onPress={() => decide(false)} />
    </View>
  );
}
function Settlement({ item, refresh, locked }: { item: SegmentCase; refresh: () => void; locked: boolean }) {
  const [evidence, setEvidence] = useState<PaymentCaseEvidence | null>(null);
  const served = item.rab_served_segments;
  const [deadline, setDeadline] = useState('');
  const [payoutReference, setPayoutReference] = useState('');
  const [savingPayout, setSavingPayout] = useState(false);
  async function classify(paymentId: string, payoutId: string, disposition: PayoutDisposition) {
    if (!evidence || savingPayout || !payoutReference.trim()) return;
    const revision = Math.max(0, ...(evidence.payoutDecisions ?? []).filter(d => d.paymentId === paymentId).map(d => d.revision)) + 1;
    setSavingPayout(true);
    try {
      const result = await recordPayoutDecision(item.id, {paymentId, payoutId, revision, disposition, reference: payoutReference.trim()});
      if (!result.ok) Alert.alert(...changeNotice(result, 'Decision could not be saved', undefined, REREAD));
      const latest = await getPaymentCaseEvidence(item.id);
      if (latest.ok) setEvidence(latest.data);
      if (result.ok) setPayoutReference('');
    } finally {
      setSavingPayout(false);
    }
  }
  async function follow(body: { nextUpdate: string } | { transactionId: string }) {
    const saved = await updateFinanceFollowup(item.id, body);
    if (!saved.ok) {
      Alert.alert(...changeNotice(saved, 'Follow-up could not be saved', undefined, REREAD));
      if (!noReply(saved)) return;
    }
    const latest = await getPaymentCaseEvidence(item.id);
    if (latest.ok) setEvidence(latest.data);
  }
  const [amount, setAmount] = useState(served.agreed_minor == null ? '' : String(served.agreed_minor));
  const [reference, setReference] = useState('');
  const [delivered, setDelivered] = useState<string[]>([]);
  const [taxCredit, setTaxCredit] = useState('');
  const [taxReference, setTaxReference] = useState('');
  const captures = evidence?.payments.filter(p=>p.capturedMinor>0 && ['succeeded','partially_refunded','refunded'].includes(p.state)) ?? [];
  const tax = captures.length===1 ? evidence?.taxReceipts?.find(r=>r.paymentId===captures[0].paymentId) : undefined;
  const milestones = evidence?.acceptedTerms?.milestones ?? [];
  const recorded = evidence?.reviewedCorrection;
  const decisionReference = recorded?.reference ?? reference.trim();
  const due = recorded ? String(recorded.dueMinor) : milestones.length ? String(milestones.filter(m=>delivered.includes(m.id)).reduce((sum,m)=>sum+m.amountMinor,0)) : amount;
  const correction = recorded ? {
    paymentId:recorded.paymentId, deliveredMilestones:recorded.deliveredMilestones, taxCreditMinor:recorded.taxCreditMinor, taxReference:recorded.taxReference,
  } : evidence?.acceptedTerms && tax ? {
    paymentId:tax.paymentId, deliveredMilestones:delivered, taxCreditMinor:tax.taxMinor ? Number(taxCredit) : 0,
    taxReference:tax.taxMinor ? taxReference.trim() : null,
  } : undefined;
  const incomplete = !recorded && evidence?.acceptedTerms && (!tax || (tax.taxMinor>0 && (!/^\d+$/.test(taxCredit) ||
    Number(taxCredit)>tax.taxMinor || !taxReference.trim())));
  const [busy, setBusy] = useState(false);
  const once = useOneAtATime();
  async function submit() {
    setBusy(true);
    try {
      const r = await decideSegmentCase(item.id, Number(due), decisionReference, correction);
      if (r.ok) {
        Alert.alert('Settlement status', r.data.state.replace(/_/g, ' '));
        refresh();
      } else {
        Alert.alert(...changeNotice(r, 'Settlement needs attention', undefined, 'Portava did not answer, so this decision may or may not have been applied, and a refund may be under way. The cases are read again now. Decide only what is still listed.'));
        if (noReply(r)) refresh(); // the buttons of the cases stay shut until the list has been read
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={c.card}>
      <Text style={c.title}>Booking {item.id}</Text>
      <Text>
        {formatDateTime(served.began_at)} – {formatDateTime(served.ended_at)}
      </Text>
      <Text>
        Reviewed booking total · {item.reviewed_total_minor} {served.currency} minor units
      </Text>
      {item.internal_hold && (
        <Text>Confidential hold. Neither person can see it, so do not mention it to them. Keeping the full amount releases it
          without a trace. Any other amount opens a case that both can see.</Text>
      )}
      <SmallButton
        label="Read payment evidence"
        onPress={async () => {
          const r = await getPaymentCaseEvidence(item.id);
          if (r.ok) setEvidence(r.data);
          else Alert.alert('Evidence unavailable', bookingErrorCopy(r.error));
        }}
      />
      <TextBox
        accessibilityLabel="Next Finance update (ISO date and time)"
        placeholder="Next update with time zone"
        value={deadline}
        onChangeText={setDeadline}
      />
      <SmallButton
        label="Own case and set next update"
        disabled={!Number.isFinite(Date.parse(deadline))}
        onPress={() => void follow({ nextUpdate: deadline })}
      />
      {evidence?.followup && (
        <Text>Next update · {formatDateTime(evidence.followup.nextUpdate)}</Text>
      )}
      {evidence?.allocation?.state === 'calculated' && (
        <Text>Verified service {evidence.allocation.deliveredServiceMinor} · undelivered {evidence.allocation.undeliveredServiceMinor}
          {' · commission '}{evidence.allocation.commissionMinor} · Buddy service earnings {evidence.allocation.serviceEarningsMinor}
          {' · designated tip '}{evidence.allocation.tipDesignatedMinor} ({evidence.allocation.currency} minor units)</Text>
      )}
      {evidence?.allocation?.state === 'finance_review' && <Text>Finance review required · {evidence.allocation.reason.replace(/_/g, ' ')}</Text>}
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
          {evidence.payoutDecisions?.filter(d => d.paymentId === p.paymentId).map(d => (
            <Text key={d.revision}>Decision {d.revision} · {d.disposition.replace(/_/g, ' ')} · {d.reference}</Text>
          ))}
          {p.payoutId && p.payoutState === 'paid' && <>
            <TextBox accessibilityLabel="Payout responsibility decision reference" placeholder="Payout decision reference"
              maxLength={500} value={payoutReference} onChangeText={setPayoutReference} />
            {(['unresolved','platform_funded','provider_responsibility'] as const).map(disposition => (
              <SmallButton key={disposition} label={'Record ' + disposition.replace(/_/g, ' ')}
                disabled={savingPayout || !payoutReference.trim()}
                onPress={() => void classify(p.paymentId,p.payoutId!,disposition)} />
            ))}
          </>}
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
            <SmallButton
              key={l.id}
              label={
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
      {recorded && <Text>Recorded decision · {recorded.reference} · tax credit {recorded.taxCreditMinor} {served.currency} minor units
        {recorded.taxReference ? ' · '+recorded.taxReference : ''}</Text>}
      {!recorded && evidence?.acceptedTerms && <View>
        <Text>Tip for the original Buddy · {evidence.acceptedTerms.tipMinor} {served.currency} minor units</Text>
        {milestones.map(m=><SmallButton key={m.id} label={(delivered.includes(m.id)?'Delivered':'Mark delivered')+' · '+m.label+' · '+m.amountMinor}
          onPress={()=>setDelivered(ids=>ids.includes(m.id)?ids.filter(id=>id!==m.id):[...ids,m.id])}/>)}
        {tax && tax.taxMinor>0 && <>
          <Text>Original tax · {tax.taxMinor} {served.currency} minor units · {tax.references.join(', ')}</Text>
          <TextBox accessibilityLabel="Tax credit in minor units" placeholder="Tax credit in minor units" value={taxCredit} keyboardType="number-pad" onChangeText={(v) => setTaxCredit(latinDigits(v))}/>
          <TextBox accessibilityLabel="Tax credit receipt reference" placeholder="Tax credit receipt reference" value={taxReference} maxLength={500} onChangeText={setTaxReference}/>
        </>}
      </View>}
      <TextBox
        label="Service amount due in minor units"
        placeholder="Amount due in minor units"
        value={due}
        keyboardType="number-pad"
        editable={!recorded && !milestones.length && (served.agreed_minor == null || !!item.internal_hold)}
        onChangeText={(v) => setAmount(latinDigits(v))}
      />
      <TextBox
        accessibilityLabel="Finance decision reference"
        placeholder="Finance decision reference"
        value={recorded?.reference ?? reference}
        editable={!recorded}
        onChangeText={setReference}
        maxLength={500}
      />
      <SmallButton
        label="Review settlement decision"
        disabled={
          locked || busy || !!incomplete || !/^\d+$/.test(due) || Number(due) > item.reviewed_total_minor || !decisionReference
        }
        onPress={() =>
          Alert.alert(
            'Apply this Finance decision?',
            `${due} ${served.currency} minor units for the verified service. Any excess card payment eligible for a refund will be submitted to the processor.`,
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Apply decision', onPress: () => void once(submit) },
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
  const [onlyAdmin, setOnlyAdmin] = useState(false);
  const [state, setState] = useState('Loading…');
  const [revision, setRevision] = useState(0);
  const [locked, setLocked] = useState(false);
  const [stale, setStale] = useState(false);
  const shownTab = useRef<string | null>(null);
  const refresh = useCallback(() => setRevision((v) => v + 1), []);
  useEffect(() => {
    if (loadingAdmin) return;
    let active = true;
    if (shownTab.current !== tab) {
      shownTab.current = null;
      setState('Loading…');
      setAppeals([]);
      setCases([]);
      setOnlyAdmin(false);
    }
    setLocked(true);
    setStale(false);
    /** False when the read got no answer and the cases on screen stay, locked. */
    const settled = (r: { ok: boolean; transportFailed?: boolean; httpStatus?: number }) => {
      if (shownTab.current === tab && isTemporaryFailure(r)) { setStale(true); return false; }
      shownTab.current = r.ok ? tab : null;
      setLocked(false);
      return true;
    };
    async function load() {
      if (tab === 'appeals') {
        const r = await listServiceAppeals();
        if (!active || !settled(r)) return;
        setAppeals(r.ok ? r.data : []);
        setState(r.ok ? (r.data.length ? '' : 'No open appeals') : bookingErrorCopy(r.error));
      } else {
        const [r, readers] = await Promise.all([listSegmentCases(), readSegmentCaseReaders()]);
        if (!active || !settled(r)) return;
        setOnlyAdmin(readers.ok && !readers.data.otherAdministrator);
        setCases(r.ok ? r.data : []);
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
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={c.list}>
        {/* The same words with and without such a case: they must not tell this person that there is one. */}
        {onlyAdmin && (
          <Text>
            You are the only active administrator. Cases on bookings you take part in yourself are never listed here, and
            nobody else can decide them. Add a second administrator.
          </Text>
        )}
        <StaleNote show={stale} onRetry={refresh} />
        {!!state && <Text>{state}</Text>}
        {tab === 'appeals'
          ? appeals.map((item) => <Appeal key={item.id} item={item} refresh={refresh} locked={locked} />)
          : cases.map((item) => <Settlement key={item.id} item={item} refresh={refresh} locked={locked} />)}
        <SmallButton label="Refresh cases" onPress={refresh} />
      </FormScrollView>
    </RabAdminScaffold>
  );
}
