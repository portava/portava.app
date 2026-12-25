import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { uuid } from 'expo-modules-core';
import { z } from 'zod';
import { Button as ReviewButton } from '../../eventMenu/controls.tsx';
import { ZonedTimeField } from '../shared/ZonedTimeField.tsx';
import { tripInstantLabel, reviewedTimeSeconds, typedTimeFromSeconds } from '../shared/tripLocalTime.ts';
import { TrailFarePayments } from './TrailFarePayments.tsx';
import { CompassTrailPreview } from './CompassTrailPreview.tsx';
import { TrailPartyProposal } from './TrailPartyProposal.tsx';
import { TRAIL_PAYMENT_TEXT, trailPaymentNotice } from '../shared/trailPaymentNotice.ts';
import { ds } from '../../discovery/shared/discoveryStyles.ts';
import { space } from '../../../theme/tokens.ts';
import { amountText, displayAmount, minorAmount, moneyText } from '../../eventMenu/api.ts';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi, requestNotSent } from '../../../services/ownedApiRequest.ts';
import { usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { useScreenFocused } from '../../../hooks/useScreenFocused.ts'; import { formatList, formatSpan, formatStoredClock, latinDigits, inOrder, tr, sentenceGap, joinSentences } from '../../../i18n/index.ts'; import { shownCode } from '../../../lib/shownCode.ts'; import { commaList, dotted, fromTo } from '../../../lib/inLine.ts';

const id = z.string().uuid();
const integer = z.number().int().nonnegative().safe();
const list = z.object({ requests: z.array(z.object({ request: id, current: z.boolean(), title: z.string().nullable().optional() })) });
const detail = z.object({
  selection_budget:z.object({currency:z.string().regex(/^[A-Z]{3}$/),remaining_minor:z.string().regex(/^-?\d+$/),
    selected_credit_minor:z.string().regex(/^\d+$/),service_selected_credit_minor:z.string().regex(/^\d+$/).optional()}).nullable().optional(),
  private_walk_options:z.array(z.object({key:z.string(),from_name:z.string(),to_name:z.string(),seconds:integer,until:integer,fare:integer.optional(),currency:z.string().optional(),mode:z.string().optional()})).optional(),
  additional_fare_budgets:z.array(z.object({currency:z.string().regex(/^[A-Z]{3}$/),remaining_minor:z.string().regex(/^-?\d+$/)})).optional(),
  request: id, scope: z.literal('whole_trail'), quote: id.nullable(), version: id.nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/), revision: integer.nullable(), generation: integer.nullable(),
  stop_attendees: z.array(z.array(id)).nullable().optional(), leg_passengers: z.array(z.array(id)).nullable().optional(),
  attendees: z.array(id).optional(), members: z.array(z.object({id,name:z.string().nullable()})).optional(),
  deadline: integer, ready: integer, session_budget: integer.nullable(), session_requirements: z.array(z.string()).nullable(),
  my_facts: z.record(z.unknown()).nullable(), can_approve: z.boolean(),
  attendance_decision: z.string().nullable(), payment_decision: z.string().nullable(), attending: z.boolean(), paying: z.boolean(), approved: z.boolean(), facts_shared: z.boolean(),
  reapprove_attendance:z.boolean().optional(),reapprove_payment:z.boolean().optional(),
  // The viewer's own payment was sent to the card processor, is being taken without an outcome yet, or all of theirs have ended for good. `ended_fares`: which ones have.
  payment_sent:z.boolean().optional(),withdrawal_paused:z.boolean().optional(),payment_pending:z.boolean().optional(),payment_ended:z.boolean().optional(),ended_fares:z.array(integer).nullable().optional(),
  // The same for fares that they share, through somebody else's payment. `share_ended`: with those, none is left.
  share_ended:z.boolean().optional(),share_ended_fares:z.array(integer).nullable().optional(),
  // Theirs is on hold and somebody else's share is not yet. And fares for an activity that another payment is for, theirs or anybody's on the trip: not settled, or taken and not refunded.
  share_waiting_fares:z.array(integer).nullable().optional(),earlier_pending_fares:z.array(integer).nullable().optional(),earlier_taken_fares:z.array(integer).nullable().optional(),
  attendance_approved: z.boolean(), payment_approved: z.boolean(), my_amount: integer, my_shares: z.array(integer),
  stops: z.array(z.object({ stop: id, name: z.string(), start: integer, duration: integer, price: integer,end_name:z.string().optional(),booking_service:z.object({kind:z.string(),issuer:z.string(),occurrence:z.string(),movement:z.object({end_place:id,mode:z.string(),travel_seconds:integer,walking:integer}).optional()}).optional() })).min(2).max(16),
  legs: z.array(z.object({ from_stop: id, to_stop: id, fare: integer, mode: z.string(), provider: z.string(),
    seconds: integer, depart_from: integer, depart_until: integer, until: integer, party: integer, capacity: integer.optional() })).nullable(),
  previous_my_shares: z.array(integer).nullable().optional(),
  allocation_editor: z.object({ allocations: z.array(z.record(id, integer)).nullable(),
    payers: z.array(z.object({ id, name: z.string().nullable(), approved: z.boolean() })).nullable() }).nullable(),
});
type Review = z.infer<typeof detail>;
// The hold is the card processor's and ends apart from the permission.
const holdAfterWithdrawal = {
  released: `${sentenceGap()}${tr('tripPayments.theHoldFundsReleased')}`,
  releasing: `${sentenceGap()}${tr('tripPayments.theHoldFundsNotConfirmedReleasedYet')}`,
  unknown: `${sentenceGap()}${tr('tripPayments.weCouldNotCheckWhetherFundsStill')}`,
};
const PAYMENT_ENDED = tr('tripPayments.yourPaymentTheseFaresHasEndedCannot');
const SHARE_ENDED = tr('tripPayments.somebodyElsesPaymentFaresHasEndedSo');
const faresOf = (lines: number[]) => formatList(lines.map(line => tr('tripPayments.fareNumber', { line: line+1 })));
/** What is said about fares that nobody can pay any more, the viewer's own and those that somebody else let go. */
const endedFares = (mine: number[], shared: number[], noneLeft: boolean) => joinSentences(
  mine.length ? tr('tripPayments.yourPaymentHasEndedCannotStartedAgain', { fares: faresOf(mine) }) : '',
  shared.length ? tr('tripPayments.somebodyElsesPaymentHasEndedSoThey', { count: shared.length, fares: faresOf(shared) }) : '',
  noneLeft ? tr('tripPayments.payingReviewTakesNewFares') : tr('tripPayments.youCanStillApprovePayOtherFares'));
