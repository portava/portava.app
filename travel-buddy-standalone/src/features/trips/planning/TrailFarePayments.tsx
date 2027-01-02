import React, {useEffect, useRef, useState} from 'react';
import {z} from 'zod';
import {Button,Stack,Text,ds} from './trailKit.tsx';
import {usePrivateSurfaceKey} from '../../../hooks/usePrivateSurfaceKey.ts';
import {displayAmount} from '../../eventMenu/api.ts';
import {captureMessagingOwnerRequest} from '../../../services/messagingOwnerRequest.ts';
import {fetchOwnedApi, requestNotSent} from '../../../services/ownedApiRequest.ts';
import { dayTime } from '../../../lib/dateTime/dayTime.ts';

const id = z.string().uuid();
const n = z.number().int().nonnegative().safe();
const currency = z.string().regex(/^[A-Z]{3}$/);
const states = {
  authorized_by_payer:'Permission recorded', withdrawn:'Permission withdrawn', expired:'Permission expired',
  reconciling:'Checking the payment outcome', pending:'Payment pending', held:'Funds held', captured:'Payment captured',
  partially_captured:'Payment partially captured', refunded:'Refund confirmed', partially_refunded:'Partial refund confirmed', canceled:'Payment canceled',
};
// What the card processor may still reserve. It is not the permission, and it is not money taken.
const holds = {
  released:'Hold released. Nothing is reserved for this payment.',
  releasing:'The hold is not confirmed as released yet. Until then the amount may stay reserved.',
};
// Once a payment was sent, ending its permission ends it for good (4395).
export const endsForGood=(step:string)=>step+' ends the payment you started for these fares. It cannot be started again for them.';
// On hold and not charged yet, because something else has to be ready or settled first (4395). It is never called paid.
const waits = {
  share_waiting:'Held, waiting for the others. Nobody is charged before everybody\'s share of this fare is on hold. If a hold runs out first, nobody is charged and booking it takes new fares.',
  earlier_pending:'Held, waiting for an earlier payment for this activity, yours or somebody else\'s on this trip. Nobody knows yet whether that one goes through. This one can only be paid if that one was not taken, or after it was refunded in full.',
  earlier_taken:'Held, waiting for a refund. An earlier payment for this activity went through, yours or somebody else\'s on this trip. This one can be paid once that one was refunded in full.',
};
const isWait=(why:string|undefined): why is keyof typeof waits=>!!why && why in waits;
const EARLIER = {
  pending:'There is an earlier payment for this activity, yours or somebody else\'s on this trip, and nobody knows yet whether it goes through. You can still reserve this fare. You are only charged for it if the earlier one was not taken, or after it was refunded in full.',
  taken:'An earlier payment for this activity went through, yours or somebody else\'s on this trip. You can still reserve this fare. You are only charged for it once the earlier one was refunded in full.',
};
const PAUSED = 'You asked to withdraw. Somebody else\'s payment for this fare was already started or taken, so your withdrawal is on hold until our support team has settled it. You are not charged meanwhile. Any hold stays in place.';
const unsent: readonly string[] = ['authorized_by_payer','expired'];
// Why a held payment is not offered. Only the first four are for good, as far as anybody knows now.
const blocked = {
  terms_changed:'. What was agreed has changed since you approved it.', expired:'. The time for it has passed.',
  share_ended:'. Somebody else\'s payment for this fare has ended, so it cannot be booked any more. It takes new fares.',
  released:'.', share_unsettled:'. Somebody else\'s payment for this fare is being cancelled or refunded, and it is not known yet whether that goes through. If their payment stands after all, you can go on.',
  withdrawal_paused:'. Your withdrawal is on hold.',
  not_now:' now. An approval may be missing, somebody\'s plans may have changed, the plan may be closed, or the carrier may not confirm this fare at the moment.',
  unavailable:' right now. Payments are being updated. Try again later.',
};
const blockedReason = z.enum(['terms_changed','expired','share_ended','released','share_unsettled','withdrawal_paused','not_now','unavailable','share_waiting','earlier_pending','earlier_taken']).optional().catch(undefined), earlierPayment = z.enum(['pending','taken']).nullable().optional().catch(undefined), NOTHING_TAKEN = ' Nothing was taken by this.'; // never said while a capture may still land
const instruction = z.object({id,request:id,line:n,provider:z.string(),amount:n,currency,withdrawn:z.boolean(),capture_pending:z.boolean().optional(),cancel_requested:z.boolean().optional(),can_request_cancel:z.boolean().optional(),
  hold:z.enum(['none','held','releasing','released','unknown']).optional().catch(undefined),can_void:z.boolean().optional(),void_requested:z.boolean().optional(),
  others_unpaid:z.boolean().optional(),withdrawal_paused:z.boolean().optional(),can_keep:z.boolean().optional(),earlier_payment:earlierPayment,
  refund_pending_minor:n.optional(),refund_rejected_count:n.optional(),can_place_hold:z.boolean().optional(),can_capture:z.boolean().optional(),capture_blocked:blockedReason,hold_blocked:blockedReason,refund_offer:z.object({token:z.string().regex(/^[a-f0-9]{64}$/),amount_minor:n.positive()}).nullable().optional(),
  last_verified:z.object({at:z.string(),captured:n,refunded:n}).nullable().optional(),
  state:z.enum(Object.keys(states) as [keyof typeof states,...(keyof typeof states)[]]),captured:n.optional(),refunded:n.optional(),processorExposure:n});
