import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { uuid } from 'expo-modules-core';
import { z } from 'zod';
import { Button as ReviewButton } from '../../eventMenu/controls.tsx';
import { ZonedTimeField } from '../shared/ZonedTimeField.tsx';
import { tripInstantLabel, reviewedTimeSeconds, typedTimeFromSeconds } from '../shared/tripLocalTime.ts';
import { TrailFarePayments, endsForGood } from './TrailFarePayments.tsx';
import { CompassTrailPreview } from './CompassTrailPreview.tsx';
import { TrailPartyProposal } from './TrailPartyProposal.tsx';
import { TRAIL_PAYMENT_TEXT, trailPaymentNotice } from '../shared/trailPaymentNotice.ts';
import { ds } from '../../discovery/shared/discoveryStyles.ts';
import { space } from '../../../theme/tokens.ts';
import { displayAmount, minorAmount } from '../../eventMenu/api.ts';
import { captureMessagingOwnerRequest } from '../../../services/messagingOwnerRequest.ts';
import { fetchOwnedApi, requestNotSent } from '../../../services/ownedApiRequest.ts';
import { usePrivateSurfaceKey } from '../../../hooks/usePrivateSurfaceKey.ts';
import { useScreenFocused } from '../../../hooks/useScreenFocused.ts';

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
  released: ' The hold on your funds was released.',
  releasing: ' The hold on your funds is not confirmed as released yet. Until then the amount may stay reserved.',
  unknown: ' We could not check whether funds are still held. Check your fare payment history.',
};
const PAYMENT_ENDED = 'Your payment for these fares has ended and cannot be started again. Paying for this review takes new fares.';
const SHARE_ENDED = 'Somebody else\'s payment for your fares has ended, so they cannot be booked any more. Paying for this review takes new fares.';
const faresOf = (lines: number[]) => `fare ${lines.map(line => line+1).join(' and fare ')}`;
/** What is said about fares that nobody can pay any more, the viewer's own and those that somebody else let go. */
const endedFares = (mine: number[], shared: number[], noneLeft: boolean) => [
  mine.length ? `Your payment for ${faresOf(mine)} has ended and cannot be started again.` : '',
  shared.length ? `Somebody else's payment for ${faresOf(shared)} has ended, so ${shared.length > 1 ? 'they' : 'it'} cannot be booked any more.` : '',
  noneLeft ? 'Paying for this review takes new fares.' : 'You can still approve and pay your other fares. Completing this review takes new fares.'].filter(Boolean).join(' ');
const capital = (said: string) => said[0]!.toUpperCase()+said.slice(1);
/** What is said about fares that can be approved and held, and are not charged yet. None of them is called paid. */
const waitingFares = (others: number[], pending: number[], taken: number[]) => [
  others.length ? `${capital(faresOf(others))}: held, waiting for the others. Nobody is charged before everybody's share is on hold.` : '',
  pending.length ? `${capital(faresOf(pending))}: waits for an earlier payment for the same activity, yours or somebody else's on this trip, which has no confirmed outcome yet. You are only charged if that one was not taken, or after it was refunded in full.` : '',
  taken.length ? `${capital(faresOf(taken))}: an earlier payment for the same activity went through, yours or somebody else's on this trip. You are only charged for this one once that one was refunded in full.` : ''].filter(Boolean).join(' ');
const PAYMENT_PENDING = 'A payment you started for this review has no confirmed outcome yet. It may still go through. New fares for the same activity are only charged after it is settled. Check your fare payments.';
const PAYMENT_PAUSED = 'Somebody else\'s payment for a fare you share was already started or taken. Your payment withdrawal is recorded and on hold until our support team has settled it. Your share is not charged meanwhile. You can take the withdrawal back in your fare payments.';
const releasedHold = z.enum(['released','releasing','unknown']).optional().catch('unknown');
type Line = { label: string; amount: number; timing: string };
const localTime = (seconds: number, zone: string) => {
  const at = new Date(seconds * 1000);
  return Number.isFinite(at.getTime()) ? tripInstantLabel(at.toISOString(),zone) : 'Time unavailable';
};