const capital = (said: string) => said[0]!.toUpperCase()+said.slice(1);
/** What is said about fares that can be approved and held, and are not charged yet. None of them is called paid. */
const waitingFares = (others: number[], pending: number[], taken: number[]) => joinSentences(
  others.length ? tr('tripPayments.heldWaitingOthersNobodyChargedBefore2', { fares: capital(faresOf(others)) }) : '',
  pending.length ? tr('tripPayments.waitsEarlierPaymentSameActivityYours', { fares: capital(faresOf(pending)) }) : '',
  taken.length ? tr('tripPayments.anEarlierPaymentSameActivityWentThrough', { fares: capital(faresOf(taken)) }) : '');
const PAYMENT_PENDING = tr('tripPayments.aPaymentStartedReviewHasNoConfirmed');
const PAYMENT_PAUSED = tr('tripPayments.somebodyElsesPaymentFareShareAlready');
const releasedHold = z.enum(['released','releasing','unknown']).optional().catch('unknown');
type Line = { label: string; amount: number; timing: string };
const localTime = (seconds: number, zone: string) => {
  const at = new Date(seconds * 1000);
  return Number.isFinite(at.getTime()) ? tripInstantLabel(at.toISOString(),zone) : tr('tripPayments.timeUnavailable');
};

function lines(review: Review, zone: string): Line[] {
  const labels = new Map(review.stops.map(stop => [stop.stop, stop.name]));
  const departures = new Map(review.stops.map(stop => [stop.stop, stop.end_name ?? stop.name]));
  return [
    ...review.stops.map(stop => ({ label: stop.booking_service ? dotted(stop.end_name ? inOrder(stop.name,stop.end_name) : stop.name, shownCode(stop.booking_service.kind), stop.booking_service.issuer, stop.booking_service.occurrence) : stop.name, amount: stop.price,
      timing: fromTo(localTime(stop.start, zone), localTime(stop.start + stop.duration, zone)) })),
    ...(review.legs ?? []).map(leg => ({
      label: inOrder(departures.get(leg.from_stop) ?? tr('tripPayments.origin'), labels.get(leg.to_stop) ?? tr('tripPayments.returnPlace')),
      amount: leg.fare, timing: leg.capacity === undefined ? tr('tripPayments.travelersDepartQuoteExpires', { count: leg.party, provider: leg.provider, mode: shownCode(leg.mode), localTime: localTime(leg.depart_from, zone), localTime2: localTime(leg.depart_until, zone), localTime3: localTime(leg.until, zone) }) : tr('tripPayments.travelersCapacityDepartQuoteExpires', { count: leg.party, provider: leg.provider, mode: shownCode(leg.mode), capacity: leg.capacity, localTime: localTime(leg.depart_from, zone), localTime2: localTime(leg.depart_until, zone), localTime3: localTime(leg.until, zone) }
),
    })),
  ];
}

/** On the card itself nothing keeps a line off its edge; the heading stands at `space.lg`, and a button has `space.sm` of its own. */
const onCard = StyleSheet.create({ text: { paddingHorizontal: space.lg, paddingBottom: space.md }, actions: { paddingHorizontal: space.sm } });

function Button({ title, run, disabled = false }: { title: string; run: () => void; disabled?: boolean }) {
  return <ReviewButton label={title} onPress={run} disabled={disabled}/>;
}