const cursor=z.object({before:z.string().datetime({offset:true}),id});
type Cursor=z.infer<typeof cursor>;
const history = z.object({instructions:z.array(instruction),next:cursor.nullable().optional()});
const offer = z.object({kind:z.string().optional(),line:n,provider:z.string(),amount:n,currency,from_stop:id,to_stop:id,depart_from:n,depart_until:n,
  party:n,recorded:z.boolean().optional(),share_ended:z.boolean().optional(),share_unsettled:z.boolean().optional(),terms_changed:z.boolean().optional(),earlier_payment:earlierPayment,booking:z.string().nullable(),token:z.string().regex(/^[a-f0-9]{64}$/).nullable(),until:n});
const review = history.extend({request:id,version:id,quote:id,revision:n,generation:n,offers:z.array(offer)});
type Head = Pick<z.infer<typeof review>,'request'|'version'|'quote'|'revision'|'generation'>;
type Result = {next?:Cursor|null;instructions:z.infer<typeof instruction>[];offers:z.infer<typeof offer>[]};
const time = (seconds:number) => dayTime(seconds*1000);
const money = (value:number,code:string) => code+' '+displayAmount(value,code);

/** `open`: read them at once, for a screen that shows nothing else. */
export function TripFareFollowup({tripId,open=false}:{tripId:string;open?:boolean}) {
  const viewer=usePrivateSurfaceKey();
  const fares=<TrailFarePayments key={viewer+'/'+tripId} base={'/api/trips/'+encodeURIComponent(tripId)+'/plan/whole-trails'} recoveryOnly open={open}/>;
  return open?fares:<Stack style={ds.page}>{fares}</Stack>;
}

