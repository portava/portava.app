import React, {useEffect, useRef, useState} from 'react';
import {Text, View} from 'react-native';
import {z} from 'zod';
import {Button, ui} from '../../eventMenu/controls.tsx';
import {tripInstantLabel} from '../shared/tripLocalTime.ts';
import {moneyText} from '../../eventMenu/api.ts';
import {captureMessagingOwnerRequest} from '../../../services/messagingOwnerRequest.ts';
import {fetchOwnedApi} from '../../../services/ownedApiRequest.ts'; import { formatSpan, tr } from '../../../i18n/index.ts'; import { shownCode } from '../../../lib/shownCode.ts'; import {inOrder} from '../../../i18n/index.ts'; import {dotted, fromTo} from '../../../lib/inLine.ts';

const n=z.number().int().nonnegative().safe();
const id=z.string().uuid();
const currencyCode=z.string().regex(/^[A-Z]{3}$/);
const personalRoute=z.object({
  from_name:z.string(),to_name:z.string(),seconds:n,until:n,
  mode:z.string().min(1).optional(),fare:n.optional(),currency:currencyCode.optional(),
}).refine(r => r.fare === undefined
  ? (r.mode === undefined || r.mode === 'walk') && r.currency === undefined
  : r.mode !== undefined && r.currency !== undefined);

const preview=z.object({scope:z.literal('private_trail_proposal'),request:id,version:id,quote:id,generation:n,revision:n,
  departure_ready:z.boolean(),commitment:z.enum(['confirmed','unverified']),funding:z.enum(['confirmed','unverified']),
  currency:z.string().regex(/^[A-Z]{3}$/),proposed_total:n,return_by:n,valid_until:n,ready_at:n.optional(),personal_window_reviewed:z.boolean().optional(),endpoint_prep:n.nullable().optional(),
  private_start:z.string().nullable().optional(),private_connection_unavailable:z.boolean().optional(),
  attendance_approved:z.boolean().optional(),payment_approved:z.boolean().optional(),
  private_walks:z.array(personalRoute).optional(),
  fare_budget:z.object({currency:z.string(),selected_credit_minor:z.string().regex(/^\d+$/),reserve_minor:n,
    remaining_minor:z.string().regex(/^-?\d+$/)}).nullable().optional(),
  fare_processor_exposure:z.array(z.object({currency:z.string().regex(/^[A-Z]{3}$/),amount_minor:z.string().regex(/^\d+$/)})).optional(),
  additional_fare_budgets:z.array(z.object({currency:currencyCode,remaining_minor:z.string().regex(/^-?\d+$/)})).optional(),
  stops:z.array(z.object({stop:id,name:z.string(),end_name:z.string().optional(),start:n,end:n,attending:z.boolean(),share:n})),
  legs:z.array(z.object({from_stop:id,to_stop:id,mode:z.string(),depart_from:n,depart_until:n,seconds:n,riding:z.boolean(),share:n})),
}).refine(p => p.private_walks?.every(r => r.currency === undefined || r.currency === p.currency) ?? true)
  .transform(p => ({...p,valid_until:Math.min(p.valid_until,...(p.departure_ready ? [p.return_by] : []),...(p.private_walks ?? []).map(r => r.until))}));