function PrivateFacts({ review, zone, share }: { review: Review; zone: string; share: (facts: object) => void }) {
  const [open, setOpen] = useState(false);
  const prior = review.my_facts;
  const money = (value: unknown) => typeof value === 'number' ? displayAmount(value, review.currency) : '';
  const [budget, setBudget] = useState(money(prior?.budget_minor ?? review.session_budget));
  const savedSchedule=z.array(z.object({day:z.string(),minor:integer})).safeParse(prior?.reserve_schedule);
  const dated=savedSchedule.success?savedSchedule.data:[];
  const [reserve, setReserve] = useState(money(Number(prior?.reserve_minor??0)-dated.reduce((sum,row)=>sum+row.minor,0)));
  const [days,setDays]=useState(dated.map(row=>row.day+' '+money(row.minor)).join('\n'));
  const savedLimits=z.record(z.object({budget_minor:integer,reserve_minor:integer})).safeParse(prior?.currency_limits);
  const [extraLimits,setExtraLimits]=useState(() => Object.entries(savedLimits.success?savedLimits.data:{})
    .map(([unit,limit])=>unit+' '+displayAmount(limit.budget_minor,unit)+' '+displayAmount(limit.reserve_minor,unit)).join('\n'));
  const [walk, setWalk] = useState(String(prior?.walk_limit ?? ''));
  const originalReady = typeof prior?.ready_at === 'number' ? prior.ready_at : review.ready;
  const originalReturn = typeof prior?.deadline === 'number' ? prior.deadline : review.deadline;
  const [readyTime, setReadyTime] = useState(() => typedTimeFromSeconds(originalReady, zone));
  const [returnTime, setReturnTime] = useState(() => typedTimeFromSeconds(originalReturn, zone));
  const [prep, setPrep] = useState(String(prior?.endpoint_prep ?? 0));
  const [walks,setWalks]=useState<string[]>(Array.isArray(prior?.private_walks)?prior.private_walks.filter((x):x is string=>typeof x==='string'):[]);
  const [originWalk,setOriginWalk]=useState<string|null>(typeof prior?.private_origin_walk==='string'?prior.private_origin_walk:null);
  const [goal, setGoal] = useState('');
  const [calendar, setCalendar] = useState(prior?.calendar_complete === true);
  const [recurrence, setRecurrence] = useState(prior?.recurrence_complete === true);
  const [confirmed, setConfirmed] = useState(false);
  const [issue, setIssue] = useState('');
  const modes = [...new Set(review.legs?.map(leg => leg.mode))];
  function send() {
    try {
      const schedule=days.trim()?latinDigits(days).trim().split(/\n/).map(line=>{
        const match=/^(\d{4}-\d{2}-\d{2})\s+(\S+)$/.exec(line.trim());
        if(!match || new Date(match[1]+'T00:00:00Z').toISOString().slice(0,10)!==match[1]) throw new Error();
        const minor=minorAmount(match[2]!,review.currency);
        if(minor<=0) throw new Error();
        return {day:match[1]!,minor};
      }):[];
      if(new Set(schedule.map(r=>r.day)).size!==schedule.length || schedule.length>366) throw new Error();
      const limits:Record<string,{budget_minor:number;reserve_minor:number}>={};
      for (const line of extraLimits.trim()?latinDigits(extraLimits).trim().split(/\n/):[]) {
        const match=/^([A-Z]{3})\s+(\S+)\s+(\S+)$/.exec(line.trim().toUpperCase());
        if (!match || match[1]===review.currency || limits[match[1]!]) throw new Error();
        const unit=match[1]!, maximum=minorAmount(match[2]!,unit), protectedMinor=minorAmount(match[3]!,unit);
        if(protectedMinor>maximum || Object.keys(limits).length>=16) throw new Error();
        limits[unit]={budget_minor:maximum,reserve_minor:protectedMinor};
      }
      const total = minorAmount(budget, review.currency);
      const protectedAmount=schedule.reduce((sum,row)=>sum+row.minor,minorAmount(reserve,review.currency));
      if(!Number.isSafeInteger(protectedAmount)) throw new Error();
      if (protectedAmount > total || (review.session_budget !== null && total - protectedAmount !== review.session_budget)) {
        setIssue(tr('tripPayments.checkReserveSpendableAmountReviewed')); return;
      }
      if (!/^\d+$/.test(walk) || !Number.isSafeInteger(Number(walk))) throw new Error();
      if (!confirmed || (!prior && !goal.trim())) throw new Error();
      const readyAt = reviewedTimeSeconds(readyTime, zone, 'personal start time', originalReady);
      const deadline = reviewedTimeSeconds(returnTime, zone, 'personal return time', originalReturn);
      if (readyAt >= deadline) { setIssue(tr('tripPayments.yourReturnMustLaterThanStart')); return; }
      if (!/^\d+$/.test(prep) || !Number.isSafeInteger(Number(prep))) { setIssue(tr('tripPayments.enterPreparationTimeWholeSeconds')); return; }
      const facts = prior ?? {
        commitments: [],
        endpoint_access: {}, modes, requirements: review.session_requirements ?? [],
        goals: { [goal.trim()]: { target: 1, weight: 1 } }, stop_coverage: review.stops.map(() => ({})),
        origin_confirmed: true, use_group_route: true,
      };
      share({ ...facts, ...(extraLimits.trim() || prior?.currency_limits ? {currency_limits:limits}:{}), ...(schedule.length || prior?.reserve_schedule ? {reserve_schedule:schedule}:{}), ...(originWalk || prior?.private_origin_walk ? {private_origin_walk:originWalk && walks.includes(originWalk)?originWalk:null}:{}), ...(walks.length ? {modes:[...new Set([...(Array.isArray(facts.modes)?facts.modes:modes),...walks.map(k=>review.private_walk_options?.find(w=>w.key===k)?.mode??'walk')])]}:{}), ...(walks.length || prior?.private_walks ? {private_walks:walks}:{}), ready_at: readyAt, deadline, endpoint_prep: Number(prep), budget_minor: total, reserve_minor: protectedAmount, walk_limit: Number(walk),
        calendar_complete: calendar, recurrence_complete: recurrence });
    } catch { setIssue(tr('tripPayments.reviewTimesAmountsWalkingLimitGoalBefore')); }
  }
  if (!open) return <Button title={prior ? tr('tripPayments.reviewMyPrivateConstraints') : tr('tripPayments.shareMyPlanningConstraints')} run={() => setOpen(true)}/>;
  return <View>
    <Text style={ds.title}>{tr('tripPayments.privatePlanningConstraints')}</Text>
    <Text style={ds.detail}>{prior ? tr('tripPayments.yourRecordedRouteCommitmentsGoalsAccessibility') :
      tr('tripPayments.theGroupStartingPlaceAppliesUnlessChoose')}</Text>
    <Text style={ds.detail}>{tr('tripPayments.planWindowRouteModes', { localTime: localTime(review.ready, zone), localTime2: localTime(review.deadline, zone), modes: commaList(modes.map(shownCode)) })}</Text>
    {review.session_budget === null && <>
      <ZonedTimeField label={tr('tripPayments.myEarliestStart')} zone={zone} value={readyTime} onChange={setReadyTime} testID="trail-personal-start"/>
      <ZonedTimeField label={tr('tripPayments.myFirmReturn')} zone={zone} value={returnTime} onChange={setReturnTime} testID="trail-personal-return"/>
    </>}
    <Text>{tr('tripPayments.preparationReturnPointSeconds')}</Text><TextInput accessibilityLabel={tr('tripPayments.returnPreparationInSeconds')} style={ds.input} value={prep} onChangeText={(v) => setPrep(latinDigits(v))} keyboardType="number-pad"/>
    {typeof prior?.ready_at === 'number' && typeof prior.deadline === 'number' &&
      <Text style={ds.detail}>{tr('tripPayments.yourPersonalWindow', { localTime: localTime(prior.ready_at, zone), localTime2: localTime(prior.deadline, zone) })}</Text>}
    {Array.isArray(prior?.requirements) && prior.requirements.length > 0 &&
      <Text style={ds.detail}>{tr('tripPayments.yourAccessibilityRequirements', { requirements: commaList(prior.requirements.filter((x): x is string => typeof x === 'string')) })}</Text>}
    {prior?.goals && typeof prior.goals === 'object' ?
      <Text style={ds.detail}>{tr('tripPayments.yourRecordedGoals', { keys: commaList(Object.keys(prior.goals)) })}</Text> : null}
    {review.session_budget !== null && <Text style={ds.detail}>{tr('tripPayments.reviewedSpendableAmount', { money: moneyText(review.session_budget, review.currency) })}</Text>}
    <Text>{tr('tripPayments.additionalReservesDayEnterOneDateAmount', { currency: review.currency })}</Text>
    <TextInput accessibilityLabel={tr('tripPayments.additionalReservesByDay')} placeholder="2027-01-15 12.50" multiline style={ds.input} value={days} onChangeText={setDays}/>
    <Text>{tr('tripPayments.additionalCurrencyLimits')}</Text>
    <TextInput accessibilityLabel={tr('tripPayments.additionalCurrencyLimits')} placeholder={tr('tripPayments.eur5010CurrencyBudgetReserve')} multiline style={ds.input} value={extraLimits} onChangeText={setExtraLimits}/>
    <Text>{tr('tripPayments.budgetIncludingReserve', { currency: review.currency })}</Text><TextInput accessibilityLabel={tr('tripPayments.budgetIncludingReserve2')} style={ds.input} value={budget} onChangeText={setBudget} keyboardType="decimal-pad"/>
    <Text>{tr('tripPayments.protectedReserve', { currency: review.currency })}</Text><TextInput accessibilityLabel={tr('tripPayments.protectedReserve2')} style={ds.input} value={reserve} onChangeText={setReserve} keyboardType="decimal-pad"/>
    <Text>{tr('tripPayments.walkingLimitInMeters')}</Text><TextInput accessibilityLabel={tr('tripPayments.walkingLimitInMeters')} style={ds.input} value={walk} onChangeText={(v) => setWalk(latinDigits(v))} keyboardType="number-pad"/>
    {!prior && <><Text>{tr('tripPayments.personalGoal')}</Text><TextInput accessibilityLabel={tr('tripPayments.personalGoal')} style={ds.input} value={goal} maxLength={128} onChangeText={setGoal}/></>}
    {review.private_walk_options?.map(w=><View key={w.key}>
      <ReviewButton label={w.fare ? tr('tripPayments.useMyRideFromTo', { mode: shownCode(w.mode ?? ''), money: moneyText(w.fare,w.currency??review.currency), from: w.from_name, to: w.to_name, span: formatSpan(Math.ceil(w.seconds/60), 'minute', 'short') }) : tr('tripPayments.useMyWalkFromTo', { from: w.from_name, to: w.to_name, span: formatSpan(Math.ceil(w.seconds/60), 'minute', 'short') })} selected={walks.includes(w.key)} onPress={()=>{
        if(walks.includes(w.key) && originWalk===w.key)setOriginWalk(null);
        setWalks(old=>old.includes(w.key)?old.filter(k=>k!==w.key):[...old,w.key]);
      }}/>
      {walks.includes(w.key) && <ReviewButton label={tr('tripPayments.startMyDayUsing', { from: w.from_name, mode: shownCode(w.mode??'walk'), to: w.to_name })} selected={originWalk===w.key}
        onPress={()=>setOriginWalk(old=>old===w.key?null:w.key)}/>}
    </View>)}
    {walks.some(k=>!review.private_walk_options?.some(w=>w.key===k)) && <Button title={tr('tripPayments.removeUnavailableRouteQuotes')} run={()=>setWalks(walks.filter(k=>review.private_walk_options?.some(w=>w.key===k)))}/>}
    <ReviewButton label={tr('tripPayments.myCalendarCoversPlanWindow')} selected={calendar} onPress={() => setCalendar(x => !x)}/>
    <ReviewButton label={tr('tripPayments.myRepeatingCommitmentsCovered')} selected={recurrence} onPress={() => setRecurrence(x => !x)}/>
    <ReviewButton label={tr('tripPayments.theseRoutePersonalConstraintsApplyMe')} selected={confirmed} onPress={() => setConfirmed(x => !x)}/>
    {!!issue && <Text accessibilityLiveRegion="polite">{issue}</Text>}
    <Button title={tr('tripPayments.shareReviewedConstraints')} disabled={!confirmed} run={send}/>
    <Button title={tr('tripPayments.closePrivateConstraints')} run={() => setOpen(false)}/>
  </View>;
}

