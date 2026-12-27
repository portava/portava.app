/** Trail payments that somebody has to settle: asking to cancel one that has no outcome, closing the case of one that was taken, taking over a credit that goes back by itself, and recording money that was sent back by hand.
 *  Any payment can be found by its number, its payer or its case. */
import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, RefreshControl, Text, TextInput, View } from 'react-native'; import { FormScrollView } from '../../src/components/ui/FormScrollView.tsx';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { usePrivateFocusEffect, usePrivateSurfaceKey } from '../../src/hooks/usePrivateSurfaceKey.ts';
import { captureMessagingOwnerRequest, type MessagingOwnerRequest } from '../../src/services/messagingOwnerRequest.ts';
import { askedAbout, canClose, canTakeOver, cancelTrailPayment, closeTrailPayment, correctReturnedByHand, findTrailPayments, goesBack, isCaseReference, isPromised, listReturnedByHand, listTrailPayments, ownMoney, reasonsOf, promisedElse, recordReturnedByHand, recordSameMoney, sameAs, standsAs, takeOverTrailCredit, wentUnnamed, type CreditByItself, type OpenTrailPayment, type ReturnedByHand, type TakenOver, type TrailRefund } from '../../src/services/adminTrailPayments.ts';
import { useSession } from '../../src/context/SessionContext';
import { useRequireAdmin } from '../../src/hooks/useRequireAdmin';
import { displayAmount, minorAmount } from '../../src/features/eventMenu/api.ts';
import { newClientEventId } from '../../src/services/clientEventId.ts';
import { AdminButton, AdminEmpty, AdminError, AdminHeader, AdminLoading, adminStyles as a } from '../../src/components/admin/AdminConsoleParts'; import { staffErrorCopy } from '../../src/lib/errorCopy.ts';

type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; rows: OpenTrailPayment[]; next: string | null; payers?: boolean };
type Again = { warns: string; label: string; press: () => void };
type Said = string | { error: string; again?: Again };
type Session = { owner: MessagingOwnerRequest; isCurrent: () => boolean };
/** What the operator can say about one payment. `credit`: which refund it is about, and null: none of them. Left out when there are none. `promised`: the refund that the closed case sends. */
type Actions = {
  cancel(row: OpenTrailPayment): void; close(row: OpenTrailPayment, byHand: number, promised?: string): void; record(row: OpenTrailPayment, minor: number, credit?: string | null, more?: { already_sent?: true; whole?: true }): void; same(row: OpenTrailPayment, credit: string, as: string | null, smaller?: boolean): void;
  takeOver(row: OpenTrailPayment, one: CreditByItself): void;
};
const money = (minor: number, currency: string) => `${currency} ${displayAmount(minor, currency)}`;
/** The amount in minor units, or null while it is not one. Never more than was charged. */
const amountOf = (text: string, row: OpenTrailPayment) => {
  try { const minor = minorAmount(text, row.currency); return minor > 0 && minor <= row.amount ? minor : null; } catch { return null; }
};
/** What to do about the money that a case sends. If the same case had said before that it sends money, that may have left already. */
const toSend = (row: OpenTrailPayment, minor: number, reference: string) => {
  const amount = money(minor, row.currency), asks = row.refund_unanswered || row.refund_ended;
  if (row.case_closed_ref === reference && row.case_by_hand + row.promise_void > 0) return `This case sends ${amount} from now on, besides what is on record already. If that money has been sent already, do not send it again, and record it here. If it has not, ${asks ? `wait a few minutes and look at the card processor. Send it only if no refund went through there` : 'send it'}, and record it here afterwards. Until then it stays on the list.`;
  return `${asks ? `Wait a few minutes and look at the card processor. Send ${amount} only if no refund went through there` : `Send ${amount} now`}, and record it here afterwards. Until then it stays on the list.`;
};
/** What has to be asked before money is sent for a credit that was taken over: its case had it already, or the carrier does not state it now. */
const askBefore = ({ since, stated }: TakenOver, reference: string) => (since ? `Case ${reference} has had it since ${new Date(since).toLocaleString()}. If that was not you, ask first whether the money was sent already. ` : '')
  + (stated === false ? 'The carrier states another credit now, and that may be the same money. Ask the carrier how much this payer gets in all before you send anything. '
    : stated === null ? 'The carrier could not be read just now, so this amount is from an earlier day. Ask the carrier whether it still stands before you send anything. ' : '');