type Head={tripId:string;request:string;version:string;quote:string;generation:number;revision:number};
export function CompassTrailPreview({head,names,departures,zone,paying,attending,missingConnection,onStale}:{
  head:Head;names:ReadonlyMap<string,string>;departures:ReadonlyMap<string,string>;zone:string;
  paying:boolean;attending:boolean;missingConnection:boolean;onStale:(missing?:boolean)=>void;
}) {
  const time=(s:number)=>{
    const instant=new Date(s*1000);
    return Number.isFinite(instant.getTime()) ? tripInstantLabel(instant.toISOString(),zone) : tr('tripPayments.timeUnavailable');
  };
  const reviewed=(w:z.infer<typeof personalRoute>)=>({ mode: shownCode(w.mode ?? 'walk'), from: w.from_name, to: w.to_name, span: formatSpan(Math.ceil(w.seconds/60), 'minute', 'short'), time: time(w.until) }); const [value,setValue]=useState<z.infer<typeof preview>|null>(null);
  const [message,setMessage]=useState('');
  const owner=useRef<ReturnType<typeof captureMessagingOwnerRequest>>(null);
  useEffect(()=>()=>{owner.current?.invalidate();},[]);
  useEffect(()=>{
    if (!value) return;
    let timeout: ReturnType<typeof setTimeout>;
    function expire() {
      const remaining=value!.valid_until*1000-Date.now();
      if (remaining<=0) {setValue(null);setMessage(tr('tripPayments.thisReviewExpiredRefreshTripsProposal'));}
      else timeout=setTimeout(expire,Math.min(remaining,2_000_000_000));
    }
    expire();
    return ()=>clearTimeout(timeout);
  },[value]);
  async function read() {
    owner.current?.invalidate();
    const current=captureMessagingOwnerRequest();
    owner.current=current;
    setValue(null);
    if (!current) {onStale();return;}
    setMessage(tr('tripPayments.readingCurrentTrailProposal'));
    const query=new URLSearchParams({version:head.version,quote:head.quote,generation:String(head.generation),revision:String(head.revision)});
    try {
      const res=await fetchOwnedApi('/api/compass/trips/'+encodeURIComponent(head.tripId)+'/trail-reviews/'+encodeURIComponent(head.request)+'?'+query,{owner:current});
      if (!current.isCurrent()) return;
      if (!res.ok && [401,403,404,409].includes(res.status)) {onStale();return;}
      if(!res.ok) throw new Error();
      const answer=preview.parse(await res.json());
      if (!current.isCurrent()) return;
      if(answer.version!==head.version || answer.quote!==head.quote || answer.request!==head.request || answer.generation!==head.generation ||
        answer.revision!==head.revision || answer.valid_until*1000<=Date.now()) throw new Error();
      if (answer.private_connection_unavailable && !missingConnection) {onStale(true);return;}
      if (answer.departure_ready && (!attending || missingConnection || !answer.attendance_approved || (paying && !answer.payment_approved) ||
        !answer.personal_window_reviewed || answer.commitment!=='confirmed' || answer.funding!=='confirmed' ||
        answer.private_connection_unavailable || answer.private_start===null || answer.return_by*1000<=Date.now())) throw new Error();
      if(current.isCurrent()){setValue(answer);setMessage('');}
    } catch {if(current.isCurrent())setMessage(tr('tripPayments.couldNotVerifyCompassViewRefreshTrips'));}
  }
  return <View>
    <Button label={tr('tripPayments.viewMyTrailCompass')} onPress={()=>void read()}/>
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    {value && <>
      <Text style={ui.title}>{tr('tripPayments.yourProposedTrail')}</Text>
      {value.stops.map(s=><Text key={s.stop}>{dotted(s.end_name ? inOrder(s.name,s.end_name) : s.name, s.attending?tr('tripPayments.attending'):tr('tripPayments.sponsoring'), fromTo(time(s.start),time(s.end)), moneyText(s.share,value.currency))}</Text>)}
      {value.private_connection_unavailable && <Text accessibilityLiveRegion="polite">{tr('tripPayments.yourPersonalConnectionNoLongerAvailable')}</Text>}
      {!value.private_connection_unavailable && value.private_start !== undefined && <Text>{value.private_start===null?tr('tripPayments.yourSelectedStartingPlaceNeedsCurrent'):tr('tripPayments.yourReviewedStartingPlace', { place: value.private_start })}</Text>}
      {value.private_walks?.map((w,i)=><Text key={i}>{w.fare !== undefined && w.currency ? tr('tripPayments.reviewedPaidRoute', { ...reviewed(w), money: moneyText(w.fare,w.currency) }) : tr('tripPayments.reviewedRoute', reviewed(w))}</Text>)}
      {value.legs.map((l,i)=><Text key={i}>{dotted(inOrder(value.stops.find(s=>s.stop===l.from_stop)?.end_name ?? departures.get(l.from_stop) ?? tr('tripPayments.origin'),names.get(l.to_stop) ?? tr('tripPayments.returnPlace')), l.riding?shownCode(l.mode):tr('tripPayments.sponsoringFare'),
        fromTo(time(l.depart_from),time(l.depart_until)), moneyText(l.share,value.currency))}</Text>)}
      <Text>{tr('tripPayments.proposedTotalReturnBy', { money: moneyText(value.proposed_total,value.currency), time: time(value.return_by) })}</Text>
      {value.personal_window_reviewed && value.ready_at !== undefined && <Text>{tr('tripPayments.yourReviewedWindowStartsAllowPrepare', { time: time(value.ready_at), span: formatSpan(Math.ceil((value.endpoint_prep ?? 0)/60), 'minute', 'long') })}</Text>}
      {value.personal_window_reviewed === false && <Text>{tr('tripPayments.yourPersonalAvailabilityHasYetShared')}</Text>}
      {value.fare_processor_exposure?.map(({currency,amount_minor})=><Text key={currency}>
        {tr('tripPayments.yourTripFaresCollectedPotentiallyOutstanding', { money: moneyText(amount_minor,currency) })}
      </Text>)}
      {value.fare_budget && <Text>{tr('tripPayments.afterProposedShareProtectedReserveKnown', { money: moneyText(value.fare_budget.remaining_minor,value.fare_budget.currency) })
}</Text>}
      {value.additional_fare_budgets?.map(b=><Text key={b.currency}>{tr('tripPayments.afterReserveExistingObligationsRemaining', { money: moneyText(b.remaining_minor,b.currency) })}</Text>)}
      <Text style={ui.note}>{value.departure_ready?tr('tripPayments.readyDepartCurrentBookingsFundingPrivate'):tr('tripPayments.departureStillNeedsConfirmedBookings')}</Text>
    </>}
  </View>;
}
