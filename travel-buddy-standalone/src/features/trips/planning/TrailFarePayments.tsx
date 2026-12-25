import React, {useEffect, useRef, useState} from 'react';
import {Text, View} from 'react-native';
import {z} from 'zod';
import {Button} from '../../eventMenu/controls.tsx';
import {usePrivateSurfaceKey} from '../../../hooks/usePrivateSurfaceKey.ts';
import {moneyText} from '../../eventMenu/api.ts';
import {captureMessagingOwnerRequest} from '../../../services/messagingOwnerRequest.ts';
import {fetchOwnedApi, requestNotSent} from '../../../services/ownedApiRequest.ts'; import { tr, joinSentences } from '../../../i18n/index.ts'; import { shownCode } from '../../../lib/shownCode.ts'; import {inOrder} from '../../../i18n/index.ts'; import {dotted} from '../../../lib/inLine.ts';
import { dayTime } from '../../../lib/dateTime/dayTime.ts';

const id = z.string().uuid();
const n = z.number().int().nonnegative().safe();
const currency = z.string().regex(/^[A-Z]{3}$/);
const states = {
  authorized_by_payer:tr('tripPayments.permissionRecorded'), withdrawn:tr('tripPayments.permissionWithdrawn'), expired:tr('tripPayments.permissionExpired'),
  reconciling:tr('tripPayments.checkingThePaymentOutcome'), pending:tr('tripPayments.paymentPending'), held:tr('tripPayments.fundsHeld'), captured:tr('tripPayments.paymentCaptured'),
  partially_captured:tr('tripPayments.paymentPartiallyCaptured'), refunded:tr('tripPayments.refundConfirmed'), partially_refunded:tr('tripPayments.partialRefundConfirmed'), canceled:tr('tripPayments.paymentCanceled'),
};
// What the card processor may still reserve. It is not the permission, and it is not money taken.
const holds = {
  released:tr('tripPayments.holdReleasedNothingReservedPayment'),
  releasing:tr('tripPayments.theHoldNotConfirmedReleasedYetUntil'),
};
// Once a payment was sent, ending its permission ends it for good (4395).
const ENDS_FOR_GOOD=tr('tripPayments.withdrawingEndsPayment');
// On hold and not charged yet, because something else has to be ready or settled first (4395). It is never called paid.
const waits = {
  share_waiting:tr('tripPayments.heldWaitingOthersNobodyChargedBefore'),
  earlier_pending:tr('tripPayments.heldWaitingEarlierPaymentActivityYours'),
  earlier_taken:tr('tripPayments.heldWaitingRefundEarlierPaymentActivity'),
};
const isWait=(why:string|undefined): why is keyof typeof waits=>!!why && why in waits;
const EARLIER = {
  pending:tr('tripPayments.thereEarlierPaymentActivityYoursSomebody'),
  taken:tr('tripPayments.anEarlierPaymentActivityWentThrough'),
};
const PAUSED = tr('tripPayments.youAskedWithdrawSomebodyElsesPayment');
const unsent: readonly string[] = ['authorized_by_payer','expired'];
// Why a held payment is not offered. Only the first four are for good, as far as anybody knows now. The carrier's release is said with its name.
const blocked = {
  terms_changed:tr('tripPayments.agreedTermsHaveChanged'), expired:tr('tripPayments.theTimeForItHasPassed'),
  share_ended:tr('tripPayments.somebodyElsesPaymentFareHasEndedSo'), released:'',
  share_unsettled:tr('tripPayments.somebodyElsesPaymentMayStillStand'), not_now:tr('tripPayments.whyFareCannotBePaidNow'), unavailable:tr('tripPayments.paymentsBeingUpdated'),
};
const cannot={hold:[tr('tripPayments.cannotPlaceHold'),tr('tripPayments.cannotPlaceHoldNow'),tr('tripPayments.cannotPlaceHoldAtMoment')],
  pay:[tr('tripPayments.cannotPay'),tr('tripPayments.cannotPayNow'),tr('tripPayments.cannotPayAtMoment')], again:[tr('tripPayments.cannotTryPaymentAgain'),tr('tripPayments.cannotTryPaymentAgainNow'),tr('tripPayments.cannotTryPaymentAgainAtMoment')]};