const stillOwed = (minor: number, currency: string) => minor ? `${money(minor, currency)} still has to go back to the payer.` : 'Nothing more has to go back for a refund.';
/** What the processor said to a request to cancel. Only its own 'canceled' is called cancelled. */
const cancelled = (state: string) => state === 'withdrawn' ? 'The payment is cancelled. It was never sent to the card processor.'
  : state === 'canceled' ? 'The card processor confirmed it: the payment is cancelled and the hold is released.'
  : ['captured', 'partially_captured', 'refunded', 'partially_refunded'].includes(state) ? 'This payment was charged before it could be cancelled. It takes a refund.'
  : 'The request was recorded. The payment is not confirmed as cancelled. The release is tried again every minute.';

export default function AdminTrailPaymentsScreen() {
  'use no memo'; const pending = useRequireAdmin();
  const { isAuthed, role, userId } = useSession();
  const scope = usePrivateSurfaceKey();
  if (pending) return <ActivityIndicator accessible accessibilityLabel="Checking admin access" />;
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
  const [said, setSaid] = useState<{ text: string; failed: boolean; again?: Again } | null>(null);
  // What was looked for, and what is typed for the next time. Null: the list of what waits.
  const [word, setWord] = useState<string | null>(null), [typed, setTyped] = useState('');
  const looked = useRef<string | null>(null);

  const load = useCallback(async (after: string | null = null, keep: OpenTrailPayment[] = []) => {
    const mine = ++round.current, isCurrent = () => round.current === mine && owner.isCurrent(), find = looked.current;
    if (!after) setData({ state: 'loading' });
    const result = find === null ? await listTrailPayments(after, { owner, isCurrent }) : await findTrailPayments(find, { owner, isCurrent });
    if (!isCurrent()) return;
    setWord(find);
    setData(result.ok ? { state: 'ready', rows: [...keep, ...result.data.payments], next: result.data.next, payers: result.data.payers } : { state: 'error', message: staffErrorCopy(result.error, 'The payments could not be loaded.') });
  }, [owner]);
  function look(find: string | null) {
    if (sending.current) return;
    looked.current = find; setSaid(null); setReturns(null);
    void load();
  }
  usePrivateFocusEffect(useCallback(() => {
    void load();
    return () => { round.current++; looked.current = null; setData({ state: 'loading' }); setCases({}); setAmounts({}); setReturns(null); setSaid(null); setWord(null); setTyped(''); };
  }, [load]));

  /** One tap sends one request. What is shown afterwards is read again, never worked out from the answer. */
  async function send(key: string, request: (reference: string, session: Session) => Promise<Said>) {
    const reference = cases[key]?.trim() ?? '';
    if (sending.current || !isCaseReference(reference) || !owner.isCurrent()) return;
    const mine = round.current, session = { owner, isCurrent: () => round.current === mine && owner.isCurrent() };
    sending.current = true; setBusy(true); setSaid(null);
    try {
      const text = await request(reference, session);
      if (!session.isCurrent()) return;
      setSaid(typeof text === 'string' ? { text, failed: false } : { text: `Not confirmed: ${staffErrorCopy(text.error, 'the server gave no reason.')}`, failed: true, again: text.again });
      setReturns(null);
      await load();
    } finally {
      sending.current = false;
      if (owner.isCurrent()) setBusy(false);
    }
  }
  /** The same answer sent again after a lost one keeps its entry, so that it counts once. One that the server knows already as something else, or as corrected, is of no use any more. */
  const entryFor = (key: string) => entries.current[key] ??= newClientEventId();
  const forget = (key: string, reason?: string) => { if (reason === undefined || reason === 'other_entry') delete entries.current[key]; };
  const does: Actions = {
    cancel: row => void send(row.instruction, (reference, session) => cancelTrailPayment(row.instruction, reference, session).then(r => r.ok ? cancelled(r.data.state) : { error: r.error })),
    close: (row, byHand, promised) => void send(row.instruction, (reference, session) => closeTrailPayment(row.instruction, reference, row.seen, byHand, session).then(r => !r.ok ? { error: r.error }
      : `${promised ? `Recorded: ${promised} is what case ${reference} sends` : `The case is closed as ${reference}`}. No money moved. ${byHand ? toSend(row, byHand, reference) : `You find this payment again under ${reference}.`}`)),
    record: (row, minor, credit, more) => void send(row.instruction, (reference, session) => {
      const key = [row.instruction, reference, minor, credit === null ? 'none' : credit === undefined ? '' : 'for ' + credit].join(' '), entry = entryFor(key);
      return recordReturnedByHand(row.instruction, { entry, case: reference, amount_minor: minor, ...(credit !== undefined ? { credit } : {}), ...more }, session).then(r => {
        if (!r.ok) {
          forget(key, r.reason ?? 'unknown');
          const again: Again | undefined = !minor ? undefined
            : r.reason === 'already_sent' ? { warns: 'If the money has not left yet, do not send it.', label: 'The money has already been sent. Record it all the same', press: () => does.record(row, minor, credit, { ...more, already_sent: true }) }
            : r.reason === 'split' ? { warns: 'What still has to go back for anything else stays owed then, and has to be sent as well.', label: credit ? 'All of it was for this refund. Record it all the same' : 'None of it was for a refund. Record it all the same', press: () => does.record(row, minor, credit, { ...more, whole: true }) } : undefined;
          return { error: r.error, again };
        }
        forget(key);
        if (!minor) return `Recorded: it is money of its own, and none of what went back was for it. ${r.data.owed ? stillOwed(r.data.owed, row.currency) : ''}`.trim();
        return (r.data.entry === entry ? `Recorded: ${money(minor, row.currency)} was sent back by hand. ` : `${money(minor, row.currency)} was on record under this case already, and counts once. If you sent it a second time, record that under another case. `) + stillOwed(r.data.owed, row.currency);
      });
    }),
    same: (row, credit, as, smaller) => void send(row.instruction, (reference, session) => {
      const key = [row.instruction, reference, credit, 'is', as ?? ''].join(' ');
      return recordSameMoney(row.instruction, { entry: entryFor(key), case: reference, credit, same_as: as, ...(smaller ? { smaller: true } : {}) }, session).then(r => {
        if (!r.ok) {
          forget(key, r.reason ?? 'unknown');
          const right = row.refunds.find(one => one.credit === as);
          return { error: r.error, again: right && r.reason === 'smaller' ? { warns: 'What is more than that does not go back then.', label: `${money(right.amount, row.currency)} is right for all of it`, press: () => does.same(row, credit, as, true) } : undefined };
        }
        forget(key);
        return `Recorded: it is the same money, and does not go back a second time. ${stillOwed(r.data.owed, row.currency)}`;
      });
    }),
    takeOver: (row, one) => void send(row.instruction, (reference, session) => takeOverTrailCredit(row.instruction, { case: reference, credit: one.credit }, session).then(r => !r.ok ? { error: r.error }
      : `Case ${reference} took it over: neither the payer nor the app sends this ${money(one.amount, row.currency)} any more. ${askBefore(r.data, reference)}${r.data.sends === null
        ? 'Do not send it yet: first say below what it is. If it is money of its own, take it over once more after that, and then send it. It stays on the list until it is settled.'
        : `Send ${money(r.data.sends, row.currency)} by hand ${askBefore(r.data, reference) ? 'only after that' : 'now'}${r.data.sends < one.amount ? ', and not more than that' : ''}, and record it here afterwards. Until then it stays on the list.${r.data.sends > one.amount ? ' The carrier credits more now than before, so this is more than you saw here.' : ''}`}`)),
  };
  const correct = (row: ReturnedByHand) => send(row.entry, (reference, session) => correctReturnedByHand(row.entry, reference, session)
    .then(r => {
      if (!r.ok) return { error: r.error };
      for (const [key, entry] of Object.entries(entries.current)) if (entry === row.entry) forget(key);
      return `The entry is corrected and counts no longer. ${stillOwed(r.data.owed, row.currency)}${r.data.leaving ? ' The payer\'s account is being deleted or is gone already, so nobody can be reached there any more. Tell whoever is responsible now.' : ''}`;
    }));
  async function showReturns(before: string | null = null) {
    const mine = round.current, session = { owner, isCurrent: () => round.current === mine && owner.isCurrent() };
    const result = await listReturnedByHand(before, session);
    if (!session.isCurrent()) return;
    if (result.ok) setReturns(old => ({ rows: [...(before && old ? old.rows : []), ...result.data.returns], next: result.data.next }));
    else setSaid({ text: staffErrorCopy(result.error, 'The list could not be loaded.'), failed: true });
  }

  return (
    <View style={[a.screen, { paddingTop: insets.top }]}>
      <AdminHeader title="Trail payments" subtitle="Payments that somebody has to settle" />
      <FormScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={a.body} refreshControl={<RefreshControl refreshing={false} onRefresh={() => { if (!sending.current) void load(); }} />}>
        <View style={a.card}>
          <Text style={a.meta}>Asking to cancel ends a payment that has no outcome yet. It counts as cancelled only when the card processor confirms it.</Text>
          <Text style={a.meta}>Closing a case moves no money, refunds nobody and allows no new charge. A paid one leaves this list then, unless money still has to go back. It comes back when something else has to be settled.</Text>
          <Text style={a.meta}>Before you send money back yourself, close the case and say how much you will send, or take the refund over where that is offered below. If somebody else did that already, ask them first: the same money must not go back twice.</Text>
          <Text style={a.meta}>Record the money after you sent it. From then on it is not refunded again, and nobody waits for it any more. Closing a case does not record it.</Text>
          <Text style={a.meta}>If money goes back in another way, or the carrier credits more after that, you are asked below whether it is the same money. Until you answer, nobody sends it and the payer cannot take it.</Text>
        </View>
        <View style={a.card}>
          <TextInput style={a.input} accessibilityLabel="Payment number, payer's id or case reference" placeholder="Payment number, payer's id or case reference" autoCapitalize="none" autoCorrect={false} value={typed} editable={!busy}
            onChangeText={setTyped} testID="trail-payments-word" />
          <AdminButton label="Find a payment" disabled={busy || typed.trim().length < 4} onPress={() => look(typed.trim())} testID="trail-payments-find" />
          {word !== null && <>
            <Text style={a.meta}>Shown is what was found for “{word}”, also when nobody has to settle it.</Text>
            <AdminButton label="Back to the list" disabled={busy} onPress={() => { setTyped(''); look(null); }} testID="trail-payments-back" />
          </>}
        </View>
        {said && <Text style={said.failed ? a.formError : a.notice} accessibilityRole={said.failed ? 'alert' : undefined} accessibilityLiveRegion="polite" testID="trail-payment-said">{said.text}</Text>}
        {said?.again && <View style={a.card}>
          <Text style={a.formError}>{said.again.warns}</Text>
          <AdminButton label={said.again.label} tone="danger" disabled={busy} onPress={said.again.press} testID="trail-payment-again" />
        </View>}
        {data.state === 'loading' && <AdminLoading testID="trail-payments-loading" />}
        {data.state === 'error' && <AdminError message={data.message} onRetry={() => void load()} testID="trail-payments-error" />}
        {data.state === 'ready' && data.rows.length === 0 && <AdminEmpty message={word === null ? 'No Trail payment waits for anybody.'
          : data.payers ? 'No payment was found. The number, the payer\'s id or the case has to be complete and written exactly as it was.'
          : 'No payment was found by its number or a case. Both have to be complete and written exactly as they were. This server cannot look for a payer\'s id yet, so a person can have payments all the same.'} testID="trail-payments-empty" />}
        {data.state === 'ready' && data.rows.map(row => <PaymentCard key={row.instruction} row={row} busy={busy} does={does}
          reference={cases[row.instruction] ?? ''} onReference={value => setCases(old => ({ ...old, [row.instruction]: value }))}
          amount={amounts[row.instruction] ?? ''} onAmount={value => setAmounts(old => ({ ...old, [row.instruction]: value }))} />)}
        {data.state === 'ready' && data.next && <AdminButton label="Show more" disabled={busy} onPress={() => void load(data.next, data.rows)} testID="trail-payments-more" />}
        {data.state === 'ready' && !returns && <AdminButton label="Show money sent back by hand" disabled={busy} onPress={() => void showReturns()} testID="trail-returns-show" />}
        {data.state === 'ready' && returns?.rows.length === 0 && <AdminEmpty message="No money is on record as sent back by hand." testID="trail-returns-empty" />}
        {data.state === 'ready' && returns?.rows.map(row => {
          const reference = cases[row.entry] ?? '';
          return (
            <View key={row.entry} style={a.card} testID={`trail-return-${row.entry}`}>
              <Text style={a.cardTitle}>{row.provider} · {row.answer === 'sent' ? `${money(row.amount, row.currency)} sent back by hand` : row.answer === 'nothing' ? 'None of what went back was for a refund or credit' : row.same_as === null ? `${money(row.covers, row.currency)} that went back without a name was for a refund or credit` : 'A refund is the same money as another one'}</Text>
              <Text style={a.meta}>Case {row.case}, recorded {new Date(row.recorded_at).toLocaleString()}</Text>
              <Text style={a.mono} selectable>Payment {row.instruction}</Text>
              <Text style={a.mono} selectable>Payer {row.payer}</Text>
              {row.credit !== null && <Text style={a.mono} selectable>For {row.credit}</Text>}
              {row.same_as !== null && <Text style={a.mono} selectable>Same as {row.same_as}</Text>}
              {row.corrected_at ? <Text style={a.formError}>Corrected {new Date(row.corrected_at).toLocaleString()}, case {row.corrected_case}. It counts no longer.</Text> : <>
                <TextInput style={a.input} accessibilityLabel="Case reference for the correction" placeholder="Case reference for the correction" autoCapitalize="none" autoCorrect={false} value={reference} editable={!busy}
                  onChangeText={value => setCases(old => ({ ...old, [row.entry]: value }))} testID={`trail-return-case-${row.entry}`} />
                <AdminButton label="This entry is wrong" disabled={busy || !isCaseReference(reference.trim())} testID={`trail-return-correct-${row.entry}`} onPress={() => void correct(row)} />
              </>}
            </View>
          );
        })}
        {data.state === 'ready' && returns?.next && <AdminButton label="Show more entries" disabled={busy} onPress={() => void showReturns(returns.next)} testID="trail-returns-more" />}
      </FormScrollView>
    </View>
  );
}