function lines(review: Review, zone: string): Line[] {
  const labels = new Map(review.stops.map(stop => [stop.stop, stop.name]));
  const departures = new Map(review.stops.map(stop => [stop.stop, stop.end_name ?? stop.name]));
  return [
    ...review.stops.map(stop => ({ label: stop.booking_service ? stop.name+(stop.end_name ? ' → '+stop.end_name : '')+' · '+stop.booking_service.kind+' · '+stop.booking_service.issuer+' · '+stop.booking_service.occurrence : stop.name, amount: stop.price,
      timing: localTime(stop.start, zone) + ' – ' + localTime(stop.start + stop.duration, zone) })),
    ...(review.legs ?? []).map(leg => ({
      label: (departures.get(leg.from_stop) ?? 'Origin') + ' → ' + (labels.get(leg.to_stop) ?? 'Return'),
      amount: leg.fare, timing: leg.provider + ' · ' + leg.mode + ' · ' + leg.party + (leg.party === 1 ? ' traveler' : ' travelers') + (leg.capacity === undefined ? '' : ' · capacity ' + leg.capacity) + ' · depart ' +
        localTime(leg.depart_from, zone) + ' – ' + localTime(leg.depart_until, zone) + ' · quote expires ' + localTime(leg.until, zone),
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
      const schedule=days.trim()?days.trim().split(/\n/).map(line=>{
        const match=/^(\d{4}-\d{2}-\d{2})\s+(\S+)$/.exec(line.trim());
        if(!match || new Date(match[1]+'T00:00:00Z').toISOString().slice(0,10)!==match[1]) throw new Error();
        const minor=minorAmount(match[2]!,review.currency);
        if(minor<=0) throw new Error();
        return {day:match[1]!,minor};
      }):[];
      if(new Set(schedule.map(r=>r.day)).size!==schedule.length || schedule.length>366) throw new Error();
      const limits:Record<string,{budget_minor:number;reserve_minor:number}>={};
      for (const line of extraLimits.trim()?extraLimits.trim().split(/\n/):[]) {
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
        setIssue('Check the reserve and the spendable amount in your reviewed session.'); return;
      }
      if (!/^\d+$/.test(walk) || !Number.isSafeInteger(Number(walk))) throw new Error();
      if (!confirmed || (!prior && !goal.trim())) throw new Error();
      const readyAt = reviewedTimeSeconds(readyTime, zone, 'personal start time', originalReady);
      const deadline = reviewedTimeSeconds(returnTime, zone, 'personal return time', originalReturn);
      if (readyAt >= deadline) { setIssue('Your return must be later than your start.'); return; }
      if (!/^\d+$/.test(prep) || !Number.isSafeInteger(Number(prep))) { setIssue('Enter preparation time in whole seconds.'); return; }
      const facts = prior ?? {
        commitments: [],
        endpoint_access: {}, modes, requirements: review.session_requirements ?? [],
        goals: { [goal.trim()]: { target: 1, weight: 1 } }, stop_coverage: review.stops.map(() => ({})),
        origin_confirmed: true, use_group_route: true,
      };
      share({ ...facts, ...(extraLimits.trim() || prior?.currency_limits ? {currency_limits:limits}:{}), ...(schedule.length || prior?.reserve_schedule ? {reserve_schedule:schedule}:{}), ...(originWalk || prior?.private_origin_walk ? {private_origin_walk:originWalk && walks.includes(originWalk)?originWalk:null}:{}), ...(walks.length ? {modes:[...new Set([...(Array.isArray(facts.modes)?facts.modes:modes),...walks.map(k=>review.private_walk_options?.find(w=>w.key===k)?.mode??'walk')])]}:{}), ...(walks.length || prior?.private_walks ? {private_walks:walks}:{}), ready_at: readyAt, deadline, endpoint_prep: Number(prep), budget_minor: total, reserve_minor: protectedAmount, walk_limit: Number(walk),
        calendar_complete: calendar, recurrence_complete: recurrence });
    } catch { setIssue('Review your times, amounts, walking limit and goal before sharing.'); }
  }
  if (!open) return <Button title={prior ? 'Review my private constraints' : 'Share my planning constraints'} run={() => setOpen(true)}/>;
  return <View>
    <Text style={ds.title}>Private planning constraints</Text>
    <Text style={ds.detail}>{prior ? 'Your recorded route, commitments, goals and accessibility requirements are included.' :
      'The group starting place applies unless you choose your own measured walk as your starting point. Enter your availability and preparation time.'}</Text>
    <Text style={ds.detail}>Plan window {localTime(review.ready, zone)} – {localTime(review.deadline, zone)}. Route modes {modes.join(', ')}.</Text>
    {review.session_budget === null && <>
      <ZonedTimeField label="My earliest start" zone={zone} value={readyTime} onChange={setReadyTime} testID="trail-personal-start"/>
      <ZonedTimeField label="My firm return" zone={zone} value={returnTime} onChange={setReturnTime} testID="trail-personal-return"/>
    </>}
    <Text>Preparation at the return point (seconds)</Text><TextInput accessibilityLabel="Return preparation in seconds" style={ds.input} value={prep} onChangeText={setPrep} keyboardType="number-pad"/>
    {typeof prior?.ready_at === 'number' && typeof prior.deadline === 'number' &&
      <Text style={ds.detail}>Your personal window {localTime(prior.ready_at, zone)} – {localTime(prior.deadline, zone)}.</Text>}
    {Array.isArray(prior?.requirements) && prior.requirements.length > 0 &&
      <Text style={ds.detail}>Your accessibility requirements · {prior.requirements.filter(x => typeof x === 'string').join(', ')}</Text>}
    {prior?.goals && typeof prior.goals === 'object' ?
      <Text style={ds.detail}>Your recorded goals · {Object.keys(prior.goals).join(', ')}</Text> : null}
    {review.session_budget !== null && <Text style={ds.detail}>Reviewed spendable amount {review.currency} {money(review.session_budget)}</Text>}
    <Text>Additional reserves by day ({review.currency}). Enter one date and amount per line. These amounts stay protected until you revise them.</Text>
    <TextInput accessibilityLabel="Additional reserves by day" placeholder="2027-01-15 12.50" multiline style={ds.input} value={days} onChangeText={setDays}/>
    <Text>Additional currency limits</Text>
    <TextInput accessibilityLabel="Additional currency limits" placeholder="EUR 50 10 (currency, budget, reserve)" multiline style={ds.input} value={extraLimits} onChangeText={setExtraLimits}/>
    <Text>Budget including reserve ({review.currency})</Text><TextInput accessibilityLabel="Budget including reserve" style={ds.input} value={budget} onChangeText={setBudget} keyboardType="decimal-pad"/>
    <Text>Protected reserve ({review.currency})</Text><TextInput accessibilityLabel="Protected reserve" style={ds.input} value={reserve} onChangeText={setReserve} keyboardType="decimal-pad"/>
    <Text>Walking limit in meters</Text><TextInput accessibilityLabel="Walking limit in meters" style={ds.input} value={walk} onChangeText={setWalk} keyboardType="number-pad"/>
    {!prior && <><Text>Personal goal</Text><TextInput accessibilityLabel="Personal goal" style={ds.input} value={goal} maxLength={128} onChangeText={setGoal}/></>}
    {review.private_walk_options?.map(w=><View key={w.key}>
      <ReviewButton label={(w.fare?'Use my '+w.mode+' for '+w.currency+' '+money(w.fare)+' from ':'Use my measured walk from ')+w.from_name+' to '+w.to_name+' ('+Math.ceil(w.seconds/60)+' min)'} selected={walks.includes(w.key)} onPress={()=>{
        if(walks.includes(w.key) && originWalk===w.key)setOriginWalk(null);
        setWalks(old=>old.includes(w.key)?old.filter(k=>k!==w.key):[...old,w.key]);
      }}/>
      {walks.includes(w.key) && <ReviewButton label={'Start my day at '+w.from_name+' using the '+(w.mode??'walk')+' to '+w.to_name} selected={originWalk===w.key}
        onPress={()=>setOriginWalk(old=>old===w.key?null:w.key)}/>}
    </View>)}
    {walks.some(k=>!review.private_walk_options?.some(w=>w.key===k)) && <Button title="Remove unavailable route quotes" run={()=>setWalks(walks.filter(k=>review.private_walk_options?.some(w=>w.key===k)))}/>}
    <ReviewButton label="My calendar covers the plan window" selected={calendar} onPress={() => setCalendar(x => !x)}/>
    <ReviewButton label="My repeating commitments are covered" selected={recurrence} onPress={() => setRecurrence(x => !x)}/>
    <ReviewButton label="These route and personal constraints apply to me" selected={confirmed} onPress={() => setConfirmed(x => !x)}/>
    {!!issue && <Text accessibilityLiveRegion="polite">{issue}</Text>}
    <Button title="Share reviewed constraints" disabled={!confirmed} run={send}/>
    <Button title="Close private constraints" run={() => setOpen(false)}/>
  </View>;
}

function SplitEditor({ review, publish, zone }: { review: Review; zone:string; publish: (shares: Record<string, number>[]) => void }) {
  const editor = review.allocation_editor!;
  const payers = editor.payers ?? [];
  const rows = lines(review, zone);
  const [values, setValues] = useState(() => rows.map((_, i) => Object.fromEntries(payers.map(p =>
    [p.id, displayAmount(editor.allocations?.[i]?.[p.id] ?? 0, review.currency)]))));
  const [issue, setIssue] = useState('');
  const label = (p: typeof payers[number]) => p.name ? p.name + ' (' + p.id.slice(-6) + ')' : p.id;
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
    } catch { setIssue('Enter valid amounts that add up to the quote on every line.'); }
  }
  return <View>{rows.map((line, i) => <View key={i}>
    <Text style={ds.title}>{line.label} · {review.currency} {displayAmount(line.amount, review.currency)}</Text>
    {payers.map(p => <View key={p.id}><Text style={ds.detail}>{label(p)}</Text>
      <TextInput style={ds.input} accessibilityLabel={line.label + ' share for ' + label(p)} value={values[i]?.[p.id] ?? ''}
        keyboardType="decimal-pad" onChangeText={s => setValues(old => old.map((row, j) => j === i ? { ...row, [p.id]: s } : row))}/>
    </View>)}
    {!!payers.length && <Button title={'Split ' + line.label + ' equally'} run={() => equal(i)}/>}
  </View>)}
    {issue ? <Text accessibilityLiveRegion="polite">{issue}</Text> : null}
    <Button title="Publish proposed split" run={save}/>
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
    <Button title="Review my recurring commitments" run={() => { setRules(null); setOpen(!open); }}/>
    {open && (rules === null ? (
      <Text accessibilityLiveRegion="polite">Checking recurring commitments…</Text>
    ) : rules === 'failed' ? (
      <View>
        <Text accessibilityRole="alert">Recurring commitments could not be read.</Text>
        <Button title="Retry recurring commitments" run={() => { setRules(null); setAttempt(value => value + 1); }}/>
      </View>
    ) : rules.length === 0 ? (
      <Text accessibilityLiveRegion="polite">No trip routines in this period.</Text>
    ) : rules.map(r => <View key={r.rule}>
      <Text>{r.label} · {r.local_time} · {r.timezone}</Text>
      {[true, false].map(attending => <ReviewButton key={String(attending)} selected={r.attending === attending}
        label={attending ? 'I attend' : 'I do not attend'}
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
    ...(personalReturn(before)!==personalReturn(after)?['Your firm return changes']:[]),
    ...(JSON.stringify(personalRoutes(before))!==JSON.stringify(personalRoutes(after))?['Your private connection changes']:[]),
    ...(changed.length?['Schedule changes for '+changed.join(', ')]:[]),...(costs.length?['Cost changes for '+costs.join(', ')]:[]),
    ...(before.currency!==after.currency || before.my_amount!==after.my_amount?['Your proposed cost changes from '+before.currency+' '+displayAmount(before.my_amount,before.currency)+' to '+after.currency+' '+displayAmount(after.my_amount,after.currency)]:[])];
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
    setPair([]);setMessage('Reading both alternatives…');
    if (!owner) {setMessage('Sign in to compare alternatives.');return;}
    try {
      const reviews=await Promise.all([first,second].map(async key=>{
        const response=await fetchOwnedApi(base+'/'+key+'?accounting=selection',{owner});
        if(!response.ok) throw new Error();
        const view=detail.parse(await response.json());
        if(view.request!==key || !view.version || !view.quote) throw new Error();
        return view;
      }));
      if(owner.isCurrent()){setPair(reviews);setMessage('');}
    } catch {if(owner.isCurrent()) setMessage('Both alternatives need a current, visible quote.');}
  }
  return <View>
    <Text style={ds.title}>Compare trip alternatives</Text>
    {options.map((o,i)=><Button key={o.request} title={(first?'Compare with ':'Compare ')+(o.title||'Trail '+(i+1))}
      disabled={first===o.request} run={()=>{if(first) void compare(o.request);else setFirst(o.request);}}/>)}
    {first && <Button title="Clear comparison" run={()=>{reader.current?.invalidate();setFirst(null);setPair([]);setMessage('');}}/>}
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    {pair[0] && pair[1] && changedPeople(pair[0],pair[1]).map(line=><Text key={line}>{line}</Text>)}
    {pair.map(review=>{
      const names=new Map(review.members?.map(m=>[m.id,m.name??m.id]));
      return <View key={review.request}>
        <Text style={ds.title}>{options.find(o=>o.request===review.request)?.title || 'Alternative'}</Text>
        <Text>Return by {localTime(review.deadline, zone)}</Text>
        {review.attending && <Text>Your firm return {localTime(personalReturn(review),zone)}</Text>}
        {personalRoutes(review).map(({key,start,route})=><Text key={key}>
          {route ? (start?'Your starting connection':'Your connection')+' · '+route.from_name+' → '+route.to_name+
            ' · '+(route.mode??'walk')+' · '+Math.ceil(route.seconds/60)+' min'+
            (route.fare && route.currency?' · '+route.currency+' '+displayAmount(route.fare,route.currency):'')+
            ' · quote expires '+localTime(route.until,zone) : 'Your selected connection needs a new quote'}
        </Text>)}
        {lines(review, zone).map((row,i)=>{
          const people=(i<review.stops.length?review.stop_attendees?.[i]:review.leg_passengers?.[i-review.stops.length])??review.attendees??[];
          return <Text key={i}>{row.label} · {row.timing} · {people.map(id=>names.get(id)??id).join(', ')} · {review.currency} {displayAmount(row.amount,review.currency)}</Text>;
        })}
        <Text>Your proposed total {review.currency} {displayAmount(review.my_amount,review.currency)}</Text>
        {review.selection_budget && review.selection_budget.currency===review.currency ?
          <Text>Your remaining budget with this choice {review.currency} {displayAmount(review.selection_budget.remaining_minor,review.currency)}</Text> :
          <Text>Your remaining budget for this choice is unavailable.</Text>}
        {review.additional_fare_budgets?.map(b=><Text key={b.currency}>Your remaining budget with this choice {b.currency} {displayAmount(b.remaining_minor,b.currency)}</Text>)}
        {review.allocation_editor?.allocations && review.allocation_editor.payers?.map(p=><Text key={p.id}>{p.name??p.id} · {review.currency} {displayAmount(review.allocation_editor!.allocations?.reduce((sum,row)=>sum+(row[p.id]??0),0)??0,review.currency)}</Text>)}
        <Button title="Open this review for approval" run={()=>choose(review.request)}/>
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
    })().catch(() => { if (owner.isCurrent()) setMessage('Current Trail reviews could not be read.'); })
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
          setOutcome('Withdrawal could not be confirmed. Check your review and fare payment history.');
        } else if (owner.isCurrent() && result.success && !result.data.withdrawn) {
          setOutcome(result.data.payment === 'withdrawal_paused' ? 'Your shared constraints were withdrawn. ' + PAYMENT_PAUSED : 'Your shared constraints were withdrawn. Your payment was not: it was already started, its outcome is unresolved and it may still go through. Check your fare payment history.');
        } else if (owner.isCurrent() && result.success && result.data.hold) {
          setOutcome('Your shared constraints and your payment permission were withdrawn.' + holdAfterWithdrawal[result.data.hold]);
        }
      }
      if (owner.isCurrent() && response.ok && endpoint === '/responses' && 'action' in body) {
        const receipt: unknown = body.action === 'withdraw' ? null : await Promise.resolve().then(() => response.json()).catch(() => null);
        if (body.action === 'withdraw_payment' || body.action === 'decline_payment') {
          const { hold } = z.object({ hold: releasedHold }).catch({ hold: undefined }).parse(receipt);
          if (owner.isCurrent() && hold) setOutcome('Your payment permission was withdrawn.' + holdAfterWithdrawal[hold]);
        } else if (body.action === 'withdraw_attendance' || body.action === 'decline_attendance') {
          const { payment } = z.object({ payment: z.unknown() }).catch({ payment: undefined }).parse(receipt), notice = trailPaymentNotice(payment);
          if (owner.isCurrent() && notice) setOutcome('Your answer was saved. ' + TRAIL_PAYMENT_TEXT[notice]);
        }
      }
      if (owner.isCurrent() && response.ok && endpoint === '/funding') {
        const confirmed = z.object({reserved:z.literal(true)}).safeParse(await response.json());
        if (owner.isCurrent()) setOutcome(confirmed.success ? 'Funds reserved for the whole party.' :
          'Could not confirm the reservation. Check your current fare payments before retrying.');
      }
      if (owner.isCurrent() && !response.ok) {
        // The server says so when the reason is a payment that may still go through.
        const reply: unknown = await Promise.resolve().then(() => response.json()).catch(() => null);
        const refused = z.object({ reason: z.enum(['capture_started','withdrawal_paused','payment_ended','share_ended']) }).safeParse(reply);
        if (owner.isCurrent()) setOutcome(!refused.success ? 'The change was refused. Review the latest terms before deciding again.' :
          refused.data.reason === 'withdrawal_paused' ? PAYMENT_PAUSED : refused.data.reason === 'payment_ended' ? PAYMENT_ENDED : refused.data.reason === 'share_ended' ? SHARE_ENDED :
          'This was not confirmed. Your payment was already started and may go through. Check your fare payment history.');
      }
    } catch (error) {
      if (owner.isCurrent()) setOutcome(requestNotSent(error)
        ? 'Your request was not sent, so nothing was changed. Check your current approval below before trying again.'
        : 'The reply was interrupted. Check your current approval below.');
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
    setMessage(missing ? 'Your personal connection is no longer available. Reload the review to check your private constraints.' :
      'This Trail review is no longer current. Reload it or go back to see your available reviews.');
  }
  function partyAt(i: number) {
    if (!review) return '';
    const party = (i < review.stops.length ? review.stop_attendees?.[i] : review.leg_passengers?.[i - review.stops.length]) ?? review.attendees;
    return party?.map(id => labels.get(id) ?? 'a traveler').join(', ') ?? '';
  }
  if (proposing) return <View style={ds.card}><TrailPartyProposal base={base} done={previous => {
    // A replacement has a payment of its own. The old one stays in the history until it has an outcome.
    setReplaced(previous ? TRAIL_PAYMENT_TEXT[previous] : '');
    setProposing(false); setRefresh(x => x + 1);
  }}/></View>;
  return <View style={ds.card}>
    <Text style={ds.heading}>Whole-Trail reviews</Text>
    {selected && outcome ? <Text style={[ds.detail, onCard.text]} accessibilityLiveRegion="polite">{outcome}</Text> : null}
    {message ? <><Text style={ds.notice}>{message}</Text><Button title="Reload reviews" run={() => setRefresh(x => x + 1)}/></> : null}
    {!selected && replaced ? <Text style={[ds.detail, onCard.text]} accessibilityLiveRegion="polite">You replaced the earlier review. {replaced}</Text> : null}
    {!selected && <View style={onCard.actions}><TrailFarePayments base={base}/>
    <Button title="Start or revise a Trail review" run={() => setProposing(true)}/></View>}
    {!loading && !selected && !requests.length && !message && <Text style={[ds.detail, onCard.text]}>No current reviews for you on this trip.</Text>}
    {!selected && requests.length > 0 && <View style={onCard.actions}>{requests.length>1 && <TripAlternatives base={base} zone={zone} options={requests} choose={select}/>}
    {requests.map((r,i) => <Button key={r.request} title={'Review ' + (r.title || 'Trail ' + (i + 1))} run={() => { setOutcome(''); select(r.request); }}/>)}</View>}
    {selected && loading && <Text style={[ds.detail, onCard.text]} accessibilityLiveRegion="polite">Reading current review…</Text>}
    {review && <View style={{ padding: 12 }}>
      <Text style={ds.title}>Return by {localTime(review.deadline, zone)}</Text>
      {lines(review, zone).map((line, i) => <View key={i}>
        <Text style={ds.body}>{line.label}</Text><Text style={ds.detail}>{line.timing}</Text>
        {!!partyAt(i) && <Text style={ds.detail}>{i < review.stops.length ? 'Attending' : 'Passengers'} · {partyAt(i)}</Text>}
        <Text style={ds.detail}>Quoted {review.currency} {displayAmount(line.amount, review.currency)}
          {review.version ? ' · Your proposed share ' + displayAmount(review.my_shares[i] ?? 0, review.currency) : ''}</Text>
        {review.previous_my_shares?.[i] != null && review.previous_my_shares[i] !== review.my_shares[i] &&
          <Text style={ds.detail}>Your share changed from {review.currency} {displayAmount(review.previous_my_shares[i]!, review.currency)} to {displayAmount(review.my_shares[i] ?? 0, review.currency)}.</Text>}
      </View>)}
      {review.version && <Text style={ds.body}>Your proposed total {review.currency} {displayAmount(review.my_amount, review.currency)}</Text>}
      {!review.quote && <Text style={ds.detail}>Waiting for route fares.</Text>}
      {review.allocation_editor?.payers?.map(p => {
        const total = review.allocation_editor?.allocations?.reduce((sum,row) => sum+(row[p.id] ?? 0),0);
        return <Text key={p.id} style={ds.detail}>{p.name ?? 'A traveler'} · {total == null ? 'Split pending' :
          review.currency + ' ' + displayAmount(total,review.currency) + (p.approved ? ' · approved' : ' · awaiting approval')}</Text>;
      })}
      {!!review.quote && review.allocation_editor && !editing && <Button title="Edit stop and fare splits" run={() => setEditing(true)}/>}
      {editing && <SplitEditor review={review} zone={zone} publish={allocations => void post('/allocations', {
        id: uuid.v4(), replaces: review.version, quote: review.quote, allocations,
      })}/>}
      {!!review.version && <PrivateFacts review={review} zone={zone} share={facts => void post('/responses', {
        action: 'share', version: review.version, expected: review.revision, facts,
      })}/>}
      {!!review.version && <PersonalRoutines key={review.version+'/'+review.request} url={base+'/'+review.request+'/routines'} version={review.version} save={post}/>}
      {!!review.version && missingConnection && <Text style={ds.notice}>Check your private constraints to remove the unavailable connection or select a current quote.</Text>}
      {!!review.version && !missingConnection && !review.can_approve && <Text style={ds.detail}>Approvals open once everyone has shared current planning constraints.</Text>}
      {!!review.version && (review.facts_shared || review.paying) && review.payment_sent && <Text style={ds.notice}>{endsForGood('Withdrawing or declining')}</Text>}
      {!!review.version && review.withdrawal_paused && !outcome.includes(PAYMENT_PAUSED) && <Text style={ds.notice}>{PAYMENT_PAUSED}</Text>}
      {!!review.version && review.payment_pending && <Text style={ds.notice}>{PAYMENT_PENDING}</Text>}
      {!!review.version && review.facts_shared && <Button title="Withdraw my shared constraints and approval"
        run={() => void post('/responses', { action: 'withdraw', version: review.version, expected: review.revision })}/>}
      {!!review.version && review.attending && <>
        <Text style={ds.detail}>{review.attendance_approved ? 'Attendance approved' : review.attendance_decision === 'decline_attendance' ? 'Attendance declined' :
          review.attendance_decision === 'withdraw_attendance' ? 'Attendance approval withdrawn' : 'Attendance awaiting approval'}</Text>
        {canApprove && review.reapprove_attendance && review.attendance_approved && <Button title="Approve replacement attendance" run={() => decide('approve_attendance')}/>}
        {review.attendance_approved ? <Button title="Withdraw attendance approval" run={() => decide('withdraw_attendance')}/> :
          <><Button title="Approve my attendance" disabled={!canApprove} run={() => decide('approve_attendance')}/>
            <Button title="Decline attendance" run={() => decide('decline_attendance')}/></>}
      </>}
      {!!review.version && review.paying && <>
        <Text style={ds.detail}>{review.payment_approved ? 'Proposed share approved' : review.payment_decision === 'decline_payment' ? 'Proposed share declined' :
          review.payment_decision === 'withdraw_payment' ? 'Share approval withdrawn' : 'Proposed share awaiting approval'}</Text>
        {review.payment_approved && canApprove && review.my_amount > 0 && <Button title="Reserve funds for the whole party" run={() => void post('/funding', {version:review.version,quote:review.quote,generation:review.generation,currency:review.currency})}/>}
        {(review.payment_ended || !!review.ended_fares?.length || !!review.share_ended_fares?.length) && <Text style={ds.notice}>{review.payment_ended ? PAYMENT_ENDED
          : endedFares(review.ended_fares ?? [], review.share_ended_fares ?? [], !!review.share_ended)}</Text>}
        {!!waitingFares(review.share_waiting_fares ?? [], review.earlier_pending_fares ?? [], review.earlier_taken_fares ?? []) && <Text style={ds.notice}>{
          waitingFares(review.share_waiting_fares ?? [], review.earlier_pending_fares ?? [], review.earlier_taken_fares ?? [])}</Text>}
        {canApprove && !review.payment_ended && !review.share_ended && review.reapprove_payment && review.payment_approved && <Button title="Approve my replacement share" run={() => decide('approve_payment')}/>}
        {review.payment_approved ? <Button title="Withdraw share approval" run={() => decide('withdraw_payment')}/> :
          <>{!review.payment_ended && !review.share_ended && <Button title="Approve my proposed share" disabled={!canApprove} run={() => decide('approve_payment')}/>}
            <Button title="Decline proposed share" run={() => decide('decline_payment')}/></>}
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
      <Text style={ds.detail}>Withdrawing approval pauses this proposal. Existing bookings and payments keep their own receipts.</Text>
    </View>}
    {selected && <Button title="Back to Trail reviews" run={() => select(null)}/>}
  </View>;
}
