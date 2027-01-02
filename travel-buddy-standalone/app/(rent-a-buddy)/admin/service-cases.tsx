import { bookingErrorCopy, changeNotice, noReply } from '../../../src/services/rentABuddyBookingErrors.ts';
import { isTemporaryFailure } from '../../../src/lib/refreshFailure';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Text } from 'react-native';
import { Check, EyeOff, FileSearch, Info, Link2, RefreshCw } from 'lucide-react-native';
import {
  AdminActions, AdminButton, AdminEmpty, AdminError, AdminFacts, AdminField, AdminLoading, AdminNotice, AdminPanel, AdminRecord, AdminScroll, StatusWord, adminLook,
} from '../../../src/components/admin/AdminKit';
import { brand } from '../../../src/theme/brand';
import { useRequireAdmin } from '../../../src/hooks/useRequireAdmin';
import { useOneAtATime } from '../../../src/hooks/useOneAtATime';
import { RabAdminScaffold, RabAdminStale } from '../../../src/components/rentabuddy/RabAdminScaffold';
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
} from '../../../src/services/rentABuddy'; import { dayTime } from '../../../src/lib/dateTime/dayTime.ts';

/** Amounts are read and typed in the smallest unit of the currency, as the ledger holds them. */
const minor = (amount: number | null, currency: string) => `${amount} ${currency} minor units`;
const REREAD = 'Rumazi did not answer, so this may or may not have been saved. The payment evidence is read again now. Check it before you save this again.';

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
  const closed = locked || busy || !reason.trim(), review = `Review ${item.review_id.slice(0, 8)}`;
  // What a removal does: rab_decide_review_appeal and rab_refresh_review_release on the server.
  const askRemove = () => Alert.alert(
    'Remove this review?',
    `${review}. It is no longer shown to others, and it no longer counts in the rating of the person it is about. This decision cannot be changed afterwards.`,
    [{ text: 'Cancel', style: 'cancel' }, { text: 'Remove review', style: 'destructive', onPress: () => { void decide(false); } }],
  );
  return (
    <AdminRecord
      title={`Review ${item.review_id}`} meta={item.hold_basis ? `Eligibility hold · ${item.hold_basis.replace(/_/g, ' ')}` : undefined}
      side={<AdminField
        label="Decision reason" accessibilityLabel={`Decision reason. ${review}`}
        placeholder="Decision reason"
        value={reason}
        onChangeText={setReason}
        maxLength={2000}
      />}
      actions={<AdminActions>
        <AdminButton tone="primary" icon={Check} label="Keep review" accessibilityLabel={`Keep review. ${review}`} disabled={closed} onPress={() => decide(true)} />
        <AdminButton tone="danger" icon={EyeOff} label="Remove review" accessibilityLabel={`Remove review. ${review}`} disabled={closed} onPress={askRemove} />
      </AdminActions>}
    >
      <Text style={adminLook.body}>{item.reason}</Text>
    </AdminRecord>
  );
}
function Settlement({ item, refresh, locked }: { item: SegmentCase; refresh: () => void; locked: boolean }) {
  const [evidence, setEvidence] = useState<PaymentCaseEvidence | null>(null);
  const served = item.rab_served_segments, booking = `Booking ${item.id.slice(0, 8)}`;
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
        Alert.alert(...changeNotice(r, 'Settlement needs attention', undefined, 'Rumazi did not answer, so this decision may or may not have been applied, and a refund may be under way. The cases are read again now. Decide only what is still listed.'));
        if (noReply(r)) refresh(); // the buttons of the cases stay shut until the list has been read
      }
    } finally {
      setBusy(false);
    }
  }
  return (
    <AdminPanel>
      <Text accessibilityRole="header" style={adminLook.title}>Booking {item.id}</Text>
      <AdminFacts columns facts={[
        ['Served', `${dayTime(served.began_at)} to ${dayTime(served.ended_at)}`],
        ['Reviewed booking total', minor(item.reviewed_total_minor, served.currency)],
        evidence?.followup && ['Next update', dayTime(evidence.followup.nextUpdate)],
      ]} />
      {item.internal_hold && (
        <AdminNotice tone="warn" icon={EyeOff}>Confidential hold. Neither person can see it, so do not mention it to them. Keeping the full amount releases it
          without a trace. Any other amount opens a case that both can see.</AdminNotice>
      )}

      <Text style={adminLook.label}>Evidence</Text>
      <AdminActions style={flat}>
        <AdminButton
          label="Read payment evidence" accessibilityLabel={`Read payment evidence. ${booking}`} icon={FileSearch} tone={evidence ? 'neutral' : 'primary'}
          onPress={async () => {
            const r = await getPaymentCaseEvidence(item.id);
            if (r.ok) setEvidence(r.data);
            else Alert.alert('Evidence unavailable', bookingErrorCopy(r.error));
          }}
        />
      </AdminActions>
      {evidence?.allocation?.state === 'calculated' && (
        <AdminFacts columns facts={[
          ['Verified service', minor(evidence.allocation.deliveredServiceMinor, evidence.allocation.currency)],
          ['Undelivered', minor(evidence.allocation.undeliveredServiceMinor, evidence.allocation.currency)],
          ['Commission', minor(evidence.allocation.commissionMinor, evidence.allocation.currency)],
          ['Buddy service earnings', minor(evidence.allocation.serviceEarningsMinor, evidence.allocation.currency)],
          ['Designated tip', minor(evidence.allocation.tipDesignatedMinor, evidence.allocation.currency)],
        ]} />
      )}
      {evidence?.allocation?.state === 'finance_review' && <AdminNotice tone="warn">{`Finance review required · ${evidence.allocation.reason.replace(/_/g, ' ')}`}</AdminNotice>}
      {evidence?.payments.map((p) => (
        <AdminPanel key={p.paymentId} style={inner}>
          <Text style={adminLook.bodyStrong}>Attempt {p.attempt}</Text>
          <AdminFacts columns facts={[
            ['State', <StatusWord key="state" state={p.state} />],
            ['Captured', minor(p.capturedMinor, p.currency)],
            ['Refunded', minor(p.refundedMinor, p.currency)],
            p.payoutId && ['Payout', `${p.payoutId} · ${p.payoutState}`],
          ]} />
          {evidence.payoutDecisions?.filter(d => d.paymentId === p.paymentId).map(d => (
            <Text key={d.revision} style={adminLook.strong}>Decision {d.revision} · {d.disposition.replace(/_/g, ' ')} · {d.reference}</Text>
          ))}
          {p.payoutId && p.payoutState === 'paid' && <>
            <AdminField label="Payout decision reference" accessibilityLabel="Payout responsibility decision reference" placeholder="Payout decision reference"
              style={well} maxLength={500} value={payoutReference} onChangeText={setPayoutReference} />
            <AdminActions style={flat}>
              {(['unresolved','platform_funded','provider_responsibility'] as const).map(disposition => (
                <AdminButton key={disposition} label={'Record ' + disposition.replace(/_/g, ' ')} accessibilityLabel={`Record ${disposition.replace(/_/g, ' ')}. Payout of attempt ${p.attempt}, ${booking.toLowerCase()}`} style={well}
                  disabled={savingPayout || !payoutReference.trim()}
                  onPress={() => void classify(p.paymentId,p.payoutId!,disposition)} />
              ))}
            </AdminActions>
          </>}
          {p.refunds.map((r) => (
            <Text key={r.id} style={adminLook.meta}>
              Refund {r.id} · {r.amountMinor} · {r.state}
            </Text>
          ))}
        </AdminPanel>
      ))}
      {!!evidence?.ledger.length && <AdminPanel style={inner}>
        <Text style={adminLook.bodyStrong}>Ledger</Text>
        {evidence.ledger.map((l) => (
          <Text key={l.id} style={adminLook.meta}>
            {l.kind} · {l.amountMinor} {l.currency} minor units · {l.id}
          </Text>
        ))}
      </AdminPanel>}

      <Text style={adminLook.label}>Follow-up</Text>
      <AdminField
        label="Next update" accessibilityLabel="Next Finance update (ISO date and time)"
        placeholder="Next update with time zone"
        value={deadline}
        onChangeText={setDeadline}
      />
      <AdminActions style={flat}>
        <AdminButton
          label="Own case and set next update" accessibilityLabel={`Own case and set next update. ${booking}`}
          disabled={!Number.isFinite(Date.parse(deadline))}
          onPress={() => void follow({ nextUpdate: deadline })}
        />
        {evidence?.followup &&
          evidence.ledger
            .filter((l) => ['refund', 'chargeback', 'reversal'].includes(l.kind))
            .map((l) => (
              <AdminButton
                accessibilityLabel={`${evidence.corrections?.includes(l.id) ? 'Correction linked' : 'Link posted'}. ${l.kind} ${l.amountMinor} ${l.currency}, ${booking.toLowerCase()}`}
                key={l.id} icon={evidence.corrections?.includes(l.id) ? Check : Link2}
                label={
                  evidence.corrections?.includes(l.id)
                    ? 'Correction linked'
                    : 'Link posted ' + l.kind + ' ' + l.amountMinor + ' ' + l.currency
                }
                disabled={evidence.corrections?.includes(l.id)}
                onPress={() => void follow({ transactionId: l.id })}
              />
            ))}
      </AdminActions>

      <Text style={adminLook.label}>Settlement decision</Text>
      {recorded && <AdminNotice tone="good" title="Recorded decision">{`${recorded.reference} · tax credit ${minor(recorded.taxCreditMinor, served.currency)}${recorded.taxReference ? ` · ${recorded.taxReference}` : ''}`}</AdminNotice>}
      {!recorded && evidence?.acceptedTerms && <>
        <Text style={adminLook.body}>Tip for the original Buddy · {evidence.acceptedTerms.tipMinor} {served.currency} minor units</Text>
        <AdminActions style={flat}>
          {milestones.map(m => {
            const done = delivered.includes(m.id);
            return <AdminButton key={m.id} selected={done} tone={done ? 'primary' : 'neutral'} icon={done ? Check : undefined} label={(done?'Delivered':'Mark delivered')+' · '+m.label+' · '+m.amountMinor} accessibilityLabel={`${done ? 'Delivered' : 'Mark delivered'}. ${m.label}, ${m.amountMinor}, ${booking.toLowerCase()}`}
              onPress={()=>setDelivered(ids=>ids.includes(m.id)?ids.filter(id=>id!==m.id):[...ids,m.id])}/>;
          })}
        </AdminActions>
        {tax && tax.taxMinor>0 && <>
          <Text style={adminLook.body}>Original tax · {tax.taxMinor} {served.currency} minor units · {tax.references.join(', ')}</Text>
          <AdminField label="Tax credit in minor units" placeholder="Tax credit in minor units" value={taxCredit} keyboardType="number-pad" onChangeText={setTaxCredit}/>
          <AdminField label="Tax credit receipt reference" placeholder="Tax credit receipt reference" value={taxReference} maxLength={500} onChangeText={setTaxReference}/>
        </>}
      </>}
      <AdminField
        label="Service amount due in minor units"
        placeholder="Amount due in minor units"
        value={due}
        keyboardType="number-pad"
        editable={!recorded && !milestones.length && (served.agreed_minor == null || !!item.internal_hold)}
        onChangeText={setAmount}
      />
      <AdminField
        label="Finance decision reference"
        placeholder="Finance decision reference"
        value={recorded?.reference ?? reference}
        editable={!recorded}
        onChangeText={setReference}
        maxLength={500}
      />
      <AdminButton
        label="Review settlement decision" accessibilityLabel={`Review settlement decision. ${booking}`} tone="destroy" large
        disabled={
          locked || busy || !!incomplete || !/^\d+$/.test(due) || Number(due) > item.reviewed_total_minor || !decisionReference
        }
        onPress={() =>
          Alert.alert(
            'Apply this Finance decision?',
            `${booking}: ${due} ${served.currency} minor units for the verified service. Any excess card payment eligible for a refund will be submitted to the processor.`,
            [
              { text: 'Cancel', style: 'cancel' },
              { text: 'Apply decision', onPress: () => void once(submit) },
            ],
          )
        }
      />
    </AdminPanel>
  );
}
/** Payments and the ledger lie on paper inside the record, so what stands in them is soft again. */
const flat = { marginTop: 0 }, inner = { backgroundColor: brand.paper, borderRadius: 18 }, well = { backgroundColor: brand.soft };
const NONE = ['No open appeals', 'No open segment settlements'];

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
      <AdminScroll>
        {/* The same words with and without such a case: they must not tell this person that there is one. */}
        {onlyAdmin && (
          <AdminNotice tone="warn" icon={Info}>
            You are the only active administrator. Cases on bookings you take part in yourself are never listed here, and
            nobody else can decide them. Add a second administrator.
          </AdminNotice>
        )}
        <RabAdminStale show={stale} onRetry={refresh} />
        {!state ? null : state === 'Loading…' ? <AdminLoading label="Loading the cases" /> : NONE.includes(state) ? <AdminEmpty message={state} /> : <AdminError title="The cases could not be loaded" message={state} />}
        {tab === 'appeals'
          ? appeals.map((item) => <Appeal key={item.id} item={item} refresh={refresh} locked={locked} />)
          : cases.map((item) => <Settlement key={item.id} item={item} refresh={refresh} locked={locked} />)}
        <AdminActions><AdminButton label="Refresh cases" icon={RefreshCw} onPress={refresh} /></AdminActions>
      </AdminScroll>
    </RabAdminScaffold>
  );
}
