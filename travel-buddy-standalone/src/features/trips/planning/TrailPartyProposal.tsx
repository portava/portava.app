import React, {useEffect, useRef, useState} from 'react';
import {Text, View} from 'react-native';
import {uuid} from 'expo-modules-core';
import {z} from 'zod';
import {Button, ui} from '../../eventMenu/controls.tsx';
import {captureMessagingOwnerRequest} from '../../../services/messagingOwnerRequest.ts';
import {fetchOwnedApi} from '../../../services/ownedApiRequest.ts';
import {trailPaymentNotice, type TrailPaymentNotice} from '../shared/trailPaymentNotice.ts';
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
  const names = option.stops.map(s=>s.name ?? 'Place');
  const sections = [...names,...legs.map((_,i)=>(names[i-1] ?? 'Origin')+' → '+(names[i] ?? 'Return')),'Proposed payers'];
  const rows = [...stops,...legs,payers];
  const prior = option.previous ? [...option.previous.stops,...option.previous.legs,option.previous.payers] : null;
  const label = (person:z.infer<typeof member>) => person.name ? person.name+' ('+person.id.slice(-6)+')' : person.id;
  function change(i:number,person:string) {
    if(i<stops.length) setStops(old=>old.map((s,j)=>j===i?toggle(s,person):s));
    else if(i<stops.length+legs.length) setLegs(old=>old.map((s,j)=>j===i-stops.length?toggle(s,person):s));
    else setPayers(old=>toggle(old,person));
  }
  return <View>
    <Text style={ui.note}>Choose the {option.party} distinct travelers in this session, including yourself. Payers can sponsor without attending.</Text>
    <Text style={ui.note}>Leave a leg empty when nobody travels it together. The route review can quote separate connections from each traveler’s previous stop.</Text>
    {sections.map((name,i)=><View key={i}>
      <Text style={ui.title}>{name}</Text>
      {prior && <Text style={ui.note}>Previously selected: {option.members.filter(m=>prior[i]?.includes(m.id)).map(label).join(', ') || 'None'}</Text>}
      {option.members.map(m=><Button key={m.id} label={name+' · '+label(m)} selected={rows[i]?.includes(m.id)} onPress={()=>change(i,m.id)}/>)}
    </View>)}
    <Button label={option.replaces?'Propose revised party':'Propose party for review'} disabled={!ready} onPress={()=>send({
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
    })().catch(()=>{if(current.isCurrent())setMessage('Could not read current Trail and route choices.');});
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
        setMessage('Reopen reviews to check the current proposal and source terms before trying again.');
      }
    } finally {if(current.isCurrent()) setBusy(false);lock.current=false;}
  }
  const selected=index===null?null:data?.choices[index];
  if(busy) return <Text style={ui.note}>Submitting proposed party…</Text>;
  return <View>
    {!data && !message && <Text style={ui.note}>Finding your current Trail and route options…</Text>}
    {message ? <Text accessibilityLiveRegion="polite">{message}</Text> : null}
    {data && !data.choices.length && <Text style={ui.note}>This trip needs a current planning session and a matching ordered Trail route with a return leg.</Text>}
    {data?.truncated && <Text style={ui.note}>Showing the first 20 matching routes.</Text>}
    {data && !selected && data.choices.map((c,i)=><Button key={c.context+c.layout+c.plan} label={(c.title ?? 'Trail')+' · '+(c.surface==='pulse'?'Pulse':'Trips')+
      ' · '+c.stops.map(s=>s.name).join(' → ')+' · '+dayTime(c.starts_s*1000)+' · route '+(i+1)}
      onPress={()=>setIndex(i)}/>)}
    {selected && owner.current && <Parties option={selected} self={owner.current.ownerId} send={body=>void submit(body)}/>}
    <Button label="Back to current reviews" onPress={()=>done()}/>
  </View>;
}
