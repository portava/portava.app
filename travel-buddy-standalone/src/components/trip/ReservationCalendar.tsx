import React,{useEffect,useRef,useState} from 'react';
import {StyleSheet,Text,TextInput,View} from 'react-native';
import {z} from 'zod';
import {captureMessagingOwnerRequest} from '../../services/messagingOwnerRequest.ts';
import {fetchOwnedApi} from '../../services/ownedApiRequest.ts';
import type {TripReservation} from '../../services/tripIntel.ts';
import {usePrivateSurfaceKey} from '../../hooks/usePrivateSurfaceKey.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import { SmallButton } from '../ui/SmallButton.tsx';
import { color, radius, space, type as t } from '../../theme/tokens.ts';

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
    } catch(e) {if(owner.isCurrent()){setValue(null);setFrom(null);setTo(null);tell(body?errorCopy(e, 'This review may not be saved. Open it again to see what is stored.'):'Portava could not read this reservation. Try again.');}}
    finally {if(owner.isCurrent())setBusy(false);}
  }
  return <View style={s.block}>
    {!value && <SmallButton label="Review this reservation for Compass" disabled={busy} onPress={()=>void read()}/>}
    {!!message && <Text style={s.text} accessibilityLiveRegion="polite">{message}</Text>}
    {value && <>
      <Text style={s.text}>{value.mode==='timed'?'Time and locations reviewed.':value.mode==='lodging'?'Lodging only.':'Choose how this reservation affects your schedule.'}</Text>
      <TextInput style={s.input} placeholder="Search a place" placeholderTextColor={color.mute} accessibilityLabel="Search reservation locations" value={search} onChangeText={setSearch}/>
      <SmallButton label="Find places" disabled={busy || search.trim().length<2} onPress={()=>void read(search)}/>
      {value.places.map(p=><View key={p.id} style={s.place}><Text style={s.text}>{[p.name,p.city].filter(Boolean).join(' · ')}</Text>
        <SmallButton label={'Start at '+p.name} onPress={()=>setFrom(p)}/><SmallButton label={'End at '+p.name} onPress={()=>setTo(p)}/></View>)}
      <Text style={s.text}>{from?.name??'Choose a start'} → {to?.name??'Choose an end'}</Text>
      <SmallButton label="Use these locations and the reservation times" disabled={busy || !from || !to || !reservation.startsAt || !reservation.endsAt}
        onPress={()=>void read('',{version:value.version,mode:'timed',origin:from?.id,destination:to?.id})}/>
      {reservation.type==='stay' && <SmallButton label="Lodging only, with no scheduled check-in or check-out" disabled={busy}
        onPress={()=>void read('',{version:value.version,mode:'lodging'})}/>}
      {value.mode && <SmallButton label="Withdraw this calendar review" disabled={busy} onPress={()=>void read('',{mode:'withdraw',version:value.version})}/>}
    </>}
  </View>;
}

const s=StyleSheet.create({
  block:{gap:space.sm,paddingHorizontal:space.lg,paddingVertical:space.xs},
  place:{gap:space.xs},
  text:{...t.small,color:color.ink},
  input:{...t.small, lineHeight: undefined, minHeight: 44,color:color.ink,borderWidth:1,borderColor:color.haze,borderRadius:radius.md,paddingHorizontal:space.md,paddingVertical:space.sm,backgroundColor:color.paperRaised},
});
