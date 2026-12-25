import React, {useEffect, useRef, useState} from 'react';
import {Text, View} from 'react-native';
import {uuid} from 'expo-modules-core';
import {z} from 'zod';
import {Button, ui} from '../../eventMenu/controls.tsx';
import {captureMessagingOwnerRequest} from '../../../services/messagingOwnerRequest.ts';
import {fetchOwnedApi} from '../../../services/ownedApiRequest.ts';
import {trailPaymentNotice, type TrailPaymentNotice} from '../shared/trailPaymentNotice.ts'; import { tr } from '../../../i18n/index.ts'; import {inOrder} from '../../../i18n/index.ts'; import {commaList, dotted} from '../../../lib/inLine.ts';
import { dayTime } from '../../../lib/dateTime/dayTime.ts';

const id = z.string().uuid();
const member = z.object({id, name:z.string().nullable()});
const choice = z.object({ context:id, layout:id, plan:id, title:z.string().nullable(), surface:z.enum(['pulse','trip_planning']),
  party:z.number().int().min(1).max(16), starts_s:z.number().int(), ends_s:z.number().int(), replaces:id.nullable(),
  stops:z.array(member).min(2).max(16), members:z.array(member),
  previous:z.object({stops:z.array(z.array(id)),legs:z.array(z.array(id)),payers:z.array(id)}).nullable(),
});
const choices = z.object({choices:z.array(choice),truncated:z.boolean()});
type Choice = z.infer<typeof choice>;

const toggle = (row: string[], person: string) => row.includes(person) ? row.filter(id=>id!==person) : [...row,person].sort();

function Parties({option, send, self}: {option:Choice;self:string;send:(body:object)=>void}) {
  const [stops,setStops] = useState<string[][]>(()=>option.previous?.stops ?? option.stops.map(()=>[]));
  const [legs,setLegs] = useState<string[][]>(()=>option.previous?.legs ?? Array.from({length:stops.length+1},()=>[]));
  const [payers,setPayers] = useState<string[]>(option.previous?.payers ?? []);
  const attendees = [...new Set([...stops.flat(),...legs.flat()])].sort();
  const ready = attendees.includes(self) && attendees.length===option.party && new Set([...attendees,...payers]).size<=16 &&
    stops.every(row=>row.length>0);
  const names = option.stops.map(s=>s.name ?? tr('tripPayments.place'));
  const sections = [...names,...legs.map((_,i)=>inOrder(names[i-1] ?? tr('tripPayments.origin'),names[i] ?? tr('tripPayments.returnPlace'))),tr('tripPayments.proposedPayers')];
  const rows = [...stops,...legs,payers];
  const prior = option.previous ? [...option.previous.stops,...option.previous.legs,option.previous.payers] : null;
  const label = (person:z.infer<typeof member>) => person.name ? tr('tripPayments.nameWithCode', { name: person.name, code: person.id.slice(-6) }) : person.id;
  function change(i:number,person:string) {
    if(i<stops.length) setStops(old=>old.map((s,j)=>j===i?toggle(s,person):s));
    else if(i<stops.length+legs.length) setLegs(old=>old.map((s,j)=>j===i-stops.length?toggle(s,person):s));
    else setPayers(old=>toggle(old,person));
  }
  return <View>
    <Text style={ui.note}>{tr('tripPayments.chooseDistinctTravelersSessionIncluding', { count: option.party })}</Text>
    <Text style={ui.note}>{tr('tripPayments.leaveLegEmptyWhenNobodyTravelsTogether')}</Text>
    {sections.map((name,i)=><View key={i}>
      <Text style={ui.title}>{name}</Text>
      {prior && <Text style={ui.note}>{tr('tripPayments.previouslySelected', { members: commaList(option.members.filter(m=>prior[i]?.includes(m.id)).map(label)) || tr('common.none') })}</Text>}
      {option.members.map(m=><Button key={m.id} label={dotted(name,label(m))} selected={rows[i]?.includes(m.id)} onPress={()=>change(i,m.id)}/>)}
    </View>)}
    <Button label={option.replaces?tr('tripPayments.proposeRevisedParty'):tr('tripPayments.proposePartyForReview')} disabled={!ready} onPress={()=>send({
      id:uuid.v4(),context:option.context,layout:option.layout,plan:option.plan,replaces:option.replaces,
      attendees,payers,stop_attendees:stops,leg_passengers:legs,
    })}/>
  </View>;
}

export function TrailPartyProposal({base,done}:{base:string;done:(previousPayment?:TrailPaymentNotice)=>void}) {
  const [data,setData]=useState<z.infer<typeof choices>|null>(null);
  const [index,setIndex]=useState<number|null>(null);
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  const owner=useRef<ReturnType<typeof captureMessagingOwnerRequest>>(null);
  useEffect(()=>{
    const current=captureMessagingOwnerRequest(); owner.current=current;
    if(!current) return;
    void (async()=>{
      const res=await fetchOwnedApi(base+'/choices',{owner:current});
      if(!res.ok) throw new Error();
      const next=choices.parse(await res.json());
      if(current.isCurrent()) setData(next);
    })().catch(()=>{if(current.isCurrent())setMessage(tr('tripPayments.couldNotReadCurrentTrailRouteChoices'));});
    return ()=>{current.invalidate();owner.current=null;};
  },[base]);
  async function submit(body:object) {
    const current=owner.current;
    if(!current?.isCurrent() || lock.current) return;
    lock.current=true;setBusy(true);
    try {
      const res=await fetchOwnedApi(base,{owner:current,method:'POST',body});
      if(!res.ok) throw new Error();
      const receipt=await res.json();
      if(receipt.request!==(body as {id:string}).id || receipt.active!==true) throw new Error();
      if(current.isCurrent()) done(trailPaymentNotice(receipt.previous_payment));
    } catch {
      if(current.isCurrent()){
        setIndex(null);setData(null);
        setMessage(tr('tripPayments.reopenReviewsCheckCurrentProposalSource'));
      }
    } finally {if(current.isCurrent()) setBusy(false);lock.current=false;}
  }
  const selected=index===null?null:data?.choices[index];
  if(busy) return <Text style={ui.note}>{tr('tripPayments.submittingProposedParty')}</Text>;
  return <View>
    {!data && !message && <Text style={ui.note}>{tr('tripPayments.findingCurrentTrailRouteOptions')}</Text>}
    {message ? <Text accessibilityLiveRegion="polite">{message}</Text> : null}
    {data && !data.choices.length && <Text style={ui.note}>{tr('tripPayments.thisTripNeedsCurrentPlanningSession')}</Text>}
    {data?.truncated && <Text style={ui.note}>{tr('tripPayments.showingFirst20MatchingRoutes')}</Text>}
    {data && !selected && data.choices.map((c,i)=><Button key={c.context+c.layout+c.plan} label={c.surface==='pulse' ? tr('tripPayments.pulseRoute', { title: c.title ?? tr('tripPayments.trail'), stops: inOrder(...c.stops.map(s=>s.name ?? '')), time: dayTime(c.starts_s*1000), number: i+1 }) : tr('tripPayments.tripsRoute', { title: c.title ?? tr('tripPayments.trail'), stops: inOrder(...c.stops.map(s=>s.name ?? '')), time: dayTime(c.starts_s*1000), number: i+1 }
)}
      onPress={()=>setIndex(i)}/>)}
    {selected && owner.current && <Parties option={selected} self={owner.current.ownerId} send={body=>void submit(body)}/>}
    <Button label={tr('tripPayments.backToCurrentReviews')} onPress={()=>done()}/>
  </View>;
}