/** Money that was charged is refunded, never withdrawn. The last verified answer counts while the processor cannot be read. */
const canWithdraw=(row:z.infer<typeof instruction>)=>!row.withdrawn && !row.withdrawal_paused && !row.capture_pending && !(row.captured ?? row.last_verified?.captured) && row.state!=='canceled';
export function TrailFarePayments({base,head,names,recoveryOnly=false,open=false}:{base:string;head?:Head;names?:ReadonlyMap<string,string>;recoveryOnly?:boolean;open?:boolean}) {
  const [data,setData] = useState<Result|null>(null);
  const [message,setMessage] = useState('');
  const [busy,setBusy] = useState(false);
  const active = useRef<ReturnType<typeof captureMessagingOwnerRequest>>(null);
  const running = useRef(false);
  const page = useRef<Cursor|null>(null);
  const first = useRef(open ? update : null);
  useEffect(()=>{void first.current?.();return ()=>{active.current?.invalidate();};},[]);
  async function update(change?:{request:string;body:object},requestedPage:Cursor|null=page.current) {
    if(running.current) return;
    const previous=active.current;
    if(change && !previous?.isCurrent()) {setData(null);return;}
    previous?.invalidate();
    const owner=captureMessagingOwnerRequest();
    active.current=owner;
    setData(null);setMessage('');
    if(!owner || (change && (previous?.ownerId!==owner.ownerId || previous.sessionId!==owner.sessionId))) return;
    running.current=true;setBusy(true);
    let notice='', refused=false;
    try {
      if(change) {
        try {
          const saved=await fetchOwnedApi(base+'/'+change.request+'/fare-payments',{owner,method:'POST',body:change.body});
          if(!saved.ok) {
            refused=true;
            const said=z.object({reason:z.enum(['already_charged','payments_paused','payments_unknown'])}).safeParse(await Promise.resolve().then(()=>saved.json()).catch(()=>null));
            notice=said.success ? said.data.reason==='already_charged' ? 'This payment was already charged, so it cannot be withdrawn. Only a refund can return the money.' : 'New payments are paused for a short time. This request reserved and charged nothing. Check the recorded status below, and try again later.' : 'The fare decision was refused. Review the current details.';
          }
        } catch(error) {notice=requestNotSent(error) ? 'Your request was not sent, so nothing was changed. Check the recorded status below before trying again.' : 'The reply was interrupted. Check the recorded status below.';}
      }
      if(!owner.isCurrent()) return;
      const search=requestedPage?'?'+new URLSearchParams(requestedPage).toString():'';
      const response=await fetchOwnedApi(head?base+'/'+head.request+'/fare-payments':base+'/fare-instructions'+search,{owner});
      if(!response.ok) throw new Error();
      const body=await response.json();
      let result:Result;
      if(head) {
        const view=review.parse(body);
        if(view.request!==head.request || view.version!==head.version || view.quote!==head.quote ||
          view.generation!==head.generation || view.revision!==head.revision) throw new Error();
        result=view;
      } else result={...history.parse(body),offers:[]};
      // Why a withdrawal was refused is read from the payment itself, not from the reply.
      if(refused && change && 'action' in change.body && change.body.action==='withdraw' && 'instruction' in change.body) {
        const asked=change.body.instruction;
        if(result.instructions.some(row=>row.id===asked && row.withdrawal_paused)) notice='Your withdrawal was recorded and is on hold.';
        else if(result.instructions.some(row=>row.id===asked && row.capture_pending)) notice='Your withdrawal was not confirmed. This payment was already started.';
      }
      // The same for a request to cancel: only the payment itself says how it ended.
      if(change && 'action' in change.body && change.body.action==='request_cancel' && 'instruction' in change.body) {
        const asked=change.body.instruction, row=result.instructions.find(row=>row.id===asked);
        if(row?.state==='canceled') notice='The card processor confirmed it: this payment is cancelled.';
        else if(row?.captured) notice='This payment went through before it could be cancelled.';
        else if(row?.withdrawal_paused) notice='Your request was recorded and is on hold.';
        else if(row?.cancel_requested) notice='Your request was recorded. The payment is not confirmed as cancelled.';
      }
      if(owner.isCurrent()){page.current=requestedPage;setData(result);setMessage(notice);}
    } catch {
      if(owner.isCurrent()) setMessage('Current fare details are unavailable. Check your fare payment history before trying again.');
    } finally {
      running.current=false;
      if(owner.isCurrent()) setBusy(false);
    }
  }
  return <Stack>
    <Button label={recoveryOnly?'Review my post-trip fares':head?'Review my fare payments':'My fare payment history'} onPress={()=>void update(undefined,null)} disabled={busy}/>
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    {data?.offers.map(o=><Stack key={o.line} style={recoveryOnly?ds.itemOnPage:ds.item}>
      <Text style={ds.strong}>{(o.kind ? o.kind+' · '+(names?.get(o.from_stop)??'Service') : (names?.get(o.from_stop)??'Origin')+' → '+(names?.get(o.to_stop)??'Return'))+' · '+o.provider}</Text>
      <Text>{o.party} riding · Depart {time(o.depart_from)} to {time(o.depart_until)}</Text>
      <Text>Your fare share {money(o.amount,o.currency)} · Valid until {time(o.until)}</Text>
      {o.booking && <Text>Booking {o.booking}</Text>}
      {o.earlier_payment && <Text>{EARLIER[o.earlier_payment]}</Text>}
      {o.token && o.until*1000>Date.now() && head
        ? <Button main label={'Authorize '+money(o.amount,o.currency)+' for fare '+(o.line+1)} onPress={()=>{
          if(o.until*1000<=Date.now()) {void update();return;}
          void update({request:head.request,body:{action:'authorize',line:o.line,token:o.token}});
        }}/>
        : <Text>{o.recorded ? 'Your recorded fare decision appears below.' :
          o.share_ended ? 'Somebody else\'s payment for this fare has ended, so it cannot be booked any more. It takes new fares.' :
          o.share_unsettled ? 'Somebody else\'s payment for this fare is being cancelled or refunded, and it is not known yet whether that goes through. You can give your permission if their payment stands after all.' :
          o.terms_changed ? 'The terms are not the ones you gave permission for before. Paying for this takes new fares.' : 'Fare authorization unavailable for these terms.'}</Text>}
    </Stack>)}
    {data?.instructions.map(row=><Stack key={row.id} style={recoveryOnly?ds.itemOnPage:ds.item}>
      <Text style={ds.strong}>{row.provider} · Fare {row.line+1} · {money(row.amount,row.currency)}</Text>
      <Text>{states[row.state]}</Text>
      {row.capture_pending && <Text>This payment was started and its outcome is not confirmed yet. It may still go through.</Text>}
      {row.capture_pending && row.cancel_requested && <Text>A cancellation was requested. It is not confirmed yet.</Text>}
      <Text>Collected or potentially outstanding {money(row.processorExposure,row.currency)}</Text>
      {row.state==='reconciling' && row.last_verified && <Text>Last verified {dayTime(row.last_verified.at)} · Collected {
        money(row.last_verified.captured,row.currency)} · Refunded {money(row.last_verified.refunded,row.currency)}</Text>}
      {row.captured!==undefined && <Text>Collected {money(row.captured,row.currency)} · Refunded {money(row.refunded??0,row.currency)}</Text>}
      {row.withdrawn && row.state!=='withdrawn' && <Text>Permission withdrawn</Text>}
      {(row.hold==='released' || row.hold==='releasing') && <Text>{holds[row.hold]}</Text>}
      {row.can_place_hold && row.earlier_payment && <Text>{EARLIER[row.earlier_payment]}</Text>}
      {row.others_unpaid && <Text>You paid your share, but somebody else's share of this fare cannot be paid any more. Your money was not fully refunded. Our support team has this on its list.</Text>}
      {row.withdrawal_paused && <Text>{PAUSED}</Text>}
      {row.hold_blocked && row.hold_blocked!=='withdrawal_paused' && !isWait(row.hold_blocked) && <Text>You cannot place this hold{blocked[row.hold_blocked]}{row.hold_blocked==='released' ? ' '+row.provider+' has released it.' : ''}{row.hold_blocked==='unavailable' && !row.capture_pending ? NOTHING_TAKEN : ''}</Text>}
      {isWait(row.capture_blocked) && <Text>{waits[row.capture_blocked]} You can wait, or withdraw your permission below to release the hold.</Text>}
      {row.capture_blocked && row.capture_blocked!=='withdrawal_paused' && !isWait(row.capture_blocked) && <Text>You cannot {row.capture_pending?'try this again':'pay this'}{blocked[row.capture_blocked]} {row.can_void
        ? row.provider+' has released it. Ask for the release below to end the hold.'
        : row.capture_pending ? row.can_request_cancel ? 'You can ask to cancel this payment below.' : 'It stays pending until its outcome is confirmed.'
        : row.capture_blocked==='unavailable' ? NOTHING_TAKEN.trim() : row.capture_blocked==='share_unsettled' ? 'You can wait for that, or withdraw your permission below to release the hold.' : row.hold!==undefined ? 'Withdraw your permission below to release the hold.' : 'You can withdraw your permission below.'}</Text>}
      {row.void_requested && <Text>{(row.captured ?? row.last_verified?.captured) ? 'A release was requested, but the payment was taken.' : 'Release of the uncaptured payment requested'}</Text>}
      {!!row.refund_rejected_count && <Text>Declined fare refund requests: {row.refund_rejected_count}</Text>}
      {!!row.refund_pending_minor && <Text>Fare refund awaiting reconciliation {money(row.refund_pending_minor,row.currency)}</Text>}
      {!recoveryOnly && row.can_place_hold && <Button label={'Place fare hold '+money(row.amount,row.currency)} onPress={()=>void update({
        request:row.request,body:{action:'place_hold',instruction:row.id}})}/>}
      {!recoveryOnly && row.can_capture && <Button main label={'Pay held fare '+money(row.amount,row.currency)} onPress={()=>void update({
        request:row.request,body:{action:'capture',instruction:row.id}})}/>}
      {row.refund_offer && <Button label={'Request fare refund '+money(row.refund_offer.amount_minor,row.currency)} onPress={()=>void update({
        request:row.request,body:{action:'request_refund',instruction:row.id,token:row.refund_offer!.token}})}/>}
      {row.can_void && <Button label={'Request release of fare hold '+row.id.slice(-6)} onPress={()=>void update({
        request:row.request,body:{action:'request_void',instruction:row.id}})}/>}
      {row.can_request_cancel && <>
        <Text>Asking to cancel this payment does not cancel your booking with {row.provider}.</Text>
        <Button label={'Ask to cancel this payment '+row.id.slice(-6)} onPress={()=>void update({
          request:row.request,body:{action:'request_cancel',instruction:row.id}})}/>
      </>}
      {row.withdrawal_paused && row.can_keep && <Button label={'Keep my payment '+row.id.slice(-6)} onPress={()=>void update({
        request:row.request,body:{action:'keep',instruction:row.id}})}/>}
      {canWithdraw(row) && !unsent.includes(row.state) && <Text>{endsForGood('Withdrawing')}</Text>}
      {canWithdraw(row) && <Button label={'Withdraw fare permission '+row.id.slice(-6)} onPress={()=>void update({
        request:row.request,body:{action:'withdraw',instruction:row.id}})}/>}
    </Stack>)}
    {!head && data?.next && <Button label="Older fare decisions" onPress={()=>void update(undefined,data.next)}/>}
    {data && !data.instructions.length && <Text>No fare payment permissions recorded.</Text>}
  </Stack>;
}
