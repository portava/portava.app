import React,{useEffect,useRef,useState} from 'react';
import {StyleSheet,Text,View} from 'react-native';
import {z} from 'zod';
import {captureMessagingOwnerRequest} from '../../services/messagingOwnerRequest.ts';
import {fetchOwnedApi} from '../../services/ownedApiRequest.ts';
import type {TripReservation} from '../../services/tripIntel.ts';
import {usePrivateSurfaceKey} from '../../hooks/usePrivateSurfaceKey.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import { brand } from '../../theme/brand.ts';
import { PlanButton, PlanField } from '../../features/trips/planning/planKit.tsx';

const place=z.object({id:z.string().uuid(),name:z.string(),city:z.string().nullable()});
const details=z.object({version:z.number().int().nonnegative(),mode:z.enum(['lodging','timed']).nullable(),places:z.array(place)});
type Place=z.infer<typeof place>;
type Props={trip:string;reservation:TripReservation};

export function ReservationCalendar(props:Props) {
  const viewer=usePrivateSurfaceKey();
  return <Review key={viewer} {...props}/>;
}

function Review({trip,reservation}:Props) {
  const [value,setValue]=useState<z.infer<typeof details>|null>(null);
  const [from,setFrom]=useState<Place|null>(null),[to,setTo]=useState<Place|null>(null);
  const [search,setSearch]=useState(''),[message,tell]=useState(''),[busy,setBusy]=useState(false);
  const request=useRef<ReturnType<typeof captureMessagingOwnerRequest>>(null);
  useEffect(()=>()=>request.current?.invalidate(),[]);
  async function read(query='',body?:object) {
    request.current?.invalidate();
    const owner=captureMessagingOwnerRequest();request.current=owner;
    if(!owner)return;
    setBusy(true);
    try {
      const path='/api/trips/'+trip+'/reservations/'+reservation.id+'/calendar';
      const response=await fetchOwnedApi(path+(body?'':'?search='+encodeURIComponent(query)),{owner,...(body?{method:'POST',body}:{})});
      if(!response.ok){const no=response.status===400?await response.json().catch(()=>null):null;throw new Error(no&&no.message!==no.error?no.message:'');}
      const data=details.parse(await response.json());
      if(owner.isCurrent()){setValue(data);tell(body?'Calendar review saved.':query && !data.places.length?'No place found with that name.':'');}
    } catch(e) {if(owner.isCurrent()){setValue(null);setFrom(null);setTo(null);tell(body?errorCopy(e, 'This review may not be saved. Open it again to see what is stored.'):'Rumazi could not read this reservation. Try again.');}}
    finally {if(owner.isCurrent())setBusy(false);}
  }
  return <View style={s.block}>
    {!value && <PlanButton label="Review this reservation for Compass" disabled={busy} onPress={()=>void read()}/>}
    {!!message && <Text style={s.text} accessibilityLiveRegion="polite">{message}</Text>}
    {value && <>
      <Text style={s.text}>{value.mode==='timed'?'Time and locations reviewed.':value.mode==='lodging'?'Lodging only.':'Choose how this reservation affects your schedule.'}</Text>
      <PlanField style={s.input} placeholder="Search a place" accessibilityLabel="Search reservation locations" value={search} onChangeText={setSearch}/>
      <PlanButton label="Find places" disabled={busy || search.trim().length<2} onPress={()=>void read(search)}/>
      {value.places.map(p=><View key={p.id} style={s.place}><Text style={s.name}>{[p.name,p.city].filter(Boolean).join(' · ')}</Text>
        <PlanButton label={'Start at '+p.name} onPress={()=>setFrom(p)}/><PlanButton label={'End at '+p.name} onPress={()=>setTo(p)}/></View>)}
      <Text style={s.name}>Start: {from?.name??'not chosen yet'}</Text>
      <Text style={s.name}>End: {to?.name??'not chosen yet'}</Text>
      <PlanButton tone="ink" label="Use these locations and the reservation times" disabled={busy || !from || !to || !reservation.startsAt || !reservation.endsAt}
        onPress={()=>void read('',{version:value.version,mode:'timed',origin:from?.id,destination:to?.id})}/>
      {reservation.type==='stay' && <PlanButton label="Lodging only, with no scheduled check-in or check-out" disabled={busy}
        onPress={()=>void read('',{version:value.version,mode:'lodging'})}/>}
      {value.mode && <PlanButton label="Withdraw this calendar review" disabled={busy} onPress={()=>void read('',{mode:'withdraw',version:value.version})}/>}
    </>}
  </View>;
}

const s=StyleSheet.create({
  block:{gap:8,marginTop:8},
  place:{gap:8,marginTop:6},
  text:{fontSize:15,lineHeight:21,letterSpacing:-0.15,color:brand.secondary},
  name:{fontSize:16,lineHeight:21,fontWeight:'700',letterSpacing:-0.3,color:brand.ink},
  input:{marginTop:4},
});