/** Whole sentences: what cannot be done, why, and what to do next. */ const refusal=(act:keyof typeof cannot,why:keyof typeof blocked,...next:string[])=>joinSentences(cannot[act][why==='not_now'?1:why==='unavailable'?2:0]!,blocked[why],...next);
const blockedReason = z.enum(['terms_changed','expired','share_ended','released','share_unsettled','withdrawal_paused','not_now','unavailable','share_waiting','earlier_pending','earlier_taken']).optional().catch(undefined), earlierPayment = z.enum(['pending','taken']).nullable().optional().catch(undefined), NOTHING_TAKEN = tr('tripPayments.nothingTaken'); // never said while a capture may still land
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
const money = moneyText;

/** `open`: read them at once, for a screen that shows nothing else. */
export function TripFareFollowup({tripId,open=false}:{tripId:string;open?:boolean}) {
  const viewer=usePrivateSurfaceKey();
  return <TrailFarePayments key={viewer+'/'+tripId} base={'/api/trips/'+encodeURIComponent(tripId)+'/plan/whole-trails'} recoveryOnly open={open}/>;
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
            const said=z.object({reason:z.literal('already_charged')}).safeParse(await Promise.resolve().then(()=>saved.json()).catch(()=>null));
            notice=said.success ? tr('tripPayments.thisPaymentAlreadyChargedSoCannotWithdrawn') : tr('tripPayments.theFareDecisionRefusedReviewCurrent');
          }
        } catch(error) {notice=requestNotSent(error) ? tr('tripPayments.yourRequestNotSentSoNothingChanged') : tr('tripPayments.theReplyInterruptedCheckRecordedStatus');}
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
        if(result.instructions.some(row=>row.id===asked && row.withdrawal_paused)) notice=tr('tripPayments.yourWithdrawalRecordedHold');
        else if(result.instructions.some(row=>row.id===asked && row.capture_pending)) notice=tr('tripPayments.yourWithdrawalNotConfirmedPaymentAlready');
      }
      // The same for a request to cancel: only the payment itself says how it ended.
      if(change && 'action' in change.body && change.body.action==='request_cancel' && 'instruction' in change.body) {
        const asked=change.body.instruction, row=result.instructions.find(row=>row.id===asked);
        if(row?.state==='canceled') notice=tr('tripPayments.theCardProcessorConfirmedPaymentCancelled');
        else if(row?.captured) notice=tr('tripPayments.thisPaymentWentThroughBeforeCouldCancelled');
        else if(row?.withdrawal_paused) notice=tr('tripPayments.yourRequestRecordedHold');
        else if(row?.cancel_requested) notice=tr('tripPayments.yourRequestRecordedPaymentNotConfirmed');
      }
      if(owner.isCurrent()){page.current=requestedPage;setData(result);setMessage(notice);}
    } catch {
      if(owner.isCurrent()) setMessage(tr('tripPayments.currentFareDetailsUnavailableCheckFare'));
    } finally {
      running.current=false;
      if(owner.isCurrent()) setBusy(false);
    }
  }
  return <View>
    <Button label={recoveryOnly?tr('tripPayments.reviewMyPostTripFares'):head?tr('tripPayments.reviewMyFarePayments'):tr('tripPayments.myFarePaymentHistory')} onPress={()=>void update(undefined,null)} disabled={busy}/>
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    {data?.offers.map(o=><View key={o.line}>
      <Text>{o.kind ? dotted(shownCode(o.kind),names?.get(o.from_stop)??tr('tripPayments.service'),o.provider) : dotted(inOrder(names?.get(o.from_stop)??tr('tripPayments.origin'),names?.get(o.to_stop)??tr('tripPayments.returnPlace')),o.provider)}</Text>
      <Text>{tr('tripPayments.ridingDepart', { count: o.party, time: time(o.depart_from), time2: time(o.depart_until) })}</Text>
      <Text>{tr('tripPayments.yourFareShareValidUntil', { money: money(o.amount,o.currency), time: time(o.until) })}</Text>
      {o.booking && <Text>{tr('tripPayments.booking', { booking: o.booking })}</Text>}
      {o.earlier_payment && <Text>{EARLIER[o.earlier_payment]}</Text>}
      {o.token && o.until*1000>Date.now() && head
        ? <Button label={tr('tripPayments.authorizeForFare', { money: money(o.amount,o.currency), line: (o.line+1) })} onPress={()=>{
          if(o.until*1000<=Date.now()) {void update();return;}
          void update({request:head.request,body:{action:'authorize',line:o.line,token:o.token}});
        }}/>
        : <Text>{o.recorded ? tr('tripPayments.yourRecordedFareDecisionAppearsBelow') :
          o.share_ended ? tr('tripPayments.somebodyElsesPaymentFareHasEndedSo') :
          o.share_unsettled ? tr('tripPayments.somebodyElsesPaymentFareBeingCancelled') :
          o.terms_changed ? tr('tripPayments.theTermsNotOnesGavePermissionBefore') : tr('tripPayments.fareAuthorizationUnavailableTheseTerms')}</Text>}
    </View>)}
    {data?.instructions.map(row=><View key={row.id}>
      <Text>{tr('tripPayments.fare', { provider: row.provider, line: row.line+1, money: money(row.amount,row.currency) })}</Text>
      <Text>{states[row.state]}</Text>
      {row.capture_pending && <Text>{tr('tripPayments.thisPaymentStartedOutcomeNotConfirmed')}</Text>}
      {row.capture_pending && row.cancel_requested && <Text>{tr('tripPayments.aCancellationRequestedNotConfirmedYet')}</Text>}
      <Text>{tr('tripPayments.collectedOrPotentiallyOutstanding', { money: money(row.processorExposure,row.currency) })}</Text>
      {row.state==='reconciling' && row.last_verified && <Text>{tr('tripPayments.lastVerifiedCollectedRefunded', { dateTime: dayTime(row.last_verified.at), money: money(row.last_verified.captured,row.currency), money2: money(row.last_verified.refunded,row.currency) })
}</Text>}
      {row.captured!==undefined && <Text>{tr('tripPayments.collectedRefunded', { money: money(row.captured,row.currency), money2: money(row.refunded??0,row.currency) })}</Text>}
      {row.withdrawn && row.state!=='withdrawn' && <Text>{tr('tripPayments.permissionWithdrawn')}</Text>}
      {(row.hold==='released' || row.hold==='releasing') && <Text>{holds[row.hold]}</Text>}
      {row.can_place_hold && row.earlier_payment && <Text>{EARLIER[row.earlier_payment]}</Text>}
      {row.others_unpaid && <Text>{tr('tripPayments.youPaidShareButSomebodyElsesShare')}</Text>}
      {row.withdrawal_paused && <Text>{PAUSED}</Text>}
      {row.hold_blocked && row.hold_blocked!=='withdrawal_paused' && !isWait(row.hold_blocked) && <Text>{refusal('hold',row.hold_blocked,row.hold_blocked==='released' ? tr('tripPayments.hasReleasedBooking', { provider: row.provider }) : row.hold_blocked==='unavailable' && !row.capture_pending ? NOTHING_TAKEN : '')}</Text>}
      {isWait(row.capture_blocked) && <Text>{tr('tripPayments.youCanWaitWithdrawPermissionBelowRelease', { wait: waits[row.capture_blocked] })}</Text>}
      {row.capture_blocked && row.capture_blocked!=='withdrawal_paused' && !isWait(row.capture_blocked) && <Text>{refusal(row.capture_pending?'again':'pay',row.capture_blocked,...(row.can_void
        ? [tr('tripPayments.hasReleasedBooking', { provider: row.provider }), tr('tripPayments.askForReleaseBelow')]
        : [row.capture_pending ? row.can_request_cancel ? tr('tripPayments.youCanAskCancelPaymentBelow') : tr('tripPayments.itStaysPendingUntilOutcomeConfirmed')
        : row.capture_blocked==='unavailable' ? NOTHING_TAKEN : row.capture_blocked==='share_unsettled' ? tr('tripPayments.youCanWaitWithdrawPermissionBelowRelease2') : row.hold!==undefined ? tr('tripPayments.withdrawPermissionBelowReleaseHold') : tr('tripPayments.youCanWithdrawPermissionBelow')]))}</Text>}
      {row.void_requested && <Text>{(row.captured ?? row.last_verified?.captured) ? tr('tripPayments.aReleaseRequestedButPaymentTaken') : tr('tripPayments.releaseUncapturedPaymentRequested')}</Text>}
      {!!row.refund_rejected_count && <Text>{tr('tripPayments.declinedFareRefundRequests', { number: row.refund_rejected_count })}</Text>}
      {!!row.refund_pending_minor && <Text>{tr('tripPayments.fareRefundAwaitingReconciliation', { money: money(row.refund_pending_minor,row.currency) })}</Text>}
      {!recoveryOnly && row.can_place_hold && <Button label={tr('tripPayments.placeFareHold', { money: money(row.amount,row.currency) })} onPress={()=>void update({
        request:row.request,body:{action:'place_hold',instruction:row.id}})}/>}
      {!recoveryOnly && row.can_capture && <Button label={tr('tripPayments.payHeldFare', { money: money(row.amount,row.currency) })} onPress={()=>void update({
        request:row.request,body:{action:'capture',instruction:row.id}})}/>}
      {row.refund_offer && <Button label={tr('tripPayments.requestFareRefund', { money: money(row.refund_offer.amount_minor,row.currency) })} onPress={()=>void update({
        request:row.request,body:{action:'request_refund',instruction:row.id,token:row.refund_offer!.token}})}/>}
      {row.can_void && <Button label={tr('tripPayments.requestReleaseFareHold', { id: row.id.slice(-6) })} onPress={()=>void update({
        request:row.request,body:{action:'request_void',instruction:row.id}})}/>}
      {row.can_request_cancel && <>
        <Text>{tr('tripPayments.askingCancelPaymentDoesNotCancelBooking', { provider: row.provider })}</Text>
        <Button label={tr('tripPayments.askCancelPayment', { id: row.id.slice(-6) })} onPress={()=>void update({
          request:row.request,body:{action:'request_cancel',instruction:row.id}})}/>
      </>}
      {row.withdrawal_paused && row.can_keep && <Button label={tr('tripPayments.keepMyPayment', { id: row.id.slice(-6) })} onPress={()=>void update({
        request:row.request,body:{action:'keep',instruction:row.id}})}/>}
      {canWithdraw(row) && !unsent.includes(row.state) && <Text>{ENDS_FOR_GOOD}</Text>}
      {canWithdraw(row) && <Button label={tr('tripPayments.withdrawFarePermission', { id: row.id.slice(-6) })} onPress={()=>void update({
        request:row.request,body:{action:'withdraw',instruction:row.id}})}/>}
    </View>)}
    {!head && data?.next && <Button label={tr('tripPayments.olderFareDecisions')} onPress={()=>void update(undefined,data.next)}/>}
    {data && !data.instructions.length && <Text>{tr('tripPayments.noFarePaymentPermissionsRecorded')}</Text>}
  </View>;
}