function SplitEditor({ review, publish, zone }: { review: Review; zone:string; publish: (shares: Record<string, number>[]) => void }) {
  const editor = review.allocation_editor!;
  const payers = editor.payers ?? [];
  const rows = lines(review, zone);
  const [values, setValues] = useState(() => rows.map((_, i) => Object.fromEntries(payers.map(p =>
    [p.id, displayAmount(editor.allocations?.[i]?.[p.id] ?? 0, review.currency)]))));
  const [issue, setIssue] = useState('');
  const label = (p: typeof payers[number]) => p.name ? tr('tripPayments.nameWithCode', { name: p.name, code: p.id.slice(-6) }) : p.id;
  function equal(i: number) {
    const ids = payers.map(p => p.id).sort();
    if (!ids.length) return;
    const base = Math.floor(rows[i]!.amount / ids.length), extra = rows[i]!.amount % ids.length;
    const split = Object.fromEntries(ids.map((key, index) => [key, displayAmount(base + Number(index < extra), review.currency)]));
    setValues(old => old.map((row, j) => i === j ? split : row));
  }
  function save() {
    try {
      const amounts = values.map((row, i) => {
        const result: Record<string, number> = {};
        let remaining = rows[i]!.amount;
        for (const p of payers) {
          const value = minorAmount(row[p.id] ?? '', review.currency);
          if (value > remaining) throw new Error();
          remaining -= value;
          if (value) result[p.id] = value;
        }
        if (remaining) throw new Error();
        return result;
      });
      publish(amounts);
    } catch { setIssue(tr('tripPayments.enterValidAmountsAddUpQuoteEvery')); }
  }
  return <View>{rows.map((line, i) => <View key={i}>
    <Text style={ds.title}>{line.label} · {moneyText(line.amount, review.currency)}</Text>
    {payers.map(p => <View key={p.id}><Text style={ds.detail}>{label(p)}</Text>
      <TextInput style={ds.input} accessibilityLabel={tr('tripPayments.shareFor', { label: line.label, label2: label(p) })} value={values[i]?.[p.id] ?? ''}
        keyboardType="decimal-pad" onChangeText={s => setValues(old => old.map((row, j) => j === i ? { ...row, [p.id]: s } : row))}/>
    </View>)}
    {!!payers.length && <Button title={tr('tripPayments.splitEqually', { label: line.label })} run={() => equal(i)}/>}
  </View>)}
    {issue ? <Text accessibilityLiveRegion="polite">{issue}</Text> : null}
    <Button title={tr('tripPayments.publishProposedSplit')} run={save}/>
  </View>;
}

export function WholeTrailReviews({ tripId, zone }: { tripId: string; zone?: string | null }) {
  const focused = useScreenFocused();
  const viewerScope = usePrivateSurfaceKey();
  const displayZone = zone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  return focused ? <Session key={viewerScope + '/' + tripId + '/' + displayZone} tripId={tripId} zone={displayZone}/> : null;
}

const routinesSchema=z.object({version:id,rules:z.array(z.object({rule:id,revision:z.string(),label:z.string(),
  local_time:z.string(),timezone:z.string(),attending:z.boolean().nullable()}))});
