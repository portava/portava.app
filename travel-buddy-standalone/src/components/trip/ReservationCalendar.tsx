import React,{useEffect,useRef,useState} from 'react';
import {Button,Text,TextInput,View} from 'react-native';
import {z} from 'zod';
import {captureMessagingOwnerRequest} from '../../services/messagingOwnerRequest.ts';
import {fetchOwnedApi} from '../../services/ownedApiRequest.ts';
import type {TripReservation} from '../../services/tripIntel.ts';
import {usePrivateSurfaceKey} from '../../hooks/usePrivateSurfaceKey.ts'; import { errorCopy } from '../../lib/errorCopy.ts'; import {inOrder, tr} from '../../i18n/index.ts';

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
      if(owner.isCurrent()){setValue(data);tell(body?tr('itinerary.calendarReviewSaved'):'');}
    } catch(e) {if(owner.isCurrent()){setValue(null);setFrom(null);setTo(null);tell(errorCopy(body && e, tr('itinerary.readCurrentReservationBeforeReviewing')));}}
    finally {if(owner.isCurrent())setBusy(false);}
  }
  return <View>
    {!value && <Button title={tr('itinerary.reviewReservationCompass')} disabled={busy} onPress={()=>void read()}/>}
    {!!message && <Text accessibilityLiveRegion="polite">{message}</Text>}
    {value && <>
      <Text>{value.mode==='timed'?tr('itinerary.timeAndLocationsReviewed'):value.mode==='lodging'?tr('itinerary.lodgingOnly'):tr('itinerary.chooseHowReservationAffectsSchedule')}</Text>
      <TextInput accessibilityLabel={tr('itinerary.searchReservationLocations')} value={search} onChangeText={setSearch}/>
      <Button title={tr('itinerary.findPlaces')} disabled={busy || search.trim().length<2} onPress={()=>void read(search)}/>
      {value.places.map(p=><View key={p.id}><Text>{p.name} · {p.city}</Text>
        <Button title={tr('itinerary.startAt', { name: p.name })} onPress={()=>setFrom(p)}/><Button title={tr('itinerary.endAt', { name: p.name })} onPress={()=>setTo(p)}/></View>)}
      <Text>{inOrder(from?.name??tr('itinerary.chooseAStart'), to?.name??tr('itinerary.chooseAnEnd'))}</Text>
      <Button title={tr('itinerary.useTheseLocationsReservationTimes')} disabled={busy || !from || !to || !reservation.startsAt || !reservation.endsAt}
        onPress={()=>void read('',{version:value.version,mode:'timed',origin:from?.id,destination:to?.id})}/>
      {reservation.type==='stay' && <Button title={tr('itinerary.lodgingOnlyNoScheduledCheckCheckOut')} disabled={busy}
        onPress={()=>void read('',{version:value.version,mode:'lodging'})}/>}
      {value.mode && <Button title={tr('itinerary.withdrawThisCalendarReview')} disabled={busy} onPress={()=>void read('',{mode:'withdraw',version:value.version})}/>}
    </>}
  </View>;
}
