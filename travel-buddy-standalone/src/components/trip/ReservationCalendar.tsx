import React,{useEffect,useRef,useState} from 'react';
import {StyleSheet,Text,TextInput,View} from 'react-native';
import {z} from 'zod';
import {captureMessagingOwnerRequest} from '../../services/messagingOwnerRequest.ts';
import {fetchOwnedApi} from '../../services/ownedApiRequest.ts';
import type {TripReservation} from '../../services/tripIntel.ts';
import {usePrivateSurfaceKey} from '../../hooks/usePrivateSurfaceKey.ts'; import { errorCopy } from '../../lib/errorCopy.ts';
import { SmallButton } from '../ui/SmallButton.tsx';
import { color, radius, space, type as t } from '../../theme/tokens.ts'; import {inOrder, tr} from '../../i18n/index.ts'; import {dotted} from '../../lib/inLine.ts';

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
      if(owner.isCurrent()){setValue(data);tell(body?tr('itinerary.calendarReviewSaved'):query && !data.places.length?tr('itinerary.noPlaceWithThatName'):'');}
    } catch(e) {if(owner.isCurrent()){setValue(null);setFrom(null);setTo(null);tell(body?errorCopy(e, tr('itinerary.reviewMayNotBeSaved')):tr('itinerary.couldNotReadThisReservation'));}}
    finally {if(owner.isCurrent())setBusy(false);}
  }
  return <View style={s.block}>
    {!value && <SmallButton label={tr('itinerary.reviewReservationCompass')} disabled={busy} onPress={()=>void read()}/>}
    {!!message && <Text style={s.text} accessibilityLiveRegion="polite">{message}</Text>}
    {value && <>
      <Text style={s.text}>{value.mode==='timed'?tr('itinerary.timeAndLocationsReviewed'):value.mode==='lodging'?tr('itinerary.lodgingOnly'):tr('itinerary.chooseHowReservationAffectsSchedule')}</Text>
      <TextInput style={s.input} placeholder={tr('itinerary.searchAPlace')} placeholderTextColor={color.mute} accessibilityLabel={tr('itinerary.searchReservationLocations')} value={search} onChangeText={setSearch}/>
      <SmallButton label={tr('itinerary.findPlaces')} disabled={busy || search.trim().length<2} onPress={()=>void read(search)}/>
      {value.places.map(p=><View key={p.id} style={s.place}><Text style={s.text}>{dotted(p.name,p.city)}</Text>
        <SmallButton label={tr('itinerary.startAt', { name: p.name })} onPress={()=>setFrom(p)}/><SmallButton label={tr('itinerary.endAt', { name: p.name })} onPress={()=>setTo(p)}/></View>)}
      <Text style={s.text}>{inOrder(from?.name??tr('itinerary.chooseAStart'), to?.name??tr('itinerary.chooseAnEnd'))}</Text>
      <SmallButton label={tr('itinerary.useTheseLocationsReservationTimes')} disabled={busy || !from || !to || !reservation.startsAt || !reservation.endsAt}
        onPress={()=>void read('',{version:value.version,mode:'timed',origin:from?.id,destination:to?.id})}/>
      {reservation.type==='stay' && <SmallButton label={tr('itinerary.lodgingOnlyNoScheduledCheckCheckOut')} disabled={busy}
        onPress={()=>void read('',{version:value.version,mode:'lodging'})}/>}
      {value.mode && <SmallButton label={tr('itinerary.withdrawThisCalendarReview')} disabled={busy} onPress={()=>void read('',{mode:'withdraw',version:value.version})}/>}
    </>}
  </View>;
}

const s=StyleSheet.create({
  block:{gap:space.sm,paddingHorizontal:space.lg,paddingVertical:space.xs},
  place:{gap:space.xs},
  text:{...t.small,color:color.ink},
  input:{...t.small, lineHeight: undefined, minHeight: 44,color:color.ink,borderWidth:1,borderColor:color.haze,borderRadius:radius.md,paddingHorizontal:space.md,paddingVertical:space.sm,backgroundColor:color.paperRaised},
});