function PersonalRoutines({url,version,save}:{url:string;version:string;save:(endpoint:string,body:object)=>Promise<void>}) {
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [rules, setRules] = useState<z.infer<typeof routinesSchema>['rules'] | 'failed' | null>(null);

  useEffect(() => {
    if (!open) return;
    const owner = captureMessagingOwnerRequest();
    if (!owner) { setRules('failed'); return; }
    void (async () => {
      const response = await fetchOwnedApi(url, {owner});
      if (!response.ok) throw new Error();
      const data = routinesSchema.parse(await response.json());
      if (data.version !== version) throw new Error();
      if (owner.isCurrent()) setRules(data.rules);
    })().catch(() => { if (owner.isCurrent()) setRules('failed'); });
    return () => owner.invalidate();
  }, [open, url, version, attempt]);

  return <View>
    <Button title={tr('tripPayments.reviewMyRecurringCommitments')} run={() => { setRules(null); setOpen(!open); }}/>
    {open && (rules === null ? (
      <Text accessibilityLiveRegion="polite">{tr('tripPayments.checkingRecurringCommitments')}</Text>
    ) : rules === 'failed' ? (
      <View>
        <Text accessibilityRole="alert">{tr('tripPayments.recurringCommitmentsCouldNotRead')}</Text>
        <Button title={tr('tripPayments.retryRecurringCommitments')} run={() => { setRules(null); setAttempt(value => value + 1); }}/>
      </View>
    ) : rules.length === 0 ? (
      <Text accessibilityLiveRegion="polite">{tr('tripPayments.noTripRoutinesPeriod')}</Text>
    ) : rules.map(r => <View key={r.rule}>
      <Text>{dotted(r.label, formatStoredClock(r.local_time), r.timezone)}</Text>
      {[true, false].map(attending => <ReviewButton key={String(attending)} selected={r.attending === attending}
        label={attending ? tr('tripPayments.iAttend') : tr('tripPayments.iDoNotAttend')}
        onPress={() => void save('/routines', {version, rule:r.rule, revision:r.revision, attending})}/>)}
    </View>))}
  </View>;
}

function personalRoutes(review:Review) {
  const facts=review.my_facts;
  const selected=z.array(z.string()).safeParse(facts?.private_walks);
  const start=typeof facts?.private_origin_walk==='string' ? facts.private_origin_walk : null;
  const keys=new Set(selected.success ? selected.data : []);
  if(start) keys.add(start);
  return [...keys].sort().map(key=>({
    key, start:key===start, route:review.private_walk_options?.find(route=>route.key===key),
  }));
}

function personalReturn(review:Review) {
  const deadline=review.my_facts?.deadline;
  return typeof deadline==='number' ? Math.min(deadline,review.deadline) : review.deadline;
}

function changedPeople(before:Review,after:Review) {
  const names=new Map([...before.members??[],...after.members??[]].map(m=>[m.id,m.name??m.id]));
  const people=new Set([...before.attendees??[],...after.attendees??[]]);
  const schedule=(r:Review,person:string)=>JSON.stringify([
    r.attendees?.includes(person)?[r.ready,r.deadline]:null,
    r.stops.flatMap((stop,i)=>(r.stop_attendees?.[i]??r.attendees??[]).includes(person)
      ?[[stop.stop,stop.name,stop.start,stop.duration,stop.booking_service]]:[]),
    (r.legs??[]).flatMap((leg,i)=>(r.leg_passengers?.[i]??r.attendees??[]).includes(person)
      ?[[leg.from_stop,leg.to_stop,leg.mode,leg.provider,leg.depart_from,leg.depart_until,leg.seconds]]:[]),
  ]);
  const changed=[...people].filter(id=>schedule(before,id)!==schedule(after,id)).map(id=>names.get(id)??id);
  const payerIds=new Set([...(before.allocation_editor?.payers??[]),...(after.allocation_editor?.payers??[])].map(p=>p.id));
  const cost=(r:Review,id:string)=>r.allocation_editor!.allocations!.reduce((total,row)=>total+(row[id]??0),0);
  const costs=before.allocation_editor?.allocations && after.allocation_editor?.allocations
    ? [...payerIds].filter(id=>before.currency!==after.currency || cost(before,id)!==cost(after,id)).map(id=>names.get(id)??id) : [];
  return [
    ...(personalReturn(before)!==personalReturn(after)?[tr('tripPayments.firmReturnChanges')]:[]),
    ...(JSON.stringify(personalRoutes(before))!==JSON.stringify(personalRoutes(after))?[tr('tripPayments.privateConnectionChanges')]:[]),
    ...(changed.length?[tr('tripPayments.scheduleChangesFor', { names: commaList(changed) })]:[]),...(costs.length?[tr('tripPayments.costChangesFor', { names: commaList(costs) })]:[]),
    ...(before.currency!==after.currency || before.my_amount!==after.my_amount?[tr('tripPayments.yourProposedCostChanges', { before: moneyText(before.my_amount,before.currency), after: moneyText(after.my_amount,after.currency) })]:[])];
}

function TripAlternatives({base, options, choose, zone}:{base:string;zone:string; options:z.infer<typeof list>['requests']; choose:(id:string)=>void}) {
  const [first,setFirst]=useState<string|null>(null);
  const [pair,setPair]=useState<Review[]>([]);
  const [message,setMessage]=useState('');
  const reader=useRef<ReturnType<typeof captureMessagingOwnerRequest>>(null);
  useEffect(()=>()=>reader.current?.invalidate(),[]);
  async function compare(second:string) {
    if (!first || second===first) return;
    reader.current?.invalidate();
    const owner=captureMessagingOwnerRequest(); reader.current=owner;
    setPair([]);setMessage(tr('tripPayments.readingBothAlternatives'));
    if (!owner) {setMessage(tr('tripPayments.signCompareAlternatives'));return;}
    try {
      const reviews=await Promise.all([first,second].map(async key=>{
        const response=await fetchOwnedApi(base+'/'+key+'?accounting=selection',{owner});
        if(!response.ok) throw new Error();
        const view=detail.parse(await response.json());
        if(view.request!==key || !view.version || !view.quote) throw new Error();
        return view;
      }));
      if(owner.isCurrent()){setPair(reviews);setMessage('');}
    } catch {if(owner.isCurrent()) setMessage(tr('tripPayments.bothAlternativesNeedCurrentVisibleQuote'));}
  }
  return <View>
    <Text style={ds.title}>{tr('tripPayments.compareTripAlternatives')}</Text>
    {options.map((o,i)=><Button key={o.request} title={tr(first ? 'tripPayments.compareWithTrail' : 'tripPayments.compareTrail', { title: o.title || tr('tripPayments.trailNumber', { number: i+1 }) })}
      disabled={first===o.request} run={()=>{if(first) void compare(o.request);else setFirst(o.request);}}/>)}
    {first && <Button title={tr('tripPayments.clearComparison')} run={()=>{reader.current?.invalidate();setFirst(null);setPair([]);setMessage('');}}/>}
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    {pair[0] && pair[1] && changedPeople(pair[0],pair[1]).map(line=><Text key={line}>{line}</Text>)}
    {pair.map(review=>{
      const names=new Map(review.members?.map(m=>[m.id,m.name??m.id]));
      return <View key={review.request}>
        <Text style={ds.title}>{options.find(o=>o.request===review.request)?.title || tr('tripPayments.alternative')}</Text>
        <Text>{tr('tripPayments.returnBy', { localTime: localTime(review.deadline, zone) })}</Text>
        {review.attending && <Text>{tr('tripPayments.yourFirmReturn', { localTime: localTime(personalReturn(review),zone) })}</Text>}
        {personalRoutes(review).map(({key,start,route})=><Text key={key}>
          {route ? dotted(start ? tr('tripPayments.yourStartingConnection') : tr('tripPayments.yourConnection'), inOrder(route.from_name,route.to_name),
            shownCode(route.mode??'walk'), formatSpan(Math.ceil(route.seconds/60), 'minute', 'short'), !!route.fare && !!route.currency && moneyText(route.fare,route.currency),
            tr('tripPayments.quoteExpires', { time: localTime(route.until,zone) }))
            : tr('tripPayments.yourSelectedConnectionNeedsNewQuote')}
        </Text>)}
        {lines(review, zone).map((row,i)=>{
          const people=(i<review.stops.length?review.stop_attendees?.[i]:review.leg_passengers?.[i-review.stops.length])??review.attendees??[];
          return <Text key={i}>{dotted(row.label, row.timing, commaList(people.map(id=>names.get(id)??id)), moneyText(row.amount,review.currency))}</Text>;
        })}
        <Text>{tr('tripPayments.yourProposedTotal', { money: moneyText(review.my_amount,review.currency) })}</Text>
        {review.selection_budget && review.selection_budget.currency===review.currency ?
          <Text>{tr('tripPayments.yourRemainingBudgetChoice', { money: moneyText(review.selection_budget.remaining_minor,review.currency) })}</Text> :
          <Text>{tr('tripPayments.yourRemainingBudgetChoiceUnavailable')}</Text>}
        {review.additional_fare_budgets?.map(b=><Text key={b.currency}>{tr('tripPayments.yourRemainingBudgetChoice', { money: moneyText(b.remaining_minor,b.currency) })}</Text>)}
        {review.allocation_editor?.allocations && review.allocation_editor.payers?.map(p=><Text key={p.id}>{dotted(p.name??p.id, moneyText(review.allocation_editor!.allocations?.reduce((sum,row)=>sum+(row[p.id]??0),0)??0,review.currency))}</Text>)}
        <Button title={tr('tripPayments.openReviewApproval')} run={()=>choose(review.request)}/>
      </View>;
    })}
  </View>;
}