/** One payment: why it is here, what still has to go back in which way, what became of every refund, and what can be said about it. */
function PaymentCard({ row, busy, does, reference, onReference, amount, onAmount }: {
  row: OpenTrailPayment; busy: boolean; does: Actions; reference: string; onReference: (value: string) => void; amount: string; onAmount: (value: string) => void;
}) {
  const why = reasonsOf(row), minor = amountOf(amount, row), off = busy || !isCaseReference(reference.trim()), at = row.instruction;
  const own = ownMoney(row), nameOf = (one: TrailRefund) => `refund ${row.refunds.indexOf(one) + 1}`;
  // Credits that nobody asked for are not among the refunds. They are counted on from there.
  const unasked = row.by_itself.filter(one => one.how === 'waits' && row.refunds.every(other => other.credit !== one.credit)), total = unasked.reduce((sum, one) => sum + one.amount, 0);
  // Whether there is anything here that money sent by hand can be for. Then it has to be said.
  const named = own.length + unasked.length > 0;
  return (
    <View style={a.card} testID={`trail-payment-${at}`}>
      <Text style={a.cardTitle}>{row.provider} · {money(row.amount, row.currency)}</Text>
      {why.map(text => <Text key={text} style={a.formError}>{text}</Text>)}
      {why.length === 0 && <Text style={a.meta}>Nobody has to settle this payment now.</Text>}
      {row.return_owed > 0 && <Text style={a.meta}>{stillOwed(row.return_owed, row.currency)}</Text>}
      {row.by_hand > 0 && <Text style={a.formError}>{money(row.by_hand, row.currency)} of it has to be sent back by hand.</Text>}
      {row.case_by_hand > 0 && <Text style={a.formError}>Case {row.case_closed_ref} said that it sends {money(row.case_by_hand, row.currency)}, and that is not on record yet. If that was not you, ask before you send anything.</Text>}
      {row.promise_void > 0 && <Text style={a.formError}>Case {row.case_closed_ref} said that it sends {money(row.promise_void, row.currency)} that is not needed any more, or not certain. Do not send that. Ask whether it was sent already, and record it if it was. Otherwise close the case once more under {row.case_closed_ref}.</Text>}
      {row.payer_can_take > 0 && !row.dispute_open && <Text style={a.meta}>The payer can take {money(row.payer_can_take, row.currency)} as a refund. Do not send that by hand.</Text>}
      {row.unclaimed > 0 && <Text style={a.meta}>{!unasked.length ? `The payer can take a refund of ${money(row.unclaimed, row.currency)} and has not asked for it yet. Do not send that by hand. Their account cannot be deleted before it went back.`
        : `What the payer has not asked for yet stands below.${row.unclaimed < total ? ` No more than ${money(row.unclaimed, row.currency)} of it can still go back.` : ''} Their account cannot be deleted before it went back.`}</Text>}
      {row.with_processor > 0 && <Text style={a.meta}>The card processor accepted {money(row.with_processor, row.currency)} and has not said how it ended. Do not send that by hand.</Text>}
      {row.returned_outside > 0 && <Text style={a.meta}>{money(row.returned_outside, row.currency)} is on record as sent back by hand.</Text>}
      {row.bank_returned > 0 && <Text style={a.meta}>The payer's bank took {money(row.bank_returned, row.currency)} back.</Text>}
      {row.refunded_directly > 0 && <Text style={a.meta}>The card processor refunded {money(row.refunded_directly, row.currency)} that nobody asked for here.</Text>}
      <Text style={a.mono} selectable>Payment {row.instruction}</Text>
      <Text style={a.mono} selectable>Trip {row.trip}</Text>
      <Text style={a.mono} selectable>Payer {row.payer}</Text>
      <Text style={a.meta}>{row.last_verified ? `The processor last said “${row.last_verified.state.replace(/_/g, ' ')}”, ${new Date(row.last_verified.at).toLocaleString()}` : 'The processor has not confirmed this payment yet'}
        {row.release_tries ? ` · Release tried ${row.release_tries} times` : ''}</Text>
      {row.taken && row.dispute_open && <Text style={a.meta}>Do not send any money before the bank has decided. The case can be closed after that.</Text>}
      {row.taken && row.refund_unanswered && <Text style={a.meta}>Close the case before you send this money back yourself. Until then the refund is sent again automatically. After closing, wait a few minutes and look at the card processor. Send money only if the refund did not go through there.</Text>}
      {row.taken && row.refund_ended && <Text style={a.meta}>A refund that had no answer is not sent any more. It may have gone through all the same. Wait a few minutes after it ended and look at the card processor. Send money only if the refund did not go through there.</Text>}
      {row.taken && (row.refund_accepted || row.refund_after_close || row.with_processor > 0) && <Text style={a.meta}>Do not send this money yourself: the refund is at the card processor, and closing the case does not stop it. Ask the processor how it ended, and to send its result again. Only that takes it off the list.</Text>}
      {row.taken && row.refund_waiting && <Text style={a.meta}>A refund was asked for or sent again a short time ago and may be on its way. Do not send the money yourself. The case can be closed later, at the latest in an hour.</Text>}
      {!!row.case_closed_ref && <Text style={a.meta}>Closed before, case {row.case_closed_ref}</Text>}
      {!!row.operator_case && <Text style={a.meta}>A cancellation was asked for before, case {row.operator_case}</Text>}
      <TextInput style={a.input} accessibilityLabel="Case reference" placeholder="Case reference, for example CASE-123" autoCapitalize="none" autoCorrect={false} value={reference} editable={!busy}
        onChangeText={onReference} testID={`trail-payment-case-${at}`} />
      {!row.taken && why.length > 0 && <AdminButton label="Ask to cancel" disabled={off} testID={`trail-payment-act-${at}`} onPress={() => does.cancel(row)} />}
      {row.taken && row.refunds.map((one, n) => (
        <View key={one.credit} testID={`trail-refund-${n + 1}-${at}`}>
          <Text style={a.label}>Refund {n + 1}: {money(one.amount, row.currency)} {standsAs(row, one)}</Text>
          <Text style={a.mono} selectable>{one.credit}</Text>
          {one.same_as !== null && <Text style={a.meta}>It is the same money as {nameOf(row.refunds.find(other => other.credit === one.same_as)!)}.</Text>}
          {one.sent > 0 && <Text style={a.meta}>{money(one.sent, row.currency)} was sent by hand for it.</Text>}
          {one.owes > 0 && one.owes !== one.amount && <Text style={a.meta}>{money(one.owes, row.currency)} of it still has to go back.</Text>}
          {one.guess && <Text style={a.meta}>The card processor did not say which refund it took back, so it may have been another one. Ask the processor before anybody sends anything for it.</Text>}
          {goesBack(row, one.credit)?.how === 'asked' && <Text style={a.meta}>Nobody pressed for this refund. The app asked for it by itself.</Text>}
          {one.state === 'offered' && goesBack(row, one.credit)?.how === 'waits' && <Waits one={goesBack(row, one.credit)!} n={n + 1} row={row} off={off} does={does} />}
          {askedAbout(row, one).map(text => <Text key={text} style={a.formError}>{text}.</Text>)}
          {one.asks === 'new' && goesBack(row, one.credit)?.how === 'stuck' && <TakeOver one={goesBack(row, one.credit)!} n={n + 1} row={row} off={off} does={does} />}
          {isPromised(row, one) && <Text style={a.formError}>Case {row.case_closed_ref} said that it sends money. If this is that money, only say so. If it is money of its own, both go back.</Text>}
          {isPromised(row, one) && promisedElse(row) > 0 && <Text style={a.formError}>It also said that it sends {money(promisedElse(row), row.currency)} for another refund, and that has to be settled first. If it was sent, record it for that refund. If it was not, close the case once more with the amount that it really sends.</Text>}
          {isPromised(row, one) && promisedElse(row) === 0 && <AdminButton label={`Refund ${n + 1} is what case ${row.case_closed_ref} said that it sends`} disabled={off} testID={`trail-refund-promised-${n + 1}-${at}`} onPress={() => does.close(row, row.case_by_hand + row.promise_other, `refund ${n + 1}`)} />}
          {row.maybe_replaced.includes(one.credit) && <Text style={a.formError}>A later refund may be the same money as refund {n + 1}. Find out at the carrier before you send anything, and say here what it is.</Text>}
          {(one.asks !== null || row.maybe_replaced.includes(one.credit)) && <AdminButton label={`Refund ${n + 1} is money of its own, and none of what went back was for it`} disabled={off} testID={`trail-refund-new-${n + 1}-${at}`} onPress={() => does.record(row, 0, one.credit)} />}
          {one.asks !== null && wentUnnamed(row) && <AdminButton label={`Refund ${n + 1} is the money that went back in another way`} disabled={off} testID={`trail-refund-sent-${n + 1}-${at}`} onPress={() => does.same(row, one.credit, null)} />}
          {sameAs(row, one).map(other => <AdminButton key={other.credit} label={`Refund ${n + 1} is the same money as ${nameOf(other)}${other.amount === one.amount ? '' : `, and ${money(other.amount, row.currency)} is the right amount`}`} disabled={off}
            testID={`trail-refund-same-${n + 1}-${row.refunds.indexOf(other) + 1}-${at}`} onPress={() => does.same(row, one.credit, other.credit)} />)}
        </View>
      ))}
      {row.taken && unasked.map((one, i) => {
        const n = row.refunds.length + i + 1;
        return (
          <View key={one.credit} testID={`trail-refund-${n}-${at}`}>
            <Text style={a.label}>Refund {n}: {money(one.amount, row.currency)} {standsAs(row, { state: 'offered' })}</Text>
            <Text style={a.mono} selectable>{one.credit}</Text>
            <Waits one={one} n={n} row={row} off={off} does={does} />
          </View>
        );
      })}
      {row.taken && <TextInput style={a.input} accessibilityLabel={`Amount by hand, in ${row.currency}`} placeholder={`Amount by hand, in ${row.currency}`} keyboardType="decimal-pad" value={amount} editable={!busy}
        onChangeText={onAmount} testID={`trail-payment-amount-${at}`} />}
      {canClose(row) && <>
        <AdminButton label="Close case. I will send this amount back by hand" disabled={off || minor === null} testID={`trail-payment-promise-${at}`} onPress={() => { if (minor !== null) does.close(row, minor); }} />
        <AdminButton label="Close case. I send no money" disabled={off} testID={`trail-payment-act-${at}`} onPress={() => does.close(row, 0)} />
      </>}
      {row.taken && !row.case_open && row.case_by_hand === 0 && row.by_hand > 0 && !row.refund_waiting && !row.dispute_open && <AdminButton label="I will send this amount back by hand" disabled={off || minor === null} testID={`trail-payment-promise-${at}`}
        onPress={() => { if (minor !== null) does.close(row, minor); }} />}
      {row.taken && !row.case_open && row.case_by_hand > 0 && <>
        <AdminButton label={`Case ${row.case_closed_ref} sends this amount instead`} disabled={off || minor === null} testID={`trail-payment-promise-${at}`} onPress={() => { if (minor !== null) does.close(row, minor); }} />
        <AdminButton label={`Case ${row.case_closed_ref} sends no more money`} disabled={off} testID={`trail-payment-act-${at}`} onPress={() => does.close(row, 0)} />
      </>}
      {row.taken && <>
        {minor !== null && row.return_owed > 0 && minor > row.return_owed && <Text style={a.formError}>This is more than what still has to go back.</Text>}
        {own.map(one => <AdminButton key={one.credit} label={`I have sent this amount, for ${nameOf(one)}`} disabled={off || minor === null} testID={`trail-payment-record-${row.refunds.indexOf(one) + 1}-${at}`}
          onPress={() => { if (minor !== null) does.record(row, minor, one.credit); }} />)}
        <AdminButton label={named ? 'I have sent this amount, for something else' : 'I have sent this amount'} disabled={off || minor === null} testID={`trail-payment-record-${at}`} onPress={() => { if (minor !== null) does.record(row, minor, named ? null : undefined); }} />
      </>}
    </View>
  );
}

/** What becomes of a credit that the payer does not take. */
function Waits({ one, n, row, off, does }: { one: CreditByItself; n: number; row: OpenTrailPayment; off: boolean; does: Actions }) {
  'use no memo'; const from = one.from === null ? null : new Date(one.from);
  return (
    <>
      <Text style={a.meta}>{row.dispute_open ? 'The payer\'s bank decides first. Until then the payer cannot take it, and it does not go back by itself.'
        : !canTakeOver(row) ? 'It does not go back by itself yet, because another refund of this payment has no outcome yet. Do not send it by hand before that.'
        : from === null && !row.case_open && row.refunds.some(other => other.state === 'done') ? 'Another credit of this payment went back already, and the carrier may have corrected that one. So this one does not go back by itself. The payer can take it, and if they do not, you are asked about it after a week.'
        : from === null ? 'It does not go back by itself yet, because something else about this payment has to be settled first.'
        : from > new Date() ? `If the payer does not take it, it goes back by itself after ${from.toLocaleString()}.` : `It was to go back by itself after ${from.toLocaleString()}, and has not yet. The app tries it again.`}</Text>
      {canTakeOver(row) && <TakeOver one={one} n={n} row={row} off={off} does={does} />}
    </>
  );
}

/** Whoever sends a credit by hand takes it over first. Then the payer and the app do not send it any more, and anybody else here sees whose case has it. */
function TakeOver({ one, n, row, off, does }: { one: CreditByItself; n: number; row: OpenTrailPayment; off: boolean; does: Actions }) {
  if (!canTakeOver(row)) return <Text style={a.meta}>{row.dispute_open ? 'The payer\'s bank decides first.' : 'Another refund of this payment has no outcome yet.'} Do not send this one by hand before that.</Text>;
  return (
    <>
      <Text style={a.meta}>{one.how === 'stuck' ? 'Take it over before you send it, so that nobody else here sends it too. Then send it, then record it here.'
        : 'To send it by hand instead, take it over first. From then on neither the payer nor the app sends it, so you have to. Take it over, then send it, then record it here.'}</Text>
      <AdminButton label={`Take over refund ${n}. I will send it by hand`} disabled={off} testID={`trail-refund-take-${n}-${row.instruction}`} onPress={() => does.takeOver(row, one)} />
    </>
  );
}