function Session({ tripId, zone }: { tripId: string; zone: string }) {
  const base = '/api/trips/' + encodeURIComponent(tripId) + '/plan/whole-trails';
  const [proposing, setProposing] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const [requests, setRequests] = useState<z.infer<typeof list>['requests']>([]);
  const [review, setReview] = useState<Review | null>(null);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState('');
  const [outcome, setOutcome] = useState('');
  const [replaced, setReplaced] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const current = useRef<ReturnType<typeof captureMessagingOwnerRequest>>(null);
  const writing = useRef(false);
  useEffect(() => {
    const owner = captureMessagingOwnerRequest();
    current.current = owner;
    setReview(null); setRequests([]); setEditing(false); setMessage('');
    if (!owner) return;
    setLoading(true);
    void (async () => {
      const response = await fetchOwnedApi(selected ? base + '/' + selected : base, { owner });
      if (!response.ok) throw new Error();
      const body = await response.json();
      if (!owner.isCurrent()) return;
      if (selected) {
        const result = detail.parse(body);
        if (result.request !== selected) throw new Error();
        setReview({...result,private_walk_options:result.private_walk_options?.filter(route=>route.until*1000>Date.now())});
      } else setRequests(list.parse(body).requests.filter(r => r.current));
    })().catch(() => { if (owner.isCurrent()) setMessage(tr('tripPayments.currentTrailReviewsCouldNotRead')); })
      .finally(() => { if (owner.isCurrent()) setLoading(false); });
    return () => { owner.invalidate(); current.current = null; };
  }, [base, selected, refresh]);
  // A personal quote may expire while the review is on screen. Keep the
  // traveler's draft and withdrawal controls, but retire expired options.
  useEffect(()=>{
    const routes=review?.private_walk_options;
    if (!review || !routes?.length) return;
    const until=Math.min(...routes.map(w=>w.until))*1000;
    const timeout=setTimeout(()=>setReview(old=>old===review ? {
      ...review,private_walk_options:routes.filter(w=>w.until*1000>Date.now()),
    } : old),Math.max(0,Math.min(until-Date.now(),2_000_000_000)));
    return ()=>clearTimeout(timeout);
  },[review]);
  async function post(endpoint: string, body: object) {
    const owner = current.current;
    if (!owner?.isCurrent() || writing.current || !review) return;
    writing.current = true;
    setReview(null); setEditing(false); setLoading(true); setOutcome('');
    try {
      const response = await fetchOwnedApi(base + '/' + review.request + endpoint, { owner, method: 'POST', body });
      if (owner.isCurrent() && response.ok && endpoint === '/responses' && 'action' in body && body.action === 'withdraw') {
        // A privacy withdrawal can succeed while an earlier payment claim is unresolved.
        const result = z.union([
          z.object({ withdrawn: z.literal(false), constraints_withdrawn: z.literal(true), payment: z.literal('capture_started'), hold: releasedHold }),
          z.object({ withdrawn: z.literal(false), constraints_withdrawn: z.literal(true), payment: z.literal('withdrawal_paused'), hold: releasedHold }),
          z.object({ withdrawn: z.literal(true), payment: z.undefined(), hold: releasedHold }),
        ]).safeParse(await response.json());
        if (owner.isCurrent() && !result.success) {
          setOutcome(tr('tripPayments.withdrawalCouldNotConfirmedCheckReview'));
        } else if (owner.isCurrent() && result.success && !result.data.withdrawn) {
          setOutcome(result.data.payment === 'withdrawal_paused' ? tr('tripPayments.yourSharedConstraintsWereWithdrawn', { paymentPaused: PAYMENT_PAUSED }) : tr('tripPayments.yourSharedConstraintsWereWithdrawnPayment'));
        } else if (owner.isCurrent() && result.success && result.data.hold) {
          setOutcome(tr('tripPayments.yourSharedConstraintsPaymentPermission', { holdAfterWithdrawal: holdAfterWithdrawal[result.data.hold] }));
        }
      }
      if (owner.isCurrent() && response.ok && endpoint === '/responses' && 'action' in body) {
        const receipt: unknown = body.action === 'withdraw' ? null : await Promise.resolve().then(() => response.json()).catch(() => null);
        if (body.action === 'withdraw_payment' || body.action === 'decline_payment') {
          const { hold } = z.object({ hold: releasedHold }).catch({ hold: undefined }).parse(receipt);
          if (owner.isCurrent() && hold) setOutcome(tr('tripPayments.yourPaymentPermissionWithdrawn', { holdAfterWithdrawal: holdAfterWithdrawal[hold] }));
        } else if (body.action === 'withdraw_attendance' || body.action === 'decline_attendance') {
          const { payment } = z.object({ payment: z.unknown() }).catch({ payment: undefined }).parse(receipt), notice = trailPaymentNotice(payment);
          if (owner.isCurrent() && notice) setOutcome(tr('tripPayments.yourAnswerWasSaved', { trailPaymentText: TRAIL_PAYMENT_TEXT[notice] }));
        }
      }
      if (owner.isCurrent() && response.ok && endpoint === '/funding') {
        const confirmed = z.object({reserved:z.literal(true)}).safeParse(await response.json());
        if (owner.isCurrent()) setOutcome(confirmed.success ? tr('tripPayments.fundsReservedWholeParty') :
          tr('tripPayments.couldNotConfirmReservationCheckCurrent'));
      }
      if (owner.isCurrent() && !response.ok) {
        // The server says so when the reason is a payment that may still go through.
        const reply: unknown = await Promise.resolve().then(() => response.json()).catch(() => null);
        const refused = z.object({ reason: z.enum(['capture_started','withdrawal_paused','payment_ended','share_ended']) }).safeParse(reply);
        if (owner.isCurrent()) setOutcome(!refused.success ? tr('tripPayments.theChangeRefusedReviewLatestTermsBefore') :
          refused.data.reason === 'withdrawal_paused' ? PAYMENT_PAUSED : refused.data.reason === 'payment_ended' ? PAYMENT_ENDED : refused.data.reason === 'share_ended' ? SHARE_ENDED :
          tr('tripPayments.thisNotConfirmedPaymentAlreadyStarted'));
      }
    } catch (error) {
      if (owner.isCurrent()) setOutcome(requestNotSent(error)
        ? tr('tripPayments.yourRequestNotSentSoNothingChanged2')
        : tr('tripPayments.theReplyInterruptedCheckCurrentApproval'));
    } finally {
      writing.current = false;
      if (owner.isCurrent()) setRefresh(x => x + 1);
    }
  }
  function decide(action: string) {
    if (!review?.version || review.revision == null) return;
    void post('/responses', { action, version: review.version, expected: review.revision, quote: review.quote,
      generation: review.generation, ...(action === 'approve_payment' ? { amount: review.my_amount, currency: review.currency } : {}) });
  }
  const labels = new Map(review?.members?.map(p => [p.id, p.name || p.id]));
  const missingConnection = !!review && personalRoutes(review).some(({route})=>!route || route.until*1000<=Date.now());
  const canApprove = !!review?.can_approve && !missingConnection;
  function clearStaleReview(missing=false) {
    setReview(null); setEditing(false); setOutcome('');
    setMessage(missing ? tr('tripPayments.yourPersonalConnectionNoLongerAvailable2') :
      tr('tripPayments.thisTrailReviewNoLongerCurrentReload'));
  }
  function partyAt(i: number) {
    if (!review) return '';
    const party = (i < review.stops.length ? review.stop_attendees?.[i] : review.leg_passengers?.[i - review.stops.length]) ?? review.attendees;
    return commaList(party?.map(id => labels.get(id) ?? tr('tripPayments.aTravelerInList')) ?? []);
  }
  if (proposing) return <View style={ds.card}><TrailPartyProposal base={base} done={previous => {
    // A replacement has a payment of its own. The old one stays in the history until it has an outcome.
    setReplaced(previous ? TRAIL_PAYMENT_TEXT[previous] : '');
    setProposing(false); setRefresh(x => x + 1);
  }}/></View>;
  return <View style={ds.card}>
    <Text style={ds.heading}>{tr('tripPayments.wholeTrailReviews')}</Text>
    {selected && outcome ? <Text style={[ds.detail, onCard.text]} accessibilityLiveRegion="polite">{outcome}</Text> : null}
    {message ? <><Text style={ds.notice}>{message}</Text><Button title={tr('tripPayments.reloadReviews')} run={() => setRefresh(x => x + 1)}/></> : null}
    {!selected && replaced ? <Text style={[ds.detail, onCard.text]} accessibilityLiveRegion="polite">{tr('tripPayments.youReplacedEarlierReview', { replaced })}</Text> : null}
    {!selected && <View style={onCard.actions}><TrailFarePayments base={base}/>
    <Button title={tr('tripPayments.startReviseTrailReview')} run={() => setProposing(true)}/></View>}
    {!loading && !selected && !requests.length && !message && <Text style={[ds.detail, onCard.text]}>{tr('tripPayments.noCurrentReviewsTrip')}</Text>}
    {!selected && requests.length > 0 && <View style={onCard.actions}>{requests.length>1 && <TripAlternatives base={base} zone={zone} options={requests} choose={select}/>}
    {requests.map((r,i) => <Button key={r.request} title={tr('tripPayments.review', { title: r.title || tr('tripPayments.trailNumber', { number: i + 1 }) })} run={() => { setOutcome(''); select(r.request); }}/>)}</View>}
    {selected && loading && <Text style={[ds.detail, onCard.text]} accessibilityLiveRegion="polite">{tr('tripPayments.readingCurrentReview')}</Text>}
    {review && <View style={{ padding: 12 }}>
      <Text style={ds.title}>{tr('tripPayments.returnBy', { localTime: localTime(review.deadline, zone) })}</Text>
      {lines(review, zone).map((line, i) => <View key={i}>
        <Text style={ds.body}>{line.label}</Text><Text style={ds.detail}>{line.timing}</Text>
        {!!partyAt(i) && <Text style={ds.detail}>{dotted(i < review.stops.length ? tr('tripPayments.attending') : tr('tripPayments.passengers'), partyAt(i))}</Text>}
        <Text style={ds.detail}>{review.version ? tr('tripPayments.quotedYourProposedShare', { money: moneyText(line.amount, review.currency), share: amountText(review.my_shares[i] ?? 0, review.currency) }) : tr('tripPayments.quoted', { money: moneyText(line.amount, review.currency) })
}</Text>
        {review.previous_my_shares?.[i] != null && review.previous_my_shares[i] !== review.my_shares[i] &&
          <Text style={ds.detail}>{tr('tripPayments.yourShareChangedFrom', { before: moneyText(review.previous_my_shares[i]!, review.currency), after: amountText(review.my_shares[i] ?? 0, review.currency) })}</Text>}
      </View>)}
      {review.version && <Text style={ds.body}>{tr('tripPayments.yourProposedTotal', { money: moneyText(review.my_amount, review.currency) })}</Text>}
      {!review.quote && <Text style={ds.detail}>{tr('tripPayments.waitingForRouteFares')}</Text>}
      {review.allocation_editor?.payers?.map(p => {
        const total = review.allocation_editor?.allocations?.reduce((sum,row) => sum+(row[p.id] ?? 0),0);
        return <Text key={p.id} style={ds.detail}>{dotted(p.name ?? tr('telegraph.aTraveler'), total == null ? tr('tripPayments.splitPending') :
          tr(p.approved ? 'tripPayments.amountApproved' : 'tripPayments.amountAwaitingApproval', { money: moneyText(total,review.currency) }))}</Text>;
      })}
      {!!review.quote && review.allocation_editor && !editing && <Button title={tr('tripPayments.editStopFareSplits')} run={() => setEditing(true)}/>}
      {editing && <SplitEditor review={review} zone={zone} publish={allocations => void post('/allocations', {
        id: uuid.v4(), replaces: review.version, quote: review.quote, allocations,
      })}/>}
      {!!review.version && <PrivateFacts review={review} zone={zone} share={facts => void post('/responses', {
        action: 'share', version: review.version, expected: review.revision, facts,
      })}/>}
      {!!review.version && <PersonalRoutines key={review.version+'/'+review.request} url={base+'/'+review.request+'/routines'} version={review.version} save={post}/>}
      {!!review.version && missingConnection && <Text style={ds.notice}>{tr('tripPayments.checkPrivateConstraintsRemoveUnavailable')}</Text>}
      {!!review.version && !missingConnection && !review.can_approve && <Text style={ds.detail}>{tr('tripPayments.approvalsOpenOnceEveryoneHasSharedCurrent')}</Text>}
      {!!review.version && (review.facts_shared || review.paying) && review.payment_sent && <Text style={ds.notice}>{tr('tripPayments.withdrawingOrDecliningEndsPayment')}</Text>}
      {!!review.version && review.withdrawal_paused && !outcome.includes(PAYMENT_PAUSED) && <Text style={ds.notice}>{PAYMENT_PAUSED}</Text>}
      {!!review.version && review.payment_pending && <Text style={ds.notice}>{PAYMENT_PENDING}</Text>}
      {!!review.version && review.facts_shared && <Button title={tr('tripPayments.withdrawMySharedConstraintsApproval')}
        run={() => void post('/responses', { action: 'withdraw', version: review.version, expected: review.revision })}/>}
      {!!review.version && review.attending && <>
        <Text style={ds.detail}>{review.attendance_approved ? tr('tripPayments.attendanceApproved') : review.attendance_decision === 'decline_attendance' ? tr('tripPayments.attendanceDeclined') :
          review.attendance_decision === 'withdraw_attendance' ? tr('tripPayments.attendanceApprovalWithdrawn') : tr('tripPayments.attendanceAwaitingApproval')}</Text>
        {canApprove && review.reapprove_attendance && review.attendance_approved && <Button title={tr('tripPayments.approveReplacementAttendance')} run={() => decide('approve_attendance')}/>}
        {review.attendance_approved ? <Button title={tr('tripPayments.withdrawAttendanceApproval')} run={() => decide('withdraw_attendance')}/> :
          <><Button title={tr('tripPayments.approveMyAttendance')} disabled={!canApprove} run={() => decide('approve_attendance')}/>
            <Button title={tr('tripPayments.declineAttendance')} run={() => decide('decline_attendance')}/></>}
      </>}
      {!!review.version && review.paying && <>
        <Text style={ds.detail}>{review.payment_approved ? tr('tripPayments.proposedShareApproved') : review.payment_decision === 'decline_payment' ? tr('tripPayments.proposedShareDeclined') :
          review.payment_decision === 'withdraw_payment' ? tr('tripPayments.shareApprovalWithdrawn') : tr('tripPayments.proposedShareAwaitingApproval')}</Text>
        {review.payment_approved && canApprove && review.my_amount > 0 && <Button title={tr('tripPayments.reserveFundsWholeParty')} run={() => void post('/funding', {version:review.version,quote:review.quote,generation:review.generation,currency:review.currency})}/>}
        {(review.payment_ended || !!review.ended_fares?.length || !!review.share_ended_fares?.length) && <Text style={ds.notice}>{review.payment_ended ? PAYMENT_ENDED
          : endedFares(review.ended_fares ?? [], review.share_ended_fares ?? [], !!review.share_ended)}</Text>}
        {!!waitingFares(review.share_waiting_fares ?? [], review.earlier_pending_fares ?? [], review.earlier_taken_fares ?? []) && <Text style={ds.notice}>{
          waitingFares(review.share_waiting_fares ?? [], review.earlier_pending_fares ?? [], review.earlier_taken_fares ?? [])}</Text>}
        {canApprove && !review.payment_ended && !review.share_ended && review.reapprove_payment && review.payment_approved && <Button title={tr('tripPayments.approveMyReplacementShare')} run={() => decide('approve_payment')}/>}
        {review.payment_approved ? <Button title={tr('tripPayments.withdrawShareApproval')} run={() => decide('withdraw_payment')}/> :
          <>{!review.payment_ended && !review.share_ended && <Button title={tr('tripPayments.approveMyProposedShare')} disabled={!canApprove} run={() => decide('approve_payment')}/>}
            <Button title={tr('tripPayments.declineProposedShare')} run={() => decide('decline_payment')}/></>}
      </>}
      {!missingConnection && review.paying && review.version && review.quote && review.revision != null && review.generation != null &&
        <TrailFarePayments key={review.request+'/'+review.version+'/'+review.generation+'/'+review.revision} base={base}
          names={new Map(review.stops.map(s=>[s.stop,s.name]))} head={{request:review.request,version:review.version,quote:review.quote,
            generation:review.generation,revision:review.revision}}/>}
      {review.version && review.quote && review.revision != null && review.generation != null && <CompassTrailPreview
        departures={new Map(review.stops.map(s=>[s.stop,s.end_name ?? s.name]))} missingConnection={missingConnection}
        zone={zone} paying={review.paying} attending={review.attending} onStale={clearStaleReview}
        key={review.version+'/'+review.generation+'/'+review.revision} names={new Map(review.stops.map(s=>[s.stop,s.name]))}
        head={{tripId,request:review.request,version:review.version,quote:review.quote,generation:review.generation,revision:review.revision}}/>}
      <Text style={ds.detail}>{tr('tripPayments.withdrawingApprovalPausesProposalExisting')}</Text>
    </View>}
    {selected && <Button title={tr('tripPayments.backToTrailReviews')} run={() => select(null)}/>}
  </View>;
}
